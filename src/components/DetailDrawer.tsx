import React, { useState } from 'react';
import {
  X,
  Copy,
  Check,
  RotateCw,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  HelpCircle,
} from 'lucide-react';
import type { BatchRow, RiskLevel } from '../types';
import { resolveTaxAuthority } from '../utils/taxAuthorityResolver';
import { formatRegistrationDate, resolveBusinessType } from '../utils/enterpriseClassifier';

interface DetailDrawerProps {
  row: BatchRow | null;
  onClose: () => void;
  onRetryRow?: (row: BatchRow) => void;
  queueRunning?: boolean;
}

function getRiskBannerMeta(risk?: RiskLevel) {
  switch (risk) {
    case 'HOAT_DONG':
      return {
        label: 'Đang hoạt động bình thường',
        className: 'bg-emerald-50 border-emerald-200 text-emerald-900',
        icon: <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />,
      };
    case 'RUI_RO_CAO':
      return {
        label: 'Cảnh báo Rủi ro cao — Hóa đơn đầu vào',
        className: 'bg-red-50 border-red-200 text-red-900',
        icon: <ShieldAlert className="w-4 h-4 text-red-700 shrink-0" />,
      };
    case 'TAM_NGUNG':
      return {
        label: 'Tạm ngừng kinh doanh / Đang làm thủ tục',
        className: 'bg-amber-50 border-amber-200 text-amber-900',
        icon: <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />,
      };
    case 'CHUA_XAC_THUC':
      return {
        label: 'Chưa xác thực trạng thái hoạt động thuế',
        className: 'bg-sky-50 border-sky-200 text-sky-900',
        icon: <HelpCircle className="w-4 h-4 text-sky-700 shrink-0" />,
      };
    default:
      return {
        label: 'Không tìm thấy hoặc chưa tra cứu',
        className: 'bg-slate-50 border-slate-200 text-slate-800',
        icon: <HelpCircle className="w-4 h-4 text-slate-500 shrink-0" />,
      };
  }
}

