import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DKKD_TAB_LIST,
  DKKD_TAB_MAP,
  type AppSettings,
  type CompanyEmailRecord,
  type CompanyPhoneRecord,
  type DkkdAnnouncementRaw,
  type DkkdAnnouncementRecord,
  type DkkdEnrichProvider,
  type DkkdScanLogRecord,
  type DkkdScanMode,
  type DkkdTabId,
  type EffectivePermissions,
} from '../types';
import {
  clearDkkdAnnouncements,
  listDkkdAnnouncements,
  listDkkdScanLogs,
} from '../services/dkkdRepository';
import {
  DkkdSyncEngine,
  extractSingleAnnouncementPdf,
  fetchDkkdTabFromWorker,
  type DkkdSyncProgress,
} from '../services/dkkdSyncService';
import { resolveWorkerBaseUrl, sleepWithAbort } from '../services/taxApiClient';
import { isPrimaryAdminEmail } from '../utils/contactMasker';

const SESSION_COOKIE_KEY = 'tracuumst_dkkd_session_cookie_v1';

function loadSessionDkkdCookie(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.sessionStorage.getItem(SESSION_COOKIE_KEY) || '';
  } catch {
    return '';
  }
}

function saveSessionDkkdCookie(val: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = val.trim();
    if (!clean) window.sessionStorage.removeItem(SESSION_COOKIE_KEY);
    else window.sessionStorage.setItem(SESSION_COOKIE_KEY, clean);
  } catch {
    // ignore
  }
}

export type AutoScanIntervalMinutes = 0 | 30 | 60;

export interface DkkdAutoScanConfig {
  autoScanOnStartup: boolean;
  selectedTabs: DkkdTabId[];
  pagesPerTab: number;
  enrichProvider: DkkdEnrichProvider;
  autoLookupTax: boolean;
  autoExtractPdfContacts: boolean;
  skipExistingInDb: boolean;
  autoIntervalMin: AutoScanIntervalMinutes;
}

const STORAGE_KEY = 'tracuumst_dkkd_auto_config_v1';

const VALID_TAB_SET = new Set<string>(DKKD_TAB_LIST.map((t) => t.id));

const DEFAULT_SELECTED_TABS: DkkdTabId[] = [
  'DANG_KY_MOI',
  'DANG_KY_THAY_DOI',
  'THONG_BAO_THAY_DOI',
  'VI_PHAM_THU_HOI',
  'GIAI_THE',
  'LOAI_KHAC',
  'HTX_TO_HOP_TAC',
];

const INITIAL_SYNC_PROGRESS: DkkdSyncProgress = {
  running: false,
  paused: false,
  stage: '',
  processed: 0,
  total: 0,
  createdCount: 0,
  updatedCount: 0,
  skippedCount: 0,
  riskAlertCount: 0,
  pdfContactsFound: 0,
  errorCount: 0,
  currentMst: '',
};

function loadPersistedDkkdConfig(defaultProvider: DkkdEnrichProvider): DkkdAutoScanConfig {
  const fallback: DkkdAutoScanConfig = {
    autoScanOnStartup: true,
    selectedTabs: DEFAULT_SELECTED_TABS,
    pagesPerTab: 1,
    enrichProvider: defaultProvider,
    autoLookupTax: true,
    autoExtractPdfContacts: true,
    skipExistingInDb: true,
    autoIntervalMin: 0,
  };

  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<DkkdAutoScanConfig>;
    const tabs = Array.isArray(parsed.selectedTabs)
      ? parsed.selectedTabs.filter((t): t is DkkdTabId => VALID_TAB_SET.has(String(t)))
      : DEFAULT_SELECTED_TABS;
    const interval =
      parsed.autoIntervalMin === 30 || parsed.autoIntervalMin === 60
        ? parsed.autoIntervalMin
        : 0;
    const provider: DkkdEnrichProvider =
      parsed.enrichProvider === 'hybrid' ||
      parsed.enrichProvider === 'gdt' ||
      parsed.enrichProvider === 'vietqr' ||
      parsed.enrichProvider === 'dkkd_only'
        ? parsed.enrichProvider
        : defaultProvider;
    const pages =
      typeof parsed.pagesPerTab === 'number' && parsed.pagesPerTab >= 1 && parsed.pagesPerTab <= 5
        ? Math.floor(parsed.pagesPerTab)
        : 1;

    return {
      autoScanOnStartup:
        typeof parsed.autoScanOnStartup === 'boolean' ? parsed.autoScanOnStartup : true,
      selectedTabs: tabs.length > 0 ? tabs : DEFAULT_SELECTED_TABS,
      pagesPerTab: pages,
      enrichProvider: provider,
      autoLookupTax:
        typeof parsed.autoLookupTax === 'boolean' ? parsed.autoLookupTax : true,
      autoExtractPdfContacts:
        typeof parsed.autoExtractPdfContacts === 'boolean'
          ? parsed.autoExtractPdfContacts
          : true,
      skipExistingInDb:
        typeof parsed.skipExistingInDb === 'boolean' ? parsed.skipExistingInDb : true,
      autoIntervalMin: interval,
    };
  } catch {
    return fallback;
  }
}

