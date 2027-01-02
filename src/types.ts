export type ProviderMode = 'hybrid' | 'gdt' | 'vietqr';
export type EntityType = 'dn' | 'cn';
export type ResultSource = 'GDT' | 'HYBRID' | 'VIETQR';

export type RiskLevel =
  | 'HOAT_DONG'
  | 'TAM_NGUNG'
  | 'RUI_RO_CAO'
  | 'CHUA_XAC_THUC'
  | 'KHONG_TIM_THAY';

export type ValidationStatus =
  | 'HOP_LE'
  | 'CANH_BAO_BU_SO_0'
  | 'SAI_CAU_TRUC'
  | 'CCCD_CA_NHAN';

export type RowLookupState = 'CHO' | 'DANG_TRA' | 'HOAN_THANH' | 'LOI';

export interface TaxLookupResult {
  ok: boolean;
  found: boolean;
  source: ResultSource;
  mst: string;
  tenChinhThuc: string;
  tenQuocTe: string;
  tenVietTat: string;
  diaChi: string;
  nguoiDaiDien: string;
  coQuanThue: string;
  ngayDangKy?: string;
  loaiHinh?: string;
  nganhNgheChinh?: string;
  email?: string;
  soDienThoai?: string;
  ngayThayDoiThongTin: string;
  tinhTrangGoc: string;
  mucDoRuiRo: RiskLevel;
  captchaAttempts: number;
  fetchedAt: string;
  warning: string;
}

