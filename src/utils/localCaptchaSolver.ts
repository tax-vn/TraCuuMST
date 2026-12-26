/**
 * Bộ giải mã CAPTCHA cục bộ 2 tầng (100% chạy trên trình duyệt — không gọi AI Vision hay API ngoài)
 *
 * Đầu vào hỗ trợ:
 * 1. Ưu tiên chính: Chuỗi SVG gốc (<svg ...>) hoặc SVG Data URL (data:image/svg+xml;base64,... / data:image/svg+xml,...)
 *    -> Tầng 1: Phân tích vector SVG thuần JS + tách mặt chữ bằng signedPolygonArea + rasterize scanline even-odd
 *       lên lưới 24x32 + so khớp IoU (có phạt aspectRatio & dịch 9 hướng dx, dy ∈ {-1, 0, 1}) với 30 mẫu chuẩn.
 *    -> Tầng 2 (HYBRID_OCR): Nếu ký tự có score < 0.72 hoặc margin < 0.04, dựng riêng ký tự đó (đen/nền trắng)
 *       lên <canvas> và đọc bằng tesseract.js chế độ PSM.SINGLE_CHAR.
 *
 * 2. Dự phòng (Fallback): Ảnh raster Data URL / Base64 (PNG, JPEG, GIF, WebP — định dạng tracuunnt.gdt.gov.vn/tcnnt/captcha.png)
 *    -> Phóng to 3x lên <canvas> nền trắng + tiền xử lý làm sạch nhiễu/nhị phân hóa Otsu + đọc cục bộ bằng tesseract.js
 *       chế độ PSM.SINGLE_LINE (tự tắt từ điển tiếng Anh để không sửa nhầm chuỗi ký tự CAPTCHA).
 */

import { createWorker, PSM, type Worker as TesseractWorker } from 'tesseract.js';
import {
  getGdtSvgTemplates,
  GDT_SVG_CHARSET,
  TEMPLATE_HEIGHT,
  TEMPLATE_WIDTH,
  type GlyphTemplate,
} from './gdtSvgTemplates';

export type LocalCaptchaMethod = 'GDT_TEMPLATE' | 'HYBRID_OCR' | 'OCR_FALLBACK';

export interface LocalCaptchaSolveInput {
  rawSvg?: string;
  imageDataUrl?: string;
  expectedLength?: number; // 5 cho tracuunnt.gdt.gov.vn, 6 cho hoadondientu.gdt.gov.vn
  caseMode?: 'lower' | 'upper';
}

export interface LocalCaptchaSolveResult {
  code: string;
  method: LocalCaptchaMethod;
  confidence: number;
  durationMs: number;
}

interface Point {
  x: number;
  y: number;
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface PolygonContour {
  points: Point[];
  signedArea: number;
  bbox: BBox;
}

interface ExtractedGlyph {
  contours: Point[][]; // [mặt chính, ...các lỗ rỗng bên trong]
  bbox: BBox;
  centerX: number;
  aspectRatio: number;
  bitmap: Uint8Array;
}

/* ============================================================================
 * SINGLETON TESSERACT WORKER (LAZY-INIT + MUTEX TUẦN TỰ)
 * ========================================================================== */

let tesseractWorkerPromise: Promise<TesseractWorker> | null = null;
let ocrMutex: Promise<unknown> = Promise.resolve();

function getTesseractWorker(): Promise<TesseractWorker> {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = createWorker(
      'eng',
      undefined,
      {
        logger: () => {},
      },
      {
        // Tắt toàn bộ từ điển ngôn ngữ để Tesseract không tự đoán thành từ tiếng Anh
        load_system_dawg: '0',
        load_freq_dawg: '0',
        load_unambig_dawg: '0',
        load_punc_dawg: '0',
        load_number_dawg: '0',
        load_bigram_dawg: '0',
      },
    ).catch((err) => {
      tesseractWorkerPromise = null;
      throw err;
    });
  }
  return tesseractWorkerPromise;
}

function runWithOcrMutex<T>(task: (worker: TesseractWorker) => Promise<T>): Promise<T> {
  const next = ocrMutex.then(async () => {
    const worker = await getTesseractWorker();
    return task(worker);
  });
  ocrMutex = next.catch(() => {});
  return next;
}

/* ============================================================================
 * HÀM CHÍNH: solveCaptchaLocally
 * ========================================================================== */

