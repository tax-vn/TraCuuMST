import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as XLSX from 'xlsx';
import {
  Play,
  Pause,
  Square,
  RotateCw,
  RefreshCw,
  Download,
  Trash2,
  Info,
  CheckCircle2,
  AlertCircle,
  X,
  LogIn,
  LogOut,
  Loader2,
  ShieldCheck,
  Lock,
  FileSpreadsheet,
  Radar,
  Database,
} from 'lucide-react';
import type {
  AppSettings,
  AppWorkspaceTab,
  BatchRow,
  CompanyEmailRecord,
  CompanyPhoneRecord,
  DkkdAnnouncementRecord,
  KpiFilterKey,
  LookupProgress,
  ParsedExcelWorkbook,
  ProviderMode,
  TaxLookupResult,
} from './types';
import { parsePastedInput, validateAndNormalizeMst } from './utils/mstValidator';
import { compareCompanyNames } from './utils/nameMatcher';
import {
  extractRowsFromParsedWorkbook,
  parseSheetFromWorkbook,
  readSpreadsheetFile,
} from './utils/excelParser';
import {
  fetchTaxLookup,
  loadAppSettings,
  saveAppSettings,
} from './services/taxApiClient';
import {
  bulkMergeCachedResults,
  getSmartCachedResult,
  purgeDemoRecordsFromIndexedDb,
  saveCachedResult,
  saveLookupSession,
  type LookupSessionRecord,
  type MstCacheRecord,
} from './services/db';
import { getMstCacheRecord, listAllMstCacheRecords } from './services/dkkdRepository';
import { LookupQueueEngine } from './services/lookupQueue';
import { useFirebaseAuth } from './contexts/FirebaseAuthContext';
import {
  backfillLocalCacheToPublicDirectory,
  getCloudCachedMst,
  getPublicMstRecord,
  loadCloudSettings,
  pullPublicMstDirectory,
  saveCloudCachedMst,
  saveCloudLookupSession,
  saveCloudSettings,
  savePublicMstRecord,
} from './services/cloudSyncService';
import {
  fetchCompanyEmailsByMsts,
  fetchCompanyPhonesByMsts,
  saveCompanyContact,
} from './services/contactDirectoryService';
import {
  isD1HitStale,
  lookupMstFromD1,
  mergeFreshResultWithD1Fallback,
  queueBusinessSyncToD1,
  setActiveD1SyncSettings,
  taxResultToD1SyncRow,
} from './services/d1DirectoryService';
import { InputPanel } from './components/InputPanel';
import { ColumnMapperModal } from './components/ColumnMapperModal';
import { ResultsTable } from './components/ResultsTable';
import { DetailDrawer } from './components/DetailDrawer';
import { SettingsModal } from './components/SettingsModal';
import { HistoryCacheModal } from './components/HistoryCacheModal';
import { ExportModal } from './components/ExportModal';
import { PermissionsModal } from './components/PermissionsModal';
import { AccessRequestModal, type AccessRequestModalPreset } from './components/AccessRequestModal';
import { DkkdScannerPanel } from './components/DkkdScannerPanel';
import { MstDatabaseView } from './components/MstDatabaseView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SeoFaqSection } from './components/SeoFaqSection';
import { useDkkdAutoScanner } from './hooks/useDkkdAutoScanner';

const INITIAL_PROGRESS: LookupProgress = {
  running: false,
  paused: false,
  processedUnique: 0,
  totalUnique: 0,
  cacheHits: 0,
  highRiskCount: 0,
  errorCount: 0,
  startedAt: null,
  etaSeconds: null,
  currentMst: '',
};

function buildBatchRowsFromItems(
  items: Array<{
    mst: string;
    name: string;
    note: string;
    originalRowData?: Record<string, string>;
  }>,
  suggestLeadingZero: boolean,
): BatchRow[] {
  const firstRowByKey = new Map<string, number>();

  return items.map((item, index) => {
    const rowIndex = index + 1;
    const v = validateAndNormalizeMst(item.mst, suggestLeadingZero);

    let isDuplicate = false;
    let duplicateOfRow: number | undefined;
    if (v.lookupKey) {
      const existing = firstRowByKey.get(v.lookupKey);
      if (existing) {
        isDuplicate = true;
        duplicateOfRow = existing;
      } else {
        firstRowByKey.set(v.lookupKey, rowIndex);
      }
    }

    return {
      id: `row_${rowIndex}_${Math.random().toString(36).slice(2, 8)}`,
      rowIndex,
      mstGoc: v.raw,
      mstChuan: v.mstChuan,
      lookupKey: v.lookupKey,
      entityType: v.entityType,
      validationStatus: v.status,
      validationMessage: v.message,
      tenCongTyGoc: item.name.trim(),
      maDoiTuongGoc: item.note.trim(),
      isDuplicate,
      duplicateOfRow,
      lookupState: v.canLookup ? 'CHO' : 'HOAN_THANH',
      fromCache: false,
      originalRowData: item.originalRowData,
    };
  });
}

