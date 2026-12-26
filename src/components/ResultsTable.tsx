import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Eye,
  RotateCw,
  Copy,
  Check,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  HelpCircle,
  Clock,
  Loader2,
  ChevronLeft,
  ChevronRight,
  X,
  Lock,
  Plus,
} from 'lucide-react';
import type {
  BatchRow,
  CompanyEmailRecord,
  CompanyPhoneRecord,
  EffectivePermissions,
  KpiFilterKey,
  RiskLevel,
} from '../types';
import { removeVietnameseAccents } from '../utils/nameMatcher';
import { resolveTaxAuthority } from '../utils/taxAuthorityResolver';
import { formatRegistrationDate, resolveBusinessType } from '../utils/enterpriseClassifier';
import {
  getMaskedEmailPlaceholder,
  getMaskedPhonePlaceholder,
} from '../utils/contactMasker';

interface ResultsTableProps {
  rows: BatchRow[];
  activeFilter: KpiFilterKey;
  onChangeFilter: (filter: KpiFilterKey) => void;
  onViewDetail: (row: BatchRow) => void;
  onRetrySingleRow: (row: BatchRow) => void;
  queueRunning: boolean;
  permissions: EffectivePermissions;
  internalEmails: Record<string, CompanyEmailRecord>;
  internalPhones: Record<string, CompanyPhoneRecord>;
  contactsLoading: boolean;
  onLockedContactClick: (fieldLabel: 'Email' | 'Số điện thoại') => void;
}

const FILTER_TABS: Array<{ key: KpiFilterKey; label: string }> = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'RUI_RO_CAO', label: 'Rủi ro cao' },
  { key: 'TAM_NGUNG', label: 'Tạm ngừng' },
  { key: 'HOAT_DONG', label: 'Đang hoạt động' },
  { key: 'CHUA_XAC_THUC', label: 'Chưa xác thực' },
  { key: 'LECH_TEN', label: 'Lệch tên' },
  { key: 'SAI_HOAC_KHONG_THAY', label: 'Sai CT / K.thấy' },
  { key: 'LOI_MANG', label: 'Lỗi mạng' },
];

function matchesFilter(row: BatchRow, filter: KpiFilterKey): boolean {
  switch (filter) {
    case 'ALL':
      return true;
    case 'HOAT_DONG':
      return row.result?.mucDoRuiRo === 'HOAT_DONG';
    case 'RUI_RO_CAO':
      return row.result?.mucDoRuiRo === 'RUI_RO_CAO';
    case 'TAM_NGUNG':
      return row.result?.mucDoRuiRo === 'TAM_NGUNG';
    case 'CHUA_XAC_THUC':
      return row.result?.mucDoRuiRo === 'CHUA_XAC_THUC';
    case 'LECH_TEN':
      return Boolean(row.isNameMismatch);
    case 'SAI_HOAC_KHONG_THAY':
      return (
        row.validationStatus === 'SAI_CAU_TRUC' ||
        row.result?.mucDoRuiRo === 'KHONG_TIM_THAY'
      );
    case 'FROM_CACHE':
      return row.fromCache;
    case 'LOI_MANG':
      return row.lookupState === 'LOI';
    default:
      return true;
  }
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function resolveRowMstKey(row: BatchRow): string {
  return (row.result?.mst || row.mstChuan || '').trim();
}

function renderRiskIndicator(risk: RiskLevel) {
  switch (risk) {
    case 'HOAT_DONG':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
          Đang hoạt động
        </span>
      );
    case 'RUI_RO_CAO':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-bold text-red-700">
          <ShieldAlert className="w-3.5 h-3.5 text-red-700 shrink-0" />
          RỦI RO CAO
        </span>
      );
    case 'TAM_NGUNG':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
          Tạm ngừng / Đang làm thủ tục
        </span>
      );
    case 'CHUA_XAC_THUC':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-sky-800">
          <HelpCircle className="w-3.5 h-3.5 text-sky-700 shrink-0" />
          Chưa xác thực thuế
        </span>
      );
    case 'KHONG_TIM_THAY':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
          <HelpCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          Không tìm thấy
        </span>
      );
  }
}