export async function solveCaptchaLocally(
  input: LocalCaptchaSolveInput,
): Promise<LocalCaptchaSolveResult> {
  const startMs = performance.now();
  const expectedLength = input.expectedLength ?? 5;
  const caseMode = input.caseMode ?? 'lower';

  // 1. Tự động phát hiện và giải mã SVG nếu đầu vào là rawSvg hoặc SVG Data URL
  const svgString = extractRawSvg(input.rawSvg, input.imageDataUrl);
  if (svgString) {
    const svgResult = await solveSvgCaptchaPipeline(svgString, caseMode);
    return {
      ...svgResult,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  // 2. Dự phòng ảnh raster (PNG / JPEG / GIF / WebP Data URL hoặc Base64)
  const rasterUrl = normalizeRasterDataUrl(input.imageDataUrl);
  if (!rasterUrl) {
    return {
      code: '',
      method: 'OCR_FALLBACK',
      confidence: 0,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const rasterResult = await solveRasterCaptchaWithOcr(rasterUrl, expectedLength, caseMode);
  return {
    ...rasterResult,
    durationMs: Math.round(performance.now() - startMs),
  };
}

/* ============================================================================
 * GIẢI MÃ SVG DATA URL -> CHUỖI RAW SVG
 * ========================================================================== */

export function extractRawSvg(rawSvg?: string, imageDataUrl?: string): string {
  const trimmedRaw = (rawSvg || '').trim();
  if (trimmedRaw.includes('<svg')) {
    return trimmedRaw;
  }

  const url = (imageDataUrl || '').trim();
  if (!url) return '';

  if (url.startsWith('<svg')) {
    return url;
  }

  const lower = url.toLowerCase();
  if (lower.startsWith('data:image/svg+xml')) {
    const commaIdx = url.indexOf(',');
    if (commaIdx === -1) return '';
    const header = lower.slice(0, commaIdx);
    const body = url.slice(commaIdx + 1);
    try {
      if (header.includes(';base64')) {
        const binary = atob(body.replace(/\s+/g, ''));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder('utf-8').decode(bytes);
      }
      return decodeURIComponent(body);
    } catch {
      return '';
    }
  }

  return '';
}

function normalizeRasterDataUrl(imageDataUrl?: string): string {
  const trimmed = (imageDataUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:image/')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

/* ============================================================================
 * TẦNG 1: PHÂN TÍCH VECTOR SVG THUẦN JS + SO KHỚP MẪU CHUẨN 24x32
 * ========================================================================== */

async function solveSvgCaptchaPipeline(
  rawSvg: string,
  caseMode: 'lower' | 'upper',
): Promise<Omit<LocalCaptchaSolveResult, 'durationMs'>> {
  const paths = extractValidSvgPaths(rawSvg);
  const glyphs: ExtractedGlyph[] = [];

  for (const d of paths) {
    const glyph = extractGlyphFromPathData(d);
    if (glyph) {
      glyphs.push(glyph);
    }
  }

  // Sắp xếp ký tự từ trái sang phải theo tâm centerX
  glyphs.sort((a, b) => a.centerX - b.centerX);

  if (glyphs.length === 0) {
    return { code: '', method: 'GDT_TEMPLATE', confidence: 0 };
  }

  const templates = getGdtSvgTemplates();
  const chars: string[] = [];
  let totalScore = 0;
  let usedHybridOcr = false;

  for (const glyph of glyphs) {
    const match = matchGlyphAgainstTemplates(glyph, templates);
    let chosenChar = match.bestChar;
    let chosenScore = match.bestScore;

    // Tầng 2 (HYBRID_OCR): Chỉ kích hoạt khi score < 0.72 hoặc margin < 0.04
    if (match.bestScore < 0.72 || match.margin < 0.04) {
      try {
        const ocrChar = await recognizeSingleGlyphWithTesseract(glyph);
        if (ocrChar) {
          chosenChar = ocrChar;
          chosenScore = Math.max(chosenScore, 0.8);
          usedHybridOcr = true;
        }
      } catch {
        // Giữ kết quả tốt nhất từ Tầng 1 nếu OCR lỗi
      }
    }

    chars.push(chosenChar);
    totalScore += chosenScore;
  }

  const rawCode = chars.join('');
  const formatted = caseMode === 'upper' ? rawCode.toUpperCase() : rawCode.toLowerCase();
  return {
    code: formatted,
    method: usedHybridOcr ? 'HYBRID_OCR' : 'GDT_TEMPLATE',
    confidence: glyphs.length > 0 ? totalScore / glyphs.length : 0,
  };
}

/**
 * Parse toàn bộ thẻ <path> (ưu tiên DOMParser trên trình duyệt, tự fallback sang Regex).
 * Tự động loại bỏ đường nhiễu: fill="none", fill="transparent", hoặc nét chỉ có stroke.
 */
function extractValidSvgPaths(rawSvg: string): string[] {
  const results: string[] = [];

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
      const hasError = doc.getElementsByTagName('parsererror').length > 0;
      if (!hasError) {
        const pathNodes = doc.getElementsByTagName('path');
        for (let i = 0; i < pathNodes.length; i++) {
          const el = pathNodes[i];
          const d = (el.getAttribute('d') || '').trim();
          if (!d) continue;
          const fill = (el.getAttribute('fill') || '').trim().toLowerCase();
          const stroke = (el.getAttribute('stroke') || '').trim().toLowerCase();
          const style = (el.getAttribute('style') || '').toLowerCase();
          if (isNoisePath(fill, stroke, style)) continue;
          results.push(d);
        }
        if (results.length > 0) return results;
      }
    } catch {
      // Fallback sang Regex
    }
  }

  // Fallback Regex an toàn cho cả XML không chuẩn và môi trường không có DOM
  const pathRegex = /<path\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = pathRegex.exec(rawSvg)) !== null) {
    const attrs = m[1] || '';
    const dMatch = attrs.match(/\bd\s*=\s*["']([^"']+)["']/i);
    if (!dMatch || !dMatch[1].trim()) continue;
    const fillMatch = attrs.match(/\bfill\s*=\s*["']([^"']+)["']/i);
    const strokeMatch = attrs.match(/\bstroke\s*=\s*["']([^"']+)["']/i);
    const styleMatch = attrs.match(/\bstyle\s*=\s*["']([^"']+)["']/i);

    const fill = (fillMatch?.[1] || '').trim().toLowerCase();
    const stroke = (strokeMatch?.[1] || '').trim().toLowerCase();
    const style = (styleMatch?.[1] || '').toLowerCase();
    if (isNoisePath(fill, stroke, style)) continue;
    results.push(dMatch[1].trim());
  }

  return results;
}

function isNoisePath(fill: string, stroke: string, style: string): boolean {
  if (fill === 'none' || fill === 'transparent') return true;
  if (/fill\s*:\s*(none|transparent)/i.test(style)) return true;
  // Nét chỉ có stroke mà không có fill (hoặc fill trắng nền)
  if (!fill && stroke && stroke !== 'none' && !/fill\s*:/i.test(style)) return true;
  if (fill === '#fff' || fill === '#ffffff' || fill === 'white') return true;
  return false;
}

/**
 * Lấy mẫu các lệnh đường cong SVG (M/m, L/l, H/h, V/v, Q/q, T/t, C/c, S/s, Z/z)
 * thành các đa giác kín, sau đó dùng signedPolygonArea để tách mặt chữ đặc phía trước
 * + các lỗ rỗng bên trong khỏi viền rỗng và bóng đổ 3D.
 */
function extractGlyphFromPathData(d: string): ExtractedGlyph | null {
  const rawContours = sampleSvgPathToPolygons(d);
  if (rawContours.length === 0) return null;

  const contours: PolygonContour[] = [];
  for (const pts of rawContours) {
    if (pts.length < 3) continue;
    const area = signedPolygonArea(pts);
    if (Math.abs(area) < 4) continue;
    contours.push({
      points: pts,
      signedArea: area,
      bbox: computePointsBBox(pts),
    });
  }

  if (contours.length === 0) return null;

  // Chọn mặt chữ đặc phía trước: diện tích dương lớn nhất; nếu font quay ngược chiều thì lấy diện tích lớn nhất
  const positiveContours = contours.filter((c) => c.signedArea > 0);
  let mainFace: PolygonContour;
  let expectedHoleSign: number;

  if (positiveContours.length > 0) {
    positiveContours.sort((a, b) => b.signedArea - a.signedArea);
    mainFace = positiveContours[0];
    expectedHoleSign = -1;
  } else {
    contours.sort((a, b) => Math.abs(b.signedArea) - Math.abs(a.signedArea));
    mainFace = contours[0];
    expectedHoleSign = mainFace.signedArea > 0 ? -1 : 1;
  }

  const mainW = mainFace.bbox.maxX - mainFace.bbox.minX;
  const mainH = mainFace.bbox.maxY - mainFace.bbox.minY;
  // Loại các chấm nhiễu quá nhỏ hoặc đường gạch ngang siêu mảnh
  if (mainW < 3 || mainH < 6) return null;

  // Giữ lại các lỗ rỗng bên trong (diện tích ngược dấu nằm gọn trong bounding box mặt chữ)
  const holes = contours.filter((c) => {
    if (c === mainFace) return false;
    const sign = c.signedArea > 0 ? 1 : -1;
    if (sign !== expectedHoleSign) return false;
    return isBBoxContained(c.bbox, mainFace.bbox, 1.5);
  });

  const selectedContours = [mainFace.points, ...holes.map((h) => h.points)];
  const bitmap = rasterizeContoursScanlineEvenOdd(selectedContours, mainFace.bbox);

  return {
    contours: selectedContours,
    bbox: mainFace.bbox,
    centerX: (mainFace.bbox.minX + mainFace.bbox.maxX) / 2,
    aspectRatio: mainW / Math.max(mainH, 1e-3),
    bitmap,
  };
}

function sampleSvgPathToPolygons(d: string): Point[][] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g);
  if (!tokens || tokens.length === 0) return [];

  const polygons: Point[][] = [];
  let current: Point[] = [];

  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let lastCmd = '';

  const readNum = (): number => {
    if (i >= tokens.length) return 0;
    const v = parseFloat(tokens[i++]);
    return Number.isFinite(v) ? v : 0;
  };

  const isCommand = (tok: string): boolean => /^[a-zA-Z]$/.test(tok);

  const pushPoint = (x: number, y: number) => {
    const prev = current[current.length - 1];
    if (!prev || Math.hypot(prev.x - x, prev.y - y) > 0.15) {
      current.push({ x, y });
    }
  };

  const flushContour = () => {
    if (current.length >= 3) {
      polygons.push(current);
    }
    current = [];
  };

  while (i < tokens.length) {
    if (isCommand(tokens[i])) {
      cmd = tokens[i++];
    } else if (!cmd) {
      i++;
      continue;
    }

    switch (cmd) {
      case 'M':
      case 'm': {
        flushContour();
        const x = readNum() + (cmd === 'm' ? cx : 0);
        const y = readNum() + (cmd === 'm' ? cy : 0);
        cx = x;
        cy = y;
        sx = x;
        sy = y;
        pushPoint(cx, cy);
        // Các cặp tọa độ tiếp theo sau M/m được hiểu là L/l theo chuẩn SVG
        cmd = cmd === 'm' ? 'l' : 'L';
        lastCmd = cmd;
        break;
      }
      case 'L':
      case 'l': {
        const x = readNum() + (cmd === 'l' ? cx : 0);
        const y = readNum() + (cmd === 'l' ? cy : 0);
        cx = x;
        cy = y;
        pushPoint(cx, cy);
        lastCmd = cmd;
        break;
      }
      case 'H':
      case 'h': {
        const x = readNum() + (cmd === 'h' ? cx : 0);
        cx = x;
        pushPoint(cx, cy);
        lastCmd = cmd;
        break;
      }
      case 'V':
      case 'v': {
        const y = readNum() + (cmd === 'v' ? cy : 0);
        cy = y;
        pushPoint(cx, cy);
        lastCmd = cmd;
        break;
      }
      case 'Q':
      case 'q': {
        const isRel = cmd === 'q';
        const qx = readNum() + (isRel ? cx : 0);
        const qy = readNum() + (isRel ? cy : 0);
        const x = readNum() + (isRel ? cx : 0);
        const y = readNum() + (isRel ? cy : 0);
        sampleQuadraticBezier(cx, cy, qx, qy, x, y, 8, pushPoint);
        lastCtrlX = qx;
        lastCtrlY = qy;
        cx = x;
        cy = y;
        lastCmd = cmd;
        break;
      }
      case 'T':
      case 't': {
        const isRel = cmd === 't';
        const qx = /[QqTt]/.test(lastCmd) ? 2 * cx - lastCtrlX : cx;
        const qy = /[QqTt]/.test(lastCmd) ? 2 * cy - lastCtrlY : cy;
        const x = readNum() + (isRel ? cx : 0);
        const y = readNum() + (isRel ? cy : 0);
        sampleQuadraticBezier(cx, cy, qx, qy, x, y, 8, pushPoint);
        lastCtrlX = qx;
        lastCtrlY = qy;
        cx = x;
        cy = y;
        lastCmd = cmd;
        break;
      }
      case 'C':
      case 'c': {
        const isRel = cmd === 'c';
        const c1x = readNum() + (isRel ? cx : 0);
        const c1y = readNum() + (isRel ? cy : 0);
        const c2x = readNum() + (isRel ? cx : 0);
        const c2y = readNum() + (isRel ? cy : 0);
        const x = readNum() + (isRel ? cx : 0);
        const y = readNum() + (isRel ? cy : 0);
        sampleCubicBezier(cx, cy, c1x, c1y, c2x, c2y, x, y, 10, pushPoint);
        lastCtrlX = c2x;
        lastCtrlY = c2y;
        cx = x;
        cy = y;
        lastCmd = cmd;
        break;
      }
      case 'S':
      case 's': {
        const isRel = cmd === 's';
        const c1x = /[CcSs]/.test(lastCmd) ? 2 * cx - lastCtrlX : cx;
        const c1y = /[CcSs]/.test(lastCmd) ? 2 * cy - lastCtrlY : cy;
        const c2x = readNum() + (isRel ? cx : 0);
        const c2y = readNum() + (isRel ? cy : 0);
        const x = readNum() + (isRel ? cx : 0);
        const y = readNum() + (isRel ? cy : 0);
        sampleCubicBezier(cx, cy, c1x, c1y, c2x, c2y, x, y, 10, pushPoint);
        lastCtrlX = c2x;
        lastCtrlY = c2y;
        cx = x;
        cy = y;
        lastCmd = cmd;
        break;
      }
      case 'A':
      case 'a': {
        // Đọc đủ 7 tham số của lệnh cung elip và nối trực tiếp tới điểm đích
        const isRel = cmd === 'a';
        readNum();
        readNum();
        readNum();
        readNum();
        readNum();
        const x = readNum() + (isRel ? cx : 0);
        const y = readNum() + (isRel ? cy : 0);
        cx = x;
        cy = y;
        pushPoint(cx, cy);
        lastCmd = cmd;
        break;
      }
      case 'Z':
      case 'z': {
        cx = sx;
        cy = sy;
        flushContour();
        lastCmd = cmd;
        cmd = '';
        break;
      }
      default: {
        cmd = '';
        break;
      }
    }
  }

  flushContour();
  return polygons;
}

