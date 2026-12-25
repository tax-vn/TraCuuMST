import type {
  AppSettings,
  EntityType,
  ProviderMode,
  TaxLookupResult,
  WorkerHealthResponse,
} from '../types';
import { lookupDemoTaxResult } from '../data/demoData';

const SETTINGS_STORAGE_KEY = 'tracuums_pro_settings_v1';

export const DEFAULT_SETTINGS: AppSettings = {
  workerUrl: '',
  demoMode: true, // Tự động bật sẵn chế độ Demo khi chưa gắn Worker (theo lựa chọn người dùng)
  provider: 'hybrid',
  cacheDays: 7,
  suggestLeadingZero: true,
  gdtConcurrency: 1,
  gdtDelayMs: 1200,
  vietqrConcurrency: 2,
  vietqrDelayMs: 500,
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

  constructor(message: string, httpStatus = 0, retryable = false) {
    super(message);
    this.name = 'TaxApiError';
    this.httpStatus = httpStatus;
    this.retryable = retryable;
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
      timestamp: data.timestamp || new Date().toISOString(),
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      hasGeminiKey: false,
      hasCustomSolver: false,
      timestamp: new Date().toISOString(),
      error: isTimeout
        ? 'Quá thời gian kết nối (8 giây). Worker không phản hồi.'
        : 'Không thể kết nối tới Worker (kiểm tra URL, mạng hoặc cấu hình ALLOWED_ORIGIN CORS trên Cloudflare).',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gọi tra cứu 1 Mã số thuế (tự chuyển Chế độ Demo nếu bật demoMode).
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
  const query = new URLSearchParams({
    mst,
    provider,
    entityType,
  });
  const endpoint = `${baseUrl}/api/tax-lookup?${query.toString()}`;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 30000);

  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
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

    const payload = (await res.json()) as TaxLookupResult & { error?: string };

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
      );
    }

    return payload;
  } catch (err) {
    if (err instanceof TaxApiError) throw err;
    if (signal?.aborted) {
      throw new TaxApiError('Đã dừng tra cứu theo yêu cầu.', 0, false);
    }
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    throw new TaxApiError(
      isTimeout
        ? 'Quá thời gian chờ phản hồi từ Worker/GDT (30 giây).'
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
