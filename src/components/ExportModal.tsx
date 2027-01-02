import React, { useEffect, useState } from 'react';
import { X, FileSpreadsheet, Download, Check, Lock, LogIn, Mail, Phone, Send, Clock } from 'lucide-react';
import type {
  AccessRequestRecord,
  BatchRow,
  CompanyEmailRecord,
  CompanyPhoneRecord,
  EffectivePermissions,
  MisaObjectType,
} from '../types';
import { exportAccountingExcel } from '../utils/exportService';

interface ExportModalProps {
  isOpen: boolean;
  rows: BatchRow[];
  hasOriginalFileCols: boolean;
  baseFileName: string;
  permissions: EffectivePermissions;
  internalEmails: Record<string, CompanyEmailRecord>;
  internalPhones: Record<string, CompanyPhoneRecord>;
  onClose: () => void;
  onExported: (message: string) => void;
  onRequestSignIn: () => void;
  ownAccessRequest: AccessRequestRecord | null;
  onOpenAccessRequest: (preset?: {
    defaultEmail?: boolean;
    defaultPhone?: boolean;
    defaultExport?: boolean;
  }) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  rows,
  hasOriginalFileCols,
  baseFileName,
  permissions,
  internalEmails,
  internalPhones,
  onClose,
  onExported,
  onRequestSignIn,
  ownAccessRequest,
  onOpenAccessRequest,
}) => {
  const [exportMode, setExportMode] = useState<'append' | 'report3Sheets'>('report3Sheets');
  const [misaObjectType, setMisaObjectType] = useState<MisaObjectType>('NCC');
  const [wantEmail, setWantEmail] = useState(true);
  const [wantPhone, setWantPhone] = useState(true);

  useEffect(() => {
    if (isOpen) {
      setWantEmail(permissions.canViewEmail);
      setWantPhone(permissions.canViewPhone);
    }
  }, [isOpen, permissions.canViewEmail, permissions.canViewPhone]);

  if (!isOpen) return null;

  const canExport = permissions.canExportExcel;
  const effectiveIncludeEmail = canExport && permissions.canViewEmail && wantEmail;
  const effectiveIncludePhone = canExport && permissions.canViewPhone && wantPhone;

  const handleExport = () => {
    if (!canExport || rows.length === 0) return;
    exportAccountingExcel(rows, {
      mode: exportMode,
      misaObjectType,
      baseFileName,
      includeEmail: effectiveIncludeEmail,
      includePhone: effectiveIncludePhone,
      internalEmails: effectiveIncludeEmail ? internalEmails : undefined,
      internalPhones: effectiveIncludePhone ? internalPhones : undefined,
    });
    onExported(
      exportMode === 'append'
        ? 'Đã xuất file Excel nối kết quả vào bảng gốc (ép kiểu chuỗi @ bảo toàn số 0).'
        : 'Đã xuất báo cáo kế toán 3 sheet chuẩn MISA / SmartPro.',
    );
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Xuất file Excel chuẩn kế toán"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Xuất Excel (.xlsx) Chuẩn Kế toán
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tự động ép kiểu văn bản (@) cho mọi cột Mã số thuế, SĐT & Mã đối tượng
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng xuất Excel"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {!canExport ? (
            <div className="p-4 rounded-lg border border-amber-200 bg-amber-50/80 space-y-3">
              <div className="flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs text-amber-950">
                  <p className="font-semibold">
                    {permissions.isSignedIn
                      ? 'Tài khoản hiện tại chưa được cấp quyền Xuất Excel'
                      : 'Cần đăng nhập thành viên để Xuất file Excel'}
                  </p>
                  <p className="leading-relaxed text-amber-900/90">
                    {permissions.isSignedIn ? (
                      ownAccessRequest?.status === 'PENDING' ? (
                        <>
                          Yêu cầu mở quyền của bạn đang <strong>chờ quản trị viên duyệt</strong>. Bạn có thể cập nhật thêm quyền Xuất Excel vào yêu cầu hiện tại.
                        </>
                      ) : (
                        <>
                          Gửi yêu cầu kèm ghi chú ngắn để quản trị viên bật quyền <strong>Xuất Excel</strong> cho tài khoản của bạn.
                        </>
                      )
                    ) : (
                      <>
                        Để bảo vệ dữ liệu khách hàng và thông tin liên hệ, chức năng xuất Excel chỉ mở cho thành viên đã đăng nhập Google và được quản trị viên phân quyền.
                      </>
                    )}
                  </p>
                </div>
              </div>
              {!permissions.isSignedIn ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRequestSignIn();
                  }}
                  className="min-h-[40px] sm:min-h-0 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Đăng nhập Google ngay
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAccessRequest({
                      defaultEmail: !permissions.canViewEmail,
                      defaultPhone: !permissions.canViewPhone,
                      defaultExport: true,
                    });
                  }}
                  className="min-h-[40px] sm:min-h-0 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {ownAccessRequest?.status === 'PENDING' ? (
                    <Clock className="w-3.5 h-3.5" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  {ownAccessRequest?.status === 'PENDING'
                    ? 'Cập nhật yêu cầu mở quyền'
                    : 'Gửi yêu cầu mở quyền Xuất Excel'}
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Chọn kiểu xuất */}
              <div className="space-y-2.5">
                <label className="block text-xs font-semibold text-slate-800">
                  Chọn định dạng tệp xuất
                </label>

                <button
                  type="button"
                  onClick={() => setExportMode('report3Sheets')}
                  className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer ${
                    exportMode === 'report3Sheets'
                      ? 'border-blue-600 bg-blue-50/50'
                      : 'border-slate-200 hover:border-slate-300 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      1. Báo cáo tổng hợp 3 sheet sạch (Dòng 1 tiêu đề, không gộp ô)
                    </span>
                    {exportMode === 'report3Sheets' && (
                      <Check className="w-4 h-4 text-blue-700 shrink-0" />
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Gồm <span className="font-mono text-slate-800">KetQua_TongHop</span>,{' '}
                    <span className="font-mono text-slate-800">CanhBao_RuiRo</span> (tách riêng rủi ro cao, tạm ngừng, lệch tên, sai cấu trúc) và{' '}
                    <span className="font-mono text-slate-800">DM_DoiTuong_GoiY</span> nạp phần mềm MISA / SmartPro.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setExportMode('append')}
                  className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer ${
                    exportMode === 'append'
                      ? 'border-blue-600 bg-blue-50/50'
                      : 'border-slate-200 hover:border-slate-300 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      2. Nối trực tiếp vào file gốc
                    </span>
                    {exportMode === 'append' && (
                      <Check className="w-4 h-4 text-blue-700 shrink-0" />
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    {hasOriginalFileCols
                      ? 'Giữ nguyên 100% các cột và thứ tự dòng của tệp Excel/CSV gốc, nối thêm cột kết quả thuế và cảnh báo rủi ro ngay phía bên phải.'
                      : 'Giữ nguyên thứ tự danh sách đã nạp và nối đầy đủ cột kết quả tra cứu ngay bên phải.'}
                  </p>
                </button>
              </div>

              {/* Tùy chọn cột Email & SĐT theo quyền tài khoản */}
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <label className="block text-xs font-semibold text-slate-800">
                  Cột thông tin liên hệ bảo mật (theo phân quyền tài khoản)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <label
                    className={`flex items-center justify-between gap-2 p-2.5 rounded-md border ${
                      permissions.canViewEmail
                        ? 'border-slate-200 bg-white text-slate-800 cursor-pointer hover:bg-slate-50'
                        : 'border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={!permissions.canViewEmail}
                        checked={effectiveIncludeEmail}
                        onChange={(e) => setWantEmail(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600 disabled:opacity-50"
                      />
                      <Mail className="w-3.5 h-3.5 shrink-0" />
                      <span>Cột Email doanh nghiệp</span>
                    </span>
                    {!permissions.canViewEmail && (
                      <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                  </label>

                  <label
                    className={`flex items-center justify-between gap-2 p-2.5 rounded-md border ${
                      permissions.canViewPhone
                        ? 'border-slate-200 bg-white text-slate-800 cursor-pointer hover:bg-slate-50'
                        : 'border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={!permissions.canViewPhone}
                        checked={effectiveIncludePhone}
                        onChange={(e) => setWantPhone(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600 disabled:opacity-50"
                      />
                      <Phone className="w-3.5 h-3.5 shrink-0" />
                      <span>Cột Số điện thoại</span>
                    </span>
                    {!permissions.canViewPhone && (
                      <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                  </label>
                </div>
                {(!permissions.canViewEmail || !permissions.canViewPhone) && (
                  <p className="text-[11px] text-slate-500">
                    Các cột có biểu tượng khóa bị ẩn tự động do tài khoản chưa được cấp quyền xem tương ứng.
                  </p>
                )}
              </div>

              {/* Tùy chọn phân loại đối tượng cho sheet DM_DoiTuong_GoiY (MISA / SmartPro) */}
              {exportMode === 'report3Sheets' && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <label className="block text-xs font-semibold text-slate-800">
                    Loại đối tượng trên sheet <span className="font-mono">DM_DoiTuong_GoiY</span> (MISA / SmartPro)
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'NCC', label: 'Nhà cung cấp', hint: 'Mã NCC_...' },
                        { id: 'KH', label: 'Khách hàng', hint: 'Mã KH_...' },
                        { id: 'KH_NCC', label: 'Khách hàng & NCC', hint: 'Mã DT_...' },
                      ] as Array<{ id: MisaObjectType; label: string; hint: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setMisaObjectType(opt.id)}
                        className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer ${
                          misaObjectType === opt.id
                            ? 'border-blue-600 bg-blue-50/60 text-blue-900'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="text-[11px] font-mono text-slate-500 mt-0.5">{opt.hint}</div>
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Nếu tệp đầu vào đã có cột Mã đối tượng gốc, hệ thống sẽ ưu tiên giữ nguyên mã đó.
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between rounded-b-lg">
          <span className="text-xs font-mono tabular-nums text-slate-500">
            Tổng xuất: {rows.length} dòng
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="button"
              disabled={!canExport || rows.length === 0}
              onClick={handleExport}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md inline-flex items-center gap-1.5 cursor-pointer"
            >
              {canExport ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              Tải xuống .xlsx
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
