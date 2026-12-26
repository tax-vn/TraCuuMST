import type { EntityType } from '../types';

function stripAccents(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Chuẩn hóa chuỗi loại hình doanh nghiệp (từ nguồn tra cứu hoặc suy luận từ tên pháp lý & loại MST).
 */
export function resolveBusinessType(
  tenChinhThuc?: string,
  entityType?: EntityType,
  mst?: string,
  explicitLoaiHinh?: string,
): string {
  const explicit = String(explicitLoaiHinh || '').trim();
  if (explicit && explicit !== '-' && explicit !== '--' && explicit.toLowerCase() !== 'null') {
    const normExp = stripAccents(explicit).toLowerCase();
    if (normExp.includes('tnhh') && (normExp.includes('mot thanh vien') || normExp.includes('1 thanh vien') || normExp.includes('mtv'))) {
      return 'Công ty TNHH Một thành viên';
    }
    if (normExp.includes('tnhh') && (normExp.includes('hai thanh vien') || normExp.includes('2 thanh vien'))) {
      return 'Công ty TNHH Hai thành viên trở lên';
    }
    if (normExp.includes('co phan')) {
      return 'Công ty Cổ phần';
    }
    if (normExp.includes('tu nhan')) {
      return 'Doanh nghiệp tư nhân';
    }
    if (normExp.includes('hop danh')) {
      return 'Công ty Hợp danh';
    }
    if (normExp.includes('ho kinh doanh')) {
      return 'Hộ kinh doanh';
    }
    if (normExp.includes('hop tac xa')) {
      return 'Hợp tác xã';
    }
    return explicit;
  }

  const rawName = String(tenChinhThuc || '').trim();
  const norm = stripAccents(rawName).toLowerCase().replace(/\s+/g, ' ');
  const digits = String(mst || '').replace(/\D/g, '');

  if (norm.startsWith('chi nhanh') || digits.length === 13) {
    return 'Chi nhánh doanh nghiệp';
  }
  if (norm.startsWith('van phong dai dien') || norm.startsWith('vpdd')) {
    return 'Văn phòng đại diện';
  }
  if (norm.startsWith('dia diem kinh doanh')) {
    return 'Địa điểm kinh doanh';
  }
  if (norm.startsWith('ho kinh doanh') || /\bhkd\b/.test(norm)) {
    return 'Hộ kinh doanh';
  }
  if (
    /\btnhh\b/.test(norm) ||
    norm.includes('trach nhiem huu han')
  ) {
    if (
      norm.includes('mot thanh vien') ||
      norm.includes('1 thanh vien') ||
      /\bmtv\b/.test(norm)
    ) {
      return 'Công ty TNHH Một thành viên';
    }
    if (
      norm.includes('hai thanh vien') ||
      norm.includes('2 thanh vien') ||
      norm.includes('2 tv')
    ) {
      return 'Công ty TNHH Hai thành viên trở lên';
    }
    return 'Công ty TNHH';
  }
  if (
    norm.includes('co phan') ||
    norm.includes('tmcp') ||
    /\bcong ty cp\b/.test(norm) ||
    /\bcty cp\b/.test(norm) ||
    /\bctcp\b/.test(norm)
  ) {
    return 'Công ty Cổ phần';
  }
  if (norm.includes('doanh nghiep tu nhan') || /\bdntn\b/.test(norm)) {
    return 'Doanh nghiệp tư nhân';
  }
  if (norm.includes('hop danh')) {
    return 'Công ty Hợp danh';
  }
  if (norm.includes('hop tac xa') || /\bhtx\b/.test(norm)) {
    return 'Hợp tác xã';
  }
  if (norm.includes('tap doan') || norm.includes('tong cong ty')) {
    return 'Tập đoàn / Tổng công ty';
  }
  if (norm.includes('ngan hang')) {
    return 'Tổ chức tín dụng / Ngân hàng';
  }
  if (entityType === 'cn' || digits.length === 12) {
    return 'Cá nhân nộp thuế';
  }
  if (rawName) {
    return 'Doanh nghiệp / Tổ chức khác';
  }
  return '';
}

/**
 * Chuẩn hóa ngày đăng ký kinh doanh / ngày cấp MST sang DD/MM/YYYY.
 * Bỏ qua các giá trị rỗng hoặc mốc epoch 01/01/1970 không hợp lệ.
 */
export function formatRegistrationDate(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s || s === 'null' || s === '-' || s === '--') return '';
  if (s.startsWith('1970-01-01') || s.startsWith('01/01/1970')) return '';

  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[3].padStart(2, '0')}/${isoMatch[2].padStart(2, '0')}/${isoMatch[1]}`;
  }

  const vnMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (vnMatch) {
    return `${vnMatch[1].padStart(2, '0')}/${vnMatch[2].padStart(2, '0')}/${vnMatch[3]}`;
  }

  return s;
}
