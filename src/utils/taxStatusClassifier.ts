import type { RiskLevel } from '../types';

function removeVietnameseTones(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Chuẩn hóa chuỗi tình trạng hoạt động từ Tổng cục Thuế / VietQR / Esgoo thành 4 mức rủi ro kế toán.
 */
export function classifyTaxStatus(tinhTrangGoc: string): RiskLevel {
  const norm = removeVietnameseTones(String(tinhTrangGoc || '')).toLowerCase().trim();
  if (!norm) return 'CHUA_XAC_THUC';

  // 1. RỦI RO CAO (Đỏ — Cảnh báo rủi ro hóa đơn đầu vào)
  const highRiskPatterns = [
    'khong hoat dong tai dia chi',
    'bo dia chi',
    'ngung hoat dong',
    'da dong mst',
    'cham dut hieu luc',
    'cuong che',
    'giai the',
    'pha san',
    'thu hoi',
  ];
  if (highRiskPatterns.some((p) => norm.includes(p))) {
    return 'RUI_RO_CAO';
  }

  // 2. TẠM NGỪNG (Vàng)
  const suspendedPatterns = [
    'tam ngung',
    'tam nghi',
    'dang lam thu tuc',
    'chuyen co quan thue',
  ];
  if (suspendedPatterns.some((p) => norm.includes(p))) {
    return 'TAM_NGUNG';
  }

  // 3. ĐANG HOẠT ĐỘNG (Xanh lá) — kiểm tra phủ định chặt chẽ
  if (
    norm.includes('dang hoat dong') &&
    !norm.includes('khong hoat dong') &&
    !norm.includes('tam ngung') &&
    !norm.includes('ngung hoat dong')
  ) {
    return 'HOAT_DONG';
  }

  return 'CHUA_XAC_THUC';
}

/**
 * Định dạng chuỗi ngày ISO / YYYY-MM-DD sang DD/MM/YYYY cho bảng kế toán.
 */
export function formatTaxDate(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s || s === 'null' || s.startsWith('1970-01-01')) return '';
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  return s;
}
