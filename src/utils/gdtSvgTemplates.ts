/**
 * Thư viện 30 mẫu consensus bitmap chuẩn hóa 24x32 (Uint8Array 768 bit)
 * cho bộ ký tự Captcha SVG Tổng cục Thuế: 2-9 và A-Z (loại bỏ I, L, O, U).
 *
 * Mẫu được dựng thuần JS bằng nét hình học chuẩn hóa 0..1 lên lưới 24x32
 * nên 100% đồng nhất trên mọi trình duyệt và hệ điều hành (không lệch antialiasing).
 */

export const TEMPLATE_WIDTH = 24;
export const TEMPLATE_HEIGHT = 32;
export const TEMPLATE_SIZE = TEMPLATE_WIDTH * TEMPLATE_HEIGHT;

export const GDT_SVG_CHARSET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface GlyphTemplate {
  char: string;
  bitmap: Uint8Array;
  aspectRatio: number;
  foregroundPixels: number;
}

type Segment = [number, number, number, number]; // [x1, y1, x2, y2] trong tọa độ chuẩn hóa [0..1]
type ArcSpec = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  startDeg: number;
  endDeg: number;
};

interface GlyphVectorSpec {
  aspectRatio: number;
  strokeWidth?: number;
  segments?: Segment[];
  arcs?: ArcSpec[];
}

