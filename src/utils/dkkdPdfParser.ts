import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { DkkdPdfExtractResult, DkkdTabId } from '../types';
import { isValidContactEmail, isValidContactPhone } from './contactMasker';
import { auth } from '../services/firebase';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const IGNORED_EMAIL_DOMAINS = [
  'dkkd.gov.vn',
  'mpi.gov.vn',
  'dangkykinhdoanh.gov.vn',
  'gdt.gov.vn',
  'mof.gov.vn',
];

function normalizeMstFromPdf(raw: string): string {
  const cleaned = String(raw || '').replace(/[^\d-]/g, '');
  const digits = cleaned.replace(/-/g, '');
  if (digits.length === 13) return `${digits.slice(0, 10)}-${digits.slice(10)}`;
  if (digits.length === 10) return digits;
  return '';
}

function cleanPhoneCandidate(raw: string): string {
  const cut = String(raw || '')
    .split(/\b(?:Fax|Email|E-mail|Thư\s*điện\s*tử|Website|Web)\b/i)[0]
    .replace(/^[:\-\s]+/, '')
    .trim();

  const parts = cut.split(/[;/,|]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    // Trích chuỗi số điện thoại có định dạng VN (VD: 0984 512 889, 028.3822.1234, +84 909...)
    const m = /(?:\+?84|0)[\d.\-\s()]{7,18}/.exec(part);
    const candidate = (m ? m[0] : part).replace(/\s+/g, ' ').replace(/[.\-\s]+$/, '').trim();
    if (isValidContactPhone(candidate)) {
      const digits = candidate.replace(/\D/g, '');
      // Loại trừ số tổng đài hỗ trợ 1900/1800 nếu lỡ bắt nhầm phần chân trang ĐKKD
      if (digits.startsWith('1900') || digits.startsWith('1800')) continue;
      return candidate.slice(0, 40);
    }
  }
  return '';
}

function cleanEmailCandidate(raw: string): string {
  const cut = String(raw || '')
    .split(/\b(?:Website|Web|Fax|Điện\s*thoại)\b/i)[0]
    .replace(/^[:\-\s]+/, '')
    .trim();

  const matches = cut.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  for (const m of matches) {
    const email = m.toLowerCase().trim();
    if (IGNORED_EMAIL_DOMAINS.some((dom) => email.endsWith(dom))) continue;
    if (isValidContactEmail(email)) return email.slice(0, 160);
  }
  return '';
}

function inferTabFromPdfText(fullText: string): { tabId: DkkdTabId; loaiThongBao: string } {
  const norm = fullText
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();

  if (norm.includes('thu hoi') || norm.includes('vi pham')) {
    return { tabId: 'VI_PHAM_THU_HOI', loaiThongBao: 'Vi phạm / Thu hồi (PDF)' };
  }
  if (norm.includes('giai the')) {
    return { tabId: 'GIAI_THE', loaiThongBao: 'Giải thể (PDF)' };
  }
  if (norm.includes('thong bao thay doi')) {
    return { tabId: 'THONG_BAO_THAY_DOI', loaiThongBao: 'Thông báo thay đổi (PDF)' };
  }
  if (
    norm.includes('dang ky thay doi') ||
    norm.includes('thay doi noi dung') ||
    norm.includes('sau khi thay doi')
  ) {
    return { tabId: 'DANG_KY_THAY_DOI', loaiThongBao: 'Đăng ký thay đổi (PDF)' };
  }
  if (norm.includes('hop tac xa') || norm.includes('to hop tac')) {
    return { tabId: 'HTX_TO_HOP_TAC', loaiThongBao: 'HTX / Tổ hợp tác (PDF)' };
  }
  return { tabId: 'DANG_KY_MOI', loaiThongBao: 'Đăng ký mới (PDF)' };
}

/**
 * Tách thông tin chuẩn doanh nghiệp từ văn bản PDF Bố cáo ĐKKD.
 * Đặc biệt hỗ trợ cả Bố cáo Đăng ký mới lẫn Bố cáo Thay đổi (ưu tiên SĐT & Email ở phần "Sau khi thay đổi" / mới nhất).
 */
