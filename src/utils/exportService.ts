import * as XLSX from 'xlsx';
import type {
  BatchRow,
  CompanyEmailRecord,
  CompanyPhoneRecord,
  MisaObjectType,
  RiskLevel,
} from '../types';
import { resolveTaxAuthority } from './taxAuthorityResolver';
import { formatRegistrationDate, resolveBusinessType } from './enterpriseClassifier';

export interface ExportOptions {
  mode: 'append' | 'report3Sheets';
  misaObjectType: MisaObjectType;
  baseFileName?: string;
  includeEmail?: boolean;
  includePhone?: boolean;
  internalEmails?: Record<string, CompanyEmailRecord>;
  internalPhones?: Record<string, CompanyPhoneRecord>;
}

const RISK_LABEL_MAP: Record<RiskLevel, string> = {
  HOAT_DONG: 'Đang hoạt động',
  TAM_NGUNG: 'Tạm ngừng / Đang làm thủ tục',
  RUI_RO_CAO: 'Rủi ro cao (Ngừng / Bỏ địa chỉ)',
  CHUA_XAC_THUC: 'Chưa xác thực thuế',
  KHONG_TIM_THAY: 'Không tìm thấy',
};

const MISA_PREFIX_MAP: Record<MisaObjectType, { prefix: string; label: string }> = {
  NCC: { prefix: 'NCC_', label: 'Nhà cung cấp' },
  KH: { prefix: 'KH_', label: 'Khách hàng' },
  KH_NCC: { prefix: 'DT_', label: 'Khách hàng & Nhà cung cấp' },
};

function formatDateTimeVn(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getRowRiskSummary(row: BatchRow): string {
  if (row.validationStatus === 'SAI_CAU_TRUC') {
    return 'Sai cấu trúc MST';
  }
  if (row.lookupState === 'LOI') {
    return `Lỗi tra cứu: ${row.errorMessage || 'Không phản hồi'}`;
  }
  if (!row.result) {
    return 'Chưa tra cứu';
  }
  return RISK_LABEL_MAP[row.result.mucDoRuiRo] || row.result.mucDoRuiRo;
}

function getNameMatchLabel(row: BatchRow): string {
  if (!row.tenCongTyGoc) return '';
  if (!row.result?.found || !row.result.tenChinhThuc) return '';
  if (typeof row.nameSimilarity !== 'number') return '';
  return row.isNameMismatch
    ? `LỆCH TÊN (${row.nameSimilarity}%)`
    : `Khớp (${row.nameSimilarity}%)`;
}

function resolveExportEmail(row: BatchRow, options: ExportOptions): string {
  if (!options.includeEmail) return '';
  const key = (row.result?.mst || row.mstChuan || '').trim();
  const internal =
    options.internalEmails?.[key] ||
    (row.mstChuan ? options.internalEmails?.[row.mstChuan] : undefined);
  return internal?.email || row.result?.email || '';
}

function resolveExportPhone(row: BatchRow, options: ExportOptions): string {
  if (!options.includePhone) return '';
  const key = (row.result?.mst || row.mstChuan || '').trim();
  const internal =
    options.internalPhones?.[key] ||
    (row.mstChuan ? options.internalPhones?.[row.mstChuan] : undefined);
  return internal?.phone || row.result?.soDienThoai || '';
}

/**
 * Ép kiểu chuỗi văn bản (t: 's', z: '@') cho các cột chứa MST / Mã đối tượng / Số điện thoại
 * để Excel tuyệt đối không làm mất số 0 đầu hay chuyển sang dạng khoa học (3.169E+09).
 */
function enforceTextColumns(ws: XLSX.WorkSheet, textColumnIndices: number[]) {
  if (!ws['!ref']) return;
  const range = XLSX.utils.decode_range(ws['!ref']);

  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    for (const c of textColumnIndices) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (!cell) continue;
      cell.t = 's';
      cell.v = String(cell.v ?? '');
      cell.z = '@';
      delete cell.w;
    }
  }
}

function setColumnWidths(ws: XLSX.WorkSheet, widths: number[]) {
  ws['!cols'] = widths.map((wch) => ({ wch }));
}

/**
 * Xuất file Excel .xlsx chuẩn kế toán với 2 chế độ:
 * 1. Nối vào file gốc (giữ 100% cột/dòng gốc)
 * 2. Báo cáo tổng hợp 3 sheet sạch (KetQua_TongHop, CanhBao_RuiRo, DM_DoiTuong_GoiY)
 * Cột Email và Số điện thoại chỉ được xuất khi options.includeEmail / options.includePhone === true.
 */
