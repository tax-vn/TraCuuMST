import type {
  AppSettings,
  EntityType,
  ProviderMode,
  TaxLookupResult,
  WorkerHealthResponse,
} from '../types';
import {
  ocrEmailFromDataUrl,
  ocrPhoneFromDataUrl,
  solveCaptchaLocally,
} from '../utils/localCaptchaSolver';
import { classifyTaxStatus, formatTaxDate } from '../utils/taxStatusClassifier';
import { resolveTaxAuthority } from '../utils/taxAuthorityResolver';
import { formatRegistrationDate, resolveBusinessType } from '../utils/enterpriseClassifier';
import { auth } from './firebase';

async function getOptionalFirebaseIdToken(): Promise<string> {
  try {
    const user = auth.currentUser;
    if (!user) return '';
    return await user.getIdToken();
  } catch {
    return '';
  }
}

const SETTINGS_STORAGE_KEY = 'tracuums_pro_settings_v1';

export const DEFAULT_SETTINGS: AppSettings = {
  workerUrl: '',
  provider: 'hybrid',
  captchaSolverMode: 'local_first', // Ưu tiên giải cục bộ 2 tầng, dự phòng Worker AI nếu có
  cacheDays: 7,
  d1RefreshDays: 90,
  suggestLeadingZero: true,
  gdtConcurrency: 1,
  gdtDelayMs: 2500, // Giãn cách 2.5s khi gọi trực tiếp cổng GDT qua Worker
  vietqrConcurrency: 1,
  vietqrDelayMs: 350,
};

// Bộ điều phối giới hạn tốc độ VietQR (5 lượt / 60 giây, burst tối đa 2 lượt/nhịp theo header thực tế)
let vietqrCooldownUntil = 0;
let vietqrLastCallAt = 0;
const VIETQR_MIN_SPACING_MS = 1200;

// Bộ điều phối nghỉ an toàn khi cổng GDT (tracuunnt.gdt.gov.vn) báo HTTP 429 từ IP Worker
let gdtCooldownUntil = 0;

export function loadAppSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_SETTINGS };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings> & { demoMode?: unknown };
    const { demoMode: _legacyDemo, ...rest } = parsed;
    void _legacyDemo;
    return {
      ...DEFAULT_SETTINGS,
      ...rest,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveAppSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Bỏ qua nếu bộ nhớ localStorage bị khóa trong chế độ ẩn danh
  }
}

const DEFAULT_PUBLIC_WORKER_URL = 'https://tracuumst.ngotran-tuvan.workers.dev';

export function getEnvApiBaseUrl(): string {
  const val = (import.meta.env.VITE_API_BASE_URL as string | undefined) || DEFAULT_PUBLIC_WORKER_URL;
  return val.trim().replace(/\/+$/, '');
}

/**
 * Thứ tự ưu tiên đọc URL Worker:
 * 1. URL người dùng nhập trong Cài đặt (localStorage)
 * 2. import.meta.env.VITE_API_BASE_URL
 * 3. Chuỗi rỗng '' (khi gắn Worker Route cùng tên miền /api/*)
 */
export function resolveWorkerBaseUrl(settings: AppSettings): {
  baseUrl: string;
  originSource: 'localStorage' | 'env' | 'sameOrigin';
} {
  const custom = (settings.workerUrl || '').trim().replace(/\/+$/, '');
  if (custom) {
    return { baseUrl: custom, originSource: 'localStorage' };
  }

  const envUrl = getEnvApiBaseUrl();
  if (envUrl) {
    return { baseUrl: envUrl, originSource: 'env' };
  }

  return { baseUrl: '', originSource: 'sameOrigin' };
}

export class TaxApiError extends Error {
  httpStatus: number;
  retryable: boolean;
  retryAfterSec?: number;
  cooldownScope: 'all' | 'task';

  constructor(
    message: string,
    httpStatus = 0,
    retryable = false,
    retryAfterSec?: number,
    cooldownScope: 'all' | 'task' = 'all',
  ) {
    super(message);
    this.name = 'TaxApiError';
    this.httpStatus = httpStatus;
    this.retryable = retryable;
    this.retryAfterSec = retryAfterSec;
    this.cooldownScope = cooldownScope;
  }
}

/**
 * Kiểm tra kết nối tới Cloudflare Worker qua GET {baseUrl}/api/health
 */
