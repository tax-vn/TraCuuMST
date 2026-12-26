import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import type {
  AppSettings,
  BatchRow,
  CacheDurationDays,
  CaptchaSolverMode,
  EntityType,
  ProviderMode,
  ResultSource,
  RiskLevel,
  RowLookupState,
  TaxLookupResult,
  ValidationStatus,
} from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';

/* ============================================================================
 * GIỚI HẠN TRƯỜNG ĐỒNG BỘ 100% VỚI firebase-blueprint.json & firestore.rules
 * ========================================================================== */

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_MST_REGEX = /^[0-9-]{1,20}$/;

function clampStr(val: unknown, maxLen: number): string {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeEnum<T extends string>(val: unknown, allowed: readonly T[], fallback: T): T {
  const s = String(val ?? '') as T;
  return allowed.includes(s) ? s : fallback;
}

export interface CloudSessionSummary {
  id: string;
  title: string;
  fileName: string;
  provider: ProviderMode;
  status: 'saved' | 'archived';
  totalRows: number;
  activeCount: number;
  highRiskCount: number;
  suspendedCount: number;
  unverifiedCount: number;
  createdAtMs: number;
}

/* ============================================================================
 * 1. HỒ SƠ NGƯỜI DÙNG (/users/{userId}) — MASTER GATE ANCHOR
 * ========================================================================== */

const profileReadyMap = new Map<string, Promise<void>>();
const settingsWriteQueue = new Map<string, Promise<void>>();
const cacheWriteQueue = new Map<string, Promise<void>>();
const publicWriteQueue = new Map<string, Promise<void>>();
const PUBLIC_SYNCED_STORAGE_KEY = 'tracuumst_public_synced_v1';

function enqueueSerialized(
  queueMap: Map<string, Promise<void>>,
  key: string,
  fn: () => Promise<void>,
): Promise<void> {
  const prev = queueMap.get(key) || Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tracked = next.finally(() => {
    if (queueMap.get(key) === tracked) {
      queueMap.delete(key);
    }
  });
  queueMap.set(key, tracked);
  return tracked;
}

export function resetUserProfileCache(uid?: string): void {
  if (uid) {
    profileReadyMap.delete(uid);
  } else {
    profileReadyMap.clear();
  }
}

async function waitForUserProfile(uid: string): Promise<void> {
  const pending = profileReadyMap.get(uid);
  if (pending) {
    await pending;
  }
}

export async function ensureUserProfile(user: User): Promise<void> {
  const uid = user.uid;
  if (!VALID_ID_REGEX.test(uid)) return;

  // Chống race condition khi onAuthStateChanged và signInWithGoogle cùng gọi song song
  const existingTask = profileReadyMap.get(uid);
  if (existingTask) {
    return existingTask;
  }

  const task = (async () => {
    const path = `users/${uid}`;
    const ref = doc(db, 'users', uid);

    try {
      const snap = await getDoc(ref);
      const displayName = clampStr(user.displayName || 'Người dùng Google', 120);
      const photoURL = clampStr(user.photoURL || '', 500);

      if (!snap.exists()) {
        await setDoc(ref, {
          uid,
          displayName,
          photoURL,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const data = snap.data();
        if (data.displayName !== displayName || data.photoURL !== photoURL) {
          await updateDoc(ref, {
            displayName,
            photoURL,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch (error) {
      profileReadyMap.delete(uid);
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  })();

  profileReadyMap.set(uid, task);
  await task;
}

/* ============================================================================
 * 2. CÀI ĐẶT NGƯỜI DÙNG (/users/{userId}/settings/default)
 * ========================================================================== */

export async function loadCloudSettings(uid: string): Promise<Partial<AppSettings> | null> {
  if (!VALID_ID_REGEX.test(uid)) return null;
  const path = `users/${uid}/settings/default`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'default'));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      workerUrl: clampStr(d.workerUrl, 300),
      provider: safeEnum(d.provider, ['hybrid', 'gdt', 'vietqr'] as const, 'hybrid'),
      captchaSolverMode: safeEnum(
        d.captchaSolverMode,
        ['local_only', 'local_first', 'worker_ai'] as const,
        'local_first',
      ),
      cacheDays: ([0, 1, 7, 30].includes(Number(d.cacheDays))
        ? Number(d.cacheDays)
        : 7) as CacheDurationDays,
      suggestLeadingZero: Boolean(d.suggestLeadingZero),
      gdtConcurrency: (Number(d.gdtConcurrency) === 2 ? 2 : 1) as 1 | 2,
      gdtDelayMs: clampInt(d.gdtDelayMs, 800, 10000, 2500),
      vietqrConcurrency: clampInt(d.vietqrConcurrency, 1, 3, 2) as 1 | 2 | 3,
      vietqrDelayMs: clampInt(d.vietqrDelayMs, 200, 5000, 600),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudSettings(uid: string, settings: AppSettings): Promise<void> {
  if (!VALID_ID_REGEX.test(uid)) return;
  const path = `users/${uid}/settings/default`;
  const ref = doc(db, 'users', uid, 'settings', 'default');

  const mutableFields = {
    workerUrl: clampStr(settings.workerUrl, 300),
    demoMode: false,
    provider: safeEnum<ProviderMode>(settings.provider, ['hybrid', 'gdt', 'vietqr'], 'hybrid'),
    captchaSolverMode: safeEnum<CaptchaSolverMode>(
      settings.captchaSolverMode,
      ['local_only', 'local_first', 'worker_ai'],
      'local_first',
    ),
    cacheDays: ([0, 1, 7, 30].includes(settings.cacheDays) ? settings.cacheDays : 7),
    suggestLeadingZero: Boolean(settings.suggestLeadingZero),
    gdtConcurrency: clampInt(settings.gdtConcurrency, 1, 2, 1),
    gdtDelayMs: clampInt(settings.gdtDelayMs, 800, 10000, 2500),
    vietqrConcurrency: clampInt(settings.vietqrConcurrency, 1, 3, 2),
    vietqrDelayMs: clampInt(settings.vietqrDelayMs, 200, 5000, 600),
    updatedAt: serverTimestamp(),
  };

  return enqueueSerialized(settingsWriteQueue, uid, async () => {
    try {
      await waitForUserProfile(uid);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ownerId: uid,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, mutableFields);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });
}

/* ============================================================================
 * 3. KHO CACHE MST ĐÁM MÂY (/users/{userId}/mstCache/{mstId})
 * ========================================================================== */

export async function getCloudCachedMst(
  uid: string,
  mst: string,
  provider: ProviderMode,
  cacheDays: CacheDurationDays,
): Promise<TaxLookupResult | null> {
  if (!VALID_ID_REGEX.test(uid) || !VALID_MST_REGEX.test(mst) || cacheDays <= 0) return null;
  const path = `users/${uid}/mstCache/${mst}`;

  try {
    const snap = await getDoc(doc(db, 'users', uid, 'mstCache', mst));
    if (!snap.exists()) return null;
    const d = snap.data();

    const cachedAt = Number(d.cachedAt) || 0;
    const maxAgeMs = cacheDays * 24 * 60 * 60 * 1000;
    if (Date.now() - cachedAt > maxAgeMs) return null;

    if (String(d.source ?? '') === 'DEMO') return null;
    const source = safeEnum<ResultSource>(d.source, ['GDT', 'HYBRID', 'VIETQR'], 'GDT');

    // Chỉ tự nâng cấp bản ghi VIETQR cũ khi chưa có tình trạng hoạt động thuế
    if (
      (provider === 'hybrid' || provider === 'gdt') &&
      source === 'VIETQR' &&
      d.mucDoRuiRo === 'CHUA_XAC_THUC'
    ) {
      return null;
    }

    return {
      ok: true,
      found: Boolean(d.found),
      source,
      mst: clampStr(d.mst || mst, 20),
      tenChinhThuc: clampStr(d.tenChinhThuc, 300),
      tenQuocTe: clampStr(d.tenQuocTe, 300),
      tenVietTat: clampStr(d.tenVietTat, 150),
      diaChi: clampStr(d.diaChi, 500),
      nguoiDaiDien: clampStr(d.nguoiDaiDien, 150),
      coQuanThue: clampStr(d.coQuanThue, 200),
      ngayDangKy: clampStr(d.ngayDangKy, 40),
      loaiHinh: clampStr(d.loaiHinh, 120),
      ngayThayDoiThongTin: clampStr(d.ngayThayDoiThongTin, 40),
      tinhTrangGoc: clampStr(d.tinhTrangGoc, 300),
      mucDoRuiRo: safeEnum<RiskLevel>(
        d.mucDoRuiRo,
        ['HOAT_DONG', 'TAM_NGUNG', 'RUI_RO_CAO', 'CHUA_XAC_THUC', 'KHONG_TIM_THAY'],
        'CHUA_XAC_THUC',
      ),
      captchaAttempts: clampInt(d.captchaAttempts, 0, 20, 0),
      fetchedAt: clampStr(d.fetchedAt, 40),
      warning: clampStr(d.warning, 500),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function savePublicMstRecord(
  uid: string,
  mst: string,
  result: TaxLookupResult,
): Promise<void> {
  if (!result.ok || !result.found || (result.source as string) === 'DEMO') return;
  if (!VALID_ID_REGEX.test(uid) || !VALID_MST_REGEX.test(mst)) return;

  const ref = doc(db, 'publicMstDirectory', mst);

  const mutableFields = {
    source: safeEnum<ResultSource>(result.source, ['GDT', 'HYBRID', 'VIETQR'], 'GDT'),
    found: true,
    tenChinhThuc: clampStr(result.tenChinhThuc, 300),
    tenQuocTe: clampStr(result.tenQuocTe, 300),
    tenVietTat: clampStr(result.tenVietTat, 150),
    diaChi: clampStr(result.diaChi, 500),
    nguoiDaiDien: clampStr(result.nguoiDaiDien, 150),
    coQuanThue: clampStr(result.coQuanThue, 200),
    ngayDangKy: clampStr(result.ngayDangKy, 40),
    loaiHinh: clampStr(result.loaiHinh, 120),
    ngayThayDoiThongTin: clampStr(result.ngayThayDoiThongTin, 40),
    tinhTrangGoc: clampStr(result.tinhTrangGoc, 300),
    mucDoRuiRo: safeEnum<RiskLevel>(
      result.mucDoRuiRo,
      ['HOAT_DONG', 'TAM_NGUNG', 'RUI_RO_CAO', 'CHUA_XAC_THUC', 'KHONG_TIM_THAY'],
      'CHUA_XAC_THUC',
    ),
    fetchedAt: clampStr(result.fetchedAt || new Date().toISOString(), 40),
    warning: clampStr(result.warning, 500),
    cachedAt: Date.now(),
    updatedByUid: uid,
    updatedAt: serverTimestamp(),
  };

  return enqueueSerialized(publicWriteQueue, mst, async () => {
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          mst,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, mutableFields);
      }
    } catch {
      // Không làm gián đoạn luồng tra cứu nếu không thể ghi kho công khai
    }
  });
}

/**
 * Đọc trực tiếp 1 bản ghi MST thật từ Kho Cơ sở dữ liệu MST dùng chung (/publicMstDirectory/{mst}).
 * Hoạt động KHÔNG CẦN ĐĂNG NHẬP — tuyệt đối không chứa Email/SĐT nội bộ.
 */
export async function getPublicMstRecord(
  mst: string,
  provider: ProviderMode,
  cacheDays: CacheDurationDays,
): Promise<TaxLookupResult | null> {
  if (!VALID_MST_REGEX.test(mst) || cacheDays <= 0) return null;

  try {
    const snap = await getDoc(doc(db, 'publicMstDirectory', mst));
    if (!snap.exists()) return null;
    const d = snap.data();
    if (!d.found || String(d.source ?? '') === 'DEMO') return null;

    const cachedAt = Number(d.cachedAt) || 0;
    const maxAgeMs = cacheDays * 24 * 60 * 60 * 1000;
    if (cachedAt > 0 && Date.now() - cachedAt > maxAgeMs) return null;

    const source = safeEnum<ResultSource>(d.source, ['GDT', 'HYBRID', 'VIETQR'], 'GDT');
    if (
      (provider === 'hybrid' || provider === 'gdt') &&
      source === 'VIETQR' &&
      d.mucDoRuiRo === 'CHUA_XAC_THUC'
    ) {
      return null;
    }

    return {
      ok: true,
      found: true,
      source,
      mst: clampStr(d.mst || mst, 20),
      tenChinhThuc: clampStr(d.tenChinhThuc, 300),
      tenQuocTe: clampStr(d.tenQuocTe, 300),
      tenVietTat: clampStr(d.tenVietTat, 150),
      diaChi: clampStr(d.diaChi, 500),
      nguoiDaiDien: clampStr(d.nguoiDaiDien, 150),
      coQuanThue: clampStr(d.coQuanThue, 200),
      ngayDangKy: clampStr(d.ngayDangKy, 40),
      loaiHinh: clampStr(d.loaiHinh, 120),
      ngayThayDoiThongTin: clampStr(d.ngayThayDoiThongTin, 40),
      tinhTrangGoc: clampStr(d.tinhTrangGoc, 300),
      mucDoRuiRo: safeEnum<RiskLevel>(
        d.mucDoRuiRo,
        ['HOAT_DONG', 'TAM_NGUNG', 'RUI_RO_CAO', 'CHUA_XAC_THUC', 'KHONG_TIM_THAY'],
        'CHUA_XAC_THUC',
      ),
      captchaAttempts: 0,
      fetchedAt: clampStr(d.fetchedAt, 40),
      warning: clampStr(d.warning, 500),
    };
  } catch {
    return null;
  }
}

/**
 * Tải danh sách bản ghi MST thật từ Kho Cơ sở dữ liệu MST dùng chung (/publicMstDirectory).
 * Hoạt động KHÔNG CẦN ĐĂNG NHẬP để khách truy cập xem & tra cứu dữ liệu thật ngay.
 */
export async function pullPublicMstDirectory(
  maxDocs = 100,
): Promise<Array<{ mst: string; result: TaxLookupResult; cachedAt: number }>> {
  try {
    const q = query(
      collection(db, 'publicMstDirectory'),
      where('found', '==', true),
      limit(Math.min(Math.max(1, maxDocs), 100)),
    );
    const snap = await getDocs(q);
    const items = snap.docs
      .map((docSnap): { mst: string; result: TaxLookupResult; cachedAt: number } | null => {
        const d = docSnap.data();
        if (String(d.source ?? '') === 'DEMO') return null;
        const mst = clampStr(d.mst || docSnap.id, 20);
        if (!mst) return null;
        return {
          mst,
          cachedAt: Number(d.cachedAt) || Date.now(),
          result: {
            ok: true,
            found: true,
            source: safeEnum<ResultSource>(d.source, ['GDT', 'HYBRID', 'VIETQR'], 'GDT'),
            mst,
            tenChinhThuc: clampStr(d.tenChinhThuc, 300),
            tenQuocTe: clampStr(d.tenQuocTe, 300),
            tenVietTat: clampStr(d.tenVietTat, 150),
            diaChi: clampStr(d.diaChi, 500),
            nguoiDaiDien: clampStr(d.nguoiDaiDien, 150),
            coQuanThue: clampStr(d.coQuanThue, 200),
            ngayDangKy: clampStr(d.ngayDangKy, 40),
            loaiHinh: clampStr(d.loaiHinh, 120),
            ngayThayDoiThongTin: clampStr(d.ngayThayDoiThongTin, 40),
            tinhTrangGoc: clampStr(d.tinhTrangGoc, 300),
            mucDoRuiRo: safeEnum<RiskLevel>(
              d.mucDoRuiRo,
              ['HOAT_DONG', 'TAM_NGUNG', 'RUI_RO_CAO', 'CHUA_XAC_THUC', 'KHONG_TIM_THAY'],
              'CHUA_XAC_THUC',
            ),
            captchaAttempts: 0,
            fetchedAt: clampStr(d.fetchedAt, 40),
            warning: clampStr(d.warning, 500),
          },
        };
      })
      .filter((x): x is { mst: string; result: TaxLookupResult; cachedAt: number } => x !== null);
    return items.sort((a, b) => b.cachedAt - a.cachedAt);
  } catch {
    return [];
  }
}

/**
 * Đồng bộ ngược nền các bản ghi MST thật từ IndexedDB cục bộ lên Kho MST dùng chung (/publicMstDirectory)
 * (chỉ chạy tối đa 40 bản ghi chưa đồng bộ mỗi phiên để tiết kiệm hạn mức ghi Firestore).
 */
export async function backfillLocalCacheToPublicDirectory(
  uid: string,
  records: Array<{ mst: string; data: TaxLookupResult }>,
): Promise<number> {
  if (!VALID_ID_REGEX.test(uid) || records.length === 0) return 0;

  let syncedSet = new Set<string>();
  try {
    const raw = localStorage.getItem(PUBLIC_SYNCED_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) syncedSet = new Set(arr.map(String));
    }
  } catch {
    // Bỏ qua lỗi đọc localStorage
  }

  const candidates = records
    .filter(
      (r) =>
        r.mst &&
        VALID_MST_REGEX.test(r.mst) &&
        r.data?.ok &&
        r.data?.found &&
        (r.data.source as string) !== 'DEMO' &&
        !syncedSet.has(r.mst),
    )
    .slice(0, 40);

  if (candidates.length === 0) return 0;

  let pushed = 0;
  for (const item of candidates) {
    await savePublicMstRecord(uid, item.mst, item.data);
    syncedSet.add(item.mst);
    pushed += 1;
  }

  try {
    localStorage.setItem(
      PUBLIC_SYNCED_STORAGE_KEY,
      JSON.stringify(Array.from(syncedSet).slice(-1000)),
    );
  } catch {
    // Bỏ qua lỗi ghi localStorage
  }

  return pushed;
}

export async function saveCloudCachedMst(
  uid: string,
  mst: string,
  result: TaxLookupResult,
): Promise<void> {
  if (!result.ok || (result.source as string) === 'DEMO') return;
  if (!VALID_ID_REGEX.test(uid) || !VALID_MST_REGEX.test(mst)) return;

  const path = `users/${uid}/mstCache/${mst}`;
  const ref = doc(db, 'users', uid, 'mstCache', mst);

  const mutableFields = {
    source: safeEnum<ResultSource>(result.source, ['GDT', 'HYBRID', 'VIETQR'], 'GDT'),
    found: Boolean(result.found),
    tenChinhThuc: clampStr(result.tenChinhThuc, 300),
    tenQuocTe: clampStr(result.tenQuocTe, 300),
    tenVietTat: clampStr(result.tenVietTat, 150),
    diaChi: clampStr(result.diaChi, 500),
    nguoiDaiDien: clampStr(result.nguoiDaiDien, 150),
    coQuanThue: clampStr(result.coQuanThue, 200),
    ngayDangKy: clampStr(result.ngayDangKy, 40),
    loaiHinh: clampStr(result.loaiHinh, 120),
    ngayThayDoiThongTin: clampStr(result.ngayThayDoiThongTin, 40),
    tinhTrangGoc: clampStr(result.tinhTrangGoc, 300),
    mucDoRuiRo: safeEnum<RiskLevel>(
      result.mucDoRuiRo,
      ['HOAT_DONG', 'TAM_NGUNG', 'RUI_RO_CAO', 'CHUA_XAC_THUC', 'KHONG_TIM_THAY'],
      'CHUA_XAC_THUC',
    ),
    captchaAttempts: clampInt(result.captchaAttempts, 0, 20, 0),
    fetchedAt: clampStr(result.fetchedAt || new Date().toISOString(), 40),
    warning: clampStr(result.warning, 500),
    cachedAt: Date.now(),
    updatedAt: serverTimestamp(),
  };

  await enqueueSerialized(cacheWriteQueue, `${uid}:${mst}`, async () => {
    try {
      await waitForUserProfile(uid);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ownerId: uid,
          mst,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, mutableFields);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });

  // Đồng thời cập nhật Kho MST dùng chung (/publicMstDirectory) cho mọi bản ghi thật đã tìm thấy
  if (result.found) {
    void savePublicMstRecord(uid, mst, result);
  }
}

export async function pullRecentCloudCache(
  uid: string,
  maxDocs = 100,
): Promise<Array<{ mst: string; result: TaxLookupResult; cachedAt: number }>> {
  if (!VALID_ID_REGEX.test(uid)) return [];
  const path = `users/${uid}/mstCache`;

  try {
    const q = query(
      collection(db, 'users', uid, 'mstCache'),
      where('ownerId', '==', uid),
      limit(Math.min(Math.max(1, maxDocs), 100)),
    );
    const snap = await getDocs(q);
    const items = snap.docs
      .map((docSnap): { mst: string; result: TaxLookupResult; cachedAt: number } | null => {
        const d = docSnap.data();
        if (String(d.source ?? '') === 'DEMO') return null;
        const mst = clampStr(d.mst || docSnap.id, 20);
        return {
          mst,
          cachedAt: Number(d.cachedAt) || Date.now(),
          result: {
            ok: true,
            found: Boolean(d.found),
            source: safeEnum<ResultSource>(d.source, ['GDT', 'HYBRID', 'VIETQR'], 'GDT'),
            mst,
            tenChinhThuc: clampStr(d.tenChinhThuc, 300),
            tenQuocTe: clampStr(d.tenQuocTe, 300),
            tenVietTat: clampStr(d.tenVietTat, 150),
            diaChi: clampStr(d.diaChi, 500),
            nguoiDaiDien: clampStr(d.nguoiDaiDien, 150),
            coQuanThue: clampStr(d.coQuanThue, 200),
            ngayDangKy: clampStr(d.ngayDangKy, 40),
            loaiHinh: clampStr(d.loaiHinh, 120),
            ngayThayDoiThongTin: clampStr(d.ngayThayDoiThongTin, 40),
            tinhTrangGoc: clampStr(d.tinhTrangGoc, 300),
            mucDoRuiRo: safeEnum<RiskLevel>(
              d.mucDoRuiRo,
              ['HOAT_DONG', 'TAM_NGUNG', 'RUI_RO_CAO', 'CHUA_XAC_THUC', 'KHONG_TIM_THAY'],
              'CHUA_XAC_THUC',
            ),
            captchaAttempts: clampInt(d.captchaAttempts, 0, 20, 0),
            fetchedAt: clampStr(d.fetchedAt, 40),
            warning: clampStr(d.warning, 500),
          },
        };
      })
      .filter((x): x is { mst: string; result: TaxLookupResult; cachedAt: number } => x !== null);
    return items.sort((a, b) => b.cachedAt - a.cachedAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/* ============================================================================
 * 4. PHIÊN TRA CỨU & DÒNG CHI TIẾT (/users/{uid}/sessions/{sessionId}/rows/{rowId})
 * ========================================================================== */

export async function saveCloudLookupSession(
  uid: string,
  title: string,
  fileName: string,
  provider: ProviderMode,
  rows: BatchRow[],
): Promise<string | null> {
  if (!VALID_ID_REGEX.test(uid) || rows.length === 0) return null;

  const sessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const sessionPath = `users/${uid}/sessions/${sessionId}`;

  let activeCount = 0;
  let highRiskCount = 0;
  let suspendedCount = 0;
  let unverifiedCount = 0;

  for (const r of rows) {
    const risk = r.result?.mucDoRuiRo;
    if (risk === 'HOAT_DONG') activeCount++;
    else if (risk === 'RUI_RO_CAO') highRiskCount++;
    else if (risk === 'TAM_NGUNG') suspendedCount++;
    else if (risk === 'CHUA_XAC_THUC') unverifiedCount++;
  }

  // Giới hạn lưu tối đa 200 dòng/phiên để tối ưu hạn mức ghi Firestore (batch <= 500 ops)
  const boundedRows = rows.slice(0, 200);

  try {
    await waitForUserProfile(uid);
    const batch = writeBatch(db);
    const sessionRef = doc(db, 'users', uid, 'sessions', sessionId);
    const safeTitle = clampStr(title, 200) || `Phiên tra cứu (${rows.length} dòng)`;

    batch.set(sessionRef, {
      ownerId: uid,
      title: safeTitle,
      fileName: clampStr(fileName, 200),
      provider: safeEnum<ProviderMode>(provider, ['hybrid', 'gdt', 'vietqr'], 'hybrid'),
      status: 'saved',
      totalRows: clampInt(rows.length, 0, 50000, 0),
      activeCount: clampInt(activeCount, 0, 50000, 0),
      highRiskCount: clampInt(highRiskCount, 0, 50000, 0),
      suspendedCount: clampInt(suspendedCount, 0, 50000, 0),
      unverifiedCount: clampInt(unverifiedCount, 0, 50000, 0),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (let i = 0; i < boundedRows.length; i++) {
      const r = boundedRows[i];
      const rowDocId = `row_${String(i + 1).padStart(4, '0')}`;
      const rowRef = doc(db, 'users', uid, 'sessions', sessionId, 'rows', rowDocId);

      batch.set(rowRef, {
        ownerId: uid,
        sessionId,
        rowIndex: clampInt(r.rowIndex || i + 1, 1, 50000, i + 1),
        mstGoc: clampStr(r.mstGoc, 40),
        mstChuan: clampStr(r.mstChuan, 20),
        lookupKey: clampStr(r.lookupKey, 20),
        entityType: safeEnum<EntityType>(r.entityType, ['dn', 'cn'], 'dn'),
        validationStatus: safeEnum<ValidationStatus>(
          r.validationStatus,
          ['HOP_LE', 'CANH_BAO_BU_SO_0', 'SAI_CAU_TRUC', 'CCCD_CA_NHAN'],
          'HOP_LE',
        ),
        validationMessage: clampStr(r.validationMessage, 300),
        tenCongTyGoc: clampStr(r.tenCongTyGoc, 300),
        maDoiTuongGoc: clampStr(r.maDoiTuongGoc, 100),
        isDuplicate: Boolean(r.isDuplicate),
        lookupState: safeEnum<RowLookupState>(
          r.lookupState,
          ['CHO', 'DANG_TRA', 'HOAN_THANH', 'LOI'],
          'HOAN_THANH',
        ),
        errorMessage: clampStr(r.errorMessage || '', 400),
        fromCache: Boolean(r.fromCache),
        nameSimilarity:
          typeof r.nameSimilarity === 'number'
            ? Math.max(0, Math.min(100, Math.round(r.nameSimilarity)))
            : -1,
        isNameMismatch: Boolean(r.isNameMismatch),
        resultFound: Boolean(r.result?.found),
        resultSource: clampStr(r.result?.source || '', 16),
        resultTenChinhThuc: clampStr(r.result?.tenChinhThuc || '', 300),
        resultTenQuocTe: clampStr(r.result?.tenQuocTe || '', 300),
        resultTenVietTat: clampStr(r.result?.tenVietTat || '', 150),
        resultDiaChi: clampStr(r.result?.diaChi || '', 500),
        resultNguoiDaiDien: clampStr(r.result?.nguoiDaiDien || '', 150),
        resultCoQuanThue: clampStr(r.result?.coQuanThue || '', 200),
        resultNgayDangKy: clampStr(r.result?.ngayDangKy || '', 40),
        resultLoaiHinh: clampStr(r.result?.loaiHinh || '', 120),
        resultNgayThayDoi: clampStr(r.result?.ngayThayDoiThongTin || '', 40),
        resultTinhTrangGoc: clampStr(r.result?.tinhTrangGoc || '', 300),
        resultMucDoRuiRo: clampStr(r.result?.mucDoRuiRo || '', 24),
        resultFetchedAt: clampStr(r.result?.fetchedAt || '', 40),
        resultWarning: clampStr(r.result?.warning || '', 500),
        createdAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return sessionId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, sessionPath);
  }
}

export async function listCloudSessions(uid: string, maxDocs = 25): Promise<CloudSessionSummary[]> {
  if (!VALID_ID_REGEX.test(uid)) return [];
  const path = `users/${uid}/sessions`;

  try {
    const q = query(
      collection(db, 'users', uid, 'sessions'),
      where('ownerId', '==', uid),
      limit(Math.min(Math.max(1, maxDocs), 50)),
    );
    const snap = await getDocs(q);
    const sessions = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      const ts = d.createdAt as Timestamp | undefined;
      return {
        id: docSnap.id,
        title: clampStr(d.title, 200),
        fileName: clampStr(d.fileName, 200),
        provider: safeEnum<ProviderMode>(d.provider, ['hybrid', 'gdt', 'vietqr'], 'hybrid'),
        status: (d.status === 'archived' ? 'archived' : 'saved') as 'saved' | 'archived',
        totalRows: Number(d.totalRows) || 0,
        activeCount: Number(d.activeCount) || 0,
        highRiskCount: Number(d.highRiskCount) || 0,
        suspendedCount: Number(d.suspendedCount) || 0,
        unverifiedCount: Number(d.unverifiedCount) || 0,
        createdAtMs: ts && typeof ts.toMillis === 'function' ? ts.toMillis() : Date.now(),
      };
    });
    return sessions.sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadCloudSessionRows(uid: string, sessionId: string): Promise<BatchRow[]> {
  if (!VALID_ID_REGEX.test(uid) || !VALID_ID_REGEX.test(sessionId)) return [];
  const path = `users/${uid}/sessions/${sessionId}/rows`;

  try {
    const q = query(
      collection(db, 'users', uid, 'sessions', sessionId, 'rows'),
      where('ownerId', '==', uid),
      where('sessionId', '==', sessionId),
      limit(200),
    );
    const snap = await getDocs(q);
    const rows = snap.docs.map((docSnap, idx) => {
      const d = docSnap.data();
      const hasResult = Boolean(d.resultSource);
      const row: BatchRow = {
        id: `cloud_${sessionId}_${docSnap.id}`,
        rowIndex: Number(d.rowIndex) || idx + 1,
        mstGoc: String(d.mstGoc || ''),
        mstChuan: String(d.mstChuan || ''),
        lookupKey: String(d.lookupKey || ''),
        entityType: safeEnum<EntityType>(d.entityType, ['dn', 'cn'], 'dn'),
        validationStatus: safeEnum<ValidationStatus>(
          d.validationStatus,
          ['HOP_LE', 'CANH_BAO_BU_SO_0', 'SAI_CAU_TRUC', 'CCCD_CA_NHAN'],
          'HOP_LE',
        ),
        validationMessage: String(d.validationMessage || ''),
        tenCongTyGoc: String(d.tenCongTyGoc || ''),
        maDoiTuongGoc: String(d.maDoiTuongGoc || ''),
        isDuplicate: Boolean(d.isDuplicate),
        lookupState: safeEnum<RowLookupState>(
          d.lookupState,
          ['CHO', 'DANG_TRA', 'HOAN_THANH', 'LOI'],
          'HOAN_THANH',
        ),
        errorMessage: d.errorMessage ? String(d.errorMessage) : undefined,
        fromCache: Boolean(d.fromCache),
        nameSimilarity:
          typeof d.nameSimilarity === 'number' && d.nameSimilarity >= 0
            ? d.nameSimilarity
            : undefined,
        isNameMismatch:
          typeof d.nameSimilarity === 'number' && d.nameSimilarity >= 0
            ? Boolean(d.isNameMismatch)
            : undefined,
        result: hasResult
          ? {
              ok: true,
              found: Boolean(d.resultFound),
              source: safeEnum<ResultSource>(
                d.resultSource,
                ['GDT', 'HYBRID', 'VIETQR'],
                'GDT',
              ),
              mst: String(d.mstChuan || ''),
              tenChinhThuc: String(d.resultTenChinhThuc || ''),
              tenQuocTe: String(d.resultTenQuocTe || ''),
              tenVietTat: String(d.resultTenVietTat || ''),
              diaChi: String(d.resultDiaChi || ''),
              nguoiDaiDien: String(d.resultNguoiDaiDien || ''),
              coQuanThue: String(d.resultCoQuanThue || ''),
              ngayDangKy: String(d.resultNgayDangKy || ''),
              loaiHinh: String(d.resultLoaiHinh || ''),
              ngayThayDoiThongTin: String(d.resultNgayThayDoi || ''),
              tinhTrangGoc: String(d.resultTinhTrangGoc || ''),
              mucDoRuiRo: safeEnum<RiskLevel>(
                d.resultMucDoRuiRo,
                ['HOAT_DONG', 'TAM_NGUNG', 'RUI_RO_CAO', 'CHUA_XAC_THUC', 'KHONG_TIM_THAY'],
                'CHUA_XAC_THUC',
              ),
              captchaAttempts: 0,
              fetchedAt: String(d.resultFetchedAt || ''),
              warning: String(d.resultWarning || ''),
            }
          : undefined,
      };
      return row;
    });
    return rows.sort((a, b) => a.rowIndex - b.rowIndex);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteCloudSession(uid: string, sessionId: string): Promise<void> {
  if (!VALID_ID_REGEX.test(uid) || !VALID_ID_REGEX.test(sessionId)) return;
  const sessionPath = `users/${uid}/sessions/${sessionId}`;

  try {
    // Xóa các dòng con trước rồi xóa tài liệu phiên cha
    const rowsQ = query(
      collection(db, 'users', uid, 'sessions', sessionId, 'rows'),
      where('ownerId', '==', uid),
      where('sessionId', '==', sessionId),
      limit(200),
    );
    const rowsSnap = await getDocs(rowsQ);
    const batch = writeBatch(db);
    rowsSnap.docs.forEach((r) => batch.delete(r.ref));
    batch.delete(doc(db, 'users', uid, 'sessions', sessionId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, sessionPath);
  }
}
