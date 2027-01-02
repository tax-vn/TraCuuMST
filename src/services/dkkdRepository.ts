import type {
  CompanyEmailRecord,
  CompanyPhoneRecord,
  DkkdAnnouncementRaw,
  DkkdAnnouncementRecord,
  DkkdPdfStatus,
  DkkdScanLogRecord,
  DkkdSyncStatus,
  DkkdTabId,
  EffectivePermissions,
  TaxLookupResult,
} from '../types';
import { db, saveCachedResult, stripSensitiveContacts, type MstCacheRecord } from './db';
import { saveCloudCachedMst } from './cloudSyncService';
import { saveCompanyContact } from './contactDirectoryService';
import { queueBusinessSyncToD1, taxResultToD1SyncRow } from './d1DirectoryService';
import { isValidContactEmail, isValidContactPhone } from '../utils/contactMasker';

/**
 * Lớp kho dữ liệu tập trung cho Module ĐKKD & Kho Cơ sở dữ liệu MST.
 * Mọi thao tác đọc/ghi giữa Dexie IndexedDB, Cloud mstCache và kho liên hệ bảo mật Firestore đi qua đây.
 */

export async function getMstCacheRecord(mst: string): Promise<MstCacheRecord | undefined> {
  return db.mstCache.get(mst);
}

export async function listAllMstCacheRecords(): Promise<MstCacheRecord[]> {
  const all = await db.mstCache.toArray();
  return all
    .filter((rec) => (rec.source as string) !== 'DEMO' && (rec.data?.source as string) !== 'DEMO')
    .sort((a, b) => {
      const tA = new Date(a.fetchedAt || 0).getTime();
      const tB = new Date(b.fetchedAt || 0).getTime();
      return tB - tA;
    });
}

export async function updateMstCacheNote(mst: string, note: string): Promise<void> {
  const existing = await db.mstCache.get(mst);
  if (!existing) return;
  await db.mstCache.put({
    ...existing,
    note: note.trim().slice(0, 300),
  });
}

export async function deleteMstCacheRecords(msts: string[]): Promise<void> {
  if (msts.length === 0) return;
  await db.mstCache.bulkDelete(msts);
}

export interface UpsertMstFromDkkdParams {
  mst: string;
  taxResult: TaxLookupResult;
  tabId: DkkdTabId;
  loaiThongBao: string;
  thoiGian: string;
  diaDiem: string;
  detailUrl: string;
  cloudUserId?: string;
}

/**
 * Lưu hoặc cập nhật bản ghi MST vào IndexedDB (kèm metadata ĐKKD) và tự động đồng bộ Cloud mstCache khi đã đăng nhập.
 */
export async function upsertMstFromDkkd(
  params: UpsertMstFromDkkdParams,
): Promise<{ isNew: boolean; record: MstCacheRecord }> {
  const existing = await db.mstCache.get(params.mst);
  const isRiskTab = params.tabId === 'VI_PHAM_THU_HOI' || params.tabId === 'GIAI_THE';
  const sanitized = stripSensitiveContacts(params.taxResult);

  await saveCachedResult(params.mst, sanitized, {
    dkkdTab: params.tabId,
    dkkdLoaiThongBao: params.loaiThongBao,
    dkkdThoiGianPhatSinh: params.thoiGian,
    dkkdDiaDiem: params.diaDiem,
    dkkdDetailUrl: params.detailUrl || existing?.dkkdDetailUrl,
    dkkdRiskFlag: isRiskTab ? true : Boolean(existing?.dkkdRiskFlag),
    updatedSource: 'DKKD_SCAN',
  });

  // Tự động đồng bộ doanh nghiệp mới/cập nhật từ Bố cáo ĐKKD lên Kho Cloudflare D1
  if (sanitized.ok && sanitized.found) {
    queueBusinessSyncToD1(taxResultToD1SyncRow(sanitized));
  }

  // Đồng bộ tự động lên kho Cloud mstCache & Kho DB MST dùng chung (/publicMstDirectory) trên Firebase khi đã đăng nhập
  if (params.cloudUserId && sanitized.ok) {
    void saveCloudCachedMst(params.cloudUserId, params.mst, sanitized).catch(() => {
      // Không chặn luồng cục bộ nếu kết nối đám mây tạm thời yếu
    });
  }

  const saved = (await db.mstCache.get(params.mst)) as MstCacheRecord;
  return { isNew: !existing, record: saved };
}

