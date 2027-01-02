import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Loader2,
  Mail,
  Phone,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AccessRequestRecord, EffectivePermissions } from '../types';
import { submitAccessRequest } from '../services/accessRequestService';

export interface AccessRequestModalPreset {
  defaultEmail?: boolean;
  defaultPhone?: boolean;
  defaultExport?: boolean;
  mst?: string;
}

interface AccessRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  userEmail: string;
  userUid: string;
  userDisplayName: string;
  permissions: EffectivePermissions;
  ownAccessRequest: AccessRequestRecord | null;
  preset?: AccessRequestModalPreset | null;
  onNotify: (type: 'ok' | 'err' | 'info', text: string) => void;
}

export const AccessRequestModal: React.FC<AccessRequestModalProps> = ({
  isOpen,
  onClose,
  userEmail,
  userUid,
  userDisplayName,
  permissions,
  ownAccessRequest,
  preset,
  onNotify,
}) => {
  const [reqEmail, setReqEmail] = useState(true);
  const [reqPhone, setReqPhone] = useState(true);
  const [reqExport, setReqExport] = useState(false);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    if (ownAccessRequest && ownAccessRequest.status === 'PENDING') {
      setReqEmail(ownAccessRequest.requestedEmail || Boolean(preset?.defaultEmail));
      setReqPhone(ownAccessRequest.requestedPhone || Boolean(preset?.defaultPhone));
      setReqExport(ownAccessRequest.requestedExport || Boolean(preset?.defaultExport));
      setNote(ownAccessRequest.note || '');
    } else {
      setReqEmail(
        preset?.defaultEmail !== undefined ? preset.defaultEmail : !permissions.canViewEmail,
      );
      setReqPhone(
        preset?.defaultPhone !== undefined ? preset.defaultPhone : !permissions.canViewPhone,
      );
      setReqExport(
        preset?.defaultExport !== undefined ? preset.defaultExport : false,
      );
      setNote(ownAccessRequest?.note || '');
    }
  }, [isOpen, ownAccessRequest, preset, permissions.canViewEmail, permissions.canViewPhone]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!reqEmail && !reqPhone && !reqExport) {
      setErrorMsg('Vui lòng chọn ít nhất một quyền muốn đề nghị mở.');
      return;
    }

    setSubmitting(true);
    try {
      await submitAccessRequest({
        userEmail,
        uid: userUid,
        displayName: userDisplayName,
        requestedEmail: reqEmail,
        requestedPhone: reqPhone,
        requestedExport: reqExport,
        requestedMst: preset?.mst || ownAccessRequest?.requestedMst || '',
        note,
      });
      onNotify(
        'ok',
        ownAccessRequest?.status === 'PENDING'
          ? 'Đã cập nhật yêu cầu mở quyền gửi tới quản trị viên.'
          : 'Đã gửi yêu cầu mở quyền thành công. Quản trị viên sẽ xem xét và cấp quyền cho tài khoản của bạn.',
      );
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể gửi yêu cầu lúc này. Vui lòng thử lại.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-3.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Gửi yêu cầu mở quyền xem thông tin liên hệ"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-md bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0 mt-0.5">
              <ShieldCheck className="w-4 h-4 text-blue-700" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-semibold text-slate-900">
                Yêu cầu mở quyền truy cập
              </h3>
              <p className="text-xs text-slate-500 mt-0.5 truncate font-mono">{userEmail}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại gửi yêu cầu"
            className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs">
          {/* Trạng thái yêu cầu hiện tại (nếu có) */}
          {ownAccessRequest?.status === 'PENDING' && (
            <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2">
              <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-semibold">Yêu cầu của bạn đang chờ quản trị viên duyệt</div>
                <div className="text-[11px] text-amber-800">
                  Khi được duyệt, quyền xem Email/SĐT sẽ tự động kích hoạt ngay mà không cần tải lại trang. Bạn có thể cập nhật lại nhu cầu hoặc ghi chú bên dưới.
                </div>
              </div>
            </div>
          )}

          {ownAccessRequest?.status === 'REJECTED' && (
            <div className="p-3 rounded-md bg-red-50 border border-red-200 text-red-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-semibold">Yêu cầu trước đó chưa được chấp thuận</div>
                {ownAccessRequest.adminNote && (
                  <div className="text-[11px] text-red-800">
                    Phản hồi: {ownAccessRequest.adminNote}
                  </div>
                )}
                <div className="text-[11px] text-red-700/90">
                  Bạn có thể bổ sung thông tin rõ hơn và gửi lại yêu cầu bên dưới.
                </div>
              </div>
            </div>
          )}

          {ownAccessRequest?.status === 'APPROVED' && (
            <div className="p-3 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-semibold">Tài khoản đã từng được duyệt quyền</div>
                <div className="text-[11px] text-emerald-800">
                  Nếu bạn cần mở thêm quyền khác (Email, SĐT hoặc Xuất Excel), hãy chọn bên dưới để gửi đề nghị bổ sung.
                </div>
              </div>
            </div>
          )}

          {/* Chọn các quyền cần mở */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-800">Chọn quyền đề nghị mở</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="min-h-[44px] px-3 py-2 rounded-md border border-slate-200 bg-slate-50/70 hover:bg-slate-50 flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={reqEmail}
                  onChange={(e) => setReqEmail(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700"
                />
                <Mail className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="font-medium text-slate-800">Xem Email</span>
              </label>

              <label className="min-h-[44px] px-3 py-2 rounded-md border border-slate-200 bg-slate-50/70 hover:bg-slate-50 flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={reqPhone}
                  onChange={(e) => setReqPhone(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700"
                />
                <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="font-medium text-slate-800">Xem SĐT</span>
              </label>

              <label className="min-h-[44px] px-3 py-2 rounded-md border border-slate-200 bg-slate-50/70 hover:bg-slate-50 flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={reqExport}
                  onChange={(e) => setReqExport(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700"
                />
                <FileSpreadsheet className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                <span className="font-medium text-slate-800">Xuất Excel</span>
              </label>
            </div>
          </div>

          {preset?.mst && (
            <div className="text-[11px] text-slate-500">
              MST đang tra cứu:{' '}
              <span className="font-mono tabular-nums font-semibold text-slate-800">
                {preset.mst}
              </span>
            </div>
          )}

          {/* Ghi chú ngắn */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor="access-request-note" className="text-xs font-semibold text-slate-800">
                Ghi chú gửi quản trị viên (tùy chọn)
              </label>
              <span className="text-[11px] font-mono tabular-nums text-slate-400">
                {note.length}/300
              </span>
            </div>
            <textarea
              id="access-request-note"
              rows={3}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="VD: Nguyễn Văn A — Kế toán Công ty ABC, cần xem Email/SĐT để đối chiếu hóa đơn đầu vào..."
              className="w-full p-2.5 text-sm sm:text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 resize-none"
            />
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Footer actions */}
          <div className="pt-2 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              {ownAccessRequest?.status === 'PENDING'
                ? 'Cập nhật yêu cầu'
                : 'Gửi yêu cầu mở quyền'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
