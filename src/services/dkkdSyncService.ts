import {
  DKKD_TAB_MAP,
  type AppSettings,
  type CompanyEmailRecord,
  type CompanyPhoneRecord,
  type DkkdAnnouncementRaw,
  type DkkdAnnouncementRecord,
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
import { parseDkkdPdfArrayBuffer } from '../utils/dkkdPdfParser';
import {
  fetchTaxLookup,
  resolveWorkerBaseUrl,
  sleepWithAbort,
  TaxApiError,
} from './taxApiClient';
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
 * - Khi quét nhiều trang (toPage > fromPage) hoặc có Cookie phiên ĐKKD: ưu tiên POST giữ nguyên 1 phiên ASP.NET (tự fallback về GET nếu Worker cũ).
 */
export async function fetchDkkdTabFromWorker(params: {
  settings: AppSettings;
  tab: DkkdTabId;
  page: number;
  fromPage?: number;
  toPage?: number;
  dkkdCookie?: string;
  signal?: AbortSignal;
}): Promise<DkkdWorkerScanResponse> {
  const { baseUrl } = resolveWorkerBaseUrl(params.settings);
  const fromPage = Math.max(1, params.fromPage ?? params.page ?? 1);
  const toPage = Math.max(fromPage, params.toPage ?? params.page ?? fromPage);
  const cleanCookie = (params.dkkdCookie || '').trim();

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

  const usePost = toPage > fromPage || Boolean(cleanCookie);
  const timeoutMs = Math.min(35000, 14000 + (toPage - fromPage) * 5000);

  const runRequest = async (method: 'GET' | 'POST'): Promise<Response> => {
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onParentAbort);
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (method === 'POST') {
        return await fetch(`${baseUrl}/api/dkkd-scan`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            tab: params.tab,
            page: fromPage,
            fromPage,
            toPage,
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
      return await fetch(`${baseUrl}/api/dkkd-scan?${qs.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onParentAbort);
    }
  };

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
      return {
        ok: false,
        tab: params.tab,
        page: fromPage,
        totalFound: 0,
        hasNextPage: false,
        items: [],
        code: 'DKKD_BLOCKED',
        error: 'Worker không trả về JSON hợp lệ cho /api/dkkd-scan.',
      };
    }

    const data = (await res.json()) as Partial<DkkdWorkerScanResponse>;
    if (!data.ok) {
      return {
        ok: false,
        tab: params.tab,
        page: fromPage,
        pagesScanned: Array.isArray(data.pagesScanned) ? data.pagesScanned : [],
        totalFound: 0,
        hasNextPage: false,
        loginRequiredForPagination: Boolean(data.loginRequiredForPagination),
        items: [],
        code: data.code || 'DKKD_BLOCKED',
        error: data.error || `Không quét được TAB ${DKKD_TAB_MAP[params.tab].label}.`,
      };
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
      totalFound: items.length,
      hasNextPage: Boolean(data.hasNextPage),
      loginRequiredForPagination: Boolean(data.loginRequiredForPagination),
      code: data.code,
      warning: data.warning,
      items,
      scannedAt: data.scannedAt || new Date().toISOString(),
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      tab: params.tab,
      page: fromPage,
      totalFound: 0,
      hasNextPage: false,
      items: [],
      code: isTimeout ? 'DKKD_TIMEOUT' : 'DKKD_BLOCKED',
      error: isTimeout
        ? 'Quá thời gian chờ phản hồi từ cổng Bố cáo ĐKKD.'
        : 'Lỗi mạng hoặc CORS khi gọi Worker /api/dkkd-scan.',
    };
  }
}

/**
 * Tải file PDF Bố cáo trung gian qua Cloudflare Worker (/api/dkkd-pdf) và giải mã văn bản tại trình duyệt.
 */
export async function fetchAndParseAnnouncementPdf(params: {
  settings: AppSettings;
  announcement: Pick<
    DkkdAnnouncementRecord,
    'tabId' | 'detailUrl' | 'pageNumber' | 'pdfPostbackTarget' | 'pdfPostbackArg' | 'pdfInputName'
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
  if (!announcement.detailUrl && !announcement.pdfPostbackTarget && !announcement.pdfInputName) {
    return {
      ok: false,
      error: 'Bản ghi không có đường dẫn hoặc mã postback tải file PDF.',
    };
  }

  const cleanCookie = (params.dkkdCookie || '').trim();
  const qs = new URLSearchParams({
    tab: announcement.tabId,
    page: String(announcement.pageNumber || 1),
  });
  if (announcement.detailUrl) qs.set('detailUrl', announcement.detailUrl);
  if (announcement.pdfPostbackTarget) qs.set('postbackTarget', announcement.pdfPostbackTarget);
  if (announcement.pdfPostbackArg) qs.set('postbackArg', announcement.pdfPostbackArg);
  if (announcement.pdfInputName) qs.set('inputName', announcement.pdfInputName);

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 16000);

  try {
    let res: Response;
    if (cleanCookie) {
      res = await fetch(`${baseUrl}/api/dkkd-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tab: announcement.tabId,
          page: announcement.pageNumber || 1,
          detailUrl: announcement.detailUrl || '',
          postbackTarget: announcement.pdfPostbackTarget || '',
          postbackArg: announcement.pdfPostbackArg || '',
          inputName: announcement.pdfInputName || '',
          dkkdCookie: cleanCookie,
        }),
        signal: controller.signal,
      });
      if (res.status === 404 || res.status === 405) {
        res = await fetch(`${baseUrl}/api/dkkd-pdf?${qs.toString()}`, {
          method: 'GET',
          signal: controller.signal,
        });
      }
    } else {
      res = await fetch(`${baseUrl}/api/dkkd-pdf?${qs.toString()}`, {
        method: 'GET',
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

    const buf = await res.arrayBuffer();
    return await parseDkkdPdfArrayBuffer(buf);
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
        errorCount: 0,
      });
      return;
    }

    // Cấu hình tốc độ an toàn theo yêu cầu (HYBRID/GDT: 1 luồng 1200ms; VIETQR: 2 luồng 500ms)
    const isDkkdOnly = !options.autoLookupTax || options.enrichProvider === 'dkkd_only';

    const concurrency = isDkkdOnly
      ? 2
      : options.enrichProvider === 'vietqr'
        ? Math.min(Math.max(options.settings.vietqrConcurrency, 1), 2)
        : 1;

    const delayMs = isDkkdOnly
      ? 140
      : options.enrichProvider === 'vietqr'
        ? Math.max(options.settings.vietqrDelayMs, 500)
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

      // 3A. Trích xuất SĐT & Email từ PDF Bố cáo (cho DN Mới thành lập & DN Đang thay đổi)
      let pdfEmail = raw.extractedEmail || '';
      let pdfPhone = raw.extractedPhone || '';
      let pdfAddress = raw.extractedAddress || '';
      let pdfRep = raw.extractedRepresentative || '';
      let pdfStatus: DkkdAnnouncementRecord['pdfStatus'] = 'NONE';

      if (task.shouldExtractPdf) {
        if (pdfEmail || pdfPhone) {
          pdfStatus = 'EXTRACTED';
        } else if (raw.detailUrl || raw.pdfPostbackTarget || raw.pdfInputName) {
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
            pdfStatus = pdfEmail || pdfPhone || pdfAddress ? 'EXTRACTED' : 'FAILED';
          } else {
            pdfStatus = 'FAILED';
          }
        }

        if (pdfEmail || pdfPhone) {
          pdfContactsFound += 1;
          const savedContacts = await persistExtractedPdfContactToSecureVault({
            mst: raw.mst,
            email: pdfEmail,
            phone: pdfPhone,
            tabId: raw.tabId,
            userEmail: options.userEmail,
            permissions: options.permissions,
          });
          if (savedContacts.emailRecord || savedContacts.phoneRecord) {
            options.callbacks.onContactsExtracted(
              savedContacts.emailRecord,
              savedContacts.phoneRecord,
            );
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
        return false;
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
        return false;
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
        return false;
      }

      // 3D. Tra cứu chi tiết qua GDT / HYBRID / VIETQR (có tự thử lại khi 422/429/5xx)
      const effectiveSettings: AppSettings = {
        ...options.settings,
        provider: options.enrichProvider,
      };

      let lookupResult: TaxLookupResult | null = null;
      let lastErrorMsg = '';

      for (let attempt = 0; attempt <= 2; attempt++) {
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
          const retryable = err instanceof TaxApiError && err.retryable;
          if (!retryable || attempt === 2) break;
          const waitSec =
            err instanceof TaxApiError && err.httpStatus === 429
              ? Math.min((err.retryAfterSec || 12) + 1, 35)
              : attempt === 0
                ? 2
                : 4;
          await sleepWithAbort(waitSec * 1000, signal).catch(() => {});
        }
      }

      if (this.stoppedByUser || signal.aborted) return true;

      if (!lookupResult) {
        errorCount += 1;
        if (typeof annId === 'number') {
          const updated = await updateDkkdAnnouncementState(annId, {
            syncStatus: 'ERROR',
            pdfStatus,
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

        const madeNetworkCall = await processTask(tasks[idx]);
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
      errorCount,
    });
  }
}

/**
 * Đọc PDF riêng lẻ cho 1 bản ghi bố cáo bất kỳ trong bảng (khi người dùng bấm nút "Đọc PDF").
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
    });
    emailRecord = saved.emailRecord;
    phoneRecord = saved.phoneRecord;
  }

  if (typeof record.id === 'number') {
    await updateDkkdAnnouncementState(record.id, {
      pdfStatus: res.email || res.soDienThoai ? 'EXTRACTED' : 'FAILED',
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
  };
}
