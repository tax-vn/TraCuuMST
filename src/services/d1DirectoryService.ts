import type {
  AppSettings,
  CompanyEmailRecord,
  CompanyPhoneRecord,
  TaxLookupResult,
} from '../types';
import { auth } from './firebase';
import { resolveWorkerBaseUrl } from './taxApiClient';
import { classifyTaxStatus } from '../utils/taxStatusClassifier';
import { resolveTaxAuthority } from '../utils/taxAuthorityResolver';
import { formatRegistrationDate, resolveBusinessType } from '../utils/enterpriseClassifier';

export interface D1StatsResponse {
  ok: boolean;
  reachable: boolean;
  hasD1: boolean;
  totalBusinesses: number;
  withPhone: number;
  withEmail: number;
  lastImportedAt: string | null;
  schemaMissing?: boolean;
  error?: string;
}

export interface D1RawItem {
  mst: string;
  tenChinhThuc: string;
  diaChi: string;
  nguoiDaiDien: string;
  tinhTrangGoc: string;
  mucDoRuiRo?: TaxLookupResult['mucDoRuiRo'];
  loaiHinh: string;
  ngayDangKy: string;
  nganhNgheChinh: string;
  coQuanThue: string;
  updatedAt: string;
  hasEmail?: boolean;
  hasPhone?: boolean;
  email?: string;
  soDienThoai?: string;
}

export interface D1LookupHit {
  result: TaxLookupResult;
  emailRecord?: CompanyEmailRecord;
  phoneRecord?: CompanyPhoneRecord;
}

export interface D1ImportRowInput {
  mst: string;
  ten?: string;
  diaChi?: string;
  daiDien?: string;
  tinhTrang?: string;
  loaiHinh?: string;
  ngayDk?: string;
  nganhNghe?: string;
  coQuanThue?: string;
  email?: string;
  phone?: string;
  updatedAt?: string;
}

export interface D1ImportProgress {
  processed: number;
  total: number;
  upserted: number;
  skipped: number;
  errors: number;
}

export interface D1ImportSummary {
  totalUnique: number;
  upserted: number;
  skipped: number;
  errors: number;
  cancelled: boolean;
  errorMessage?: string;
}

// Tránh gọi lặp lại sang Worker chưa gắn D1 (cache trạng thái tạm 3 phút theo baseUrl)
const d1UnavailableByBaseUrl = new Map<string, number>();
const D1_NEGATIVE_CACHE_MS = 3 * 60 * 1000;

export function resetD1AvailabilityCache(): void {
  d1UnavailableByBaseUrl.clear();
}

function isD1TemporarilyUnavailable(baseUrl: string): boolean {
  const until = d1UnavailableByBaseUrl.get(baseUrl) || 0;
  return Date.now() < until;
}

function markD1TemporarilyUnavailable(baseUrl: string): void {
  d1UnavailableByBaseUrl.set(baseUrl, Date.now() + D1_NEGATIVE_CACHE_MS);
}

async function getFirebaseIdTokenSafe(): Promise<string> {
  try {
    const user = auth.currentUser;
    if (!user) return '';
    return await user.getIdToken();
  } catch {
    return '';
  }
}