export function extractFieldsFromDkkdPdfText(rawText: string): DkkdPdfExtractResult {
  const normalizedText = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ');

  if (normalizedText.trim().length < 20) {
    return {
      ok: false,
      error: 'File PDF không chứa lớp văn bản đọc được (có thể là ảnh scan mờ hoặc file rỗng).',
    };
  }

  const { tabId, loaiThongBao } = inferTabFromPdfText(normalizedText);

  // 1. Mã số doanh nghiệp / MST (10 hoặc 13 chữ số)
  const mstPatterns = [
    /M[ãa]\s*s[ốo]\s*(?:doanh\s*nghi[ệe]p|thu[ếe]|DN|h[ợo]p\s*t[áa]c\s*x[ãa])\s*[:\-]?\s*(\d{10}(?:\s*-\s*\d{3})?)/i,
    /MSDN\s*[:\-]?\s*(\d{10}(?:\s*-\s*\d{3})?)/i,
    /\b(\d{10}(?:-\d{3})?)\b/,
  ];
  let mst = '';
  for (const re of mstPatterns) {
    const m = re.exec(normalizedText);
    if (m) {
      mst = normalizeMstFromPdf(m[1]);
      if (mst) break;
    }
  }

  // 2. Tên doanh nghiệp (ưu tiên tên viết bằng tiếng Việt)
  let tenDoanhNghiep = '';
  const nameMatch =
    /T[êe]n\s*(?:c[ôo]ng\s*ty\s*vi[ếe]t\s*b[ằa]ng\s*ti[ếe]ng\s*Vi[ệe]t|doanh\s*nghi[ệe]p|h[ợo]p\s*t[áa]c\s*x[ãa])\s*[:\-]?\s*([^\n]{5,240})/i.exec(
      normalizedText,
    );
  if (nameMatch) {
    tenDoanhNghiep = nameMatch[1].replace(/\s+/g, ' ').trim();
  }

  // 3. Phân đoạn ưu tiên cho Bố cáo Thay đổi: ưu tiên tìm SĐT & Email ở phần "Sau khi thay đổi" / "Nội dung thay đổi"
  const afterChangeSplit =
    /(?:n[ộo]i\s*dung\s*(?:đ[ăa]ng\s*k[ýy]\s*)?thay\s*đ[ổo]i|sau\s*khi\s*thay\s*đ[ổo]i|th[ôo]ng\s*tin\s*m[ớo]i|đ[ăa]ng\s*k[ýy]\s*thay\s*đ[ổo]i)/i.exec(
      normalizedText,
    );
  const priorityZones: string[] = [];
  if (afterChangeSplit && typeof afterChangeSplit.index === 'number') {
    priorityZones.push(normalizedText.slice(afterChangeSplit.index));
  }
  priorityZones.push(normalizedText);

  // 4. Số điện thoại (ưu tiên khớp nhãn "Điện thoại:" ở vùng sau thay đổi -> lấy giá trị mới nhất)
  let soDienThoai = '';
  const phoneLabelRegex =
    /(?:S[ốo]\s*)?(?:Đ|D)i[ệe]n\s*tho[ạa]i(?:\s*(?:tr[ụu]\s*s[ởo]|li[êe]n\s*h[ệe]))?\s*[:\-]?\s*([^\n]{6,80})/gi;

  for (const zone of priorityZones) {
    const foundInZone: string[] = [];
    let pm: RegExpExecArray | null;
    phoneLabelRegex.lastIndex = 0;
    while ((pm = phoneLabelRegex.exec(zone)) !== null) {
      const cleaned = cleanPhoneCandidate(pm[1]);
      if (cleaned) foundInZone.push(cleaned);
    }
    if (foundInZone.length > 0) {
      // Nếu là bố cáo thay đổi và xuất hiện 2 số (trước/sau) -> lấy số cuối cùng (mới nhất)
      soDienThoai =
        tabId === 'DANG_KY_THAY_DOI' || tabId === 'THONG_BAO_THAY_DOI'
          ? foundInZone[foundInZone.length - 1]
          : foundInZone[0];
      break;
    }
  }

  // 5. Email (ưu tiên khớp nhãn "Email:" / "Thư điện tử:" ở vùng sau thay đổi -> fallback tìm mọi email hợp lệ)
  let email = '';
  const emailLabelRegex =
    /(?:Email|E-mail|Th[ưư]\s*đi[ệe]n\s*t[ửu])\s*[:\-]?\s*([^\n]{5,120})/gi;

  for (const zone of priorityZones) {
    const foundEmails: string[] = [];
    let em: RegExpExecArray | null;
    emailLabelRegex.lastIndex = 0;
    while ((em = emailLabelRegex.exec(zone)) !== null) {
      const cleaned = cleanEmailCandidate(em[1]);
      if (cleaned) foundEmails.push(cleaned);
    }
    if (foundEmails.length > 0) {
      email =
        tabId === 'DANG_KY_THAY_DOI' || tabId === 'THONG_BAO_THAY_DOI'
          ? foundEmails[foundEmails.length - 1]
          : foundEmails[0];
      break;
    }
  }

  // Fallback quét toàn văn bản nếu Email nằm ở dòng dưới nhãn mà bị tách dòng
  if (!email) {
    for (const zone of priorityZones) {
      const cleaned = cleanEmailCandidate(zone);
      if (cleaned) {
        email = cleaned;
        break;
      }
    }
  }

  // 6. Địa chỉ trụ sở chính
  let diaChi = '';
  const addrMatch =
    /Đ[ịi]a\s*ch[ỉi]\s*tr[ụu]\s*s[ởo]\s*ch[íi]nh\s*[:\-]?\s*([\s\S]{8,300}?)(?=\n\s*(?:Đi[ệe]n\s*tho[ạa]i|Fax|Email|Th[ưư]\s*đi[ệe]n|Website|\d+\.)|\n\n|$)/i.exec(
      priorityZones[0],
    ) ||
    /Đ[ịi]a\s*ch[ỉi]\s*tr[ụu]\s*s[ởo]\s*ch[íi]nh\s*[:\-]?\s*([\s\S]{8,300}?)(?=\n\s*(?:Đi[ệe]n\s*tho[ạa]i|Fax|Email|Th[ưư]\s*đi[ệe]n|Website|\d+\.)|\n\n|$)/i.exec(
      normalizedText,
    );
  if (addrMatch) {
    diaChi = addrMatch[1].replace(/\s+/g, ' ').trim();
  }

  // 7. Người đại diện theo pháp luật
  let nguoiDaiDien = '';
  const repBlockMatch =
    /Ng[ưư][ờo]i\s*đ[ạa]i\s*di[ệe]n\s*theo\s*ph[áa]p\s*lu[ậa]t[\s\S]{0,180}?H[ọo]\s*v[àa]\s*t[êe]n\s*[:\-]?\s*([^\n]{3,90})/i.exec(
      normalizedText,
    ) ||
    /Ng[ưư][ờo]i\s*đ[ạa]i\s*di[ệe]n\s*theo\s*ph[áa]p\s*lu[ậa]t\s*[:\-]\s*([^\n]{3,90})/i.exec(
      normalizedText,
    );
  if (repBlockMatch) {
    nguoiDaiDien = repBlockMatch[1]
      .split(/\b(?:Giới\s*tính|Chức\s*danh|Sinh\s*ngày)\b/i)[0]
      .replace(/\s+/g, ' ')
      .trim();
  }

  return {
    ok: true,
    mst: mst || undefined,
    tenDoanhNghiep: tenDoanhNghiep || undefined,
    soDienThoai: soDienThoai || undefined,
    email: email || undefined,
    diaChi: diaChi || undefined,
    nguoiDaiDien: nguoiDaiDien || undefined,
    loaiThongBao,
    tabId,
    rawTextPreview: normalizedText.slice(0, 500),
  };
}

