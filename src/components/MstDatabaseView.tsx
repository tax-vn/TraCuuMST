import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Database,
  Download,
  ExternalLink,
  Loader2,
  Lock,
  Mail,
  Pause,
  Phone,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import {
  DKKD_TAB_MAP,
  type AppSettings,
  type CompanyEmailRecord,
  type CompanyPhoneRecord,
  type EffectivePermissions,
  type LookupProgress,
  type RiskLevel,
} from '../types';
import { bulkMergeCachedResults, saveCachedResult, type MstCacheRecord } from '../services/db';
import {
  deleteMstCacheRecords,
  listAllMstCacheRecords,
} from '../services/dkkdRepository';
import {
  backfillLocalCacheToPublicDirectory,
  deletePublicMstRecords,
  getPublicMstRecord,
  pullPublicMstDirectory,
  saveCloudCachedMst,
} from '../services/cloudSyncService';
import { fetchTaxLookup } from '../services/taxApiClient';
import {
  isD1HitStale,
  lookupMstFromD1,
  mergeFreshResultWithD1Fallback,
  queueBusinessSyncToD1,
  taxResultToD1SyncRow,
} from '../services/d1DirectoryService';
import { LookupQueueEngine } from '../services/lookupQueue';
import { validateAndNormalizeMst } from '../utils/mstValidator';
import {
  getMaskedEmailPlaceholder,
  getMaskedPhonePlaceholder,
} from '../utils/contactMasker';

interface MstDatabaseViewProps {
  settings: AppSettings;
  permissions: EffectivePermissions;
  userId?: string;
  refreshToken: number;
  internalEmails: Record<string, CompanyEmailRecord>;
  internalPhones: Record<string, CompanyPhoneRecord>;
  onRequestLoadContacts: (msts: string[]) => void;
  onLockedContactClick: (fieldLabel: 'Email' | 'Số điện thoại') => void;
  onRequestSignIn: () => void;
  onOpenDetailFromCache: (record: MstCacheRecord) => void;
  onNotify: (type: 'ok' | 'err' | 'info', text: string) => void;
}

type DateRangeFilter = 'ALL' | 'TODAY' | '7D' | '30D';
type TaxStatusFilter = 'ALL' | RiskLevel;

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

function extractProvinceLabel(record: MstCacheRecord): string {
  if (record.dkkdDiaDiem && record.dkkdDiaDiem.trim()) {
    return record.dkkdDiaDiem.trim();
  }
  const addr = (record.data?.diaChi || '').trim();
  if (!addr) return '';
  const parts = addr
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  let last = parts[parts.length - 1];
  if (/^(việt nam|vietnam|vn)$/i.test(last) && parts.length >= 2) {
    last = parts[parts.length - 2];
  }
  return last;
}

function splitMainIndustry(raw?: string): { code: string; name: string } | null {
  const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const m = cleaned.match(/^(\d{4,5})\s*[-–:]\s*(.+)$/);
  if (m) {
    return { code: m[1], name: m[2].trim() };
  }
  return { code: '', name: cleaned };
}