function convertD1ItemToHit(item: D1RawItem): D1LookupHit {
  const mst = String(item.mst || '').trim();
  const tenChinhThuc = String(item.tenChinhThuc || '').trim();
  const diaChi = String(item.diaChi || '').trim();
  const tinhTrangGoc = String(item.tinhTrangGoc || '').trim();
  const mucDoRuiRo = tinhTrangGoc
    ? classifyTaxStatus(tinhTrangGoc)
    : item.mucDoRuiRo || 'CHUA_XAC_THUC';

  const result: TaxLookupResult = {
    ok: true,
    found: true,
    source: 'HYBRID',
    mst,
    tenChinhThuc,
    tenQuocTe: '',
    tenVietTat: '',
    diaChi,
    nguoiDaiDien: String(item.nguoiDaiDien || '').trim(),
    coQuanThue: resolveTaxAuthority(mst, diaChi, String(item.coQuanThue || '').trim()),
    ngayDangKy: formatRegistrationDate(item.ngayDangKy),
    loaiHinh: resolveBusinessType(tenChinhThuc, 'dn', mst, String(item.loaiHinh || '').trim()),
    nganhNgheChinh: String(item.nganhNgheChinh || '').trim() || undefined,
    email: item.email ? String(item.email).trim() : undefined,
    soDienThoai: item.soDienThoai ? String(item.soDienThoai).trim() : undefined,
    ngayThayDoiThongTin: String(item.updatedAt || '').trim(),
    tinhTrangGoc,
    mucDoRuiRo,
    captchaAttempts: 0,
    fetchedAt: new Date().toISOString(),
    warning: '',
  };

  const nowMs = Date.now();
  const emailRecord: CompanyEmailRecord | undefined = result.email
    ? {
        mst,
        email: result.email,
        note: 'Kho Cloudflare D1',
        source: 'lookup',
        updatedByEmail: 'd1-directory',
        updatedAtMs: nowMs,
      }
    : undefined;

  const phoneRecord: CompanyPhoneRecord | undefined = result.soDienThoai
    ? {
        mst,
        phone: result.soDienThoai,
        note: 'Kho Cloudflare D1',
        source: 'lookup',
        updatedByEmail: 'd1-directory',
        updatedAtMs: nowMs,
      }
    : undefined;

  return { result, emailRecord, phoneRecord };
}

function parseD1UpdatedTimestampMs(raw: string | undefined): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;

  // Hỗ trợ dạng dd/MM/yyyy
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmy) {
    const dt = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    return Number.isFinite(dt.getTime()) ? dt.getTime() : null;
  }

  // Hỗ trợ dạng YYYY-MM-DD hoặc YYYY-MM-DD HH:mm:ss(.SSS) hoặc ISO
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const dt = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isFinite(dt.getTime()) ? dt.getTime() : null;
  }

  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Kiểm tra xem bản ghi đọc từ Kho Cloudflare D1 đã cũ (quá ngưỡng d1RefreshDays)
 * hoặc thiếu thông tin cốt lõi (tên DN / tình trạng hoạt động thuế) hay chưa.
 */
export function isD1HitStale(hit: D1LookupHit, settings: AppSettings): boolean {
  const refreshDays = settings.d1RefreshDays ?? 90;
  if (refreshDays <= 0) return false;

  const r = hit.result;
  if (!r.tenChinhThuc || !r.tinhTrangGoc) return true;

  const updatedMs = parseD1UpdatedTimestampMs(r.ngayThayDoiThongTin);
  if (updatedMs === null) return true;

  const ageMs = Date.now() - updatedMs;
  // Nếu dữ liệu có mốc tương lai (VD: dữ liệu lịch thử nghiệm) thì coi là còn mới
  if (ageMs < 0) return false;
  return ageMs > refreshDays * 24 * 60 * 60 * 1000;
}

/**
 * Trộn kết quả vừa tra mới từ GDT/VietQR/MaSoThue với bản ghi D1 sẵn có:
 * - Ưu tiên thông tin trạng thái thuế/tên/địa chỉ/cơ quan thuế mới nhất vừa tra.
 * - Giữ lại các trường bổ sung (ngành nghề, đại diện, SĐT/Email đã phân quyền...) từ D1 nếu nguồn mới không trả về.
 */
export function mergeFreshResultWithD1Fallback(
  fresh: TaxLookupResult,
  d1Hit: D1LookupHit,
): TaxLookupResult {
  const d1 = d1Hit.result;
  return {
    ...fresh,
    tenChinhThuc: fresh.tenChinhThuc || d1.tenChinhThuc,
    diaChi: fresh.diaChi || d1.diaChi,
    nguoiDaiDien: fresh.nguoiDaiDien || d1.nguoiDaiDien,
    coQuanThue: fresh.coQuanThue || d1.coQuanThue,
    ngayDangKy: fresh.ngayDangKy || d1.ngayDangKy,
    loaiHinh: fresh.loaiHinh || d1.loaiHinh,
    nganhNgheChinh: fresh.nganhNgheChinh || d1.nganhNgheChinh,
    tinhTrangGoc: fresh.tinhTrangGoc || d1.tinhTrangGoc,
    mucDoRuiRo: fresh.tinhTrangGoc ? fresh.mucDoRuiRo : d1.mucDoRuiRo,
    email: fresh.email || d1.email,
    soDienThoai: fresh.soDienThoai || d1.soDienThoai,
    ngayThayDoiThongTin: fresh.ngayThayDoiThongTin || new Date().toISOString().slice(0, 10),
  };
}

