import {
  doc,
  getDoc,
  serverTimestamp,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type { CompanyEmailRecord, CompanyPhoneRecord } from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  isValidContactEmail,
  isValidContactPhone,
  isValidMstDocId,
  normalizeEmailKey,
} from '../utils/contactMasker';

function clampStr(val: unknown, maxLen: number): string {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function tsToMillis(ts: unknown): number {
  const t = ts as Timestamp | undefined;
  return t && typeof t.toMillis === 'function' ? t.toMillis() : Date.now();
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = idx++;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

/**
 * Tải kho Email nội bộ theo danh sách MST cụ thể (chỉ gọi khi tài khoản có quyền canViewEmail).
 * Firestore Rules khóa `allow list: if false` và chỉ mở `get` cho Admin chính hoặc thành viên có canViewEmail.
 */
export async function fetchCompanyEmailsByMsts(
  msts: string[],
): Promise<Record<string, CompanyEmailRecord>> {
  const uniqueValid = Array.from(
    new Set(msts.map((m) => String(m || '').trim()).filter((m) => isValidMstDocId(m))),
  ).slice(0, 200);

  if (uniqueValid.length === 0) return {};

  const result: Record<string, CompanyEmailRecord> = {};
  await runWithConcurrency(uniqueValid, 8, async (mst) => {
    try {
      const snap = await getDoc(doc(db, 'companyEmails', mst));
      if (!snap.exists()) return;
      const d = snap.data();
      result[mst] = {
        mst,
        email: clampStr(d.email, 160),
        note: clampStr(d.note, 300),
        source: d.source === 'lookup' ? 'lookup' : 'manual',
        updatedByEmail: normalizeEmailKey(String(d.updatedByEmail || '')),
        updatedAtMs: tsToMillis(d.updatedAt),
      };
    } catch {
      // Bỏ qua lỗi từng MST riêng lẻ để không chặn hiển thị các dòng khác
    }
  });

  return result;
}

/**
 * Tải kho Số điện thoại nội bộ theo danh sách MST cụ thể (chỉ gọi khi tài khoản có quyền canViewPhone).
 * Firestore Rules khóa `allow list: if false` và chỉ mở `get` cho Admin chính hoặc thành viên có canViewPhone.
 */
export async function fetchCompanyPhonesByMsts(
  msts: string[],
): Promise<Record<string, CompanyPhoneRecord>> {
  const uniqueValid = Array.from(
    new Set(msts.map((m) => String(m || '').trim()).filter((m) => isValidMstDocId(m))),
  ).slice(0, 200);

  if (uniqueValid.length === 0) return {};

  const result: Record<string, CompanyPhoneRecord> = {};
  await runWithConcurrency(uniqueValid, 8, async (mst) => {
    try {
      const snap = await getDoc(doc(db, 'companyPhones', mst));
      if (!snap.exists()) return;
      const d = snap.data();
      result[mst] = {
        mst,
        phone: clampStr(d.phone, 40),
        note: clampStr(d.note, 300),
        source: d.source === 'lookup' ? 'lookup' : 'manual',
        updatedByEmail: normalizeEmailKey(String(d.updatedByEmail || '')),
        updatedAtMs: tsToMillis(d.updatedAt),
      };
    } catch {
      // Bỏ qua lỗi từng MST riêng lẻ để không chặn hiển thị các dòng khác
    }
  });

  return result;
}

export interface SaveCompanyContactParams {
  mst: string;
  email?: string;
  phone?: string;
  note: string;
  source?: 'manual' | 'lookup';
  saveEmail: boolean;
  savePhone: boolean;
  updatedByEmail: string;
}

export interface SaveCompanyContactResult {
  emailRecord?: CompanyEmailRecord;
  phoneRecord?: CompanyPhoneRecord;
}

/**
 * Lưu thông tin Email và/hoặc Số điện thoại nội bộ lên 2 collection tách đôi bảo mật.
 * Tôn trọng nghiêm ngặt phạm vi quyền (chỉ ghi collection nào người dùng được phép ghi).
 */
export async function saveCompanyContact(
  params: SaveCompanyContactParams,
): Promise<SaveCompanyContactResult> {
  const mst = String(params.mst || '').trim();
  if (!isValidMstDocId(mst)) {
    throw new Error('Mã số thuế không hợp lệ để lưu liên hệ nội bộ.');
  }

  const emailVal = clampStr(params.email ?? '', 160);
  const phoneVal = clampStr(params.phone ?? '', 40);
  const noteVal = clampStr(params.note ?? '', 300);
  const source: 'manual' | 'lookup' = params.source === 'lookup' ? 'lookup' : 'manual';
  const updatedByEmail = normalizeEmailKey(params.updatedByEmail);

  if (params.saveEmail && !isValidContactEmail(emailVal)) {
    throw new Error('Địa chỉ Email doanh nghiệp không đúng định dạng (VD: ketoan@congty.vn).');
  }
  if (params.savePhone && !isValidContactPhone(phoneVal)) {
    throw new Error('Số điện thoại không đúng định dạng (cần 8–15 chữ số, VD: 028 3822 1234 hoặc 0909 123 456).');
  }

  const batch = writeBatch(db);
  const nowMs = Date.now();
  const output: SaveCompanyContactResult = {};
  let hasOps = false;

  try {
    if (params.saveEmail) {
      const emailRef = doc(db, 'companyEmails', mst);
      const emailSnap = await getDoc(emailRef);
      const mutableEmail = {
        email: emailVal,
        note: noteVal,
        source,
        updatedByEmail,
        updatedAt: serverTimestamp(),
      };
      if (!emailSnap.exists()) {
        batch.set(emailRef, {
          mst,
          ...mutableEmail,
          createdAt: serverTimestamp(),
        });
      } else {
        batch.update(emailRef, mutableEmail);
      }
      output.emailRecord = {
        mst,
        email: emailVal,
        note: noteVal,
        source,
        updatedByEmail,
        updatedAtMs: nowMs,
      };
      hasOps = true;
    }

    if (params.savePhone) {
      const phoneRef = doc(db, 'companyPhones', mst);
      const phoneSnap = await getDoc(phoneRef);
      const mutablePhone = {
        phone: phoneVal,
        note: noteVal,
        source,
        updatedByEmail,
        updatedAt: serverTimestamp(),
      };
      if (!phoneSnap.exists()) {
        batch.set(phoneRef, {
          mst,
          ...mutablePhone,
          createdAt: serverTimestamp(),
        });
      } else {
        batch.update(phoneRef, mutablePhone);
      }
      output.phoneRecord = {
        mst,
        phone: phoneVal,
        note: noteVal,
        source,
        updatedByEmail,
        updatedAtMs: nowMs,
      };
      hasOps = true;
    }

    if (hasOps) {
      await batch.commit();
    }
    return output;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `companyContacts/${mst}`);
  }
}