const GLYPH_SPECS: Record<string, GlyphVectorSpec> = {
  '2': {
    aspectRatio: 0.72,
    arcs: [{ cx: 0.5, cy: 0.28, rx: 0.36, ry: 0.21, startDeg: 195, endDeg: 385 }],
    segments: [
      [0.83, 0.36, 0.14, 0.9],
      [0.14, 0.9, 0.88, 0.9],
    ],
  },
  '3': {
    aspectRatio: 0.72,
    arcs: [
      { cx: 0.48, cy: 0.27, rx: 0.34, ry: 0.2, startDeg: 205, endDeg: 455 },
      { cx: 0.48, cy: 0.71, rx: 0.37, ry: 0.22, startDeg: 270, endDeg: 520 },
    ],
  },
  '4': {
    aspectRatio: 0.76,
    segments: [
      [0.68, 0.1, 0.14, 0.67],
      [0.14, 0.67, 0.9, 0.67],
      [0.68, 0.1, 0.68, 0.92],
    ],
  },
  '5': {
    aspectRatio: 0.72,
    segments: [
      [0.84, 0.1, 0.2, 0.1],
      [0.2, 0.1, 0.18, 0.48],
    ],
    arcs: [{ cx: 0.48, cy: 0.68, rx: 0.37, ry: 0.24, startDeg: 215, endDeg: 515 }],
  },
  '6': {
    aspectRatio: 0.72,
    arcs: [
      { cx: 0.55, cy: 0.42, rx: 0.4, ry: 0.34, startDeg: 165, endDeg: 325 },
      { cx: 0.5, cy: 0.68, rx: 0.36, ry: 0.24, startDeg: 0, endDeg: 360 },
    ],
  },
  '7': {
    aspectRatio: 0.7,
    segments: [
      [0.12, 0.1, 0.88, 0.1],
      [0.88, 0.1, 0.36, 0.92],
    ],
  },
  '8': {
    aspectRatio: 0.74,
    arcs: [
      { cx: 0.5, cy: 0.28, rx: 0.32, ry: 0.19, startDeg: 0, endDeg: 360 },
      { cx: 0.5, cy: 0.7, rx: 0.37, ry: 0.22, startDeg: 0, endDeg: 360 },
    ],
  },
  '9': {
    aspectRatio: 0.72,
    arcs: [
      { cx: 0.5, cy: 0.32, rx: 0.36, ry: 0.23, startDeg: 0, endDeg: 360 },
      { cx: 0.46, cy: 0.58, rx: 0.4, ry: 0.34, startDeg: -15, endDeg: 140 },
    ],
  },
  A: {
    aspectRatio: 0.78,
    segments: [
      [0.5, 0.08, 0.12, 0.92],
      [0.5, 0.08, 0.88, 0.92],
      [0.24, 0.66, 0.76, 0.66],
    ],
  },
  B: {
    aspectRatio: 0.74,
    segments: [
      [0.18, 0.1, 0.18, 0.9],
      [0.18, 0.1, 0.54, 0.1],
      [0.18, 0.48, 0.56, 0.48],
      [0.18, 0.9, 0.56, 0.9],
    ],
    arcs: [
      { cx: 0.54, cy: 0.29, rx: 0.28, ry: 0.19, startDeg: -90, endDeg: 90 },
      { cx: 0.56, cy: 0.69, rx: 0.31, ry: 0.21, startDeg: -90, endDeg: 90 },
    ],
  },
  C: {
    aspectRatio: 0.75,
    arcs: [{ cx: 0.54, cy: 0.5, rx: 0.4, ry: 0.41, startDeg: 45, endDeg: 315 }],
  },
  D: {
    aspectRatio: 0.76,
    segments: [
      [0.18, 0.1, 0.18, 0.9],
      [0.18, 0.1, 0.46, 0.1],
      [0.18, 0.9, 0.46, 0.9],
    ],
    arcs: [{ cx: 0.46, cy: 0.5, rx: 0.4, ry: 0.4, startDeg: -90, endDeg: 90 }],
  },
  E: {
    aspectRatio: 0.7,
    segments: [
      [0.18, 0.1, 0.18, 0.9],
      [0.18, 0.1, 0.86, 0.1],
      [0.18, 0.49, 0.78, 0.49],
      [0.18, 0.9, 0.88, 0.9],
    ],
  },
  F: {
    aspectRatio: 0.68,
    segments: [
      [0.18, 0.1, 0.18, 0.92],
      [0.18, 0.1, 0.86, 0.1],
      [0.18, 0.5, 0.78, 0.5],
    ],
  },
  G: {
    aspectRatio: 0.78,
    arcs: [{ cx: 0.53, cy: 0.5, rx: 0.4, ry: 0.41, startDeg: 25, endDeg: 320 }],
    segments: [
      [0.54, 0.54, 0.89, 0.54],
      [0.89, 0.54, 0.89, 0.88],
    ],
  },
  H: {
    aspectRatio: 0.76,
    segments: [
      [0.18, 0.08, 0.18, 0.92],
      [0.82, 0.08, 0.82, 0.92],
      [0.18, 0.49, 0.82, 0.49],
    ],
  },
  J: {
    aspectRatio: 0.64,
    segments: [[0.76, 0.08, 0.76, 0.68]],
    arcs: [{ cx: 0.44, cy: 0.68, rx: 0.32, ry: 0.23, startDeg: 0, endDeg: 175 }],
  },
  K: {
    aspectRatio: 0.76,
    segments: [
      [0.18, 0.08, 0.18, 0.92],
      [0.84, 0.08, 0.22, 0.54],
      [0.36, 0.44, 0.88, 0.92],
    ],
  },
  M: {
    aspectRatio: 0.88,
    segments: [
      [0.12, 0.92, 0.12, 0.08],
      [0.12, 0.08, 0.5, 0.78],
      [0.5, 0.78, 0.88, 0.08],
      [0.88, 0.08, 0.88, 0.92],
    ],
  },
  N: {
    aspectRatio: 0.76,
    segments: [
      [0.16, 0.92, 0.16, 0.08],
      [0.16, 0.08, 0.84, 0.92],
      [0.84, 0.92, 0.84, 0.08],
    ],
  },
  P: {
    aspectRatio: 0.72,
    segments: [
      [0.18, 0.1, 0.18, 0.92],
      [0.18, 0.1, 0.56, 0.1],
      [0.18, 0.54, 0.56, 0.54],
    ],
    arcs: [{ cx: 0.56, cy: 0.32, rx: 0.3, ry: 0.22, startDeg: -90, endDeg: 90 }],
  },
  Q: {
    aspectRatio: 0.8,
    arcs: [{ cx: 0.5, cy: 0.48, rx: 0.39, ry: 0.39, startDeg: 0, endDeg: 360 }],
    segments: [[0.56, 0.68, 0.9, 0.93]],
  },
  R: {
    aspectRatio: 0.76,
    segments: [
      [0.18, 0.1, 0.18, 0.92],
      [0.18, 0.1, 0.54, 0.1],
      [0.18, 0.52, 0.54, 0.52],
      [0.52, 0.52, 0.86, 0.92],
    ],
    arcs: [{ cx: 0.54, cy: 0.31, rx: 0.3, ry: 0.21, startDeg: -90, endDeg: 90 }],
  },
  S: {
    aspectRatio: 0.72,
    arcs: [
      { cx: 0.5, cy: 0.29, rx: 0.34, ry: 0.2, startDeg: 110, endDeg: 345 },
      { cx: 0.5, cy: 0.71, rx: 0.36, ry: 0.21, startDeg: -70, endDeg: 165 },
    ],
    segments: [[0.34, 0.46, 0.66, 0.54]],
  },
  T: {
    aspectRatio: 0.74,
    segments: [
      [0.1, 0.1, 0.9, 0.1],
      [0.5, 0.1, 0.5, 0.92],
    ],
  },
  V: {
    aspectRatio: 0.76,
    segments: [
      [0.12, 0.08, 0.5, 0.92],
      [0.88, 0.08, 0.5, 0.92],
    ],
  },
  W: {
    aspectRatio: 0.94,
    segments: [
      [0.08, 0.08, 0.28, 0.92],
      [0.28, 0.92, 0.5, 0.26],
      [0.5, 0.26, 0.72, 0.92],
      [0.72, 0.92, 0.92, 0.08],
    ],
  },
  X: {
    aspectRatio: 0.76,
    segments: [
      [0.14, 0.08, 0.86, 0.92],
      [0.86, 0.08, 0.14, 0.92],
    ],
  },
  Y: {
    aspectRatio: 0.74,
    segments: [
      [0.12, 0.08, 0.5, 0.52],
      [0.88, 0.08, 0.5, 0.52],
      [0.5, 0.52, 0.5, 0.92],
    ],
  },
  Z: {
    aspectRatio: 0.72,
    segments: [
      [0.14, 0.1, 0.86, 0.1],
      [0.86, 0.1, 0.14, 0.9],
      [0.14, 0.9, 0.86, 0.9],
    ],
  },
};

function distToSegmentSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return (px - x1) * (px - x1) + (py - y1) * (py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

function buildSegmentsFromSpec(spec: GlyphVectorSpec): Segment[] {
  const segs: Segment[] = [...(spec.segments || [])];
  for (const arc of spec.arcs || []) {
    const steps = 20;
    const radStart = (arc.startDeg * Math.PI) / 180;
    const radEnd = (arc.endDeg * Math.PI) / 180;
    for (let i = 0; i < steps; i++) {
      const a0 = radStart + ((radEnd - radStart) * i) / steps;
      const a1 = radStart + ((radEnd - radStart) * (i + 1)) / steps;
      segs.push([
        arc.cx + Math.cos(a0) * arc.rx,
        arc.cy + Math.sin(a0) * arc.ry,
        arc.cx + Math.cos(a1) * arc.rx,
        arc.cy + Math.sin(a1) * arc.ry,
      ]);
    }
  }
  return segs;
}

function rasterizeSpecToTemplate(char: string, spec: GlyphVectorSpec): GlyphTemplate {
  const raw = new Uint8Array(TEMPLATE_SIZE);
  const segs = buildSegmentsFromSpec(spec);
  const halfStroke = (spec.strokeWidth ?? 0.175) / 2;
  const radiusSq = halfStroke * halfStroke;

  // Rasterize lên lưới thô rồi chuẩn hóa khít khung bao 24x32 giống đầu ra scanline SVG
  let minX = TEMPLATE_WIDTH;
  let maxX = -1;
  let minY = TEMPLATE_HEIGHT;
  let maxY = -1;

  for (let y = 0; y < TEMPLATE_HEIGHT; y++) {
    const ny = (y + 0.5) / TEMPLATE_HEIGHT;
    for (let x = 0; x < TEMPLATE_WIDTH; x++) {
      const nx = (x + 0.5) / TEMPLATE_WIDTH;
      let hit = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (distToSegmentSq(nx, ny, s[0], s[1], s[2], s[3]) <= radiusSq) {
          hit = true;
          break;
        }
      }
      if (hit) {
        raw[y * TEMPLATE_WIDTH + x] = 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Co giãn khít vào 24x32 để trùng chuẩn hóa tọa độ với mặt chữ SVG
  const bitmap = new Uint8Array(TEMPLATE_SIZE);
  const bw = Math.max(1, maxX - minX + 1);
  const bh = Math.max(1, maxY - minY + 1);
  let fg = 0;

  for (let y = 0; y < TEMPLATE_HEIGHT; y++) {
    const sy = Math.min(maxY, minY + Math.floor((y / TEMPLATE_HEIGHT) * bh));
    for (let x = 0; x < TEMPLATE_WIDTH; x++) {
      const sx = Math.min(maxX, minX + Math.floor((x / TEMPLATE_WIDTH) * bw));
      const v = raw[sy * TEMPLATE_WIDTH + sx];
      bitmap[y * TEMPLATE_WIDTH + x] = v;
      if (v) fg++;
    }
  }

  return {
    char,
    bitmap,
    aspectRatio: spec.aspectRatio,
    foregroundPixels: fg,
  };
}

let cachedTemplates: GlyphTemplate[] | null = null;

export function getGdtSvgTemplates(): GlyphTemplate[] {
  if (!cachedTemplates) {
    cachedTemplates = GDT_SVG_CHARSET.split('').map((ch) =>
      rasterizeSpecToTemplate(ch, GLYPH_SPECS[ch]),
    );
  }
  return cachedTemplates;
}
