import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  ShieldCheck,
  UserPlus,
  Search,
  Trash2,
  Loader2,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  AlertCircle,
  Mail,
  Phone,
  FileSpreadsheet,
  PencilLine,
  Database,
  Users,
  Inbox,
} from 'lucide-react';
import type {
  AccessRequestRecord,
  AppSettings,
  CompanyEmailRecord,
  CompanyPhoneRecord,
  MemberPermissionRecord,
} from '../types';
import {
  deleteMemberPermission,
  patchMemberPermission,
  subscribeAllMemberPermissions,
  upsertMemberPermission,
} from '../services/permissionsService';
import { AccessRequestsPanel } from './AccessRequestsPanel';
import { BulkContactImportPanel } from './BulkContactImportPanel';
import { D1DirectoryPanel } from './D1DirectoryPanel';
import {
  isValidEmailKey,
  normalizeEmailKey,
  PRIMARY_ADMIN_EMAIL,
} from '../utils/contactMasker';

interface PermissionsModalProps {
  isOpen: boolean;
  adminEmail: string;
  settings: AppSettings;
  accessRequests: AccessRequestRecord[];
  pendingRequestCount: number;
  onClose: () => void;
  onNotify: (type: 'ok' | 'err' | 'info', message: string) => void;
  onContactsImported?: (
    emails: Record<string, CompanyEmailRecord>,
    phones: Record<string, CompanyPhoneRecord>,
  ) => void;
}

type StatusFilter = 'all' | 'active' | 'paused';
type AdminModalTab = 'requests' | 'permissions' | 'd1' | 'import';

interface ToggleSwitchProps {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}

const PermissionSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  disabled,
  label,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
      checked
        ? 'bg-blue-700 border-blue-700'
        : 'bg-slate-200 border-slate-300 hover:bg-slate-300'
    }`}
  >
    <span
      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
        checked ? 'translate-x-4' : 'translate-x-0.5'
      }`}
    />
  </button>
);

