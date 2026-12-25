import * as XLSX from 'xlsx';
import type { ParsedExcelWorkbook } from '../types';
import { removeVietnameseAccents } from './nameMatcher';

const MST_HEADER_PATTERNS = [
  'ma so thue',
  'mst',
  'tax code',
  'tax id',
  'taxcode',
  'mst nguoi ban',
  'mst nguoi mua',
  'mst ncc',
  'mst kh',
  'mst khach hang',
  'mst nha cung cap',
];

const NAME_HEADER_PATTERNS = [
  'ten cong ty',
  'ten doanh nghiep',
  'ten don vi',
  'ten nguoi ban',
  'ten nguoi mua',
  'ten khach hang',
  'ten nha cung cap',
  'ten ncc',
  'ten doi tuong',
  'ten nguoi nop thue',
  'company name',
  'supplier',
  'customer',
  'khach hang',
  'nha cung cap',
];

const NOTE_HEADER_PATTERNS = [
  'ma doi tuong',
  'ma kh',
  'ma ncc',
  'ghi chu',
  'so hoa don',
  'dien giai',
  'note',
  'code',
];

/**
 * Đọc workbook Excel / CSV trên trình duyệt, trả về đối tượng SheetJS Workbook.
 */
export async function readSpreadsheetFile(file: File): Promise<XLSX.WorkBook> {
  const buffer = await file.arrayBuffer();
  return XLSX.read(buffer, {
    type: 'array',
    raw: false, // Giữ định dạng chuỗi văn bản của ô để hạn chế mất số 0 đầu
    cellText: true,
    cellDates: false,
  });
}

/**
 * Chuyển đổi 1 sheet thành ma trận chuỗi 2D, tự động dò dòng tiêu đề và ánh xạ cột.
 */
export function parseSheetFromWorkbook(
  workbook: XLSX.WorkBook,
  fileName: string,
  sheetName?: string,
  customHeaderRowIndex?: number,
): ParsedExcelWorkbook {
  const targetSheetName = sheetName || workbook.SheetNames[0];
  const sheet = workbook.Sheets[targetSheetName];

  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: false,
  });

  // Chuẩn hóa chiều rộng hàng để mọi dòng có đủ số cột
  const maxCols = rawRows.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0);
  const rawMatrix: string[][] = rawRows.map((row) => {
    const arr = Array.isArray(row) ? row : [];
    const normalized: string[] = [];
    for (let c = 0; c < maxCols; c++) {
      normalized.push(String(arr[c] ?? '').trim());
    }
    return normalized;
  });

  const headerRowIndex =
    typeof customHeaderRowIndex === 'number' &&
    customHeaderRowIndex >= 0 &&
    customHeaderRowIndex < rawMatrix.length
      ? customHeaderRowIndex
      : detectHeaderRowIndex(rawMatrix);

  const headerRow = rawMatrix[headerRowIndex] || [];
  const headers = headerRow.map((h, idx) => h || `Cột ${idx + 1}`);

  const { mstColIndex, nameColIndex, noteColIndex } = detectColumns(
    headers,
    rawMatrix,
    headerRowIndex,
  );

  return {
    fileName,
    sheetNames: workbook.SheetNames,
    selectedSheet: targetSheetName,
    rawMatrix,
    headerRowIndex,
    headers,
    mstColIndex,
    nameColIndex,
    noteColIndex,
  };
}

/**
 * Tự động dò dòng tiêu đề thực trong 15 dòng đầu (bỏ qua tiêu đề báo cáo, tên công ty phía trên).
 */
function detectHeaderRowIndex(matrix: string[][]): number {
  const scanLimit = Math.min(matrix.length, 15);
  let bestRow = 0;
  let bestScore = -1;

  for (let r = 0; r < scanLimit; r++) {
    const row = matrix[r];
    let score = 0;
    let nonEmpty = 0;

    for (const cell of row) {
      const norm = normalizeHeader(cell);
      if (!norm) continue;
      nonEmpty += 1;

      if (MST_HEADER_PATTERNS.some((p) => norm === p || norm.includes(p))) {
        score += 12;
      } else if (NAME_HEADER_PATTERNS.some((p) => norm === p || norm.includes(p))) {
        score += 6;
      } else if (NOTE_HEADER_PATTERNS.some((p) => norm === p || norm.includes(p))) {
        score += 3;
      } else if (norm === 'stt' || norm.includes('dia chi') || norm.includes('ngay')) {
        score += 2;
      }
    }

    if (nonEmpty >= 2) score += Math.min(nonEmpty, 5);

    if (score > bestScore) {
      bestScore = score;
      bestRow = r;
    }
  }

  // Nếu dòng 0 đã có dữ liệu giống MST thuần (danh sách thô không tiêu đề), kiểm tra để không nuốt dòng dữ liệu
  if (bestScore <= 5 && matrix.length > 0) {
    const firstRowLooksLikeMst = matrix[0].some((c) => /^\d{9,13}(-\d{3})?$/.test(c.trim()));
    if (firstRowLooksLikeMst) {
      return -1; // Báo hiệu không có dòng tiêu đề
    }
  }

  return bestRow;
}