export function exportAccountingExcel(rows: BatchRow[], options: ExportOptions) {
  const wb = XLSX.utils.book_new();
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const cleanBase = (options.baseFileName || 'TraCuuMST_Pro')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_');

  const includeEmail = Boolean(options.includeEmail);
  const includePhone = Boolean(options.includePhone);

  if (options.mode === 'append') {
    const hasOriginalCols = rows.some(
      (r) => r.originalRowData && Object.keys(r.originalRowData).length > 0,
    );
    const originalHeaders = hasOriginalCols
      ? Object.keys(rows.find((r) => r.originalRowData)!.originalRowData!)
      : ['STT', 'MST đầu vào', 'Tên công ty gốc', 'Mã đối tượng / Ghi chú'];

    const appendedHeaders = [
      'MST chuẩn',
      'Kiểm tra cấu trúc',
      'Tên chính thức (Thuế/VietQR)',
      'Loại hình doanh nghiệp',
      'Người đại diện pháp luật',
      ...(includeEmail ? ['Email doanh nghiệp'] : []),
      ...(includePhone ? ['Số điện thoại'] : []),
      'Ngày đăng ký',
      'Đối chiếu tên gốc',
      'Địa chỉ trụ sở',
      'Cơ quan thuế (Thuế cơ sở)',
      'Tình trạng GDT (Nguyên văn)',
      'Mức độ rủi ro',
      'Nguồn dữ liệu',
      'Thời điểm tra cứu',
      'Cảnh báo / Ghi chú hệ thống',
    ];

    const aoa: string[][] = [[...originalHeaders, ...appendedHeaders]];

    rows.forEach((row, idx) => {
      const origVals = hasOriginalCols
        ? originalHeaders.map((h) => String(row.originalRowData?.[h] ?? ''))
        : [String(idx + 1), row.mstGoc, row.tenCongTyGoc, row.maDoiTuongGoc];

      const extraVals = [
        row.mstChuan,
        row.validationStatus === 'CANH_BAO_BU_SO_0'
          ? 'Cảnh báo bù số 0 đầu'
          : row.validationStatus === 'SAI_CAU_TRUC'
            ? 'Sai cấu trúc'
            : row.validationStatus === 'CCCD_CA_NHAN'
              ? 'CCCD Cá nhân'
              : 'Hợp lệ',
        row.result?.tenChinhThuc || '',
        row.result?.found
          ? resolveBusinessType(
              row.result.tenChinhThuc,
              row.entityType,
              row.result.mst || row.mstChuan,
              row.result.loaiHinh,
            )
          : '',
        row.result?.nguoiDaiDien || '',
        ...(includeEmail ? [resolveExportEmail(row, options)] : []),
        ...(includePhone ? [resolveExportPhone(row, options)] : []),
        formatRegistrationDate(row.result?.ngayDangKy),
        getNameMatchLabel(row),
        row.result?.diaChi || '',
        row.result?.found
          ? resolveTaxAuthority(row.result.mst || row.mstChuan, row.result.diaChi, row.result.coQuanThue)
          : row.result?.coQuanThue || '',
        row.result?.tinhTrangGoc || '',
        getRowRiskSummary(row),
        row.result ? (row.fromCache ? `${row.result.source} (Cache)` : row.result.source) : '',
        formatDateTimeVn(row.result?.fetchedAt),
        [row.validationStatus !== 'HOP_LE' ? row.validationMessage : '', row.result?.warning || '', row.errorMessage || '']
          .filter(Boolean)
          .join(' | '),
      ];

      aoa.push([...origVals, ...extraVals]);
    });

    const ws = XLSX.utils.aoa_to_sheet(aoa);

    // Xác định tất cả các cột gốc liên quan đến MST / Mã + cột MST chuẩn + cột SĐT để ép chuỗi '@'
    const textCols: number[] = [originalHeaders.length]; // Cột "MST chuẩn"
    if (includePhone) {
      const phoneColIdx = originalHeaders.length + 5 + (includeEmail ? 1 : 0);
      textCols.push(phoneColIdx);
    }
    originalHeaders.forEach((h, i) => {
      const low = h.toLowerCase();
      if (
        low.includes('mst') ||
        low.includes('mã') ||
        low.includes('ma ') ||
        low.includes('tax') ||
        low.includes('code') ||
        low.includes('điện thoại') ||
        low.includes('phone') ||
        low.includes('sđt')
      ) {
        textCols.push(i);
      }
    });
    enforceTextColumns(ws, textCols);
    setColumnWidths(ws, [
      ...originalHeaders.map(() => 20),
      18,
      20,
      40,
      28,
      22,
      ...(includeEmail ? [28] : []),
      ...(includePhone ? [18] : []),
      15,
      18,
      48,
      28,
      36,
      24,
      16,
      18,
      36,
    ]);

    XLSX.utils.book_append_sheet(wb, ws, 'KetQua_NoiFileGoc');
    XLSX.writeFile(wb, `${cleanBase}_NoiKetQua_${stamp}.xlsx`);
    return;
  }

  // CHẾ ĐỘ 2: BÁO CÁO TỔNG HỢP 3 SHEET SẠCH (Dòng 1 tiêu đề, không gộp ô)
  // --- Sheet 1: KetQua_TongHop ---
  const summaryHeader = [
    'STT',
    'MST chuẩn',
    'Loại hình doanh nghiệp',
    'Kiểm tra cấu trúc',
    'Tên chính thức',
    'Người đại diện pháp luật',
    ...(includeEmail ? ['Email doanh nghiệp'] : []),
    ...(includePhone ? ['Số điện thoại'] : []),
    'Ngày đăng ký',
    'Địa chỉ trụ sở',
    'Cơ quan thuế (Thuế cơ sở)',
    'Ngày thay đổi TT',
    'Nguyên văn tình trạng GDT',
    'Mức độ rủi ro',
    'Nguồn dữ liệu',
    'Thời điểm tra cứu',
  ];

  const summaryRows = rows.map((row, idx) => [
    String(idx + 1),
    row.mstChuan || row.mstGoc,
    row.result?.found
      ? resolveBusinessType(
          row.result.tenChinhThuc,
          row.entityType,
          row.result.mst || row.mstChuan,
          row.result.loaiHinh,
        )
      : row.entityType === 'cn'
        ? 'Cá nhân nộp thuế'
        : '',
    row.validationMessage,
    row.result?.tenChinhThuc || '',
    row.result?.nguoiDaiDien || '',
    ...(includeEmail ? [resolveExportEmail(row, options)] : []),
    ...(includePhone ? [resolveExportPhone(row, options)] : []),
    formatRegistrationDate(row.result?.ngayDangKy),
    row.result?.diaChi || '',
    row.result?.found
      ? resolveTaxAuthority(row.result.mst || row.mstChuan, row.result.diaChi, row.result.coQuanThue)
      : row.result?.coQuanThue || '',
    row.result?.ngayThayDoiThongTin || '',
    row.result?.tinhTrangGoc || '',
    getRowRiskSummary(row),
    row.result ? (row.fromCache ? `${row.result.source} (Cache)` : row.result.source) : '',
    formatDateTimeVn(row.result?.fetchedAt),
  ]);

  const wsSummary = XLSX.utils.aoa_to_sheet([summaryHeader, ...summaryRows]);
  const summaryTextCols = [1]; // MST chuẩn
  if (includePhone) {
    summaryTextCols.push(6 + (includeEmail ? 1 : 0)); // Số điện thoại
  }
  enforceTextColumns(wsSummary, summaryTextCols);
  setColumnWidths(wsSummary, [
    6,
    18,
    28,
    26,
    42,
    24,
    ...(includeEmail ? [28] : []),
    ...(includePhone ? [18] : []),
    15,
    50,
    28,
    16,
    38,
    24,
    16,
    18,
  ]);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'KetQua_TongHop');

  // --- Sheet 2: CanhBao_RuiRo ---
  const riskFiltered = rows.filter((row) => {
    if (row.validationStatus === 'SAI_CAU_TRUC' || row.validationStatus === 'CANH_BAO_BU_SO_0') {
      return true;
    }
    if (row.isNameMismatch) return true;
    const risk = row.result?.mucDoRuiRo;
    return risk === 'RUI_RO_CAO' || risk === 'TAM_NGUNG' || risk === 'KHONG_TIM_THAY';
  });

  const riskHeader = [
    'STT',
    'Dòng gốc',
    'MST đầu vào',
    'MST chuẩn',
    'Loại cảnh báo',
    'Tên công ty gốc',
    'Tên chính thức',
    'Đối chiếu tên',
    'Nguyên văn tình trạng GDT',
    'Địa chỉ trụ sở',
    'Cơ quan thuế',
    'Ghi chú kế toán',
  ];

  const riskRows = riskFiltered.map((row, idx) => {
    const reasons: string[] = [];
    if (row.validationStatus === 'SAI_CAU_TRUC') reasons.push('Sai cấu trúc MST');
    if (row.validationStatus === 'CANH_BAO_BU_SO_0') reasons.push('Cảnh báo bù số 0 đầu');
    if (row.result?.mucDoRuiRo === 'RUI_RO_CAO') reasons.push('RỦI RO CAO');
    if (row.result?.mucDoRuiRo === 'TAM_NGUNG') reasons.push('Tạm ngừng');
    if (row.result?.mucDoRuiRo === 'KHONG_TIM_THAY') reasons.push('Không tìm thấy');
    if (row.isNameMismatch) reasons.push(`Lệch tên (${row.nameSimilarity}%)`);

    return [
      String(idx + 1),
      String(row.rowIndex),
      row.mstGoc,
      row.mstChuan,
      reasons.join(' + '),
      row.tenCongTyGoc,
      row.result?.tenChinhThuc || '',
      getNameMatchLabel(row),
      row.result?.tinhTrangGoc || '',
      row.result?.diaChi || '',
      row.result?.found
        ? resolveTaxAuthority(row.result.mst || row.mstChuan, row.result.diaChi, row.result.coQuanThue)
        : row.result?.coQuanThue || '',
      row.validationStatus !== 'HOP_LE' ? row.validationMessage : row.result?.warning || '',
    ];
  });

  const wsRisk = XLSX.utils.aoa_to_sheet([riskHeader, ...riskRows]);
  enforceTextColumns(wsRisk, [2, 3]); // MST đầu vào, MST chuẩn
  setColumnWidths(wsRisk, [6, 10, 18, 18, 28, 34, 42, 18, 38, 48, 28, 36]);
  XLSX.utils.book_append_sheet(wb, wsRisk, 'CanhBao_RuiRo');

  // --- Sheet 3: DM_DoiTuong_GoiY (Chuẩn MISA / SmartPro) ---
  const misaCfg = MISA_PREFIX_MAP[options.misaObjectType];
  const dmHeader = [
    'Mã đối tượng',
    'Tên đối tượng',
    'Mã số thuế',
    'Địa chỉ',
    ...(includeEmail ? ['Email'] : []),
    ...(includePhone ? ['Điện thoại'] : []),
    'Loại',
    'Tình trạng thuế',
  ];

  // Khử trùng lặp theo MST chuẩn khi xuất danh mục đối tượng
  const seenMst = new Set<string>();
  const dmRows: string[][] = [];

  for (const row of rows) {
    if (row.validationStatus === 'SAI_CAU_TRUC' || !row.mstChuan) continue;
    if (seenMst.has(row.mstChuan)) continue;
    seenMst.add(row.mstChuan);

    const officialName = row.result?.tenChinhThuc || row.tenCongTyGoc || '';
    const cleanCodeDigits = row.mstChuan.replace(/-/g, '_');
    const maDoiTuong = row.maDoiTuongGoc.trim() || `${misaCfg.prefix}${cleanCodeDigits}`;

    dmRows.push([
      maDoiTuong,
      officialName,
      row.mstChuan,
      row.result?.diaChi || '',
      ...(includeEmail ? [resolveExportEmail(row, options)] : []),
      ...(includePhone ? [resolveExportPhone(row, options)] : []),
      misaCfg.label,
      getRowRiskSummary(row),
    ]);
  }

  const wsDm = XLSX.utils.aoa_to_sheet([dmHeader, ...dmRows]);
  const dmTextCols = [0, 2]; // Mã đối tượng, Mã số thuế
  if (includePhone) {
    dmTextCols.push(4 + (includeEmail ? 1 : 0)); // Điện thoại
  }
  enforceTextColumns(wsDm, dmTextCols);
  setColumnWidths(wsDm, [
    22,
    46,
    18,
    52,
    ...(includeEmail ? [28] : []),
    ...(includePhone ? [18] : []),
    24,
    28,
  ]);
  XLSX.utils.book_append_sheet(wb, wsDm, 'DM_DoiTuong_GoiY');

  XLSX.writeFile(wb, `${cleanBase}_BaoCaoKeToan_3Sheet_${stamp}.xlsx`);
}