/**
 * Đọc thống kê Kho D1 từ Worker (chỉ tốn 4 rows read trên bảng d1_meta, 0 full-table scan).
 */
export async function fetchD1Stats(
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<D1StatsResponse> {
  const { baseUrl } = resolveWorkerBaseUrl(settings);
  if (!baseUrl) {
    return {
      ok: false,
      reachable: false,
      hasD1: false,
      totalBusinesses: 0,
      withPhone: 0,
      withEmail: 0,
      lastImportedAt: null,
      error: 'Chưa cấu hình URL Cloudflare Worker.',
    };
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`${baseUrl}/api/d1-stats`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (res.status === 404) {
      markD1TemporarilyUnavailable(baseUrl);
      return {
        ok: false,
        reachable: true,
        hasD1: false,
        totalBusinesses: 0,
        withPhone: 0,
        withEmail: 0,
        lastImportedAt: null,
        error: 'Cloudflare Worker chưa cập nhật mã mới nhất có hỗ trợ Kho D1 (/api/d1-stats).',
      };
    }
    const data = (await res.json()) as Partial<D1StatsResponse>;
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        reachable: true,
        hasD1: false,
        totalBusinesses: 0,
        withPhone: 0,
        withEmail: 0,
        lastImportedAt: null,
        error: data.error || `Worker phản hồi lỗi HTTP ${res.status}.`,
      };
    }

    if (data.hasD1) {
      d1UnavailableByBaseUrl.delete(baseUrl);
    } else {
      markD1TemporarilyUnavailable(baseUrl);
    }

    return {
      ok: true,
      reachable: true,
      hasD1: Boolean(data.hasD1),
      totalBusinesses: Number(data.totalBusinesses || 0) || 0,
      withPhone: Number(data.withPhone || 0) || 0,
      withEmail: Number(data.withEmail || 0) || 0,
      lastImportedAt: data.lastImportedAt || null,
      schemaMissing: Boolean(data.schemaMissing),
    };
  } catch {
    return {
      ok: false,
      reachable: false,
      hasD1: false,
      totalBusinesses: 0,
      withPhone: 0,
      withEmail: 0,
      lastImportedAt: null,
      error: 'Không kết nối được tới Worker /api/d1-stats.',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Yêu cầu Worker đếm lại chính xác tổng DN, SĐT, Email từ bảng businesses và cập nhật vào d1_meta (chỉ Admin chính).
 */
export async function recountD1Stats(
  settings: AppSettings,
): Promise<D1StatsResponse & { unsupportedByWorker?: boolean }> {
  const { baseUrl } = resolveWorkerBaseUrl(settings);
  if (!baseUrl) {
    return {
      ok: false,
      reachable: false,
      hasD1: false,
      totalBusinesses: 0,
      withPhone: 0,
      withEmail: 0,
      lastImportedAt: null,
      error: 'Chưa cấu hình URL Cloudflare Worker.',
    };
  }

  const token = await getFirebaseIdTokenSafe();
  if (!token) {
    return {
      ok: false,
      reachable: true,
      hasD1: true,
      totalBusinesses: 0,
      withPhone: 0,
      withEmail: 0,
      lastImportedAt: null,
      error: 'Vui lòng đăng nhập tài khoản Quản trị chính để đồng bộ bộ đếm D1.',
    };
  }

  try {
    const res = await fetch(`${baseUrl}/api/d1-import`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action: 'recount_meta' }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<D1StatsResponse>;
    if (res.status === 400 && (data.error || '').includes('rows')) {
      return {
        ok: false,
        reachable: true,
        hasD1: true,
        totalBusinesses: 0,
        withPhone: 0,
        withEmail: 0,
        lastImportedAt: null,
        unsupportedByWorker: true,
        error: 'Cloudflare Worker đang chạy bản cũ chưa hỗ trợ tự đếm lại (recount_meta).',
      };
    }
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        reachable: true,
        hasD1: Boolean(data.hasD1),
        totalBusinesses: 0,
        withPhone: 0,
        withEmail: 0,
        lastImportedAt: null,
        error: data.error || `Worker phản hồi lỗi HTTP ${res.status}.`,
      };
    }
    resetD1AvailabilityCache();
    return {
      ok: true,
      reachable: true,
      hasD1: Boolean(data.hasD1),
      totalBusinesses: Number(data.totalBusinesses || 0) || 0,
      withPhone: Number(data.withPhone || 0) || 0,
      withEmail: Number(data.withEmail || 0) || 0,
      lastImportedAt: data.lastImportedAt || null,
      schemaMissing: Boolean(data.schemaMissing),
    };
  } catch {
    return {
      ok: false,
      reachable: false,
      hasD1: false,
      totalBusinesses: 0,
      withPhone: 0,
      withEmail: 0,
      lastImportedAt: null,
      error: 'Không kết nối được tới Worker /api/d1-import.',
    };
  }
}

