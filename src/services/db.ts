import Dexie, { type Table } from 'dexie';
import type {
  BatchRow,
  CacheDurationDays,
  DkkdAnnouncementRecord,
  DkkdScanLogRecord,
  DkkdTabId,
  ProviderMode,
  ResultSource,
  TaxLookupResult,
} from '../types';

export interface MstCacheRecord {
  mst: string; // Khóa chính (VD: "0100109106", "0100109106-001", hoặc CCCD 12 số)
  source: ResultSource;
  fetchedAt: string; // ISO string
  data: TaxLookupResult;
  // Các trường mở rộng liên kết Bố cáo Điện tử ĐKKD (version 2)
  dkkdTab?: DkkdTabId;
  dkkdLoaiThongBao?: string;
  dkkdThoiGianPhatSinh?: string;
  dkkdDiaDiem?: string;
  dkkdDetailUrl?: string;
  dkkdRiskFlag?: boolean;
  updatedSource?: 'MANUAL' | 'DKKD_SCAN';
  note?: string;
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
  dkkdAnnouncements!: Table<DkkdAnnouncementRecord, number>;
  dkkdScanLogs!: Table<DkkdScanLogRecord, number>;

  constructor() {
    super('TraCuuMSTProDB');

    // Version 1 giữ nguyên để đảm bảo migrate an toàn không mất dữ liệu cũ
    this.version(1).stores({
      mstCache: 'mst, source, fetchedAt',
      lookupSessions: '++id, createdAt, title',
    });

    // Version 2: Mở rộng chỉ mục mstCache + thêm dkkdAnnouncements & dkkdScanLogs
    this.version(2)
      .stores({
        mstCache: 'mst, source, fetchedAt, dkkdTab, dkkdRiskFlag, updatedSource',
        lookupSessions: '++id, createdAt, title',
        dkkdAnnouncements:
          '++id, &[mst+tabId+thoiGian], mst, tabId, diaDiem, loaiThongBao, thoiGian, syncStatus, scannedAt',
        dkkdScanLogs: '++id, scannedAt, mode',
      })
      .upgrade(async (tx) => {
        await tx
          .table('mstCache')
          .toCollection()
          .modify((rec: MstCacheRecord) => {
            if (!rec.updatedSource) {
              rec.updatedSource = 'MANUAL';
            }
          });
      });
  }
}

export const db = new TraCuuMSTDatabase();

export function stripSensitiveContacts(result: TaxLookupResult): TaxLookupResult {
  if (!result.email && !result.soDienThoai) return result;
  const copy = { ...result };
  delete copy.email;
  delete copy.soDienThoai;
  return copy;
}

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

/**
 * Lưu kết quả tra cứu thành công vào IndexedDB Cache (không lưu thô Email/SĐT nhạy cảm; bảo toàn metadata ĐKKD & ghi chú đã có).
 */
