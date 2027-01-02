import {
  DKKD_TAB_MAP,
  type AppSettings,
  type CompanyEmailRecord,
  type CompanyPhoneRecord,
  type DkkdAnnouncementRaw,
  type DkkdAnnouncementRecord,
  type DkkdBufferStatus,
  type DkkdCronRunResponse,
  type DkkdEnrichProvider,
  type DkkdPdfExtractResult,
  type DkkdScanMode,
  type DkkdTabId,
  type EffectivePermissions,
  type TaxLookupResult,
} from '../types';
import { validateAndNormalizeMst } from '../utils/mstValidator';
import { resolveTaxAuthority } from '../utils/taxAuthorityResolver';
import { resolveBusinessType } from '../utils/enterpriseClassifier';
import { parseDkkdPdfWithVisionFallback } from '../utils/dkkdPdfParser';
import {
  fetchTaxLookup,
  resolveWorkerBaseUrl,
  sleepWithAbort,
  TaxApiError,
} from './taxApiClient';
import { auth } from './firebase';

async function getDkkdAuthHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  try {
    const token = await auth.currentUser?.getIdToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Bỏ qua nếu chưa đăng nhập; Worker sẽ trả 403 cho endpoint quản trị
  }
  return headers;
}
import {
  addDkkdScanLog,
  attachDkkdMetaToExistingMst,
  getMstCacheRecord,
  persistExtractedPdfContactToSecureVault,
  updateDkkdAnnouncementState,
  upsertDkkdAnnouncement,
  upsertMstFromDkkd,
} from './dkkdRepository';

export interface DkkdWorkerScanResponse {
  ok: boolean;
  tab: DkkdTabId;
  page: number;
  pagesScanned?: number[];
  requestedPages?: number;
  scanStrategy?: 'default' | 'multi_slice';
  slicesAttempted?: number;
  slicesSucceeded?: number;
  sliceAddedCount?: number;
  sliceLabels?: string[];
  sliceNote?: string;
  totalFound: number;
  hasNextPage: boolean;
  loginRequiredForPagination?: boolean;
  items: DkkdAnnouncementRaw[];
  scannedAt?: string;
  code?:
    | 'DKKD_BLOCKED'
    | 'DKKD_TIMEOUT'
    | 'DKKD_PARSE_ERROR'
    | 'DKKD_LOGIN_REQUIRED'
    | 'WORKER_MISSING'
    | 'WORKER_OUTDATED';
  warning?: string;
  error?: string;
}

/**
 * Gọi Cloudflare Worker endpoint /api/dkkd-scan.
 * - Hỗ trợ chế độ Trang 1, phân mảnh công khai không đăng nhập (multi_slice), hoặc Cookie Trang 2–5.
 */
