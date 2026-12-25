import type { EntityType, ValidationStatus } from '../types';

const MST_WEIGHTS = [31, 29, 23, 19, 17, 13, 7, 5, 3];

export interface MstValidationResult {
  raw: string;
  mstChuan: string;
  lookupKey: string;
  entityType: EntityType;
  status: ValidationStatus;
  message: string;
  canLookup: boolean;
}

/**
 * Kiểm tra Checksum mod 11 chuẩn Mã số thuế Việt Nam cho 10 chữ số đầu.
 * Hợp lệ khi expected = 10 - (sum % 11) nằm trong [0..9] và trùng chữ số thứ 10.
 */
export function verifyVietnameseMstChecksum(tenDigits: string): boolean {
  if (!/^\d{10}$/.test(tenDigits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(tenDigits[i]) * MST_WEIGHTS[i];
  }
  const expected = 10 - (sum % 11);
  return expected >= 0 && expected <= 9 && Number(tenDigits[9]) === expected;
}

/**
 * Chuẩn hóa chuỗi MST thô, kiểm tra cấu trúc và gợi ý bù số 0 đầu (nếu bật).
 */
export function validateAndNormalizeMst(
  rawInput: unknown,
  suggestLeadingZero = true,
): MstValidationResult {
  const raw = String(rawInput ?? '').trim();
  // Xóa khoảng trắng, ký tự vô hình (zero-width, BOM) và dấu nháy đơn đầu của Excel
  const cleaned = raw
    .replace(/^'+/, '')
    .replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '');

  if (!cleaned) {
    return {
      raw,
      mstChuan: '',
      lookupKey: '',
      entityType: 'dn',
      status: 'SAI_CAU_TRUC',
      message: 'Ô Mã số thuế trống.',
      canLookup: false,
    };
  }

  // Cho phép chỉ chứa chữ số và tối đa 1 dấu gạch ngang (chi nhánh)
  if (!/^[0-9-]+$/.test(cleaned)) {
    return {
      raw,
      mstChuan: cleaned,
      lookupKey: '',
      entityType: 'dn',
      status: 'SAI_CAU_TRUC',
      message: 'Chứa ký tự không phải số.',
      canLookup: false,
    };
  }

  const digits = cleaned.replace(/-/g, '');

  // Trường hợp 1: Chuỗi đúng 12 chữ số -> Số CCCD cá nhân (tự động entityType = 'cn')
  if (digits.length === 12 && !cleaned.includes('-')) {
    return {
      raw,
      mstChuan: digits,
      lookupKey: `cn:${digits}`,
      entityType: 'cn',
      status: 'CCCD_CA_NHAN',
      message: 'Số CCCD 12 chữ số — tự động tra cứu MST cá nhân.',
      canLookup: true,
    };
  }

  // Trường hợp 2: MST 10 chữ số
  if (digits.length === 10 && !cleaned.includes('-')) {
    if (verifyVietnameseMstChecksum(digits)) {
      return {
        raw,
        mstChuan: digits,
        lookupKey: `dn:${digits}`,
        entityType: 'dn',
        status: 'HOP_LE',
        message: 'MST doanh nghiệp 10 số hợp lệ.',
        canLookup: true,
      };
    }
    return {
      raw,
      mstChuan: digits,
      lookupKey: '',
      entityType: 'dn',
      status: 'SAI_CAU_TRUC',
      message: 'Sai chữ số kiểm tra (Checksum mod 11).',
      canLookup: false,
    };
  }

  // Trường hợp 3: MST chi nhánh 13 chữ số (0123456789001 hoặc 0123456789-001)
  if (digits.length === 13) {
    const validDashFormat =
      !cleaned.includes('-') || /^\d{10}-\d{3}$/.test(cleaned);
    if (!validDashFormat) {
      return {
        raw,
        mstChuan: cleaned,
        lookupKey: '',
        entityType: 'dn',
        status: 'SAI_CAU_TRUC',
        message: 'Vị trí dấu gạch ngang của MST chi nhánh không đúng chuẩn 10-3.',
        canLookup: false,
      };
    }

    const base10 = digits.slice(0, 10);
    const branch3 = digits.slice(10);
    const formatted = `${base10}-${branch3}`;

    if (branch3 === '000') {
      return {
        raw,
        mstChuan: formatted,
        lookupKey: '',
        entityType: 'dn',
        status: 'SAI_CAU_TRUC',
        message: 'Mã chi nhánh không thể là 000.',
        canLookup: false,
      };
    }

    if (verifyVietnameseMstChecksum(base10)) {
      return {
        raw,
        mstChuan: formatted,
        lookupKey: `dn:${formatted}`,
        entityType: 'dn',
        status: 'HOP_LE',
        message: 'MST chi nhánh 13 số hợp lệ.',
        canLookup: true,
      };
    }

    return {
      raw,
      mstChuan: formatted,
      lookupKey: '',
      entityType: 'dn',
      status: 'SAI_CAU_TRUC',
      message: '10 số đầu của MST chi nhánh sai Checksum mod 11.',
      canLookup: false,
    };
  }

  // Trường hợp 4: Chuỗi 9 chữ số (rất hay gặp do Excel tự cắt mất số 0 đầu)
  if (digits.length === 9 && !cleaned.includes('-')) {
    const padded = `0${digits}`;
    const paddedValid = verifyVietnameseMstChecksum(padded);

    if (suggestLeadingZero && paddedValid) {
      return {
        raw,
        mstChuan: padded,
        lookupKey: `dn:${padded}`,
        entityType: 'dn',
        status: 'CANH_BAO_BU_SO_0',
        message: `Gợi ý bù số 0 đầu (${raw} → ${padded}) đạt Checksum — cần kế toán đối chiếu lại chứng từ gốc.`,
        canLookup: true,
      };
    }

    return {
      raw,
      mstChuan: digits,
      lookupKey: '',
      entityType: 'dn',
      status: 'SAI_CAU_TRUC',
      message: paddedValid
        ? 'Thiếu 1 chữ số (có thể bị Excel cắt mất số 0 đầu). Bật tùy chọn "Gợi ý bù số 0" để tra cứu.'
        : 'Độ dài 9 chữ số không hợp lệ và bù số 0 vẫn sai Checksum.',
      canLookup: false,
    };
  }

  // Trường hợp 5: Chuỗi 12 chữ số có gạch ngang (9 số + 3 số chi nhánh bị mất số 0 đầu)
  if (digits.length === 12 && /^\d{9}-\d{3}$/.test(cleaned)) {
    const paddedBase = `0${digits.slice(0, 9)}`;
    const branch3 = digits.slice(9);
    const formatted = `${paddedBase}-${branch3}`;
    if (suggestLeadingZero && branch3 !== '000' && verifyVietnameseMstChecksum(paddedBase)) {
      return {
        raw,
        mstChuan: formatted,
        lookupKey: `dn:${formatted}`,
        entityType: 'dn',
        status: 'CANH_BAO_BU_SO_0',
        message: `Gợi ý bù số 0 đầu cho MST chi nhánh (${raw} → ${formatted}) — vui lòng kiểm tra lại.`,
        canLookup: true,
      };
    }
  }

  return {
    raw,
    mstChuan: cleaned,
    lookupKey: '',
    entityType: 'dn',
    status: 'SAI_CAU_TRUC',
    message: `Độ dài ${digits.length} chữ số không thuộc chuẩn MST (10/13 số) hay CCCD (12 số).`,
    canLookup: false,
  };
}

/**
 * Tách danh sách MST dán trực tiếp theo xuống dòng, dấu phẩy, chấm phẩy, tab hoặc khoảng trắng.
 * Hỗ trợ cả trường hợp người dùng dán 2 cột từ Excel (MST \t Tên công ty).
 */
export function parsePastedInput(
  text: string,
): Array<{ mst: string; name: string; note: string }> {
  const lines = text.split(/\r?\n/);
  const items: Array<{ mst: string; name: string; note: string }> = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Nếu dòng chứa ký tự Tab (copy từ bảng Excel nhiều cột)
    if (line.includes('\t')) {
      const cols = line.split('\t').map((c) => c.trim());
      if (cols[0]) {
        items.push({
          mst: cols[0],
          name: cols[1] || '',
          note: cols[2] || '',
        });
      }
      continue;
    }

    // Nếu dòng có dạng "MST | Tên" hoặc nhiều MST cách nhau bởi dấu phẩy, chấm phẩy, khoảng trắng
    const tokens = line
      .split(/[,;\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    for (const token of tokens) {
      items.push({ mst: token, name: '', note: '' });
    }
  }

  return items;
}
