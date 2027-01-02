import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import type { AccessRequestRecord, AccessRequestStatus } from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  isValidEmailKey,
  normalizeEmailKey,
  PRIMARY_ADMIN_EMAIL,
} from '../utils/contactMasker';

function clampStr(val: unknown, maxLen: number): string {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function tsToMillis(ts: unknown): number {
  const t = ts as Timestamp | undefined;
  return t && typeof t.toMillis === 'function' ? t.toMillis() : Date.now();
}

function normalizeStatus(raw: unknown): AccessRequestStatus {
  if (raw === 'APPROVED' || raw === 'REJECTED' || raw === 'PENDING') {
    return raw;
  }
  return 'PENDING';
}

function mapDocToAccessRequest(
  docId: string,
  d: Record<string, unknown>,
): AccessRequestRecord {
  return {
    email: normalizeEmailKey(String(d.email || docId)),
    uid: clampStr(d.uid, 128),
    displayName: clampStr(d.displayName, 120),
    requestedEmail: Boolean(d.requestedEmail),
    requestedPhone: Boolean(d.requestedPhone),
    requestedExport: Boolean(d.requestedExport),
    requestedMst: clampStr(d.requestedMst, 20),
    note: clampStr(d.note, 300),
    status: normalizeStatus(d.status),
    adminNote: clampStr(d.adminNote, 300),
    resolvedBy: normalizeEmailKey(String(d.resolvedBy || '')),
    resolvedAtMs: typeof d.resolvedAtMs === 'number' && d.resolvedAtMs >= 0 ? d.resolvedAtMs : 0,
    createdAtMs: tsToMillis(d.createdAt),
    updatedAtMs: tsToMillis(d.updatedAt),
  };
}

/**
 * Lắng nghe trạng thái yêu cầu cấp quyền của chính tài khoản đang đăng nhập (/accessRequests/{emailKey}).
 */
export function subscribeOwnAccessRequest(
  userEmail: string,
  onUpdate: (req: AccessRequestRecord | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const emailKey = normalizeEmailKey(userEmail);
  if (!isValidEmailKey(emailKey) || emailKey === PRIMARY_ADMIN_EMAIL) {
    onUpdate(null);
    return () => {};
  }

  const ref = doc(db, 'accessRequests', emailKey);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      onUpdate(mapDocToAccessRequest(snap.id, snap.data() as Record<string, unknown>));
    },
    (error) => {
      console.error('Lỗi lắng nghe yêu cầu mở quyền:', error);
      onUpdate(null);
      onError?.(error);
    },
  );
}

/**
 * Dành riêng cho tài khoản quản trị chính:
 * Lắng nghe toàn bộ danh sách yêu cầu mở quyền theo thời gian thực (giới hạn 200 bản ghi).
 */
export function subscribeAllAccessRequests(
  onUpdate: (records: AccessRequestRecord[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'accessRequests'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((docSnap) =>
        mapDocToAccessRequest(docSnap.id, docSnap.data() as Record<string, unknown>),
      );
      list.sort((a, b) => {
        if (a.status === 'PENDING' && b.status !== 'PENDING') return -1;
        if (a.status !== 'PENDING' && b.status === 'PENDING') return 1;
        return b.updatedAtMs - a.updatedAtMs;
      });
      onUpdate(list);
    },
    (error) => {
      console.error('Lỗi tải danh sách yêu cầu cấp quyền:', error);
      onError?.(error);
    },
  );
}

export interface SubmitAccessRequestInput {
  userEmail: string;
  uid: string;
  displayName?: string;
  requestedEmail: boolean;
  requestedPhone: boolean;
  requestedExport: boolean;
  requestedMst?: string;
  note: string;
}

/**
 * Người dùng Google gửi mới hoặc cập nhật lại yêu cầu mở quyền xem Email/SĐT/Xuất Excel.
 */