function savePersistedDkkdConfig(cfg: DkkdAutoScanConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Bỏ qua nếu bộ nhớ cục bộ bị hạn chế
  }
}

export interface UseDkkdAutoScannerParams {
  authReady: boolean;
  userId?: string;
  userEmail?: string | null;
  permissions: EffectivePermissions;
  settings: AppSettings;
  onContactsExtracted: (
    emailRecord?: CompanyEmailRecord,
    phoneRecord?: CompanyPhoneRecord,
  ) => void;
  onRequestLoadContacts: (msts: string[]) => void;
  onDatabaseChanged: () => void;
  onNotify: (type: 'ok' | 'err' | 'info', text: string) => void;
}

export function useDkkdAutoScanner({
  authReady,
  userId,
  userEmail,
  permissions,
  settings,
  onContactsExtracted,
  onRequestLoadContacts,
  onDatabaseChanged,
  onNotify,
}: UseDkkdAutoScannerParams) {
  // Khóa chặt quyền sử dụng ĐKKD chỉ duy nhất cho tài khoản Quản trị chính (thongbao.khaithue@gmail.com)
  const canUseDkkd = Boolean(
    authReady &&
      userId &&
      userEmail &&
      permissions.isSignedIn &&
      permissions.isPrimaryAdmin &&
      isPrimaryAdminEmail(userEmail),
  );

  const [config, setConfig] = useState<DkkdAutoScanConfig>(() =>
    loadPersistedDkkdConfig(settings.provider),
  );
  const [dkkdSessionCookie, setDkkdSessionCookieState] = useState<string>(() =>
    loadSessionDkkdCookie(),
  );
  const [records, setRecords] = useState<DkkdAnnouncementRecord[]>([]);
  const [scanLogs, setScanLogs] = useState<DkkdScanLogRecord[]>([]);
  const [loadingRecords, setLoadingRecords] = useState<boolean>(false);

  const [fetchingWorker, setFetchingWorker] = useState<boolean>(false);
  const [workerStageText, setWorkerStageText] = useState<string>('');
  const [workerErrorBanner, setWorkerErrorBanner] = useState<{
    code?: string;
    message: string;
  } | null>(null);
  const [syncProgress, setSyncProgress] = useState<DkkdSyncProgress>(INITIAL_SYNC_PROGRESS);
  const [singlePdfBusyId, setSinglePdfBusyId] = useState<number | null>(null);
  const [countdownSec, setCountdownSec] = useState<number>(0);
  const [isStartupRun, setIsStartupRun] = useState<boolean>(false);
  const [startupBannerText, setStartupBannerText] = useState<string>('');

  const engineRef = useRef<DkkdSyncEngine>(new DkkdSyncEngine());
  const workerAbortRef = useRef<AbortController | null>(null);
  const hasTriggeredStartupRef = useRef<boolean>(false);

  // Giữ tham chiếu mới nhất cho các callback hẹn giờ / khởi động
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const configRef = useRef(config);
  configRef.current = config;
  const dkkdCookieRef = useRef(dkkdSessionCookie);
  dkkdCookieRef.current = dkkdSessionCookie;
  const canUseDkkdRef = useRef(canUseDkkd);
  canUseDkkdRef.current = canUseDkkd;

  const isBusy = fetchingWorker || syncProgress.running;
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  const updateConfig = useCallback((patch: Partial<DkkdAutoScanConfig>) => {
    setConfig((prev) => {
      const next: DkkdAutoScanConfig = { ...prev, ...patch };
      savePersistedDkkdConfig(next);
      return next;
    });
  }, []);

  const setDkkdSessionCookie = useCallback((raw: string) => {
    const cleaned = raw.replace(/^cookie\s*:\s*/i, '').replace(/[\r\n]+/g, ' ').trim();
    setDkkdSessionCookieState(cleaned);
    saveSessionDkkdCookie(cleaned);
  }, []);

  const reloadLocalData = useCallback(async () => {
    if (!canUseDkkdRef.current) return;
    setLoadingRecords(true);
    try {
      const [annList, logs] = await Promise.all([
        listDkkdAnnouncements(600),
        listDkkdScanLogs(15),
      ]);
      if (!canUseDkkdRef.current) return;
      setRecords(annList);
      setScanLogs(logs);
    } catch {
      // Bỏ qua lỗi đọc nền
    } finally {
      setLoadingRecords(false);
    }
  }, []);

  // Khi mất quyền quản trị chính (đăng xuất / tài khoản con) -> dừng ngay mọi tiến trình và xóa sạch state ĐKKD
  useEffect(() => {
    if (!canUseDkkd) {
      workerAbortRef.current?.abort();
      engineRef.current.stop();
      hasTriggeredStartupRef.current = false;
      setFetchingWorker(false);
      setWorkerStageText('');
      setWorkerErrorBanner(null);
      setSyncProgress(INITIAL_SYNC_PROGRESS);
      setRecords([]);
      setScanLogs([]);
      setCountdownSec(0);
      setIsStartupRun(false);
      setStartupBannerText('');
      return;
    }
    void reloadLocalData();
  }, [canUseDkkd, reloadLocalData]);

  // Nạp danh bạ Email/SĐT bảo mật cho các MST đang nằm trong nhật ký ĐKKD
  useEffect(() => {
    if (!canUseDkkd || records.length === 0) return;
    const uniqueMsts = Array.from(new Set(records.map((r) => r.mst).filter(Boolean)));
    if (uniqueMsts.length > 0) {
      onRequestLoadContacts(uniqueMsts);
    }
  }, [canUseDkkd, records, onRequestLoadContacts]);

  const handleRecordUpserted = useCallback((record: DkkdAnnouncementRecord) => {
    if (!canUseDkkdRef.current) return;
    setRecords((prev) => {
      const idx = prev.findIndex(
        (item) =>
          (typeof record.id === 'number' && item.id === record.id) ||
          (item.mst === record.mst &&
            item.tabId === record.tabId &&
            item.thoiGian === record.thoiGian),
      );
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = record;
        return next;
      }
      return [record, ...prev];
    });
  }, []);

  const runSyncPipeline = useCallback(
    async (
      rawItems: DkkdAnnouncementRaw[],
      tabsScanned: DkkdTabId[],
      mode: DkkdScanMode,
      opts?: { triggeredByStartup?: boolean },
    ) => {
      if (!canUseDkkdRef.current) return;
      if (rawItems.length === 0) {
        if (!opts?.triggeredByStartup) {
          onNotify('info', 'Không tìm thấy Mã số thuế hợp lệ nào để đưa vào hàng đợi đồng bộ.');
        }
        return;
      }
      if (engineRef.current.isRunning()) {
        if (!opts?.triggeredByStartup) {
          onNotify('info', 'Hàng đợi đồng bộ ĐKKD đang chạy. Vui lòng đợi hoàn tất hoặc bấm Dừng.');
        }
        return;
      }

      const curCfg = configRef.current;
      const curSettings = settingsRef.current;

      await engineRef.current.run({
        rawItems,
        tabsScanned,
        mode,
        settings: curSettings,
        enrichProvider: curCfg.enrichProvider,
        autoLookupTax: curCfg.autoLookupTax,
        autoExtractPdfContacts: curCfg.autoExtractPdfContacts,
        skipExistingInDb: curCfg.skipExistingInDb,
        dkkdCookie: dkkdCookieRef.current,
        cloudUserId: userId,
        userEmail,
        permissions,
        callbacks: {
          onProgress: (p) => setSyncProgress(p),
          onRecordUpserted: handleRecordUpserted,
          onContactsExtracted,
          onComplete: (summary) => {
            setIsStartupRun(false);
            onDatabaseChanged();
            void reloadLocalData();
            const contactNote =
              summary.pdfContactsFound > 0
                ? ` · ${summary.pdfContactsFound} liên hệ PDF`
                : '';
            const riskNote =
              summary.riskAlertCount > 0
                ? ` · ${summary.riskAlertCount} cảnh báo rủi ro`
                : '';
            const prefix = opts?.triggeredByStartup ? 'Auto quét ĐKKD khi khởi động: ' : '';
            const msg = summary.stoppedByUser
              ? `Đã dừng đồng bộ ĐKKD (${summary.createdCount} mới, ${summary.updatedCount} cập nhật).`
              : `${prefix}Hoàn tất ${summary.totalExtracted} bố cáo: +${summary.createdCount} MST mới, ${summary.updatedCount} cập nhật${riskNote}${contactNote}.`;
            if (opts?.triggeredByStartup) {
              setStartupBannerText(msg);
            }
            onNotify(summary.stoppedByUser ? 'info' : 'ok', msg);
          },
        },
      });
    },
    [
      handleRecordUpserted,
      onContactsExtracted,
      onDatabaseChanged,
      onNotify,
      permissions,
      reloadLocalData,
      userEmail,
      userId,
    ],
  );

  const startWorkerScan = useCallback(
    async (opts?: { triggeredByStartup?: boolean }) => {
      if (!canUseDkkdRef.current || isBusyRef.current) return;
      const curCfg = configRef.current;
      const curSettings = settingsRef.current;

      if (curCfg.selectedTabs.length === 0) {
        if (!opts?.triggeredByStartup) {
          onNotify('err', 'Vui lòng chọn ít nhất 1 TAB Bố cáo ĐKKD để quét.');
        }
        return;
      }

      if (opts?.triggeredByStartup) {
        setIsStartupRun(true);
        setStartupBannerText('Đang tự động quét Bố cáo ĐKKD khi khởi động hệ thống...');
      }

      setWorkerErrorBanner(null);
      setFetchingWorker(true);
      const controller = new AbortController();
      workerAbortRef.current = controller;

      const collected: DkkdAnnouncementRaw[] = [];
      const scannedTabsOk: DkkdTabId[] = [];
      let firstFatalError: { code?: string; message: string } | null = null;
      let paginationLoginWarning = '';
      const activeDkkdCookie = dkkdCookieRef.current;

      try {
        for (let tabIdx = 0; tabIdx < curCfg.selectedTabs.length; tabIdx++) {
          const tab = curCfg.selectedTabs[tabIdx];
          if (controller.signal.aborted || !canUseDkkdRef.current) break;

          // Giãn cách nhẹ giữa các TAB để tránh cổng ĐKKD giới hạn tần suất (HTTP 429)
          if (tabIdx > 0) {
            await sleepWithAbort(450, controller.signal).catch(() => {});
            if (controller.signal.aborted || !canUseDkkdRef.current) break;
          }

          if (curCfg.pagesPerTab > 1) {
            // Ưu tiên quét liền mạch Trang 1..N trên CÙNG 1 phiên ASP.NET qua POST /api/dkkd-scan
            setWorkerStageText(
              `Đang quét ${DKKD_TAB_MAP[tab].label} (Trang 1 → ${curCfg.pagesPerTab})...`,
            );
            const batchRes = await fetchDkkdTabFromWorker({
              settings: curSettings,
              tab,
              page: 1,
              fromPage: 1,
              toPage: curCfg.pagesPerTab,
              dkkdCookie: activeDkkdCookie,
              signal: controller.signal,
            });

            if (!batchRes.ok) {
              if (!firstFatalError) {
                firstFatalError = {
                  code: batchRes.code,
                  message: batchRes.error || `Không quét được TAB ${DKKD_TAB_MAP[tab].label}.`,
                };
              }
              if (
                batchRes.code === 'WORKER_MISSING' ||
                batchRes.code === 'WORKER_OUTDATED'
              ) {
                break;
              }
              continue;
            }

            if (!scannedTabsOk.includes(tab)) scannedTabsOk.push(tab);
            collected.push(...batchRes.items);

            if (batchRes.loginRequiredForPagination || batchRes.code === 'DKKD_LOGIN_REQUIRED') {
              paginationLoginWarning =
                batchRes.warning ||
                'Cổng bocaodientu.dkkd.gov.vn yêu cầu đăng nhập tài khoản VNeID/ĐKKD để chuyển sang Trang 2 trở đi. Hệ thống đã quét xong Trang 1; hãy dán Cookie phiên ĐKKD vào mục "Cookie phiên ĐKKD" (hoặc dùng Bookmarklet Quét Tự Động 1–5 trang ngay trên trình duyệt đang mở ĐKKD).';
              continue;
            }

            // Trường hợp Worker đang chạy bản cũ (không trả về pagesScanned) -> tự động quét nối tiếp Trang 2..N
            if (!Array.isArray(batchRes.pagesScanned) && batchRes.hasNextPage) {
              for (let page = 2; page <= curCfg.pagesPerTab; page++) {
                if (controller.signal.aborted || !canUseDkkdRef.current) break;
                await sleepWithAbort(600, controller.signal).catch(() => {});
                if (controller.signal.aborted || !canUseDkkdRef.current) break;

                setWorkerStageText(
                  `Đang quét ${DKKD_TAB_MAP[tab].label} (Trang ${page}/${curCfg.pagesPerTab})...`,
                );
                const pageRes = await fetchDkkdTabFromWorker({
                  settings: curSettings,
                  tab,
                  page,
                  dkkdCookie: activeDkkdCookie,
                  signal: controller.signal,
                });

                if (
                  pageRes.loginRequiredForPagination ||
                  pageRes.code === 'DKKD_LOGIN_REQUIRED' ||
                  (pageRes.ok && pageRes.items.length === 0 && !pageRes.hasNextPage)
                ) {
                  paginationLoginWarning =
                    pageRes.warning ||
                    pageRes.error ||
                    'Cổng bocaodientu.dkkd.gov.vn yêu cầu đăng nhập tài khoản VNeID/ĐKKD để chuyển sang Trang 2 trở đi. Hệ thống đã lấy xong Trang 1; hãy dán Cookie phiên ĐKKD (hoặc dùng Bookmarklet Quét Tự Động 1–5 trang trên trình duyệt đã đăng nhập ĐKKD).';
                  break;
                }

                if (!pageRes.ok) {
                  if (!firstFatalError) {
                    firstFatalError = {
                      code: pageRes.code,
                      message: pageRes.error || `Không quét được Trang ${page} của ${DKKD_TAB_MAP[tab].label}.`,
                    };
                  }
                  break;
                }

                collected.push(...pageRes.items);
                if (!pageRes.hasNextPage) break;
              }
            }
          } else {
            // Quét Trang 1
            setWorkerStageText(`Đang quét ${DKKD_TAB_MAP[tab].label} (Trang 1/1)...`);
            const res = await fetchDkkdTabFromWorker({
              settings: curSettings,
              tab,
              page: 1,
              dkkdCookie: activeDkkdCookie,
              signal: controller.signal,
            });

            if (!res.ok) {
              if (!firstFatalError) {
                firstFatalError = {
                  code: res.code,
                  message: res.error || `Không quét được TAB ${DKKD_TAB_MAP[tab].label}.`,
                };
              }
              if (res.code === 'WORKER_MISSING' || res.code === 'WORKER_OUTDATED') {
                break;
              }
              continue;
            }

            if (!scannedTabsOk.includes(tab)) scannedTabsOk.push(tab);
            collected.push(...res.items);
          }
        }
      } finally {
        setFetchingWorker(false);
        setWorkerStageText('');
        workerAbortRef.current = null;
      }

      if (!canUseDkkdRef.current) {
        setIsStartupRun(false);
        return;
      }

      if (firstFatalError && collected.length === 0) {
        setIsStartupRun(false);
        setWorkerErrorBanner(firstFatalError);
        if (opts?.triggeredByStartup) {
          setStartupBannerText('');
        } else {
          onNotify('err', firstFatalError.message);
        }
        return;
      }

      if (paginationLoginWarning) {
        setWorkerErrorBanner({
          code: 'DKKD_LOGIN_REQUIRED',
          message: paginationLoginWarning,
        });
        if (!opts?.triggeredByStartup) {
          onNotify(
            'info',
            `Đã quét được ${collected.length} bố cáo Trang 1. Cổng ĐKKD yêu cầu đăng nhập tài khoản để mở Trang 2–${curCfg.pagesPerTab} — xem hướng dẫn ngay bên dưới.`,
          );
        }
      } else if (firstFatalError && collected.length > 0) {
        setWorkerErrorBanner({
          code: firstFatalError.code,
          message: `Đã lấy được ${collected.length} bố cáo, nhưng một số TAB gặp trở ngại: ${firstFatalError.message}`,
        });
      }

      if (collected.length === 0) {
        setIsStartupRun(false);
        setWorkerErrorBanner({
          code: 'DKKD_PARSE_ERROR',
          message:
            'Không tách được dòng bố cáo nào từ cổng ĐKKD. Bạn có thể chuyển sang Chế độ Dự phòng (Copy/Paste, Bookmarklet hoặc tải PDF).',
        });
        return;
      }

      await runSyncPipeline(
        collected,
        scannedTabsOk.length > 0 ? scannedTabsOk : curCfg.selectedTabs,
        'WORKER',
        opts,
      );
    },
    [onNotify, runSyncPipeline],
  );

  const startWorkerScanRef = useRef(startWorkerScan);
  startWorkerScanRef.current = startWorkerScan;

  // CHẾ ĐỘ AUTO QUÉT KHI APP KHỞI ĐỘNG (chỉ kích hoạt duy nhất cho tài khoản thongbao.khaithue@gmail.com)
  useEffect(() => {
    if (!canUseDkkd || !config.autoScanOnStartup) return;
    if (hasTriggeredStartupRef.current) return;

    hasTriggeredStartupRef.current = true;
    const timer = window.setTimeout(() => {
      if (!canUseDkkdRef.current || !configRef.current.autoScanOnStartup) return;
      if (isBusyRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      const curSettings = settingsRef.current;
      const { baseUrl } = resolveWorkerBaseUrl(curSettings);
      if (!baseUrl) {
        return;
      }

      void startWorkerScanRef.current({ triggeredByStartup: true });
    }, 1400);

    return () => window.clearTimeout(timer);
  }, [canUseDkkd, config.autoScanOnStartup]);

  // Lịch quét định kỳ (30 phút / 1 giờ) chạy xuyên suốt các tab khi quản trị chính đang mở App
  useEffect(() => {
    if (!canUseDkkd || config.autoIntervalMin === 0) {
      setCountdownSec(0);
      return;
    }
    const totalSeconds = config.autoIntervalMin * 60;
    setCountdownSec(totalSeconds);

    const timer = window.setInterval(() => {
      setCountdownSec((prev) => {
        if (prev <= 1) {
          if (canUseDkkdRef.current && !isBusyRef.current) {
            void startWorkerScanRef.current();
          }
          return totalSeconds;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [canUseDkkd, config.autoIntervalMin]);

  const stopAll = useCallback(() => {
    workerAbortRef.current?.abort();
    engineRef.current.stop();
    setIsStartupRun(false);
  }, []);

  const pauseSync = useCallback(() => {
    engineRef.current.pause();
    setSyncProgress((p) => ({ ...p, paused: true }));
  }, []);

  const resumeSync = useCallback(() => {
    engineRef.current.resume();
    setSyncProgress((p) => ({ ...p, paused: false }));
  }, []);

  const retryAnnouncements = useCallback(
    async (targetRecords: DkkdAnnouncementRecord[]) => {
      if (!canUseDkkdRef.current || isBusyRef.current || targetRecords.length === 0) return;
      const rawItems: DkkdAnnouncementRaw[] = targetRecords.map((r) => ({
        thoiGian: r.thoiGian,
        tenDoanhNghiep: r.tenDoanhNghiep,
        mst: r.mst,
        diaDiem: r.diaDiem,
        loaiThongBao: r.loaiThongBao,
        tabId: r.tabId,
        detailUrl: r.detailUrl,
        pageNumber: r.pageNumber,
        pdfPostbackTarget: r.pdfPostbackTarget,
        pdfPostbackArg: r.pdfPostbackArg,
        pdfInputName: r.pdfInputName,
      }));
      const tabs = Array.from(new Set(rawItems.map((i) => i.tabId)));
      await runSyncPipeline(rawItems, tabs, 'WORKER');
    },
    [runSyncPipeline],
  );

  const readSinglePdf = useCallback(
    async (record: DkkdAnnouncementRecord) => {
      if (!canUseDkkdRef.current || typeof record.id !== 'number') return;
      setSinglePdfBusyId(record.id);
      try {
        const res = await extractSingleAnnouncementPdf({
          record,
          settings: settingsRef.current,
          dkkdCookie: dkkdCookieRef.current,
          userEmail,
          permissions,
        });
        await reloadLocalData();
        if (!res.ok) {
          onNotify(
            'err',
            res.error ||
              'Không tải được file PDF trực tiếp từ cổng ĐKKD. Bạn có thể tải PDF về máy rồi kéo thả vào mục Dự phòng PDF.',
          );
          return;
        }
        if (res.emailRecord || res.phoneRecord) {
          onContactsExtracted(res.emailRecord, res.phoneRecord);
        }
        if (res.foundEmail || res.foundPhone) {
          const parts: string[] = [];
          if (res.foundPhone) parts.push('Số điện thoại');
          if (res.foundEmail) parts.push('Email');
          onNotify(
            'ok',
            `Đã trích ${parts.join(' & ')} từ PDF cho MST ${record.mst} và lưu vào kho liên hệ bảo mật.`,
          );
        } else {
          onNotify(
            'info',
            `Đã đọc xong PDF của MST ${record.mst} nhưng không thấy trường SĐT hoặc Email dạng văn bản (có thể PDF dạng ảnh scan).`,
          );
        }
      } finally {
        setSinglePdfBusyId(null);
      }
    },
    [onContactsExtracted, onNotify, permissions, reloadLocalData, userEmail],
  );

  const clearLogs = useCallback(async () => {
    if (!canUseDkkdRef.current) return;
    await clearDkkdAnnouncements();
    setRecords([]);
    onNotify('ok', 'Đã xóa nhật ký bố cáo quét (Kho DB MST vẫn được giữ nguyên).');
  }, [onNotify]);

  return {
    canUseDkkd,
    config,
    updateConfig,
    dkkdSessionCookie,
    setDkkdSessionCookie,
    records,
    scanLogs,
    loadingRecords,
    fetchingWorker,
    workerStageText,
    workerErrorBanner,
    dismissWorkerError: () => setWorkerErrorBanner(null),
    syncProgress,
    isBusy,
    singlePdfBusyId,
    countdownSec,
    isStartupRun,
    startupBannerText,
    dismissStartupBanner: () => setStartupBannerText(''),
    startWorkerScan,
    runSyncPipeline,
    stopAll,
    pauseSync,
    resumeSync,
    retryAnnouncements,
    readSinglePdf,
    clearLogs,
    reloadLocalData,
  };
}

export type DkkdAutoScannerController = ReturnType<typeof useDkkdAutoScanner>;
