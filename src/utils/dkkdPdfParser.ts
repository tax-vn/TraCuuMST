import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { DkkdPdfExtractResult, DkkdTabId } from '../types';
import { isValidContactEmail, isValidContactPhone } from './contactMasker';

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

/**
 * Đọc toàn bộ văn bản giữ đúng cấu trúc dòng từ ArrayBuffer file PDF Bố cáo ĐKKD bằng PDF.js (100% chạy cục bộ trên trình duyệt).
 */
export async function parseDkkdPdfArrayBuffer(
  buffer: ArrayBuffer,
): Promise<DkkdPdfExtractResult> {
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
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
    }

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
 * Đọc trực tiếp một đối tượng File (.pdf) do người dùng kéo-thả vào ứng dụng.
 */
export async function parseDkkdPdfFile(file: File): Promise<DkkdPdfExtractResult> {
  const buf = await file.arrayBuffer();
  return parseDkkdPdfArrayBuffer(buf);
}