/**
 * Chỉ bổ sung metadata Bố cáo ĐKKD vào bản ghi mstCache sẵn có (khi bỏ qua gọi API GDT).
 */
export async function attachDkkdMetaToExistingMst(params: {
  mst: string;
  tabId: DkkdTabId;
  loaiThongBao: string;
  thoiGian: string;
  diaDiem: string;
  detailUrl: string;
}): Promise<MstCacheRecord | undefined> {
  const existing = await db.mstCache.get(params.mst);
  if (!existing) return undefined;

  const isRiskTab = params.tabId === 'VI_PHAM_THU_HOI' || params.tabId === 'GIAI_THE';
  const updated: MstCacheRecord = {
    ...existing,
    dkkdTab: params.tabId,
    dkkdLoaiThongBao: params.loaiThongBao || existing.dkkdLoaiThongBao,
    dkkdThoiGianPhatSinh: params.thoiGian || existing.dkkdThoiGianPhatSinh,
    dkkdDiaDiem: params.diaDiem || existing.dkkdDiaDiem,
    dkkdDetailUrl: params.detailUrl || existing.dkkdDetailUrl,
    dkkdRiskFlag: isRiskTab ? true : existing.dkkdRiskFlag,
    updatedSource: 'DKKD_SCAN',
  };

  await db.mstCache.put(updated);
  return updated;
}

/**
 * Lưu Email & SĐT trích từ file PDF Bố cáo ĐKKD trực tiếp vào 2 collection tách đôi bảo mật Firestore
 * (tuyệt đối KHÔNG lưu thô vào IndexedDB công khai).
 */
export async function persistExtractedPdfContactToSecureVault(params: {
  mst: string;
  email?: string;
  phone?: string;
  tabId: DkkdTabId;
  usedOcrFallback?: boolean;
  userEmail?: string | null;
  permissions: EffectivePermissions;
}): Promise<{
  emailRecord?: CompanyEmailRecord;
  phoneRecord?: CompanyPhoneRecord;
}> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  const cleanPhone = (params.phone || '').trim();
  const validEmail = cleanEmail && cleanEmail.includes('@') && isValidContactEmail(cleanEmail) ? cleanEmail : '';
  const validPhone = cleanPhone && isValidContactPhone(cleanPhone) ? cleanPhone : '';

  if (!validEmail && !validPhone) return {};

  const canWriteEmail =
    Boolean(validEmail) &&
    Boolean(params.userEmail) &&
    (params.permissions.isPrimaryAdmin ||
      (params.permissions.canEditContact && params.permissions.canViewEmail));

  const canWritePhone =
    Boolean(validPhone) &&
    Boolean(params.userEmail) &&
    (params.permissions.isPrimaryAdmin ||
      (params.permissions.canEditContact && params.permissions.canViewPhone));

  if (!canWriteEmail && !canWritePhone) {
    return {};
  }

  const aiSuffix = params.usedOcrFallback ? ' (Vision AI OCR)' : '';
  const note =
    params.tabId === 'DANG_KY_MOI'
      ? `Trích tự động từ PDF Bố cáo Đăng ký mới ĐKKD${aiSuffix}`
      : `Cập nhật mới nhất từ PDF Bố cáo Thay đổi ĐKKD${aiSuffix}`;

  try {
    return await saveCompanyContact({
      mst: params.mst,
      email: canWriteEmail ? validEmail : undefined,
      phone: canWritePhone ? validPhone : undefined,
      note,
      source: 'lookup',
      saveEmail: canWriteEmail,
      savePhone: canWritePhone,
      updatedByEmail: params.userEmail!,
    });
  } catch {
    return {};
  }
}

/* ============================================================================
 * NHẬT KÝ BỐ CÁO ĐÃ QUÉT (dkkdAnnouncements) & LỊCH SỬ ĐỢT QUÉT (dkkdScanLogs)
 * ========================================================================== */

export async function listDkkdAnnouncements(limitCount = 500): Promise<DkkdAnnouncementRecord[]> {
  const items = await db.dkkdAnnouncements.orderBy('scannedAt').reverse().limit(limitCount).toArray();
  return items;
}