function sampleQuadraticBezier(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  steps: number,
  emit: (x: number, y: number) => void,
): void {
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    emit(mt * mt * x0 + 2 * mt * t * cx + t * t * x1, mt * mt * y0 + 2 * mt * t * cy + t * t * y1);
  }
}

function sampleCubicBezier(
  x0: number,
  y0: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x1: number,
  y1: number,
  steps: number,
  emit: (x: number, y: number) => void,
): void {
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    emit(
      mt2 * mt * x0 + 3 * mt2 * t * c1x + 3 * mt * t2 * c2x + t2 * t * x1,
      mt2 * mt * y0 + 3 * mt2 * t * c1y + 3 * mt * t2 * c2y + t2 * t * y1,
    );
  }
}

export function signedPolygonArea(points: Point[]): number {
  let sum = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    sum += p1.x * p2.y - p2.x * p1.y;
  }
  return sum / 2;
}

function computePointsBBox(points: Point[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function isBBoxContained(inner: BBox, outer: BBox, tol: number): boolean {
  return (
    inner.minX >= outer.minX - tol &&
    inner.minY >= outer.minY - tol &&
    inner.maxX <= outer.maxX + tol &&
    inner.maxY <= outer.maxY + tol
  );
}

/**
 * Thuật toán scanline even-odd thuần JS lên lưới nhị phân chuẩn hóa 24x32 (Uint8Array 768 bit)
 */
function rasterizeContoursScanlineEvenOdd(contours: Point[][], bbox: BBox): Uint8Array {
  const bitmap = new Uint8Array(TEMPLATE_WIDTH * TEMPLATE_HEIGHT);
  const w = Math.max(bbox.maxX - bbox.minX, 1e-4);
  const h = Math.max(bbox.maxY - bbox.minY, 1e-4);

  const normalizedContours = contours.map((poly) =>
    poly.map((p) => ({
      x: ((p.x - bbox.minX) / w) * TEMPLATE_WIDTH,
      y: ((p.y - bbox.minY) / h) * TEMPLATE_HEIGHT,
    })),
  );

  for (let py = 0; py < TEMPLATE_HEIGHT; py++) {
    const scanY = py + 0.5;
    const intersections: number[] = [];

    for (const poly of normalizedContours) {
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const p1 = poly[i];
        const p2 = poly[(i + 1) % n];
        if ((p1.y <= scanY && p2.y > scanY) || (p2.y <= scanY && p1.y > scanY)) {
          const t = (scanY - p1.y) / (p2.y - p1.y);
          intersections.push(p1.x + t * (p2.x - p1.x));
        }
      }
    }

    if (intersections.length < 2) continue;
    intersections.sort((a, b) => a - b);

    for (let k = 0; k < intersections.length - 1; k += 2) {
      const xStart = Math.max(0, Math.floor(intersections[k]));
      const xEnd = Math.min(TEMPLATE_WIDTH - 1, Math.floor(intersections[k + 1] - 1e-5));
      for (let px = xStart; px <= xEnd; px++) {
        bitmap[py * TEMPLATE_WIDTH + px] = 1;
      }
    }
  }

  return bitmap;
}

/**
 * So khớp IoU kèm phạt chênh lệch aspectRatio + tự dò dịch 9 hướng dx, dy ∈ {-1, 0, 1}
 * khi độ tin cậy ban đầu < 0.85.
 */
function matchGlyphAgainstTemplates(
  glyph: ExtractedGlyph,
  templates: GlyphTemplate[],
): { bestChar: string; bestScore: number; secondScore: number; margin: number } {
  const scoreWithShift = (tpl: GlyphTemplate, dx: number, dy: number): number => {
    let inter = 0;
    let union = 0;
    for (let y = 0; y < TEMPLATE_HEIGHT; y++) {
      const sy = y + dy;
      for (let x = 0; x < TEMPLATE_WIDTH; x++) {
        const sx = x + dx;
        const a =
          sx >= 0 && sx < TEMPLATE_WIDTH && sy >= 0 && sy < TEMPLATE_HEIGHT
            ? glyph.bitmap[sy * TEMPLATE_WIDTH + sx]
            : 0;
        const b = tpl.bitmap[y * TEMPLATE_WIDTH + x];
        if (a & b) inter++;
        if (a | b) union++;
      }
    }
    const iou = union > 0 ? inter / union : 0;
    const aspectDiff = Math.abs(glyph.aspectRatio - tpl.aspectRatio);
    const aspectPenalty = Math.min(0.2, aspectDiff * 0.14);
    return Math.max(0, iou - aspectPenalty);
  };

  let bestChar = templates[0]?.char || '';
  let bestScore = -1;
  let secondScore = -1;

  const initialScores = templates.map((tpl) => ({
    tpl,
    score: scoreWithShift(tpl, 0, 0),
  }));
  initialScores.sort((a, b) => b.score - a.score);

  const needShiftSearch = (initialScores[0]?.score ?? 0) < 0.85;

  for (const item of initialScores) {
    let score = item.score;
    if (needShiftSearch) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const shifted = scoreWithShift(item.tpl, dx, dy);
          if (shifted > score) score = shifted;
        }
      }
    }

    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestChar = item.tpl.char;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  return {
    bestChar,
    bestScore: Math.max(0, bestScore),
    secondScore: Math.max(0, secondScore),
    margin: Math.max(0, bestScore - Math.max(0, secondScore)),
  };
}

