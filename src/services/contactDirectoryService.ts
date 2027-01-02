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
import { queueBusinessSyncToD1 } from './d1DirectoryService';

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
      // Tự động đồng bộ SĐT/Email mới (sửa tay hoặc trích PDF ĐKKD) vào Kho Cloudflare D1
      queueBusinessSyncToD1({
        mst,
        email: params.saveEmail && emailVal ? emailVal : undefined,
        phone: params.savePhone && phoneVal ? phoneVal : undefined,
      });
    }
    return output;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `companyContacts/${mst}`);
  }
}

/* ============================================================================
 * NẠP HÀNG LOẠT DANH BẠ EMAIL & SĐT TỪ DBEAVER (CSV / JSON / EXCEL)
 * ========================================================================== */

export interface BulkImportContactItem {
  mst: string;
  email?: string;
  phone?: string;
  note?: string;
}

export interface BulkImportProgress {
  processed: number;
  total: number;
  savedEmails: number;
  savedPhones: number;
  skipped: number;
}

export interface BulkImportSummary {
  totalInputRows: number;
  uniqueValidMsts: number;
  savedEmails: number;
  savedPhones: number;
  skippedRows: number;
  errors: number;
  cancelled: boolean;
  emailRecords: Record<string, CompanyEmailRecord>;
  phoneRecords: Record<string, CompanyPhoneRecord>;
}

const EMPTY_CELL_VALUES = new Set(['null', 'undefined', 'n/a', 'na', 'none', '-', '--', 'khong co', 'không có']);

function cleanImportCell(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (EMPTY_CELL_VALUES.has(s.toLowerCase())) return '';
  return s;
}

/**
 * Chuẩn hóa MST từ file DBeaver / Excel (bỏ khoảng trắng, giữ chuẩn 10 số, 10-3 hoặc 12 số; tự bù số 0 cho chuỗi 9 số bị Excel cắt).
 */
export function normalizeImportMst(raw: unknown): string {
  let s = cleanImportCell(raw).replace(/\s+/g, '');
  if (!s) return '';
  // Xử lý trường hợp DBeaver / Excel định dạng số dạng 100109106.0
  if (/^\d+\.0+$/.test(s)) {
    s = s.replace(/\.0+$/, '');
  }
  // Xử lý chi nhánh 13 chữ số viết liền không dấu gạch ngang
  if (/^\d{13}$/.test(s)) {
    s = `${s.slice(0, 10)}-${s.slice(10)}`;
  }
  // Nếu là 9 chữ số (bị mất số 0 đầu) -> bù số 0
  if (/^\d{9}$/.test(s)) {
    s = `0${s}`;
  }
  if (!isValidMstDocId(s)) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length !== 10 && digits.length !== 12 && digits.length !== 13) return '';
  return s;
}

/**
 * Chuẩn hóa ô Số điện thoại từ DBeaver (xử lý mất số 0 đầu, tách nếu ô có nhiều số ngăn cách bởi ; hoặc /).
 */
export function normalizeImportPhone(raw: unknown): string {
  const cleaned = cleanImportCell(raw);
  if (!cleaned) return '';

  // Nếu cột chứa nhiều số cách nhau bằng ; hoặc / hoặc | -> thử lấy số hợp lệ đầu tiên
  const candidates = cleaned.split(/[;/|\n]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of candidates) {
    let candidate = part.replace(/\.0+$/, '').trim();
    // Nếu bị mất số 0 đầu ở số di động/bàn VN 9 số (VD: 909123456 -> 0909123456)
    if (/^[1-9]\d{8,9}$/.test(candidate)) {
      candidate = `0${candidate}`;
    }
    if (isValidContactPhone(candidate)) {
      return clampStr(candidate, 40);
    }
  }
  return '';
}

/**
 * Chuẩn hóa ô Email từ DBeaver (lấy địa chỉ email hợp lệ đầu tiên nếu ngăn cách bằng ; hoặc ,).
 */