export async function upsertDkkdAnnouncement(
  raw: DkkdAnnouncementRaw,
  initialStatus: DkkdSyncStatus = 'PENDING',
): Promise<{ record: DkkdAnnouncementRecord; alreadyExisted: boolean }> {
  const existing = await db.dkkdAnnouncements
    .where('[mst+tabId+thoiGian]')
    .equals([raw.mst, raw.tabId, raw.thoiGian])
    .first();

  const nowIso = new Date().toISOString();

  if (existing && typeof existing.id === 'number') {
    const updated: DkkdAnnouncementRecord = {
      ...existing,
      tenDoanhNghiep: raw.tenDoanhNghiep || existing.tenDoanhNghiep,
      diaDiem: raw.diaDiem || existing.diaDiem,
      loaiThongBao: raw.loaiThongBao || existing.loaiThongBao,
      detailUrl: raw.detailUrl || existing.detailUrl,
      pageNumber: raw.pageNumber ?? existing.pageNumber,
      pdfPostbackTarget: raw.pdfPostbackTarget || existing.pdfPostbackTarget,
      pdfPostbackArg: raw.pdfPostbackArg ?? existing.pdfPostbackArg,
      pdfInputName: raw.pdfInputName || existing.pdfInputName,
      updatedAt: nowIso,
    };
    await db.dkkdAnnouncements.put(updated);
    return { record: updated, alreadyExisted: true };
  }

  const record: DkkdAnnouncementRecord = {
    mst: raw.mst,
    tabId: raw.tabId,
    thoiGian: raw.thoiGian,
    tenDoanhNghiep: raw.tenDoanhNghiep,
    diaDiem: raw.diaDiem,
    loaiThongBao: raw.loaiThongBao,
    detailUrl: raw.detailUrl,
    pageNumber: raw.pageNumber,
    pdfPostbackTarget: raw.pdfPostbackTarget,
    pdfPostbackArg: raw.pdfPostbackArg,
    pdfInputName: raw.pdfInputName,
    syncStatus: initialStatus,
    pdfStatus: 'NONE',
    scannedAt: nowIso,
    updatedAt: nowIso,
  };
  const id = await db.dkkdAnnouncements.add(record);
  return { record: { ...record, id }, alreadyExisted: false };
}

export async function updateDkkdAnnouncementState(
  id: number,
  patch: Partial<
    Pick<
      DkkdAnnouncementRecord,
      | 'syncStatus'
      | 'pdfStatus'
      | 'pdfUsedVisionAi'
      | 'pdfSource'
      | 'hasExtractedEmail'
      | 'hasExtractedPhone'
      | 'errorMessage'
      | 'taxTenChinhThuc'
      | 'taxDiaChi'
      | 'taxCoQuanThue'
      | 'taxNguoiDaiDien'
      | 'taxTinhTrangGoc'
      | 'taxMucDoRuiRo'
    >
  >,
): Promise<DkkdAnnouncementRecord | undefined> {
  const existing = await db.dkkdAnnouncements.get(id);
  if (!existing) return undefined;
  const updated: DkkdAnnouncementRecord = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await db.dkkdAnnouncements.put(updated);
  return updated;
}

export async function clearDkkdAnnouncements(): Promise<void> {
  await db.dkkdAnnouncements.clear();
}

export async function addDkkdScanLog(log: Omit<DkkdScanLogRecord, 'id'>): Promise<number> {
  const id = await db.dkkdScanLogs.add(log);
  // Giữ gọn 50 đợt quét gần nhất
  const all = await db.dkkdScanLogs.orderBy('scannedAt').reverse().toArray();
  if (all.length > 50) {
    const toDelete = all
      .slice(50)
      .map((l) => l.id)
      .filter((x): x is number => typeof x === 'number');
    if (toDelete.length > 0) {
      await db.dkkdScanLogs.bulkDelete(toDelete);
    }
  }
  return id;
}

export async function listDkkdScanLogs(limitCount = 20): Promise<DkkdScanLogRecord[]> {
  return db.dkkdScanLogs.orderBy('scannedAt').reverse().limit(limitCount).toArray();
}