/* ============================================================================
 * TẦNG 2A: HYBRID_OCR CHO RIÊNG 1 KÝ TỰ SVG CHƯA RÕ (PSM.SINGLE_CHAR)
 * ========================================================================== */

async function recognizeSingleGlyphWithTesseract(glyph: ExtractedGlyph): Promise<string> {
  if (typeof document === 'undefined') return '';

  const scale = 3;
  const pad = 16;
  const canvas = document.createElement('canvas');
  canvas.width = TEMPLATE_WIDTH * scale + pad * 2;
  canvas.height = TEMPLATE_HEIGHT * scale + pad * 2;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';

  for (let y = 0; y < TEMPLATE_HEIGHT; y++) {
    for (let x = 0; x < TEMPLATE_WIDTH; x++) {
      if (glyph.bitmap[y * TEMPLATE_WIDTH + x]) {
        ctx.fillRect(pad + x * scale, pad + y * scale, scale, scale);
      }
    }
  }

  return runWithOcrMutex(async (worker) => {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_CHAR,
      tessedit_char_whitelist: GDT_SVG_CHARSET,
      user_defined_dpi: '300',
    });
    const { data } = await worker.recognize(canvas);
    const cleaned = (data.text || '').toUpperCase().replace(/[^2-9A-Z]/g, '');
    return cleaned.charAt(0) || '';
  });
}