export function normalizeImportEmail(raw: unknown): string {
  const cleaned = cleanImportCell(raw);
  if (!cleaned) return '';

  const candidates = cleaned.split(/[;,\s/|]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  for (const part of candidates) {
    if (isValidContactEmail(part) && part.includes('@')) {
      return clampStr(part, 160);
    }
  }
  return '';
}

/**
 * Nạp hàng loạt danh bạ Email & Số điện thoại vào 2 collection tách đôi bảo mật
 * `/companyEmails/{mstId}` và `/companyPhones/{mstId}` (chỉ Admin chính sử dụng).
 */
export async function bulkImportCompanyContacts(params: {
  items: BulkImportContactItem[];
  updatedByEmail: string;
  signal?: AbortSignal;
  onProgress?: (progress: BulkImportProgress) => void;
}): Promise<BulkImportSummary> {
  const updatedByEmail = normalizeEmailKey(params.updatedByEmail);
  const totalInputRows = params.items.length;

  // Khử trùng lặp theo MST: nếu 1 MST xuất hiện nhiều dòng (VD: NEW + AMEND trong BusinessInfo) -> gộp email/phone mới nhất không rỗng
  const mergedByMst = new Map<string, { mst: string; email: string; phone: string; note: string }>();
  let skippedRows = 0;

  for (const item of params.items) {
    const mst = normalizeImportMst(item.mst);
    const email = normalizeImportEmail(item.email);
    const phone = normalizeImportPhone(item.phone);
    const note = clampStr(cleanImportCell(item.note), 300);

    if (!mst || (!email && !phone)) {
      skippedRows += 1;
      continue;
    }

    const existing = mergedByMst.get(mst);
    if (!existing) {
      mergedByMst.set(mst, { mst, email, phone, note });
    } else {
      mergedByMst.set(mst, {
        mst,
        email: email || existing.email,
        phone: phone || existing.phone,
        note: note || existing.note,
      });
    }
  }

  const entries = Array.from(mergedByMst.values());
  const emailRecords: Record<string, CompanyEmailRecord> = {};
  const phoneRecords: Record<string, CompanyPhoneRecord> = {};
  let savedEmails = 0;
  let savedPhones = 0;
  let errors = 0;
  let processed = 0;
  let cancelled = false;

  const CHUNK_SIZE = 100; // Tối đa 200 thao tác ghi mỗi writeBatch (an toàn dưới ngưỡng 500 của Firestore)

  params.onProgress?.({
    processed: 0,
    total: entries.length,
    savedEmails: 0,
    savedPhones: 0,
    skipped: skippedRows,
  });

  for (let offset = 0; offset < entries.length; offset += CHUNK_SIZE) {
    if (params.signal?.aborted) {
      cancelled = true;
      break;
    }

    const chunk = entries.slice(offset, offset + CHUNK_SIZE);
    const emailExistsMap = new Map<string, boolean>();
    const phoneExistsMap = new Map<string, boolean>();

    // Kiểm tra tồn tại song song để tuân thủ luật createdAt bất biến trên firestore.rules
    await runWithConcurrency(chunk, 12, async (entry) => {
      if (params.signal?.aborted) return;
      if (entry.email) {
        try {
          const snap = await getDoc(doc(db, 'companyEmails', entry.mst));
          emailExistsMap.set(entry.mst, snap.exists());
        } catch {
          emailExistsMap.set(entry.mst, false);
        }
      }
      if (entry.phone) {
        try {
          const snap = await getDoc(doc(db, 'companyPhones', entry.mst));
          phoneExistsMap.set(entry.mst, snap.exists());
        } catch {
          phoneExistsMap.set(entry.mst, false);
        }
      }
    });

    if (params.signal?.aborted) {
      cancelled = true;
      break;
    }

    const batch = writeBatch(db);
    const nowMs = Date.now();
    let batchOps = 0;
    const chunkEmails: CompanyEmailRecord[] = [];
    const chunkPhones: CompanyPhoneRecord[] = [];

    for (const entry of chunk) {
      if (entry.email) {
        const ref = doc(db, 'companyEmails', entry.mst);
        const mutable = {
          email: entry.email,
          note: entry.note,
          source: 'manual' as const,
          updatedByEmail,
          updatedAt: serverTimestamp(),
        };
        if (emailExistsMap.get(entry.mst)) {
          batch.update(ref, mutable);
        } else {
          batch.set(ref, {
            mst: entry.mst,
            ...mutable,
            createdAt: serverTimestamp(),
          });
        }
        chunkEmails.push({
          mst: entry.mst,
          email: entry.email,
          note: entry.note,
          source: 'manual',
          updatedByEmail,
          updatedAtMs: nowMs,
        });
        batchOps += 1;
      }

      if (entry.phone) {
        const ref = doc(db, 'companyPhones', entry.mst);
        const mutable = {
          phone: entry.phone,
          note: entry.note,
          source: 'manual' as const,
          updatedByEmail,
          updatedAt: serverTimestamp(),
        };
        if (phoneExistsMap.get(entry.mst)) {
          batch.update(ref, mutable);
        } else {
          batch.set(ref, {
            mst: entry.mst,
            ...mutable,
            createdAt: serverTimestamp(),
          });
        }
        chunkPhones.push({
          mst: entry.mst,
          phone: entry.phone,
          note: entry.note,
          source: 'manual',
          updatedByEmail,
          updatedAtMs: nowMs,
        });
        batchOps += 1;
      }
    }

    if (batchOps > 0) {
      try {
        await batch.commit();
        for (const rec of chunkEmails) {
          emailRecords[rec.mst] = rec;
        }
        for (const rec of chunkPhones) {
          phoneRecords[rec.mst] = rec;
        }
        savedEmails += chunkEmails.length;
        savedPhones += chunkPhones.length;
      } catch {
        errors += chunk.length;
      }
    }

    processed += chunk.length;
    params.onProgress?.({
      processed,
      total: entries.length,
      savedEmails,
      savedPhones,
      skipped: skippedRows,
    });
  }

  return {
    totalInputRows,
    uniqueValidMsts: entries.length,
    savedEmails,
    savedPhones,
    skippedRows,
    errors,
    cancelled,
    emailRecords,
    phoneRecords,
  };
}