export const DetailDrawer: React.FC<DetailDrawerProps> = ({
  row,
  onClose,
  onRetryRow,
  queueRunning = false,
}) => {
  const [copied, setCopied] = useState(false);

  if (!row) return null;

  const res = row.result;
  const riskMeta = getRiskBannerMeta(res?.mucDoRuiRo);
  const resolvedCoQuanThue = res?.found
    ? resolveTaxAuthority(res.mst || row.mstChuan, res.diaChi, res.coQuanThue)
    : res?.coQuanThue || '';
  const resolvedLoaiHinh = res?.found
    ? resolveBusinessType(res.tenChinhThuc, row.entityType, res.mst || row.mstChuan, res.loaiHinh)
    : '';
  const resolvedNgayDangKy = formatRegistrationDate(res?.ngayDangKy);

  const handleCopyAll = async () => {
    const lines = [
      `MST chuẩn: ${row.mstChuan || row.mstGoc}`,
      res?.mst && res.mst !== row.mstChuan ? `MST cá nhân GDT: ${res.mst}` : '',
      `Tên chính thức: ${res?.tenChinhThuc || '—'}`,
      `Loại hình doanh nghiệp: ${resolvedLoaiHinh || '—'}`,
      res?.tenQuocTe ? `Tên quốc tế: ${res.tenQuocTe}` : '',
      res?.tenVietTat ? `Tên viết tắt: ${res.tenVietTat}` : '',
      `Người đại diện pháp luật: ${res?.nguoiDaiDien || '—'}`,
      `Ngày đăng ký: ${resolvedNgayDangKy || '—'}`,
      `Địa chỉ trụ sở: ${res?.diaChi || '—'}`,
      `Cơ quan thuế (Thuế cơ sở): ${resolvedCoQuanThue || '—'}`,
      `Ngày thay đổi thông tin: ${res?.ngayThayDoiThongTin || '—'}`,
      `Nguyên văn trạng thái GDT: ${res?.tinhTrangGoc || '—'}`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(lines);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Bỏ qua nếu clipboard không khả dụng
    }
  };

  const detailFields: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: 'MST đầu vào', value: row.mstGoc || '—', mono: true },
    { label: 'MST chuẩn hóa', value: row.mstChuan || '—', mono: true },
    ...(row.entityType === 'cn' && res?.mst && res.mst !== row.mstChuan
      ? [{ label: 'MST cá nhân trả về từ GDT', value: res.mst, mono: true }]
      : []),
    {
      label: 'Phân loại đối tượng',
      value: row.entityType === 'cn' ? 'Cá nhân (CCCD 12 số)' : 'Doanh nghiệp / Chi nhánh',
    },
    { label: 'Loại hình doanh nghiệp', value: resolvedLoaiHinh || '—' },
    { label: 'Tên chính thức', value: res?.tenChinhThuc || '—' },
    { label: 'Tên quốc tế', value: res?.tenQuocTe || '—' },
    { label: 'Tên viết tắt', value: res?.tenVietTat || '—' },
    { label: 'Người đại diện pháp luật', value: res?.nguoiDaiDien || '—' },
    { label: 'Ngày đăng ký', value: resolvedNgayDangKy || '—', mono: true },
    { label: 'Địa chỉ trụ sở', value: res?.diaChi || '—' },
    { label: 'Cơ quan thuế (Thuế cơ sở)', value: resolvedCoQuanThue || '—' },
    {
      label: 'Ngày thay đổi thông tin gần nhất',
      value: res?.ngayThayDoiThongTin || '—',
      mono: true,
    },
    {
      label: 'Nguyên văn trạng thái GDT',
      value: res?.tinhTrangGoc || '—',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/35"
      role="dialog"
      aria-modal="true"
      aria-label="Chi tiết thông tin Mã số thuế"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full max-w-xl h-full border-l border-slate-200 flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs font-mono tabular-nums text-slate-500">
              Hồ sơ thuế · Dòng #{row.rowIndex}
            </div>
            <h3 className="text-base font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
              {row.mstChuan || row.mstGoc}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng chi tiết"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Trạng thái tổng quan */}
          <div className={`p-3.5 rounded-lg border ${riskMeta.className} space-y-1.5`}>
            <div className="flex items-center gap-2 text-xs font-bold">
              {riskMeta.icon}
              <span>
                {row.validationStatus === 'SAI_CAU_TRUC'
                  ? 'Sai cấu trúc MST (không gọi API)'
                  : riskMeta.label}
              </span>
            </div>
            {res?.tinhTrangGoc && (
              <p className="text-xs leading-relaxed whitespace-normal break-words">
                {res.tinhTrangGoc}
              </p>
            )}
            {(res?.warning || row.errorMessage || row.validationStatus !== 'HOP_LE') && (
              <p className="text-xs opacity-90 leading-relaxed whitespace-normal break-words">
                {[
                  row.validationStatus !== 'HOP_LE' ? row.validationMessage : '',
                  res?.warning || '',
                  row.errorMessage || '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              </p>
            )}
          </div>

          {/* Đối chiếu lệch tên nếu có tên công ty gốc */}
          {row.tenCongTyGoc && (
            <div className="border border-slate-200 rounded-lg p-3.5 space-y-2 bg-slate-50/50">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">
                  Đối chiếu tên trên sổ sách gốc
                </span>
                {typeof row.nameSimilarity === 'number' && (
                  <span
                    className={`text-xs font-bold font-mono tabular-nums ${
                      row.isNameMismatch ? 'text-orange-700' : 'text-emerald-700'
                    }`}
                  >
                    {row.isNameMismatch
                      ? `LỆCH TÊN — Khớp ${row.nameSimilarity}%`
                      : `Khớp ${row.nameSimilarity}%`}
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-600">
                <span className="text-slate-400">Tên gốc: </span>
                <span className="font-medium text-slate-800 whitespace-normal break-words">
                  {row.tenCongTyGoc}
                </span>
              </div>
              {res?.tenChinhThuc && (
                <div className="text-xs text-slate-600">
                  <span className="text-slate-400">Tên thuế: </span>
                  <span className="font-medium text-slate-900 whitespace-normal break-words">
                    {res.tenChinhThuc}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Danh sách trường chi tiết */}
          <dl className="divide-y divide-slate-100 border-t border-b border-slate-200">
            {detailFields.map((field) => (
              <div key={field.label} className="py-2.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-3">
                <dt className="text-xs font-medium text-slate-500">{field.label}</dt>
                <dd
                  className={`sm:col-span-2 text-xs text-slate-900 whitespace-normal break-words leading-relaxed ${
                    field.mono ? 'font-mono tabular-nums font-medium' : ''
                  }`}
                >
                  {field.value}
                </dd>
              </div>
            ))}
          </dl>

          {/* Thông tin kỹ thuật tra cứu (unboxed metadata) */}
          {res && (
            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                Nguồn: <strong className="text-slate-700">{res.source}</strong>
                {row.fromCache ? ' (Từ Cache)' : ' (Trực tiếp)'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Số lần giải CAPTCHA: {res.captchaAttempts}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Cập nhật:{' '}
                {new Date(res.fetchedAt).toLocaleString('vi-VN', {
                  day: '2-digit',
                  month: '2-digit',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleCopyAll}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-700" />
                Đã sao chép
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Sao chép toàn bộ
              </>
            )}
          </button>

          <div className="flex items-center gap-2">
            {onRetryRow && row.validationStatus !== 'SAI_CAU_TRUC' && (
              <button
                type="button"
                disabled={queueRunning}
                onClick={() => onRetryRow(row)}
                className="px-3.5 py-2 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 disabled:opacity-40 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
                Tra mới lại
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
            >
              Đóng
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
