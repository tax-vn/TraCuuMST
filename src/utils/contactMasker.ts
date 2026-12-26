export const PRIMARY_ADMIN_EMAIL = 'thongbao.khaithue@gmail.com';

const EMAIL_KEY_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const CONTACT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTACT_PHONE_REGEX = /^[0-9+().,\-\s]{6,40}$/;
const VALID_MST_ID_REGEX = /^[0-9-]{1,20}$/;

export function normalizeEmailKey(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isPrimaryAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return normalizeEmailKey(email) === PRIMARY_ADMIN_EMAIL;
}

export function isValidEmailKey(raw: string): boolean {
  const norm = normalizeEmailKey(raw);
  return norm.length >= 5 && norm.length <= 128 && EMAIL_KEY_REGEX.test(norm);
}

export function isValidContactEmail(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return trimmed.length <= 160 && CONTACT_EMAIL_REGEX.test(trimmed);
}

export function isValidContactPhone(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  const digits = trimmed.replace(/\D/g, '');
  return trimmed.length <= 40 && CONTACT_PHONE_REGEX.test(trimmed) && digits.length >= 8 && digits.length <= 15;
}

export function isValidMstDocId(raw: string): boolean {
  return VALID_MST_ID_REGEX.test(String(raw || '').trim());
}

/**
 * Chuẩn hóa chuỗi che mờ Email không làm lộ ký tự thật.
 */
export function getMaskedEmailPlaceholder(): string {
  return '•••@••••.vn';
}

/**
 * Chuẩn hóa chuỗi che mờ Số điện thoại không làm lộ chữ số thật.
 */
export function getMaskedPhonePlaceholder(): string {
  return '0•• ••• ••••';
}
