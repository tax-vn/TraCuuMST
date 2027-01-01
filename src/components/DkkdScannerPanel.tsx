import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  CloudDownload,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileSearch,
  FileText,
  Loader2,
  Lock,
  Mail,
  Pause,
  Phone,
  Play,
  Radar,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  DKKD_TAB_LIST,
  DKKD_TAB_MAP,
  type CompanyEmailRecord,
  type CompanyPhoneRecord,
  type DkkdAnnouncementRaw,
  type DkkdAnnouncementRecord,
  type DkkdEnrichProvider,
  type DkkdScanMode,
  type DkkdScanStrategy,
  type DkkdTabId,
  type EffectivePermissions,
} from '../types';
import type {
  AutoScanIntervalMinutes,
  DkkdAutoScannerController,
} from '../hooks/useDkkdAutoScanner';
import {
  DKKD_BOOKMARKLET_CODE,
  parseDkkdFallbackInput,
} from '../utils/dkkdTextParser';
import { parseDkkdPdfFile } from '../utils/dkkdPdfParser';
import {
  getMaskedEmailPlaceholder,
  getMaskedPhonePlaceholder,
} from '../utils/contactMasker';

interface DkkdScannerPanelProps {
  scanner: DkkdAutoScannerController;
  permissions: EffectivePermissions;
  internalEmails: Record<string, CompanyEmailRecord>;
  internalPhones: Record<string, CompanyPhoneRecord>;
  onLockedContactClick: (fieldLabel: 'Email' | 'Số điện thoại') => void;
  onRequestSignIn: () => void;
  onOpenDetailByMst: (mst: string, fallbackRecord?: DkkdAnnouncementRecord) => void;
  onNotify: (type: 'ok' | 'err' | 'info', text: string) => void;
}

type StatusFilterKey =
  | 'ALL'
  | 'CREATED_IN_DB'
  | 'UPDATED_IN_DB'
  | 'SKIPPED_EXISTS'
  | 'PENDING'
  | 'ERROR'
  | 'RISK_ONLY';

interface ParsedPdfQueueItem {
  id: string;
  fileName: string;
  raw: DkkdAnnouncementRaw;
}

function formatCountdown(seconds: number): string {
  const m = Math.floor(Math.max(seconds, 0) / 60);
  const s = Math.max(seconds, 0) % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatShortDateTime(iso: string | null): string {
  if (!iso) return 'Chưa có';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Chưa có';
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  });
}

function formatScanModeLabel(mode: DkkdScanMode): string {
  if (mode === 'CRON_BUFFER') return 'Kho gom 24/7';
  if (mode === 'WORKER') return 'Quét trực tiếp';
  if (mode === 'PASTE') return 'Dán / Bookmarklet';
  if (mode === 'PDF_UPLOAD') return 'Tải file PDF';
  return mode;
}