export interface MemberPermissionRecord {
  email: string;
  displayName: string;
  active: boolean;
  canViewEmail: boolean;
  canViewPhone: boolean;
  canExportExcel: boolean;
  canEditContact: boolean;
  grantedBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface EffectivePermissions {
  isSignedIn: boolean;
  isPrimaryAdmin: boolean;
  isActiveMember: boolean;
  canViewEmail: boolean;
  canViewPhone: boolean;
  canExportExcel: boolean;
  canEditContact: boolean;
  loading: boolean;
}

export interface CompanyEmailRecord {
  mst: string;
  email: string;
  note: string;
  source: 'manual' | 'lookup';
  updatedByEmail: string;
  updatedAtMs: number;
}

export interface CompanyPhoneRecord {
  mst: string;
  phone: string;
  note: string;
  source: 'manual' | 'lookup';
  updatedByEmail: string;
  updatedAtMs: number;
}

export interface ResolvedCompanyContact {
  email: string;
  emailSource: 'internal' | 'lookup' | null;
  phone: string;
  phoneSource: 'internal' | 'lookup' | null;
  note: string;
  updatedByEmail?: string;
  updatedAtMs?: number;
}

export interface BatchRow {
  id: string;
  rowIndex: number; // Thứ tự dòng gốc (1-based)
  mstGoc: string;
  mstChuan: string; // Chuỗi chuẩn để tra cứu (10 số, 10-3 chi nhánh, hoặc 12 số CCCD)
  lookupKey: string; // Khóa dùng để khử trùng lặp
  entityType: EntityType;
  validationStatus: ValidationStatus;
  validationMessage: string;
  tenCongTyGoc: string;
  maDoiTuongGoc: string;
  isDuplicate: boolean;
  duplicateOfRow?: number;
  lookupState: RowLookupState;
  errorMessage?: string;
  fromCache: boolean;
  result?: TaxLookupResult;
  nameSimilarity?: number; // 0..100
  isNameMismatch?: boolean;
  originalRowData?: Record<string, string>;
}

export interface ParsedExcelWorkbook {
  fileName: string;
  sheetNames: string[];
  selectedSheet: string;
  rawMatrix: string[][]; // Toàn bộ dữ liệu dạng mảng 2 chiều chuỗi
  headerRowIndex: number; // 0-based
  headers: string[];
  mstColIndex: number;
  nameColIndex: number; // -1 nếu không có
  noteColIndex: number; // -1 nếu không có
}

export type CacheDurationDays = 0 | 1 | 7 | 30; // 0 = Luôn tra mới
export type D1RefreshDays = 0 | 30 | 90 | 180; // 0 = Chỉ đọc D1, không tự tra làm mới
export type CaptchaSolverMode = 'local_only' | 'local_first' | 'worker_ai';

export interface AppSettings {
  workerUrl: string; // Ghi đè từ localStorage (ưu tiên 1)
  provider: ProviderMode;
  captchaSolverMode: CaptchaSolverMode;
  cacheDays: CacheDurationDays;
  d1RefreshDays?: D1RefreshDays;
  suggestLeadingZero: boolean;
  gdtConcurrency: 1 | 2;
  gdtDelayMs: number;
  vietqrConcurrency: 1 | 2 | 3;
  vietqrDelayMs: number;
}

export interface WorkerHealthResponse {
  ok: boolean;
  hasGeminiKey: boolean;
  geminiKeyCount?: number;
  hasGroqKey?: boolean;
  groqKeyCount?: number;
  hasWorkersAI?: boolean;
  hasCustomSolver: boolean;
  hasAnyVisionSolver?: boolean;
  visionTiers?: string[];
  visionModels?: {
    workersAi: string[];
    groq: string[];
    gemini: string[];
  };
  supportsLocalSession?: boolean;
  supportsDkkdScan?: boolean;
  supportsDkkdPdf?: boolean;
  supportsDkkdPublicPdfSearch?: boolean;
  supportsDkkdPdfOcr?: boolean;
  supportsDkkdCronBuffer?: boolean;
  supportsMasothueEnrich?: boolean;
  supportsD1Directory?: boolean;
  supportsD1AutoSync?: boolean;
  hasDkkdKv?: boolean;
  dkkdBufferCount?: number;
  lastDkkdCronAt?: string | null;
  hasD1?: boolean;
  d1TotalBusinesses?: number;
  d1WithPhone?: number;
  d1WithEmail?: number;
  d1LastImportedAt?: string | null;
  timestamp: string;
  error?: string;
}

export type KpiFilterKey =
  | 'ALL'
  | 'HOAT_DONG'
  | 'RUI_RO_CAO'
  | 'TAM_NGUNG'
  | 'CHUA_XAC_THUC'
  | 'LECH_TEN'
  | 'SAI_HOAC_KHONG_THAY'
  | 'FROM_CACHE'
  | 'LOI_MANG';

export type MisaObjectType = 'NCC' | 'KH' | 'KH_NCC';

export interface LookupProgress {
  running: boolean;
  paused: boolean;
  processedUnique: number;
  totalUnique: number;
  cacheHits: number;
  highRiskCount: number;
  errorCount: number;
  startedAt: number | null;
  etaSeconds: number | null;
  currentMst: string;
}

/* ============================================================================
 * KIỂU DỮ LIỆU MODULE QUÉT BỐ CÁO ĐIỆN TỬ ĐKKD (7 TAB) & KHO DB MST
 * ========================================================================== */

export type AppWorkspaceTab = 'batch' | 'dkkd' | 'database';

export type DkkdTabId =
  | 'DANG_KY_MOI'
  | 'DANG_KY_THAY_DOI'
  | 'THONG_BAO_THAY_DOI'
  | 'VI_PHAM_THU_HOI'
  | 'GIAI_THE'
  | 'LOAI_KHAC'
  | 'HTX_TO_HOP_TAC';

export interface DkkdTabMeta {
  id: DkkdTabId;
  label: string;
  shortLabel: string;
  group: 'RISK' | 'CHANGE' | 'NEW';
  autoPdfContact: boolean;
}

export const DKKD_TAB_LIST: readonly DkkdTabMeta[] = [
  {
    id: 'DANG_KY_MOI',
    label: 'ĐĂNG KÝ MỚI',
    shortLabel: 'Đăng ký mới',
    group: 'NEW',
    autoPdfContact: true,
  },
  {
    id: 'DANG_KY_THAY_DOI',
    label: 'ĐĂNG KÝ THAY ĐỔI',
    shortLabel: 'Đăng ký thay đổi',
    group: 'CHANGE',
    autoPdfContact: true,
  },
  {
    id: 'THONG_BAO_THAY_DOI',
    label: 'THÔNG BÁO THAY ĐỔI',
    shortLabel: 'Thông báo thay đổi',
    group: 'CHANGE',
    autoPdfContact: true,
  },
  {
    id: 'VI_PHAM_THU_HOI',
    label: 'VI PHẠM/ THU HỒI',
    shortLabel: 'Vi phạm / Thu hồi',
    group: 'RISK',
    autoPdfContact: false,
  },
  {
    id: 'GIAI_THE',
    label: 'GIẢI THỂ',
    shortLabel: 'Giải thể',
    group: 'RISK',
    autoPdfContact: false,
  },
  {
    id: 'LOAI_KHAC',
    label: 'LOẠI KHÁC',
    shortLabel: 'Loại khác',
    group: 'NEW',
    autoPdfContact: false,
  },
  {
    id: 'HTX_TO_HOP_TAC',
    label: 'HTX, LHHTX, CÁC ĐVTT VÀ TỔ HỢP TÁC',
    shortLabel: 'HTX / Tổ hợp tác',
    group: 'NEW',
    autoPdfContact: false,
  },
] as const;

export const DKKD_TAB_MAP: Record<DkkdTabId, DkkdTabMeta> = DKKD_TAB_LIST.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<DkkdTabId, DkkdTabMeta>,
);

