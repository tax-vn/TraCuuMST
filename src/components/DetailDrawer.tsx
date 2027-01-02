import React, { useEffect, useState } from 'react';
import {
  X,
  Copy,
  Check,
  RotateCw,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  HelpCircle,
  Lock,
  Mail,
  Phone,
  Save,
  Loader2,
  LogIn,
  AlertCircle,
  PencilLine,
  Send,
  Clock,
} from 'lucide-react';
import type {
  AccessRequestRecord,
  BatchRow,
  CompanyEmailRecord,
  CompanyPhoneRecord,
  EffectivePermissions,
  RiskLevel,
} from '../types';
import { resolveTaxAuthority } from '../utils/taxAuthorityResolver';
import { formatRegistrationDate, resolveBusinessType } from '../utils/enterpriseClassifier';
import {
  getMaskedEmailPlaceholder,
  getMaskedPhonePlaceholder,
  isValidContactEmail,
  isValidContactPhone,
} from '../utils/contactMasker';

interface DetailDrawerProps {
  row: BatchRow | null;
  onClose: () => void;
  onRetryRow?: (row: BatchRow) => void;
  queueRunning?: boolean;
  permissions: EffectivePermissions;
  internalEmail?: CompanyEmailRecord;
  internalPhone?: CompanyPhoneRecord;
  onSaveContact: (params: {
    mst: string;
    email?: string;
    phone?: string;
    note: string;
    saveEmail: boolean;
    savePhone: boolean;
  }) => Promise<void>;
  onRequestSignIn: () => void;
  ownAccessRequest: AccessRequestRecord | null;
  onOpenAccessRequest: (preset?: {
    defaultEmail?: boolean;
    defaultPhone?: boolean;
    defaultExport?: boolean;
    mst?: string;
  }) => void;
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
  permissions,
  internalEmail,
  internalPhone,
  onSaveContact,
  onRequestSignIn,
  ownAccessRequest,
  onOpenAccessRequest,
}) => {
  const [copied, setCopied] = useState(false);
  const [editingContact, setEditingContact] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [contactError, setContactError] = useState('');

  const effectiveEmail = internalEmail?.email || row?.result?.email || '';
  const effectivePhone = internalPhone?.phone || row?.result?.soDienThoai || '';
  const effectiveNote = internalEmail?.note || internalPhone?.note || '';

  const canEditEmail =
    permissions.isPrimaryAdmin || (permissions.canEditContact && permissions.canViewEmail);
  const canEditPhone =
    permissions.isPrimaryAdmin || (permissions.canEditContact && permissions.canViewPhone);
  const canEditAnyContact = canEditEmail || canEditPhone;

  useEffect(() => {
    setEditingContact(false);
    setContactError('');
    setEmailInput(effectiveEmail);
    setPhoneInput(effectivePhone);
    setNoteInput(effectiveNote);
  }, [row?.id, effectiveEmail, effectivePhone, effectiveNote]);

  if (!row) return null;

  const res = row.result;
  const riskMeta = getRiskBannerMeta(res?.mucDoRuiRo);
  const resolvedMstKey = (res?.mst || row.mstChuan || '').trim();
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
      permissions.canViewEmail && effectiveEmail ? `Email: ${effectiveEmail}` : '',
      permissions.canViewPhone && effectivePhone ? `Số điện thoại: ${effectivePhone}` : '',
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

  const handleSubmitContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactError('');

    if (!resolvedMstKey) {
      setContactError('MST chưa hợp lệ nên không thể lưu thông tin liên hệ.');
      return;
    }
    if (canEditEmail && !isValidContactEmail(emailInput)) {
      setContactError('Địa chỉ Email chưa đúng định dạng (VD: ketoan@congty.vn).');
      return;
    }
    if (canEditPhone && !isValidContactPhone(phoneInput)) {
      setContactError('Số điện thoại cần có 8–15 chữ số (VD: 028 3822 1234 hoặc 0909 123 456).');
      return;
    }

    setSavingContact(true);
    try {
      await onSaveContact({
        mst: resolvedMstKey,
        email: canEditEmail ? emailInput.trim() : undefined,
        phone: canEditPhone ? phoneInput.trim() : undefined,
        note: noteInput.trim(),
        saveEmail: canEditEmail,
        savePhone: canEditPhone,
      });
      setEditingContact(false);
    } catch (err) {
      setContactError(
        err instanceof Error ? err.message : 'Không thể lưu thông tin liên hệ nội bộ.',
      );
    } finally {
      setSavingContact(false);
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
    { label: 'Mã ngành chính', value: res?.nganhNgheChinh || '—' },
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

  const lastUpdater = internalEmail?.updatedByEmail || internalPhone?.updatedByEmail || '';
  const lastUpdatedAtMs = Math.max(
    internalEmail?.updatedAtMs || 0,
    internalPhone?.updatedAtMs || 0,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end bg-slate-900/40"
      role="dialog"
      aria-modal="true"
      aria-label="Chi tiết thông tin Mã số thuế"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full sm:max-w-xl h-[92dvh] sm:h-full rounded-t-2xl sm:rounded-none border-t sm:border-t-0 sm:border-l border-slate-200 flex flex-col shadow-2xl overflow-hidden">
        {/* Thanh nắm trượt trên mobile */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-0.5 shrink-0">
          <div className="w-10 h-1 rounded-full bg-slate-300" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 py-3 sm:py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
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
            className="min-h-[40px] min-w-[40px] -mr-1.5 -mt-1 inline-flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 sm:space-y-5">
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

          {/* Khối Thông tin liên hệ nội bộ (Email & Số điện thoại — bảo vệ theo phân quyền) */}
          {row.validationStatus !== 'SAI_CAU_TRUC' && resolvedMstKey && (
            <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/60">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  {permissions.canViewEmail || permissions.canViewPhone ? (
                    <Mail className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  )}
                  <span>Thông tin liên hệ doanh nghiệp</span>
                </div>
                {canEditAnyContact && !editingContact && (
                  <button
                    type="button"
                    onClick={() => setEditingContact(true)}
                    className="px-2.5 py-1 text-[11px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded inline-flex items-center gap-1 cursor-pointer"
                  >
                    <PencilLine className="w-3 h-3" />
                    {internalEmail || internalPhone ? 'Sửa liên hệ' : 'Nhập & lưu nội bộ'}
                  </button>
                )}
              </div>

              {!permissions.isSignedIn ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="text-[11px] text-slate-500 block">Email</span>
                      <span className="inline-flex items-center gap-1.5 text-slate-500 mt-0.5">
                        <Lock className="w-3 h-3 text-slate-400" />
                        <span className="font-mono blur-[2.5px] select-none">
                          {getMaskedEmailPlaceholder()}
                        </span>
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500 block">Số điện thoại</span>
                      <span className="inline-flex items-center gap-1.5 text-slate-500 mt-0.5">
                        <Lock className="w-3 h-3 text-slate-400" />
                        <span className="font-mono tabular-nums blur-[2.5px] select-none">
                          {getMaskedPhonePlaceholder()}
                        </span>
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Email và Số điện thoại được ẩn bảo vệ. Vui lòng đăng nhập Google để gửi yêu cầu mở quyền xem đầy đủ.
                  </p>
                  <button
                    type="button"
                    onClick={onRequestSignIn}
                    className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Đăng nhập Google để xem
                  </button>
                </div>
              ) : !permissions.canViewEmail && !permissions.canViewPhone ? (
                <div className="space-y-2.5 text-xs text-slate-600">
                  {ownAccessRequest?.status === 'PENDING' ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-amber-800 font-semibold">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        <span>Đã gửi yêu cầu — đang chờ quản trị viên duyệt</span>
                      </div>
                      {ownAccessRequest.note && (
                        <p className="text-[11px] text-slate-500 leading-relaxed">
                          Ghi chú của bạn: &ldquo;{ownAccessRequest.note}&rdquo;
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          onOpenAccessRequest({
                            defaultEmail: true,
                            defaultPhone: true,
                            mst: row.mstChuan || row.mstGoc,
                          })
                        }
                        className="min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Cập nhật yêu cầu
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-amber-800 font-medium">
                        <Lock className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {ownAccessRequest?.status === 'REJECTED'
                            ? 'Yêu cầu trước chưa được chấp thuận'
                            : 'Tài khoản hiện tại chưa được cấp quyền xem Email & Số điện thoại'}
                        </span>
                      </div>
                      {ownAccessRequest?.status === 'REJECTED' && ownAccessRequest.adminNote && (
                        <p className="text-[11px] text-red-700 leading-relaxed">
                          Phản hồi quản trị: {ownAccessRequest.adminNote}
                        </p>
                      )}
                      <p className="text-[11px] text-slate-500 leading-relaxed">
                        Gửi yêu cầu kèm ghi chú ngắn để quản trị viên kích hoạt quyền <strong>Xem Email</strong> và <strong>Xem SĐT</strong> cho tài khoản của bạn.
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenAccessRequest({
                            defaultEmail: true,
                            defaultPhone: true,
                            mst: row.mstChuan || row.mstGoc,
                          })
                        }
                        className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {ownAccessRequest?.status === 'REJECTED'
                          ? 'Gửi lại yêu cầu mở quyền'
                          : 'Gửi yêu cầu mở quyền'}
                      </button>
                    </div>
                  )}
                </div>
              ) : editingContact && canEditAnyContact ? (
                <form onSubmit={handleSubmitContact} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Email doanh nghiệp
                      </label>
                      {canEditEmail ? (
                        <input
                          type="email"
                          value={emailInput}
                          onChange={(e) => {
                            setEmailInput(e.target.value);
                            if (contactError) setContactError('');
                          }}
                          placeholder="ketoan@doanhnghiep.vn"
                          className="w-full h-10 sm:h-8 px-2.5 text-sm sm:text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
                        />
                      ) : (
                        <div className="px-2.5 py-2 sm:py-1.5 text-xs bg-slate-100 border border-slate-200 rounded-md text-slate-500 inline-flex items-center gap-1.5 w-full">
                          <Lock className="w-3 h-3" />
                          Không có quyền sửa Email
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Số điện thoại
                      </label>
                      {canEditPhone ? (
                        <input
                          type="text"
                          value={phoneInput}
                          onChange={(e) => {
                            setPhoneInput(e.target.value);
                            if (contactError) setContactError('');
                          }}
                          placeholder="028 3822 1234 hoặc 0909..."
                          className="w-full h-10 sm:h-8 px-2.5 text-sm sm:text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
                        />
                      ) : (
                        <div className="px-2.5 py-2 sm:py-1.5 text-xs bg-slate-100 border border-slate-200 rounded-md text-slate-500 inline-flex items-center gap-1.5 w-full">
                          <Lock className="w-3 h-3" />
                          Không có quyền sửa SĐT
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                      Ghi chú liên hệ nội bộ (tùy chọn)
                    </label>
                    <input
                      type="text"
                      maxLength={300}
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder="VD: Chị Hương — Kế toán trưởng phụ trách hóa đơn"
                      className="w-full h-10 sm:h-8 px-2.5 text-sm sm:text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  {contactError && (
                    <div className="flex items-center gap-1.5 text-xs text-red-700">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{contactError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={savingContact}
                      onClick={() => {
                        setEditingContact(false);
                        setContactError('');
                        setEmailInput(effectiveEmail);
                        setPhoneInput(effectivePhone);
                        setNoteInput(effectiveNote);
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                    >
                      Hủy
                    </button>
                    <button
                      type="submit"
                      disabled={savingContact}
                      className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-400 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {savingContact ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      Lưu kho nội bộ
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-2.5 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <span className="text-[11px] text-slate-500 flex items-center gap-1">
                        <Mail className="w-3 h-3" />
                        Email
                      </span>
                      {permissions.canViewEmail ? (
                        effectiveEmail ? (
                          <div className="mt-0.5 space-y-0.5">
                            <a
                              href={`mailto:${effectiveEmail}`}
                              className="font-medium text-blue-700 hover:underline break-all"
                            >
                              {effectiveEmail}
                            </a>
                            <div className="text-[10px] text-slate-500">
                              {internalEmail?.email ? 'Lưu nội bộ' : 'Từ nguồn tra cứu'}
                            </div>
                          </div>
                        ) : (
                          <div className="mt-0.5 text-slate-400">Chưa có dữ liệu</div>
                        )
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenAccessRequest({
                              defaultEmail: true,
                              defaultPhone: !permissions.canViewPhone,
                              mst: row.mstChuan || row.mstGoc,
                            })
                          }
                          className="mt-0.5 inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                        >
                          <Lock className="w-3 h-3 shrink-0" />
                          <span>Yêu cầu mở quyền xem Email</span>
                        </button>
                      )}
                    </div>

                    <div>
                      <span className="text-[11px] text-slate-500 flex items-center gap-1">
                        <Phone className="w-3 h-3" />
                        Số điện thoại
                      </span>
                      {permissions.canViewPhone ? (
                        effectivePhone ? (
                          <div className="mt-0.5 space-y-0.5">
                            <div className="font-mono tabular-nums font-medium text-slate-900">
                              {effectivePhone}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {internalPhone?.phone ? 'Lưu nội bộ' : 'Từ nguồn tra cứu'}
                            </div>
                          </div>
                        ) : (
                          <div className="mt-0.5 text-slate-400">Chưa có dữ liệu</div>
                        )
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenAccessRequest({
                              defaultEmail: !permissions.canViewEmail,
                              defaultPhone: true,
                              mst: row.mstChuan || row.mstGoc,
                            })
                          }
                          className="mt-0.5 inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                        >
                          <Lock className="w-3 h-3 shrink-0" />
                          <span>Yêu cầu mở quyền xem SĐT</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {effectiveNote && (
                    <div className="text-[11px] text-slate-600 pt-1 border-t border-slate-200/80">
                      <span className="text-slate-400">Ghi chú nội bộ: </span>
                      <span>{effectiveNote}</span>
                    </div>
                  )}

                  {lastUpdater && lastUpdatedAtMs > 0 && (
                    <div className="text-[10px] text-slate-400 font-mono">
                      Cập nhật nội bộ bởi {lastUpdater} ·{' '}
                      {new Date(lastUpdatedAtMs).toLocaleString('vi-VN', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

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
        <div className="px-4 sm:px-5 py-3 pb-safe sm:py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopyAll}
            className="min-h-[40px] sm:min-h-0 px-3 sm:px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-700" />
                Đã sao chép
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Sao chép</span>
                <span className="hidden sm:inline">toàn bộ</span>
              </>
            )}
          </button>

          <div className="flex items-center gap-2">
            {onRetryRow && row.validationStatus !== 'SAI_CAU_TRUC' && (
              <button
                type="button"
                disabled={queueRunning}
                onClick={() => onRetryRow(row)}
                className="min-h-[40px] sm:min-h-0 px-3 sm:px-3.5 py-2 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 disabled:opacity-40 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
                Tra mới lại
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
            >
              Đóng
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
