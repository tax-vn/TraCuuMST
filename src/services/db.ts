import Dexie, { type Table } from 'dexie';
import type {
  BatchRow,
  CacheDurationDays,
  ProviderMode,
  ResultSource,
  TaxLookupResult,
} from '../types';

export interface MstCacheRecord {
  mst: string; // Khóa chính (VD: "0100109106", "0100109106-001", hoặc CCCD 12 số)
  source: ResultSource;
  fetchedAt: string; // ISO string
  data: TaxLookupResult;
}

export interface LookupSessionRecord {
  id?: number;
  createdAt: string;
  title: string;
  sourceName: string;
  provider: ProviderMode;
  totalRows: number;
  uniqueMsts: number;
  activeCount: number;
  highRiskCount: number;
  suspendedCount: number;
  mismatchCount: number;
  rows: BatchRow[];
}

class TraCuuMSTDatabase extends Dexie {
  mstCache!: Table<MstCacheRecord, string>;
  lookupSessions!: Table<LookupSessionRecord, number>;

  constructor() {
    super('TraCuuMSTProDB');
    this.version(1).stores({
      mstCache: 'mst, source, fetchedAt',
      lookupSessions: '++id, createdAt, title',
    });
  }
}

export const db = new TraCuuMSTDatabase();

/**
 * Đọc kết quả từ IndexedDB Cache kèm cơ chế Nâng cấp Cache thông minh:
 * - Nếu cacheDays === 0 (Luôn tra mới) -> trả null.
 * - Nếu bản ghi quá hạn TTL -> trả null.
 * - Nếu bản ghi chỉ là VIETQR (CHUA_XAC_THUC) mà người dùng đang chạy GDT/HYBRID -> trả null để tự tra mới GDT.
 * - Nếu bản ghi là DEMO mà người dùng đã tắt chế độ Demo -> trả null để tra dữ liệu thật.
 */
export async function getSmartCachedResult(
  mstKey: string,
  provider: ProviderMode,
  cacheDays: CacheDurationDays,
  demoMode: boolean,
): Promise<TaxLookupResult | null> {
  if (cacheDays === 0) return null;

  const record = await db.mstCache.get(mstKey);
  if (!record || !record.data) return null;

  // Không dùng dữ liệu Demo khi đang tra cứu thực tế
  if (record.source === 'DEMO' && !demoMode) {
    return null;
  }

  // Kiểm tra hạn lưu cache
  const fetchedMs = new Date(record.fetchedAt).getTime();
  const maxAgeMs = cacheDays * 24 * 60 * 60 * 1000;
  if (Number.isNaN(fetchedMs) || Date.now() - fetchedMs > maxAgeMs) {
    return null;
  }

  // Nâng cấp cache thông minh: VIETQR (CHUA_XAC_THUC) -> GDT / HYBRID
  if (
    (provider === 'gdt' || provider === 'hybrid') &&
    record.source === 'VIETQR' &&
    record.data.mucDoRuiRo === 'CHUA_XAC_THUC'
  ) {
    return null;
  }

  return record.data;
}

function stripSensitiveContacts(result: TaxLookupResult): TaxLookupResult {
  if (!result.email && !result.soDienThoai) return result;
  const copy = { ...result };
  delete copy.email;
  delete copy.soDienThoai;
  return copy;
}

/**
 * Lưu kết quả tra cứu thành công vào IndexedDB Cache (không lưu thô Email/SĐT nhạy cảm).
 */
export async function saveCachedResult(mstKey: string, result: TaxLookupResult): Promise<void> {
  if (!result.ok) return;
  const sanitized = stripSensitiveContacts(result);
  await db.mstCache.put({
    mst: mstKey,
    source: sanitized.source,
    fetchedAt: sanitized.fetchedAt || new Date().toISOString(),
    data: sanitized,
  });
}

/**
 * Lưu một phiên tra cứu vào lịch sử IndexedDB (tự giới hạn tối đa 30 phiên gần nhất).
 */