/* ============================================================================
 * TẦNG 2B: OCR_FALLBACK CHO ẢNH RASTER (PNG / JPEG) — PHÓNG TO 3x NỀN TRẮNG
 * ========================================================================== */

async function solveRasterCaptchaWithOcr(
  imageDataUrl: string,
  expectedLength: number,
  caseMode: 'lower' | 'upper',
): Promise<Omit<LocalCaptchaSolveResult, 'durationMs'>> {
  if (typeof document === 'undefined') {
    return { code: '', method: 'OCR_FALLBACK', confidence: 0 };
  }

  const img = await loadImageElement(imageDataUrl);
  const scale = 3;
  const pad = 20;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  // Canvas 1: Phóng to 3x nguyên bản trên nền trắng có lề sạch
  const cleanCanvas = document.createElement('canvas');
  cleanCanvas.width = w + pad * 2;
  cleanCanvas.height = h + pad * 2;
  const cleanCtx = cleanCanvas.getContext('2d', { willReadFrequently: true });
  if (!cleanCtx) {
    return { code: '', method: 'OCR_FALLBACK', confidence: 0 };
  }
  cleanCtx.fillStyle = '#ffffff';
  cleanCtx.fillRect(0, 0, cleanCanvas.width, cleanCanvas.height);
  cleanCtx.imageSmoothingEnabled = true;
  cleanCtx.imageSmoothingQuality = 'high';
  cleanCtx.drawImage(img, pad, pad, w, h);

  // Canvas 2: Lọc trung vị 3x3 khử đường nhiễu mảnh + nhị phân hóa Otsu (chữ đậm)
  const darkBinaryCanvas = buildPreprocessedBinaryCanvas(cleanCanvas, -10);
  // Canvas 3: Nhị phân hóa Otsu ngưỡng sáng hơn (phòng chữ màu nhạt)
  const softBinaryCanvas = buildPreprocessedBinaryCanvas(cleanCanvas, 10);

  const whitelist =
    caseMode === 'upper'
      ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
      : 'abcdefghijklmnopqrstuvwxyz0123456789';

  return runWithOcrMutex(async (worker) => {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_LINE,
      tessedit_char_whitelist: whitelist,
      preserve_interword_spaces: '0',
      user_defined_dpi: '300',
    });

    const candidates: Array<{ code: string; confidence: number }> = [];

    // Lượt 1: Ảnh lọc trung vị + Otsu chặt (loại tối đa gạch nhiễu nền)
    const pass1 = await worker.recognize(darkBinaryCanvas);
    const code1 = sanitizeOcrCaptcha(pass1.data.text, caseMode);
    candidates.push({ code: code1, confidence: (pass1.data.confidence || 0) / 100 });
    if (code1.length === expectedLength && (pass1.data.confidence || 0) >= 72) {
      return {
        code: code1,
        method: 'OCR_FALLBACK',
        confidence: (pass1.data.confidence || 0) / 100,
      };
    }

    // Lượt 2: Ảnh Otsu mềm hơn (giữ nét mảnh)
    const pass2 = await worker.recognize(softBinaryCanvas);
    const code2 = sanitizeOcrCaptcha(pass2.data.text, caseMode);
    candidates.push({ code: code2, confidence: (pass2.data.confidence || 0) / 100 });
    if (code2.length === expectedLength && (pass2.data.confidence || 0) >= 70) {
      return {
        code: code2,
        method: 'OCR_FALLBACK',
        confidence: (pass2.data.confidence || 0) / 100,
      };
    }

    // Lượt 3: Ảnh phóng to 3x nền trắng nguyên bản (không ép ngưỡng cứng)
    const pass3 = await worker.recognize(cleanCanvas);
    const code3 = sanitizeOcrCaptcha(pass3.data.text, caseMode);
    candidates.push({ code: code3, confidence: (pass3.data.confidence || 0) / 100 });

    // Nếu 2 lượt đồng thuận cùng 1 mã đủ độ dài -> tin cậy rất cao
    const exactMatches = candidates.filter((c) => c.code.length === expectedLength);
    if (exactMatches.length > 0) {
      const freq = new Map<string, { count: number; maxConf: number }>();
      for (const m of exactMatches) {
        const cur = freq.get(m.code) || { count: 0, maxConf: 0 };
        cur.count += 1;
        cur.maxConf = Math.max(cur.maxConf, m.confidence);
        freq.set(m.code, cur);
      }
      const ranked = [...freq.entries()].sort(
        (a, b) => b[1].count - a[1].count || b[1].maxConf - a[1].maxConf,
      );
      return {
        code: ranked[0][0],
        method: 'OCR_FALLBACK',
        confidence: ranked[0][1].maxConf,
      };
    }

    // Lượt 4: Chế độ SINGLE_WORD khi chưa đọc đủ độ dài
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_WORD,
      tessedit_char_whitelist: whitelist,
      user_defined_dpi: '300',
    });
    const pass4 = await worker.recognize(darkBinaryCanvas);
    const code4 = sanitizeOcrCaptcha(pass4.data.text, caseMode);
    candidates.push({ code: code4, confidence: (pass4.data.confidence || 0) / 100 });

    const exactAfter4 = candidates
      .filter((c) => c.code.length === expectedLength)
      .sort((a, b) => b.confidence - a.confidence);
    if (exactAfter4.length > 0) {
      return {
        code: exactAfter4[0].code,
        method: 'OCR_FALLBACK',
        confidence: exactAfter4[0].confidence,
      };
    }

    candidates.sort((a, b) => b.confidence - a.confidence);
    const best = candidates[0] || { code: '', confidence: 0 };
    return {
      code: best.code,
      method: 'OCR_FALLBACK',
      confidence: best.confidence,
    };
  });
}