/**
 * Tra cứu 1 MST siêu tốc từ Kho Cloudflare D1 (1 row read theo PRIMARY KEY ~20–50ms).
 * Tự gửi Firebase ID Token (nếu đã đăng nhập) để Worker kiểm tra phân quyền SĐT/Email phía máy chủ.
 */
export async function lookupMstFromD1(
  mst: string,
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<D1LookupHit | null> {
  const { baseUrl } = resolveWorkerBaseUrl(settings);
  if (!baseUrl || isD1TemporarilyUnavailable(baseUrl)) return null;

  const cleanMst = String(mst || '').trim();
  if (!cleanMst) return null;

  const token = await getFirebaseIdTokenSafe();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(`${baseUrl}/api/d1-lookup?mst=${encodeURIComponent(cleanMst)}`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (res.status === 404) {
      markD1TemporarilyUnavailable(baseUrl);
      return null;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      hasD1?: boolean;
      found?: boolean;
      item?: D1RawItem | null;
    };
    if (!data.hasD1) {
      markD1TemporarilyUnavailable(baseUrl);
      return null;
    }
    if (!data.ok || !data.found || !data.item) return null;
    return convertD1ItemToHit(data.item);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Tra cứu lô nhiều MST cùng lúc từ Kho Cloudflare D1 (tối đa 80 MST/request — 1 truy vấn SQL IN).
 */
export async function batchLookupMstsFromD1(
  msts: string[],
  settings: AppSettings,
  signal?: AbortSignal,
): Promise<Record<string, D1LookupHit>> {
  const out: Record<string, D1LookupHit> = {};
  const { baseUrl } = resolveWorkerBaseUrl(settings);
  if (!baseUrl || msts.length === 0 || isD1TemporarilyUnavailable(baseUrl)) {
    return out;
  }

  const unique = Array.from(new Set(msts.map((m) => String(m || '').trim()).filter(Boolean)));
  if (unique.length === 0) return out;

  const token = await getFirebaseIdTokenSafe();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const CHUNK_SIZE = 80;
  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    if (signal?.aborted || isD1TemporarilyUnavailable(baseUrl)) break;
    const chunk = unique.slice(i, i + CHUNK_SIZE);

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort);
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(`${baseUrl}/api/d1-batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ msts: chunk }),
        signal: controller.signal,
      });
      if (res.status === 404) {
        markD1TemporarilyUnavailable(baseUrl);
        break;
      }
      if (!res.ok) continue;
      const data = (await res.json()) as {
        ok?: boolean;
        hasD1?: boolean;
        items?: Record<string, D1RawItem>;
      };
      if (!data.hasD1) {
        markD1TemporarilyUnavailable(baseUrl);
        break;
      }
      if (data.ok && data.items) {
        for (const [mstKey, rawItem] of Object.entries(data.items)) {
          if (rawItem) {
            out[mstKey] = convertD1ItemToHit(rawItem);
          }
        }
      }
    } catch {
      // Bỏ qua lỗi mạng thoáng qua, hàng đợi sẽ tiếp tục nguồn dự phòng
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  return out;
}

/**
 * Nạp lô dữ liệu doanh nghiệp từ trình duyệt lên Cloudflare D1 (chỉ Admin chính).
 * Tự khử trùng MST phía client trước khi gửi, mỗi lô 250 dòng an toàn cho Worker.
 */
export async function importBusinessesToD1(params: {
  rows: D1ImportRowInput[];
  settings: AppSettings;
  signal?: AbortSignal;
  onProgress?: (progress: D1ImportProgress) => void;
}): Promise<D1ImportSummary> {
  const { rows, settings, signal, onProgress } = params;
  const { baseUrl } = resolveWorkerBaseUrl(settings);
  if (!baseUrl) {
    return {
      totalUnique: 0,
      upserted: 0,
      skipped: rows.length,
      errors: rows.length,
      cancelled: false,
      errorMessage: 'Chưa cấu hình URL Cloudflare Worker trong Cài đặt Worker.',
    };
  }

  const token = await getFirebaseIdTokenSafe();
  if (!token) {
    return {
      totalUnique: 0,
      upserted: 0,
      skipped: rows.length,
      errors: rows.length,
      cancelled: false,
      errorMessage: 'Vui lòng đăng nhập tài khoản Quản trị chính (Google) để nạp dữ liệu vào D1.',
    };
  }

  // Khử trùng MST trước khi gửi để tiết kiệm tối đa lượt ghi D1
  const dedup = new Map<string, D1ImportRowInput>();
  let preSkipped = 0;
  for (const r of rows) {
    let mst = String(r.mst || '').replace(/\s+/g, '').trim();
    if (/^\d+\.0+$/.test(mst)) mst = mst.replace(/\.0+$/, '');
    if (/^\d{13}$/.test(mst)) mst = `${mst.slice(0, 10)}-${mst.slice(10)}`;
    if (/^\d{9}$/.test(mst)) mst = `0${mst}`;
    const digits = mst.replace(/\D/g, '');
    if (!/^[0-9\-]{10,14}$/.test(mst) || (digits.length !== 10 && digits.length !== 12 && digits.length !== 13)) {
      preSkipped += 1;
      continue;
    }

    const prev = dedup.get(mst);
    if (!prev) {
      dedup.set(mst, { ...r, mst });
    } else {
      dedup.set(mst, {
        mst,
        ten: r.ten || prev.ten,
        diaChi: r.diaChi || prev.diaChi,
        daiDien: r.daiDien || prev.daiDien,
        tinhTrang: r.tinhTrang || prev.tinhTrang,
        loaiHinh: r.loaiHinh || prev.loaiHinh,
        ngayDk: r.ngayDk || prev.ngayDk,
        nganhNghe: r.nganhNghe || prev.nganhNghe,
        coQuanThue: r.coQuanThue || prev.coQuanThue,
        email: r.email || prev.email,
        phone: r.phone || prev.phone,
        updatedAt: r.updatedAt || prev.updatedAt,
      });
    }
  }

  const uniqueRows = Array.from(dedup.values());
  let processed = 0;
  let upserted = 0;
  let skipped = preSkipped;
  let errors = 0;
  let cancelled = false;
  let lastErrorMsg = '';

  onProgress?.({
    processed: 0,
    total: uniqueRows.length,
    upserted: 0,
    skipped,
    errors: 0,
  });

  const CHUNK_SIZE = 250;
  for (let i = 0; i < uniqueRows.length; i += CHUNK_SIZE) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }

    const chunk = uniqueRows.slice(i, i + CHUNK_SIZE);
    try {
      const freshToken = (await getFirebaseIdTokenSafe()) || token;
      const res = await fetch(`${baseUrl}/api/d1-import`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({ rows: chunk }),
        signal,
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        upserted?: number;
        skipped?: number;
        error?: string;
      };

      if (!res.ok || !data.ok) {
        errors += chunk.length;
        lastErrorMsg = data.error || `Lỗi nạp D1 (HTTP ${res.status}).`;
        // Nếu 403 / 503 (không đủ quyền hoặc chưa gắn MST_D1) thì dừng ngay không lặp vô ích
        if (res.status === 403 || res.status === 503 || res.status === 404) {
          processed += chunk.length;
          onProgress?.({ processed, total: uniqueRows.length, upserted, skipped, errors });
          break;
        }
      } else {
        upserted += Number(data.upserted || 0);
        skipped += Number(data.skipped || 0);
      }
    } catch (err) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      errors += chunk.length;
      lastErrorMsg = err instanceof Error ? err.message : 'Lỗi kết nối tới Worker /api/d1-import.';
    }

    processed += chunk.length;
    onProgress?.({ processed, total: uniqueRows.length, upserted, skipped, errors });
  }

  // Cập nhật lại cờ sẵn sàng & bộ đếm nếu có bản ghi mới được nạp thành công
  if (upserted > 0 && !cancelled) {
    resetD1AvailabilityCache();
    try {
      const currentStats = await fetchD1Stats(settings);
      const addedPhones = uniqueRows.filter((r) => Boolean(r.phone)).length;
      const addedEmails = uniqueRows.filter((r) => Boolean(r.email)).length;
      const freshToken = (await getFirebaseIdTokenSafe()) || token;
      await fetch(`${baseUrl}/api/d1-import`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({
          action: 'update_meta',
          totalBusinesses: Math.max(currentStats.totalBusinesses, upserted),
          withPhone: Math.max(currentStats.withPhone, addedPhones),
          withEmail: Math.max(currentStats.withEmail, addedEmails),
        }),
      });
    } catch {
      // Không chặn kết quả nạp chính
    }
  }

  return {
    totalUnique: uniqueRows.length,
    upserted,
    skipped,
    errors,
    cancelled,
    errorMessage: lastErrorMsg || undefined,
  };
}

/* ============================================================================
 * TỰ ĐỘNG ĐỒNG BỘ DỮ LIỆU MỚI LÊN CLOUDFLARE D1 (/api/d1-sync — GOM LÔ, CHỐNG TRÙNG)
 * ========================================================================== */

let activeD1SyncSettings: AppSettings | null = null;
const d1SyncBuffer = new Map<string, D1ImportRowInput>();
let d1SyncFlushTimer: ReturnType<typeof setTimeout> | null = null;
let d1SyncInFlight = false;
const d1SyncCooldownByBaseUrl = new Map<string, number>();

// Hàng đợi làm mới phía máy chủ (/api/d1-refresh) dành cho khách chưa đăng nhập (chỉ gửi mã MST, Worker tự xác thực & ghi D1)
const guestD1RefreshBuffer = new Set<string>();
const guestD1RefreshedSessionSet = new Set<string>();
let guestD1FlushTimer: ReturnType<typeof setTimeout> | null = null;
let guestD1InFlight = false;
const guestD1CooldownByBaseUrl = new Map<string, number>();

let d1UnloadHookAttached = false;

export function setActiveD1SyncSettings(settings: AppSettings): void {
  activeD1SyncSettings = settings;
}

export function taxResultToD1SyncRow(result: TaxLookupResult): D1ImportRowInput | null {
  if (!result || !result.ok || !result.found) return null;
  const mst = String(result.mst || '').trim();
  if (!mst) return null;
  return {
    mst,
    ten: String(result.tenChinhThuc || '').trim() || undefined,
    diaChi: String(result.diaChi || '').trim() || undefined,
    daiDien: String(result.nguoiDaiDien || '').trim() || undefined,
    tinhTrang: String(result.tinhTrangGoc || '').trim() || undefined,
    loaiHinh: String(result.loaiHinh || '').trim() || undefined,
    ngayDk: String(result.ngayDangKy || '').trim() || undefined,
    nganhNghe: String(result.nganhNgheChinh || '').trim() || undefined,
    coQuanThue: String(result.coQuanThue || '').trim() || undefined,
    email: String(result.email || '').trim() || undefined,
    phone: String(result.soDienThoai || '').trim() || undefined,
    // Luôn đóng dấu ngày đồng bộ thực tế để tránh mốc ngày thay đổi cũ gây lặp lại làm mới D1
    updatedAt: new Date().toISOString().slice(0, 10),
  };
}

function mergeQueuedD1Row(prev: D1ImportRowInput | undefined, next: D1ImportRowInput): D1ImportRowInput {
  if (!prev) return { ...next };
  return {
    mst: next.mst,
    ten: next.ten || prev.ten,
    diaChi: next.diaChi || prev.diaChi,
    daiDien: next.daiDien || prev.daiDien,
    tinhTrang: next.tinhTrang || prev.tinhTrang,
    loaiHinh: next.loaiHinh || prev.loaiHinh,
    ngayDk: next.ngayDk || prev.ngayDk,
    nganhNghe: next.nganhNghe || prev.nganhNghe,
    coQuanThue: next.coQuanThue || prev.coQuanThue,
    email: next.email || prev.email,
    phone: next.phone || prev.phone,
    updatedAt: next.updatedAt || prev.updatedAt,
  };
}

function ensureD1UnloadFlushHook(): void {
  if (d1UnloadHookAttached || typeof window === 'undefined') return;
  d1UnloadHookAttached = true;
  const onHide = () => {
    if (d1SyncBuffer.size > 0) {
      void flushD1AutoSyncNow();
    }
    if (guestD1RefreshBuffer.size > 0) {
      void flushGuestD1RefreshNow();
    }
  };
  window.addEventListener('pagehide', onHide);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onHide();
  });
}

function queueGuestServerRefreshMst(mst: string): void {
  if (!mst || guestD1RefreshedSessionSet.has(mst)) return;
  guestD1RefreshedSessionSet.add(mst);
  guestD1RefreshBuffer.add(mst);
  ensureD1UnloadFlushHook();

  if (guestD1RefreshBuffer.size >= 2) {
    if (guestD1FlushTimer) {
      clearTimeout(guestD1FlushTimer);
      guestD1FlushTimer = null;
    }
    void flushGuestD1RefreshNow();
    return;
  }

  if (!guestD1FlushTimer) {
    guestD1FlushTimer = setTimeout(() => {
      guestD1FlushTimer = null;
      void flushGuestD1RefreshNow();
    }, 900);
  }
}

export async function flushGuestD1RefreshNow(settingsOverride?: AppSettings): Promise<void> {
  if (settingsOverride) {
    activeD1SyncSettings = settingsOverride;
  }
  if (guestD1InFlight || guestD1RefreshBuffer.size === 0 || !activeD1SyncSettings) return;

  const { baseUrl } = resolveWorkerBaseUrl(activeD1SyncSettings);
  if (!baseUrl || isD1TemporarilyUnavailable(baseUrl)) {
    guestD1RefreshBuffer.clear();
    return;
  }

  const cooldownUntil = guestD1CooldownByBaseUrl.get(baseUrl) || 0;
  if (Date.now() < cooldownUntil) {
    guestD1RefreshBuffer.clear();
    return;
  }

  guestD1InFlight = true;
  try {
    while (guestD1RefreshBuffer.size > 0) {
      const batch = Array.from(guestD1RefreshBuffer).slice(0, 2);
      for (const m of batch) {
        guestD1RefreshBuffer.delete(m);
      }

      const res = await fetch(`${baseUrl}/api/d1-refresh`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ msts: batch }),
        keepalive: true,
      });

      if (res.status === 404) {
        guestD1CooldownByBaseUrl.set(baseUrl, Date.now() + D1_NEGATIVE_CACHE_MS);
        guestD1RefreshBuffer.clear();
        break;
      }

      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { hasD1?: boolean };
        if (data.hasD1 === false) {
          markD1TemporarilyUnavailable(baseUrl);
          guestD1RefreshBuffer.clear();
          break;
        }
      }
    }
  } catch {
    // Bỏ qua lỗi mạng thoáng qua, không ảnh hưởng luồng tra cứu chính của người dùng
  } finally {
    guestD1InFlight = false;
  }
}

/**
 * Đẩy 1 bản ghi doanh nghiệp/liên hệ mới vào hàng đợi gom lô đồng bộ tự động lên Cloudflare D1.
 * - Khi đã đăng nhập: gom lô gọi POST /api/d1-sync (kèm token RBAC kiểm soát quyền SĐT/Email phía Worker).
 * - Khi chưa đăng nhập (khách): chỉ gửi mã MST lên POST /api/d1-refresh để Worker tự xác thực từ nguồn gốc rồi ghi D1 (Zero-Trust).
 */
export function queueBusinessSyncToD1(
  row: D1ImportRowInput | null | undefined,
  settingsOverride?: AppSettings,
): void {
  if (settingsOverride) {
    activeD1SyncSettings = settingsOverride;
  }
  if (!row || !row.mst) return;
  const mst = String(row.mst).replace(/\s+/g, '').trim();
  if (!mst) return;

  // Chế độ khách chưa đăng nhập -> gửi riêng mã MST để Worker tự tra nguồn chuẩn & đồng bộ vào D1
  if (!auth.currentUser) {
    queueGuestServerRefreshMst(mst);
    return;
  }

  // Bỏ qua nếu bản ghi hoàn toàn không có thông tin gì ngoài MST
  const hasAnyField = Boolean(
    row.ten ||
      row.diaChi ||
      row.daiDien ||
      row.tinhTrang ||
      row.loaiHinh ||
      row.ngayDk ||
      row.nganhNghe ||
      row.coQuanThue ||
      row.email ||
      row.phone,
  );
  if (!hasAnyField) return;

  ensureD1UnloadFlushHook();
  d1SyncBuffer.set(mst, mergeQueuedD1Row(d1SyncBuffer.get(mst), { ...row, mst }));

  if (d1SyncBuffer.size >= 25) {
    if (d1SyncFlushTimer) {
      clearTimeout(d1SyncFlushTimer);
      d1SyncFlushTimer = null;
    }
    void flushD1AutoSyncNow();
    return;
  }

  if (!d1SyncFlushTimer) {
    d1SyncFlushTimer = setTimeout(() => {
      d1SyncFlushTimer = null;
      void flushD1AutoSyncNow();
    }, 1200);
  }
}

export async function flushD1AutoSyncNow(settingsOverride?: AppSettings): Promise<void> {
  if (settingsOverride) {
    activeD1SyncSettings = settingsOverride;
  }
  if (d1SyncInFlight || d1SyncBuffer.size === 0 || !activeD1SyncSettings) return;

  const { baseUrl } = resolveWorkerBaseUrl(activeD1SyncSettings);
  if (!baseUrl || isD1TemporarilyUnavailable(baseUrl)) {
    d1SyncBuffer.clear();
    return;
  }

  const cooldownUntil = d1SyncCooldownByBaseUrl.get(baseUrl) || 0;
  if (Date.now() < cooldownUntil) {
    d1SyncBuffer.clear();
    return;
  }

  const token = await getFirebaseIdTokenSafe();
  if (!token) {
    d1SyncBuffer.clear();
    return;
  }

  d1SyncInFlight = true;
  try {
    while (d1SyncBuffer.size > 0) {
      const batch = Array.from(d1SyncBuffer.values()).slice(0, 80);
      for (const item of batch) {
        d1SyncBuffer.delete(item.mst);
      }

      const freshToken = (await getFirebaseIdTokenSafe()) || token;
      const res = await fetch(`${baseUrl}/api/d1-sync`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({ rows: batch }),
        keepalive: batch.length <= 20,
      });

      if (res.status === 404 || res.status === 403) {
        d1SyncCooldownByBaseUrl.set(baseUrl, Date.now() + D1_NEGATIVE_CACHE_MS);
        d1SyncBuffer.clear();
        break;
      }

      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { hasD1?: boolean };
        if (data.hasD1 === false) {
          markD1TemporarilyUnavailable(baseUrl);
          d1SyncBuffer.clear();
          break;
        }
      }
    }
  } catch {
    // Bỏ qua lỗi mạng thoáng qua, không ảnh hưởng luồng tra cứu chính của người dùng
  } finally {
    d1SyncInFlight = false;
  }
}