export async function saveLookupSession(
  title: string,
  sourceName: string,
  provider: ProviderMode,
  rows: BatchRow[],
): Promise<number> {
  const uniqueSet = new Set(rows.filter((r) => r.lookupKey).map((r) => r.lookupKey));
  const activeCount = rows.filter((r) => r.result?.mucDoRuiRo === 'HOAT_DONG').length;
  const highRiskCount = rows.filter((r) => r.result?.mucDoRuiRo === 'RUI_RO_CAO').length;
  const suspendedCount = rows.filter((r) => r.result?.mucDoRuiRo === 'TAM_NGUNG').length;
  const mismatchCount = rows.filter((r) => r.isNameMismatch).length;

  const sanitizedRows = rows.map((row) =>
    row.result ? { ...row, result: stripSensitiveContacts(row.result) } : row,
  );

  const id = await db.lookupSessions.add({
    createdAt: new Date().toISOString(),
    title,
    sourceName,
    provider,
    totalRows: sanitizedRows.length,
    uniqueMsts: uniqueSet.size,
    activeCount,
    highRiskCount,
    suspendedCount,
    mismatchCount,
    rows: sanitizedRows,
  });

  // Giữ lại 30 phiên gần nhất để trình duyệt luôn gọn nhẹ
  const allSessions = await db.lookupSessions.orderBy('createdAt').reverse().toArray();
  if (allSessions.length > 30) {
    const toDelete = allSessions
      .slice(30)
      .map((s) => s.id)
      .filter((x): x is number => typeof x === 'number');
    if (toDelete.length > 0) {
      await db.lookupSessions.bulkDelete(toDelete);
    }
  }

  return id;
}

export async function getAllSessions(): Promise<LookupSessionRecord[]> {
  return db.lookupSessions.orderBy('createdAt').reverse().toArray();
}

export async function deleteSession(id: number): Promise<void> {
  await db.lookupSessions.delete(id);
}

export async function getCacheStats(): Promise<{
  total: number;
  gdtOrHybrid: number;
  vietqrOnly: number;
  demoCount: number;
}> {
  const all = await db.mstCache.toArray();
  let gdtOrHybrid = 0;
  let vietqrOnly = 0;
  let demoCount = 0;

  for (const rec of all) {
    if (rec.source === 'GDT' || rec.source === 'HYBRID') gdtOrHybrid += 1;
    else if (rec.source === 'VIETQR') vietqrOnly += 1;
    else if (rec.source === 'DEMO') demoCount += 1;
  }

  return {
    total: all.length,
    gdtOrHybrid,
    vietqrOnly,
    demoCount,
  };
}

export async function clearMstCache(): Promise<void> {
  await db.mstCache.clear();
}

export async function exportCacheToJsonString(): Promise<string> {
  const records = await db.mstCache.toArray();
  return JSON.stringify(
    {
      app: 'TraCuuMST Pro',
      version: 1,
      exportedAt: new Date().toISOString(),
      count: records.length,
      records,
    },
    null,
    2,
  );
}

export async function importCacheFromJsonString(jsonText: string): Promise<number> {
  const parsed = JSON.parse(jsonText);
  const rawRecords = Array.isArray(parsed) ? parsed : parsed?.records;
  if (!Array.isArray(rawRecords)) {
    throw new Error('Định dạng file JSON sao lưu không hợp lệ.');
  }

  const validRecords: MstCacheRecord[] = [];
  for (const item of rawRecords) {
    if (
      item &&
      typeof item.mst === 'string' &&
      item.mst.trim() &&
      item.data &&
      typeof item.data === 'object'
    ) {
      validRecords.push({
        mst: item.mst.trim(),
        source: item.source || item.data.source || 'GDT',
        fetchedAt: item.fetchedAt || item.data.fetchedAt || new Date().toISOString(),
        data: item.data as TaxLookupResult,
      });
    }
  }

  if (validRecords.length === 0) {
    throw new Error('Không tìm thấy bản ghi MST hợp lệ nào trong file JSON.');
  }

  await db.mstCache.bulkPut(validRecords);
  return validRecords.length;
}
