import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Inbox,
  Loader2,
  Mail,
  PencilLine,
  Phone,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AccessRequestRecord, AccessRequestStatus } from '../types';
import {
  approveAccessRequestAtomic,
  deleteAccessRequest,
  rejectAccessRequest,
} from '../services/accessRequestService';

interface DraftPermissionFlags {
  canViewEmail: boolean;
  canViewPhone: boolean;
  canExportExcel: boolean;
  canEditContact: boolean;
}

interface AccessRequestsPanelProps {
  requests: AccessRequestRecord[];
  adminEmail: string;
  onNotify: (type: 'ok' | 'err' | 'info', text: string) => void;
}

export const AccessRequestsPanel: React.FC<AccessRequestsPanelProps> = ({
  requests,
  adminEmail,
  onNotify,
}) => {
  const [statusFilter, setStatusFilter] = useState<'ALL' | AccessRequestStatus>('PENDING');
  const [searchQuery, setSearchQuery] = useState('');
  const [draftPerms, setDraftPerms] = useState<Record<string, DraftPermissionFlags>>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [confirmDeleteEmail, setConfirmDeleteEmail] = useState<string | null>(null);

  const counts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const r of requests) {
      if (r.status === 'PENDING') pending += 1;
      else if (r.status === 'APPROVED') approved += 1;
      else if (r.status === 'REJECTED') rejected += 1;
    }
    return { total: requests.length, pending, approved, rejected };
  }, [requests]);

  const filteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (q) {
        const hay = `${r.email} ${r.displayName} ${r.note} ${r.requestedMst} ${r.adminNote}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [requests, statusFilter, searchQuery]);

  const getFlags = (req: AccessRequestRecord): DraftPermissionFlags => {
    return (
      draftPerms[req.email] || {
        canViewEmail: req.requestedEmail,
        canViewPhone: req.requestedPhone,
        canExportExcel: req.requestedExport,
        canEditContact: false,
      }
    );
  };

  const toggleFlag = (
    req: AccessRequestRecord,
    key: keyof DraftPermissionFlags,
  ) => {
    const current = getFlags(req);
    setDraftPerms((prev) => ({
      ...prev,
      [req.email]: {
        ...current,
        [key]: !current[key],
      },
    }));
  };

  const handleApprove = async (req: AccessRequestRecord) => {
    const flags = getFlags(req);
    if (
      !flags.canViewEmail &&
      !flags.canViewPhone &&
      !flags.canExportExcel &&
      !flags.canEditContact
    ) {
      onNotify('err', 'Vui lòng chọn ít nhất một quyền trước khi duyệt.');
      return;
    }

    setBusyEmail(req.email);
    try {
      await approveAccessRequestAtomic({
        requestEmail: req.email,
        displayName: req.displayName,
        canViewEmail: flags.canViewEmail,
        canViewPhone: flags.canViewPhone,
        canExportExcel: flags.canExportExcel,
        canEditContact: flags.canEditContact,
        adminEmail,
        adminNote: draftNotes[req.email] ?? '',
      });
      onNotify('ok', `Đã duyệt và cấp quyền tức thì cho tài khoản ${req.email}.`);
    } catch (err) {
      onNotify(
        'err',
        err instanceof Error ? err.message : `Không thể duyệt yêu cầu của ${req.email}.`,
      );
    } finally {
      setBusyEmail(null);
    }
  };

  const handleReject = async (req: AccessRequestRecord) => {
    setBusyEmail(req.email);
    try {
      await rejectAccessRequest({
        requestEmail: req.email,
        adminEmail,
        adminNote: draftNotes[req.email] ?? '',
      });
      onNotify('info', `Đã từ chối yêu cầu mở quyền của ${req.email}.`);
    } catch {
      onNotify('err', `Không thể từ chối yêu cầu của ${req.email}.`);
    } finally {
      setBusyEmail(null);
    }
  };

  const handleDelete = async (email: string) => {
    setBusyEmail(email);
    try {
      await deleteAccessRequest(email);
      setConfirmDeleteEmail(null);
      onNotify('info', `Đã xóa bản ghi yêu cầu của ${email}.`);
    } catch {
      onNotify('err', `Không thể xóa bản ghi yêu cầu của ${email}.`);
    } finally {
      setBusyEmail(null);
    }
  };

  const formatTime = (ms: number) => {
    if (!ms) return '—';
    return new Date(ms).toLocaleString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="space-y-4">
      {/* Bộ lọc trạng thái & tìm kiếm */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1 text-xs">
          {(
            [
              { id: 'PENDING', label: `Chờ duyệt (${counts.pending})` },
              { id: 'APPROVED', label: `Đã duyệt (${counts.approved})` },
              { id: 'REJECTED', label: `Từ chối (${counts.rejected})` },
              { id: 'ALL', label: `Tất cả (${counts.total})` },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStatusFilter(item.id)}
              className={`min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                statusFilter === item.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm Gmail, tên, ghi chú..."
            className="w-full h-10 sm:h-8 pl-8 pr-3 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          />
        </div>
      </div>

      {/* Danh sách yêu cầu */}
      {filteredRequests.length === 0 ? (
        <div className="py-12 px-4 text-center border border-slate-200 rounded-lg space-y-1.5">
          <Inbox className="w-7 h-7 text-slate-300 mx-auto" />
          <div className="text-sm font-semibold text-slate-700">
            {statusFilter === 'PENDING'
              ? 'Hiện chưa có yêu cầu nào đang chờ duyệt'
              : 'Không có yêu cầu nào khớp bộ lọc'}
          </div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Khi người dùng đăng nhập Google và gửi yêu cầu mở quyền xem Email/SĐT hoặc Xuất Excel, yêu cầu sẽ xuất hiện ngay tại đây.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredRequests.map((req) => {
            const flags = getFlags(req);
            const isBusy = busyEmail === req.email;
            const noteVal = draftNotes[req.email] ?? req.adminNote ?? '';

            return (
              <div
                key={req.email}
                className={`border rounded-lg p-3.5 sm:p-4 space-y-3 text-xs transition-colors ${
                  req.status === 'PENDING'
                    ? 'bg-white border-amber-200/90'
                    : 'bg-slate-50/60 border-slate-200'
                }`}
              >
                {/* Hàng đầu: Tài khoản + Trạng thái + Thời gian */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono font-semibold text-slate-900 break-all">
                        {req.email}
                      </span>
                      {req.displayName && (
                        <span className="text-slate-500">· {req.displayName}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                      <span>Gửi lúc: {formatTime(req.updatedAtMs)}</span>
                      {req.requestedMst && (
                        <>
                          <span>·</span>
                          <span>
                            MST đang xem: <strong className="text-slate-700">{req.requestedMst}</strong>
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {req.status === 'PENDING' ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                        <Clock className="w-3.5 h-3.5" />
                        Chờ duyệt
                      </span>
                    ) : req.status === 'APPROVED' ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Đã duyệt
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                        <XCircle className="w-3.5 h-3.5" />
                        Đã từ chối
                      </span>
                    )}
                  </div>
                </div>

                {/* Ghi chú từ người dùng */}
                {req.note && (
                  <div className="px-3 py-2 rounded-md bg-slate-50 border border-slate-200/80 text-slate-700 leading-relaxed">
                    <span className="text-[11px] font-medium text-slate-500 mr-1.5">
                      Ghi chú người gửi:
                    </span>
                    {req.note}
                  </div>
                )}

                {/* Chọn nhanh từng quyền sẽ cấp khi duyệt */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-600">
                    Chọn quyền cấp cho tài khoản này:
                  </div>
                  <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
                    <label className="min-h-[38px] sm:min-h-0 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={flags.canViewEmail}
                        onChange={() => toggleFlag(req, 'canViewEmail')}
                        className="w-4 h-4 rounded border-slate-300 text-blue-700"
                      />
                      <Mail className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span className="text-slate-800 font-medium">Xem Email</span>
                    </label>

                    <label className="min-h-[38px] sm:min-h-0 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={flags.canViewPhone}
                        onChange={() => toggleFlag(req, 'canViewPhone')}
                        className="w-4 h-4 rounded border-slate-300 text-blue-700"
                      />
                      <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="text-slate-800 font-medium">Xem SĐT</span>
                    </label>

                    <label className="min-h-[38px] sm:min-h-0 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={flags.canExportExcel}
                        onChange={() => toggleFlag(req, 'canExportExcel')}
                        className="w-4 h-4 rounded border-slate-300 text-blue-700"
                      />
                      <FileSpreadsheet className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                      <span className="text-slate-800 font-medium">Xuất Excel</span>
                    </label>

                    <label className="min-h-[38px] sm:min-h-0 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={flags.canEditContact}
                        onChange={() => toggleFlag(req, 'canEditContact')}
                        className="w-4 h-4 rounded border-slate-300 text-blue-700"
                      />
                      <PencilLine className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                      <span className="text-slate-800 font-medium">Sửa liên hệ</span>
                    </label>
                  </div>
                </div>

                {/* Ghi chú phản hồi & Nút xử lý */}
                <div className="pt-1 flex flex-col sm:flex-row sm:items-center gap-2">
                  <input
                    type="text"
                    maxLength={300}
                    value={noteVal}
                    onChange={(e) =>
                      setDraftNotes((prev) => ({ ...prev, [req.email]: e.target.value }))
                    }
                    placeholder="Ghi chú phản hồi hoặc lý do từ chối (tùy chọn)..."
                    className="flex-1 h-10 sm:h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleApprove(req)}
                      className="flex-1 sm:flex-none min-h-[40px] sm:min-h-0 sm:h-8 px-3.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      {req.status === 'APPROVED' ? 'Cập nhật quyền' : 'Duyệt & Cấp quyền'}
                    </button>

                    {req.status === 'PENDING' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleReject(req)}
                        className="min-h-[40px] sm:min-h-0 sm:h-8 px-3 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-60 rounded-md inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Từ chối
                      </button>
                    )}

                    {confirmDeleteEmail === req.email ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(req.email)}
                          className="min-h-[36px] sm:min-h-0 sm:h-8 px-2.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer"
                        >
                          Xóa
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteEmail(null)}
                          className="min-h-[36px] sm:min-h-0 sm:h-8 px-2 text-xs text-slate-500 cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteEmail(req.email)}
                        aria-label={`Xóa yêu cầu của ${req.email}`}
                        className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 sm:h-8 px-2 inline-flex items-center justify-center text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
