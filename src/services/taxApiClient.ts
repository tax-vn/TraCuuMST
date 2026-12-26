import type {
  AppSettings,
  EntityType,
  ProviderMode,
  TaxLookupResult,
  WorkerHealthResponse,
} from '../types';
import { lookupDemoTaxResult } from '../data/demoData';
import { solveCaptchaLocally } from '../utils/localCaptchaSolver';

const SETTINGS_STORAGE_KEY = 'tracuums_pro_settings_v1';

export const DEFAULT_SETTINGS: AppSettings = {
  workerUrl: '',
  demoMode: true, // Tự động bật sẵn chế độ Demo khi chưa gắn Worker (theo lựa chọn người dùng)
  provider: 'hybrid',
  captchaSolverMode: 'local_first', // Ưu tiên giải cục bộ 2 tầng, dự phòng Worker AI nếu có
  cacheDays: 7,
  suggestLeadingZero: true,
  gdtConcurrency: 1,
  gdtDelayMs: 2500, // Giãn cách 2.5s giữa các MST để tránh cổng GDT báo HTTP 429
  vietqrConcurrency: 2,
  vietqrDelayMs: 600,
};

export function loadAppSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      const envUrl = getEnvApiBaseUrl();
      return {
        ...DEFAULT_SETTINGS,
        // Nếu đã cấu hình sẵn biến môi trường VITE_API_BASE_URL khi build -> tự tắt Demo
        demoMode: !envUrl,
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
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

export function getEnvApiBaseUrl(): string {
  const val = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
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

  constructor(message: string, httpStatus = 0, retryable = false, retryAfterSec?: number) {
    super(message);
    this.name = 'TaxApiError';
    this.httpStatus = httpStatus;
    this.retryable = retryable;
    this.retryAfterSec = retryAfterSec;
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
      hasCustomSolver: Boolean(data.hasCustomSolver),
      supportsLocalSession: Boolean(data.supportsLocalSession),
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

/**
 * Gọi trực tiếp VietQR Business API từ IP trình duyệt của người dùng
 * để tránh hoàn toàn lỗi HTTP 429 do IP chia sẻ của Cloudflare Workers.
 */
async function fetchVietQRDirectFromBrowser(
  mst: string,
  signal?: AbortSignal,
): Promise<TaxLookupResult> {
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

    if (res.status === 429) {
      const retryHeader = Number(res.headers.get('retry-after'));
      const retryAfterSec = Number.isFinite(retryHeader) && retryHeader > 0 ? Math.ceil(retryHeader) : 30;
      throw new TaxApiError(
        `VietQR API đang giới hạn tần suất (HTTP 429). Tự động tạm nghỉ ${retryAfterSec} giây rồi tra tiếp.`,
        429,
        true,
        retryAfterSec,
      );
    }

    if (!res.ok) {
      throw new TaxApiError(`VietQR API phản hồi lỗi HTTP ${res.status}.`, res.status, res.status >= 500);
    }

    const json = (await res.json()) as {
      code?: string;
      data?: {
        id?: string;
        name?: string;
        internationalName?: string;
        shortName?: string;
        address?: string;
      };
    };

    if (json?.code === '00' && json?.data) {
      const d = json.data;
      return {
        ok: true,
        found: true,
        source: 'VIETQR',
        mst: String(d.id || mst).trim(),
        tenChinhThuc: String(d.name || '').trim(),
        tenQuocTe: String(d.internationalName || '').trim(),
        tenVietTat: String(d.shortName || '').trim(),
        diaChi: String(d.address || '').trim(),
        nguoiDaiDien: '',
        coQuanThue: '',
        ngayThayDoiThongTin: '',
        tinhTrangGoc: '',
        // BẮT BUỘC CHUA_XAC_THUC — tuyệt đối không tự gắn nhãn HOAT_DONG từ VietQR
        mucDoRuiRo: 'CHUA_XAC_THUC',
        captchaAttempts: 0,
        fetchedAt: new Date().toISOString(),
        warning:
          'Dữ liệu từ VietQR chưa bao gồm trạng thái hoạt động thuế từ Tổng cục Thuế.',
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
 * Gọi tra cứu 1 Mã số thuế (tự chuyển Chế độ Demo nếu bật demoMode).
 * - Nguồn VietQR: gọi trực tiếp từ IP trình duyệt (tránh 429 IP dùng chung của Cloudflare).
 * - Nguồn GDT / HYBRID: ưu tiên giải CAPTCHA cục bộ trên trình duyệt (SVG Vector + Tesseract.js).
 */
export async function fetchTaxLookup(params: {
  mst: string;
  provider: ProviderMode;
  entityType: EntityType;
  settings: AppSettings;
  signal?: AbortSignal;
}): Promise<TaxLookupResult> {
  const { mst, provider, entityType, settings, signal } = params;

  // Chế độ Demo cục bộ — không bao giờ lỗi trắng trang trên môi trường tĩnh
  if (settings.demoMode) {
    await sleepWithAbort(140, signal);
    return lookupDemoTaxResult(mst, provider, entityType);
  }

  const { baseUrl } = resolveWorkerBaseUrl(settings);

  // Nguồn VietQR: không gọi cho CCCD 12 số; ưu tiên gọi thẳng từ IP trình duyệt của người dùng
  if (provider === 'vietqr') {
    if (entityType === 'cn') {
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
          'VietQR chỉ hỗ trợ MST doanh nghiệp (10/13 số). Hãy chọn nguồn Kết hợp hoặc Tổng cục Thuế để tra CCCD cá nhân 12 số.',
      };
    }

    try {
      return await fetchVietQRDirectFromBrowser(mst, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      // Nếu chính VietQR báo 429 -> trả thẳng 429 để hàng đợi tự tạm nghỉ, không bắn tiếp lên Worker
      if (err instanceof TaxApiError && err.httpStatus === 429) {
        throw err;
      }
      // Dự phòng qua Worker nếu trình duyệt bị tường lửa chặn api.vietqr.io
      return fetchTaxLookupViaWorker({
        baseUrl,
        mst,
        provider,
        entityType,
        signal,
      });
    }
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
      return await enrichHybridWithBrowserVietQR(localResult, provider, entityType, mst, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      // Nếu cổng GDT đang báo HTTP 429 -> dừng ngay, KHÔNG gọi tiếp Worker để tránh bị chặn nặng hơn
      if (err instanceof TaxApiError && err.httpStatus === 429) {
        throw err;
      }
      // Nếu người dùng chọn chế độ local_first -> chỉ dự phòng sang Worker AI khi cục bộ không đọc được ảnh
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

async function enrichHybridWithBrowserVietQR(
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
    (result.diaChi && result.tenQuocTe && result.tenVietTat)
  ) {
    return result;
  }

  try {
    const vq = await fetchVietQRDirectFromBrowser(mst, signal);
    if (vq.ok && vq.found) {
      return {
        ...result,
        source: 'HYBRID',
        tenChinhThuc: result.tenChinhThuc || vq.tenChinhThuc,
        tenQuocTe: result.tenQuocTe || vq.tenQuocTe,
        tenVietTat: result.tenVietTat || vq.tenVietTat,
        diaChi: result.diaChi || vq.diaChi,
        tinhTrangGoc: result.tinhTrangGoc,
        mucDoRuiRo: result.mucDoRuiRo,
        coQuanThue: result.coQuanThue,
      };
    }
  } catch {
    // Bỏ qua lỗi bổ sung VietQR, giữ nguyên 100% dữ liệu GDT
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
      'Cloudflare Worker hiện tại chưa cập nhật endpoint /api/gdt-session. Hãy đẩy bản mới nhất lên GitHub/Cloudflare để giải CAPTCHA cục bộ.',
      404,
      false,
    );
  }

  if (!sessionRes.ok || !sessionRes.data.ok || !sessionRes.data.imageDataUrl) {
    const retryable = sessionRes.status >= 500 || sessionRes.status === 429;
    throw new TaxApiError(
      sessionRes.data.error || `Không mở được phiên GDT (HTTP ${sessionRes.status}).`,
      sessionRes.status,
      retryable,
      typeof sessionRes.data.retryAfterSec === 'number'
        ? sessionRes.data.retryAfterSec
        : sessionRes.status === 429
          ? 30
          : undefined,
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

    // Nghỉ lịch sự 1.8 giây trước các lần thử lại để tránh cổng GDT báo HTTP 429
    if (attempt > 1) {
      await sleepWithAbort(1800, signal);
    }

    // Bước 2: Giải CAPTCHA 100% cục bộ bằng Pipeline 2 tầng (SVG Template -> Tesseract.js)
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

    // Bước 3: Gửi mã CAPTCHA đã giải lên Worker để POST tới GDT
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
    throw new TaxApiError(
      payload.warning || payload.error || `Lỗi từ Worker (HTTP ${submitRes.status}).`,
      submitRes.status,
      retryable,
      typeof payload.retryAfterSec === 'number'
        ? payload.retryAfterSec
        : submitRes.status === 429
          ? 30
          : undefined,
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
    throw new TaxApiError(
      payload.warning || payload.error || `Lỗi từ Worker (HTTP ${res.status}).`,
      res.status,
      retryable,
      typeof payload.retryAfterSec === 'number' ? payload.retryAfterSec : undefined,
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
      throw new TaxApiError(
        'Máy chủ không trả về JSON hợp lệ. Hãy kiểm tra URL Cloudflare Worker hoặc bật Chế độ Demo.',
        res.status,
        false,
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