export async function fetchDkkdTabFromWorker(params: {
  settings: AppSettings;
  tab: DkkdTabId;
  page: number;
  fromPage?: number;
  toPage?: number;
  scanStrategy?: 'default' | 'multi_slice';
  sliceLimit?: number;
  dkkdCookie?: string;
  signal?: AbortSignal;
}): Promise<DkkdWorkerScanResponse> {
  const { baseUrl } = resolveWorkerBaseUrl(params.settings);
  const fromPage = Math.max(1, params.fromPage ?? params.page ?? 1);
  const toPage = Math.max(fromPage, params.toPage ?? params.page ?? fromPage);
  const cleanCookie = (params.dkkdCookie || '').trim();
  const scanStrategy = params.scanStrategy === 'multi_slice' ? 'multi_slice' : 'default';
  const sliceLimit = params.sliceLimit ?? 6;

  if (!baseUrl) {
    return {
      ok: false,
      tab: params.tab,
      page: fromPage,
      totalFound: 0,
      hasNextPage: false,
      items: [],
      code: 'WORKER_MISSING',
      error:
        'Chưa cấu hình URL Cloudflare Worker trong Cài đặt Worker. Bạn có thể dán URL Worker hoặc dùng chế độ Dự phòng (Copy/Paste / Bookmarklet / Kéo-thả PDF).',
    };
  }

  const usePost = toPage > fromPage || Boolean(cleanCookie) || scanStrategy === 'multi_slice';
  const timeoutMs =
    scanStrategy === 'multi_slice'
      ? 38000
      : Math.min(40000, 26000 + (toPage - fromPage) * 6000);

  const runRequest = async (method: 'GET' | 'POST'): Promise<Response> => {
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onParentAbort);
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (method === 'POST') {
        const headers = await getDkkdAuthHeaders({
          Accept: 'application/json',
          'Content-Type': 'application/json',
        });
        return await fetch(`${baseUrl}/api/dkkd-scan`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            tab: params.tab,
            page: fromPage,
            fromPage,
            toPage,
            scanStrategy,
            ...(scanStrategy === 'multi_slice' ? { sliceLimit } : {}),
            ...(cleanCookie ? { dkkdCookie: cleanCookie } : {}),
          }),
          signal: controller.signal,
        });
      }

      const qs = new URLSearchParams({
        tab: params.tab,
        page: String(fromPage),
      });
      if (toPage > fromPage) {
        qs.set('fromPage', String(fromPage));
        qs.set('toPage', String(toPage));
      }
      if (scanStrategy === 'multi_slice') {
        qs.set('scanStrategy', 'multi_slice');
        qs.set('sliceLimit', String(sliceLimit));
      }
      const headers = await getDkkdAuthHeaders({ Accept: 'application/json' });
      return await fetch(`${baseUrl}/api/dkkd-scan?${qs.toString()}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onParentAbort);
    }
  };

  const maxAttempts = 3;
  let lastFailure: DkkdWorkerScanResponse | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (params.signal?.aborted) {
      return {
        ok: false,
        tab: params.tab,
        page: fromPage,
        totalFound: 0,
        hasNextPage: false,
        items: [],
        code: 'DKKD_TIMEOUT',
        error: 'Đã dừng quét Bố cáo ĐKKD theo yêu cầu.',
      };
    }

    if (attempt > 0) {
      const backoffMs = attempt === 1 ? 1200 : 2400;
      try {
        await sleepWithAbort(backoffMs, params.signal);
      } catch {
        return {
          ok: false,
          tab: params.tab,
          page: fromPage,
          totalFound: 0,
          hasNextPage: false,
          items: [],
          code: 'DKKD_TIMEOUT',
          error: 'Đã dừng quét Bố cáo ĐKKD theo yêu cầu.',
        };
      }
    }

    try {
      let res = await runRequest(usePost ? 'POST' : 'GET');

      // Tương thích ngược với Cloudflare Worker phiên bản cũ chỉ mở GET /api/dkkd-scan
      if (usePost && (res.status === 404 || res.status === 405)) {
        res = await runRequest('GET');
      }

      if (res.status === 404) {
        return {
          ok: false,
          tab: params.tab,
          page: fromPage,
          totalFound: 0,
          hasNextPage: false,
          items: [],
          code: 'WORKER_OUTDATED',
          error:
            'Cloudflare Worker hiện tại chưa có route /api/dkkd-scan. Hãy copy lại mã cloudflare-worker/worker.js mới nhất và bấm Deploy trên Cloudflare, hoặc dùng chế độ Dự phòng.',
        };
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        lastFailure = {
          ok: false,
          tab: params.tab,
          page: fromPage,
          totalFound: 0,
          hasNextPage: false,
          items: [],
          code: res.status >= 500 ? 'DKKD_TIMEOUT' : 'DKKD_BLOCKED',
          error:
            res.status >= 500
              ? `Cloudflare Worker hoặc cổng ĐKKD tạm thời quá tải (HTTP ${res.status}).`
              : 'Worker không trả về JSON hợp lệ cho /api/dkkd-scan.',
        };
        if (res.status >= 500 || res.status === 429) {
          continue;
        }
        return lastFailure;
      }

      const data = (await res.json()) as Partial<DkkdWorkerScanResponse>;
      if (!data.ok) {
        const failureCode = data.code || 'DKKD_BLOCKED';
        lastFailure = {
          ok: false,
          tab: params.tab,
          page: fromPage,
          pagesScanned: Array.isArray(data.pagesScanned) ? data.pagesScanned : [],
          totalFound: 0,
          hasNextPage: false,
          loginRequiredForPagination: Boolean(data.loginRequiredForPagination),
          items: [],
          code: failureCode,
          error: data.error || `Không quét được TAB ${DKKD_TAB_MAP[params.tab].label}.`,
        };
        // Cổng bocaodientu.dkkd.gov.vn hay chặn/nghẽn thoáng qua ở 1 TAB -> tự thử lại tối đa 2 lần
        if (
          (failureCode === 'DKKD_BLOCKED' ||
            failureCode === 'DKKD_TIMEOUT' ||
            res.status >= 500) &&
          attempt < maxAttempts - 1
        ) {
          continue;
        }
        return lastFailure;
      }

      const items: DkkdAnnouncementRaw[] = Array.isArray(data.items)
        ? data.items.map((item) => ({
            ...item,
            tabId: item.tabId || params.tab,
            pageNumber: item.pageNumber || fromPage,
          }))
        : [];

      return {
        ok: true,
        tab: params.tab,
        page: typeof data.page === 'number' ? data.page : fromPage,
        pagesScanned: Array.isArray(data.pagesScanned) ? data.pagesScanned : undefined,
        requestedPages: typeof data.requestedPages === 'number' ? data.requestedPages : undefined,
        scanStrategy: data.scanStrategy,
        slicesAttempted: typeof data.slicesAttempted === 'number' ? data.slicesAttempted : undefined,
        slicesSucceeded: typeof data.slicesSucceeded === 'number' ? data.slicesSucceeded : undefined,
        sliceAddedCount: typeof data.sliceAddedCount === 'number' ? data.sliceAddedCount : undefined,
        sliceLabels: Array.isArray(data.sliceLabels) ? data.sliceLabels : undefined,
        sliceNote: data.sliceNote,
        totalFound: items.length,
        hasNextPage: Boolean(data.hasNextPage),
        loginRequiredForPagination: Boolean(data.loginRequiredForPagination),
        code: data.code,
        warning: data.warning,
        items,
        scannedAt: data.scannedAt || new Date().toISOString(),
      };
    } catch (err) {
      if (params.signal?.aborted) {
        return {
          ok: false,
          tab: params.tab,
          page: fromPage,
          totalFound: 0,
          hasNextPage: false,
          items: [],
          code: 'DKKD_TIMEOUT',
          error: 'Đã dừng quét Bố cáo ĐKKD theo yêu cầu.',
        };
      }
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      lastFailure = {
        ok: false,
        tab: params.tab,
        page: fromPage,
        totalFound: 0,
        hasNextPage: false,
        items: [],
        code: isTimeout ? 'DKKD_TIMEOUT' : 'DKKD_BLOCKED',
        error: isTimeout
          ? 'Cổng Bố cáo ĐKKD phản hồi chậm (quá thời gian chờ sau 3 lần thử). Hãy dùng Kho gom 24/7 hoặc thử quét lại.'
          : 'Mất kết nối tạm thời tới Worker /api/dkkd-scan (cổng ĐKKD bị nghẽn hoặc lỗi mạng). Hãy thử quét lại hoặc kéo dữ liệu từ Kho gom 24/7.',
      };
    }
  }

  return (
    lastFailure || {
      ok: false,
      tab: params.tab,
      page: fromPage,
      totalFound: 0,
      hasNextPage: false,
      items: [],
      code: 'DKKD_BLOCKED',
      error: `Không quét được TAB ${DKKD_TAB_MAP[params.tab].label}.`,
    }
  );
}

export interface DkkdBufferFetchResult {
  status: DkkdBufferStatus;
  items: DkkdAnnouncementRaw[];
}

/**
 * Kéo danh sách hoặc trạng thái Kho đệm 24/7 (Cloudflare Cron + KV Rolling Buffer) từ GET /api/dkkd-buffer.
 */
export async function fetchDkkdBufferFromWorker(params: {
  settings: AppSettings;
  since?: string | null;
  tabs?: DkkdTabId[];
  limit?: number;
  summaryOnly?: boolean;
  signal?: AbortSignal;
}): Promise<DkkdBufferFetchResult> {
  const { baseUrl } = resolveWorkerBaseUrl(params.settings);
  const emptyStatus: DkkdBufferStatus = {
    loading: false,
    reachable: false,
    hasKv: false,
    retentionDays: 7,
    maxItems: 3000,
    updatedAt: null,
    lastCronAt: null,
    lastCronStatus: 'idle',
    lastCronAdded: 0,
    lastCronScannedTabs: 0,
    totalCronRuns: 0,
    totalStored: 0,
    newSinceCount: 0,
    tabCounts: {},
  };

  if (!baseUrl) {
    return {
      status: {
        ...emptyStatus,
        error: 'Chưa cấu hình URL Cloudflare Worker.',
      },
      items: [],
    };
  }

  const qs = new URLSearchParams();
  if (params.summaryOnly) qs.set('summaryOnly', '1');
  if (params.since) qs.set('since', params.since);
  if (params.tabs && params.tabs.length > 0) qs.set('tabs', params.tabs.join(','));
  if (typeof params.limit === 'number') qs.set('limit', String(params.limit));

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const headers = await getDkkdAuthHeaders({ Accept: 'application/json' });
    const res = await fetch(`${baseUrl}/api/dkkd-buffer?${qs.toString()}`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });

    if (res.status === 404) {
      return {
        status: {
          ...emptyStatus,
          outdatedWorker: true,
          error:
            'Cloudflare Worker chưa cập nhật bản mới có Kho gom 24/7 (/api/dkkd-buffer). Hãy deploy lại Worker từ bản mã mới nhất.',
        },
        items: [],
      };
    }

    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      return {
        status: {
          ...emptyStatus,
          error: `Không đọc được Kho gom 24/7 (HTTP ${res.status}).`,
        },
        items: [],
      };
    }

    const data = (await res.json()) as {
      ok?: boolean;
      hasKv?: boolean;
      retentionDays?: number;
      maxItems?: number;
      updatedAt?: string | null;
      lastCronAt?: string | null;
      lastCronStatus?: 'idle' | 'ok' | 'partial' | 'error';
      lastCronAdded?: number;
      lastCronScannedTabs?: number;
      totalCronRuns?: number;
      totalStored?: number;
      newSinceCount?: number;
      tabCounts?: Partial<Record<DkkdTabId, number>>;
      items?: DkkdAnnouncementRaw[];
      error?: string;
    };

    if (!data.ok) {
      return {
        status: {
          ...emptyStatus,
          error: data.error || 'Worker trả về lỗi khi đọc Kho gom 24/7.',
        },
        items: [],
      };
    }

    const items: DkkdAnnouncementRaw[] = Array.isArray(data.items)
      ? data.items.map((item) => ({
          ...item,
          pageNumber: item.pageNumber || 1,
        }))
      : [];

    return {
      status: {
        loading: false,
        reachable: true,
        outdatedWorker: false,
        hasKv: Boolean(data.hasKv),
        retentionDays: typeof data.retentionDays === 'number' ? data.retentionDays : 7,
        maxItems: typeof data.maxItems === 'number' ? data.maxItems : 3000,
        updatedAt: data.updatedAt || null,
        lastCronAt: data.lastCronAt || data.updatedAt || null,
        lastCronStatus: data.lastCronStatus || 'idle',
        lastCronAdded: typeof data.lastCronAdded === 'number' ? data.lastCronAdded : 0,
        lastCronScannedTabs:
          typeof data.lastCronScannedTabs === 'number' ? data.lastCronScannedTabs : 0,
        totalCronRuns: typeof data.totalCronRuns === 'number' ? data.totalCronRuns : 0,
        totalStored: typeof data.totalStored === 'number' ? data.totalStored : items.length,
        newSinceCount:
          typeof data.newSinceCount === 'number' ? data.newSinceCount : items.length,
        tabCounts: data.tabCounts || {},
      },
      items,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      status: {
        ...emptyStatus,
        error: isTimeout
          ? 'Quá thời gian kiểm tra Kho gom 24/7.'
          : 'Không thể kết nối tới Kho gom 24/7 trên Worker.',
      },
      items: [],
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Kích hoạt ngay 1 lượt gom ngầm 7 TAB trên Cloudflare Server (POST /api/dkkd-cron-run).
 */
export async function triggerDkkdServerCronRun(params: {
  settings: AppSettings;
  tabs?: DkkdTabId[];
  signal?: AbortSignal;
}): Promise<DkkdCronRunResponse> {
  const { baseUrl } = resolveWorkerBaseUrl(params.settings);
  if (!baseUrl) {
    return {
      ok: false,
      hasKv: false,
      persistedToKv: false,
      scannedTabs: 0,
      requestedTabs: 0,
      totalFetched: 0,
      addedCount: 0,
      totalStored: 0,
      error: 'Chưa cấu hình URL Cloudflare Worker.',
    };
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 35000);

  try {
    const headers = await getDkkdAuthHeaders({
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
    const res = await fetch(`${baseUrl}/api/dkkd-cron-run`, {
      method: 'POST',
      headers,
      body: JSON.stringify(
        params.tabs && params.tabs.length > 0 ? { tabs: params.tabs } : {},
      ),
      signal: controller.signal,
    });

    if (res.status === 404) {
      return {
        ok: false,
        hasKv: false,
        persistedToKv: false,
        scannedTabs: 0,
        requestedTabs: 0,
        totalFetched: 0,
        addedCount: 0,
        totalStored: 0,
        error:
          'Worker hiện tại chưa cập nhật endpoint /api/dkkd-cron-run. Hãy deploy lại bản mã mới nhất.',
      };
    }

    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return {
        ok: false,
        hasKv: false,
        persistedToKv: false,
        scannedTabs: 0,
        requestedTabs: 0,
        totalFetched: 0,
        addedCount: 0,
        totalStored: 0,
        error: `Phản hồi không hợp lệ từ /api/dkkd-cron-run (HTTP ${res.status}).`,
      };
    }

    const data = (await res.json()) as Partial<DkkdCronRunResponse>;
    return {
      ok: Boolean(data.ok),
      hasKv: Boolean(data.hasKv),
      persistedToKv: Boolean(data.persistedToKv),
      status: data.status,
      scannedTabs: data.scannedTabs || 0,
      requestedTabs: data.requestedTabs || 0,
      totalFetched: data.totalFetched || 0,
      addedCount: data.addedCount || 0,
      totalStored: data.totalStored || 0,
      updatedAt: data.updatedAt,
      error: data.error,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      hasKv: false,
      persistedToKv: false,
      scannedTabs: 0,
      requestedTabs: 0,
      totalFetched: 0,
      addedCount: 0,
      totalStored: 0,
      error: isTimeout
        ? 'Quá thời gian chạy gom ngầm trên Cloudflare Worker.'
        : 'Không thể kết nối tới Worker để chạy gom ngầm.',
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Tải file PDF Bố cáo qua Cloudflare Worker (/api/dkkd-pdf — ưu tiên luồng tìm MST công khai
 * trên dichvuthongtin.dkkd.gov.vn không cần đăng nhập) và giải mã 2 lớp: PDF.js -> Vision AI OCR.
 */
export async function fetchAndParseAnnouncementPdf(params: {
  settings: AppSettings;
  announcement: Pick<
    DkkdAnnouncementRecord,
    | 'mst'
    | 'tabId'
    | 'loaiThongBao'
    | 'thoiGian'
    | 'detailUrl'
    | 'pageNumber'
    | 'pdfPostbackTarget'
    | 'pdfPostbackArg'
    | 'pdfInputName'
  >;
  dkkdCookie?: string;
  signal?: AbortSignal;
}): Promise<DkkdPdfExtractResult> {
  const { baseUrl } = resolveWorkerBaseUrl(params.settings);
  if (!baseUrl) {
    return {
      ok: false,
      error: 'Chưa cấu hình Cloudflare Worker để tải tự động file PDF Bố cáo.',
    };
  }

  const { announcement } = params;
  const cleanMst = String(announcement.mst || '').trim();
  if (
    !cleanMst &&
    !announcement.detailUrl &&
    !announcement.pdfPostbackTarget &&
    !announcement.pdfInputName
  ) {
    return {
      ok: false,
      error: 'Bản ghi không có Mã số thuế hoặc thông tin để tải file PDF Bố cáo.',
    };
  }

  const cleanCookie = (params.dkkdCookie || '').trim();
  const qs = new URLSearchParams({
    tab: announcement.tabId,
    page: String(announcement.pageNumber || 1),
  });
  if (cleanMst) qs.set('mst', cleanMst);
  if (announcement.loaiThongBao) qs.set('loaiThongBao', announcement.loaiThongBao);
  if (announcement.thoiGian) qs.set('thoiGian', announcement.thoiGian);
  if (announcement.detailUrl) qs.set('detailUrl', announcement.detailUrl);
  if (announcement.pdfPostbackTarget) qs.set('postbackTarget', announcement.pdfPostbackTarget);
  if (announcement.pdfPostbackArg) qs.set('postbackArg', announcement.pdfPostbackArg);
  if (announcement.pdfInputName) qs.set('inputName', announcement.pdfInputName);

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 26000);

  let buf: ArrayBuffer;
  let pdfSource: DkkdPdfExtractResult['pdfSource'];

  try {
    const postHeaders = await getDkkdAuthHeaders({ 'Content-Type': 'application/json' });
    let res = await fetch(`${baseUrl}/api/dkkd-pdf`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({
        mst: cleanMst,
        tab: announcement.tabId,
        page: announcement.pageNumber || 1,
        loaiThongBao: announcement.loaiThongBao || '',
        thoiGian: announcement.thoiGian || '',
        detailUrl: announcement.detailUrl || '',
        postbackTarget: announcement.pdfPostbackTarget || '',
        postbackArg: announcement.pdfPostbackArg || '',
        inputName: announcement.pdfInputName || '',
        ...(cleanCookie ? { dkkdCookie: cleanCookie } : {}),
      }),
      signal: controller.signal,
    });

    // Tương thích ngược nếu Cloudflare Worker bản cũ chưa hỗ trợ POST /api/dkkd-pdf
    if (res.status === 404 || res.status === 405) {
      const getHeaders = await getDkkdAuthHeaders();
      res = await fetch(`${baseUrl}/api/dkkd-pdf?${qs.toString()}`, {
        method: 'GET',
        headers: getHeaders,
        signal: controller.signal,
      });
    }

    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/pdf')) {
      let errMsg = `Không tải được file PDF Bố cáo (HTTP ${res.status}).`;
      if (contentType.includes('application/json')) {
        const j = (await res.json().catch(() => null)) as { error?: string } | null;
        if (j?.error) errMsg = j.error;
      }
      return { ok: false, error: errMsg };
    }

    const rawSource = (res.headers.get('x-dkkd-pdf-source') || '').trim();
    if (
      rawSource === 'public-search' ||
      rawSource === 'direct' ||
      rawSource === 'postback'
    ) {
      pdfSource = rawSource;
    }

    buf = await res.arrayBuffer();
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      error: isTimeout
        ? 'Quá thời gian tải file PDF Bố cáo từ cổng ĐKKD.'
        : 'Không thể tải file PDF Bố cáo từ Worker.',
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onParentAbort);
  }

  const parsed = await parseDkkdPdfWithVisionFallback(buf, {
    baseUrl,
    mst: cleanMst,
    tabId: announcement.tabId,
    signal: params.signal,
  });
  return {
    ...parsed,
    pdfSource,
  };
}

/* ============================================================================
 * ĐỘNG CƠ ĐỒNG BỘ 4 BƯỚC ĐKKD (DkkdSyncEngine)
 * ========================================================================== */

export interface DkkdSyncProgress {
  running: boolean;
  paused: boolean;
  stage: string;
  processed: number;
  total: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  riskAlertCount: number;
  pdfContactsFound: number;
  pdfVisionOcrCount: number;
  errorCount: number;
  currentMst: string;
}

export interface DkkdSyncOptions {
  rawItems: DkkdAnnouncementRaw[];
  tabsScanned: DkkdTabId[];
  mode: DkkdScanMode;
  settings: AppSettings;
  enrichProvider: DkkdEnrichProvider;
  autoLookupTax: boolean;
  autoExtractPdfContacts: boolean;
  skipExistingInDb: boolean;
  dkkdCookie?: string;
  cloudUserId?: string;
  userEmail?: string | null;
  permissions: EffectivePermissions;
  callbacks: {
    onProgress: (progress: DkkdSyncProgress) => void;
    onRecordUpserted: (record: DkkdAnnouncementRecord) => void;
    onContactsExtracted: (
      emailRecord?: CompanyEmailRecord,
      phoneRecord?: CompanyPhoneRecord,
    ) => void;
    onComplete: (summary: {
      stoppedByUser: boolean;
      totalExtracted: number;
      createdCount: number;
      updatedCount: number;
      skippedCount: number;
      riskAlertCount: number;
      pdfContactsFound: number;
      pdfVisionOcrCount: number;
      errorCount: number;
    }) => void;
  };
}

interface InternalSyncTask {
  record: DkkdAnnouncementRecord;
  raw: DkkdAnnouncementRaw;
  priority: number; // 0 = RISK, 1 = CHANGE, 2 = NEW
  forceRefresh: boolean;
  shouldExtractPdf: boolean;
  entityType: 'dn' | 'cn';
}

function buildPreliminaryDkkdTaxResult(
  raw: DkkdAnnouncementRaw,
  extractedAddress?: string,
  extractedRep?: string,
): TaxLookupResult {
  const diaChi = extractedAddress || raw.diaDiem || '';
  const isRiskTab = raw.tabId === 'VI_PHAM_THU_HOI' || raw.tabId === 'GIAI_THE';
  const statusText =
    raw.tabId === 'DANG_KY_MOI'
      ? 'Mới đăng ký ĐKKD (Chờ đồng bộ GDT)'
      : raw.tabId === 'VI_PHAM_THU_HOI'
        ? `Cảnh báo ĐKKD: ${raw.loaiThongBao || 'Vi phạm / Thu hồi'}`
        : raw.tabId === 'GIAI_THE'
          ? `Cảnh báo ĐKKD: ${raw.loaiThongBao || 'Giải thể'}`
          : `Bố cáo ĐKKD: ${raw.loaiThongBao || DKKD_TAB_MAP[raw.tabId].shortLabel}`;

  return {
    ok: true,
    found: true,
    source: 'HYBRID',
    mst: raw.mst,
    tenChinhThuc: raw.tenDoanhNghiep,
    tenQuocTe: '',
    tenVietTat: '',
    diaChi,
    nguoiDaiDien: extractedRep || '',
    coQuanThue: resolveTaxAuthority(raw.mst, diaChi),
    ngayDangKy: raw.tabId === 'DANG_KY_MOI' ? raw.thoiGian.split(' ')[0] || '' : '',
    loaiHinh: resolveBusinessType(raw.tenDoanhNghiep, 'dn', raw.mst),
    ngayThayDoiThongTin: raw.thoiGian.split(' ')[0] || '',
    tinhTrangGoc: statusText,
    mucDoRuiRo: isRiskTab ? 'RUI_RO_CAO' : 'CHUA_XAC_THUC',
    captchaAttempts: 0,
    fetchedAt: new Date().toISOString(),
    warning:
      raw.tabId === 'DANG_KY_MOI'
        ? 'Doanh nghiệp vừa đăng ký mới trên Bố cáo ĐKKD, dữ liệu sơ bộ đã được lưu chờ cổng Thuế đồng bộ.'
        : '',
  };
}

export class DkkdSyncEngine {
  private abortController: AbortController | null = null;
  private running = false;
  private paused = false;
  private stoppedByUser = false;
  private pauseWaiters: Array<() => void> = [];

  public isRunning(): boolean {
    return this.running;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public pause(): void {
    if (!this.running || this.paused) return;
    this.paused = true;
  }

  public resume(): void {
    if (!this.running || !this.paused) return;
    this.paused = false;
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    waiters.forEach((fn) => fn());
  }

  public stop(): void {
    if (!this.running) return;
    this.stoppedByUser = true;
    this.paused = false;
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    waiters.forEach((fn) => fn());
    this.abortController?.abort();
  }

  public async run(options: DkkdSyncOptions): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    this.stoppedByUser = false;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    let processed = 0;
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let riskAlertCount = 0;
    let pdfContactsFound = 0;
    let pdfVisionOcrCount = 0;
    let errorCount = 0;
    let currentMst = '';
    let stage = 'Bước 1/4: Chuẩn hóa MST & khử trùng bố cáo...';

    const emit = (total: number) => {
      options.callbacks.onProgress({
        running: this.running,
        paused: this.paused,
        stage,
        processed,
        total,
        createdCount,
        updatedCount,
        skippedCount,
        riskAlertCount,
        pdfContactsFound,
        pdfVisionOcrCount,
        errorCount,
        currentMst,
      });
    };

    const waitIfPaused = async (total: number) => {
      while (this.paused && !this.stoppedByUser) {
        emit(total);
        await new Promise<void>((resolve) => {
          this.pauseWaiters.push(resolve);
        });
      }
    };

    emit(options.rawItems.length);

    // BƯỚC 1: Chuẩn hóa MST qua mstValidator & khử trùng [mst+tabId+thoiGian]
    const tasks: InternalSyncTask[] = [];
    const seenBatchKeys = new Set<string>();

    for (const raw of options.rawItems) {
      if (this.stoppedByUser) break;
      const v = validateAndNormalizeMst(raw.mst, true);
      if (!v.canLookup || !v.mstChuan) continue;

      const normalizedRaw: DkkdAnnouncementRaw = {
        ...raw,
        mst: v.mstChuan,
        thoiGian: raw.thoiGian || new Date().toLocaleDateString('vi-VN'),
        loaiThongBao: raw.loaiThongBao || DKKD_TAB_MAP[raw.tabId]?.shortLabel || 'Bố cáo ĐKKD',
      };

      const batchKey = `${normalizedRaw.mst}|${normalizedRaw.tabId}|${normalizedRaw.thoiGian}`;
      if (seenBatchKeys.has(batchKey)) continue;
      seenBatchKeys.add(batchKey);

      const { record } = await upsertDkkdAnnouncement(normalizedRaw, 'PENDING');
      options.callbacks.onRecordUpserted(record);

      const tabMeta = DKKD_TAB_MAP[normalizedRaw.tabId];
      const isRisk = tabMeta.group === 'RISK';
      const isChange = tabMeta.group === 'CHANGE';

      if (isRisk) riskAlertCount += 1;

      tasks.push({
        record,
        raw: normalizedRaw,
        priority: isRisk ? 0 : isChange ? 1 : 2,
        forceRefresh: isRisk || isChange,
        shouldExtractPdf:
          options.autoExtractPdfContacts &&
          (tabMeta.autoPdfContact ||
            Boolean(normalizedRaw.extractedEmail || normalizedRaw.extractedPhone)),
        entityType: v.entityType,
      });
    }

    // BƯỚC 2: Sắp xếp ưu tiên (Vi phạm/Giải thể -> Thay đổi -> Đăng ký mới/Khác/HTX)
    tasks.sort((a, b) => a.priority - b.priority);
    const total = tasks.length;
    stage = 'Bước 2–4: Đang tra cứu thuế, đọc PDF Bố cáo & cập nhật DB...';
    emit(total);

    if (total === 0) {
      this.running = false;
      emit(0);
      options.callbacks.onComplete({
        stoppedByUser: this.stoppedByUser,
        totalExtracted: 0,
        createdCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        riskAlertCount: 0,
        pdfContactsFound: 0,
        pdfVisionOcrCount: 0,
        errorCount: 0,
      });
      return;
    }

    // Cấu hình tốc độ an toàn (ưu tiên 1 luồng tuần tự khi bật tải PDF công khai ĐKKD để tránh 429)
    const isDkkdOnly = !options.autoLookupTax || options.enrichProvider === 'dkkd_only';
    const hasPdfAutoTasks = tasks.some((t) => t.shouldExtractPdf);

    const concurrency = hasPdfAutoTasks
      ? 1
      : isDkkdOnly
        ? 2
        : options.enrichProvider === 'vietqr'
          ? Math.min(Math.max(options.settings.vietqrConcurrency, 1), 2)
          : 1;

    const delayMs = isDkkdOnly
      ? hasPdfAutoTasks
        ? 450
        : 140
      : options.enrichProvider === 'vietqr'
        ? Math.max(options.settings.vietqrDelayMs, hasPdfAutoTasks ? 700 : 500)
        : Math.max(options.settings.gdtDelayMs, 1200);

    let cursor = 0;

    const processTask = async (task: InternalSyncTask): Promise<boolean> => {
      const { record, raw } = task;
      const annId = record.id;
      currentMst = raw.mst;
      emit(total);

      if (typeof annId === 'number') {
        const runningRec = await updateDkkdAnnouncementState(annId, {
          syncStatus: 'LOOKUP_RUNNING',
          errorMessage: undefined,
        });
        if (runningRec) options.callbacks.onRecordUpserted(runningRec);
      }

      // 3A. Luôn tải PDF Bố cáo mới nhất để trích & cập nhật SĐT + Email (cho DN Mới & DN Thay đổi)
      let pdfEmail = raw.extractedEmail || '';
      let pdfPhone = raw.extractedPhone || '';
      let pdfAddress = raw.extractedAddress || '';
      let pdfRep = raw.extractedRepresentative || '';
      let pdfStatus: DkkdAnnouncementRecord['pdfStatus'] = 'NONE';
      let pdfUsedVisionAi = false;
      let pdfSource: DkkdAnnouncementRecord['pdfSource'];
      let madePdfNetworkCall = false;

      if (task.shouldExtractPdf) {
        if (pdfEmail || pdfPhone) {
          pdfStatus = 'EXTRACTED';
        } else if (raw.mst || raw.detailUrl || raw.pdfPostbackTarget || raw.pdfInputName) {
          madePdfNetworkCall = true;
          if (typeof annId === 'number') {
            const fetchingRec = await updateDkkdAnnouncementState(annId, {
              pdfStatus: 'FETCHING',
            });
            if (fetchingRec) options.callbacks.onRecordUpserted(fetchingRec);
          }

          const pdfRes = await fetchAndParseAnnouncementPdf({
            settings: options.settings,
            announcement: record,
            dkkdCookie: options.dkkdCookie,
            signal,
          });
          if (pdfRes.ok) {
            pdfEmail = pdfRes.email || '';
            pdfPhone = pdfRes.soDienThoai || '';
            pdfAddress = pdfRes.diaChi || '';
            pdfRep = pdfRes.nguoiDaiDien || '';
            pdfUsedVisionAi = Boolean(pdfRes.usedOcrFallback);
            pdfSource = pdfRes.pdfSource;
            if (pdfUsedVisionAi) pdfVisionOcrCount += 1;
            pdfStatus = pdfEmail || pdfPhone || pdfAddress ? 'EXTRACTED' : 'FAILED';
          } else {
            pdfStatus = 'FAILED';
          }
        }

        if (pdfEmail || pdfPhone) {
          pdfContactsFound += 1;
          try {
            const savedContacts = await persistExtractedPdfContactToSecureVault({
              mst: raw.mst,
              email: pdfEmail,
              phone: pdfPhone,
              tabId: raw.tabId,
              userEmail: options.userEmail,
              permissions: options.permissions,
              usedOcrFallback: pdfUsedVisionAi,
            });
            if (savedContacts.emailRecord || savedContacts.phoneRecord) {
              options.callbacks.onContactsExtracted(
                savedContacts.emailRecord,
                savedContacts.phoneRecord,
              );
            }
          } catch {
            // Không để lỗi mạng Firestore tạm thời chặn bước lưu MST
          }
        }
      }

      // 3B. Kiểm tra bỏ qua MST đã có trong DB (chỉ áp dụng cho nhóm Mới / Khác / HTX khi bật skipExistingInDb)
      const existingCache = await getMstCacheRecord(raw.mst);
      const cacheMaxAgeMs =
        Math.max(options.settings.cacheDays || 7, 1) * 24 * 60 * 60 * 1000;
      const isFreshExisting =
        Boolean(existingCache) &&
        (existingCache?.source as string) !== 'DEMO' &&
        Date.now() - new Date(existingCache!.fetchedAt).getTime() <= cacheMaxAgeMs;

      if (!options.autoLookupTax) {
        // Chỉ lưu bố cáo + metadata vào DB nếu đã có, hoặc để PENDING chờ người dùng bấm tra
        if (existingCache) {
          await attachDkkdMetaToExistingMst({
            mst: raw.mst,
            tabId: raw.tabId,
            loaiThongBao: raw.loaiThongBao,
            thoiGian: raw.thoiGian,
            diaDiem: raw.diaDiem,
            detailUrl: raw.detailUrl,
          });
        }
        skippedCount += 1;
        if (typeof annId === 'number') {
          const updated = await updateDkkdAnnouncementState(annId, {
            syncStatus: existingCache ? 'SKIPPED_EXISTS' : 'PENDING',
            pdfStatus,
            pdfUsedVisionAi,
            pdfSource,
            hasExtractedEmail: Boolean(pdfEmail),
            hasExtractedPhone: Boolean(pdfPhone),
            taxTenChinhThuc: existingCache?.data.tenChinhThuc,
            taxDiaChi: existingCache?.data.diaChi || pdfAddress,
            taxCoQuanThue: existingCache?.data.coQuanThue,
            taxNguoiDaiDien: existingCache?.data.nguoiDaiDien || pdfRep,
            taxTinhTrangGoc: existingCache?.data.tinhTrangGoc,
            taxMucDoRuiRo: existingCache?.data.mucDoRuiRo,
          });
          if (updated) options.callbacks.onRecordUpserted(updated);
        }
        return madePdfNetworkCall;
      }

      if (
        !task.forceRefresh &&
        options.skipExistingInDb &&
        isFreshExisting &&
        existingCache &&
        options.enrichProvider !== 'dkkd_only'
      ) {
        await attachDkkdMetaToExistingMst({
          mst: raw.mst,
          tabId: raw.tabId,
          loaiThongBao: raw.loaiThongBao,
          thoiGian: raw.thoiGian,
          diaDiem: raw.diaDiem,
          detailUrl: raw.detailUrl,
        });
        skippedCount += 1;
        if (typeof annId === 'number') {
          const updated = await updateDkkdAnnouncementState(annId, {
            syncStatus: 'SKIPPED_EXISTS',
            pdfStatus,
            pdfUsedVisionAi,
            pdfSource,
            hasExtractedEmail: Boolean(pdfEmail),
            hasExtractedPhone: Boolean(pdfPhone),
            taxTenChinhThuc: existingCache.data.tenChinhThuc,
            taxDiaChi: existingCache.data.diaChi || pdfAddress,
            taxCoQuanThue: existingCache.data.coQuanThue,
            taxNguoiDaiDien: existingCache.data.nguoiDaiDien || pdfRep,
            taxTinhTrangGoc: existingCache.data.tinhTrangGoc,
            taxMucDoRuiRo: existingCache.data.mucDoRuiRo,
          });
          if (updated) options.callbacks.onRecordUpserted(updated);
        }
        return madePdfNetworkCall;
      }

      // 3C. Chỉ lưu dữ liệu ĐKKD, chưa gọi GDT
      if (options.enrichProvider === 'dkkd_only') {
        const prelim = buildPreliminaryDkkdTaxResult(raw, pdfAddress, pdfRep);
        const { isNew } = await upsertMstFromDkkd({
          mst: raw.mst,
          taxResult: prelim,
          tabId: raw.tabId,
          loaiThongBao: raw.loaiThongBao,
          thoiGian: raw.thoiGian,
          diaDiem: raw.diaDiem,
          detailUrl: raw.detailUrl,
          cloudUserId: options.cloudUserId,
        });
        if (isNew) createdCount += 1;
        else updatedCount += 1;

        if (typeof annId === 'number') {
          const updated = await updateDkkdAnnouncementState(annId, {
            syncStatus: isNew ? 'CREATED_IN_DB' : 'UPDATED_IN_DB',
            pdfStatus,
            pdfUsedVisionAi,
            pdfSource,
            hasExtractedEmail: Boolean(pdfEmail),
            hasExtractedPhone: Boolean(pdfPhone),
            taxTenChinhThuc: prelim.tenChinhThuc,
            taxDiaChi: prelim.diaChi,
            taxCoQuanThue: prelim.coQuanThue,
            taxNguoiDaiDien: prelim.nguoiDaiDien,
            taxTinhTrangGoc: prelim.tinhTrangGoc,
            taxMucDoRuiRo: prelim.mucDoRuiRo,
          });
          if (updated) options.callbacks.onRecordUpserted(updated);
        }
        return madePdfNetworkCall;
      }

      // 3D. Tra cứu chi tiết qua GDT / HYBRID / VIETQR (tôn trọng đúng thời gian nghỉ 429 để không lỗi hàng loạt)
      const effectiveSettings: AppSettings = {
        ...options.settings,
        provider: options.enrichProvider,
      };

      let lookupResult: TaxLookupResult | null = null;
      let lastErrorMsg = '';
      const maxAttempts = 4;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (this.stoppedByUser || signal.aborted) break;
        try {
          lookupResult = await fetchTaxLookup({
            mst: raw.mst,
            provider: options.enrichProvider,
            entityType: task.entityType,
            settings: effectiveSettings,
            signal,
          });
          break;
        } catch (err) {
          if (this.stoppedByUser || signal.aborted) break;
          lastErrorMsg = err instanceof Error ? err.message : 'Lỗi tra cứu GDT/VietQR.';
          const isRateLimit = err instanceof TaxApiError && err.httpStatus === 429;
          const retryable = err instanceof TaxApiError && err.retryable;
          if (!retryable || attempt === maxAttempts - 1) break;

          // Chờ đủ thời gian mở khóa thực tế (VietQR 60s / GDT 30s) thay vì cắt ngang 35s khiến 62 dòng lỗi liên tiếp
          const waitSec = isRateLimit
            ? Math.min(Math.max((err.retryAfterSec || 15) + 2, 5), 68)
            : attempt === 0
              ? 2
              : attempt === 1
                ? 4
                : 6;

          const prevStage = stage;
          stage = isRateLimit
            ? `Đang chờ nguồn tra cứu mở khóa (${waitSec}s) cho MST ${raw.mst}...`
            : `Đang thử lại tra cứu MST ${raw.mst} sau ${waitSec}s (lần ${attempt + 2}/${maxAttempts})...`;
          emit(total);

          try {
            await sleepWithAbort(waitSec * 1000, signal);
          } catch {
            break;
          } finally {
            stage = prevStage;
            emit(total);
          }
        }
      }

      if (this.stoppedByUser || signal.aborted) return true;

      if (!lookupResult) {
        errorCount += 1;
        if (typeof annId === 'number') {
          const updated = await updateDkkdAnnouncementState(annId, {
            syncStatus: 'ERROR',
            pdfStatus,
            pdfUsedVisionAi,
            pdfSource,
            hasExtractedEmail: Boolean(pdfEmail),
            hasExtractedPhone: Boolean(pdfPhone),
            errorMessage: lastErrorMsg || 'Không thể tra cứu trạng thái thuế.',
          });
          if (updated) options.callbacks.onRecordUpserted(updated);
        }
        return true;
      }

      // Nếu GDT/VietQR trả về không tìm thấy cho DN ĐĂNG KÝ MỚI trong ngày -> lưu bản ghi sơ bộ ĐKKD để không bỏ sót!
      let finalResult: TaxLookupResult = lookupResult;
      if (!lookupResult.found) {
        finalResult = buildPreliminaryDkkdTaxResult(raw, pdfAddress, pdfRep);
      } else {
        // Bổ sung thông tin từ PDF / ĐKKD nếu trường bị trống và bảo toàn cảnh báo rủi ro ĐKKD
        const mergedDiaChi = lookupResult.diaChi || pdfAddress || raw.diaDiem;
        const mergedRep = lookupResult.nguoiDaiDien || pdfRep;
        finalResult = {
          ...lookupResult,
          tenChinhThuc: lookupResult.tenChinhThuc || raw.tenDoanhNghiep,
          diaChi: mergedDiaChi,
          nguoiDaiDien: mergedRep,
          coQuanThue: lookupResult.coQuanThue || resolveTaxAuthority(raw.mst, mergedDiaChi),
        };

        // Nếu tra cứu GDT/tratencongty tự tìm ra SĐT/Email mà PDF chưa có -> lưu vào kho bảo mật Firestore luôn
        if (!pdfEmail && !pdfPhone && (lookupResult.email || lookupResult.soDienThoai)) {
          try {
            const savedFromTax = await persistExtractedPdfContactToSecureVault({
              mst: raw.mst,
              email: lookupResult.email,
              phone: lookupResult.soDienThoai,
              tabId: raw.tabId,
              userEmail: options.userEmail,
              permissions: options.permissions,
            });
            if (savedFromTax.emailRecord || savedFromTax.phoneRecord) {
              options.callbacks.onContactsExtracted(
                savedFromTax.emailRecord,
                savedFromTax.phoneRecord,
              );
            }
          } catch {
            // Bỏ qua lỗi mạng tạm thời khi ghi danh bạ bảo mật
          }
        }
      }

      // BƯỚC 4: Upsert tức thời vào mstCache (+ đồng bộ Cloud mstCache nếu đăng nhập) & cập nhật dkkdAnnouncements
      const { isNew } = await upsertMstFromDkkd({
        mst: raw.mst,
        taxResult: finalResult,
        tabId: raw.tabId,
        loaiThongBao: raw.loaiThongBao,
        thoiGian: raw.thoiGian,
        diaDiem: raw.diaDiem,
        detailUrl: raw.detailUrl,
        cloudUserId: options.cloudUserId,
      });

      if (isNew) createdCount += 1;
      else updatedCount += 1;

      if (typeof annId === 'number') {
        const updated = await updateDkkdAnnouncementState(annId, {
          syncStatus: isNew ? 'CREATED_IN_DB' : 'UPDATED_IN_DB',
          pdfStatus,
          pdfUsedVisionAi,
          pdfSource,
          hasExtractedEmail: Boolean(pdfEmail || lookupResult.email),
          hasExtractedPhone: Boolean(pdfPhone || lookupResult.soDienThoai),
          errorMessage: undefined,
          taxTenChinhThuc: finalResult.tenChinhThuc,
          taxDiaChi: finalResult.diaChi,
          taxCoQuanThue: finalResult.coQuanThue,
          taxNguoiDaiDien: finalResult.nguoiDaiDien,
          taxTinhTrangGoc: finalResult.tinhTrangGoc,
          taxMucDoRuiRo: finalResult.mucDoRuiRo,
        });
        if (updated) options.callbacks.onRecordUpserted(updated);
      }

      return true;
    };

    const workerLoop = async () => {
      while (!this.stoppedByUser) {
        await waitIfPaused(total);
        if (this.stoppedByUser) break;
        const idx = cursor++;
        if (idx >= tasks.length) break;

        let madeNetworkCall = true;
        try {
          madeNetworkCall = await processTask(tasks[idx]);
        } catch (unexpectedErr) {
          errorCount += 1;
          const failedTask = tasks[idx];
          if (typeof failedTask.record.id === 'number') {
            const updated = await updateDkkdAnnouncementState(failedTask.record.id, {
              syncStatus: 'ERROR',
              errorMessage:
                unexpectedErr instanceof Error
                  ? unexpectedErr.message
                  : 'Lỗi xử lý cục bộ khi đồng bộ bố cáo.',
            }).catch(() => undefined);
            if (updated) options.callbacks.onRecordUpserted(updated);
          }
        }
        processed += 1;
        emit(total);

        if (madeNetworkCall && !this.stoppedByUser && cursor < tasks.length) {
          await sleepWithAbort(delayMs, signal).catch(() => {});
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => workerLoop()));

    // Ghi tổng kết vào dkkdScanLogs
    await addDkkdScanLog({
      scannedAt: new Date().toISOString(),
      tabsScanned: options.tabsScanned,
      totalExtracted: total,
      newMstCount: createdCount,
      updatedMstCount: updatedCount,
      riskAlertCount,
      pdfContactsFound,
      mode: options.mode,
    }).catch(() => {});

    const wasStopped = this.stoppedByUser;
    this.running = false;
    this.paused = false;
    currentMst = '';
    stage = wasStopped ? 'Đã dừng đồng bộ theo yêu cầu.' : 'Hoàn tất quét & cập nhật cơ sở dữ liệu.';
    this.abortController = null;
    emit(total);

    options.callbacks.onComplete({
      stoppedByUser: wasStopped,
      totalExtracted: total,
      createdCount,
      updatedCount,
      skippedCount,
      riskAlertCount,
      pdfContactsFound,
      pdfVisionOcrCount,
      errorCount,
    });
  }
}

/**
 * Đọc PDF riêng lẻ cho 1 bản ghi bố cáo bất kỳ trong bảng (khi người dùng bấm nút "PDF").
 * Tự động đi đường tìm kiếm MST công khai trên dichvuthongtin.dkkd.gov.vn & Vision AI nếu gặp ảnh scan.
 */
export async function extractSingleAnnouncementPdf(params: {
  record: DkkdAnnouncementRecord;
  settings: AppSettings;
  dkkdCookie?: string;
  userEmail?: string | null;
  permissions: EffectivePermissions;
}): Promise<{
  ok: boolean;
  emailRecord?: CompanyEmailRecord;
  phoneRecord?: CompanyPhoneRecord;
  foundEmail?: string;
  foundPhone?: string;
  usedOcrFallback?: boolean;
  pdfSource?: DkkdAnnouncementRecord['pdfSource'];
  error?: string;
}> {
  const { record, settings, dkkdCookie, userEmail, permissions } = params;
  if (typeof record.id === 'number') {
    await updateDkkdAnnouncementState(record.id, { pdfStatus: 'FETCHING' });
  }

  const res = await fetchAndParseAnnouncementPdf({
    settings,
    announcement: record,
    dkkdCookie,
  });

  if (!res.ok) {
    if (typeof record.id === 'number') {
      await updateDkkdAnnouncementState(record.id, { pdfStatus: 'FAILED' });
    }
    return { ok: false, error: res.error };
  }

  let emailRecord: CompanyEmailRecord | undefined;
  let phoneRecord: CompanyPhoneRecord | undefined;

  if (res.email || res.soDienThoai) {
    const saved = await persistExtractedPdfContactToSecureVault({
      mst: record.mst,
      email: res.email,
      phone: res.soDienThoai,
      tabId: record.tabId,
      userEmail,
      permissions,
      usedOcrFallback: Boolean(res.usedOcrFallback),
    });
    emailRecord = saved.emailRecord;
    phoneRecord = saved.phoneRecord;
  }

  if (typeof record.id === 'number') {
    await updateDkkdAnnouncementState(record.id, {
      pdfStatus: res.email || res.soDienThoai ? 'EXTRACTED' : 'FAILED',
      pdfUsedVisionAi: Boolean(res.usedOcrFallback),
      pdfSource: res.pdfSource,
      hasExtractedEmail: Boolean(res.email || record.hasExtractedEmail),
      hasExtractedPhone: Boolean(res.soDienThoai || record.hasExtractedPhone),
      taxDiaChi: record.taxDiaChi || res.diaChi,
      taxNguoiDaiDien: record.taxNguoiDaiDien || res.nguoiDaiDien,
    });
  }

  return {
    ok: true,
    emailRecord,
    phoneRecord,
    foundEmail: res.email,
    foundPhone: res.soDienThoai,
    usedOcrFallback: Boolean(res.usedOcrFallback),
    pdfSource: res.pdfSource,
  };
}