export async function submitAccessRequest(input: SubmitAccessRequestInput): Promise<void> {
  const emailKey = normalizeEmailKey(input.userEmail);
  if (!isValidEmailKey(emailKey)) {
    throw new Error('Địa chỉ Gmail tài khoản hiện tại không hợp lệ.');
  }
  if (emailKey === PRIMARY_ADMIN_EMAIL) {
    throw new Error('Tài khoản quản trị chính đã có toàn quyền, không cần gửi yêu cầu.');
  }

  const uid = clampStr(input.uid, 128);
  if (!uid) {
    throw new Error('Không xác định được phiên đăng nhập Google. Vui lòng đăng nhập lại.');
  }

  const requestedEmail = Boolean(input.requestedEmail);
  const requestedPhone = Boolean(input.requestedPhone);
  const requestedExport = Boolean(input.requestedExport);
  if (!requestedEmail && !requestedPhone && !requestedExport) {
    throw new Error('Vui lòng chọn ít nhất một quyền cần mở.');
  }

  const path = `accessRequests/${emailKey}`;
  const ref = doc(db, 'accessRequests', emailKey);

  const mutablePayload = {
    displayName: clampStr(input.displayName, 120),
    requestedEmail,
    requestedPhone,
    requestedExport,
    requestedMst: clampStr(input.requestedMst, 20),
    note: clampStr(input.note, 300),
    status: 'PENDING' as const,
    adminNote: '',
    resolvedBy: '',
    resolvedAtMs: 0,
    updatedAt: serverTimestamp(),
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        email: emailKey,
        uid,
        ...mutablePayload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutablePayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface ApproveAccessRequestInput {
  requestEmail: string;
  displayName: string;
  canViewEmail: boolean;
  canViewPhone: boolean;
  canExportExcel: boolean;
  canEditContact: boolean;
  adminEmail: string;
  adminNote?: string;
}

/**
 * Quản trị chính duyệt yêu cầu và cấp quyền đồng thời (atomic batch write)
 * sang cả /memberPermissions/{emailKey} và /accessRequests/{emailKey}.
 */
export async function approveAccessRequestAtomic(
  input: ApproveAccessRequestInput,
): Promise<void> {
  const emailKey = normalizeEmailKey(input.requestEmail);
  const adminKey = normalizeEmailKey(input.adminEmail);

  if (!isValidEmailKey(emailKey) || emailKey === PRIMARY_ADMIN_EMAIL) {
    throw new Error('Email yêu cầu không hợp lệ.');
  }

  const memberRef = doc(db, 'memberPermissions', emailKey);
  const requestRef = doc(db, 'accessRequests', emailKey);
  const path = `accessRequests/${emailKey}`;

  try {
    const existingMember = await getDoc(memberRef);
    const batch = writeBatch(db);

    const memberMutable = {
      displayName: clampStr(input.displayName, 120),
      active: true,
      canViewEmail: Boolean(input.canViewEmail),
      canViewPhone: Boolean(input.canViewPhone),
      canExportExcel: Boolean(input.canExportExcel),
      canEditContact: Boolean(input.canEditContact),
      grantedBy: adminKey,
      updatedAt: serverTimestamp(),
    };

    if (!existingMember.exists()) {
      batch.set(memberRef, {
        email: emailKey,
        ...memberMutable,
        createdAt: serverTimestamp(),
      });
    } else {
      batch.update(memberRef, memberMutable);
    }

    batch.update(requestRef, {
      status: 'APPROVED',
      adminNote: clampStr(input.adminNote, 300),
      resolvedBy: adminKey,
      resolvedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Quản trị chính từ chối yêu cầu mở quyền (kèm ghi chú/lý do tùy chọn).
 */
export async function rejectAccessRequest(params: {
  requestEmail: string;
  adminEmail: string;
  adminNote?: string;
}): Promise<void> {
  const emailKey = normalizeEmailKey(params.requestEmail);
  const adminKey = normalizeEmailKey(params.adminEmail);
  if (!isValidEmailKey(emailKey)) return;

  const path = `accessRequests/${emailKey}`;
  try {
    await updateDoc(doc(db, 'accessRequests', emailKey), {
      status: 'REJECTED',
      adminNote: clampStr(params.adminNote, 300),
      resolvedBy: adminKey,
      resolvedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Quản trị chính xóa một hồ sơ yêu cầu đã xử lý.
 */
export async function deleteAccessRequest(requestEmail: string): Promise<void> {
  const emailKey = normalizeEmailKey(requestEmail);
  if (!isValidEmailKey(emailKey)) return;

  const path = `accessRequests/${emailKey}`;
  try {
    await deleteDoc(doc(db, 'accessRequests', emailKey));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