export interface DkkdPdfVisionOptions {
  baseUrl?: string;
  mst?: string;
  tabId?: DkkdTabId;
  signal?: AbortSignal;
}

/**
 * Chuyển 1–2 trang đầu của file PDF Bố cáo sang ảnh JPEG nén gọn (data URL) để gửi Vision AI đọc khi gặp PDF ảnh scan.
 */
export async function renderPdfPagesToJpegDataUrls(
  buffer: ArrayBuffer,
  maxPages = 2,
): Promise<string[]> {
  if (typeof document === 'undefined') return [];
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer.slice(0)),
      useSystemFonts: true,
    });
    const pdf = await loadingTask.promise;
    const pageLimit = Math.min(pdf.numPages, Math.max(1, Math.min(maxPages, 2)));
    const dataUrls: string[] = [];

    for (let pageNum = 1; pageNum <= pageLimit; pageNum++) {
      const page = await pdf.getPage(pageNum);
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const targetWidth = 1350;
        const scale = Math.min(Math.max(targetWidth / Math.max(baseViewport.width, 1), 1.15), 1.85);
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({
          canvasContext: ctx,
          viewport,
          canvas,
        }).promise;

        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        if (dataUrl && dataUrl.startsWith('data:image/jpeg;base64,')) {
          dataUrls.push(dataUrl);
        }
        canvas.width = 0;
        canvas.height = 0;
      } finally {
        page.cleanup();
      }
    }

    await loadingTask.destroy().catch(() => {});
    return dataUrls;
  } catch {
    return [];
  }
}