export const DkkdScannerPanel: React.FC<DkkdScannerPanelProps> = ({
  scanner,
  permissions,
  internalEmails,
  internalPhones,
  onLockedContactClick,
  onRequestSignIn,
  onOpenDetailByMst,
  onNotify,
}) => {
  const {
    canUseDkkd,
    workerBaseUrl,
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
    dismissWorkerError,
    syncProgress,
    isBusy,
    singlePdfBusyId,
    countdownSec,
    bufferStatus,
    runningServerCron,
    refreshBufferStatus,
    syncFrom247Buffer,
    runServerCronNow,
    startWorkerScan,
    runSyncPipeline,
    stopAll,
    pauseSync,
    resumeSync,
    retryAnnouncements,
    readSinglePdf,
    clearLogs,
  } = scanner;

  const [confirmClearLog, setConfirmClearLog] = useState<boolean>(false);
  const [cookieBoxOpen, setCookieBoxOpen] = useState<boolean>(false);
  const [kvGuideOpen, setKvGuideOpen] = useState<boolean>(false);

  // Chế độ Dự phòng (Copy/Paste + Bookmarklet + Kéo-thả hàng loạt file PDF)
  const [fallbackOpen, setFallbackOpen] = useState<boolean>(false);
  const [fallbackSubTab, setFallbackSubTab] = useState<'paste' | 'pdf'>('paste');
  const [fallbackTabId, setFallbackTabId] = useState<DkkdTabId>('DANG_KY_MOI');
  const [pasteInput, setPasteInput] = useState<string>('');
  const [bookmarkletCopied, setBookmarkletCopied] = useState<boolean>(false);
  const [pdfUploading, setPdfUploading] = useState<boolean>(false);
  const [pdfParsedItems, setPdfParsedItems] = useState<ParsedPdfQueueItem[]>([]);
  const [pdfDragOver, setPdfDragOver] = useState<boolean>(false);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

  // Bộ lọc & phân trang bảng kết quả
  const [tabFilter, setTabFilter] = useState<DkkdTabId | 'ALL'>('ALL');
  const [provinceFilter, setProvinceFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [pageSize, setPageSize] = useState<50 | 100>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Phân tích live đầu vào dự phòng Copy/Paste/HTML/Bookmarklet
  const parsedPastePreview = useMemo(() => {
    if (!pasteInput.trim()) return [];
    return parseDkkdFallbackInput(pasteInput, fallbackTabId);
  }, [pasteInput, fallbackTabId]);

  // KPI tổng hợp
  const kpi = useMemo(() => {
    let created = 0;
    let updated = 0;
    let risk = 0;
    let pending = 0;
    let errors = 0;

    for (const r of records) {
      if (r.syncStatus === 'CREATED_IN_DB') created += 1;
      else if (r.syncStatus === 'UPDATED_IN_DB') updated += 1;
      else if (r.syncStatus === 'PENDING' || r.syncStatus === 'LOOKUP_RUNNING') pending += 1;
      else if (r.syncStatus === 'ERROR') errors += 1;

      if (r.tabId === 'VI_PHAM_THU_HOI' || r.tabId === 'GIAI_THE') {
        risk += 1;
      }
    }

    return {
      total: records.length,
      created,
      updated,
      risk,
      pending,
      errors,
    };
  }, [records]);

  const provinceOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) {
      if (r.diaDiem && r.diaDiem.trim()) set.add(r.diaDiem.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((r) => {
      if (tabFilter !== 'ALL' && r.tabId !== tabFilter) return false;
      if (provinceFilter !== 'ALL' && (r.diaDiem || '').trim() !== provinceFilter) return false;
      if (statusFilter === 'RISK_ONLY') {
        if (r.tabId !== 'VI_PHAM_THU_HOI' && r.tabId !== 'GIAI_THE') return false;
      } else if (statusFilter === 'PENDING') {
        if (r.syncStatus !== 'PENDING' && r.syncStatus !== 'LOOKUP_RUNNING') return false;
      } else if (statusFilter !== 'ALL' && r.syncStatus !== statusFilter) {
        return false;
      }
      if (q) {
        const hay = `${r.mst} ${r.tenDoanhNghiep} ${r.taxTenChinhThuc || ''} ${r.loaiThongBao} ${r.diaDiem} ${r.taxDiaChi || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, tabFilter, provinceFilter, statusFilter, searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [tabFilter, provinceFilter, statusFilter, searchQuery, pageSize]);

  // Bảo vệ tầng component: không hiển thị bất kỳ giao diện ĐKKD nào nếu không phải Quản trị chính
  if (!canUseDkkd) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const paginatedRecords = filteredRecords.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  const toggleTab = (tabId: DkkdTabId) => {
    const nextTabs = config.selectedTabs.includes(tabId)
      ? config.selectedTabs.filter((id) => id !== tabId)
      : [...config.selectedTabs, tabId];
    updateConfig({ selectedTabs: nextTabs });
  };

  const handleCopyBookmarklet = async () => {
    try {
      await navigator.clipboard.writeText(DKKD_BOOKMARKLET_CODE);
      setBookmarkletCopied(true);
      onNotify(
        'ok',
        'Đã sao chép mã Bookmarklet! Hãy tạo 1 dấu trang mới trên trình duyệt, dán mã vào ô URL rồi bấm khi đang mở trang bocaodientu.dkkd.gov.vn.',
      );
      window.setTimeout(() => setBookmarkletCopied(false), 3000);
    } catch {
      onNotify('err', 'Trình duyệt không cho phép sao chép tự động. Vui lòng thử lại.');
    }
  };

  const handleSubmitPasteFallback = async () => {
    if (parsedPastePreview.length === 0) {
      onNotify('err', 'Không tách được dòng nào chứa MÃ SỐ DN hợp lệ từ nội dung đã dán.');
      return;
    }
    const tabs = Array.from(new Set(parsedPastePreview.map((item) => item.tabId)));
    setFallbackOpen(false);
    setPasteInput('');
    await runSyncPipeline(parsedPastePreview, tabs, 'PASTE');
  };

  const handlePdfFilesSelected = async (fileList: FileList | File[]) => {
    const pdfFiles = Array.from(fileList).filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf',
    );
    if (pdfFiles.length === 0) {
      onNotify('err', 'Vui lòng chọn các tệp định dạng .pdf tải từ cổng Bố cáo ĐKKD.');
      return;
    }

    setPdfUploading(true);
    const newlyParsed: ParsedPdfQueueItem[] = [];
    let failedCount = 0;

    try {
      for (const file of pdfFiles) {
        const res = await parseDkkdPdfFile(file, {
          baseUrl: workerBaseUrl,
          tabId: fallbackTabId,
        });
        if (!res.ok || !res.mst) {
          failedCount += 1;
          continue;
        }
        const detectedTab = res.tabId || fallbackTabId;
        const nowStr = new Date().toLocaleString('vi-VN', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
        newlyParsed.push({
          id: `${file.name}_${res.mst}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          raw: {
            thoiGian: nowStr,
            tenDoanhNghiep: res.tenDoanhNghiep || `DOANH NGHIỆP MST ${res.mst}`,
            mst: res.mst,
            diaDiem: res.diaChi ? res.diaChi.split(',').slice(-1)[0]?.trim() || '' : '',
            loaiThongBao: res.loaiThongBao || DKKD_TAB_MAP[detectedTab].shortLabel,
            tabId: detectedTab,
            detailUrl: '',
            extractedEmail: res.email,
            extractedPhone: res.soDienThoai,
            extractedAddress: res.diaChi,
            extractedRepresentative: res.nguoiDaiDien,
          },
        });
      }

      if (newlyParsed.length > 0) {
        setPdfParsedItems((prev) => [...newlyParsed, ...prev]);
        onNotify(
          'ok',
          `Đã giải mã thành công ${newlyParsed.length}/${pdfFiles.length} file PDF Bố cáo${failedCount > 0 ? ` (${failedCount} file không nhận dạng được MST)` : ''}.`,
        );
      } else {
        onNotify(
          'err',
          'Không tìm thấy Mã số doanh nghiệp trong các file PDF vừa tải lên (đã kiểm tra cả lớp chữ và Vision AI OCR).',
        );
      }
    } finally {
      setPdfUploading(false);
    }
  };

  const handleCommitPdfQueue = async () => {
    if (pdfParsedItems.length === 0) return;
    const rawList = pdfParsedItems.map((p) => p.raw);
    const tabs = Array.from(new Set(rawList.map((r) => r.tabId)));
    setPdfParsedItems([]);
    setFallbackOpen(false);
    await runSyncPipeline(rawList, tabs, 'PDF_UPLOAD');
  };

  const handleExportDkkdExcel = () => {
    if (!permissions.canExportExcel) {
      if (!permissions.isSignedIn) {
        onNotify('info', 'Cần đăng nhập Google & được cấp quyền Xuất Excel.');
        onRequestSignIn();
      } else {
        onNotify('err', 'Tài khoản của bạn chưa được Quản trị chính cấp quyền Xuất Excel.');
      }
      return;
    }

    if (filteredRecords.length === 0) {
      onNotify('info', 'Không có bản ghi nào trong danh sách hiện tại để xuất.');
      return;
    }

    const headers = [
      'STT',
      'Thời gian phát sinh',
      'TAB nguồn ĐKKD',
      'Mã số thuế',
      'Tên doanh nghiệp (ĐKKD)',
      'Tên chính thức (GDT)',
      'Địa điểm ĐKKD',
      'Địa chỉ trụ sở',
      'Người đại diện',
      'Cơ quan thuế quản lý',
      'Loại thông báo',
      'Tình trạng thuế GDT',
      'Trạng thái đồng bộ DB',
      ...(permissions.canViewEmail ? ['Email doanh nghiệp'] : []),
      ...(permissions.canViewPhone ? ['Số điện thoại'] : []),
      'Link bố cáo ĐKKD',
    ];

    const rowsData = filteredRecords.map((r, idx) => {
      const emailRec = internalEmails[r.mst];
      const phoneRec = internalPhones[r.mst];
      const syncLabel =
        r.syncStatus === 'CREATED_IN_DB'
          ? 'Mới thêm vào DB'
          : r.syncStatus === 'UPDATED_IN_DB'
            ? 'Đã cập nhật DB'
            : r.syncStatus === 'SKIPPED_EXISTS'
              ? 'Đã có sẵn trong DB'
              : r.syncStatus === 'ERROR'
                ? `Lỗi: ${r.errorMessage || ''}`
                : 'Đang chờ tra cứu';

      const baseRow: (string | number)[] = [
        idx + 1,
        r.thoiGian,
        DKKD_TAB_MAP[r.tabId]?.label || r.tabId,
        r.mst,
        r.tenDoanhNghiep,
        r.taxTenChinhThuc || '',
        r.diaDiem,
        r.taxDiaChi || '',
        r.taxNguoiDaiDien || '',
        r.taxCoQuanThue || '',
        r.loaiThongBao,
        r.taxTinhTrangGoc || '',
        syncLabel,
      ];

      if (permissions.canViewEmail) {
        baseRow.push(emailRec?.email || '');
      }
      if (permissions.canViewPhone) {
        baseRow.push(phoneRec?.phone || '');
      }
      baseRow.push(r.detailUrl || '');
      return baseRow;
    });

    const ws = XLSX.utils.aoa_to_sheet([headers, ...rowsData]);
    const phoneColIdx = permissions.canViewPhone
      ? permissions.canViewEmail
        ? 14
        : 13
      : -1;

    for (let r = 1; r <= rowsData.length; r++) {
      const mstRef = XLSX.utils.encode_cell({ r, c: 3 });
      if (ws[mstRef]) {
        ws[mstRef].t = 's';
        ws[mstRef].z = '@';
      }
      if (phoneColIdx >= 0) {
        const phoneRef = XLSX.utils.encode_cell({ r, c: phoneColIdx });
        if (ws[phoneRef]) {
          ws[phoneRef].t = 's';
          ws[phoneRef].z = '@';
        }
      }
    }

    ws['!cols'] = [
      { wch: 6 },
      { wch: 22 },
      { wch: 24 },
      { wch: 16 },
      { wch: 36 },
      { wch: 36 },
      { wch: 22 },
      { wch: 42 },
      { wch: 22 },
      { wch: 26 },
      { wch: 22 },
      { wch: 28 },
      { wch: 20 },
      ...(permissions.canViewEmail ? [{ wch: 26 }] : []),
      ...(permissions.canViewPhone ? [{ wch: 18 }] : []),
      { wch: 36 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'BoCao_DKKD');
    const fileName = `TraCuuMST_BoCaoDKKD_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, fileName);
    onNotify('ok', `Đã xuất ${filteredRecords.length} dòng Bố cáo ĐKKD ra file "${fileName}".`);
  };

  const progressPct =
    syncProgress.total > 0
      ? Math.round((syncProgress.processed / syncProgress.total) * 100)
      : 0;

  return (
    <div className="space-y-4">
      {/* Khu vực 1: Bảng điều khiển Quét 7 TAB Bố cáo Điện tử ĐKKD (chỉ dành cho Quản trị chính) */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Radar className="w-4 h-4 text-blue-700 shrink-0" />
              Quét Bố cáo Điện tử ĐKKD (bocaodientu.dkkd.gov.vn)
            </h2>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Tính năng dành riêng cho tài khoản Quản trị chính. Tự động quét 7 TAB bố cáo, tách Mã số DN, tra cứu tình trạng thuế GDT/VietQR, trích SĐT & Email từ PDF và cập nhật Kho DB MST.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => updateConfig({ selectedTabs: DKKD_TAB_LIST.map((t) => t.id) })}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md cursor-pointer disabled:opacity-50"
            >
              Chọn tất cả
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                updateConfig({
                  selectedTabs: ['DANG_KY_MOI', 'DANG_KY_THAY_DOI', 'THONG_BAO_THAY_DOI'],
                })
              }
              className="px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50/70 hover:bg-blue-100/70 border border-blue-200 rounded-md cursor-pointer disabled:opacity-50"
            >
              Chỉ chọn Đăng ký mới & Thay đổi
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                updateConfig({ selectedTabs: ['VI_PHAM_THU_HOI', 'GIAI_THE'] })
              }
              className="px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50/70 hover:bg-red-100/70 border border-red-200 rounded-md cursor-pointer disabled:opacity-50"
            >
              Chỉ chọn Cảnh báo (Vi phạm / Giải thể)
            </button>
          </div>
        </div>

        {/* Thanh Kho gom ngầm 24/7 trên Cloudflare Edge (không cần đăng nhập ĐKKD, chạy cả khi tắt máy) */}
        <div className="p-3.5 rounded-md border border-slate-200 bg-slate-50/70 space-y-2.5 text-xs">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-900 font-semibold">
                <Server className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                <span>Kho gom ngầm 24/7 (Cloudflare Cron mỗi 15 phút · 0 cần đăng nhập ĐKKD)</span>
                {bufferStatus.reachable && (
                  <span
                    className={`text-[11px] font-medium ${
                      bufferStatus.hasKv ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    · {bufferStatus.hasKv ? 'Đã kết nối KV 7 ngày' : 'Chưa gắn KV lưu 7 ngày'}
                  </span>
                )}
              </div>

              {bufferStatus.reachable ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 font-mono tabular-nums">
                  <span>
                    Chờ đồng bộ:{' '}
                    <strong className="text-blue-700">{bufferStatus.newSinceCount}</strong>
                  </span>
                  <span>·</span>
                  <span>
                    Tổng kho {bufferStatus.retentionDays} ngày:{' '}
                    <strong className="text-slate-900">{bufferStatus.totalStored}</strong> bố cáo
                  </span>
                  <span>·</span>
                  <span>
                    Cron gần nhất:{' '}
                    <strong className="text-slate-800">
                      {formatShortDateTime(bufferStatus.lastCronAt)}
                    </strong>
                    {bufferStatus.lastCronScannedTabs > 0
                      ? ` (${bufferStatus.lastCronScannedTabs} TAB, +${bufferStatus.lastCronAdded} mới)`
                      : ''}
                  </span>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">
                  {bufferStatus.loading
                    ? 'Đang kiểm tra trạng thái Kho gom 24/7 trên Cloudflare Worker...'
                    : bufferStatus.error ||
                      'Tự động gom Trang 1 của cả 7 TAB toàn quốc mỗi 15 phút kể cả khi tắt máy, giúp gom đủ dữ liệu cả ngày mà không chạm tường đăng nhập Trang 2.'}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={isBusy || !bufferStatus.reachable || bufferStatus.totalStored === 0}
                onClick={() =>
                  void syncFrom247Buffer({
                    forceAll: bufferStatus.newSinceCount === 0 && bufferStatus.totalStored > 0,
                  })
                }
                title={
                  isBusy
                    ? 'Đang có đợt đồng bộ DB chạy ở bên dưới — chờ xong hoặc bấm Dừng hẳn'
                    : bufferStatus.totalStored === 0
                      ? 'Kho 24/7 đang có 0 bố cáo — hãy bấm "Chạy gom ngay trên Server" trước'
                      : 'Kéo dữ liệu từ Kho gom 24/7 vào Kho DB MST'
                }
                className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                {bufferStatus.newSinceCount > 0
                  ? `Đồng bộ kho 24/7 (${bufferStatus.newSinceCount})`
                  : `Đồng bộ lại kho 24/7 (${bufferStatus.totalStored})`}
              </button>

              <button
                type="button"
                disabled={runningServerCron || !bufferStatus.reachable}
                onClick={() => void runServerCronNow()}
                title="Yêu cầu Cloudflare Worker gom ngay 7 TAB vào Kho 24/7 (chạy độc lập trên Server)"
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 disabled:opacity-50 disabled:cursor-not-allowed rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {runningServerCron ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700" />
                ) : (
                  <Zap className="w-3.5 h-3.5 text-blue-700" />
                )}
                {runningServerCron ? 'Đang gom trên Server...' : 'Chạy gom ngay trên Server'}
              </button>

              <button
                type="button"
                disabled={bufferStatus.loading}
                onClick={() => void refreshBufferStatus()}
                title="Kiểm tra lại số liệu Kho gom 24/7"
                className="p-1.5 text-slate-600 bg-white hover:bg-slate-100 border border-slate-300 disabled:opacity-50 disabled:cursor-not-allowed rounded-md cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${bufferStatus.loading ? 'animate-spin text-blue-700' : ''}`}
                />
              </button>
            </div>
          </div>

          {bufferStatus.reachable && !bufferStatus.hasKv && (
            <div className="pt-2 border-t border-slate-200/80 text-[11px] text-amber-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Worker chưa gắn bộ nhớ <strong>Cloudflare KV (DKKD_KV)</strong> nên dữ liệu gom ngầm chỉ tạm nằm trên RAM. Gắn KV miễn phí (0 VNĐ) để lưu bền 7 ngày kể cả khi tắt máy.
                </span>
                <button
                  type="button"
                  onClick={() => setKvGuideOpen((v) => !v)}
                  className="font-semibold text-blue-700 hover:underline whitespace-nowrap cursor-pointer"
                >
                  {kvGuideOpen ? 'Ẩn hướng dẫn' : 'Xem hướng dẫn 2 bước'}
                </button>
              </div>
              {kvGuideOpen && (
                <ol className="mt-1.5 pl-4 list-decimal space-y-1 text-slate-700">
                  <li>
                    Vào <strong>Cloudflare Dashboard → Storage &amp; Databases → KV</strong> → tạo 1 namespace mới (VD: <span className="font-mono text-slate-900">dkkd_buffer</span>) và sao chép mã <strong>Namespace ID</strong>.
                  </li>
                  <li>
                    Vào Worker <strong>tracuumst → Settings → Bindings → Add → KV Namespace</strong> đặt tên biến là <span className="font-mono text-slate-900">DKKD_KV</span> (hoặc điền ID vào mục <span className="font-mono text-slate-900">[[kv_namespaces]]</span> trong <span className="font-mono text-slate-900">wrangler.toml</span> để giữ vĩnh viễn sau mỗi lần auto-deploy).
                  </li>
                </ol>
              )}
            </div>
          )}
        </div>

        {/* Chế độ Tự động quét khi App khởi động */}
        <div className="p-3 rounded-md border border-blue-200 bg-blue-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
          <label className="flex items-start gap-2.5 cursor-pointer select-none text-slate-800">
            <input
              type="checkbox"
              checked={config.autoScanOnStartup}
              onChange={(e) => {
                const checked = e.target.checked;
                updateConfig({ autoScanOnStartup: checked });
                onNotify(
                  'info',
                  checked
                    ? 'Đã bật chế độ Tự động kéo Kho 24/7 & quét ĐKKD ngay khi khởi động Web App.'
                    : 'Đã tắt chế độ Tự động quét ĐKKD khi khởi động Web App.',
                );
              }}
              className="mt-0.5 rounded border-blue-400 text-blue-700 focus:ring-blue-600"
            />
            <span className="leading-snug">
              <strong className="text-blue-950 inline-flex items-center gap-1">
                <Zap className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                Chế độ Auto: Tự kéo Kho gom 24/7 &amp; quét Trang 1 ngay khi mở Web App
              </strong>
              <span className="block text-[11px] text-slate-600 mt-0.5">
                Mỗi khi bạn mở ứng dụng với tài khoản quản trị chính, toàn bộ bố cáo Worker gom được lúc tắt máy sẽ tự động được tra cứu thuế, đọc PDF và đồng bộ vào Kho DB MST + danh bạ chung.
              </span>
            </span>
          </label>
          <span className="text-[11px] font-semibold text-blue-800 whitespace-nowrap shrink-0">
            {config.autoScanOnStartup ? 'Đang bật Auto khởi động' : 'Đang tắt'}
          </span>
        </div>

        {/* Lưới chọn 7 TAB ĐKKD */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {DKKD_TAB_LIST.map((tab) => {
            const checked = config.selectedTabs.includes(tab.id);
            const isRisk = tab.group === 'RISK';
            const bufferedCount = bufferStatus.tabCounts[tab.id] || 0;
            return (
              <label
                key={tab.id}
                className={`flex items-start gap-2.5 p-2.5 rounded-md border text-xs transition-colors cursor-pointer select-none ${
                  checked
                    ? isRisk
                      ? 'bg-red-50/60 border-red-300 text-red-950'
                      : 'bg-blue-50/60 border-blue-300 text-slate-900'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={isBusy}
                  onChange={() => toggleTab(tab.id)}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span className="min-w-0 leading-snug flex-1">
                  <span className="font-semibold flex items-center justify-between gap-1.5">
                    <span className="truncate">{tab.label}</span>
                    {bufferedCount > 0 && (
                      <span
                        title={`Đang có ${bufferedCount} bố cáo trong Kho gom 24/7`}
                        className="text-[10px] font-mono tabular-nums text-slate-500 shrink-0"
                      >
                        {bufferedCount}
                      </span>
                    )}
                  </span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    {isRisk
                      ? 'Ưu tiên cao · Tự gắn cờ cảnh báo rủi ro'
                      : tab.autoPdfContact
                        ? 'Tự đọc PDF lấy SĐT & Email'
                        : 'Chuẩn hóa MST & lưu DB'}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        {/* Hàng thiết lập chi tiết */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1 border-t border-slate-100">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-1">
              Chế độ &amp; Phạm vi quét ĐKKD
            </label>
            <div className="flex items-center gap-2">
              <select
                value={config.scanStrategy || 'page1_plus_247'}
                disabled={isBusy}
                onChange={(e) => {
                  const nextStrategy = e.target.value as DkkdScanStrategy;
                  updateConfig({
                    scanStrategy: nextStrategy,
                    pagesPerTab:
                      nextStrategy === 'cookie_pages_2_5'
                        ? Math.max(config.pagesPerTab, 3)
                        : 1,
                  });
                }}
                className="flex-1 min-w-0 h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
              >
                <option value="page1_plus_247">
                  Trang 1 mới nhất + Kho gom 24/7 (Khuyến nghị · 0 đăng nhập)
                </option>
                <option value="public_multi_slice">
                  Quét sâu 0 đăng nhập (Phân mảnh Trang 1 + Kho 24/7)
                </option>
                <option value="cookie_pages_2_5">
                  Quét Trang 2–5 bằng Cookie phiên ĐKKD (Tùy chọn)
                </option>
              </select>

              {config.scanStrategy === 'cookie_pages_2_5' && (
                <select
                  value={Math.max(config.pagesPerTab, 2)}
                  disabled={isBusy}
                  onChange={(e) => updateConfig({ pagesPerTab: Number(e.target.value) })}
                  className="w-24 h-9 px-2 text-xs bg-white border border-slate-300 rounded-md font-mono focus:outline-none focus:border-blue-600 shrink-0"
                  title="Số trang quét mỗi TAB khi dùng Cookie phiên"
                >
                  {[2, 3, 4, 5].map((p) => (
                    <option key={p} value={p}>
                      1–{p} trang
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-1">
              Nguồn tra cứu chi tiết MST
            </label>
            <select
              value={config.enrichProvider}
              disabled={isBusy}
              onChange={(e) =>
                updateConfig({ enrichProvider: e.target.value as DkkdEnrichProvider })
              }
              className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
            >
              <option value="hybrid">HYBRID — GDT + VietQR (Mặc định)</option>
              <option value="gdt">GDT — Tổng cục Thuế</option>
              <option value="vietqr">VIETQR — Tra nhanh</option>
              <option value="dkkd_only">Chỉ lưu dữ liệu ĐKKD, chưa tra GDT</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-1">
              Lịch quét tự động khi đang mở máy
            </label>
            <div className="flex items-center gap-2">
              <select
                value={config.autoIntervalMin}
                onChange={(e) =>
                  updateConfig({
                    autoIntervalMin: Number(e.target.value) as AutoScanIntervalMinutes,
                  })
                }
                className="flex-1 h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
              >
                <option value={0}>Tắt lặp trên trình duyệt (đã có Cron 24/7)</option>
                <option value={15}>Lặp lại mỗi 15 phút</option>
                <option value={30}>Lặp lại mỗi 30 phút</option>
                <option value={60}>Lặp lại mỗi 1 giờ</option>
              </select>
              {config.autoIntervalMin > 0 && (
                <span className="h-9 px-2.5 inline-flex items-center gap-1 text-xs font-mono tabular-nums text-blue-800 bg-blue-50 border border-blue-200 rounded-md shrink-0">
                  <Clock className="w-3.5 h-3.5" />
                  {formatCountdown(countdownSec)}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Ô Cookie phiên ĐKKD tùy chọn — chỉ mở khi người dùng chủ động chọn chế độ Trang 2-5 hoặc đã gắn Cookie */}
        {(config.scanStrategy === 'cookie_pages_2_5' || dkkdSessionCookie || cookieBoxOpen) && (
          <div className="p-3 rounded-md border border-slate-200 bg-slate-50/80 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-slate-800 font-semibold">
                <Lock className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                <span>
                  Mở rộng Trang 2–{Math.max(config.pagesPerTab, 5)} bằng Cookie phiên ĐKKD (Tùy chọn)
                </span>
                {dkkdSessionCookie ? (
                  <span className="text-[11px] font-medium text-emerald-700">
                    · Đã gắn Cookie phiên
                  </span>
                ) : (
                  <span className="text-[11px] font-normal text-amber-700">
                    · Chưa có Cookie (khuyên dùng chế độ Kho gom 24/7 không cần đăng nhập)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {dkkdSessionCookie && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setDkkdSessionCookie('');
                      onNotify('info', 'Đã xóa Cookie phiên ĐKKD khỏi trình duyệt.');
                    }}
                    className="text-[11px] font-medium text-red-700 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    Xóa Cookie
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCookieBoxOpen((v) => !v)}
                  className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                >
                  {cookieBoxOpen ? 'Thu gọn' : dkkdSessionCookie ? 'Đổi Cookie' : 'Hướng dẫn gắn Cookie / Bookmarklet'}
                </button>
              </div>
            </div>

            {(cookieBoxOpen || (config.scanStrategy === 'cookie_pages_2_5' && !dkkdSessionCookie)) && (
              <div className="space-y-2 pt-1 border-t border-slate-200/80">
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Cổng <span className="font-mono text-slate-800">bocaodientu.dkkd.gov.vn</span> bắt buộc đăng nhập tài khoản VNeID/ĐKKD để chuyển sang <strong>Trang 2 trở đi</strong>. Nếu bạn không có tài khoản, chỉ cần chọn chế độ <strong>Trang 1 mới nhất + Kho gom 24/7</strong> (hoạt động tự động cả ngày không cần đăng nhập). Trường hợp sau này có tài khoản:
                  <br />
                  <strong>Cách 1 (Cookie qua Worker):</strong> Đăng nhập ĐKKD → nhấn <span className="font-mono">F12</span> → tab <em>Network</em> → chọn <span className="font-mono">DefaultAnnouncements.aspx</span> → copy dòng <em>Cookie</em> dán vào ô dưới (chỉ lưu tạm trong tab này).
                  <br />
                  <strong>Cách 2 (Bookmarklet 1 bấm):</strong> Dùng{' '}
                  <button
                    type="button"
                    onClick={() => void handleCopyBookmarklet()}
                    className="font-semibold text-blue-700 hover:underline cursor-pointer"
                  >
                    Bookmarklet Quét Tự Động 1–5 trang
                  </button>{' '}
                  ngay trên tab ĐKKD đã đăng nhập rồi dán JSON vào nút <em>Dự phòng</em>.
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="password"
                    value={dkkdSessionCookie}
                    disabled={isBusy}
                    onChange={(e) => setDkkdSessionCookie(e.target.value)}
                    placeholder="Dán chuỗi Cookie từ bocaodientu.dkkd.gov.vn (VD: ASP.NET_SessionId=...; .ASPXAUTH=...)"
                    className="flex-1 h-9 px-2.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3 tùy chọn đồng bộ thông minh */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2 text-xs text-slate-700">
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={config.autoLookupTax}
              disabled={isBusy}
              onChange={(e) => updateConfig({ autoLookupTax: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 text-blue-700"
            />
            <span>Tự động tra cứu MST & Cập nhật vào DB ngay sau khi quét</span>
          </label>

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={config.autoExtractPdfContacts}
              disabled={isBusy}
              onChange={(e) => updateConfig({ autoExtractPdfContacts: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 text-blue-700"
            />
            <span>
              Tự động tải PDF mới nhất qua tìm MST công khai lấy/cập nhật SĐT & Email{' '}
              <span className="text-slate-500">
                (DN Mới &amp; Thay đổi · luôn cập nhật mới · tự dùng Vision AI nếu gặp ảnh scan)
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={config.skipExistingInDb}
              disabled={isBusy}
              onChange={(e) => updateConfig({ skipExistingInDb: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 text-blue-700"
            />
            <span>
              Bỏ qua MST đã có trong DB{' '}
              <span className="text-slate-500">(vẫn tra lại Thay đổi / Vi phạm / Giải thể)</span>
            </span>
          </label>
        </div>

        {/* Hàng nút hành động chính */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          {!isBusy ? (
            <>
              <button
                type="button"
                disabled={config.selectedTabs.length === 0}
                onClick={() => void startWorkerScan()}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                Bắt đầu Quét & Cập nhật DB ({config.selectedTabs.length} TAB)
              </button>

              <button
                type="button"
                onClick={() => setFallbackOpen((v) => !v)}
                className={`px-3.5 py-2 text-xs font-medium rounded-md border inline-flex items-center gap-1.5 cursor-pointer ${
                  fallbackOpen
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Nhập nhanh từ trang ĐKKD / PDF (Dự phòng)
              </button>

              {kpi.errors > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    void retryAnnouncements(records.filter((r) => r.syncStatus === 'ERROR'))
                  }
                  className="px-3 py-2 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Tra lại dòng lỗi ({kpi.errors})
                </button>
              )}
            </>
          ) : (
            <>
              {syncProgress.running &&
                (syncProgress.paused ? (
                  <button
                    type="button"
                    onClick={resumeSync}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Tiếp tục đồng bộ
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={pauseSync}
                    className="px-4 py-2 text-xs font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Tạm dừng
                  </button>
                ))}

              <button
                type="button"
                onClick={stopAll}
                className="px-3.5 py-2 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Dừng hẳn
              </button>

              <span className="text-xs text-slate-600 inline-flex items-center gap-1.5 font-mono tabular-nums ml-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700" />
                {fetchingWorker || runningServerCron
                  ? workerStageText || 'Đang kết nối cổng ĐKKD qua Cloudflare Worker...'
                  : `${syncProgress.stage} (${syncProgress.processed}/${syncProgress.total}${syncProgress.currentMst ? ` · MST ${syncProgress.currentMst}` : ''})`}
              </span>
            </>
          )}
        </div>

        {/* Thanh tiến trình đồng bộ */}
        {(syncProgress.running || syncProgress.total > 0) && (
          <div className="space-y-1.5">
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-200 ${
                  syncProgress.paused ? 'bg-amber-500' : 'bg-blue-700'
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600">
              <span>Tiến độ: {progressPct}% ({syncProgress.processed}/{syncProgress.total})</span>
              <span className="text-emerald-700">+{syncProgress.createdCount} mới</span>
              <span className="text-blue-700">{syncProgress.updatedCount} cập nhật</span>
              <span className="text-slate-500">{syncProgress.skippedCount} bỏ qua</span>
              {syncProgress.pdfContactsFound > 0 && (
                <span className="text-indigo-700">
                  {syncProgress.pdfContactsFound} SĐT/Email từ PDF
                  {syncProgress.pdfVisionOcrCount > 0
                    ? ` (${syncProgress.pdfVisionOcrCount} Vision AI)`
                    : ''}
                </span>
              )}
              {syncProgress.errorCount > 0 && (
                <span className="text-red-700">{syncProgress.errorCount} lỗi</span>
              )}
            </div>
          </div>
        )}

        {/* Cảnh báo lỗi êm ái khi cổng ĐKKD chặn IP hoặc Worker chưa cập nhật */}
        {workerErrorBanner && (
          <div className="p-3.5 rounded-md border border-amber-300 bg-amber-50/70 text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">
                  {workerErrorBanner.code
                    ? `Phản hồi từ cổng ĐKKD (${workerErrorBanner.code})`
                    : 'Không thể quét trực tiếp cổng ĐKKD'}
                </div>
                <p className="text-amber-900 leading-relaxed">{workerErrorBanner.message}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {workerErrorBanner.code === 'DKKD_LOGIN_REQUIRED' && (
                <button
                  type="button"
                  onClick={() => void handleCopyBookmarklet()}
                  className="px-3 py-1.5 text-xs font-semibold text-blue-800 bg-white hover:bg-blue-50 border border-blue-300 rounded-md whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {bookmarkletCopied ? 'Đã sao chép Bookmarklet!' : 'Sao chép Bookmarklet Quét 1–5 trang'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setFallbackOpen(true);
                  setFallbackSubTab('paste');
                }}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap cursor-pointer"
              >
                Mở Chế độ Dự phòng
              </button>
              <button
                type="button"
                onClick={dismissWorkerError}
                aria-label="Đóng thông báo lỗi"
                className="p-1 text-amber-700 hover:text-amber-950 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Khu vực 2: Chế độ Dự phòng (Copy/Paste bảng + Bookmarklet + Kéo-thả hàng loạt file PDF) */}
      {fallbackOpen && (
        <section className="bg-white border border-slate-300 rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setFallbackSubTab('paste')}
                className={`px-3 py-1.5 text-xs font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer ${
                  fallbackSubTab === 'paste'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Copy / Dán bảng & Bookmarklet
              </button>
              <button
                type="button"
                onClick={() => setFallbackSubTab('pdf')}
                className={`px-3 py-1.5 text-xs font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer ${
                  fallbackSubTab === 'pdf'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSearch className="w-3.5 h-3.5" />
                Kéo-thả hàng loạt file PDF Bố cáo ({pdfParsedItems.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => setFallbackOpen(false)}
              className="text-xs text-slate-500 hover:text-slate-800 inline-flex items-center gap-1 self-end sm:self-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Thu gọn
            </button>
          </div>

          {fallbackSubTab === 'paste' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 uppercase mb-1">
                    TAB nguồn áp dụng khi dán văn bản
                  </label>
                  <select
                    value={fallbackTabId}
                    onChange={(e) => setFallbackTabId(e.target.value as DkkdTabId)}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    {DKKD_TAB_LIST.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-2 flex flex-wrap items-center justify-between gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-md text-xs">
                  <div className="text-slate-600">
                    <strong className="text-slate-800">Mẹo quét Auto Trang 1 → 5 ngay trên trình duyệt:</strong>{' '}
                    Sao chép Bookmarklet, lưu làm dấu trang rồi bấm khi đang mở{' '}
                    <span className="font-mono text-slate-800">bocaodientu.dkkd.gov.vn</span> (đã đăng nhập) — tự chuyển liên tiếp các trang và gom JSON.
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyBookmarklet()}
                    className="px-3 py-1.5 text-xs font-semibold text-blue-700 bg-white border border-blue-300 hover:bg-blue-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {bookmarkletCopied ? 'Đã sao chép mã!' : 'Sao chép Bookmarklet Quét Auto 1–5 trang'}
                  </button>
                </div>
              </div>

              <textarea
                rows={6}
                value={pasteInput}
                onChange={(e) => setPasteInput(e.target.value)}
                placeholder="Bôi đen bảng trên trang bocaodientu.dkkd.gov.vn rồi Ctrl+C → Ctrl+V vào đây (hoặc dán mã nguồn HTML trang / JSON từ Bookmarklet)...&#10;Ví dụ:&#10;26/12/2026 09:15:10 SA | CÔNG TY TNHH ABC | MÃ SỐ DN: 0110928374 | Thành phố Hà Nội | Đăng ký mới"
                className="w-full p-3 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-slate-600 font-mono tabular-nums">
                  {pasteInput.trim() ? (
                    parsedPastePreview.length > 0 ? (
                      <span className="text-emerald-700 font-semibold">
                        Đã nhận diện {parsedPastePreview.length} bố cáo chứa MÃ SỐ DN hợp lệ
                      </span>
                    ) : (
                      <span className="text-amber-700">
                        Chưa thấy mẫu &quot;MÃ SỐ DN: XXXXXXXXXX&quot; trong nội dung dán
                      </span>
                    )
                  ) : (
                    <span>Hỗ trợ: Copy bảng trực tiếp, mã nguồn HTML hoặc JSON Bookmarklet</span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {pasteInput && (
                    <button
                      type="button"
                      onClick={() => setPasteInput('')}
                      className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Xóa ô dán
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={parsedPastePreview.length === 0 || isBusy}
                    onClick={() => void handleSubmitPasteFallback()}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Database className="w-3.5 h-3.5" />
                    Đưa {parsedPastePreview.length} bố cáo vào luồng Đồng bộ DB
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="text-xs text-slate-600 leading-relaxed">
                Kéo-thả hàng loạt tệp <span className="font-mono font-semibold text-slate-800">.pdf</span> bố cáo đăng ký mới hoặc bố cáo thay đổi nội dung tải từ cổng ĐKKD. Hệ thống đọc trực tiếp lớp chữ và tự chuyển sang <strong>Vision AI OCR 3 tầng</strong> nếu gặp file ảnh scan — ưu tiên lấy số mới nhất (&quot;sau khi thay đổi&quot;) và lưu vào kho liên hệ bảo mật.
              </div>

              <input
                ref={pdfInputRef}
                type="file"
                accept=".pdf,application/pdf"
                multiple
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    void handlePdfFilesSelected(e.target.files);
                  }
                  e.target.value = '';
                }}
                className="hidden"
              />

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setPdfDragOver(true);
                }}
                onDragLeave={() => setPdfDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setPdfDragOver(false);
                  if (e.dataTransfer.files?.length > 0) {
                    void handlePdfFilesSelected(e.dataTransfer.files);
                  }
                }}
                onClick={() => pdfInputRef.current?.click()}
                className={`border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors ${
                  pdfDragOver
                    ? 'border-blue-600 bg-blue-50/70'
                    : 'border-slate-300 bg-slate-50/60 hover:border-blue-400 hover:bg-slate-50'
                }`}
              >
                {pdfUploading ? (
                  <div className="inline-flex items-center gap-2 text-xs font-medium text-blue-700">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Đang đọc văn bản từ các file PDF Bố cáo...
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Upload className="w-5 h-5 text-slate-400 mx-auto" />
                    <div className="text-xs font-semibold text-slate-800">
                      Kéo thả nhiều file PDF Bố cáo vào đây hoặc bấm để chọn tệp
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Hỗ trợ cả Bố cáo Đăng ký mới, Thay đổi nội dung và file PDF ảnh scan (tự dùng Vision AI OCR)
                    </div>
                  </div>
                )}
              </div>

              {pdfParsedItems.length > 0 && (
                <div className="space-y-2">
                  <div className="border border-slate-200 rounded-md divide-y divide-slate-200 max-h-60 overflow-y-auto">
                    {pdfParsedItems.map((item) => (
                      <div
                        key={item.id}
                        className="p-2.5 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-blue-800">
                              {item.raw.mst}
                            </span>
                            <span className="font-semibold text-slate-900 whitespace-normal break-words">
                              {item.raw.tenDoanhNghiep}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              [{DKKD_TAB_MAP[item.raw.tabId].shortLabel}]
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                            <span className="font-mono text-slate-400">{item.fileName}</span>
                            {item.raw.extractedPhone && (
                              <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                                <Phone className="w-3 h-3" />
                                {permissions.canViewPhone
                                  ? item.raw.extractedPhone
                                  : getMaskedPhonePlaceholder()}
                              </span>
                            )}
                            {item.raw.extractedEmail && (
                              <span className="text-blue-700 font-medium inline-flex items-center gap-1">
                                <Mail className="w-3 h-3" />
                                {permissions.canViewEmail
                                  ? item.raw.extractedEmail
                                  : getMaskedEmailPlaceholder()}
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setPdfParsedItems((prev) => prev.filter((x) => x.id !== item.id))
                          }
                          aria-label="Xóa file PDF khỏi hàng đợi"
                          className="p-1 text-slate-400 hover:text-red-700 self-end sm:self-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPdfParsedItems([])}
                      className="px-3 py-1.5 text-xs text-slate-600 hover:text-red-700 cursor-pointer"
                    >
                      Xóa danh sách PDF
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleCommitPdfQueue()}
                      className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Database className="w-3.5 h-3.5" />
                      Lưu {pdfParsedItems.length} bản ghi PDF & Đồng bộ DB
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Khu vực 3: Dải KPI 6 chỉ số quét ĐKKD */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 bg-white border border-slate-200 rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-200 overflow-hidden">
        {[
          {
            key: 'ALL' as StatusFilterKey,
            label: 'Tổng bố cáo quét được',
            value: kpi.total,
            tone: 'text-slate-900',
          },
          {
            key: 'CREATED_IN_DB' as StatusFilterKey,
            label: 'MST mới thêm vào DB',
            value: kpi.created,
            tone: 'text-emerald-700',
          },
          {
            key: 'UPDATED_IN_DB' as StatusFilterKey,
            label: 'MST đã cập nhật mới',
            value: kpi.updated,
            tone: 'text-blue-700',
          },
          {
            key: 'RISK_ONLY' as StatusFilterKey,
            label: 'Cảnh báo Vi phạm / Giải thể',
            value: kpi.risk,
            tone: 'text-red-700',
          },
          {
            key: 'PENDING' as StatusFilterKey,
            label: 'Đang chờ tra cứu',
            value: kpi.pending,
            tone: 'text-amber-700',
          },
          {
            key: 'ERROR' as StatusFilterKey,
            label: 'Lỗi đồng bộ',
            value: kpi.errors,
            tone: 'text-rose-700',
          },
        ].map((card) => {
          const active = statusFilter === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => setStatusFilter(card.key)}
              className={`p-3.5 text-left transition-colors cursor-pointer ${
                active ? 'bg-blue-50/70 ring-1 ring-inset ring-blue-500' : 'hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500 leading-tight">
                {card.label}
              </div>
              <div className={`mt-1 text-xl font-bold font-mono tabular-nums ${card.tone}`}>
                {card.value}
              </div>
            </button>
          );
        })}
      </section>

      {/* Dòng tóm tắt đợt quét gần nhất */}
      {scanLogs.length > 0 && (
        <div className="px-3.5 py-2 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
            <span className="font-sans font-semibold text-slate-700">Đợt quét gần nhất:</span>
            <span>
              {new Date(scanLogs[0].scannedAt).toLocaleString('vi-VN', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            <span>·</span>
            <span>Nguồn: {formatScanModeLabel(scanLogs[0].mode)}</span>
            <span>·</span>
            <span>{scanLogs[0].totalExtracted} bố cáo</span>
            <span>·</span>
            <span className="text-emerald-700">+{scanLogs[0].newMstCount} MST mới</span>
            <span>·</span>
            <span className="text-blue-700">{scanLogs[0].updatedMstCount} cập nhật</span>
            {Boolean(scanLogs[0].pdfContactsFound) && (
              <>
                <span>·</span>
                <span className="text-indigo-700">
                  {scanLogs[0].pdfContactsFound} liên hệ PDF
                </span>
              </>
            )}
          </div>
          <span className="text-slate-400">
            Lưu tối đa 50 đợt quét gần nhất trong IndexedDB
          </span>
        </div>
      )}

      {/* Khu vực 4: Thanh lọc đa chiều + Bảng kết quả Quét Bố cáo ĐKKD */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-3.5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={tabFilter}
              onChange={(e) => setTabFilter(e.target.value as DkkdTabId | 'ALL')}
              className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="ALL">Tất cả 7 TAB nguồn</option>
              {DKKD_TAB_LIST.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.shortLabel}
                </option>
              ))}
            </select>

            <select
              value={provinceFilter}
              onChange={(e) => setProvinceFilter(e.target.value)}
              className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md max-w-[200px]"
            >
              <option value="ALL">Tất cả Tỉnh / Thành phố</option>
              {provinceOptions.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilterKey)}
              className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="ALL">Mọi trạng thái DB</option>
              <option value="CREATED_IN_DB">Mới thêm vào DB</option>
              <option value="UPDATED_IN_DB">Đã cập nhật mới</option>
              <option value="SKIPPED_EXISTS">Đã có sẵn trong DB</option>
              <option value="RISK_ONLY">Chỉ Cảnh báo Vi phạm / Giải thể</option>
              <option value="PENDING">Đang chờ tra cứu</option>
              <option value="ERROR">Lỗi đồng bộ</option>
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm MST, tên DN, loại thông báo..."
                className="h-8 pl-8 pr-3 text-xs bg-white border border-slate-300 rounded-md w-56 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value) as 50 | 100)}
              className="h-8 px-2 text-xs bg-white border border-slate-300 rounded-md font-mono"
            >
              <option value={50}>50 dòng</option>
              <option value={100}>100 dòng</option>
            </select>

            <button
              type="button"
              disabled={filteredRecords.length === 0}
              onClick={handleExportDkkdExcel}
              title={
                permissions.canExportExcel
                  ? 'Xuất Excel danh sách Bố cáo ĐKKD đang lọc'
                  : 'Cần đăng nhập & có quyền Xuất Excel'
              }
              className={`h-8 px-3 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                permissions.canExportExcel
                  ? 'text-white bg-blue-700 hover:bg-blue-800'
                  : 'text-slate-700 bg-slate-100 border border-slate-300 hover:bg-slate-200'
              }`}
            >
              {permissions.canExportExcel ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              Xuất Excel danh sách quét
            </button>

            {records.length > 0 && !isBusy && (
              !confirmClearLog ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearLog(true)}
                  className="h-8 px-2.5 text-xs text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Xóa nhật ký
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={async () => {
                      await clearLogs();
                      setConfirmClearLog(false);
                    }}
                    className="h-8 px-2.5 font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer"
                  >
                    Xác nhận xóa
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearLog(false)}
                    className="h-8 px-2 text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Hủy
                  </button>
                </div>
              )
            )}
          </div>
        </div>

        {/* Bảng dữ liệu */}
        {loadingRecords ? (
          <div className="py-12 text-center text-xs text-slate-500 inline-flex items-center justify-center w-full gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
            Đang tải nhật ký Bố cáo ĐKKD từ trình duyệt...
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-14 px-4 text-center space-y-2">
            <Radar className="w-7 h-7 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-700">
              {records.length === 0
                ? 'Chưa có bố cáo ĐKKD nào được quét'
                : 'Không tìm thấy dòng bố cáo nào khớp với bộ lọc hiện tại'}
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {records.length === 0
                ? 'Chọn các TAB bên trên rồi bấm "Bắt đầu Quét & Cập nhật DB", hoặc mở chế độ Dự phòng (Copy/Paste / Kéo-thả PDF).'
                : 'Thử xóa từ khóa tìm kiếm hoặc chọn lại TAB nguồn / Trạng thái DB.'}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    <th className="px-3 py-2.5 whitespace-nowrap">Thời gian</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">TAB phát sinh</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">MST</th>
                    <th className="px-3 py-2.5 min-w-[210px]">Tên doanh nghiệp</th>
                    <th className="px-3 py-2.5 min-w-[165px]">Email & SĐT</th>
                    <th className="px-3 py-2.5 min-w-[180px]">Địa điểm & Địa chỉ</th>
                    <th className="px-3 py-2.5 min-w-[130px]">Loại thông báo</th>
                    <th className="px-3 py-2.5 min-w-[155px]">Tình trạng thuế GDT</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">Trạng thái DB</th>
                    <th className="px-3 py-2.5 whitespace-nowrap text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {paginatedRecords.map((r) => {
                    const tabMeta = DKKD_TAB_MAP[r.tabId];
                    const isRiskTab = tabMeta?.group === 'RISK';
                    const isChangeTab = tabMeta?.group === 'CHANGE';
                    const emailRec = internalEmails[r.mst];
                    const phoneRec = internalPhones[r.mst];

                    return (
                      <tr
                        key={r.id ?? `${r.mst}_${r.tabId}_${r.thoiGian}`}
                        className={`align-top transition-colors ${
                          isRiskTab
                            ? 'bg-red-50/35 hover:bg-red-50/60'
                            : 'bg-white hover:bg-slate-50/80'
                        }`}
                      >
                        <td className="px-3 py-2.5 font-mono tabular-nums text-[11px] text-slate-600 whitespace-nowrap">
                          {r.thoiGian}
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words">
                          <span
                            className={`text-[11px] font-semibold inline-flex items-center gap-1 ${
                              isRiskTab
                                ? 'text-red-700'
                                : isChangeTab
                                  ? 'text-amber-700'
                                  : 'text-blue-700'
                            }`}
                          >
                            {isRiskTab && <ShieldAlert className="w-3.5 h-3.5 shrink-0" />}
                            {tabMeta?.shortLabel || r.tabId}
                          </span>
                        </td>

                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onOpenDetailByMst(r.mst, r)}
                            className="font-mono font-semibold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
                          >
                            {r.mst}
                          </button>
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words">
                          <div className="font-semibold text-slate-900 leading-snug">
                            {r.taxTenChinhThuc || r.tenDoanhNghiep}
                          </div>
                          {r.taxTenChinhThuc &&
                            r.tenDoanhNghiep &&
                            r.taxTenChinhThuc.toLowerCase() !== r.tenDoanhNghiep.toLowerCase() && (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                ĐKKD: {r.tenDoanhNghiep}
                              </div>
                            )}
                          {r.taxNguoiDaiDien && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              ĐDPL: {r.taxNguoiDaiDien}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words space-y-1">
                          <div>
                            {!permissions.canViewEmail ? (
                              <button
                                type="button"
                                onClick={() => onLockedContactClick('Email')}
                                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-blue-700 font-mono cursor-pointer"
                              >
                                <Lock className="w-3 h-3 shrink-0" />
                                {getMaskedEmailPlaceholder()}
                              </button>
                            ) : emailRec?.email ? (
                              <div className="inline-flex items-center gap-1 text-[11px] text-slate-800 break-all">
                                <Mail className="w-3 h-3 text-blue-600 shrink-0" />
                                <span>{emailRec.email}</span>
                              </div>
                            ) : r.hasExtractedEmail ? (
                              <span className="text-[11px] text-indigo-700">
                                Có Email trên PDF
                              </span>
                            ) : (
                              <span className="text-[11px] text-slate-400">Chưa có Email</span>
                            )}
                          </div>

                          <div>
                            {!permissions.canViewPhone ? (
                              <button
                                type="button"
                                onClick={() => onLockedContactClick('Số điện thoại')}
                                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-blue-700 font-mono cursor-pointer"
                              >
                                <Lock className="w-3 h-3 shrink-0" />
                                {getMaskedPhonePlaceholder()}
                              </button>
                            ) : phoneRec?.phone ? (
                              <div className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-800 font-medium">
                                <Phone className="w-3 h-3 text-emerald-600 shrink-0" />
                                <span>{phoneRec.phone}</span>
                              </div>
                            ) : r.hasExtractedPhone ? (
                              <span className="text-[11px] text-indigo-700">
                                Có SĐT trên PDF
                              </span>
                            ) : (
                              <span className="text-[11px] text-slate-400">Chưa có SĐT</span>
                            )}
                          </div>

                          {r.pdfStatus === 'FETCHING' ? (
                            <div className="inline-flex items-center gap-1 text-[10px] text-blue-700">
                              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                              <span>Đang tải &amp; đọc PDF...</span>
                            </div>
                          ) : r.pdfStatus === 'EXTRACTED' &&
                            (r.pdfUsedVisionAi || r.pdfSource === 'public-search') ? (
                            <div className="text-[10px] text-slate-500 font-mono">
                              {r.pdfUsedVisionAi ? 'PDF · Vision AI OCR' : 'PDF công khai ĐKKD'}
                            </div>
                          ) : null}
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words text-slate-700 leading-snug">
                          {r.taxDiaChi ? (
                            <>
                              <div>{r.taxDiaChi}</div>
                              {r.diaDiem && (
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {r.diaDiem}
                                </div>
                              )}
                            </>
                          ) : (
                            <span>{r.diaDiem || '—'}</span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words text-slate-700">
                          {r.loaiThongBao || '—'}
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words">
                          {r.taxMucDoRuiRo ? (
                            <div className="space-y-0.5">
                              <div
                                className={`font-semibold text-[11px] ${
                                  r.taxMucDoRuiRo === 'HOAT_DONG'
                                    ? 'text-emerald-700'
                                    : r.taxMucDoRuiRo === 'RUI_RO_CAO'
                                      ? 'text-red-700'
                                      : r.taxMucDoRuiRo === 'TAM_NGUNG'
                                        ? 'text-amber-700'
                                        : 'text-slate-600'
                                }`}
                              >
                                {r.taxMucDoRuiRo === 'HOAT_DONG'
                                  ? 'Đang hoạt động'
                                  : r.taxMucDoRuiRo === 'RUI_RO_CAO'
                                    ? 'Rủi ro cao'
                                    : r.taxMucDoRuiRo === 'TAM_NGUNG'
                                      ? 'Tạm ngừng'
                                      : 'Chưa xác thực GDT'}
                              </div>
                              {r.taxTinhTrangGoc && (
                                <div className="text-[11px] text-slate-500 leading-snug">
                                  {r.taxTinhTrangGoc}
                                </div>
                              )}
                              {r.taxCoQuanThue && (
                                <div className="text-[11px] text-slate-400 leading-snug">
                                  {r.taxCoQuanThue}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">Chưa tra thuế</span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {r.syncStatus === 'CREATED_IN_DB' && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Mới thêm
                            </span>
                          )}
                          {r.syncStatus === 'UPDATED_IN_DB' && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700">
                              <RefreshCw className="w-3.5 h-3.5" />
                              Đã cập nhật
                            </span>
                          )}
                          {r.syncStatus === 'SKIPPED_EXISTS' && (
                            <span className="text-[11px] text-slate-500 font-medium">
                              Đã có trong DB
                            </span>
                          )}
                          {r.syncStatus === 'LOOKUP_RUNNING' && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-blue-700">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              Đang tra...
                            </span>
                          )}
                          {r.syncStatus === 'PENDING' && (
                            <span className="text-[11px] text-amber-700 font-medium">Chờ tra</span>
                          )}
                          {r.syncStatus === 'ERROR' && (
                            <div className="text-[11px] text-red-700 max-w-[140px] whitespace-normal break-words">
                              <span className="inline-flex items-center gap-1 font-semibold">
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                Lỗi
                              </span>
                              {r.errorMessage && (
                                <div className="text-[10px] text-red-600 mt-0.5">
                                  {r.errorMessage}
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            {r.detailUrl && (
                              <a
                                href={r.detailUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                title="Mở bố cáo gốc trên cổng ĐKKD"
                                className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}

                            {Boolean(r.mst) && (
                              <button
                                type="button"
                                disabled={singlePdfBusyId === r.id || isBusy}
                                onClick={() => void readSinglePdf(r)}
                                title="Tự động tra MST công khai trên dichvuthongtin.dkkd.gov.vn để tải PDF mới nhất & trích SĐT/Email"
                                className="px-2 py-1 text-[11px] font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                              >
                                {singlePdfBusyId === r.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <FileText className="w-3 h-3" />
                                )}
                                PDF
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void retryAnnouncements([r])}
                              title="Tra cứu thuế & đồng bộ lại bản ghi này"
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-50 cursor-pointer"
                            >
                              <RotateCw className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 font-mono tabular-nums">
              <span>
                Hiển thị {(currentPage - 1) * pageSize + 1}–
                {Math.min(currentPage * pageSize, filteredRecords.length)} / {filteredRecords.length}{' '}
                bố cáo
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
                >
                  ‹ Trước
                </button>
                <span>
                  Trang {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
                >
                  Sau ›
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