export const ResultsTable: React.FC<ResultsTableProps> = ({
  rows,
  activeFilter,
  onChangeFilter,
  onViewDetail,
  onRetrySingleRow,
  queueRunning,
  permissions,
  internalEmails,
  internalPhones,
  contactsLoading,
  onLockedContactClick,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [pageSize, setPageSize] = useState<50 | 100 | 200>(50);
  const [currentPage, setCurrentPage] = useState(1);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const canEditEmail =
    permissions.isPrimaryAdmin || (permissions.canEditContact && permissions.canViewEmail);
  const canEditPhone =
    permissions.isPrimaryAdmin || (permissions.canEditContact && permissions.canViewPhone);

  const getRowEmail = (row: BatchRow): { value: string; source: 'internal' | 'lookup' | null } => {
    const key = resolveRowMstKey(row);
    const internal = internalEmails[key] || (row.mstChuan ? internalEmails[row.mstChuan] : undefined);
    if (internal && internal.email) {
      return { value: internal.email, source: 'internal' };
    }
    if (row.result?.email) {
      return { value: row.result.email, source: 'lookup' };
    }
    return { value: '', source: null };
  };

  const getRowPhone = (row: BatchRow): { value: string; source: 'internal' | 'lookup' | null } => {
    const key = resolveRowMstKey(row);
    const internal = internalPhones[key] || (row.mstChuan ? internalPhones[row.mstChuan] : undefined);
    if (internal && internal.phone) {
      return { value: internal.phone, source: 'internal' };
    }
    if (row.result?.soDienThoai) {
      return { value: row.result.soDienThoai, source: 'lookup' };
    }
    return { value: '', source: null };
  };

  const filteredRows = useMemo(() => {
    const q = removeVietnameseAccents(searchQuery).toLowerCase().trim();
    return rows.filter((row) => {
      if (!matchesFilter(row, activeFilter)) return false;
      if (!q) return true;

      const resolvedTaxAuth = row.result?.found
        ? resolveTaxAuthority(row.result.mst || row.mstChuan, row.result.diaChi, row.result.coQuanThue)
        : row.result?.coQuanThue || '';
      const resolvedBizType = row.result?.found
        ? resolveBusinessType(
            row.result.tenChinhThuc,
            row.entityType,
            row.result.mst || row.mstChuan,
            row.result.loaiHinh,
          )
        : '';
      const resolvedRegDate = formatRegistrationDate(row.result?.ngayDangKy);

      // Chỉ đưa Email/SĐT vào tìm kiếm khi phiên hiện tại thực sự có quyền xem
      const searchableEmail = permissions.canViewEmail ? getRowEmail(row).value : '';
      const searchablePhone = permissions.canViewPhone ? getRowPhone(row).value : '';

      const haystack = removeVietnameseAccents(
        [
          row.mstGoc,
          row.mstChuan,
          row.tenCongTyGoc,
          row.maDoiTuongGoc,
          row.result?.tenChinhThuc || '',
          resolvedBizType,
          row.result?.nguoiDaiDien || '',
          searchableEmail,
          searchablePhone,
          resolvedRegDate,
          row.result?.diaChi || '',
          resolvedTaxAuth,
          row.result?.tinhTrangGoc || '',
        ].join(' '),
      ).toLowerCase();

      return haystack.includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, activeFilter, searchQuery, permissions.canViewEmail, permissions.canViewPhone, internalEmails, internalPhones]);

  // Đưa về trang 1 khi đổi bộ lọc, từ khóa tìm kiếm hoặc kích thước trang
  useEffect(() => {
    setCurrentPage(1);
  }, [activeFilter, searchQuery, pageSize, rows.length]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIdx = (safePage - 1) * pageSize;
  const visibleRows = filteredRows.slice(pageStartIdx, pageStartIdx + pageSize);

  const handleCopyRow = async (row: BatchRow) => {
    const resolvedTaxAuth = row.result?.found
      ? resolveTaxAuthority(row.result.mst || row.mstChuan, row.result.diaChi, row.result.coQuanThue)
      : row.result?.coQuanThue || '';
    const resolvedBizType = row.result?.found
      ? resolveBusinessType(
          row.result.tenChinhThuc,
          row.entityType,
          row.result.mst || row.mstChuan,
          row.result.loaiHinh,
        )
      : '';
    const resolvedRegDate = formatRegistrationDate(row.result?.ngayDangKy);
    const emailVal = permissions.canViewEmail ? getRowEmail(row).value : '';
    const phoneVal = permissions.canViewPhone ? getRowPhone(row).value : '';

    const text = [
      `MST: ${row.mstChuan || row.mstGoc}`,
      row.result?.tenChinhThuc ? `Tên: ${row.result.tenChinhThuc}` : '',
      resolvedBizType ? `Loại hình doanh nghiệp: ${resolvedBizType}` : '',
      row.result?.nguoiDaiDien ? `Người đại diện pháp luật: ${row.result.nguoiDaiDien}` : '',
      emailVal ? `Email: ${emailVal}` : '',
      phoneVal ? `Số điện thoại: ${phoneVal}` : '',
      resolvedRegDate ? `Ngày đăng ký: ${resolvedRegDate}` : '',
      row.result?.diaChi ? `Địa chỉ: ${row.result.diaChi}` : '',
      resolvedTaxAuth ? `Cơ quan thuế: ${resolvedTaxAuth}` : '',
      row.result?.tinhTrangGoc ? `Tình trạng GDT: ${row.result.tinhTrangGoc}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(row.id);
      setTimeout(() => setCopiedId((prev) => (prev === row.id ? null : prev)), 1600);
    } catch {
      // Bỏ qua nếu trình duyệt chặn clipboard trong iframe
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Thanh Lọc nhanh & Tìm kiếm tức thì */}
      <div className="px-4 py-3 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex items-center gap-1 flex-wrap">
          {FILTER_TABS.map((tab) => {
            const isActive = activeFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onChangeFilter(tab.key)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5">
          <div className="relative flex-1 sm:w-80">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm MST, tên công ty, địa chỉ, cơ quan thuế..."
              className="w-full pl-8 pr-8 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Xóa tìm kiếm"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 text-xs text-slate-500 shrink-0">
            <span className="hidden sm:inline">Hiển thị:</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value) as 50 | 100 | 200)}
              aria-label="Số dòng mỗi trang"
              className="px-2 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:border-blue-600"
            >
              <option value={50}>50 dòng</option>
              <option value={100}>100 dòng</option>
              <option value={200}>200 dòng</option>
            </select>
          </div>
        </div>
      </div>

      {/* Bảng kết quả — tuyệt đối KHÔNG cắt chữ (...) ở Tên, Địa chỉ, Tình trạng GDT */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
              <th className="px-3 py-2.5 w-12 text-right whitespace-nowrap">STT</th>
              <th className="px-3 py-2.5 min-w-[135px] whitespace-nowrap">MST chuẩn</th>
              <th className="px-3 py-2.5 min-w-[230px]">Tên chính thức</th>
              <th className="px-3 py-2.5 min-w-[165px]">Loại hình doanh nghiệp</th>
              <th className="px-3 py-2.5 min-w-[160px]">Người đại diện pháp luật</th>
              <th className="px-3 py-2.5 min-w-[175px] whitespace-nowrap">
                <span className="inline-flex items-center gap-1">
                  Email
                  {!permissions.canViewEmail && (
                    <Lock className="w-3 h-3 text-slate-400" aria-hidden="true" />
                  )}
                </span>
              </th>
              <th className="px-3 py-2.5 min-w-[135px] whitespace-nowrap">
                <span className="inline-flex items-center gap-1">
                  Số điện thoại
                  {!permissions.canViewPhone && (
                    <Lock className="w-3 h-3 text-slate-400" aria-hidden="true" />
                  )}
                </span>
              </th>
              <th className="px-3 py-2.5 min-w-[115px] whitespace-nowrap">Ngày đăng ký</th>
              <th className="px-3 py-2.5 min-w-[240px]">Địa chỉ trụ sở</th>
              <th className="px-3 py-2.5 min-w-[185px]">Cơ quan thuế</th>
              <th className="px-3 py-2.5 min-w-[205px]">Tình trạng GDT & Rủi ro</th>
              <th className="px-3 py-2.5 min-w-[125px] whitespace-nowrap">Nguồn & Thời gian</th>
              <th className="px-3 py-2.5 w-24 text-right whitespace-nowrap">Thao tác</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-200 text-xs">
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={13} className="px-6 py-12 text-center text-slate-500">
                  {rows.length === 0 ? (
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-slate-700">
                        Chưa có danh sách Mã số thuế nào được nạp
                      </p>
                      <p className="text-xs text-slate-500">
                        Hãy tải file Excel/CSV, dán danh sách MST hoặc bấm &ldquo;Tải dữ liệu mẫu&rdquo; ở khung trên để bắt đầu.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-slate-700">
                        Không có dòng nào khớp bộ lọc hiện tại
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          onChangeFilter('ALL');
                          setSearchQuery('');
                        }}
                        className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                      >
                        Hiển thị lại tất cả {rows.length} dòng
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => {
                const isHighRisk = row.result?.mucDoRuiRo === 'RUI_RO_CAO';
                const isSuspended = row.result?.mucDoRuiRo === 'TAM_NGUNG';
                const isInvalid = row.validationStatus === 'SAI_CAU_TRUC';

                const emailInfo = getRowEmail(row);
                const phoneInfo = getRowPhone(row);

                const rowBg = isHighRisk
                  ? 'bg-red-50/45 hover:bg-red-50/80'
                  : isSuspended
                    ? 'bg-amber-50/35 hover:bg-amber-50/70'
                    : isInvalid
                      ? 'bg-slate-50/70 hover:bg-slate-100/70'
                      : 'bg-white hover:bg-slate-50/80';

                return (
                  <tr key={row.id} className={`${rowBg} align-top transition-colors`}>
                    {/* STT */}
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {row.rowIndex}
                    </td>

                    {/* MST chuẩn */}
                    <td className="px-3 py-2.5">
                      <div
                        className={`font-mono tabular-nums font-semibold ${
                          isInvalid ? 'text-red-700' : 'text-slate-900'
                        }`}
                      >
                        {row.mstChuan || row.mstGoc || '—'}
                      </div>
                      {row.validationStatus === 'CANH_BAO_BU_SO_0' && (
                        <div className="text-[11px] font-medium text-amber-800 mt-0.5 whitespace-normal break-words">
                          Bù số 0 đầu — cần đối chiếu
                        </div>
                      )}
                      {row.validationStatus === 'CCCD_CA_NHAN' && (
                        <div className="text-[11px] text-sky-800 mt-0.5">
                          CCCD cá nhân
                          {row.result?.found && row.result.mst && row.result.mst !== row.mstChuan && (
                            <span className="block font-mono text-slate-700">
                              MST: {row.result.mst}
                            </span>
                          )}
                        </div>
                      )}
                      {row.validationStatus === 'SAI_CAU_TRUC' && (
                        <div className="text-[11px] font-medium text-red-700 mt-0.5 whitespace-normal break-words">
                          Sai cấu trúc
                        </div>
                      )}
                      {row.maDoiTuongGoc && (
                        <div className="text-[11px] text-slate-500 mt-0.5 whitespace-normal break-words">
                          {row.maDoiTuongGoc}
                        </div>
                      )}
                      {row.isDuplicate && (
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          Trùng dòng #{row.duplicateOfRow}
                        </div>
                      )}
                    </td>

                    {/* Tên chính thức — KHÔNG truncate */}
                    <td className="px-3 py-2.5">
                      {row.lookupState === 'DANG_TRA' ? (
                        <span className="inline-flex items-center gap-1.5 text-blue-700">
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                          Đang tra cứu...
                        </span>
                      ) : row.result?.tenChinhThuc ? (
                        <div className="font-medium text-slate-900 whitespace-normal break-words leading-relaxed">
                          {row.result.tenChinhThuc}
                        </div>
                      ) : isInvalid ? (
                        <span className="text-slate-400 italic whitespace-normal break-words">
                          {row.validationMessage}
                        </span>
                      ) : row.lookupState === 'LOI' ? (
                        <span className="text-red-700 whitespace-normal break-words">
                          {row.errorMessage || 'Lỗi kết nối khi tra cứu'}
                        </span>
                      ) : row.result && !row.result.found ? (
                        <span className="text-slate-500 italic">
                          Không có dữ liệu trên hệ thống
                        </span>
                      ) : (
                        <span className="text-slate-400">Đang chờ tra cứu</span>
                      )}
                    </td>

                    {/* Loại hình doanh nghiệp */}
                    <td className="px-3 py-2.5 text-slate-700 whitespace-normal break-words leading-snug">
                      {(row.result?.found
                        ? resolveBusinessType(
                            row.result.tenChinhThuc,
                            row.entityType,
                            row.result.mst || row.mstChuan,
                            row.result.loaiHinh,
                          )
                        : '') || <span className="text-slate-400">—</span>}
                    </td>

                    {/* Người đại diện pháp luật */}
                    <td className="px-3 py-2.5 text-slate-800 whitespace-normal break-words leading-snug">
                      {row.result?.nguoiDaiDien || <span className="text-slate-400">—</span>}
                    </td>

                    {/* Email doanh nghiệp (Ẩn che mờ có khóa nếu chưa đăng nhập / chưa có quyền) */}
                    <td className="px-3 py-2.5">
                      {isInvalid || !row.mstChuan ? (
                        <span className="text-slate-400">—</span>
                      ) : !permissions.canViewEmail ? (
                        <button
                          type="button"
                          onClick={() => onLockedContactClick('Email')}
                          title={
                            permissions.isSignedIn
                              ? 'Tài khoản chưa được cấp quyền xem Email'
                              : 'Đăng nhập thành viên để xem Email'
                          }
                          className="inline-flex items-center gap-1.5 text-slate-500 hover:text-blue-700 group cursor-pointer text-left"
                        >
                          <Lock className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700 shrink-0" />
                          <span className="font-mono text-[11px] blur-[2.5px] select-none pointer-events-none text-slate-600">
                            {getMaskedEmailPlaceholder()}
                          </span>
                        </button>
                      ) : contactsLoading && !emailInfo.value ? (
                        <span className="inline-block h-3.5 w-28 bg-slate-100 rounded animate-pulse" />
                      ) : emailInfo.value ? (
                        <div className="space-y-0.5">
                          <a
                            href={`mailto:${emailInfo.value}`}
                            className="text-blue-700 hover:underline break-all leading-snug block"
                          >
                            {emailInfo.value}
                          </a>
                          {emailInfo.source === 'internal' && (
                            <span className="text-[10px] font-medium text-emerald-700">
                              Nội bộ
                            </span>
                          )}
                        </div>
                      ) : canEditEmail ? (
                        <button
                          type="button"
                          onClick={() => onViewDetail(row)}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-blue-700 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          Thêm email
                        </button>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    {/* Số điện thoại doanh nghiệp (Ẩn che mờ có khóa nếu chưa đăng nhập / chưa có quyền) */}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {isInvalid || !row.mstChuan ? (
                        <span className="text-slate-400">—</span>
                      ) : !permissions.canViewPhone ? (
                        <button
                          type="button"
                          onClick={() => onLockedContactClick('Số điện thoại')}
                          title={
                            permissions.isSignedIn
                              ? 'Tài khoản chưa được cấp quyền xem Số điện thoại'
                              : 'Đăng nhập thành viên để xem Số điện thoại'
                          }
                          className="inline-flex items-center gap-1.5 text-slate-500 hover:text-blue-700 group cursor-pointer text-left"
                        >
                          <Lock className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-700 shrink-0" />
                          <span className="font-mono tabular-nums text-[11px] blur-[2.5px] select-none pointer-events-none text-slate-600">
                            {getMaskedPhonePlaceholder()}
                          </span>
                        </button>
                      ) : contactsLoading && !phoneInfo.value ? (
                        <span className="inline-block h-3.5 w-24 bg-slate-100 rounded animate-pulse" />
                      ) : phoneInfo.value ? (
                        <div className="space-y-0.5">
                          <div className="font-mono tabular-nums text-slate-800">
                            {phoneInfo.value}
                          </div>
                          {phoneInfo.source === 'internal' && (
                            <span className="text-[10px] font-medium text-emerald-700">
                              Nội bộ
                            </span>
                          )}
                        </div>
                      ) : canEditPhone ? (
                        <button
                          type="button"
                          onClick={() => onViewDetail(row)}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-blue-700 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          Thêm SĐT
                        </button>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    {/* Ngày đăng ký */}
                    <td className="px-3 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {formatRegistrationDate(row.result?.ngayDangKy) || (
                        <span className="text-slate-400 font-sans">—</span>
                      )}
                    </td>

                    {/* Địa chỉ trụ sở — KHÔNG truncate */}
                    <td className="px-3 py-2.5 text-slate-700 whitespace-normal break-words leading-relaxed">
                      {row.result?.diaChi || <span className="text-slate-400">—</span>}
                    </td>

                    {/* Cơ quan thuế (theo Thuế cơ sở QĐ 1378/QĐ-CT) */}
                    <td className="px-3 py-2.5 text-slate-700 whitespace-normal break-words leading-snug">
                      {(row.result?.found
                        ? resolveTaxAuthority(
                            row.result.mst || row.mstChuan,
                            row.result.diaChi,
                            row.result.coQuanThue,
                          )
                        : row.result?.coQuanThue) || <span className="text-slate-400">—</span>}
                    </td>

                    {/* Tình trạng GDT & Rủi ro — chỉ hiển thị trạng thái, bỏ dòng nguồn tổng hợp */}
                    <td className="px-3 py-2.5 space-y-1">
                      {isInvalid ? (
                        <span className="text-xs font-semibold text-red-700">
                          Sai cấu trúc MST
                        </span>
                      ) : row.lookupState === 'DANG_TRA' ? (
                        <span className="text-xs text-blue-700">Đang đối chiếu...</span>
                      ) : row.lookupState === 'LOI' ? (
                        <span className="text-xs font-semibold text-red-700">
                          Lỗi tra cứu
                        </span>
                      ) : row.result ? (
                        <>
                          <div>{renderRiskIndicator(row.result.mucDoRuiRo)}</div>
                          {row.result.tinhTrangGoc && (
                            <p className="text-[11px] text-slate-700 whitespace-normal break-words leading-snug">
                              {row.result.tinhTrangGoc}
                            </p>
                          )}
                        </>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                          <Clock className="w-3.5 h-3.5" />
                          Chờ xử lý
                        </span>
                      )}
                    </td>

                    {/* Nguồn & Thời gian (unboxed metadata) */}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {row.result ? (
                        <div className="space-y-0.5 text-[11px]">
                          <div className="font-medium text-slate-800">
                            {row.result.source}
                            {row.fromCache && (
                              <span className="text-blue-700"> · Cache</span>
                            )}
                          </div>
                          <div className="font-mono tabular-nums text-slate-500">
                            {formatShortTime(row.result.fetchedAt)}
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    {/* Thao tác */}
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => onViewDetail(row)}
                          title="Xem chi tiết đầy đủ & liên hệ nội bộ"
                          aria-label="Xem chi tiết"
                          className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded transition-colors cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        {!isInvalid && (
                          <button
                            type="button"
                            disabled={queueRunning}
                            onClick={() => onRetrySingleRow(row)}
                            title="Tra mới lại MST này (bỏ qua cache)"
                            aria-label="Tra lại"
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 rounded transition-colors cursor-pointer"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCopyRow(row)}
                          title="Sao chép thông tin doanh nghiệp"
                          aria-label="Sao chép"
                          className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors cursor-pointer"
                        >
                          {copiedId === row.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Thanh phân trang gọn 50 / 100 / 200 dòng */}
      {filteredRows.length > 0 && (
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
          <div className="font-mono tabular-nums">
            Hiển thị {pageStartIdx + 1}–
            {Math.min(pageStartIdx + pageSize, filteredRows.length)} / {filteredRows.length} dòng
            {filteredRows.length !== rows.length && ` (lọc từ ${rows.length} dòng gốc)`}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Trước
            </button>
            <span className="px-2 font-mono tabular-nums text-slate-700">
              Trang {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1 cursor-pointer"
            >
              Sau
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