function buildPreprocessedBinaryCanvas(
  source: HTMLCanvasElement,
  thresholdBias = 0,
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = source.width;
  out.height = source.height;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return source;

  ctx.drawImage(source, 0, 0);
  const imgData = ctx.getImageData(0, 0, out.width, out.height);
  const data = imgData.data;
  const w = out.width;
  const h = out.height;
  const totalPixels = w * h;
  const rawGray = new Uint8Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    const minChan = Math.min(r, g, b);
    rawGray[i] = Math.round(lum * 0.65 + minChan * 0.35);
  }

  // Lọc trung vị 3x3 để xóa đường gạch mảnh & chấm nhiễu muối tiêu mà vẫn giữ sắc nét cạnh chữ
  const gray = new Uint8Array(rawGray);
  const hist = new Uint32Array(256);
  const win = new Uint8Array(9);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          win[k++] = rawGray[(y + dy) * w + (x + dx)];
        }
      }
      win.sort();
      const med = win[4];
      gray[y * w + x] = med;
      hist[med]++;
    }
  }

  const otsu = computeOtsuThreshold(hist, Math.max(1, (w - 2) * (h - 2)));
  const threshold = Math.min(225, Math.max(80, otsu + thresholdBias));

  const binary = new Uint8Array(totalPixels);
  for (let i = 0; i < totalPixels; i++) {
    binary[i] = gray[i] < threshold ? 1 : 0;
  }

  // Lọc bỏ nhiễu hạt cô lập (pixel đen có <= 1 lân cận đen trong vùng 3x3)
  const cleaned = new Uint8Array(binary);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (binary[idx] === 1) {
        let neighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (binary[(y + dy) * w + (x + dx)] === 1) neighbors++;
          }
        }
        if (neighbors <= 1) cleaned[idx] = 0;
      }
    }
  }

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const v = cleaned[i] === 1 ? 0 : 255;
    data[idx] = v;
    data[idx + 1] = v;
    data[idx + 2] = v;
    data[idx + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return out;
}