export const MstDatabaseView: React.FC<MstDatabaseViewProps> = ({
  settings,
  permissions,
  userId,
  refreshToken,
  internalEmails,
  internalPhones,
  onRequestLoadContacts,
  onLockedContactClick,
  onRequestSignIn,
  onOpenDetailFromCache,
  onNotify,
}) => {
  const [records, setRecords] = useState<MstCacheRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  // Bộ lọc
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<TaxStatusFilter>('ALL');
  const [provinceFilter, setProvinceFilter] = useState<string>('ALL');
  const [dateFilter, setDateFilter] = useState<DateRangeFilter>('ALL');
  const [riskOnly, setRiskOnly] = useState<boolean>(false);
  const [pageSize, setPageSize] = useState<50 | 100>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Chọn nhiều để tra lại / xóa
  const [selectedMsts, setSelectedMsts] = useState<Set<string>>(new Set());
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState<boolean>(false);

  // Hàng đợi tra lại MST đã chọn
  const queueRef = useRef<LookupQueueEngine>(new LookupQueueEngine());
  const [progress, setProgress] = useState<LookupProgress>(INITIAL_PROGRESS);

  // Tìm trực tiếp 1 MST từ Kho DB đám mây / API thật nếu chưa có trong trang cục bộ
  const [directSearching, setDirectSearching] = useState<boolean>(false);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const localList = await listAllMstCacheRecords();
      setRecords(localList);

      // 1. Tải đầy đủ dữ liệu thật từ Kho DB MST dùng chung (/publicMstDirectory — phân trang con trỏ, không giới hạn 100)
      const publicEntries = await pullPublicMstDirectory(2000);
      if (publicEntries.length > 0) {
        const mergedCount = await bulkMergeCachedResults(publicEntries);
        if (mergedCount > 0) {
          const refreshed = await listAllMstCacheRecords();
          setRecords(refreshed);
        }
      }

      // 2. Nếu đã đăng nhập: tự đối chiếu và đẩy bù mọi MST thật còn thiếu/mới hơn từ máy lên Kho DB dùng chung
      // để tài khoản chưa đăng nhập & thiết bị khác luôn thấy đúng cùng số liệu
      if (userId && localList.length > 0) {
        void backfillLocalCacheToPublicDirectory(userId, localList, publicEntries).catch(() => {});
      }
    } catch {
      onNotify('err', 'Không thể đọc Kho Cơ sở dữ liệu MST.');
    } finally {
      setLoading(false);
    }
  }, [onNotify, userId]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords, refreshToken]);

  const handleDirectLookupFromSearch = async () => {
    const raw = searchQuery.trim();
    if (!raw || directSearching) return;
    const v = validateAndNormalizeMst(raw, settings.suggestLeadingZero);
    if (!v.canLookup || !v.mstChuan) {
      onNotify('err', v.message || 'Chuỗi nhập chưa đúng định dạng MST 10/13 số hoặc CCCD 12 số.');
      return;
    }

    setDirectSearching(true);
    try {
      // 1. Thử tìm siêu tốc trên Kho Cloudflare D1 (586K+ doanh nghiệp — 1 row read ~30ms)
      let res = null;
      let usedFreshD1Hit = false;
      let staleD1Fallback = null;
      const d1Hit = await lookupMstFromD1(v.mstChuan, settings).catch(() => null);
      if (d1Hit) {
        if (!isD1HitStale(d1Hit, settings)) {
          res = d1Hit.result;
          usedFreshD1Hit = true;
        } else {
          staleD1Fallback = d1Hit;
        }
      }
      // 2. Nếu D1 chưa gắn hoặc chưa có -> tìm trên Kho DB MST dùng chung trên Firestore
      if (!res && !staleD1Fallback) {
        res = await getPublicMstRecord(v.mstChuan, settings.provider, 30);
      }
      // 3. Nếu chưa có hoặc bản ghi D1 đã quá hạn làm mới -> tra trực tiếp API thật và cập nhật ngược vào D1
      if (!res) {
        try {
          const fresh = await fetchTaxLookup({
            mst: v.mstChuan,
            provider: settings.provider,
            entityType: v.entityType,
            settings,
          });
          res = staleD1Fallback && fresh.ok && fresh.found
            ? mergeFreshResultWithD1Fallback(fresh, staleD1Fallback)
            : fresh;
        } catch (liveErr) {
          if (staleD1Fallback) {
            res = staleD1Fallback.result;
            usedFreshD1Hit = true;
          } else {
            throw liveErr;
          }
        }
      }

      if (res && res.ok) {
        await saveCachedResult(v.mstChuan, res).catch(() => {});
        if (!usedFreshD1Hit && res.found) {
          queueBusinessSyncToD1(taxResultToD1SyncRow(res), settings);
        }
        if (userId) {
          void saveCloudCachedMst(userId, v.mstChuan, res).catch(() => {});
        }
        const refreshed = await listAllMstCacheRecords();
        setRecords(refreshed);
        if (res.found) {
          onNotify('ok', `Đã tìm thấy thông tin thật cho MST ${v.mstChuan} và cập nhật vào Kho DB.`);
        } else {
          onNotify('info', `Không tìm thấy thông tin đăng ký cho MST ${v.mstChuan} trên cổng dữ liệu thuế.`);
        }
      }
    } catch (err) {
      onNotify(
        'err',
        err instanceof Error ? err.message : 'Không thể tra cứu MST này. Vui lòng thử lại.',
      );
    } finally {
      setDirectSearching(false);
    }
  };

  // Nạp danh bạ Email & SĐT bảo mật cho các MST trong Kho DB
  useEffect(() => {
    if (records.length === 0) return;
    const msts = records.map((r) => r.mst).filter(Boolean);
    onRequestLoadContacts(msts);
  }, [records, onRequestLoadContacts]);

  // KPI tổng quan Kho DB
  const kpi = useMemo(() => {
    let active = 0;
    let dkkdRisk = 0;
    let taxRisk = 0;
    let fromDkkd = 0;

    for (const r of records) {
      if (r.data?.mucDoRuiRo === 'HOAT_DONG') active += 1;
      if (r.data?.mucDoRuiRo === 'RUI_RO_CAO') taxRisk += 1;
      if (r.dkkdRiskFlag) dkkdRisk += 1;
      if (r.updatedSource === 'DKKD_SCAN') fromDkkd += 1;
    }

    return {
      total: records.length,
      active,
      dkkdRisk,
      taxRisk,
      fromDkkd,
    };
  }, [records]);

  const provinceOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) {
      const p = extractProvinceLabel(r);
      if (p) set.add(p);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    return records.filter((r) => {
      if (permissions.isPrimaryAdmin && riskOnly && !r.dkkdRiskFlag) return false;
      if (statusFilter !== 'ALL' && r.data?.mucDoRuiRo !== statusFilter) return false;
      if (provinceFilter !== 'ALL' && extractProvinceLabel(r) !== provinceFilter) return false;

      if (dateFilter !== 'ALL') {
        const ts = new Date(r.fetchedAt || 0).getTime();
        if (dateFilter === 'TODAY' && ts < startOfToday.getTime()) return false;
        if (dateFilter === '7D' && now - ts > 7 * 24 * 60 * 60 * 1000) return false;
        if (dateFilter === '30D' && now - ts > 30 * 24 * 60 * 60 * 1000) return false;
      }

      if (q) {
        const hay = `${r.mst} ${r.data?.tenChinhThuc || ''} ${r.data?.diaChi || ''} ${r.data?.nguoiDaiDien || ''} ${r.data?.coQuanThue || ''} ${r.data?.nganhNgheChinh || ''} ${r.dkkdLoaiThongBao || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, permissions.isPrimaryAdmin, riskOnly, statusFilter, provinceFilter, dateFilter, searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [riskOnly, statusFilter, provinceFilter, dateFilter, searchQuery, pageSize]);

  useEffect(() => {
    if (!permissions.isPrimaryAdmin && riskOnly) {
      setRiskOnly(false);
    }
  }, [permissions.isPrimaryAdmin, riskOnly]);

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const paginatedRecords = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredRecords.slice(start, start + pageSize);
  }, [filteredRecords, currentPage, pageSize]);

  const allOnPageSelected =
    paginatedRecords.length > 0 &&
    paginatedRecords.every((r) => selectedMsts.has(r.mst));

  const toggleSelectAllOnPage = () => {
    setSelectedMsts((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        paginatedRecords.forEach((r) => next.delete(r.mst));
      } else {
        paginatedRecords.forEach((r) => next.add(r.mst));
      }
      return next;
    });
  };

  const toggleSelectOne = (mst: string) => {
    setSelectedMsts((prev) => {
      const next = new Set(prev);
      if (next.has(mst)) next.delete(mst);
      else next.add(mst);
      return next;
    });
  };

  // Tra lại các MST đã chọn (bỏ qua Cache, tự cập nhật IndexedDB & Cloud Firebase)
  const handleRefreshSelectedMsts = async () => {
    if (queueRef.current.isRunning() || selectedMsts.size === 0) return;
    const tasks = Array.from(selectedMsts).map((mst) => ({
      lookupKey: mst,
      mstChuan: mst,
      entityType: (mst.length === 12 ? 'cn' : 'dn') as 'dn' | 'cn',
    }));

    await queueRef.current.run({
      tasks,
      settings,
      bypassCache: true,
      cloudUserId: userId,
      callbacks: {
        onTaskStart: () => {},
        onTaskSuccess: () => {},
        onTaskError: () => {},
        onProgress: (p) => setProgress(p),
        onComplete: (stoppedByUser) => {
          void loadRecords();
          onNotify(
            stoppedByUser ? 'info' : 'ok',
            stoppedByUser
              ? 'Đã dừng tra lại MST trong Kho DB.'
              : `Hoàn tất tra mới & cập nhật ${tasks.length} MST đã chọn.`,
          );
        },
      },
    });
  };

  const handleDeleteSelected = async () => {
    const list = Array.from(selectedMsts);
    if (list.length === 0) return;
    await deleteMstCacheRecords(list);
    if (permissions.isPrimaryAdmin) {
      await deletePublicMstRecords(list).catch(() => 0);
    }
    setSelectedMsts(new Set());
    setConfirmDeleteSelected(false);
    await loadRecords();
    onNotify('ok', `Đã xóa ${list.length} bản ghi khỏi Kho Cơ sở dữ liệu MST.`);
  };

  // Xuất Excel toàn bộ Kho DB (ép kiểu Text '@' giữ số 0 đầu + tuân thủ RBAC)
  const handleExportDatabaseExcel = () => {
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
      onNotify('info', 'Kho DB hiện chưa có bản ghi nào khớp điều kiện để xuất.');
      return;
    }

    const showDkkdCols = permissions.isPrimaryAdmin;
    const headers = [
      'STT',
      'Mã số thuế',
      'Tên chính thức',
      'Người đại diện pháp luật',
      'Địa chỉ trụ sở',
      'Cơ quan thuế quản lý',
      'Ngày đăng ký',
      'Tình trạng thuế GDT',
      'Mức độ rủi ro',
      'Nguồn cập nhật',
      ...(showDkkdCols
        ? [
            'TAB ĐKKD gần nhất',
            'Loại thông báo ĐKKD',
            'Thời gian bố cáo ĐKKD',
            'Cảnh báo Vi phạm / Giải thể',
          ]
        : []),
      'Mã ngành chính',
      ...(permissions.canViewEmail ? ['Email doanh nghiệp'] : []),
      ...(permissions.canViewPhone ? ['Số điện thoại'] : []),
      'Cập nhật gần nhất',
    ];

    const rowsData = filteredRecords.map((r, idx) => {
      const emailRec = internalEmails[r.mst];
      const phoneRec = internalPhones[r.mst];
      const baseRow: (string | number)[] = [
        idx + 1,
        r.mst,
        r.data?.tenChinhThuc || '',
        r.data?.nguoiDaiDien || '',
        r.data?.diaChi || '',
        r.data?.coQuanThue || '',
        r.data?.ngayDangKy || '',
        r.data?.tinhTrangGoc || '',
        r.data?.mucDoRuiRo || '',
        showDkkdCols && r.updatedSource === 'DKKD_SCAN'
          ? 'Quét ĐKKD'
          : showDkkdCols
            ? 'Tra cứu thủ công'
            : r.source || 'Tra cứu',
        ...(showDkkdCols
          ? [
              r.dkkdTab ? DKKD_TAB_MAP[r.dkkdTab]?.label || r.dkkdTab : '',
              r.dkkdLoaiThongBao || '',
              r.dkkdThoiGianPhatSinh || '',
              r.dkkdRiskFlag ? 'CÓ CẢNH BÁO' : '',
            ]
          : []),
        r.data?.nganhNgheChinh || '',
      ];

      if (permissions.canViewEmail) {
        baseRow.push(emailRec?.email || '');
      }
      if (permissions.canViewPhone) {
        baseRow.push(phoneRec?.phone || '');
      }
      baseRow.push(
        r.fetchedAt
          ? new Date(r.fetchedAt).toLocaleString('vi-VN', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '',
      );
      return baseRow;
    });

    const ws = XLSX.utils.aoa_to_sheet([headers, ...rowsData]);
    const phoneColIdx = headers.indexOf('Số điện thoại');

    for (let r = 1; r <= rowsData.length; r++) {
      const mstRef = XLSX.utils.encode_cell({ r, c: 1 });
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
      { wch: 16 },
      { wch: 38 },
      { wch: 24 },
      { wch: 44 },
      { wch: 28 },
      { wch: 14 },
      { wch: 30 },
      { wch: 16 },
      { wch: 18 },
      ...(showDkkdCols ? [{ wch: 22 }, { wch: 24 }, { wch: 22 }, { wch: 18 }] : []),
      { wch: 36 },
      ...(permissions.canViewEmail ? [{ wch: 26 }] : []),
      ...(permissions.canViewPhone ? [{ wch: 18 }] : []),
      { wch: 18 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Kho_DB_MST');
    const fileName = `TraCuuMST_KhoDB_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, fileName);
    onNotify('ok', `Đã xuất ${filteredRecords.length} bản ghi từ Kho DB MST ra "${fileName}".`);
  };

  const progressPct =
    progress.totalUnique > 0
      ? Math.round((progress.processedUnique / progress.totalUnique) * 100)
      : 0;

  return (
    <div className="space-y-4">
      {/* Dải KPI Kho Cơ sở dữ liệu MST */}
      <section
        className={`grid grid-cols-2 ${
          permissions.isPrimaryAdmin ? 'sm:grid-cols-5' : 'sm:grid-cols-3'
        } bg-white border border-slate-200 rounded-lg divide-x divide-y sm:divide-y-0 divide-slate-200 overflow-hidden`}
      >
        <div className="p-3 sm:p-3.5 min-w-0">
          <div className="text-[11px] font-medium text-slate-500 truncate">Tổng MST trong Kho DB</div>
          <div className="mt-1 text-lg sm:text-xl font-bold font-mono tabular-nums text-slate-900">
            {kpi.total}
          </div>
        </div>
        <div className="p-3 sm:p-3.5 min-w-0">
          <div className="text-[11px] font-medium text-slate-500 truncate">Đang hoạt động</div>
          <div className="mt-1 text-lg sm:text-xl font-bold font-mono tabular-nums text-emerald-700">
            {kpi.active}
          </div>
        </div>
        {permissions.isPrimaryAdmin && (
          <div className="p-3 sm:p-3.5 min-w-0">
            <div className="text-[11px] font-medium text-slate-500 truncate">
              Cảnh báo ĐKKD (Vi phạm / Giải thể)
            </div>
            <div className="mt-1 text-lg sm:text-xl font-bold font-mono tabular-nums text-red-700">
              {kpi.dkkdRisk}
            </div>
          </div>
        )}
        <div className="p-3 sm:p-3.5 min-w-0">
          <div className="text-[11px] font-medium text-slate-500 truncate">Rủi ro cao (GDT)</div>
          <div className="mt-1 text-lg sm:text-xl font-bold font-mono tabular-nums text-rose-700">
            {kpi.taxRisk}
          </div>
        </div>
        {permissions.isPrimaryAdmin && (
          <div className="p-3 sm:p-3.5 min-w-0 col-span-2 sm:col-span-1">
            <div className="text-[11px] font-medium text-slate-500 truncate">Cập nhật từ Quét ĐKKD</div>
            <div className="mt-1 text-lg sm:text-xl font-bold font-mono tabular-nums text-blue-700">
              {kpi.fromDkkd}
            </div>
          </div>
        )}
      </section>

      {/* Thanh bộ lọc, thao tác hàng loạt và tiến trình */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-3.5 sm:p-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
                <Database className="w-4 h-4 text-blue-700 shrink-0" />
                <span>Kho Cơ sở dữ liệu MST (IndexedDB & Đồng bộ Cloud)</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                {permissions.isPrimaryAdmin
                  ? 'Tra cứu tức thì toàn bộ MST đã tích lũy từ các đợt tra cứu hàng loạt và quét Bố cáo ĐKKD. Bấm vào MST để xem chi tiết hoặc cập nhật Email/SĐT nội bộ.'
                  : 'Tra cứu tức thì toàn bộ MST đã tích lũy từ các đợt tra cứu hàng loạt. Bấm vào MST để xem chi tiết hoặc cập nhật Email/SĐT nội bộ.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={loading || progress.running}
                onClick={() => void loadRecords()}
                className="h-10 sm:h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Làm mới
              </button>

              <button
                type="button"
                disabled={filteredRecords.length === 0}
                onClick={handleExportDatabaseExcel}
                title={
                  permissions.canExportExcel
                    ? 'Xuất toàn bộ danh sách Kho DB đang lọc ra Excel'
                    : 'Cần đăng nhập & có quyền Xuất Excel'
                }
                className={`flex-1 sm:flex-none h-10 sm:h-8 px-3 text-xs font-semibold rounded-md inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                  permissions.canExportExcel
                    ? 'text-white bg-blue-700 hover:bg-blue-800'
                    : 'text-slate-700 bg-slate-100 border border-slate-300 hover:bg-slate-200'
                }`}
              >
                {permissions.canExportExcel ? (
                  <Download className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>Xuất Excel toàn bộ Kho DB</span>
              </button>
            </div>
          </div>

          {/* Hàng lọc đa chiều */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
            <div className="relative w-full sm:flex-1 sm:min-w-[220px] sm:max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm MST, tên công ty, địa chỉ, mã ngành chính..."
                className="w-full h-10 sm:h-8 pl-8 pr-3 text-sm sm:text-xs bg-white border border-slate-300 rounded-md placeholder:text-xs focus:outline-none focus:border-blue-600"
              />
            </div>

            <div className="grid grid-cols-2 sm:contents gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as TaxStatusFilter)}
                className="w-full sm:w-auto h-10 sm:h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="ALL">Mọi tình trạng thuế</option>
                <option value="HOAT_DONG">Đang hoạt động</option>
                <option value="RUI_RO_CAO">Rủi ro cao</option>
                <option value="TAM_NGUNG">Tạm ngừng</option>
                <option value="CHUA_XAC_THUC">Chưa xác thực GDT</option>
              </select>

              <select
                value={provinceFilter}
                onChange={(e) => setProvinceFilter(e.target.value)}
                className="w-full sm:w-auto h-10 sm:h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md sm:max-w-[190px]"
              >
                <option value="ALL">Tất cả Tỉnh / Thành phố</option>
                {provinceOptions.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <select
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value as DateRangeFilter)}
                className="w-full sm:w-auto h-10 sm:h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="ALL">Mọi ngày cập nhật</option>
                <option value="TODAY">Cập nhật hôm nay</option>
                <option value="7D">7 ngày gần đây</option>
                <option value="30D">30 ngày gần đây</option>
              </select>

              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value) as 50 | 100)}
                className="w-full sm:w-auto h-10 sm:h-8 px-2 text-xs bg-white border border-slate-300 rounded-md font-mono sm:ml-auto"
              >
                <option value={50}>50 dòng</option>
                <option value={100}>100 dòng</option>
              </select>
            </div>

            {permissions.isPrimaryAdmin && (
              <label className="inline-flex items-center gap-1.5 text-xs text-red-800 font-medium px-2.5 min-h-[38px] sm:min-h-0 sm:h-8 bg-red-50/70 border border-red-200 rounded-md cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={riskOnly}
                  onChange={(e) => setRiskOnly(e.target.checked)}
                  className="rounded border-red-300 text-red-700"
                />
                Chỉ hiện cảnh báo Vi phạm / Giải thể
              </label>
            )}
          </div>

          {/* Thanh thao tác cho các dòng đã chọn */}
          {(selectedMsts.size > 0 || progress.running) && (
            <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-800 font-mono tabular-nums">
                  Đã chọn {selectedMsts.size} MST
                </span>

                {!progress.running ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleRefreshSelectedMsts()}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Tra lại MST đã chọn ({selectedMsts.size})
                    </button>

                    {!confirmDeleteSelected ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteSelected(true)}
                        className="px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Xóa đã chọn
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDeleteSelected()}
                          className="px-2.5 py-1 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded cursor-pointer"
                        >
                          Xác nhận xóa
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSelected(false)}
                          className="px-2 py-1 text-xs text-slate-600 cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedMsts(new Set())}
                      className="text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Bỏ chọn
                    </button>
                  </>
                ) : (
                  <>
                    {progress.paused ? (
                      <button
                        type="button"
                        onClick={() => {
                          queueRef.current.resume();
                          setProgress((p) => ({ ...p, paused: false }));
                        }}
                        className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-md inline-flex items-center gap-1 cursor-pointer"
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
                        className="px-3 py-1.5 text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 rounded-md inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Pause className="w-3.5 h-3.5" />
                        Tạm dừng
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => queueRef.current.stop()}
                      className="px-3 py-1.5 text-xs font-semibold text-red-700 bg-white border border-red-200 rounded-md inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Dừng
                    </button>
                    <span className="font-mono tabular-nums text-slate-600 inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700" />
                      Đang tra mới: {progress.processedUnique}/{progress.totalUnique} ({progressPct}%)
                      {progress.currentMst ? ` · ${progress.currentMst}` : ''}
                    </span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bảng Kho DB MST */}
        {loading ? (
          <div className="py-12 text-center text-xs text-slate-500 inline-flex items-center justify-center w-full gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
            Đang tải Kho Cơ sở dữ liệu MST...
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-14 px-4 text-center space-y-2">
            <Database className="w-7 h-7 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-700">
              {records.length === 0
                ? 'Kho Cơ sở dữ liệu MST đang trống'
                : 'Không có bản ghi MST nào khớp bộ lọc hiện tại'}
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {records.length === 0
                ? permissions.isPrimaryAdmin
                  ? 'Khi bạn tra cứu MST hàng loạt hoặc chạy Quét Bố cáo ĐKKD, mọi doanh nghiệp sẽ tự động được chuẩn hóa và lưu tập trung tại đây.'
                  : 'Khi bạn tra cứu MST, mọi doanh nghiệp thật sẽ tự động được chuẩn hóa và lưu tập trung tại đây.'
                : 'Thử xóa từ khóa tìm kiếm, điều chỉnh bộ lọc hoặc tra cứu trực tiếp mã số thuế này.'}
            </p>
            {searchQuery.trim() && /^[0-9\-\s]{9,15}$/.test(searchQuery.trim()) && (
              <div className="pt-2">
                <button
                  type="button"
                  disabled={directSearching}
                  onClick={() => void handleDirectLookupFromSearch()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {directSearching ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Search className="w-3.5 h-3.5" />
                  )}
                  Tra cứu dữ liệu thật cho MST &ldquo;{searchQuery.trim()}&rdquo;
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Giao diện thẻ gọn trên Mobile (< md) */}
            <div className="md:hidden">
              <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none min-h-[32px]">
                  <input
                    type="checkbox"
                    checked={allOnPageSelected}
                    onChange={toggleSelectAllOnPage}
                    className="w-4 h-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>Chọn tất cả trang này ({paginatedRecords.length})</span>
                </label>
                <span className="font-mono tabular-nums text-[11px] text-slate-500">
                  {filteredRecords.length} MST
                </span>
              </div>

              <div className="divide-y divide-slate-200">
                {paginatedRecords.map((r) => {
                  const checked = selectedMsts.has(r.mst);
                  const emailRec = internalEmails[r.mst];
                  const phoneRec = internalPhones[r.mst];
                  const mainIndustry = splitMainIndustry(r.data?.nganhNgheChinh);

                  return (
                    <div
                      key={r.mst}
                      className={`p-3.5 space-y-2 text-xs ${
                        permissions.isPrimaryAdmin && r.dkkdRiskFlag ? 'bg-red-50/35' : 'bg-white'
                      }`}
                    >
                      {/* Hàng 1: Checkbox + MST + Tình trạng thuế */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectOne(r.mst)}
                            aria-label={`Chọn MST ${r.mst}`}
                            className="w-4 h-4 rounded border-slate-300 text-blue-700 shrink-0"
                          />
                          <button
                            type="button"
                            onClick={() => onOpenDetailFromCache(r)}
                            className="text-sm font-mono font-bold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
                          >
                            {r.mst}
                          </button>
                        </div>

                        <span
                          className={`text-[11px] font-semibold shrink-0 ${
                            r.data?.mucDoRuiRo === 'HOAT_DONG'
                              ? 'text-emerald-700'
                              : r.data?.mucDoRuiRo === 'RUI_RO_CAO'
                                ? 'text-red-700'
                                : r.data?.mucDoRuiRo === 'TAM_NGUNG'
                                  ? 'text-amber-700'
                                  : 'text-slate-600'
                          }`}
                        >
                          {r.data?.mucDoRuiRo === 'HOAT_DONG'
                            ? 'Đang hoạt động'
                            : r.data?.mucDoRuiRo === 'RUI_RO_CAO'
                              ? 'Rủi ro cao'
                              : r.data?.mucDoRuiRo === 'TAM_NGUNG'
                                ? 'Tạm ngừng'
                                : 'Chưa xác thực'}
                        </span>
                      </div>

                      {/* Tên doanh nghiệp & ĐDPL */}
                      <div>
                        <button
                          type="button"
                          onClick={() => onOpenDetailFromCache(r)}
                          className="text-left font-semibold text-[13px] text-slate-900 leading-snug break-words cursor-pointer"
                        >
                          {r.data?.tenChinhThuc || '—'}
                        </button>
                        {(r.data?.nguoiDaiDien || r.data?.ngayDangKy) && (
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500 mt-0.5">
                            {r.data?.nguoiDaiDien && <span>ĐDPL: {r.data.nguoiDaiDien}</span>}
                            {r.data?.ngayDangKy && (
                              <span className="font-mono">ĐK: {r.data.ngayDangKy}</span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Mã ngành chính */}
                      {mainIndustry && (
                        <div className="text-[11px] leading-snug text-slate-700 bg-slate-50 border border-slate-200/80 rounded px-2.5 py-1.5">
                          <span className="text-slate-400 mr-1">Ngành chính:</span>
                          {mainIndustry.code && (
                            <span className="font-mono font-semibold tabular-nums text-blue-800 mr-1.5">
                              {mainIndustry.code}
                            </span>
                          )}
                          <span>{mainIndustry.name}</span>
                        </div>
                      )}

                      {/* Email & SĐT tuân thủ RBAC */}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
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
                          ) : (
                            <button
                              type="button"
                              onClick={() => onOpenDetailFromCache(r)}
                              className="text-[11px] text-slate-400 hover:text-blue-700 cursor-pointer"
                            >
                              + Thêm email
                            </button>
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
                          ) : (
                            <button
                              type="button"
                              onClick={() => onOpenDetailFromCache(r)}
                              className="text-[11px] text-slate-400 hover:text-blue-700 cursor-pointer"
                            >
                              + Thêm SĐT
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Địa chỉ & Cơ quan thuế */}
                      {(r.data?.diaChi || r.dkkdDiaDiem || r.data?.coQuanThue) && (
                        <div className="text-[11px] text-slate-600 leading-snug break-words space-y-0.5">
                          <div>{r.data?.diaChi || r.dkkdDiaDiem}</div>
                          {r.data?.coQuanThue && (
                            <div className="text-slate-500">{r.data.coQuanThue}</div>
                          )}
                        </div>
                      )}

                      {/* Chân thẻ: Nguồn + Thời gian cập nhật */}
                      <div className="pt-1.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`font-semibold ${
                              permissions.isPrimaryAdmin && r.updatedSource === 'DKKD_SCAN'
                                ? 'text-blue-700'
                                : 'text-slate-600'
                            }`}
                          >
                            {permissions.isPrimaryAdmin && r.updatedSource === 'DKKD_SCAN'
                              ? 'Quét ĐKKD'
                              : r.source}
                          </span>
                          {permissions.isPrimaryAdmin && r.dkkdTab && (
                            <span className={r.dkkdRiskFlag ? 'text-red-700 font-medium' : ''}>
                              · {DKKD_TAB_MAP[r.dkkdTab]?.shortLabel || r.dkkdTab}
                            </span>
                          )}
                        </div>
                        <span className="font-mono tabular-nums text-[10px] text-slate-400 shrink-0">
                          {r.fetchedAt
                            ? new Date(r.fetchedAt).toLocaleString('vi-VN', {
                                day: '2-digit',
                                month: '2-digit',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : '—'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Bảng Desktop (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    <th className="px-3 py-2.5 w-9">
                      <input
                        type="checkbox"
                        checked={allOnPageSelected}
                        onChange={toggleSelectAllOnPage}
                        aria-label="Chọn tất cả MST trang này"
                        className="rounded border-slate-300 text-blue-700"
                      />
                    </th>
                    <th className="px-3 py-2.5 whitespace-nowrap">MST</th>
                    <th className="px-3 py-2.5 min-w-[220px]">Tên doanh nghiệp & ĐDPL</th>
                    <th className="px-3 py-2.5 min-w-[165px]">Email & SĐT</th>
                    <th className="px-3 py-2.5 min-w-[200px]">Địa chỉ & Cơ quan thuế</th>
                    <th className="px-3 py-2.5 min-w-[155px]">Tình trạng thuế GDT</th>
                    <th className="px-3 py-2.5 min-w-[170px]">
                      {permissions.isPrimaryAdmin ? 'Nguồn & Bố cáo ĐKKD' : 'Nguồn dữ liệu'}
                    </th>
                    <th className="px-3 py-2.5 min-w-[200px]">Mã ngành chính</th>
                    <th className="px-3 py-2.5 whitespace-nowrap text-right">Cập nhật</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {paginatedRecords.map((r) => {
                    const checked = selectedMsts.has(r.mst);
                    const emailRec = internalEmails[r.mst];
                    const phoneRec = internalPhones[r.mst];
                    const mainIndustry = splitMainIndustry(r.data?.nganhNgheChinh);

                    return (
                      <tr
                        key={r.mst}
                        className={`align-top transition-colors ${
                          permissions.isPrimaryAdmin && r.dkkdRiskFlag
                            ? 'bg-red-50/35 hover:bg-red-50/60'
                            : 'bg-white hover:bg-slate-50/80'
                        }`}
                      >
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectOne(r.mst)}
                            aria-label={`Chọn MST ${r.mst}`}
                            className="rounded border-slate-300 text-blue-700"
                          />
                        </td>

                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onOpenDetailFromCache(r)}
                            className="font-mono font-semibold text-blue-700 hover:text-blue-900 hover:underline cursor-pointer"
                          >
                            {r.mst}
                          </button>
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words">
                          <div className="font-semibold text-slate-900 leading-snug">
                            {r.data?.tenChinhThuc || '—'}
                          </div>
                          {r.data?.nguoiDaiDien && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              ĐDPL: {r.data.nguoiDaiDien}
                            </div>
                          )}
                          {r.data?.ngayDangKy && (
                            <div className="text-[11px] text-slate-400 font-mono">
                              ĐK: {r.data.ngayDangKy}
                            </div>
                          )}
                        </td>

                        {/* Cột Email & SĐT tuân thủ RBAC */}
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
                            ) : (
                              <button
                                type="button"
                                onClick={() => onOpenDetailFromCache(r)}
                                className="text-[11px] text-slate-400 hover:text-blue-700 cursor-pointer"
                              >
                                + Thêm email
                              </button>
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
                            ) : (
                              <button
                                type="button"
                                onClick={() => onOpenDetailFromCache(r)}
                                className="text-[11px] text-slate-400 hover:text-blue-700 cursor-pointer"
                              >
                                + Thêm SĐT
                              </button>
                            )}
                          </div>
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words text-slate-700 leading-snug">
                          <div>{r.data?.diaChi || r.dkkdDiaDiem || '—'}</div>
                          {r.data?.coQuanThue && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {r.data.coQuanThue}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words">
                          <div
                            className={`text-[11px] font-semibold ${
                              r.data?.mucDoRuiRo === 'HOAT_DONG'
                                ? 'text-emerald-700'
                                : r.data?.mucDoRuiRo === 'RUI_RO_CAO'
                                  ? 'text-red-700'
                                  : r.data?.mucDoRuiRo === 'TAM_NGUNG'
                                    ? 'text-amber-700'
                                    : 'text-slate-600'
                            }`}
                          >
                            {r.data?.mucDoRuiRo === 'HOAT_DONG'
                              ? 'Đang hoạt động'
                              : r.data?.mucDoRuiRo === 'RUI_RO_CAO'
                                ? 'Rủi ro cao'
                                : r.data?.mucDoRuiRo === 'TAM_NGUNG'
                                  ? 'Tạm ngừng'
                                  : 'Chưa xác thực'}
                          </div>
                          {r.data?.tinhTrangGoc && (
                            <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                              {r.data.tinhTrangGoc}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-normal break-words space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[11px]">
                            <span
                              className={`font-semibold ${
                                permissions.isPrimaryAdmin && r.updatedSource === 'DKKD_SCAN'
                                  ? 'text-blue-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              {permissions.isPrimaryAdmin && r.updatedSource === 'DKKD_SCAN'
                                ? 'Quét ĐKKD'
                                : r.source}
                            </span>
                            {permissions.isPrimaryAdmin && r.dkkdDetailUrl && (
                              <a
                                href={r.dkkdDetailUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-600 hover:text-blue-800 inline-flex items-center gap-0.5"
                                title="Xem bố cáo gốc ĐKKD"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                          {permissions.isPrimaryAdmin && r.dkkdTab && (
                            <div
                              className={`text-[11px] font-medium ${
                                r.dkkdRiskFlag ? 'text-red-700' : 'text-slate-700'
                              }`}
                            >
                              {r.dkkdRiskFlag && (
                                <ShieldAlert className="w-3 h-3 inline mr-1 -mt-0.5" />
                              )}
                              {DKKD_TAB_MAP[r.dkkdTab]?.shortLabel || r.dkkdTab}
                              {r.dkkdLoaiThongBao ? ` · ${r.dkkdLoaiThongBao}` : ''}
                            </div>
                          )}
                          {permissions.isPrimaryAdmin && r.dkkdThoiGianPhatSinh && (
                            <div className="text-[10px] font-mono text-slate-400">
                              {r.dkkdThoiGianPhatSinh}
                            </div>
                          )}
                        </td>

                        {/* Cột Mã ngành chính */}
                        <td className="px-3 py-2.5 whitespace-normal break-words">
                          {mainIndustry ? (
                            <div className="text-[11px] leading-snug text-slate-700">
                              {mainIndustry.code && (
                                <span className="font-mono font-semibold tabular-nums text-blue-800 mr-1.5">
                                  {mainIndustry.code}
                                </span>
                              )}
                              <span>{mainIndustry.name}</span>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">—</span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-nowrap text-right font-mono tabular-nums text-[11px] text-slate-500">
                          {r.fetchedAt
                            ? new Date(r.fetchedAt).toLocaleString('vi-VN', {
                                day: '2-digit',
                                month: '2-digit',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Phân trang */}
            <div className="px-3.5 sm:px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-slate-600 font-mono tabular-nums">
              <span>
                Hiển thị {(currentPage - 1) * pageSize + 1}–
                {Math.min(currentPage * pageSize, filteredRecords.length)} / {filteredRecords.length}{' '}
                MST trong Kho DB
              </span>
              <div className="flex items-center justify-between sm:justify-end gap-2">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="min-h-[38px] sm:min-h-0 px-3 sm:px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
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
                  className="min-h-[38px] sm:min-h-0 px-3 sm:px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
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