async function requestWorkerPdfVisionOcr(params: {
  baseUrl: string;
  images: string[];
  mst?: string;
  tabId?: DkkdTabId;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  provider?: string;
  model?: string;
  mst?: string;
  tenDoanhNghiep?: string;
  soDienThoai?: string;
  email?: string;
  diaChi?: string;
  nguoiDaiDien?: string;
  error?: string;
}> {
  const cleanBase = params.baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase || params.images.length === 0) {
    return { ok: false, error: 'Không có Worker hoặc ảnh PDF để đọc Vision AI.' };
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onParentAbort);
  const timer = setTimeout(() => controller.abort(), 28000);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    try {
      const token = await auth.currentUser?.getIdToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Bỏ qua nếu chưa đăng nhập
    }

    const res = await fetch(`${cleanBase}/api/dkkd-pdf-ocr`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        images: params.images.slice(0, 2),
        mst: params.mst || '',
        tabId: params.tabId || '',
      }),
      signal: controller.signal,
    });

    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return { ok: false, error: `Worker /api/dkkd-pdf-ocr không phản hồi JSON (HTTP ${res.status}).` };
    }

    const data = (await res.json()) as {
      ok?: boolean;
      provider?: string;
      model?: string;
      mst?: string;
      tenDoanhNghiep?: string;
      soDienThoai?: string;
      email?: string;
      diaChi?: string;
      nguoiDaiDien?: string;
      error?: string;
    };

    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `Vision AI OCR lỗi (HTTP ${res.status}).` };
    }

    // Kiểm duyệt chặt một lần nữa ở trình duyệt để loại trừ hoàn toàn email cục / tổng đài 1800/1900
    const validatedPhone = data.soDienThoai ? cleanPhoneCandidate(data.soDienThoai) : '';
    const validatedEmail = data.email ? cleanEmailCandidate(data.email) : '';
    const validatedMst = data.mst ? normalizeMstFromPdf(data.mst) : '';

    return {
      ok: true,
      provider: data.provider,
      model: data.model,
      mst: validatedMst || undefined,
      tenDoanhNghiep: data.tenDoanhNghiep?.trim() || undefined,
      soDienThoai: validatedPhone || undefined,
      email: validatedEmail || undefined,
      diaChi: data.diaChi?.trim() || undefined,
      nguoiDaiDien: data.nguoiDaiDien?.trim() || undefined,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      error: isTimeout
        ? 'Quá thời gian đọc PDF ảnh scan bằng Vision AI.'
        : 'Không thể kết nối tới endpoint /api/dkkd-pdf-ocr trên Worker.',
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Đọc toàn bộ văn bản giữ đúng cấu trúc dòng từ ArrayBuffer file PDF Bố cáo ĐKKD bằng PDF.js (Lớp 1 — 0 VNĐ).
 */
export async function parseDkkdPdfArrayBuffer(
  buffer: ArrayBuffer,
): Promise<DkkdPdfExtractResult> {
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer.slice(0)),
      useSystemFonts: true,
    });
    const pdf = await loadingTask.promise;
    const maxPages = Math.min(pdf.numPages, 4);
    const pageTexts: string[] = [];

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();

      // Nhóm các mảnh chữ theo tọa độ Y (tolerance 3px) để giữ chính xác từng dòng "Điện thoại: ..." / "Email: ..."
      const linesMap = new Map<number, Array<{ x: number; text: string }>>();
      for (const item of textContent.items) {
        if (!('str' in item) || !item.str) continue;
        const transform = item.transform as number[];
        const x = transform?.[4] ?? 0;
        const rawY = transform?.[5] ?? 0;
        const bucketY = Math.round(rawY / 3) * 3;
        const arr = linesMap.get(bucketY) || [];
        arr.push({ x, text: item.str });
        linesMap.set(bucketY, arr);
      }

      const sortedYs = Array.from(linesMap.keys()).sort((a, b) => b - a);
      const lines = sortedYs.map((y) => {
        const parts = (linesMap.get(y) || []).sort((a, b) => a.x - b.x);
        return parts.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim();
      });

      pageTexts.push(lines.filter(Boolean).join('\n'));
      page.cleanup();
    }

    await loadingTask.destroy().catch(() => {});
    const fullText = pageTexts.join('\n\n').trim();
    return extractFieldsFromDkkdPdfText(fullText);
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Không thể đọc nội dung file PDF Bố cáo: ${err.message}`
          : 'Không thể giải mã file PDF Bố cáo.',
    };
  }
}

/**
 * Bộ giải mã PDF Bố cáo 2 lớp:
 * - Lớp 1 (0 VNĐ): PDF.js đọc trực tiếp lớp chữ trên trình duyệt.
 * - Lớp 2 (Dự phòng ảnh scan): nếu PDF không có chữ hoặc thiếu cả SĐT & Email -> render ảnh trang PDF gửi Vision AI 3 tầng trên Worker.
 */
export async function parseDkkdPdfWithVisionFallback(
  buffer: ArrayBuffer,
  opts?: DkkdPdfVisionOptions,
): Promise<DkkdPdfExtractResult> {
  const textResult = await parseDkkdPdfArrayBuffer(buffer);
  const hasAnyContact = Boolean(textResult.soDienThoai || textResult.email);
  const isTextSparse = !textResult.ok || (textResult.rawTextPreview || '').trim().length < 180;

  // Nếu đọc trực tiếp đã ra đủ SĐT hoặc Email (và có đủ nội dung chữ) -> trả về ngay (0 VNĐ)
  if (textResult.ok && hasAnyContact) {
    return { ...textResult, usedOcrFallback: false };
  }

  const baseUrl = (opts?.baseUrl || '').trim();
  if (!baseUrl || opts?.signal?.aborted) {
    return textResult;
  }

  // Kích hoạt Lớp 2 (Vision AI 3 tầng) khi PDF là ảnh scan hoặc lớp chữ không tìm thấy SĐT/Email
  if (!textResult.ok || isTextSparse || !hasAnyContact) {
    const pageImages = await renderPdfPagesToJpegDataUrls(buffer, 2);
    if (pageImages.length === 0 || opts?.signal?.aborted) {
      return textResult;
    }

    const ocrRes = await requestWorkerPdfVisionOcr({
      baseUrl,
      images: pageImages,
      mst: textResult.mst || opts?.mst,
      tabId: textResult.tabId || opts?.tabId,
      signal: opts?.signal,
    });

    if (ocrRes.ok) {
      const mergedMst = textResult.mst || ocrRes.mst || opts?.mst;
      const mergedPhone = textResult.soDienThoai || ocrRes.soDienThoai;
      const mergedEmail = textResult.email || ocrRes.email;
      const mergedAddr = textResult.diaChi || ocrRes.diaChi;
      const mergedRep = textResult.nguoiDaiDien || ocrRes.nguoiDaiDien;
      const mergedName = textResult.tenDoanhNghiep || ocrRes.tenDoanhNghiep;

      return {
        ok: true,
        mst: mergedMst || undefined,
        tenDoanhNghiep: mergedName || undefined,
        soDienThoai: mergedPhone || undefined,
        email: mergedEmail || undefined,
        diaChi: mergedAddr || undefined,
        nguoiDaiDien: mergedRep || undefined,
        loaiThongBao: textResult.loaiThongBao,
        tabId: textResult.tabId || opts?.tabId,
        rawTextPreview: textResult.rawTextPreview,
        usedOcrFallback: true,
        ocrProvider: ocrRes.provider,
        ocrModel: ocrRes.model,
      };
    }

    // Nếu lớp 1 đã đọc được thông tin cơ bản (nhưng chưa có SĐT/Email) -> vẫn giữ kết quả lớp 1
    if (textResult.ok) {
      return textResult;
    }

    return {
      ok: false,
      error: ocrRes.error || textResult.error || 'Không thể đọc nội dung PDF (kể cả Vision AI).',
    };
  }

  return textResult;
}

/**
 * Đọc trực tiếp một đối tượng File (.pdf) do người dùng kéo-thả vào ứng dụng (hỗ trợ cả PDF ảnh scan qua Vision AI nếu có Worker).
 */
export async function parseDkkdPdfFile(
  file: File,
  opts?: DkkdPdfVisionOptions,
): Promise<DkkdPdfExtractResult> {
  const buf = await file.arrayBuffer();
  if (opts?.baseUrl) {
    return parseDkkdPdfWithVisionFallback(buf, opts);
  }
  return parseDkkdPdfArrayBuffer(buf);
}