function computeOtsuThreshold(hist: Uint32Array, total: number): number {
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVar = 0;
  let threshold = 160;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const betweenVar = wB * wF * (mB - mF) * (mB - mF);
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      threshold = t;
    }
  }
  return threshold;
}

function sanitizeOcrCaptcha(rawText: string, caseMode: 'lower' | 'upper'): string {
  const alnum = String(rawText || '').replace(/[^a-zA-Z0-9]/g, '');
  return caseMode === 'upper' ? alnum.toUpperCase() : alnum.toLowerCase();
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không thể đọc ảnh CAPTCHA trên trình duyệt.'));
    img.src = src;
  });
}

/* ============================================================================
 * OCR CỤC BỘ ẢNH SỐ ĐIỆN THOẠI / EMAIL (TỪ TRANG DANH BẠ CÔNG KHAI NHƯ TRATENCONGTY)
 * ========================================================================== */

async function renderContactImageCanvas(imageDataUrl: string): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined') return null;
  if (!imageDataUrl || !imageDataUrl.startsWith('data:image/')) return null;

  const img = await loadImageElement(imageDataUrl);
  if (!img.naturalWidth || !img.naturalHeight) return null;

  const scale = img.naturalHeight < 28 ? 3 : 2;
  const pad = 20;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w + pad * 2;
  canvas.height = h + pad * 2;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, pad, pad, w, h);

  return canvas;
}