function formatEta(seconds: number | null): string {
  if (seconds === null) return '—';
  if (seconds <= 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}p ${s}s` : `${s}s`;
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());
  useEffect(() => {
    setActiveD1SyncSettings(settings);
  }, [settings]);
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [sourceLabel, setSourceLabel] = useState<string>('');

  // Workbook Excel đang mở để cho phép chỉnh lại ánh xạ cột
  const workbookRef = useRef<XLSX.WorkBook | null>(null);
  const [parsedWorkbook, setParsedWorkbook] = useState<ParsedExcelWorkbook | null>(null);
  const [mapperOpen, setMapperOpen] = useState(false);

  // Tab không gian làm việc chính (3 chế độ)
  const [activeWorkspace, setActiveWorkspace] = useState<AppWorkspaceTab>('batch');
  const [dbRefreshToken, setDbRefreshToken] = useState<number>(0);

  // Các modal / drawer
  const [selectedDetailRow, setSelectedDetailRow] = useState<BatchRow | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [accessRequestOpen, setAccessRequestOpen] = useState(false);
  const [accessRequestPreset, setAccessRequestPreset] = useState<AccessRequestModalPreset | null>(null);

  // Kho Email & Số điện thoại nội bộ (tách đôi bảo mật theo quyền tài khoản)
  const [internalEmails, setInternalEmails] = useState<Record<string, CompanyEmailRecord>>({});
  const [internalPhones, setInternalPhones] = useState<Record<string, CompanyPhoneRecord>>({});
  const [extraContactMsts, setExtraContactMsts] = useState<string[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const queriedEmailMstsRef = useRef<Set<string>>(new Set());
  const queriedPhoneMstsRef = useRef<Set<string>>(new Set());

  // Lọc bảng & thông báo
  const [activeFilter, setActiveFilter] = useState<KpiFilterKey>('ALL');
  const [toast, setToast] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  // Tra cứu nhanh 1 MST
  const [quickLoading, setQuickLoading] = useState(false);
  const [quickError, setQuickError] = useState('');

  // Hàng đợi tra cứu
  const queueRef = useRef<LookupQueueEngine>(new LookupQueueEngine());
  const [progress, setProgress] = useState<LookupProgress>(INITIAL_PROGRESS);

  // Tham chiếu mới nhất của rows & sourceLabel để lưu lịch sử sau khi hàng đợi kết thúc
  const rowsRef = useRef<BatchRow[]>(rows);
  rowsRef.current = rows;
  const sourceLabelRef = useRef<string>(sourceLabel);
  sourceLabelRef.current = sourceLabel;

  // Xác thực Google, phân quyền RBAC & đồng bộ đám mây Firebase
  const {
    user,
    authReady,
    signingIn,
    authError,
    permissions,
    ownAccessRequest,
    adminAccessRequests,
    pendingRequestCount,
    signInWithGoogle,
    signOutGoogle,
    clearAuthError,
  } = useFirebaseAuth();
  const syncedCloudUidRef = useRef<string | null>(null);

  const showToast = useCallback((type: 'ok' | 'err' | 'info', text: string) => {
    setToast({ type, text });
  }, []);

  useEffect(() => {
    if (!authError) return;
    showToast('err', authError);
    clearAuthError();
  }, [authError, clearAuthError, showToast]);

  // Dọn sạch mọi bản ghi dữ liệu mẫu (DEMO) cũ nếu còn tồn đọng trong IndexedDB
  useEffect(() => {
    void purgeDemoRecordsFromIndexedDb().then((removed) => {
      if (removed > 0) {
        setDbRefreshToken((n) => n + 1);
      }
    });
  }, []);

  // Đồng bộ thẻ canonical, og:url và document.title động chuẩn SEO theo ngữ cảnh hiển thị
  const initialMstQueryHandledRef = useRef(false);
  useEffect(() => {
    const baseTitle = 'Tra Cứu MST – Tra cứu Mã số thuế & Rủi ro Hóa đơn';
    if (selectedDetailRow?.result?.found && selectedDetailRow.result.tenChinhThuc) {
      document.title = `${selectedDetailRow.mstChuan} – ${selectedDetailRow.result.tenChinhThuc} | Tra Cứu MST`;
    } else if (activeWorkspace === 'database') {
      document.title = 'Kho Cơ sở dữ liệu MST Doanh nghiệp | Tra Cứu MST';
    } else if (activeWorkspace === 'dkkd') {
      document.title = 'Bố cáo Điện tử ĐKKD mới thành lập | Tra Cứu MST';
    } else {
      document.title = baseTitle;
    }

    const currentCanonical = `${window.location.origin}${window.location.pathname}`;
    const canonicalEl = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (canonicalEl && currentCanonical.startsWith('https://')) {
      canonicalEl.href = currentCanonical;
    }
    const ogUrlEl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (ogUrlEl && currentCanonical.startsWith('https://')) {
      ogUrlEl.content = currentCanonical;
    }
  }, [activeWorkspace, selectedDetailRow]);

  // Hỗ trợ tham số URL ?mst=... từ Google SearchAction Sitelinks SearchBox
  useEffect(() => {
    if (initialMstQueryHandledRef.current) return;
    initialMstQueryHandledRef.current = true;
    try {
      const params = new URLSearchParams(window.location.search);
      const qMst = (params.get('mst') || '').trim();
      if (qMst && /^[0-9\-\s]{9,16}$/.test(qMst)) {
        void handleQuickLookup(qMst);
      }
    } catch {
      // Bỏ qua nếu URL không hợp lệ
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tải cài đặt đồng bộ (chỉ quản trị chính) & đồng bộ nền MST thật khi đăng nhập
  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      syncedCloudUidRef.current = null;
      setPermissionsOpen(false);
      setSettingsOpen(false);
      setAccessRequestOpen(false);
      return;
    }
    if (!permissions.isPrimaryAdmin) {
      setSettingsOpen(false);
    }
    if (syncedCloudUidRef.current === user.uid) return;
    syncedCloudUidRef.current = user.uid;

    let cancelled = false;
    if (permissions.isPrimaryAdmin) {
      void loadCloudSettings(user.uid)
        .then((cloud) => {
          if (cancelled || !cloud) return;
          setSettings((prev) => {
            const merged: AppSettings = { ...prev, ...cloud };
            saveAppSettings(merged);
            return merged;
          });
        })
        .catch(() => {
          // Không làm gián đoạn phiên cục bộ nếu mạng yếu
        });
    }

    // Đồng bộ 2 chiều đầy đủ giữa IndexedDB cục bộ và Kho DB MST dùng chung (/publicMstDirectory)
    void Promise.all([listAllMstCacheRecords(), pullPublicMstDirectory(2000)])
      .then(async ([localRecs, cloudEntries]) => {
        if (cancelled) return;
        const mergedDown =
          cloudEntries.length > 0 ? await bulkMergeCachedResults(cloudEntries) : 0;
        if (!cancelled && mergedDown > 0) {
          setDbRefreshToken((n) => n + 1);
        }
        if (!cancelled && localRecs.length > 0) {
          await backfillLocalCacheToPublicDirectory(user.uid, localRecs, cloudEntries);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [authReady, user, permissions.isPrimaryAdmin]);

  // Xóa sạch bộ nhớ đệm liên hệ trong RAM ngay khi đăng xuất hoặc bị thu hồi quyền xem
  useEffect(() => {
    if (!permissions.canViewEmail) {
      setInternalEmails({});
      queriedEmailMstsRef.current.clear();
    }
  }, [permissions.canViewEmail]);

  useEffect(() => {
    if (!permissions.canViewPhone) {
      setInternalPhones({});
      queriedPhoneMstsRef.current.clear();
    }
  }, [permissions.canViewPhone]);

  // Tải lô Email & SĐT nội bộ từ Firestore theo danh sách MST đang hiển thị trên cả 3 tab (chỉ gọi khi được cấp quyền)
  const uniqueRowMstKeyString = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      if (r.mstChuan) set.add(r.mstChuan);
      if (r.result?.mst) set.add(r.result.mst);
    }
    for (const m of extraContactMsts) {
      if (m) set.add(m);
    }
    return Array.from(set).sort().join(',');
  }, [rows, extraContactMsts]);

  useEffect(() => {
    if (!authReady || !user) return;
    if (!permissions.canViewEmail && !permissions.canViewPhone) return;
    if (!uniqueRowMstKeyString) return;

    const allMsts = uniqueRowMstKeyString.split(',').filter(Boolean);
    const missingEmails = permissions.canViewEmail
      ? allMsts.filter((m) => !queriedEmailMstsRef.current.has(m))
      : [];
    const missingPhones = permissions.canViewPhone
      ? allMsts.filter((m) => !queriedPhoneMstsRef.current.has(m))
      : [];

    if (missingEmails.length === 0 && missingPhones.length === 0) return;

    let cancelled = false;
    setContactsLoading(true);

    const tasks: Array<Promise<void>> = [];

    if (missingEmails.length > 0) {
      missingEmails.forEach((m) => queriedEmailMstsRef.current.add(m));
      tasks.push(
        fetchCompanyEmailsByMsts(missingEmails).then((fetched) => {
          if (!cancelled && Object.keys(fetched).length > 0) {
            setInternalEmails((prev) => ({ ...prev, ...fetched }));
          }
        }),
      );
    }

    if (missingPhones.length > 0) {
      missingPhones.forEach((m) => queriedPhoneMstsRef.current.add(m));
      tasks.push(
        fetchCompanyPhonesByMsts(missingPhones).then((fetched) => {
          if (!cancelled && Object.keys(fetched).length > 0) {
            setInternalPhones((prev) => ({ ...prev, ...fetched }));
          }
        }),
      );
    }

    void Promise.all(tasks).finally(() => {
      if (!cancelled) setContactsLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    user,
    permissions.canViewEmail,
    permissions.canViewPhone,
    uniqueRowMstKeyString,
  ]);

  const handleTriggerSignIn = useCallback(() => {
    void signInWithGoogle().then((signed) => {
      if (signed) {
        showToast(
          'ok',
          `Đã đăng nhập ${signed.displayName || signed.email}. Hệ thống đang áp dụng phân quyền và đồng bộ dữ liệu.`,
        );
      }
    });
  }, [showToast, signInWithGoogle]);

  const handleOpenAccessRequest = useCallback(
    (preset?: AccessRequestModalPreset) => {
      if (!user) {
        showToast(
          'info',
          'Vui lòng đăng nhập Google trước để gửi yêu cầu mở quyền tới quản trị viên.',
        );
        handleTriggerSignIn();
        return;
      }
      if (permissions.isPrimaryAdmin) {
        setPermissionsOpen(true);
        return;
      }
      setAccessRequestPreset(preset || null);
      setAccessRequestOpen(true);
    },
    [handleTriggerSignIn, permissions.isPrimaryAdmin, showToast, user],
  );

  const handleLockedContactClick = useCallback(
    (fieldLabel: 'Email' | 'Số điện thoại') => {
      if (!user) {
        showToast(
          'info',
          `Thông tin ${fieldLabel} được ẩn bảo vệ. Vui lòng đăng nhập Google để gửi yêu cầu mở quyền...`,
        );
        handleTriggerSignIn();
        return;
      }
      handleOpenAccessRequest({
        defaultEmail: fieldLabel === 'Email' || !permissions.canViewEmail,
        defaultPhone: fieldLabel === 'Số điện thoại' || !permissions.canViewPhone,
      });
    },
    [
      handleOpenAccessRequest,
      handleTriggerSignIn,
      permissions.canViewEmail,
      permissions.canViewPhone,
      showToast,
      user,
    ],
  );

  const handleSaveCompanyContact = useCallback(
    async (params: {
      mst: string;
      email?: string;
      phone?: string;
      note: string;
      saveEmail: boolean;
      savePhone: boolean;
    }) => {
      if (!user?.email) {
        throw new Error('Bạn cần đăng nhập Google để lưu thông tin liên hệ nội bộ.');
      }
      const saved = await saveCompanyContact({
        ...params,
        source: 'manual',
        updatedByEmail: user.email,
      });
      if (saved.emailRecord) {
        queriedEmailMstsRef.current.add(params.mst);
        setInternalEmails((prev) => ({ ...prev, [params.mst]: saved.emailRecord! }));
      }
      if (saved.phoneRecord) {
        queriedPhoneMstsRef.current.add(params.mst);
        setInternalPhones((prev) => ({ ...prev, [params.mst]: saved.phoneRecord! }));
      }
      showToast('ok', `Đã lưu thông tin liên hệ nội bộ cho MST ${params.mst}.`);
    },
    [showToast, user],
  );

  const handleContactsImported = useCallback(
    (
      importedEmails: Record<string, CompanyEmailRecord>,
      importedPhones: Record<string, CompanyPhoneRecord>,
    ) => {
      const emailKeys = Object.keys(importedEmails);
      if (emailKeys.length > 0) {
        emailKeys.forEach((m) => queriedEmailMstsRef.current.add(m));
        setInternalEmails((prev) => ({ ...prev, ...importedEmails }));
      }
      const phoneKeys = Object.keys(importedPhones);
      if (phoneKeys.length > 0) {
        phoneKeys.forEach((m) => queriedPhoneMstsRef.current.add(m));
        setInternalPhones((prev) => ({ ...prev, ...importedPhones }));
      }
    },
    [],
  );

  const handleRequestLoadContactsForMsts = useCallback((msts: string[]) => {
    if (msts.length === 0) return;
    setExtraContactMsts((prev) => {
      const existing = new Set(prev);
      let added = false;
      for (const m of msts) {
        const clean = m.trim();
        if (clean && !existing.has(clean)) {
          existing.add(clean);
          added = true;
        }
      }
      return added ? Array.from(existing) : prev;
    });
  }, []);

  const handleSingleContactExtracted = useCallback(
    (emailRecord?: CompanyEmailRecord, phoneRecord?: CompanyPhoneRecord) => {
      if (emailRecord) {
        queriedEmailMstsRef.current.add(emailRecord.mst);
        setInternalEmails((prev) => ({ ...prev, [emailRecord.mst]: emailRecord }));
      }
      if (phoneRecord) {
        queriedPhoneMstsRef.current.add(phoneRecord.mst);
        setInternalPhones((prev) => ({ ...prev, [phoneRecord.mst]: phoneRecord }));
      }
    },
    [],
  );

  const handleOpenDetailFromCache = useCallback((cacheRecord: MstCacheRecord) => {
    const v = validateAndNormalizeMst(cacheRecord.mst, true);
    const detailRow: BatchRow = {
      id: `db_${cacheRecord.mst}_${Date.now()}`,
      rowIndex: 1,
      mstGoc: cacheRecord.mst,
      mstChuan: v.mstChuan || cacheRecord.mst,
      lookupKey: v.lookupKey || cacheRecord.mst,
      entityType: v.entityType,
      validationStatus: v.status,
      validationMessage: v.message,
      tenCongTyGoc: '',
      maDoiTuongGoc: cacheRecord.note || (cacheRecord.updatedSource === 'DKKD_SCAN' ? 'Quét Bố cáo ĐKKD' : 'Kho DB MST'),
      isDuplicate: false,
      lookupState: 'HOAN_THANH',
      fromCache: true,
      result: cacheRecord.data,
    };
    setSelectedDetailRow(detailRow);
  }, []);

  const handleOpenDetailByMst = useCallback(
    async (mst: string, fallbackRecord?: DkkdAnnouncementRecord) => {
      const cached = await getMstCacheRecord(mst);
      if (cached) {
        handleOpenDetailFromCache(cached);
        return;
      }
      const v = validateAndNormalizeMst(mst, true);
      const fallbackRow: BatchRow = {
        id: `dkkd_${mst}_${Date.now()}`,
        rowIndex: 1,
        mstGoc: mst,
        mstChuan: v.mstChuan || mst,
        lookupKey: v.lookupKey || mst,
        entityType: v.entityType,
        validationStatus: v.status,
        validationMessage: v.message,
        tenCongTyGoc: fallbackRecord?.tenDoanhNghiep || '',
        maDoiTuongGoc: fallbackRecord?.loaiThongBao || 'Bố cáo ĐKKD',
        isDuplicate: false,
        lookupState: fallbackRecord?.taxTinhTrangGoc ? 'HOAN_THANH' : 'CHO',
        fromCache: false,
        result: fallbackRecord?.taxTinhTrangGoc
          ? {
              ok: true,
              found: true,
              source: 'HYBRID',
              mst,
              tenChinhThuc: fallbackRecord.taxTenChinhThuc || fallbackRecord.tenDoanhNghiep,
              tenQuocTe: '',
              tenVietTat: '',
              diaChi: fallbackRecord.taxDiaChi || fallbackRecord.diaDiem || '',
              nguoiDaiDien: fallbackRecord.taxNguoiDaiDien || '',
              coQuanThue: fallbackRecord.taxCoQuanThue || '',
              ngayThayDoiThongTin: fallbackRecord.thoiGian,
              tinhTrangGoc: fallbackRecord.taxTinhTrangGoc,
              mucDoRuiRo: fallbackRecord.taxMucDoRuiRo || 'CHUA_XAC_THUC',
              captchaAttempts: 0,
              fetchedAt: fallbackRecord.updatedAt || fallbackRecord.scannedAt,
              warning: '',
            }
          : undefined,
      };
      setSelectedDetailRow(fallbackRow);
    },
    [handleOpenDetailFromCache],
  );

  // Động cơ Quét ĐKKD + Auto Quét khi khởi động (chỉ hoạt động duy nhất cho tài khoản thongbao.khaithue@gmail.com)
  const dkkdScanner = useDkkdAutoScanner({
    authReady,
    userId: user?.uid,
    userEmail: user?.email,
    permissions,
    settings,
    onContactsExtracted: handleSingleContactExtracted,
    onRequestLoadContacts: handleRequestLoadContactsForMsts,
    onDatabaseChanged: () => {
      setDbRefreshToken((n) => n + 1);
      if (user?.uid) {
        void listAllMstCacheRecords()
          .then((recs) => backfillLocalCacheToPublicDirectory(user.uid, recs))
          .catch(() => {});
      }
    },
    onNotify: showToast,
  });

  // Nếu đang mở tab ĐKKD mà người dùng đăng xuất hoặc không phải quản trị chính -> lập tức chuyển về tab Tra cứu hàng loạt
  useEffect(() => {
    if (activeWorkspace === 'dkkd' && !dkkdScanner.canUseDkkd) {
      setActiveWorkspace('batch');
    }
  }, [activeWorkspace, dkkdScanner.canUseDkkd]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  // Cập nhật & lưu cài đặt
  const handleUpdateSettings = useCallback(
    (next: AppSettings) => {
      setSettings(next);
      saveAppSettings(next);
      if (user) {
        void saveCloudSettings(user.uid, next).catch(() => {});
      }
      showToast(
        'ok',
        user
          ? 'Đã lưu cấu hình Worker và đồng bộ lên Firebase.'
          : 'Đã lưu cấu hình Cloudflare Worker.',
      );
    },
    [showToast, user],
  );

  const handleToggleLeadingZero = useCallback(
    (value: boolean) => {
      const next = { ...settings, suggestLeadingZero: value };
      setSettings(next);
      saveAppSettings(next);
      if (user) {
        void saveCloudSettings(user.uid, next).catch(() => {});
      }

      // Tính toán lại cấu trúc cho danh sách hiện tại nếu chưa chạy hàng đợi
      if (rowsRef.current.length > 0 && !queueRef.current.isRunning()) {
        const items = rowsRef.current.map((r) => ({
          mst: r.mstGoc,
          name: r.tenCongTyGoc,
          note: r.maDoiTuongGoc,
          originalRowData: r.originalRowData,
        }));
        setRows(buildBatchRowsFromItems(items, value));
        showToast(
          'info',
          value
            ? 'Đã bật gợi ý bù số 0 đầu cho chuỗi 9 chữ số.'
            : 'Đã tắt gợi ý bù số 0 đầu — chuỗi 9 số sẽ gắn cờ Sai cấu trúc.',
        );
      }
    },
    [settings, showToast, user],
  );

  const handleChangeProvider = useCallback(
    (provider: ProviderMode) => {
      const next = { ...settings, provider };
      setSettings(next);
      saveAppSettings(next);
      if (user) {
        void saveCloudSettings(user.uid, next).catch(() => {});
      }
    },
    [settings, user],
  );

  // Ánh xạ kết quả tra cứu cho toàn bộ các dòng có cùng lookupKey
  const applyLookupResultToRows = useCallback(
    (lookupKey: string, result: TaxLookupResult, fromCache: boolean) => {
      setRows((prev) =>
        prev.map((row) => {
          if (row.lookupKey !== lookupKey) return row;
          let nameSimilarity: number | undefined;
          let isNameMismatch: boolean | undefined;

          if (row.tenCongTyGoc && result.found && result.tenChinhThuc) {
            const cmp = compareCompanyNames(
              row.tenCongTyGoc,
              result.tenChinhThuc,
              result.tenVietTat,
            );
            if (cmp) {
              nameSimilarity = cmp.similarity;
              isNameMismatch = cmp.isMismatch;
            }
          }

          return {
            ...row,
            lookupState: 'HOAN_THANH',
            errorMessage: undefined,
            fromCache,
            result,
            nameSimilarity,
            isNameMismatch,
          };
        }),
      );
    },
    [],
  );

  // Chạy hàng đợi tra cứu cho tập danh sách dòng chỉ định
  const startQueueForRows = useCallback(
    async (
      targetRows: BatchRow[],
      options: { bypassCache: boolean; modeLabel: string },
    ) => {
      if (queueRef.current.isRunning()) return;

      // Khử trùng lặp theo lookupKey để mỗi MST duy nhất chỉ gọi 1 lần
      const uniqueTasksMap = new Map<
        string,
        { lookupKey: string; mstChuan: string; entityType: 'dn' | 'cn' }
      >();

      for (const row of targetRows) {
        if (row.validationStatus === 'SAI_CAU_TRUC' || !row.lookupKey) continue;
        if (!uniqueTasksMap.has(row.lookupKey)) {
          uniqueTasksMap.set(row.lookupKey, {
            lookupKey: row.lookupKey,
            mstChuan: row.mstChuan,
            entityType: row.entityType,
          });
        }
      }

      const tasks = Array.from(uniqueTasksMap.values());
      if (tasks.length === 0) {
        showToast('info', 'Không có Mã số thuế hợp lệ nào cần tra cứu.');
        return;
      }

      const taskKeySet = new Set(tasks.map((t) => t.lookupKey));
      setRows((prev) =>
        prev.map((row) =>
          taskKeySet.has(row.lookupKey)
            ? {
                ...row,
                lookupState: 'CHO',
                errorMessage: undefined,
                ...(options.bypassCache ? { fromCache: false } : {}),
              }
            : row,
        ),
      );

      await queueRef.current.run({
        tasks,
        settings,
        bypassCache: options.bypassCache,
        cloudUserId: user?.uid,
        callbacks: {
          onTaskStart: (lookupKey) => {
            setRows((prev) =>
              prev.map((row) =>
                row.lookupKey === lookupKey
                  ? { ...row, lookupState: 'DANG_TRA', errorMessage: undefined }
                  : row,
              ),
            );
          },
          onTaskSuccess: (lookupKey, result, fromCache) => {
            applyLookupResultToRows(lookupKey, result, fromCache);
          },
          onTaskError: (lookupKey, message) => {
            setRows((prev) =>
              prev.map((row) =>
                row.lookupKey === lookupKey
                  ? { ...row, lookupState: 'LOI', errorMessage: message }
                  : row,
              ),
            );
          },
          onProgress: (p) => {
            setProgress(p);
          },
          onComplete: (stoppedByUser) => {
            const latestRows = rowsRef.current;
            if (!stoppedByUser && latestRows.length > 0) {
              const sessionTitle =
                sourceLabelRef.current || `Phiên tra cứu (${latestRows.length} dòng)`;
              const sessionSource = sourceLabelRef.current || 'Nhập thủ công';
              void saveLookupSession(
                sessionTitle,
                sessionSource,
                settings.provider,
                latestRows,
              ).catch(() => {});

              if (user) {
                void saveCloudLookupSession(
                  user.uid,
                  sessionTitle,
                  sessionSource,
                  settings.provider,
                  latestRows,
                ).catch(() => {});
              }
            }

            setDbRefreshToken((n) => n + 1);
            showToast(
              stoppedByUser ? 'info' : 'ok',
              stoppedByUser
                ? 'Đã dừng hàng đợi tra cứu. Các kết quả đã xong vẫn được giữ lại.'
                : `Hoàn tất ${options.modeLabel} cho ${tasks.length} MST duy nhất.`,
            );
          },
        },
      });
    },
    [applyLookupResultToRows, settings, showToast, user],
  );

  // Xử lý nạp file Excel / CSV
  const handleFileSelected = async (file: File) => {
    try {
      const wb = await readSpreadsheetFile(file);
      workbookRef.current = wb;
      const parsed = parseSheetFromWorkbook(wb, file.name);
      setParsedWorkbook(parsed);
      setMapperOpen(true);
    } catch {
      showToast('err', 'Không thể đọc tệp Excel/CSV. Vui lòng kiểm tra định dạng tệp.');
    }
  };

  const handleMapperChangeSheet = (sheetName: string) => {
    if (!workbookRef.current || !parsedWorkbook) return;
    const next = parseSheetFromWorkbook(
      workbookRef.current,
      parsedWorkbook.fileName,
      sheetName,
    );
    setParsedWorkbook(next);
  };

  const handleMapperChangeHeaderRow = (headerRowIndex: number) => {
    if (!workbookRef.current || !parsedWorkbook) return;
    const next = parseSheetFromWorkbook(
      workbookRef.current,
      parsedWorkbook.fileName,
      parsedWorkbook.selectedSheet,
      headerRowIndex,
    );
    setParsedWorkbook(next);
  };

  const handleConfirmExcelMapping = () => {
    if (!parsedWorkbook) return;
    const extracted = extractRowsFromParsedWorkbook(parsedWorkbook);
    if (extracted.length === 0) {
      showToast('err', 'Không tìm thấy dòng dữ liệu nào sau dòng tiêu đề đã chọn.');
      return;
    }

    const built = buildBatchRowsFromItems(extracted, settings.suggestLeadingZero);
    setRows(built);
    setSourceLabel(parsedWorkbook.fileName);
    setActiveFilter('ALL');
    setProgress(INITIAL_PROGRESS);
    setMapperOpen(false);
    showToast(
      'ok',
      `Đã nạp ${built.length} dòng từ "${parsedWorkbook.fileName}". Bấm "Bắt đầu tra cứu" để chạy.`,
    );
  };

  // Xử lý dán danh sách MST trực tiếp
  const handlePasteSubmit = (rawText: string) => {
    const parsedItems = parsePastedInput(rawText);
    if (parsedItems.length === 0) {
      showToast('err', 'Không phát hiện Mã số thuế nào trong nội dung dán.');
      return;
    }
    workbookRef.current = null;
    setParsedWorkbook(null);
    const built = buildBatchRowsFromItems(parsedItems, settings.suggestLeadingZero);
    setRows(built);
    setSourceLabel(`Danh sách dán trực tiếp (${built.length} dòng)`);
    setActiveFilter('ALL');
    setProgress(INITIAL_PROGRESS);
    showToast('ok', `Đã nạp ${built.length} dòng. Bấm "Bắt đầu tra cứu" để kiểm tra trạng thái thuế.`);
  };

  // Tra cứu nhanh 1 MST đơn lẻ (ưu tiên Kho DB MST thật cục bộ + Kho DB đám mây không cần đăng nhập -> API trực tiếp)
  const handleQuickLookup = async (rawInput: string) => {
    setQuickError('');
    const v = validateAndNormalizeMst(rawInput, settings.suggestLeadingZero);
    if (!v.canLookup) {
      setQuickError(v.message);
      return;
    }

    setQuickLoading(true);
    try {
      let result = await getSmartCachedResult(
        v.mstChuan,
        settings.provider,
        settings.cacheDays,
      );

      // Tầng siêu tốc: kiểm tra Kho Cloudflare D1 (586K+ DN — 1 row read ~30ms, RBAC kiểm tra phía Worker)
      let staleD1Fallback: Awaited<ReturnType<typeof lookupMstFromD1>> = null;
      if (!result && settings.provider !== 'gdt') {
        const d1Hit = await lookupMstFromD1(v.mstChuan, settings).catch(() => null);
        if (d1Hit) {
          if (d1Hit.emailRecord) {
            setInternalEmails((prev) => ({ ...prev, [v.mstChuan]: d1Hit.emailRecord! }));
          }
          if (d1Hit.phoneRecord) {
            setInternalPhones((prev) => ({ ...prev, [v.mstChuan]: d1Hit.phoneRecord! }));
          }
          if (!isD1HitStale(d1Hit, settings)) {
            result = d1Hit.result;
            await saveCachedResult(v.mstChuan, result).catch(() => {});
            setDbRefreshToken((n) => n + 1);
          } else {
            // Bản ghi D1 đã quá hạn làm mới hoặc thiếu trạng thái -> tra mới tự động & giữ D1 làm dự phòng an toàn
            staleD1Fallback = d1Hit;
          }
        }
      }

      // Kiểm tra Kho Cơ sở dữ liệu MST dùng chung trên đám mây (hoạt động cả khi CHƯA đăng nhập)
      if (!result && !staleD1Fallback) {
        result = await getPublicMstRecord(
          v.mstChuan,
          settings.provider,
          settings.cacheDays,
        ).catch(() => null);
        if (result) {
          await saveCachedResult(v.mstChuan, result).catch(() => {});
          setDbRefreshToken((n) => n + 1);
        }
      }

      if (!result && !staleD1Fallback && user) {
        result = await getCloudCachedMst(
          user.uid,
          v.mstChuan,
          settings.provider,
          settings.cacheDays,
        ).catch(() => null);
        if (result) {
          await saveCachedResult(v.mstChuan, result).catch(() => {});
          if (result.found) {
            void savePublicMstRecord(user.uid, v.mstChuan, result);
          }
          setDbRefreshToken((n) => n + 1);
        }
      }

      let fromCache = Boolean(result);

      if (!result) {
        try {
          const fresh = await fetchTaxLookup({
            mst: v.mstChuan,
            provider: settings.provider,
            entityType: v.entityType,
            settings,
          });
          result = staleD1Fallback && fresh.ok && fresh.found
            ? mergeFreshResultWithD1Fallback(fresh, staleD1Fallback)
            : fresh;
          fromCache = false;
          await saveCachedResult(v.mstChuan, result).catch(() => {});
          setDbRefreshToken((n) => n + 1);
          if (result.ok && result.found) {
            queueBusinessSyncToD1(taxResultToD1SyncRow(result), settings);
          }
          if (user && result.ok) {
            void saveCloudCachedMst(user.uid, v.mstChuan, result).catch(() => {});
          }
        } catch (liveErr) {
          // Nếu cổng thuế tạm nghẽn khi làm mới bản ghi cũ -> trả về bản ghi D1 sẵn có để không gián đoạn người dùng
          if (staleD1Fallback) {
            result = staleD1Fallback.result;
            fromCache = true;
            await saveCachedResult(v.mstChuan, result).catch(() => {});
          } else {
            throw liveErr;
          }
        }
      }

      if (fromCache && result && result.ok && result.found) {
        queueBusinessSyncToD1(taxResultToD1SyncRow(result), settings);
      }

      const quickRow: BatchRow = {
        id: `quick_${Date.now()}`,
        rowIndex: 1,
        mstGoc: v.raw,
        mstChuan: v.mstChuan,
        lookupKey: v.lookupKey,
        entityType: v.entityType,
        validationStatus: v.status,
        validationMessage: v.message,
        tenCongTyGoc: '',
        maDoiTuongGoc: 'Tra cứu nhanh',
        isDuplicate: false,
        lookupState: 'HOAN_THANH',
        fromCache,
        result,
      };
      setSelectedDetailRow(quickRow);
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : 'Lỗi khi tra cứu nhanh MST.');
    } finally {
      setQuickLoading(false);
    }
  };

  // Tra lại 1 dòng đơn lẻ (bỏ qua cache — hỗ trợ cả dòng trong bảng lẫn hồ sơ mở từ Tra cứu nhanh)
  const handleRetrySingleRow = async (targetRow: BatchRow) => {
    if (queueRef.current.isRunning() || targetRow.validationStatus === 'SAI_CAU_TRUC') return;

    const existsInTable = rowsRef.current.some((r) => r.lookupKey === targetRow.lookupKey);
    if (!existsInTable) {
      setQuickLoading(true);
      try {
        const fresh = await fetchTaxLookup({
          mst: targetRow.mstChuan,
          provider: settings.provider,
          entityType: targetRow.entityType,
          settings,
        });
        await saveCachedResult(targetRow.mstChuan, fresh).catch(() => {});
        setDbRefreshToken((n) => n + 1);
        if (fresh.ok && fresh.found) {
          queueBusinessSyncToD1(taxResultToD1SyncRow(fresh), settings);
        }
        if (user && fresh.ok) {
          void saveCloudCachedMst(user.uid, targetRow.mstChuan, fresh).catch(() => {});
        }
        setSelectedDetailRow((current) =>
          current && current.lookupKey === targetRow.lookupKey
            ? { ...current, fromCache: false, lookupState: 'HOAN_THANH', errorMessage: undefined, result: fresh }
            : current,
        );
        showToast('ok', `Đã tra mới MST ${targetRow.mstChuan} và đồng bộ dữ liệu.`);
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : `Lỗi khi tra mới MST ${targetRow.mstChuan}.`);
      } finally {
        setQuickLoading(false);
      }
      return;
    }

    await startQueueForRows([targetRow], {
      bypassCache: true,
      modeLabel: `tra mới MST ${targetRow.mstChuan}`,
    });
    // Cập nhật lại Drawer nếu đang mở đúng dòng này
    setSelectedDetailRow((current) => {
      if (!current || current.lookupKey !== targetRow.lookupKey) return current;
      return rowsRef.current.find((r) => r.id === current.id) || current;
    });
  };

  const handleRestoreSession = (session: LookupSessionRecord) => {
    if (queueRef.current.isRunning()) {
      queueRef.current.stop();
    }
    workbookRef.current = null;
    setParsedWorkbook(null);
    setRows(session.rows || []);
    setSourceLabel(session.title);
    setActiveFilter('ALL');
    setProgress(INITIAL_PROGRESS);
    showToast('ok', `Đã mở lại phiên "${session.title}" (${session.totalRows} dòng).`);
  };

  // Tính toán các trạng thái điều khiển hàng đợi
  const { pendingCount, errorRowCount, validRowCount, hasOriginalFileCols } = useMemo(() => {
    let pending = 0;
    let errors = 0;
    let valid = 0;
    let hasOrig = false;

    for (const r of rows) {
      if (r.originalRowData && Object.keys(r.originalRowData).length > 0) hasOrig = true;
      if (r.validationStatus === 'SAI_CAU_TRUC') continue;
      valid += 1;
      if (r.lookupState === 'LOI') errors += 1;
      else if (r.lookupState === 'CHO' || !r.result) pending += 1;
    }

    return {
      pendingCount: pending,
      errorRowCount: errors,
      validRowCount: valid,
      hasOriginalFileCols: hasOrig,
    };
  }, [rows]);

  const progressPct =
    progress.totalUnique > 0
      ? Math.round((progress.processedUnique / progress.totalUnique) * 100)
      : 0;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      {/* Top Bar — Tuân thủ Top Bar Contract 3 vùng, 1 hàng duy nhất */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-3.5 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-4 lg:gap-8">
          {/* Vùng 1: Tên thương hiệu 1 dòng duy nhất */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Tra Cứu MST
          </a>

          {/* Vùng 2: Liên kết điều hướng gọn, 1 dòng */}
          <nav className="hidden md:flex items-center gap-5 lg:gap-6 text-sm font-medium text-slate-600">
            <a
              href="#bang-ket-qua"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Bảng kết quả
            </a>
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {permissions.isPrimaryAdmin ? 'Lịch sử & Cache' : 'Lịch sử tra cứu'}
            </button>
            {permissions.isPrimaryAdmin && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cài đặt Worker
              </button>
            )}
            {permissions.isPrimaryAdmin && (
              <button
                type="button"
                onClick={() => setPermissionsOpen(true)}
                className="text-blue-700 hover:text-blue-900 font-semibold transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>Phân quyền &amp; Danh bạ</span>
                {pendingRequestCount > 0 && (
                  <span className="font-mono tabular-nums text-[11px] font-bold text-amber-700">
                    ({pendingRequestCount})
                  </span>
                )}
              </button>
            )}
          </nav>

          {/* Vùng 3: Nút cài Web App + Tài khoản Google + nút hành động chính */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton />
            {authReady &&
              (user ? (
                <div className="h-9 inline-flex items-center gap-1.5 pl-1.5 pr-1 sm:pl-2 sm:pr-1.5 bg-slate-50 border border-slate-200 rounded-md">
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'Tài khoản Google'}
                      referrerPolicy="no-referrer"
                      className="w-5 h-5 rounded-full object-cover shrink-0"
                    />
                  ) : (
                    <span className="w-5 h-5 rounded-full bg-blue-700 text-white text-[10px] font-semibold inline-flex items-center justify-center shrink-0">
                      {(user.displayName || user.email || 'U').slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <div className="hidden sm:flex flex-col leading-tight max-w-[135px]">
                    <span className="text-xs font-medium text-slate-800 truncate">
                      {user.displayName || user.email}
                    </span>
                    <span
                      className={`text-[10px] truncate ${
                        !permissions.isPrimaryAdmin &&
                        !permissions.isActiveMember &&
                        ownAccessRequest?.status === 'PENDING'
                          ? 'text-amber-700 font-medium'
                          : 'text-slate-500'
                      }`}
                    >
                      {permissions.isPrimaryAdmin
                        ? 'Quản trị chính'
                        : permissions.isActiveMember
                          ? 'Thành viên'
                          : ownAccessRequest?.status === 'PENDING'
                            ? 'Chờ duyệt quyền'
                            : 'Chưa cấp quyền'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void signOutGoogle().then(() =>
                        showToast('info', 'Đã đăng xuất khỏi tài khoản Google.'),
                      );
                    }}
                    title="Đăng xuất Google"
                    aria-label="Đăng xuất Google"
                    className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 rounded cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={handleTriggerSignIn}
                  className="h-9 px-2.5 sm:px-3 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {signingIn ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogIn className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">Đăng nhập Google</span>
                  <span className="sm:hidden">Đăng nhập</span>
                </button>
              ))}

            <button
              type="button"
              disabled={rows.length === 0}
              onClick={() => setExportOpen(true)}
              title={
                permissions.canExportExcel
                  ? 'Xuất file Excel chuẩn kế toán'
                  : 'Cần đăng nhập & có quyền Xuất Excel'
              }
              className={`h-9 px-2.5 sm:px-4 text-xs font-semibold rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:bg-slate-300 disabled:text-white disabled:cursor-not-allowed ${
                permissions.canExportExcel
                  ? 'text-white bg-blue-700 hover:bg-blue-800'
                  : 'text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300'
              }`}
            >
              {permissions.canExportExcel ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">Xuất Excel</span>
              <span className="sm:hidden">Xuất</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile quick nav — không sticky để giữ chiều cao thanh dính <= 15% màn hình */}
      <div className="md:hidden bg-white border-b border-slate-200 px-3.5 flex items-center gap-1 text-xs font-medium text-slate-600 overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          className="min-h-[40px] px-2 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
        >
          {permissions.isPrimaryAdmin ? 'Lịch sử & Cache' : 'Lịch sử tra cứu'}
        </button>
        {permissions.isPrimaryAdmin && (
          <>
            <span className="text-slate-300 select-none">/</span>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="min-h-[40px] px-2 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Cài đặt Worker
            </button>
            <span className="text-slate-300 select-none">/</span>
            <button
              type="button"
              onClick={() => setPermissionsOpen(true)}
              className="min-h-[40px] px-2 text-blue-700 font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>Phân quyền &amp; Danh bạ</span>
              {pendingRequestCount > 0 && (
                <span className="font-mono tabular-nums text-[11px] font-bold text-amber-700">
                  ({pendingRequestCount})
                </span>
              )}
            </button>
          </>
        )}
        {user && !permissions.isPrimaryAdmin && (!permissions.canViewEmail || !permissions.canViewPhone) && (
          <>
            <span className="text-slate-300 select-none">/</span>
            <button
              type="button"
              onClick={() => handleOpenAccessRequest()}
              className="min-h-[40px] px-2 text-blue-700 font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              {ownAccessRequest?.status === 'PENDING' ? 'Đang chờ duyệt quyền' : 'Xin mở quyền Email/SĐT'}
            </button>
          </>
        )}
      </div>

      {/* Nội dung chính */}
      <main id="top" className="flex-1 max-w-[1440px] w-full mx-auto px-3.5 sm:px-6 py-4 sm:py-5 space-y-3.5 sm:space-y-4">
        {/* Thanh chuyển đổi 3 chế độ làm việc chính (dưới Header, cuộn ngang mượt trên mobile) */}
        <div
          role="tablist"
          aria-label="Không gian làm việc Tra Cứu MST"
          className="bg-white border border-slate-200 rounded-lg p-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeWorkspace === 'batch'}
            onClick={() => setActiveWorkspace('batch')}
            className={`min-h-[40px] sm:min-h-0 px-3 sm:px-3.5 py-2 text-xs font-semibold rounded-md inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeWorkspace === 'batch'
                ? 'bg-blue-700 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <FileSpreadsheet className="w-4 h-4 shrink-0" />
            <span>Tra cứu MST hàng loạt</span>
          </button>

          {/* Chỉ duy nhất tài khoản Quản trị chính (thongbao.khaithue@gmail.com) mới nhìn thấy và dùng được Quét ĐKKD */}
          {dkkdScanner.canUseDkkd && (
            <button
              type="button"
              role="tab"
              aria-selected={activeWorkspace === 'dkkd'}
              onClick={() => setActiveWorkspace('dkkd')}
              className={`min-h-[40px] sm:min-h-0 px-3 sm:px-3.5 py-2 text-xs font-semibold rounded-md inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeWorkspace === 'dkkd'
                  ? 'bg-blue-700 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              {dkkdScanner.isBusy ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
              ) : (
                <Radar className="w-4 h-4 shrink-0" />
              )}
              <span>Quét Bố cáo ĐKKD (7 TAB)</span>
            </button>
          )}

          <button
            type="button"
            role="tab"
            aria-selected={activeWorkspace === 'database'}
            onClick={() => setActiveWorkspace('database')}
            className={`min-h-[40px] sm:min-h-0 px-3 sm:px-3.5 py-2 text-xs font-semibold rounded-md inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeWorkspace === 'database'
                ? 'bg-blue-700 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <Database className="w-4 h-4 shrink-0" />
            <span>Kho Cơ sở dữ liệu MST (DB)</span>
          </button>
        </div>

        {/* Thanh trạng thái Auto Quét ĐKKD ngầm (chỉ hiện cho Quản trị chính khi đang ở tab khác) */}
        {dkkdScanner.canUseDkkd &&
          activeWorkspace !== 'dkkd' &&
          (dkkdScanner.isBusy || dkkdScanner.startupBannerText) && (
            <div className="bg-white border border-blue-200 rounded-lg px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-slate-800 min-w-0">
                {dkkdScanner.isBusy ? (
                  <Loader2 className="w-4 h-4 text-blue-700 animate-spin shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                )}
                <span className="truncate font-medium">
                  {dkkdScanner.fetchingWorker
                    ? dkkdScanner.workerStageText || 'Auto quét ĐKKD: Đang lấy dữ liệu 7 TAB...'
                    : dkkdScanner.syncProgress.running
                      ? `Auto quét ĐKKD: ${dkkdScanner.syncProgress.processed}/${dkkdScanner.syncProgress.total} bố cáo (+${dkkdScanner.syncProgress.createdCount} mới, ${dkkdScanner.syncProgress.updatedCount} cập nhật)`
                      : dkkdScanner.startupBannerText}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveWorkspace('dkkd')}
                  className="px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                >
                  Xem tab ĐKKD
                </button>
                {dkkdScanner.isBusy ? (
                  <button
                    type="button"
                    onClick={dkkdScanner.stopAll}
                    className="px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 rounded cursor-pointer"
                  >
                    Dừng
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={dkkdScanner.dismissStartupBanner}
                    aria-label="Đóng thông báo"
                    className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

        {activeWorkspace === 'batch' && (
          <>
        {/* Khu vực Nhập liệu (3 phương thức: Tra nhanh, Excel/CSV, Dán trực tiếp) */}
        <InputPanel
          suggestLeadingZero={settings.suggestLeadingZero}
          onToggleSuggestLeadingZero={handleToggleLeadingZero}
          provider={settings.provider}
          onChangeProvider={handleChangeProvider}
          onFileSelected={handleFileSelected}
          onPasteSubmit={handlePasteSubmit}
          onQuickLookup={handleQuickLookup}
          quickLookupLoading={quickLoading}
          quickLookupError={quickError}
          onClearQuickError={() => setQuickError('')}
          disabled={progress.running}
          currentSourceLabel={sourceLabel}
          hasRows={rows.length > 0}
          canRemapColumns={Boolean(parsedWorkbook)}
          onOpenMapper={() => setMapperOpen(true)}
        />

        {/* Thanh Điều khiển Hàng đợi & Tiến trình trực tiếp */}
        {rows.length > 0 && (
          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              {/* Các nút điều khiển hàng đợi */}
              <div className="flex items-center gap-2 flex-wrap">
                {!progress.running ? (
                  <button
                    type="button"
                    disabled={validRowCount === 0}
                    onClick={() =>
                      startQueueForRows(
                        pendingCount > 0 ? rows.filter((r) => r.lookupState === 'CHO' || !r.result) : rows,
                        { bypassCache: false, modeLabel: 'tra cứu hàng loạt' },
                      )
                    }
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {pendingCount > 0 && pendingCount < validRowCount
                      ? `Bắt đầu (${pendingCount} dòng chờ)`
                      : 'Bắt đầu tra cứu'}
                  </button>
                ) : progress.paused ? (
                  <button
                    type="button"
                    onClick={() => {
                      queueRef.current.resume();
                      setProgress((p) => ({ ...p, paused: false }));
                    }}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Tiếp tục
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      queueRef.current.pause();
                      setProgress((p) => ({ ...p, paused: true }));
                    }}
                    className="px-4 py-2 text-xs font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Tạm dừng
                  </button>
                )}

                {progress.running && (
                  <button
                    type="button"
                    onClick={() => queueRef.current.stop()}
                    className="px-3.5 py-2 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Dừng
                  </button>
                )}

                {!progress.running && errorRowCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      startQueueForRows(
                        rows.filter((r) => r.lookupState === 'LOI'),
                        { bypassCache: true, modeLabel: 'tra lại các dòng lỗi' },
                      )
                    }
                    className="px-3.5 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Tra lại các dòng lỗi ({errorRowCount})
                  </button>
                )}

                {!progress.running && validRowCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      startQueueForRows(rows, {
                        bypassCache: true,
                        modeLabel: 'tra mới bỏ qua Cache',
                      })
                    }
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Tra mới bỏ qua Cache
                  </button>
                )}

                {!progress.running && (
                  <button
                    type="button"
                    onClick={() => {
                      setRows([]);
                      setSourceLabel('');
                      setParsedWorkbook(null);
                      workbookRef.current = null;
                      setProgress(INITIAL_PROGRESS);
                      setActiveFilter('ALL');
                    }}
                    className="px-3 py-2 text-xs font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Xóa danh sách
                  </button>
                )}
              </div>

              {/* Thông số tiến trình dạng văn bản tinh gọn */}
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
                {progress.totalUnique > 0 ? (
                  <>
                    <span>
                      Tiến độ: <strong className="text-slate-900">{progress.processedUnique}/{progress.totalUnique}</strong> MST ({progressPct}%)
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>Ước tính: {formatEta(progress.etaSeconds)}</span>
                    <span className="text-slate-300">·</span>
                    <span className="text-blue-700">Cache: {progress.cacheHits}</span>
                    <span className="text-slate-300">·</span>
                    <span className="text-red-700">Rủi ro cao: {progress.highRiskCount}</span>
                  </>
                ) : (
                  <span className="font-sans text-slate-500">
                    Chế độ:{' '}
                    <strong className="text-slate-800">
                      {settings.provider === 'vietqr'
                        ? `VietQR (${settings.vietqrConcurrency} luồng · ${settings.vietqrDelayMs}ms)`
                        : `${settings.provider.toUpperCase()} (${settings.gdtConcurrency} luồng · ${settings.gdtDelayMs}ms)`}
                    </strong>
                  </span>
                )}
              </div>
            </div>

            {/* Thanh tiến trình trực quan khi đang chạy hoặc vừa xong */}
            {(progress.running || progress.totalUnique > 0) && (
              <div className="space-y-1">
                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      progress.paused ? 'bg-amber-500' : 'bg-blue-700'
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                {progress.running && progress.currentMst && (
                  <div className="text-[11px] text-slate-500 font-mono">
                    {progress.paused
                      ? 'Hàng đợi đang tạm dừng...'
                      : `Đang tra cứu MST: ${progress.currentMst}`}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Bảng kết quả tích hợp thanh KPI + lọc trạng thái không trùng lặp */}
        <section id="bang-ket-qua">
          <ResultsTable
            rows={rows}
            activeFilter={activeFilter}
            onChangeFilter={setActiveFilter}
            onViewDetail={(row) => setSelectedDetailRow(row)}
            onRetrySingleRow={handleRetrySingleRow}
            onOpenHistory={() => setHistoryOpen(true)}
            queueRunning={progress.running}
            permissions={permissions}
            internalEmails={internalEmails}
            internalPhones={internalPhones}
            contactsLoading={contactsLoading}
            onLockedContactClick={handleLockedContactClick}
          />
        </section>

        <SeoFaqSection />
          </>
        )}

        {dkkdScanner.canUseDkkd && activeWorkspace === 'dkkd' && (
          <DkkdScannerPanel
            scanner={dkkdScanner}
            permissions={permissions}
            internalEmails={internalEmails}
            internalPhones={internalPhones}
            onLockedContactClick={handleLockedContactClick}
            onRequestSignIn={handleTriggerSignIn}
            onOpenDetailByMst={(mst, rec) => void handleOpenDetailByMst(mst, rec)}
            onNotify={showToast}
          />
        )}

        {activeWorkspace === 'database' && (
          <MstDatabaseView
            settings={settings}
            permissions={permissions}
            userId={user?.uid}
            refreshToken={dbRefreshToken}
            internalEmails={internalEmails}
            internalPhones={internalPhones}
            onRequestLoadContacts={handleRequestLoadContactsForMsts}
            onLockedContactClick={handleLockedContactClick}
            onRequestSignIn={handleTriggerSignIn}
            onOpenDetailFromCache={handleOpenDetailFromCache}
            onNotify={showToast}
          />
        )}
      </main>

      {/* Footer tối giản đúng quy chuẩn */}
      <footer className="border-t border-slate-200 bg-white mt-8">
        <div className="max-w-[1440px] mx-auto px-3.5 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
          <span>Tra Cứu MST — Kiểm tra định dạng, tra cứu MST hàng loạt & cảnh báo rủi ro hóa đơn đầu vào</span>
          <span>Dữ liệu Excel & bộ nhớ đệm được xử lý trực tiếp trên trình duyệt của bạn</span>
        </div>
      </footer>

      {/* Chỉ báo trạng thái Ngoại tuyến cho PWA */}
      <OfflineIndicator />

      {/* Toast thông báo gọn góc dưới bên phải (full-width gọn trên mobile) */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 left-4 right-4 sm:left-auto sm:right-5 sm:bottom-5 z-50 sm:max-w-md px-4 py-3 rounded-lg border shadow-lg text-xs flex items-start gap-2.5 ${
            toast.type === 'ok'
              ? 'bg-white border-emerald-200 text-slate-900'
              : toast.type === 'err'
                ? 'bg-white border-red-200 text-red-900'
                : 'bg-white border-blue-200 text-slate-900'
          }`}
        >
          {toast.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          ) : toast.type === 'err' ? (
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
          )}
          <span className="flex-1 leading-relaxed">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Đóng thông báo"
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Các Modal & Ngăn kéo chi tiết */}
      <ColumnMapperModal
        isOpen={mapperOpen}
        parsedWorkbook={parsedWorkbook}
        onChangeSheet={handleMapperChangeSheet}
        onChangeHeaderRow={handleMapperChangeHeaderRow}
        onChangeMapping={({ mstColIndex, nameColIndex, noteColIndex }) => {
          setParsedWorkbook((prev) =>
            prev ? { ...prev, mstColIndex, nameColIndex, noteColIndex } : prev,
          );
        }}
        onConfirm={handleConfirmExcelMapping}
        onClose={() => setMapperOpen(false)}
      />

      <DetailDrawer
        row={selectedDetailRow}
        onClose={() => setSelectedDetailRow(null)}
        onRetryRow={handleRetrySingleRow}
        queueRunning={progress.running}
        permissions={permissions}
        internalEmail={
          selectedDetailRow
            ? internalEmails[(selectedDetailRow.result?.mst || selectedDetailRow.mstChuan || '').trim()] ||
              (selectedDetailRow.mstChuan ? internalEmails[selectedDetailRow.mstChuan] : undefined)
            : undefined
        }
        internalPhone={
          selectedDetailRow
            ? internalPhones[(selectedDetailRow.result?.mst || selectedDetailRow.mstChuan || '').trim()] ||
              (selectedDetailRow.mstChuan ? internalPhones[selectedDetailRow.mstChuan] : undefined)
            : undefined
        }
        onSaveContact={handleSaveCompanyContact}
        onRequestSignIn={handleTriggerSignIn}
        ownAccessRequest={ownAccessRequest}
        onOpenAccessRequest={handleOpenAccessRequest}
      />

      {permissions.isPrimaryAdmin && (
        <SettingsModal
          isOpen={settingsOpen}
          settings={settings}
          onSave={handleUpdateSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <HistoryCacheModal
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onRestoreSession={handleRestoreSession}
      />

      <ExportModal
        isOpen={exportOpen}
        rows={rows}
        hasOriginalFileCols={hasOriginalFileCols}
        baseFileName={sourceLabel || 'Tra_Cuu_MST'}
        permissions={permissions}
        internalEmails={internalEmails}
        internalPhones={internalPhones}
        onClose={() => setExportOpen(false)}
        onExported={(msg) => showToast('ok', msg)}
        onRequestSignIn={handleTriggerSignIn}
        ownAccessRequest={ownAccessRequest}
        onOpenAccessRequest={handleOpenAccessRequest}
      />

      {user && user.email && !permissions.isPrimaryAdmin && (
        <AccessRequestModal
          isOpen={accessRequestOpen}
          onClose={() => setAccessRequestOpen(false)}
          userEmail={user.email}
          userUid={user.uid}
          userDisplayName={user.displayName || ''}
          permissions={permissions}
          ownAccessRequest={ownAccessRequest}
          preset={accessRequestPreset}
          onNotify={showToast}
        />
      )}

      {permissions.isPrimaryAdmin && user?.email && (
        <PermissionsModal
          isOpen={permissionsOpen}
          adminEmail={user.email}
          settings={settings}
          accessRequests={adminAccessRequests}
          pendingRequestCount={pendingRequestCount}
          onClose={() => setPermissionsOpen(false)}
          onNotify={showToast}
          onContactsImported={handleContactsImported}
        />
      )}
    </div>
  );
}
