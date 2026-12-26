export type ProviderMode = 'hybrid' | 'gdt' | 'vietqr';
export type EntityType = 'dn' | 'cn';
export type ResultSource = 'GDT' | 'HYBRID' | 'VIETQR' | 'DEMO';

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
export type CaptchaSolverMode = 'local_only' | 'local_first' | 'worker_ai';

export interface AppSettings {
  workerUrl: string; // Ghi đè từ localStorage (ưu tiên 1)
  demoMode: boolean;
  provider: ProviderMode;
  captchaSolverMode: CaptchaSolverMode;
  cacheDays: CacheDurationDays;
  suggestLeadingZero: boolean;
  gdtConcurrency: 1 | 2;
  gdtDelayMs: number;
  vietqrConcurrency: 1 | 2 | 3;
  vietqrDelayMs: number;
}

export interface WorkerHealthResponse {
  ok: boolean;
  hasGeminiKey: boolean;
  hasCustomSolver: boolean;
  supportsLocalSession?: boolean;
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
