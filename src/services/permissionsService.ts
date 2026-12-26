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
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import type { MemberPermissionRecord } from '../types';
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

function mapDocToPermission(docId: string, d: Record<string, unknown>): MemberPermissionRecord {
  return {
    email: normalizeEmailKey(String(d.email || docId)),
    displayName: clampStr(d.displayName, 120),
    active: Boolean(d.active),
    canViewEmail: Boolean(d.canViewEmail),
    canViewPhone: Boolean(d.canViewPhone),
    canExportExcel: Boolean(d.canExportExcel),
    canEditContact: Boolean(d.canEditContact),
    grantedBy: normalizeEmailKey(String(d.grantedBy || PRIMARY_ADMIN_EMAIL)),
    createdAtMs: tsToMillis(d.createdAt),
    updatedAtMs: tsToMillis(d.updatedAt),
  };
}

/**
 * Lắng nghe thời gian thực quyền của chính tài khoản con đang đăng nhập (/memberPermissions/{emailKey}).
 */
export function subscribeOwnPermission(
  userEmail: string,
  onUpdate: (perm: MemberPermissionRecord | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const emailKey = normalizeEmailKey(userEmail);
  if (!isValidEmailKey(emailKey)) {
    onUpdate(null);
    return () => {};
  }

  const ref = doc(db, 'memberPermissions', emailKey);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      onUpdate(mapDocToPermission(snap.id, snap.data() as Record<string, unknown>));
    },
    (error) => {
      console.error('Lỗi lắng nghe quyền tài khoản:', error);
      onUpdate(null);
      onError?.(error);
    },
  );
}

/**
 * Dành riêng cho tài khoản quản trị chính thongbao.khaithue@gmail.com:
 * Lắng nghe toàn bộ danh sách tài khoản con theo thời gian thực.
 */
export function subscribeAllMemberPermissions(
  onUpdate: (records: MemberPermissionRecord[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'memberPermissions'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((docSnap) =>
        mapDocToPermission(docSnap.id, docSnap.data() as Record<string, unknown>),
      );
      list.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onUpdate(list);
    },
    (error) => {
      console.error('Lỗi tải danh sách phân quyền tài khoản con:', error);
      onError?.(error);
    },
  );
}

export interface UpsertMemberPermissionInput {
  email: string;
  displayName: string;
  active: boolean;
  canViewEmail: boolean;
  canViewPhone: boolean;
  canExportExcel: boolean;
  canEditContact: boolean;
}

/**
 * Thêm mới hoặc cập nhật toàn bộ quyền của một tài khoản con (chỉ Admin chính mới có quyền thực thi).
 */
export async function upsertMemberPermission(
  input: UpsertMemberPermissionInput,
  adminEmail: string,
): Promise<void> {
  const emailKey = normalizeEmailKey(input.email);
  const grantedBy = normalizeEmailKey(adminEmail);

  if (!isValidEmailKey(emailKey)) {
    throw new Error('Địa chỉ Gmail tài khoản con không đúng định dạng.');
  }
  if (emailKey === PRIMARY_ADMIN_EMAIL) {
    throw new Error(`Tài khoản ${PRIMARY_ADMIN_EMAIL} là tài khoản quản trị chính, đã có toàn quyền.`);
  }

  const path = `memberPermissions/${emailKey}`;
  const ref = doc(db, 'memberPermissions', emailKey);

  const mutableFields = {
    displayName: clampStr(input.displayName, 120),
    active: Boolean(input.active),
    canViewEmail: Boolean(input.canViewEmail),
    canViewPhone: Boolean(input.canViewPhone),
    canExportExcel: Boolean(input.canExportExcel),
    canEditContact: Boolean(input.canEditContact),
    grantedBy,
    updatedAt: serverTimestamp(),
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        email: emailKey,
        ...mutableFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutableFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Bật/tắt nhanh từng quyền lẻ trên hàng tài khoản con.
 */
export async function patchMemberPermission(
  memberEmail: string,
  patch: Partial<
    Pick<
      MemberPermissionRecord,
      | 'displayName'
      | 'active'
      | 'canViewEmail'
      | 'canViewPhone'
      | 'canExportExcel'
      | 'canEditContact'
    >
  >,
  adminEmail: string,
): Promise<void> {
  const emailKey = normalizeEmailKey(memberEmail);
  if (!isValidEmailKey(emailKey)) return;

  const path = `memberPermissions/${emailKey}`;
  const ref = doc(db, 'memberPermissions', emailKey);

  const updatePayload: Record<string, unknown> = {
    grantedBy: normalizeEmailKey(adminEmail),
    updatedAt: serverTimestamp(),
  };
  if (typeof patch.displayName === 'string') {
    updatePayload.displayName = clampStr(patch.displayName, 120);
  }
  if (typeof patch.active === 'boolean') updatePayload.active = patch.active;
  if (typeof patch.canViewEmail === 'boolean') updatePayload.canViewEmail = patch.canViewEmail;
  if (typeof patch.canViewPhone === 'boolean') updatePayload.canViewPhone = patch.canViewPhone;
  if (typeof patch.canExportExcel === 'boolean') updatePayload.canExportExcel = patch.canExportExcel;
  if (typeof patch.canEditContact === 'boolean') updatePayload.canEditContact = patch.canEditContact;

  try {
    await updateDoc(ref, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Thu hồi và xóa hoàn toàn bản ghi phân quyền của một tài khoản con.
 */
export async function deleteMemberPermission(memberEmail: string): Promise<void> {
  const emailKey = normalizeEmailKey(memberEmail);
  if (!isValidEmailKey(emailKey)) return;

  const path = `memberPermissions/${emailKey}`;
  try {
    await deleteDoc(doc(db, 'memberPermissions', emailKey));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
