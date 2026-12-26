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
} from 'lucide-react';
import type {
  AppSettings,
  BatchRow,
  KpiFilterKey,
  LookupProgress,
  ParsedExcelWorkbook,
  ProviderMode,
  TaxLookupResult,
} from './types';
import { SAMPLE_ACCOUNTING_INPUTS, lookupDemoTaxResult } from './data/demoData';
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
  getSmartCachedResult,
  saveCachedResult,
  saveLookupSession,
  type LookupSessionRecord,
} from './services/db';
import { LookupQueueEngine } from './services/lookupQueue';
import { useFirebaseAuth } from './contexts/FirebaseAuthContext';
import {
  getCloudCachedMst,
  loadCloudSettings,
  saveCloudCachedMst,
  saveCloudLookupSession,
  saveCloudSettings,
} from './services/cloudSyncService';
import { InputPanel } from './components/InputPanel';
import { ColumnMapperModal } from './components/ColumnMapperModal';
import { KpiBar } from './components/KpiBar';
import { ResultsTable } from './components/ResultsTable';
import { DetailDrawer } from './components/DetailDrawer';
import { SettingsModal } from './components/SettingsModal';
import { HistoryCacheModal } from './components/HistoryCacheModal';
import { ExportModal } from './components/ExportModal';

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
  prefillDemoResults = false,
  provider: ProviderMode = 'hybrid',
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

    const row: BatchRow = {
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

    if (prefillDemoResults && v.canLookup) {
      const demoRes = lookupDemoTaxResult(v.mstChuan, provider, v.entityType);
      row.result = demoRes;
      row.lookupState = 'HOAN_THANH';
      if (row.tenCongTyGoc && demoRes.found && demoRes.tenChinhThuc) {
        const cmp = compareCompanyNames(
          row.tenCongTyGoc,
          demoRes.tenChinhThuc,
          demoRes.tenVietTat,
        );
        if (cmp) {
          row.nameSimilarity = cmp.similarity;
          row.isNameMismatch = cmp.isMismatch;
        }
      }
    }

    return row;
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
  const [rows, setRows] = useState<BatchRow[]>(() => {
    const initialSettings = loadAppSettings();
    // Theo lựa chọn người dùng: bật sẵn chế độ Demo kèm bảng mẫu để dùng thử ngay
    if (initialSettings.demoMode) {
      return buildBatchRowsFromItems(
        SAMPLE_ACCOUNTING_INPUTS,
        initialSettings.suggestLeadingZero,
        true,
        initialSettings.provider,
      );
    }
    return [];
  });
  const [sourceLabel, setSourceLabel] = useState<string>(() =>
    loadAppSettings().demoMode ? 'Dữ liệu mẫu kế toán (12 hóa đơn)' : '',
  );

  // Workbook Excel đang mở để cho phép chỉnh lại ánh xạ cột
  const workbookRef = useRef<XLSX.WorkBook | null>(null);
  const [parsedWorkbook, setParsedWorkbook] = useState<ParsedExcelWorkbook | null>(null);
  const [mapperOpen, setMapperOpen] = useState(false);

  // Các modal / drawer
  const [selectedDetailRow, setSelectedDetailRow] = useState<BatchRow | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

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

  // Xác thực Google & đồng bộ đám mây Firebase
  const {
    user,
    authReady,
    signingIn,
    authError,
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

  // Tải cài đặt đồng bộ từ Firestore một lần khi người dùng đăng nhập
  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      syncedCloudUidRef.current = null;
      return;
    }
    if (syncedCloudUidRef.current === user.uid) return;
    syncedCloudUidRef.current = user.uid;

    let cancelled = false;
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

    return () => {
      cancelled = true;
    };
  }, [authReady, user]);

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
        next.demoMode
          ? 'Đã lưu cài đặt (Chế độ Demo đang bật).'
          : user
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
        setRows(buildBatchRowsFromItems(items, value, false, next.provider));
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

  // Nạp dữ liệu mẫu kế toán (12 dòng bao phủ mọi tình huống)
  const handleLoadSampleData = () => {
    workbookRef.current = null;
    setParsedWorkbook(null);
    const built = buildBatchRowsFromItems(
      SAMPLE_ACCOUNTING_INPUTS,
      settings.suggestLeadingZero,
      false,
      settings.provider,
    );
    setRows(built);
    setSourceLabel('Dữ liệu mẫu kế toán (12 hóa đơn)');
    setActiveFilter('ALL');
    setProgress(INITIAL_PROGRESS);
    showToast(
      'info',
      'Đã nạp 12 dòng dữ liệu mẫu (đủ MST 10 số, chi nhánh 13 số, thiếu số 0, sai checksum, CCCD, trùng lặp). Bấm "Bắt đầu tra cứu"!',
    );
  };

  // Tra cứu nhanh 1 MST đơn lẻ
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
        settings.demoMode,
      );

      if (!result && user) {
        result = await getCloudCachedMst(
          user.uid,
          v.mstChuan,
          settings.provider,
          settings.cacheDays,
          settings.demoMode,
        ).catch(() => null);
        if (result) {
          await saveCachedResult(v.mstChuan, result).catch(() => {});
        }
      }

      let fromCache = Boolean(result);

      if (!result) {
        result = await fetchTaxLookup({
          mst: v.mstChuan,
          provider: settings.provider,
          entityType: v.entityType,
          settings,
        });
        fromCache = false;
        await saveCachedResult(v.mstChuan, result).catch(() => {});
        if (user && result.ok && result.source !== 'DEMO') {
          void saveCloudCachedMst(user.uid, v.mstChuan, result).catch(() => {});
        }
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

  // Tra lại 1 dòng đơn lẻ (bỏ qua cache)
  const handleRetrySingleRow = async (targetRow: BatchRow) => {
    if (queueRef.current.isRunning() || targetRow.validationStatus === 'SAI_CAU_TRUC') return;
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
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          {/* Vùng 1: Tên thương hiệu 1 dòng duy nhất */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            TraCuuMST Pro
          </a>

          {/* Vùng 2: Liên kết điều hướng gọn, 1 dòng */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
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
              Lịch sử & Cache
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Cài đặt Worker
            </button>
          </nav>

          {/* Vùng 3: Tài khoản đồng bộ Firebase + nút hành động chính */}
          <div className="flex items-center gap-2 shrink-0">
            {authReady &&
              (user ? (
                <div className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-1 bg-slate-50 border border-slate-200 rounded-md">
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
                  <span className="hidden sm:inline text-xs font-medium text-slate-700 max-w-[120px] truncate">
                    {user.displayName || user.email}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void signOutGoogle().then(() =>
                        showToast('info', 'Đã đăng xuất khỏi tài khoản Google.'),
                      );
                    }}
                    title="Đăng xuất Google"
                    aria-label="Đăng xuất Google"
                    className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 rounded cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={() => {
                    void signInWithGoogle().then((signed) => {
                      if (signed) {
                        showToast(
                          'ok',
                          `Đã đăng nhập ${signed.displayName || signed.email}. Cài đặt, Cache MST và lịch sử sẽ tự động đồng bộ lên Firebase.`,
                        );
                      }
                    });
                  }}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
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
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Xuất Excel
            </button>
          </div>
        </div>
      </header>

      {/* Mobile quick nav */}
      <div className="md:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-4 text-xs font-medium text-slate-600">
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          className="hover:text-slate-900 cursor-pointer"
        >
          Lịch sử & Cache
        </button>
        <span className="text-slate-300">/</span>
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="hover:text-slate-900 cursor-pointer"
        >
          Cài đặt Worker
        </button>
      </div>

      {/* Nội dung chính */}
      <main id="top" className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 space-y-4">
        {/* Thông báo Chế độ Demo mềm mại, cho phép chuyển sang tra cứu dữ liệu thực ngay */}
        {settings.demoMode && (
          <div className="bg-blue-50/70 border border-blue-200 rounded-lg px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-blue-950">
            <div className="flex items-center gap-2">
              <Info className="w-4 h-4 text-blue-700 shrink-0" />
              <span>
                Đang chạy <strong>Chế độ Demo dữ liệu mẫu</strong>. Bạn có thể tắt Demo để tra dữ liệu thực tế ngay lập tức qua chế độ Đa nguồn trực tiếp (VietQR + Esgoo chống 429, không cần gắn Worker).
              </span>
            </div>
            <div className="flex items-center gap-3 self-start sm:self-center shrink-0">
              <button
                type="button"
                onClick={() => handleUpdateSettings({ ...settings, demoMode: false })}
                className="px-3 py-1 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap cursor-pointer"
              >
                Tra dữ liệu thực ngay
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="text-xs font-semibold text-blue-700 hover:text-blue-900 underline whitespace-nowrap cursor-pointer"
              >
                Cài đặt nâng cao
              </button>
            </div>
          </div>
        )}

        {/* Khu vực Nhập liệu (3 phương thức: Tra nhanh, Excel/CSV, Dán trực tiếp) */}
        <InputPanel
          suggestLeadingZero={settings.suggestLeadingZero}
          onToggleSuggestLeadingZero={handleToggleLeadingZero}
          provider={settings.provider}
          onChangeProvider={handleChangeProvider}
          onFileSelected={handleFileSelected}
          onPasteSubmit={handlePasteSubmit}
          onLoadSampleData={handleLoadSampleData}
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
                      {settings.demoMode
                        ? 'Demo cục bộ'
                        : settings.provider === 'vietqr'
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

        {/* Dải KPI 9 chỉ số */}
        <section id="bang-ket-qua" className="space-y-4">
          <KpiBar
            rows={rows}
            activeFilter={activeFilter}
            onSelectFilter={setActiveFilter}
          />

          {/* Bảng kết quả phân trang 50 / 100 / 200 dòng */}
          <ResultsTable
            rows={rows}
            activeFilter={activeFilter}
            onChangeFilter={setActiveFilter}
            onViewDetail={(row) => setSelectedDetailRow(row)}
            onRetrySingleRow={handleRetrySingleRow}
            queueRunning={progress.running}
          />
        </section>
      </main>

      {/* Footer tối giản đúng quy chuẩn */}
      <footer className="border-t border-slate-200 bg-white mt-8">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
          <span>TraCuuMST Pro — Kiểm tra định dạng, tra cứu MST hàng loạt & cảnh báo rủi ro hóa đơn đầu vào</span>
          <span>Dữ liệu Excel & bộ nhớ đệm được xử lý trực tiếp trên trình duyệt của bạn</span>
        </div>
      </footer>

      {/* Toast thông báo gọn góc dưới bên phải */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-lg border shadow-lg text-xs flex items-start gap-2.5 ${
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
      />

      <SettingsModal
        isOpen={settingsOpen}
        settings={settings}
        onSave={handleUpdateSettings}
        onClose={() => setSettingsOpen(false)}
      />

      <HistoryCacheModal
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onRestoreSession={handleRestoreSession}
      />

      <ExportModal
        isOpen={exportOpen}
        rows={rows}
        hasOriginalFileCols={hasOriginalFileCols}
        baseFileName={sourceLabel || 'TraCuuMST_Pro'}
        onClose={() => setExportOpen(false)}
        onExported={(msg) => showToast('ok', msg)}
      />
    </div>
  );
}