function detectColumns(
  headers: string[],
  matrix: string[][],
  headerRowIndex: number,
): { mstColIndex: number; nameColIndex: number; noteColIndex: number } {
  let mstColIndex = -1;
  let nameColIndex = -1;
  let noteColIndex = -1;

  headers.forEach((h, idx) => {
    const norm = normalizeHeader(h);
    if (!norm) return;

    if (mstColIndex === -1 && MST_HEADER_PATTERNS.some((p) => norm === p || norm.includes(p))) {
      mstColIndex = idx;
    } else if (
      nameColIndex === -1 &&
      NAME_HEADER_PATTERNS.some((p) => norm === p || norm.includes(p))
    ) {
      nameColIndex = idx;
    } else if (
      noteColIndex === -1 &&
      NOTE_HEADER_PATTERNS.some((p) => norm === p || norm.includes(p))
    ) {
      noteColIndex = idx;
    }
  });

  // Nếu không dò được cột MST qua tên tiêu đề -> quét 20 dòng dữ liệu để tìm cột có nhiều chuỗi 9..13 số nhất
  if (mstColIndex === -1) {
    const startRow = headerRowIndex >= 0 ? headerRowIndex + 1 : 0;
    const endRow = Math.min(matrix.length, startRow + 20);
    const colCount = headers.length || (matrix[0]?.length ?? 0);
    let bestCol = 0;
    let bestHits = -1;

    for (let c = 0; c < colCount; c++) {
      let hits = 0;
      for (let r = startRow; r < endRow; r++) {
        const val = (matrix[r]?.[c] || '').replace(/[\s']/g, '');
        if (/^\d{9,13}(-\d{3})?$/.test(val)) {
          hits += 1;
        }
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestCol = c;
      }
    }
    mstColIndex = bestCol;
  }

  return { mstColIndex, nameColIndex, noteColIndex };
}

function normalizeHeader(text: string): string {
  return removeVietnameseAccents(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Trích xuất các dòng dữ liệu cùng toàn bộ cột gốc để nối ngược khi xuất Excel.
 */
export function extractRowsFromParsedWorkbook(parsed: ParsedExcelWorkbook): Array<{
  mst: string;
  name: string;
  note: string;
  originalRowData: Record<string, string>;
}> {
  const startRow = parsed.headerRowIndex >= 0 ? parsed.headerRowIndex + 1 : 0;
  const effectiveHeaders =
    parsed.headerRowIndex >= 0
      ? parsed.headers
      : (parsed.rawMatrix[0] || []).map((_, i) => `Cột ${i + 1}`);

  // Đảm bảo tên tiêu đề không bị trùng khi map thành object
  const uniqueHeaders = deduplicateHeaderNames(effectiveHeaders);

  const extracted: Array<{
    mst: string;
    name: string;
    note: string;
    originalRowData: Record<string, string>;
  }> = [];

  for (let r = startRow; r < parsed.rawMatrix.length; r++) {
    const row = parsed.rawMatrix[r];
    if (!row || row.every((cell) => !cell.trim())) continue;

    const mstVal = row[parsed.mstColIndex] ?? '';
    const nameVal = parsed.nameColIndex >= 0 ? (row[parsed.nameColIndex] ?? '') : '';
    const noteVal = parsed.noteColIndex >= 0 ? (row[parsed.noteColIndex] ?? '') : '';

    // Bỏ qua dòng tổng cộng cuối bảng kê (không có MST và chứa chữ Tổng cộng)
    const joinedLower = removeVietnameseAccents(row.join(' ')).toLowerCase();
    if (!mstVal.trim() && (joinedLower.includes('tong cong') || joinedLower.includes('cong trang'))) {
      continue;
    }

    const originalRowData: Record<string, string> = {};
    uniqueHeaders.forEach((h, idx) => {
      originalRowData[h] = row[idx] ?? '';
    });

    extracted.push({
      mst: mstVal,
      name: nameVal,
      note: noteVal,
      originalRowData,
    });
  }

  return extracted;
}

function deduplicateHeaderNames(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((h, i) => {
    const base = h.trim() || `Cột ${i + 1}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });
}