export async function saveCachedResult(
  mstKey: string,
  result: TaxLookupResult,
  extraMeta?: Partial<
    Pick<
      MstCacheRecord,
      | 'dkkdTab'
      | 'dkkdLoaiThongBao'
      | 'dkkdThoiGianPhatSinh'
      | 'dkkdDiaDiem'
      | 'dkkdDetailUrl'
      | 'dkkdRiskFlag'
      | 'updatedSource'
      | 'note'
    >
  >,
): Promise<void> {
  if (!result.ok) return;
  const sanitized = stripSensitiveContacts(result);
  const existing = await db.mstCache.get(mstKey).catch(() => undefined);

  await db.mstCache.put({
    mst: mstKey,
    source: sanitized.source,
    fetchedAt: sanitized.fetchedAt || new Date().toISOString(),
    data: sanitized,
    dkkdTab: extraMeta?.dkkdTab ?? existing?.dkkdTab,
    dkkdLoaiThongBao: extraMeta?.dkkdLoaiThongBao ?? existing?.dkkdLoaiThongBao,
    dkkdThoiGianPhatSinh: extraMeta?.dkkdThoiGianPhatSinh ?? existing?.dkkdThoiGianPhatSinh,
    dkkdDiaDiem: extraMeta?.dkkdDiaDiem ?? existing?.dkkdDiaDiem,
    dkkdDetailUrl: extraMeta?.dkkdDetailUrl ?? existing?.dkkdDetailUrl,
    dkkdRiskFlag: extraMeta?.dkkdRiskFlag ?? existing?.dkkdRiskFlag,
    updatedSource: extraMeta?.updatedSource ?? existing?.updatedSource ?? 'MANUAL',
    note: extraMeta?.note !== undefined ? extraMeta.note : existing?.note,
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
  dkkdAnnouncementsCount: number;
  dkkdScanLogsCount: number;
  dkkdRiskFlagCount: number;
}> {
  const [all, dkkdAnnouncementsCount, dkkdScanLogsCount] = await Promise.all([
    db.mstCache.toArray(),
    db.dkkdAnnouncements.count(),
    db.dkkdScanLogs.count(),
  ]);

  let gdtOrHybrid = 0;
  let vietqrOnly = 0;
  let demoCount = 0;
  let dkkdRiskFlagCount = 0;

  for (const rec of all) {
    if (rec.source === 'GDT' || rec.source === 'HYBRID') gdtOrHybrid += 1;
    else if (rec.source === 'VIETQR') vietqrOnly += 1;
    else if (rec.source === 'DEMO') demoCount += 1;
    if (rec.dkkdRiskFlag) dkkdRiskFlagCount += 1;
  }

  return {
    total: all.length,
    gdtOrHybrid,
    vietqrOnly,
    demoCount,
    dkkdAnnouncementsCount,
    dkkdScanLogsCount,
    dkkdRiskFlagCount,
  };
}

export async function clearMstCache(): Promise<void> {
  await db.mstCache.clear();
}

export async function exportCacheToJsonString(): Promise<string> {
  const [records, dkkdAnnouncements, dkkdScanLogs] = await Promise.all([
    db.mstCache.toArray(),
    db.dkkdAnnouncements.toArray(),
    db.dkkdScanLogs.toArray(),
  ]);

  return JSON.stringify(
    {
      app: 'TraCuuMST Pro',
      version: 2,
      exportedAt: new Date().toISOString(),
      count: records.length,
      records,
      dkkdAnnouncements,
      dkkdScanLogs,
    },
    null,
    2,
  );
}

export interface JsonImportResult {
  mstCacheCount: number;
  dkkdAnnouncementsCount: number;
  dkkdScanLogsCount: number;
}

export async function importCacheFromJsonString(jsonText: string): Promise<JsonImportResult> {
  const parsed = JSON.parse(jsonText) as Record<string, unknown> | unknown[];
  const rawRecords = Array.isArray(parsed) ? parsed : parsed?.records;
  const rawAnnouncements = Array.isArray(parsed) ? [] : parsed?.dkkdAnnouncements;
  const rawScanLogs = Array.isArray(parsed) ? [] : parsed?.dkkdScanLogs;

  const validRecords: MstCacheRecord[] = [];
  if (Array.isArray(rawRecords)) {
    for (const item of rawRecords) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as MstCacheRecord).mst === 'string' &&
        (item as MstCacheRecord).mst.trim() &&
        (item as MstCacheRecord).data &&
        typeof (item as MstCacheRecord).data === 'object'
      ) {
        const rec = item as MstCacheRecord;
        validRecords.push({
          mst: rec.mst.trim(),
          source: rec.source || rec.data.source || 'GDT',
          fetchedAt: rec.fetchedAt || rec.data.fetchedAt || new Date().toISOString(),
          data: stripSensitiveContacts(rec.data as TaxLookupResult),
          dkkdTab: rec.dkkdTab,
          dkkdLoaiThongBao: rec.dkkdLoaiThongBao,
          dkkdThoiGianPhatSinh: rec.dkkdThoiGianPhatSinh,
          dkkdDiaDiem: rec.dkkdDiaDiem,
          dkkdDetailUrl: rec.dkkdDetailUrl,
          dkkdRiskFlag: rec.dkkdRiskFlag,
          updatedSource: rec.updatedSource || 'MANUAL',
          note: rec.note,
        });
      }
    }
  }

  let dkkdAnnouncementsCount = 0;
  if (Array.isArray(rawAnnouncements) && rawAnnouncements.length > 0) {
    for (const raw of rawAnnouncements) {
      if (!raw || typeof raw !== 'object') continue;
      const ann = raw as DkkdAnnouncementRecord;
      if (!ann.mst || !ann.tabId || !ann.thoiGian) continue;
      const existing = await db.dkkdAnnouncements
        .where('[mst+tabId+thoiGian]')
        .equals([ann.mst, ann.tabId, ann.thoiGian])
        .first();
      const payload: DkkdAnnouncementRecord = {
        mst: String(ann.mst).trim(),
        tabId: ann.tabId,
        thoiGian: String(ann.thoiGian).trim(),
        tenDoanhNghiep: String(ann.tenDoanhNghiep || ''),
        diaDiem: String(ann.diaDiem || ''),
        loaiThongBao: String(ann.loaiThongBao || ''),
        detailUrl: String(ann.detailUrl || ''),
        pageNumber: ann.pageNumber,
        pdfPostbackTarget: ann.pdfPostbackTarget,
        pdfPostbackArg: ann.pdfPostbackArg,
        pdfInputName: ann.pdfInputName,
        syncStatus: ann.syncStatus || 'PENDING',
        pdfStatus: ann.pdfStatus || 'NONE',
        hasExtractedEmail: Boolean(ann.hasExtractedEmail),
        hasExtractedPhone: Boolean(ann.hasExtractedPhone),
        errorMessage: ann.errorMessage,
        taxTenChinhThuc: ann.taxTenChinhThuc,
        taxDiaChi: ann.taxDiaChi,
        taxCoQuanThue: ann.taxCoQuanThue,
        taxNguoiDaiDien: ann.taxNguoiDaiDien,
        taxTinhTrangGoc: ann.taxTinhTrangGoc,
        taxMucDoRuiRo: ann.taxMucDoRuiRo,
        scannedAt: ann.scannedAt || new Date().toISOString(),
        updatedAt: ann.updatedAt,
      };
      if (existing && typeof existing.id === 'number') {
        await db.dkkdAnnouncements.put({ ...payload, id: existing.id });
      } else {
        await db.dkkdAnnouncements.add(payload);
      }
      dkkdAnnouncementsCount += 1;
    }
  }

  let dkkdScanLogsCount = 0;
  if (Array.isArray(rawScanLogs) && rawScanLogs.length > 0) {
    const validLogs: DkkdScanLogRecord[] = [];
    for (const raw of rawScanLogs) {
      if (!raw || typeof raw !== 'object') continue;
      const log = raw as DkkdScanLogRecord;
      if (!log.scannedAt) continue;
      validLogs.push({
        scannedAt: String(log.scannedAt),
        tabsScanned: Array.isArray(log.tabsScanned) ? log.tabsScanned : [],
        totalExtracted: Number(log.totalExtracted) || 0,
        newMstCount: Number(log.newMstCount) || 0,
        updatedMstCount: Number(log.updatedMstCount) || 0,
        riskAlertCount: Number(log.riskAlertCount) || 0,
        pdfContactsFound: Number(log.pdfContactsFound) || 0,
        mode: log.mode || 'WORKER',
      });
    }
    if (validLogs.length > 0) {
      await db.dkkdScanLogs.bulkAdd(validLogs);
      dkkdScanLogsCount = validLogs.length;
    }
  }

  if (validRecords.length === 0 && dkkdAnnouncementsCount === 0 && dkkdScanLogsCount === 0) {
    throw new Error('Không tìm thấy bản ghi MST hoặc dữ liệu ĐKKD hợp lệ nào trong file JSON.');
  }

  if (validRecords.length > 0) {
    await db.mstCache.bulkPut(validRecords);
  }

  return {
    mstCacheCount: validRecords.length,
    dkkdAnnouncementsCount,
    dkkdScanLogsCount,
  };
}