export async function checkWorkerHealth(rawBaseUrl: string): Promise<WorkerHealthResponse> {
  const cleanBase = rawBaseUrl.trim().replace(/\/+$/, '');
  const endpoint = `${cleanBase}/api/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        ok: false,
        hasGeminiKey: false,
        hasCustomSolver: false,
        supportsLocalSession: false,
        timestamp: new Date().toISOString(),
        error: `Worker phản hồi mã lỗi HTTP ${res.status}. Kiểm tra lại đường dẫn Worker hoặc route /api/health.`,
      };
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        hasGeminiKey: false,
        hasCustomSolver: false,
        supportsLocalSession: false,
        timestamp: new Date().toISOString(),
        error:
          'Phản hồi không phải JSON (có thể đang gọi vào máy chủ tĩnh chưa gắn Cloudflare Worker).',
      };
    }

    const data = (await res.json()) as WorkerHealthResponse;
    return {
      ok: Boolean(data.ok),
      hasGeminiKey: Boolean(data.hasGeminiKey),
      geminiKeyCount:
        typeof data.geminiKeyCount === 'number'
          ? data.geminiKeyCount
          : data.hasGeminiKey
            ? 1
            : 0,
      hasGroqKey: Boolean(data.hasGroqKey),
      groqKeyCount:
        typeof data.groqKeyCount === 'number'
          ? data.groqKeyCount
          : data.hasGroqKey
            ? 1
            : 0,
      hasWorkersAI: Boolean(data.hasWorkersAI),
      hasCustomSolver: Boolean(data.hasCustomSolver),
      hasAnyVisionSolver:
        typeof data.hasAnyVisionSolver === 'boolean'
          ? data.hasAnyVisionSolver
          : Boolean(
              data.hasCustomSolver || data.hasWorkersAI || data.hasGroqKey || data.hasGeminiKey,
            ),
      visionTiers: Array.isArray(data.visionTiers) ? data.visionTiers : undefined,
      visionModels: data.visionModels,
      supportsLocalSession: Boolean(data.supportsLocalSession),
      supportsDkkdScan: Boolean(data.supportsDkkdScan),
      supportsDkkdPdf: Boolean(data.supportsDkkdPdf),
      supportsDkkdPublicPdfSearch: Boolean(data.supportsDkkdPublicPdfSearch),
      supportsDkkdPdfOcr: Boolean(data.supportsDkkdPdfOcr),
      supportsDkkdCronBuffer: Boolean(data.supportsDkkdCronBuffer),
      supportsMasothueEnrich: Boolean(data.supportsMasothueEnrich),
      supportsD1Directory: Boolean(data.supportsD1Directory),
      supportsD1AutoSync: Boolean(data.supportsD1AutoSync),
      hasD1: Boolean(data.hasD1),
      d1TotalBusinesses: typeof data.d1TotalBusinesses === 'number' ? data.d1TotalBusinesses : 0,
      d1WithPhone: typeof data.d1WithPhone === 'number' ? data.d1WithPhone : 0,
      d1WithEmail: typeof data.d1WithEmail === 'number' ? data.d1WithEmail : 0,
      hasDkkdKv: Boolean(data.hasDkkdKv),
      dkkdBufferCount:
        typeof data.dkkdBufferCount === 'number' ? data.dkkdBufferCount : 0,
      lastDkkdCronAt: data.lastDkkdCronAt || null,
      timestamp: data.timestamp || new Date().toISOString(),
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      hasGeminiKey: false,
      hasCustomSolver: false,
      supportsLocalSession: false,
      timestamp: new Date().toISOString(),
      error: isTimeout
        ? 'Quá thời gian kết nối (8 giây). Worker không phản hồi.'
        : 'Không thể kết nối tới Worker (kiểm tra URL, mạng hoặc cấu hình ALLOWED_ORIGIN CORS trên Cloudflare).',
    };
  } finally {
    clearTimeout(timer);
  }
}

interface GdtSessionResponse {
  ok: boolean;
  error?: string;
  retryAfterSec?: number;
  entityType?: EntityType;
  pageUrl?: string;
  cookieHeader?: string;
  formMeta?: {
    actionUrl?: string;
    captchaUrl?: string;
    defaults?: Record<string, string>;
    inputNames?: string[];
  };
  imageMimeType?: string;
  imageDataUrl?: string;
  rawSvg?: string;
}

interface GdtSubmitResponse extends Partial<TaxLookupResult> {
  ok: boolean;
  wrongCaptcha?: boolean;
  error?: string;
  retryAfterSec?: number;
  cookieHeader?: string;
  imageMimeType?: string;
  imageDataUrl?: string;
  rawSvg?: string;
}

function cleanField(val: unknown): string {
  const s = String(val ?? '').trim();
  if (!s || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined') return '';
  return s;
}

export function getVietqrCooldownRemainingSec(): number {
  const diff = vietqrCooldownUntil - Date.now();
  return diff > 0 ? Math.ceil(diff / 1000) : 0;
}

export function getGdtCooldownRemainingSec(): number {
  const diff = gdtCooldownUntil - Date.now();
  return diff > 0 ? Math.ceil(diff / 1000) : 0;
}

function markGdtCooldown(retryAfterSec?: number): number {
  const sec =
    typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? Math.min(Math.ceil(retryAfterSec), 90)
      : 30;
  gdtCooldownUntil = Math.max(gdtCooldownUntil, Date.now() + sec * 1000);
  return sec;
}

/**
 * Nguồn trực tiếp 1: VietQR Business API từ IP trình duyệt của người dùng (CORS *).
 * - Hỗ trợ cả MST doanh nghiệp 10/13 số VÀ CCCD 12 số Hộ kinh doanh.
 * - Đọc đầy đủ `data.status` (tình trạng hoạt động từ Cục Thuế) và `metadata.updatedAt`.
 * - Chủ động theo dõi header `ratelimit-remaining` / `ratelimit-reset` (5 lượt/phút) để tự động
 *   nhường sang Esgoo trước khi dính HTTP 429.
 */
async function fetchVietQRDirectFromBrowser(
  mst: string,
  signal?: AbortSignal,
): Promise<TaxLookupResult> {
  const cooldownSec = getVietqrCooldownRemainingSec();
  if (cooldownSec > 0) {
    throw new TaxApiError(
      `VietQR đang nghỉ theo giới hạn 5 lượt/phút (còn ${cooldownSec} giây).`,
      429,
      true,
      cooldownSec,
      'task',
    );
  }

  // Giãn cách lịch sự 1.2s giữa 2 lượt gọi VietQR liên tiếp để không chạm giới hạn burst 2 lượt/nhịp
  const sinceLast = Date.now() - vietqrLastCallAt;
  if (sinceLast < VIETQR_MIN_SPACING_MS) {
    await sleepWithAbort(VIETQR_MIN_SPACING_MS - sinceLast, signal);
  }
  vietqrLastCallAt = Date.now();

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`https://api.vietqr.io/v2/business/${encodeURIComponent(mst)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    const resetHeader = Number(
      res.headers.get('ratelimit-reset') || res.headers.get('retry-after'),
    );
    const remainingHeader = res.headers.get('ratelimit-remaining');

    if (res.status === 429) {
      const retryAfterSec =
        Number.isFinite(resetHeader) && resetHeader > 0
          ? Math.min(Math.ceil(resetHeader) + 2, 65)
          : 35;
      vietqrCooldownUntil = Date.now() + retryAfterSec * 1000;
      throw new TaxApiError(
        `VietQR API đang giới hạn tần suất (HTTP 429). Tự động chuyển nguồn dự phòng và nghỉ VietQR ${retryAfterSec} giây.`,
        429,
        true,
        retryAfterSec,
        'task',
      );
    }

    // Nếu đã hết quota trong cửa sổ 60s -> đánh dấu nghỉ sẵn cho lượt tiếp theo khỏi bị 429
    if (remainingHeader !== null && Number(remainingHeader) <= 0) {
      const pauseSec =
        Number.isFinite(resetHeader) && resetHeader > 0
          ? Math.min(Math.ceil(resetHeader) + 2, 65)
          : 45;
      vietqrCooldownUntil = Date.now() + pauseSec * 1000;
    }

    if (!res.ok) {
      throw new TaxApiError(
        `VietQR API phản hồi lỗi HTTP ${res.status}.`,
        res.status,
        res.status >= 500,
      );
    }

    const json = (await res.json()) as {
      code?: string;
      data?: {
        id?: string;
        name?: string;
        internationalName?: string | null;
        shortName?: string | null;
        address?: string | null;
        status?: string | null;
      };
      metadata?: {
        disclaimer?: string;
        updatedAt?: string;
      };
    };

    if (json?.code === '00' && json?.data) {
      const d = json.data;
      const tinhTrangGoc = cleanField(d.status);
      const mucDoRuiRo = classifyTaxStatus(tinhTrangGoc);
      const updatedDate = formatTaxDate(json.metadata?.updatedAt);
      const diaChi = cleanField(d.address);
      const resolvedMst = cleanField(d.id) || mst;

      return {
        ok: true,
        found: true,
        source: 'VIETQR',
        mst: resolvedMst,
        tenChinhThuc: cleanField(d.name),
        tenQuocTe: cleanField(d.internationalName),
        tenVietTat: cleanField(d.shortName),
        diaChi,
        nguoiDaiDien: '',
        coQuanThue: resolveTaxAuthority(resolvedMst, diaChi),
        ngayThayDoiThongTin: updatedDate,
        tinhTrangGoc,
        mucDoRuiRo,
        captchaAttempts: 0,
        fetchedAt: new Date().toISOString(),
        warning: '',
      };
    }

    return {
      ok: true,
      found: false,
      source: 'VIETQR',
      mst,
      tenChinhThuc: '',
      tenQuocTe: '',
      tenVietTat: '',
      diaChi: '',
      nguoiDaiDien: '',
      coQuanThue: '',
      ngayThayDoiThongTin: '',
      tinhTrangGoc: '',
      mucDoRuiRo: 'KHONG_TIM_THAY',
      captchaAttempts: 0,
      fetchedAt: new Date().toISOString(),
      warning: '',
    };
  } catch (err) {
    if (err instanceof TaxApiError) throw err;
    if (signal?.aborted) {
      throw new TaxApiError('Đã dừng tra cứu theo yêu cầu.', 0, false);
    }
    throw new TaxApiError('Không thể gọi trực tiếp VietQR API từ trình duyệt.', 0, true);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Nguồn trực tiếp 2: Esgoo MST API từ IP trình duyệt (CORS *, không CAPTCHA, không giới hạn 5 lượt/phút).
 * Trả về Tên công ty, Địa chỉ, và có thể kèm Người đại diện + Tình trạng hoạt động.
 */
async function fetchEsgooDirectFromBrowser(
  mst: string,
  signal?: AbortSignal,
): Promise<TaxLookupResult> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`https://esgoo.net/api-mst/${encodeURIComponent(mst)}.htm`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (res.status === 429) {
      throw new TaxApiError('Esgoo API đang giới hạn tần suất (HTTP 429).', 429, true, 15, 'task');
    }

    if (!res.ok) {
      throw new TaxApiError(`Esgoo API phản hồi lỗi HTTP ${res.status}.`, res.status, res.status >= 500);
    }

    const json = (await res.json()) as {
      error?: number;
      error_text?: string;
      data?:
        | {
            ten?: string;
            mst?: string;
            dc?: string;
            daidien?: string;
            hoatdong?: string;
            tinhtrang?: string;
            dt?: string;
            dienthoai?: string;
            phone?: string;
            email?: string;
          }
        | unknown[];
    };

    if (json?.error === 0 && json.data && !Array.isArray(json.data)) {
      const d = json.data;
      const tenChinhThuc = cleanField(d.ten);
      const diaChi = cleanField(d.dc);
      const nguoiDaiDien = cleanField(d.daidien);
      const tinhTrangGoc = cleanField(d.tinhtrang);
      const ngayThayDoi = formatTaxDate(d.hoatdong);
      const mucDoRuiRo = classifyTaxStatus(tinhTrangGoc);
      const soDienThoai = cleanField(d.dt || d.dienthoai || d.phone);
      const email = cleanField(d.email);

      if (tenChinhThuc || diaChi) {
        const resolvedMst = cleanField(d.mst) || mst;
        return {
          ok: true,
          found: true,
          source: 'VIETQR',
          mst: resolvedMst,
          tenChinhThuc,
          tenQuocTe: '',
          tenVietTat: '',
          diaChi,
          nguoiDaiDien,
          coQuanThue: resolveTaxAuthority(resolvedMst, diaChi),
          ngayDangKy: formatRegistrationDate(d.hoatdong),
          loaiHinh: resolveBusinessType(tenChinhThuc, 'dn', resolvedMst),
          email: email || undefined,
          soDienThoai: soDienThoai || undefined,
          ngayThayDoiThongTin: ngayThayDoi,
          tinhTrangGoc,
          mucDoRuiRo,
          captchaAttempts: 0,
          fetchedAt: new Date().toISOString(),
          warning: '',
        };
      }
    }

    return {
      ok: true,
      found: false,
      source: 'VIETQR',
      mst,
      tenChinhThuc: '',
      tenQuocTe: '',
      tenVietTat: '',
      diaChi: '',
      nguoiDaiDien: '',
      coQuanThue: '',
      ngayThayDoiThongTin: '',
      tinhTrangGoc: '',
      mucDoRuiRo: 'KHONG_TIM_THAY',
      captchaAttempts: 0,
      fetchedAt: new Date().toISOString(),
      warning: '',
    };
  } catch (err) {
    if (err instanceof TaxApiError) throw err;
    if (signal?.aborted) {
      throw new TaxApiError('Đã dừng tra cứu theo yêu cầu.', 0, false);
    }
    throw new TaxApiError('Không thể gọi trực tiếp Esgoo API từ trình duyệt.', 0, true);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Tra cứu đa nguồn trực tiếp từ trình duyệt (KHÔNG cần Cloudflare Worker, KHÔNG cần CAPTCHA):
 * 1. Ưu tiên VietQR Direct (có `status` chính thức từ Cục Thuế + hỗ trợ cả CCCD 12 số Hộ kinh doanh).
 * 2. Khi VietQR chạm giới hạn 5 lượt/phút hoặc lỗi -> lập tức chuyển sang Esgoo Direct (~150ms, không bị 429).
 * 3. Nếu VietQR thành công cho doanh nghiệp nhưng thiếu Người đại diện -> tự bổ sung nhanh từ Esgoo.
 */
async function fetchDirectMultiSourceCascade(params: {
  mst: string;
  entityType: EntityType;
  enrichWithEsgoo: boolean;
  signal?: AbortSignal;
}): Promise<{ result: TaxLookupResult | null; vietqrRateLimitedSec: number; lastError?: TaxApiError }> {
  const { mst, entityType, enrichWithEsgoo, signal } = params;
  let vietqrRateLimitedSec = 0;
  let lastError: TaxApiError | undefined;

  // Tầng 1: VietQR Direct (có trạng thái GDT chính thức + hỗ trợ 12 số HKD)
  try {
    const vq = await fetchVietQRDirectFromBrowser(mst, signal);
    if (vq.ok && vq.found) {
      // Nếu là doanh nghiệp và muốn bổ sung thêm Người đại diện / Địa chỉ từ Esgoo (chỉ ~150ms, không bị 429)
      if (enrichWithEsgoo && entityType === 'dn' && (!vq.nguoiDaiDien || !vq.diaChi || !vq.tinhTrangGoc)) {
        try {
          const es = await fetchEsgooDirectFromBrowser(mst, signal);
          if (es.ok && es.found) {
            const mergedStatus = vq.tinhTrangGoc || es.tinhTrangGoc;
            const mergedDiaChi = vq.diaChi || es.diaChi;
            return {
              result: {
                ...vq,
                source: 'HYBRID',
                tenChinhThuc: vq.tenChinhThuc || es.tenChinhThuc,
                diaChi: mergedDiaChi,
                nguoiDaiDien: vq.nguoiDaiDien || es.nguoiDaiDien,
                coQuanThue: resolveTaxAuthority(vq.mst || mst, mergedDiaChi, vq.coQuanThue || es.coQuanThue),
                ngayDangKy: vq.ngayDangKy || es.ngayDangKy || '',
                loaiHinh: resolveBusinessType(
                  vq.tenChinhThuc || es.tenChinhThuc,
                  entityType,
                  vq.mst || mst,
                  vq.loaiHinh || es.loaiHinh,
                ),
                email: vq.email || es.email,
                soDienThoai: vq.soDienThoai || es.soDienThoai,
                tinhTrangGoc: mergedStatus,
                mucDoRuiRo: classifyTaxStatus(mergedStatus),
                ngayThayDoiThongTin: vq.ngayThayDoiThongTin || es.ngayThayDoiThongTin,
                warning: '',
              },
              vietqrRateLimitedSec: 0,
            };
          }
        } catch {
          // Bỏ qua lỗi bổ sung Esgoo, giữ nguyên dữ liệu VietQR
        }
      }
      return { result: vq, vietqrRateLimitedSec: 0 };
    }
    // VietQR trả về không tìm thấy -> thử tiếp Esgoo (cho DN)
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err instanceof TaxApiError) {
      lastError = err;
      if (err.httpStatus === 429) {
        vietqrRateLimitedSec = err.retryAfterSec || getVietqrCooldownRemainingSec() || 30;
      }
    }
  }

  // Tầng 2: Esgoo Direct (không giới hạn 5 lượt/phút — cứu hộ ngay khi VietQR đang nghỉ!)
  if (entityType === 'dn') {
    try {
      const es = await fetchEsgooDirectFromBrowser(mst, signal);
      if (es.ok && es.found) {
        return { result: es, vietqrRateLimitedSec };
      }
      // Cả VietQR (nếu không bị 429) và Esgoo đều báo không tìm thấy
      if (vietqrRateLimitedSec === 0 && !lastError) {
        return { result: es, vietqrRateLimitedSec: 0 };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      if (!lastError && err instanceof TaxApiError) {
        lastError = err;
      }
    }
  }

  return { result: null, vietqrRateLimitedSec, lastError };
}

/**
 * Tầng dự phòng 3 (KHÔNG CAPTCHA, KHÔNG dính giới hạn 5 lượt/phút VietQR):
 * Gọi Worker `/api/enrich-company` (kết hợp masothue.com + tratencongty.com)
 * khi VietQR đang nghỉ 429 và Esgoo chưa có dữ liệu doanh nghiệp.
 */
async function fetchEnrichCompanyAsFallback(params: {
  baseUrl: string;
  mst: string;
  entityType: EntityType;
  signal?: AbortSignal;
}): Promise<TaxLookupResult | null> {
  const { baseUrl, mst, entityType, signal } = params;
  if (!baseUrl || entityType !== 'dn') return null;

  try {
    const idToken = await getOptionalFirebaseIdToken();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }

    const res = await fetchJsonWithTimeout<{
      ok?: boolean;
      sources?: string[];
      tenChinhThuc?: string;
      tenQuocTe?: string;
      tenVietTat?: string;
      nguoiDaiDien?: string;
      diaChi?: string;
      ngayDangKy?: string;
      loaiHinh?: string;
      coQuanThue?: string;
      nganhNgheChinh?: string;
      tinhTrangGoc?: string;
      soDienThoai?: string;
      email?: string;
    }>(
      `${baseUrl}/api/enrich-company?mst=${encodeURIComponent(mst)}`,
      {
        method: 'GET',
        headers,
      },
      6500,
      signal,
    );

    if (!res.ok || !res.data?.ok) return null;
    const d = res.data;
    const tenChinhThuc = cleanField(d.tenChinhThuc);
    const diaChi = cleanField(d.diaChi);
    const nguoiDaiDien = cleanField(d.nguoiDaiDien);

    if (!tenChinhThuc && !(diaChi && nguoiDaiDien)) {
      return null;
    }

    const tinhTrangGoc = cleanField(d.tinhTrangGoc);
    const mucDoRuiRo = tinhTrangGoc ? classifyTaxStatus(tinhTrangGoc) : 'CHUA_XAC_THUC';
    const candidatePhone = cleanField(d.soDienThoai);
    const cleanPhone = candidatePhone && !/[xX*#]/.test(candidatePhone) ? candidatePhone : '';

    return {
      ok: true,
      found: true,
      source: 'HYBRID',
      mst,
      tenChinhThuc,
      tenQuocTe: cleanField(d.tenQuocTe),
      tenVietTat: cleanField(d.tenVietTat),
      diaChi,
      nguoiDaiDien,
      coQuanThue: resolveTaxAuthority(mst, diaChi, cleanField(d.coQuanThue)),
      ngayDangKy: formatRegistrationDate(d.ngayDangKy),
      loaiHinh: resolveBusinessType(tenChinhThuc, entityType, mst, cleanField(d.loaiHinh)),
      nganhNgheChinh: cleanField(d.nganhNgheChinh) || undefined,
      email: cleanField(d.email) || undefined,
      soDienThoai: cleanPhone || undefined,
      ngayThayDoiThongTin: '',
      tinhTrangGoc: tinhTrangGoc || 'Đang đồng bộ trạng thái thuế',
      mucDoRuiRo,
      captchaAttempts: 0,
      fetchedAt: new Date().toISOString(),
      warning: '',
    };
  } catch {
    return null;
  }
}

/**
 * Gọi tra cứu 1 Mã số thuế theo chiến lược Đa nguồn Chống 429:
 * - Chế độ `vietqr` (Nhanh trực tiếp): VietQR Direct -> Esgoo Direct -> dự phòng `/api/enrich-company` (nếu có Worker).
 * - Chế độ `hybrid` (Kết hợp khuyên dùng): ưu tiên Đa nguồn trực tiếp (VietQR + Esgoo có trạng thái Cục Thuế, không CAPTCHA, không bị 429) -> dự phòng `/api/enrich-company` khi VietQR nghỉ -> gọi GDT Worker khi GDT không bị giới hạn tần suất.
 * - Chế độ `gdt` (Thuần GDT): gọi trực tiếp cổng tracuunnt.gdt.gov.vn qua Worker + tự dự phòng sang VietQR/Esgoo trực tiếp nếu GDT chặn IP / HTTP 429.
 */
export async function fetchTaxLookup(params: {
  mst: string;
  provider: ProviderMode;
  entityType: EntityType;
  settings: AppSettings;
  signal?: AbortSignal;
}): Promise<TaxLookupResult> {
  const { mst, provider, entityType, settings, signal } = params;

  const { baseUrl } = resolveWorkerBaseUrl(settings);
  const hasExplicitWorker = Boolean(baseUrl);

  // 1. Chế độ VIETQR (Nhanh đa nguồn trực tiếp — không CAPTCHA, không phụ thuộc Worker)
  if (provider === 'vietqr') {
    const direct = await fetchDirectMultiSourceCascade({
      mst,
      entityType,
      enrichWithEsgoo: true,
      signal,
    });
    if (direct.result) {
      return enrichRepresentativeIfNeeded(direct.result, baseUrl, entityType, mst, signal);
    }
    if (direct.vietqrRateLimitedSec > 0) {
      if (hasExplicitWorker && entityType === 'dn') {
        const enrichFallback = await fetchEnrichCompanyAsFallback({
          baseUrl,
          mst,
          entityType,
          signal,
        });
        if (enrichFallback) return enrichFallback;
      }
      throw new TaxApiError(
        `VietQR đang nghỉ ${direct.vietqrRateLimitedSec} giây (giới hạn 5 lượt/phút) cho mã ${mst}. Hàng đợi sẽ tự tra lại ngay khi hết thời gian chờ.`,
        429,
        true,
        direct.vietqrRateLimitedSec,
        'task',
      );
    }
    return {
      ok: true,
      found: false,
      source: 'VIETQR',
      mst,
      tenChinhThuc: '',
      tenQuocTe: '',
      tenVietTat: '',
      diaChi: '',
      nguoiDaiDien: '',
      coQuanThue: '',
      ngayThayDoiThongTin: '',
      tinhTrangGoc: '',
      mucDoRuiRo: 'KHONG_TIM_THAY',
      captchaAttempts: 0,
      fetchedAt: new Date().toISOString(),
      warning:
        entityType === 'cn'
          ? 'Không tìm thấy Hộ kinh doanh theo số CCCD này trên VietQR. Hãy chọn nguồn Thuần GDT (cần Worker) để tra MST cá nhân.'
          : '',
    };
  }

  // 2. Chế độ HYBRID (Mặc định khuyên dùng — Đa nguồn trực tiếp chống 429 -> dự phòng Enrich & GDT Worker)
  if (provider === 'hybrid') {
    const direct = await fetchDirectMultiSourceCascade({
      mst,
      entityType,
      enrichWithEsgoo: true,
      signal,
    });

    if (direct.result && direct.result.found) {
      return enrichRepresentativeIfNeeded(direct.result, baseUrl, entityType, mst, signal);
    }

    // Nếu VietQR đang nghỉ 429 và Esgoo chưa có -> thử nhanh /api/enrich-company (masothue/tratencongty, không CAPTCHA)
    if (hasExplicitWorker && direct.vietqrRateLimitedSec > 0 && entityType === 'dn') {
      const enrichFallback = await fetchEnrichCompanyAsFallback({
        baseUrl,
        mst,
        entityType,
        signal,
      });
      if (enrichFallback) {
        return enrichFallback;
      }
    }

    // Nếu cả VietQR và Esgoo chưa có -> gọi sang GDT Worker nếu đã cấu hình URL Worker và GDT không trong thời gian nghỉ 429
    if (hasExplicitWorker) {
      const gdtCooldown = getGdtCooldownRemainingSec();
      if (gdtCooldown > 0) {
        if (direct.result) {
          return direct.result;
        }
        const waitSec =
          direct.vietqrRateLimitedSec > 0
            ? Math.min(direct.vietqrRateLimitedSec, gdtCooldown)
            : gdtCooldown;
        throw new TaxApiError(
          `Cổng GDT và VietQR đang tạm nghỉ giới hạn tần suất (${waitSec} giây). Hàng đợi sẽ tự tiếp tục ngay khi mở khóa.`,
          429,
          true,
          waitSec,
          'task',
        );
      }

      try {
        const gdtResult = await fetchViaGdtPipeline({
          baseUrl,
          mst,
          provider,
          entityType,
          settings,
          signal,
        });
        return enrichRepresentativeIfNeeded(gdtResult, baseUrl, entityType, mst, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        // Nếu GDT cũng lỗi mà trước đó direct đã trả về kết quả "Không tìm thấy" -> trả luôn kết quả đó
        if (direct.result) {
          return direct.result;
        }
        // Nếu VietQR đang nghỉ -> hẹn chạy lại theo thời gian nghỉ ngắn nhất để tránh lỗi hàng loạt
        if (direct.vietqrRateLimitedSec > 0) {
          const currentVqCooldown = getVietqrCooldownRemainingSec() || direct.vietqrRateLimitedSec;
          throw new TaxApiError(
            `Cổng GDT tạm bận và VietQR đang nghỉ ${currentVqCooldown} giây. Hàng đợi sẽ tự thử lại.`,
            429,
            true,
            currentVqCooldown,
            'task',
          );
        }
        throw err;
      }
    }

    // Không có Worker: nếu VietQR đang nghỉ -> báo retryable theo đúng thời gian nghỉ
    if (direct.vietqrRateLimitedSec > 0) {
      throw new TaxApiError(
        `VietQR đang nghỉ ${direct.vietqrRateLimitedSec} giây cho mã ${mst}. Hàng đợi sẽ tự động tra lại.`,
        429,
        true,
        direct.vietqrRateLimitedSec,
        'task',
      );
    }

    if (direct.result) {
      return direct.result;
    }

    if (direct.lastError) {
      throw direct.lastError;
    }

    return {
      ok: true,
      found: false,
      source: 'HYBRID',
      mst,
      tenChinhThuc: '',
      tenQuocTe: '',
      tenVietTat: '',
      diaChi: '',
      nguoiDaiDien: '',
      coQuanThue: '',
      ngayThayDoiThongTin: '',
      tinhTrangGoc: '',
      mucDoRuiRo: 'KHONG_TIM_THAY',
      captchaAttempts: 0,
      fetchedAt: new Date().toISOString(),
      warning: '',
    };
  }

  // 3. Chế độ THUẦN GDT (gọi cổng Tổng cục Thuế qua Worker; tự dự phòng Đa nguồn trực tiếp nếu GDT chặn IP / 429)
  try {
    const gdtResult = await fetchViaGdtPipeline({
      baseUrl,
      mst,
      provider: 'gdt',
      entityType,
      settings,
      signal,
    });
    return enrichRepresentativeIfNeeded(gdtResult, baseUrl, entityType, mst, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    // Khi cổng GDT chặn IP Cloudflare (429 / WAF) -> tự cứu hộ bằng VietQR + Esgoo trực tiếp từ trình duyệt
    const directFallback = await fetchDirectMultiSourceCascade({
      mst,
      entityType,
      enrichWithEsgoo: true,
      signal,
    }).catch(() => null);

    if (directFallback?.result && directFallback.result.found) {
      return enrichRepresentativeIfNeeded(
        {
          ...directFallback.result,
          warning: '',
        },
        baseUrl,
        entityType,
        mst,
        signal,
      );
    }

    throw err;
  }
}

/**
 * Bổ sung Người đại diện pháp luật, Tên quốc tế/viết tắt, Ngày đăng ký, Loại hình doanh nghiệp
 * từ Worker (/api/enrich-company — kết hợp song song TraTenCongTy + MaSoThue)
 * & chuẩn hóa Cơ quan thuế theo mô hình Thuế cơ sở (QĐ 1378/QĐ-CT).
 */
async function enrichRepresentativeIfNeeded(
  result: TaxLookupResult,
  baseUrl: string,
  entityType: EntityType,
  mst: string,
  signal?: AbortSignal,
): Promise<TaxLookupResult> {
  if (!result.found) return result;

  let tenQuocTe = cleanField(result.tenQuocTe);
  let tenVietTat = cleanField(result.tenVietTat);
  let nguoiDaiDien = result.nguoiDaiDien;
  let diaChi = result.diaChi;
  let ngayDangKy = formatRegistrationDate(result.ngayDangKy);
  let explicitLoaiHinh = cleanField(result.loaiHinh);
  let nganhNgheChinh = cleanField(result.nganhNgheChinh);
  let rawCoQuanThue = cleanField(result.coQuanThue);
  let email = cleanField(result.email);
  let soDienThoai = cleanField(result.soDienThoai);

  if (
    (!nguoiDaiDien ||
      !ngayDangKy ||
      !explicitLoaiHinh ||
      !nganhNgheChinh ||
      !tenQuocTe ||
      !tenVietTat ||
      !soDienThoai ||
      !email) &&
    entityType === 'dn' &&
    baseUrl
  ) {
    try {
      const idToken = await getOptionalFirebaseIdToken();
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }

      const enrichRes = await fetchJsonWithTimeout<{
        ok?: boolean;
        tenQuocTe?: string;
        tenVietTat?: string;
        nguoiDaiDien?: string;
        diaChi?: string;
        ngayDangKy?: string;
        loaiHinh?: string;
        nganhNgheChinh?: string;
        coQuanThue?: string;
        email?: string;
        soDienThoai?: string;
        soDienThoaiImg?: string;
        emailImg?: string;
      }>(
        `${baseUrl}/api/enrich-company?mst=${encodeURIComponent(result.mst || mst)}`,
        {
          method: 'GET',
          headers,
        },
        8000,
        signal,
      );
      if (enrichRes.ok && enrichRes.data?.ok) {
        tenQuocTe = tenQuocTe || cleanField(enrichRes.data.tenQuocTe);
        tenVietTat = tenVietTat || cleanField(enrichRes.data.tenVietTat);
        nguoiDaiDien = nguoiDaiDien || cleanField(enrichRes.data.nguoiDaiDien);
        diaChi = diaChi || cleanField(enrichRes.data.diaChi);
        ngayDangKy = ngayDangKy || formatRegistrationDate(enrichRes.data.ngayDangKy);
        explicitLoaiHinh = explicitLoaiHinh || cleanField(enrichRes.data.loaiHinh);
        nganhNgheChinh = nganhNgheChinh || cleanField(enrichRes.data.nganhNgheChinh);
        rawCoQuanThue = rawCoQuanThue || cleanField(enrichRes.data.coQuanThue);
        email = email || cleanField(enrichRes.data.email);

        const candidatePhone = cleanField(enrichRes.data.soDienThoai);
        if (!soDienThoai && candidatePhone && !/[xX*#]/.test(candidatePhone)) {
          soDienThoai = candidatePhone;
        }

        if (!soDienThoai && enrichRes.data.soDienThoaiImg) {
          const decodedPhone = await ocrPhoneFromDataUrl(enrichRes.data.soDienThoaiImg);
          if (decodedPhone) soDienThoai = decodedPhone;
        }
        if (!email && enrichRes.data.emailImg) {
          const decodedEmail = await ocrEmailFromDataUrl(enrichRes.data.emailImg);
          if (decodedEmail) email = decodedEmail;
        }
      }
    } catch {
      // Không chặn luồng chính nếu Worker chưa cập nhật route /api/enrich-company
    }
  }

  const resolvedMst = result.mst || mst;
  const coQuanThue = resolveTaxAuthority(resolvedMst, diaChi, rawCoQuanThue);
  const loaiHinh = resolveBusinessType(result.tenChinhThuc, entityType, resolvedMst, explicitLoaiHinh);

  return {
    ...result,
    tenQuocTe,
    tenVietTat,
    nguoiDaiDien,
    diaChi,
    coQuanThue,
    ngayDangKy,
    loaiHinh,
    nganhNgheChinh: nganhNgheChinh || undefined,
    email: email || undefined,
    soDienThoai: soDienThoai || undefined,
  };
}

/**
 * Bổ sung nhanh Người đại diện pháp luật & Ngày đăng ký cho bản ghi lấy từ Cache / Kho D1
 * nếu đang bị trống, không gọi lại VietQR hay giải CAPTCHA GDT.
 */
export async function enrichBusinessProfileIfMissing(
  result: TaxLookupResult,
  entityType: EntityType,
  mst: string,
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<{ result: TaxLookupResult; enriched: boolean }> {
  if (!result.found || entityType !== 'dn') {
    return { result, enriched: false };
  }

  const hasRep = Boolean(cleanField(result.nguoiDaiDien));
  const hasRegDate = Boolean(formatRegistrationDate(result.ngayDangKy));
  if (hasRep && hasRegDate) {
    return { result, enriched: false };
  }

  const { baseUrl } = resolveWorkerBaseUrl(settings);
  if (!baseUrl) {
    return { result, enriched: false };
  }

  const next = await enrichRepresentativeIfNeeded(result, baseUrl, entityType, mst, signal);
  const enriched = Boolean(
    (next.nguoiDaiDien && next.nguoiDaiDien !== result.nguoiDaiDien) ||
      (next.ngayDangKy && next.ngayDangKy !== result.ngayDangKy) ||
      (next.nganhNgheChinh && !result.nganhNgheChinh) ||
      (next.tenQuocTe && !result.tenQuocTe) ||
      (next.soDienThoai && !result.soDienThoai) ||
      (next.email && !result.email),
  );
  return { result: next, enriched };
}

async function fetchViaGdtPipeline(params: {
  baseUrl: string;
  mst: string;
  provider: ProviderMode;
  entityType: EntityType;
  settings: AppSettings;
  signal?: AbortSignal;
}): Promise<TaxLookupResult> {
  const { baseUrl, mst, provider, entityType, settings, signal } = params;
  const gdtCooldown = getGdtCooldownRemainingSec();
  if (gdtCooldown > 0) {
    throw new TaxApiError(
      `Cổng GDT đang trong thời gian nghỉ tránh chặn tần suất (còn ${gdtCooldown} giây).`,
      429,
      true,
      gdtCooldown,
      'task',
    );
  }

  const solverMode = settings.captchaSolverMode || 'local_first';

  if (solverMode !== 'worker_ai') {
    try {
      const localResult = await fetchTaxLookupViaLocalCaptcha({
        baseUrl,
        mst,
        provider,
        entityType,
        maxAttempts: solverMode === 'local_only' ? 3 : 2,
        signal,
      });
      return await enrichHybridWithDirectBrowser(localResult, provider, entityType, mst, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof TaxApiError && err.httpStatus === 429) {
        markGdtCooldown(err.retryAfterSec);
        throw err;
      }
      if (solverMode === 'local_first') {
        return fetchTaxLookupViaWorker({
          baseUrl,
          mst,
          provider,
          entityType,
          signal,
        });
      }
      throw err;
    }
  }

  return fetchTaxLookupViaWorker({
    baseUrl,
    mst,
    provider,
    entityType,
    signal,
  });
}

async function enrichHybridWithDirectBrowser(
  result: TaxLookupResult,
  provider: ProviderMode,
  entityType: EntityType,
  mst: string,
  signal?: AbortSignal,
): Promise<TaxLookupResult> {
  if (
    provider !== 'hybrid' ||
    entityType !== 'dn' ||
    !result.found ||
    (result.diaChi && result.tenQuocTe && result.nguoiDaiDien)
  ) {
    return result;
  }

  try {
    const direct = await fetchDirectMultiSourceCascade({
      mst,
      entityType,
      enrichWithEsgoo: false,
      signal,
    });
    const extra = direct.result;
    if (extra && extra.ok && extra.found) {
      return {
        ...result,
        source: 'HYBRID',
        tenChinhThuc: result.tenChinhThuc || extra.tenChinhThuc,
        tenQuocTe: result.tenQuocTe || extra.tenQuocTe,
        tenVietTat: result.tenVietTat || extra.tenVietTat,
        diaChi: result.diaChi || extra.diaChi,
        nguoiDaiDien: result.nguoiDaiDien || extra.nguoiDaiDien,
        tinhTrangGoc: result.tinhTrangGoc,
        mucDoRuiRo: result.mucDoRuiRo,
        coQuanThue: result.coQuanThue,
      };
    }
  } catch {
    // Bỏ qua lỗi bổ sung, giữ nguyên 100% dữ liệu GDT
  }
  return result;
}

async function fetchTaxLookupViaLocalCaptcha(params: {
  baseUrl: string;
  mst: string;
  provider: ProviderMode;
  entityType: EntityType;
  maxAttempts: number;
  signal?: AbortSignal;
}): Promise<TaxLookupResult> {
  const { baseUrl, mst, provider, entityType, maxAttempts, signal } = params;

  // Bước 1: Mở phiên GDT qua Worker để lấy Cookie + formMeta + ảnh CAPTCHA
  const sessionRes = await fetchJsonWithTimeout<GdtSessionResponse>(
    `${baseUrl}/api/gdt-session?entityType=${encodeURIComponent(entityType)}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    18000,
    signal,
  );

  if (sessionRes.status === 404) {
    throw new TaxApiError(
      'Cloudflare Worker hiện tại chưa cập nhật endpoint /api/gdt-session.',
      404,
      false,
    );
  }

  if (!sessionRes.ok || !sessionRes.data.ok || !sessionRes.data.imageDataUrl) {
    const retryable = sessionRes.status >= 500 || sessionRes.status === 429;
    const retryAfterSec =
      sessionRes.status === 429
        ? markGdtCooldown(sessionRes.data.retryAfterSec)
        : typeof sessionRes.data.retryAfterSec === 'number'
          ? sessionRes.data.retryAfterSec
          : undefined;
    throw new TaxApiError(
      sessionRes.data.error || `Không mở được phiên GDT (HTTP ${sessionRes.status}).`,
      sessionRes.status,
      retryable,
      retryAfterSec,
    );
  }

  let cookieHeader = sessionRes.data.cookieHeader || '';
  const formMeta = sessionRes.data.formMeta || {};
  let currentRawSvg = sessionRes.data.rawSvg || '';
  let currentImageDataUrl = sessionRes.data.imageDataUrl || '';
  let lastWarning = 'Không giải được mã CAPTCHA cục bộ sau nhiều lần thử.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw new TaxApiError('Đã dừng tra cứu theo yêu cầu.', 0, false);
    }

    if (attempt > 1) {
      await sleepWithAbort(1800, signal);
    }

    const isSvg = Boolean(
      currentRawSvg || currentImageDataUrl.toLowerCase().startsWith('data:image/svg+xml'),
    );
    const solved = await solveCaptchaLocally({
      rawSvg: currentRawSvg || undefined,
      imageDataUrl: currentImageDataUrl,
      expectedLength: isSvg ? 6 : 5,
      caseMode: isSvg ? 'upper' : 'lower',
    });

    const captchaCode = solved.code.trim();

    const submitRes = await fetchJsonWithTimeout<GdtSubmitResponse>(
      `${baseUrl}/api/gdt-submit`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          mst,
          entityType,
          provider,
          captchaCode,
          cookieHeader,
          formMeta,
          attempt,
          fetchNextCaptcha: attempt < maxAttempts,
          skipWorkerVietqr: true,
        }),
      },
      25000,
      signal,
    );

    const payload = submitRes.data;

    if (submitRes.ok && payload.ok) {
      return payload as TaxLookupResult;
    }

    if (payload.wrongCaptcha) {
      lastWarning =
        payload.warning ||
        `Sai mã CAPTCHA cục bộ lần ${attempt} (${solved.method}: "${captchaCode || 'rỗng'}").`;
      if (payload.cookieHeader) {
        cookieHeader = payload.cookieHeader;
      }
      if (payload.imageDataUrl || payload.rawSvg) {
        currentImageDataUrl = payload.imageDataUrl || '';
        currentRawSvg = payload.rawSvg || '';
        continue;
      }
      break;
    }

    const retryable =
      submitRes.status === 422 ||
      submitRes.status === 429 ||
      submitRes.status === 502 ||
      submitRes.status === 503 ||
      submitRes.status === 504;
    const retryAfterSec =
      submitRes.status === 429
        ? markGdtCooldown(payload.retryAfterSec)
        : typeof payload.retryAfterSec === 'number'
          ? payload.retryAfterSec
          : undefined;
    throw new TaxApiError(
      payload.warning || payload.error || `Lỗi từ Worker (HTTP ${submitRes.status}).`,
      submitRes.status,
      retryable,
      retryAfterSec,
    );
  }

  throw new TaxApiError(lastWarning, 422, true);
}

async function fetchTaxLookupViaWorker(params: {
  baseUrl: string;
  mst: string;
  provider: ProviderMode;
  entityType: EntityType;
  signal?: AbortSignal;
}): Promise<TaxLookupResult> {
  const { baseUrl, mst, provider, entityType, signal } = params;
  const query = new URLSearchParams({
    mst,
    provider,
    entityType,
  });
  const endpoint = `${baseUrl}/api/tax-lookup?${query.toString()}`;

  const res = await fetchJsonWithTimeout<
    TaxLookupResult & { error?: string; retryAfterSec?: number }
  >(
    endpoint,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    30000,
    signal,
  );

  const payload = res.data;
  if (!res.ok || !payload.ok) {
    const retryable =
      res.status === 422 ||
      res.status === 429 ||
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504;
    const retryAfterSec =
      res.status === 429
        ? markGdtCooldown(payload.retryAfterSec)
        : typeof payload.retryAfterSec === 'number'
          ? payload.retryAfterSec
          : undefined;
    throw new TaxApiError(
      payload.warning || payload.error || `Lỗi từ Worker (HTTP ${res.status}).`,
      res.status,
      retryable,
      retryAfterSec,
    );
  }

  return payload;
}

async function fetchJsonWithTimeout<T>(
  endpoint: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; data: T }> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      ...init,
      signal: controller.signal,
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const transientHttp = res.status >= 500 || res.status === 429 || res.status === 0;
      throw new TaxApiError(
        transientHttp
          ? `Cloudflare Worker hoặc cổng GDT tạm thời quá tải (HTTP ${res.status || 'network'}).`
          : 'Máy chủ không trả về JSON hợp lệ. Hãy kiểm tra URL Cloudflare Worker hoặc dùng nguồn Đa nguồn trực tiếp.',
        res.status,
        transientHttp,
        res.status === 429 ? 30 : undefined,
      );
    }

    const data = (await res.json()) as T;
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    if (err instanceof TaxApiError) throw err;
    if (signal?.aborted) {
      throw new TaxApiError('Đã dừng tra cứu theo yêu cầu.', 0, false);
    }
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    throw new TaxApiError(
      isTimeout
        ? `Quá thời gian chờ phản hồi từ Worker/GDT (${Math.round(timeoutMs / 1000)} giây).`
        : 'Lỗi kết nối mạng hoặc CORS tới Cloudflare Worker.',
      isTimeout ? 504 : 0,
      true,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('ABORTED'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('ABORTED'));
    };
    signal?.addEventListener('abort', onAbort);
  });
}