export const PermissionsModal: React.FC<PermissionsModalProps> = ({
  isOpen,
  adminEmail,
  settings,
  accessRequests,
  pendingRequestCount,
  onClose,
  onNotify,
  onContactsImported,
}) => {
  const [activeTab, setActiveTab] = useState<AdminModalTab>('permissions');
  const [members, setMembers] = useState<MemberPermissionRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState('');

  // Form thêm tài khoản con
  const [newEmail, setNewEmail] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newCanViewEmail, setNewCanViewEmail] = useState(true);
  const [newCanViewPhone, setNewCanViewPhone] = useState(true);
  const [newCanExportExcel, setNewCanExportExcel] = useState(false);
  const [newCanEditContact, setNewCanEditContact] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // Bộ lọc & thao tác trên bảng
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [confirmDeleteEmail, setConfirmDeleteEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (pendingRequestCount > 0) {
      setActiveTab('requests');
    }
  }, [isOpen, pendingRequestCount]);

  useEffect(() => {
    if (!isOpen) return;
    setLoadingList(true);
    setListError('');
    const unsub = subscribeAllMemberPermissions(
      (list) => {
        setMembers(list);
        setLoadingList(false);
      },
      () => {
        setListError('Không thể tải danh sách tài khoản con từ Firestore. Vui lòng kiểm tra kết nối mạng.');
        setLoadingList(false);
      },
    );
    return () => unsub();
  }, [isOpen]);

  const counts = useMemo(() => {
    const active = members.filter((m) => m.active).length;
    return {
      total: members.length,
      active,
      paused: members.length - active,
    };
  }, [members]);

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (statusFilter === 'active' && !m.active) return false;
      if (statusFilter === 'paused' && m.active) return false;
      if (!q) return true;
      return (
        m.email.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q)
      );
    });
  }, [members, searchQuery, statusFilter]);

  if (!isOpen) return null;

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const normalized = normalizeEmailKey(newEmail);
    if (!isValidEmailKey(normalized)) {
      setFormError('Vui lòng nhập địa chỉ Gmail hợp lệ (VD: ketoan1@gmail.com).');
      return;
    }
    if (normalized === PRIMARY_ADMIN_EMAIL) {
      setFormError('Tài khoản này là tài khoản quản trị chính, không cần thêm làm tài khoản con.');
      return;
    }

    setSubmitting(true);
    try {
      await upsertMemberPermission(
        {
          email: normalized,
          displayName: newDisplayName.trim(),
          active: true,
          canViewEmail: newCanViewEmail,
          canViewPhone: newCanViewPhone,
          canExportExcel: newCanExportExcel,
          canEditContact: newCanEditContact,
        },
        adminEmail,
      );
      setNewEmail('');
      setNewDisplayName('');
      setNewCanViewEmail(true);
      setNewCanViewPhone(true);
      setNewCanExportExcel(false);
      setNewCanEditContact(false);
      onNotify('ok', `Đã cấp quyền cho tài khoản con ${normalized}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể lưu phân quyền cho tài khoản này.';
      setFormError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handlePatchFlag = async (
    email: string,
    patch: Partial<
      Pick<
        MemberPermissionRecord,
        'active' | 'canViewEmail' | 'canViewPhone' | 'canExportExcel' | 'canEditContact'
      >
    >,
  ) => {
    setBusyEmail(email);
    try {
      await patchMemberPermission(email, patch, adminEmail);
    } catch {
      onNotify('err', `Không thể cập nhật quyền cho ${email}. Vui lòng thử lại.`);
    } finally {
      setBusyEmail(null);
    }
  };

  const handleDelete = async (email: string) => {
    setBusyEmail(email);
    try {
      await deleteMemberPermission(email);
      setConfirmDeleteEmail(null);
      onNotify('info', `Đã thu hồi và xóa tài khoản con ${email}.`);
    } catch {
      onNotify('err', `Không thể xóa tài khoản con ${email}.`);
    } finally {
      setBusyEmail(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Quản lý phân quyền tài khoản con"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-5xl max-h-[90vh] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-md bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-blue-700" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Quản trị phân quyền & Kho danh bạ bảo mật
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Phân quyền tài khoản con hoặc nạp danh bạ Email/SĐT từ DBeaver.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng quản trị phân quyền và danh bạ"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Thanh chuyển Tab */}
        <div className="px-4 sm:px-5 pt-2.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('requests')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'requests'
                ? 'border-blue-700 text-blue-700 bg-white rounded-t-md'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Inbox className="w-3.5 h-3.5" />
            <span>Yêu cầu cấp quyền</span>
            {pendingRequestCount > 0 && (
              <span className="font-mono tabular-nums text-[11px] font-bold text-amber-700">
                ({pendingRequestCount})
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('permissions')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'permissions'
                ? 'border-blue-700 text-blue-700 bg-white rounded-t-md'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Phân quyền tài khoản con ({counts.total})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('d1')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'd1'
                ? 'border-blue-700 text-blue-700 bg-white rounded-t-md'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            Kho D1 (586K+ DN · 0 VNĐ)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('import')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'import'
                ? 'border-blue-700 text-blue-700 bg-white rounded-t-md'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            Nạp danh bạ Email/SĐT (Firestore)
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
          {activeTab === 'requests' ? (
            <AccessRequestsPanel
              requests={accessRequests}
              adminEmail={adminEmail}
              onNotify={onNotify}
            />
          ) : activeTab === 'd1' ? (
            <D1DirectoryPanel settings={settings} onNotify={onNotify} />
          ) : activeTab === 'import' ? (
            <BulkContactImportPanel
              adminEmail={adminEmail}
              onNotify={onNotify}
              onContactsImported={(emails, phones) => onContactsImported?.(emails, phones)}
            />
          ) : (
            <>
          {/* Form thêm tài khoản con */}
          <form
            onSubmit={handleAddMember}
            className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <UserPlus className="w-4 h-4 text-blue-700" />
                Thêm hoặc cập nhật tài khoản con theo địa chỉ Gmail
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                Tổng: <strong className="text-slate-800">{counts.total}</strong> · Hoạt động:{' '}
                <strong className="text-emerald-700">{counts.active}</strong> · Tạm khóa:{' '}
                <strong className="text-amber-700">{counts.paused}</strong>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <div className="md:col-span-5">
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Gmail tài khoản con <span className="text-red-600">*</span>
                </label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => {
                    setNewEmail(e.target.value);
                    if (formError) setFormError('');
                  }}
                  placeholder="vd: nhanvien.ketoan@gmail.com"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Tên nhân sự / Bộ phận (tùy chọn)
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  placeholder="VD: Nguyễn Lan — Kế toán thuế"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="md:col-span-3 flex items-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-400 rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UserPlus className="w-3.5 h-3.5" />
                  )}
                  Thêm & Cấp quyền
                </button>
              </div>
            </div>

            {/* 4 quyền chi tiết mặc định cho tài khoản mới */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 text-xs text-slate-700">
              <span className="text-[11px] font-semibold text-slate-500">Quyền ban đầu:</span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newCanViewEmail}
                  onChange={(e) => setNewCanViewEmail(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <Mail className="w-3.5 h-3.5 text-slate-500" />
                Xem Email
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newCanViewPhone}
                  onChange={(e) => setNewCanViewPhone(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <Phone className="w-3.5 h-3.5 text-slate-500" />
                Xem SĐT
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newCanExportExcel}
                  onChange={(e) => setNewCanExportExcel(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" />
                Xuất Excel
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newCanEditContact}
                  onChange={(e) => setNewCanEditContact(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <PencilLine className="w-3.5 h-3.5 text-slate-500" />
                Sửa liên hệ nội bộ
              </label>
            </div>

            {formError && (
              <div className="flex items-center gap-1.5 text-xs text-red-700 pt-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{formError}</span>
              </div>
            )}
          </form>

          {/* Thanh lọc & tìm kiếm tài khoản con */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-1">
              {(
                [
                  { key: 'all', label: `Tất cả (${counts.total})` },
                  { key: 'active', label: `Đang hoạt động (${counts.active})` },
                  { key: 'paused', label: `Tạm khóa (${counts.paused})` },
                ] as Array<{ key: StatusFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStatusFilter(tab.key)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    statusFilter === tab.key
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative sm:w-72">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm theo Gmail hoặc tên nhân sự..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          {listError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{listError}</span>
            </div>
          )}

          {/* Bảng danh sách tài khoản con */}
          <div className="border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                  <th className="px-3.5 py-2.5 min-w-[230px]">Tài khoản con (Gmail)</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">Trạng thái</th>
                  <th className="px-3 py-2.5 text-center whitespace-nowrap">Xem Email</th>
                  <th className="px-3 py-2.5 text-center whitespace-nowrap">Xem SĐT</th>
                  <th className="px-3 py-2.5 text-center whitespace-nowrap">Xuất Excel</th>
                  <th className="px-3 py-2.5 text-center whitespace-nowrap">Sửa liên hệ</th>
                  <th className="px-3 py-2.5 text-right whitespace-nowrap">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {loadingList ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                        Đang tải danh sách tài khoản con...
                      </span>
                    </td>
                  </tr>
                ) : filteredMembers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      {members.length === 0 ? (
                        <div className="space-y-1">
                          <p className="font-medium text-slate-700">
                            Chưa có tài khoản con nào được phân quyền
                          </p>
                          <p className="text-xs text-slate-500">
                            Nhập Gmail nhân sự ở khung phía trên để cấp quyền xem Email, Số điện thoại hoặc Xuất Excel.
                          </p>
                        </div>
                      ) : (
                        <p>Không tìm thấy tài khoản con nào khớp bộ lọc.</p>
                      )}
                    </td>
                  </tr>
                ) : (
                  filteredMembers.map((member) => {
                    const isBusy = busyEmail === member.email;
                    const isConfirmingDelete = confirmDeleteEmail === member.email;
                    return (
                      <tr
                        key={member.email}
                        className={`transition-colors ${
                          member.active
                            ? 'bg-white hover:bg-slate-50/80'
                            : 'bg-slate-50/70 text-slate-500'
                        }`}
                      >
                        <td className="px-3.5 py-2.5">
                          <div className="font-mono text-xs font-medium text-slate-900">
                            {member.email}
                          </div>
                          {member.displayName && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {member.displayName}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {member.active ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              Hoạt động
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700">
                              <PauseCircle className="w-3.5 h-3.5 shrink-0" />
                              Tạm khóa
                            </span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 text-center">
                          <PermissionSwitch
                            checked={member.canViewEmail}
                            disabled={isBusy || !member.active}
                            label={`Bật/tắt quyền Xem Email cho ${member.email}`}
                            onChange={(next) =>
                              void handlePatchFlag(member.email, { canViewEmail: next })
                            }
                          />
                        </td>

                        <td className="px-3 py-2.5 text-center">
                          <PermissionSwitch
                            checked={member.canViewPhone}
                            disabled={isBusy || !member.active}
                            label={`Bật/tắt quyền Xem SĐT cho ${member.email}`}
                            onChange={(next) =>
                              void handlePatchFlag(member.email, { canViewPhone: next })
                            }
                          />
                        </td>

                        <td className="px-3 py-2.5 text-center">
                          <PermissionSwitch
                            checked={member.canExportExcel}
                            disabled={isBusy || !member.active}
                            label={`Bật/tắt quyền Xuất Excel cho ${member.email}`}
                            onChange={(next) =>
                              void handlePatchFlag(member.email, { canExportExcel: next })
                            }
                          />
                        </td>

                        <td className="px-3 py-2.5 text-center">
                          <PermissionSwitch
                            checked={member.canEditContact}
                            disabled={isBusy || !member.active}
                            label={`Bật/tắt quyền Sửa liên hệ nội bộ cho ${member.email}`}
                            onChange={(next) =>
                              void handlePatchFlag(member.email, { canEditContact: next })
                            }
                          />
                        </td>

                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handlePatchFlag(member.email, { active: !member.active })
                              }
                              title={member.active ? 'Tạm khóa toàn bộ quyền' : 'Kích hoạt lại tài khoản'}
                              className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200 rounded inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                            >
                              {member.active ? (
                                <>
                                  <PauseCircle className="w-3 h-3" />
                                  Khóa
                                </>
                              ) : (
                                <>
                                  <PlayCircle className="w-3 h-3 text-emerald-700" />
                                  Mở lại
                                </>
                              )}
                            </button>

                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDelete(member.email)}
                                  className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer"
                                >
                                  Xóa ngay
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteEmail(null)}
                                  className="px-1.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
                                >
                                  Hủy
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteEmail(member.email)}
                                title="Xóa tài khoản con"
                                aria-label={`Xóa ${member.email}`}
                                className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Lưu ý bảo mật: Tài khoản con chỉ xuất được cột Email/SĐT trong file Excel khi đồng thời được bật quyền{' '}
            <strong>Xuất Excel</strong> và quyền xem mục tương ứng (<strong>Xem Email</strong> / <strong>Xem SĐT</strong>). Quyền <strong>Sửa liên hệ</strong> chỉ cho phép cập nhật mục mà tài khoản đó có quyền xem.
          </p>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end rounded-b-lg">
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
  );
};
