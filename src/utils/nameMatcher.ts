/**
 * Xóa dấu tiếng Việt và đưa về chữ thường (dùng cho tìm kiếm và so khớp tên).
 */
export function removeVietnameseAccents(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

// Danh sách cụm từ nhiễu đa từ & đơn từ chuẩn kế toán doanh nghiệp Việt Nam
const MULTI_WORD_STOP_PHRASES = [
  'TRACH NHIEM HUU HAN',
  'MOT THANH VIEN',
  'XUAT NHAP KHAU',
  'CONG TY',
  'CO PHAN',
  'THUONG MAI',
  'DICH VU',
  'SAN XUAT',
  'DOANH NGHIEP TU NHAN',
  'CHI NHANH',
];

const SINGLE_WORD_STOP_TOKENS = new Set([
  'CTY',
  'TNHH',
  'CP',
  'MTV',
  'TM',
  'DV',
  'SX',
  'XNK',
  'DNTN',
  'CN',
  'VA',
  'VIET',
  'NAM',
]);

/**
 * Chuẩn hóa tên công ty: chữ hoa không dấu, bỏ ký tự đặc biệt và lọc các từ nhiễu pháp lý/ngành nghề.
 */
export function normalizeCompanyName(rawName: string): string {
  let text = removeVietnameseAccents(rawName)
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  // Loại bỏ các cụm từ nhiễu nhiều từ trước
  for (const phrase of MULTI_WORD_STOP_PHRASES) {
    const regex = new RegExp(`\\b${phrase}\\b`, 'g');
    text = text.replace(regex, ' ');
  }

  // Lọc tiếp các từ đơn nhiễu
  const tokens = text
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !SINGLE_WORD_STOP_TOKENS.has(t));

  // Nếu sau khi lọc bị rỗng (tên quá ngắn toàn từ khóa), giữ lại bản không dấu gốc
  if (tokens.length === 0) {
    return removeVietnameseAccents(rawName)
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return tokens.join(' ');
}

function buildBigrams(str: string): Map<string, number> {
  const compact = str.replace(/\s+/g, ' ').trim();
  const map = new Map<string, number>();
  if (compact.length < 2) {
    if (compact.length === 1) map.set(compact, 1);
    return map;
  }
  for (let i = 0; i < compact.length - 1; i++) {
    const bg = compact.slice(i, i + 2);
    map.set(bg, (map.get(bg) || 0) + 1);
  }
  return map;
}

function diceCoefficient(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;

  const bigramsA = buildBigrams(a);
  const bigramsB = buildBigrams(b);

  let intersection = 0;
  let totalA = 0;
  let totalB = 0;

  for (const count of bigramsA.values()) totalA += count;
  for (const count of bigramsB.values()) totalB += count;

  for (const [bg, countA] of bigramsA.entries()) {
    const countB = bigramsB.get(bg) || 0;
    intersection += Math.min(countA, countB);
  }

  return totalA + totalB === 0 ? 0 : (2 * intersection) / (totalA + totalB);
}

function tokenOverlapScore(a: string, b: string): number {
  const tokensA = new Set(a.split(/\s+/).filter(Boolean));
  const tokensB = new Set(b.split(/\s+/).filter(Boolean));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap += 1;
  }

  return (2 * overlap) / (tokensA.size + tokensB.size);
}

export interface NameComparisonResult {
  similarity: number; // 0..100
  isMismatch: boolean; // true nếu < 75%
  normalizedOriginal: string;
  normalizedOfficial: string;
}

export const NAME_MISMATCH_THRESHOLD = 75;

/**
 * Đối chiếu tên công ty gốc trên sổ sách với tên chính thức từ cơ quan thuế / VietQR.
 * Trả về độ tương đồng (%) và gắn cờ LỆCH TÊN nếu dưới ngưỡng 75%.
 */
export function compareCompanyNames(
  originalName: string,
  officialName: string,
  shortName = '',
): NameComparisonResult | null {
  const orig = String(originalName || '').trim();
  const off = String(officialName || '').trim();
  if (!orig || !off) return null;

  const normOrig = normalizeCompanyName(orig);
  const normOff = normalizeCompanyName(off);

  let bestScore = computeCombinedScore(normOrig, normOff);

  // Kiểm tra thêm tên viết tắt nếu có để tránh báo lệch nhầm khi sổ sách ghi tên tắt
  if (shortName && shortName.trim()) {
    const normShort = normalizeCompanyName(shortName);
    if (normShort) {
      const shortScore = computeCombinedScore(normOrig, normShort);
      if (shortScore > bestScore) {
        bestScore = shortScore;
      }
    }
  }

  const similarity = Math.round(bestScore * 100);
  return {
    similarity,
    isMismatch: similarity < NAME_MISMATCH_THRESHOLD,
    normalizedOriginal: normOrig,
    normalizedOfficial: normOff,
  };
}

function computeCombinedScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;

  const dice = diceCoefficient(a, b);
  const token = tokenOverlapScore(a, b);
  // Kết hợp Dice (nhạy chính tả/ghép từ) và Token Overlap (nhạy đảo thứ tự từ)
  return Math.max(dice * 0.6 + token * 0.4, Math.min(dice, token) * 0.35 + Math.max(dice, token) * 0.65);
}