/**
 * Giải mã ảnh PNG số điện thoại (VD: ảnh base64 từ tratencongty.com) 100% cục bộ bằng Tesseract.
 */
export async function ocrPhoneFromDataUrl(imageDataUrl: string): Promise<string> {
  try {
    const canvas = await renderContactImageCanvas(imageDataUrl);
    if (!canvas) return '';

    const rawText = await runWithOcrMutex(async (worker) => {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: '0123456789+-(). ',
        user_defined_dpi: '300',
      });
      const { data } = await worker.recognize(canvas);
      return data.text || '';
    });

    const cleaned = rawText
      .replace(/[^0-9+().\-\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const digits = cleaned.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return '';
    return cleaned.length <= 40 ? cleaned : digits.slice(0, 15);
  } catch {
    return '';
  }
}

/**
 * Giải mã ảnh PNG email (nếu nguồn công khai hiển thị email dạng ảnh) cục bộ bằng Tesseract.
 */
export async function ocrEmailFromDataUrl(imageDataUrl: string): Promise<string> {
  try {
    const canvas = await renderContactImageCanvas(imageDataUrl);
    if (!canvas) return '';

    const rawText = await runWithOcrMutex(async (worker) => {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist:
          'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@._+-',
        user_defined_dpi: '300',
      });
      const { data } = await worker.recognize(canvas);
      return data.text || '';
    });

    const cleaned = rawText.replace(/\s+/g, '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(cleaned) || cleaned.length > 160) {
      return '';
    }
    return cleaned;
  } catch {
    return '';
  }
}