export type DkkdSyncStatus =
  | 'PENDING'
  | 'LOOKUP_RUNNING'
  | 'CREATED_IN_DB'
  | 'UPDATED_IN_DB'
  | 'SKIPPED_EXISTS'
  | 'ERROR';

export type DkkdPdfStatus = 'NONE' | 'FETCHING' | 'EXTRACTED' | 'FAILED';

export type DkkdScanMode = 'WORKER' | 'CRON_BUFFER' | 'PASTE' | 'PDF_UPLOAD';

export type DkkdScanStrategy = 'page1_plus_247' | 'public_multi_slice' | 'cookie_pages_2_5';

export type DkkdEnrichProvider = ProviderMode | 'dkkd_only';

export interface DkkdBufferStatus {
  loading: boolean;
  reachable: boolean;
  outdatedWorker?: boolean;
  hasKv: boolean;
  retentionDays: number;
  maxItems: number;
  updatedAt: string | null;
  lastCronAt: string | null;
  lastCronStatus: 'idle' | 'ok' | 'partial' | 'error';
  lastCronAdded: number;
  lastCronScannedTabs: number;
  totalCronRuns: number;
  totalStored: number;
  newSinceCount: number;
  tabCounts: Partial<Record<DkkdTabId, number>>;
  error?: string;
}

export interface DkkdCronRunResponse {
  ok: boolean;
  hasKv: boolean;
  persistedToKv: boolean;
  status?: 'ok' | 'partial' | 'error';
  scannedTabs: number;
  requestedTabs: number;
  totalFetched: number;
  addedCount: number;
  totalStored: number;
  updatedAt?: string;
  error?: string;
}

export interface DkkdAnnouncementRaw {
  thoiGian: string;
  tenDoanhNghiep: string;
  mst: string;
  diaDiem: string;
  loaiThongBao: string;
  tabId: DkkdTabId;
  detailUrl: string;
  pageNumber?: number;
  pdfPostbackTarget?: string;
  pdfPostbackArg?: string;
  pdfInputName?: string;
  /** Dữ liệu trích trực tiếp từ file PDF upload (chỉ giữ trên RAM để đẩy vào Firestore bảo mật, không lưu thô vào IndexedDB) */
  extractedEmail?: string;
  extractedPhone?: string;
  extractedAddress?: string;
  extractedRepresentative?: string;
}

export interface DkkdAnnouncementRecord {
  id?: number;
  mst: string;
  tabId: DkkdTabId;
  thoiGian: string;
  tenDoanhNghiep: string;
  diaDiem: string;
  loaiThongBao: string;
  detailUrl: string;
  pageNumber?: number;
  pdfPostbackTarget?: string;
  pdfPostbackArg?: string;
  pdfInputName?: string;
  syncStatus: DkkdSyncStatus;
  pdfStatus?: DkkdPdfStatus;
  pdfUsedVisionAi?: boolean;
  pdfSource?: 'public-search' | 'direct' | 'postback';
  hasExtractedEmail?: boolean;
  hasExtractedPhone?: boolean;
  errorMessage?: string;
  taxTenChinhThuc?: string;
  taxDiaChi?: string;
  taxCoQuanThue?: string;
  taxNguoiDaiDien?: string;
  taxTinhTrangGoc?: string;
  taxMucDoRuiRo?: RiskLevel;
  scannedAt: string;
  updatedAt?: string;
}

export interface DkkdScanLogRecord {
  id?: number;
  scannedAt: string;
  tabsScanned: DkkdTabId[];
  totalExtracted: number;
  newMstCount: number;
  updatedMstCount: number;
  riskAlertCount: number;
  pdfContactsFound?: number;
  mode: DkkdScanMode;
}

export interface DkkdPdfExtractResult {
  ok: boolean;
  mst?: string;
  tenDoanhNghiep?: string;
  soDienThoai?: string;
  email?: string;
  diaChi?: string;
  nguoiDaiDien?: string;
  loaiThongBao?: string;
  tabId?: DkkdTabId;
  rawTextPreview?: string;
  usedOcrFallback?: boolean;
  ocrProvider?: string;
  ocrModel?: string;
  pdfSource?: 'public-search' | 'direct' | 'postback';
  error?: string;
}

/* ============================================================================
 * KIỂU DỮ LIỆU YÊU CẦU MỞ QUYỀN XEM EMAIL / SĐT / XUẤT EXCEL
 * ========================================================================== */

export type AccessRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface AccessRequestRecord {
  email: string;
  uid: string;
  displayName: string;
  requestedEmail: boolean;
  requestedPhone: boolean;
  requestedExport: boolean;
  requestedMst: string;
  note: string;
  status: AccessRequestStatus;
  adminNote: string;
  resolvedBy: string;
  resolvedAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}
