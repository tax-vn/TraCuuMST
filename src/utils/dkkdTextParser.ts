import {
  DKKD_TAB_MAP,
  type DkkdAnnouncementRaw,
  type DkkdTabId,
} from '../types';

const MST_LABEL_REGEX =
  /(?:M[ÃA]\s*S[ỐO]\s*DN|M[ÃA]\s*S[ỐO]\s*DOANH\s*NGHI[ỆE]P|MSDN|MST)\s*[:\-]?\s*(\d{10}(?:\s*-\s*\d{3})?)/i;

const DATE_TIME_REGEX =
  /\b\d{1,2}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:SA|CH|AM|PM))?)?/i;

const PROVINCE_REGEX =
  /(?:Thành\s*phố|TP\.?|Tỉnh)\s+[^\t\r\n]{2,55}/i;

function normalizeMstDigits(raw: string): string {
  const cleaned = String(raw || '').replace(/[^\d-]/g, '');
  const digits = cleaned.replace(/-/g, '');
  if (digits.length === 13) {
    return `${digits.slice(0, 10)}-${digits.slice(10)}`;
  }
  if (digits.length === 10) {
    return digits;
  }
  return cleaned;
}

function normalizeTabId(raw: unknown, fallback: DkkdTabId): DkkdTabId {
  const key = String(raw || '').trim().toUpperCase() as DkkdTabId;
  if (key in DKKD_TAB_MAP) return key;
  return fallback;
}

function inferDefaultNotice(tabId: DkkdTabId): string {
  return DKKD_TAB_MAP[tabId]?.shortLabel || 'Bố cáo ĐKKD';
}

function parseJsonPayload(text: string, fallbackTab: DkkdTabId): DkkdAnnouncementRaw[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
        ? (parsed as { items: unknown[] }).items
        : null;
    if (!arr) return null;

    const results: DkkdAnnouncementRaw[] = [];
    const seen = new Set<string>();

    for (const entry of arr) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const rawMst = String(obj.mst || obj.businessCode || obj.msdn || '').trim();
      const mst = normalizeMstDigits(rawMst);
      if (!mst || (mst.replace(/-/g, '').length !== 10 && mst.replace(/-/g, '').length !== 13)) {
        continue;
      }

      const tabId = normalizeTabId(obj.tabId || obj.tab, fallbackTab);
      const thoiGian =
        String(obj.thoiGian || obj.time || obj.date || '').trim() ||
        new Date().toLocaleDateString('vi-VN');
      const key = `${mst}|${tabId}|${thoiGian}`;
      if (seen.has(key)) continue;
      seen.add(key);

      results.push({
        thoiGian,
        tenDoanhNghiep:
          String(obj.tenDoanhNghiep || obj.companyName || obj.name || '').trim() ||
          `Doanh nghiệp ${mst}`,
        mst,
        diaDiem: String(obj.diaDiem || obj.province || obj.location || '').trim(),
        loaiThongBao:
          String(obj.loaiThongBao || obj.announcementType || '').trim() ||
          inferDefaultNotice(tabId),
        tabId,
        detailUrl: String(obj.detailUrl || obj.url || '').trim(),
        pdfPostbackTarget: obj.pdfPostbackTarget ? String(obj.pdfPostbackTarget) : undefined,
        pdfPostbackArg: obj.pdfPostbackArg ? String(obj.pdfPostbackArg) : undefined,
        pdfInputName: obj.pdfInputName ? String(obj.pdfInputName) : undefined,
        extractedEmail: obj.email ? String(obj.email).trim() : undefined,
        extractedPhone: obj.phone || obj.soDienThoai ? String(obj.phone || obj.soDienThoai).trim() : undefined,
      });
    }

    return results;
  } catch {
    return null;
  }
}

function parseHtmlTablePayload(html: string, fallbackTab: DkkdTabId): DkkdAnnouncementRaw[] {
  if (typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rows = Array.from(doc.querySelectorAll('tr'));
  const results: DkkdAnnouncementRaw[] = [];
  const seen = new Set<string>();

  for (const tr of rows) {
    const rowText = (tr.textContent || '').replace(/\s+/g, ' ').trim();
    const mstMatch = MST_LABEL_REGEX.exec(rowText);
    if (!mstMatch) continue;

    const mst = normalizeMstDigits(mstMatch[1]);
    if (!mst || (mst.replace(/-/g, '').length !== 10 && mst.replace(/-/g, '').length !== 13)) {
      continue;
    }

    const cells = Array.from(tr.querySelectorAll('td'));
    if (cells.length < 2) continue;

    const cellTexts = cells.map((td) => (td.textContent || '').replace(/\s+/g, ' ').trim());

    let thoiGian = '';
    for (const ct of cellTexts) {
      const m = DATE_TIME_REGEX.exec(ct);
      if (m) {
        thoiGian = m[0].trim();
        break;
      }
    }

    const compIdx = cellTexts.findIndex((ct) => MST_LABEL_REGEX.test(ct));
    const compText = compIdx >= 0 ? cellTexts[compIdx] : cellTexts[1] || '';
    const tenDoanhNghiep = compText
      .replace(
        /(?:M[ÃA]\s*S[ỐO]\s*DN|M[ÃA]\s*S[ỐO]\s*DOANH\s*NGHI[ỆE]P|MSDN|MST)\s*[:\-]?\s*\d{10}(?:\s*-\s*\d{3})?.*/i,
        '',
      )
      .replace(/\s+/g, ' ')
      .trim();

    const diaDiem =
      (compIdx >= 0 && cellTexts[compIdx + 1]) ||
      cellTexts.find((ct) => PROVINCE_REGEX.test(ct)) ||
      '';

    const rawNotice = (compIdx >= 0 && cellTexts[compIdx + 2]) || '';
    const loaiThongBao =
      rawNotice && !/^xem$/i.test(rawNotice) ? rawNotice : inferDefaultNotice(fallbackTab);

    let detailUrl = '';
    let pdfPostbackTarget: string | undefined;
    let pdfPostbackArg: string | undefined;
    let pdfInputName: string | undefined;

    const links = Array.from(tr.querySelectorAll('a'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const onclick = a.getAttribute('onclick') || '';
      const pbM =
        /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(
          `${href} ${onclick}`,
        );
      if (pbM) {
        pdfPostbackTarget = pbM[1];
        pdfPostbackArg = pbM[2] || '';
        break;
      }
      if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
        try {
          detailUrl = new URL(
            href,
            'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
          ).toString();
          break;
        } catch {
          // ignore
        }
      }
    }

    if (!detailUrl && !pdfPostbackTarget) {
      const btn = tr.querySelector('input[type="image"], input[type="submit"], input[type="button"]');
      const btnName = btn?.getAttribute('name');
      if (btnName) pdfInputName = btnName;
    }

    const resolvedTime = thoiGian || new Date().toLocaleDateString('vi-VN');
    const key = `${mst}|${fallbackTab}|${resolvedTime}`;
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      thoiGian: resolvedTime,
      tenDoanhNghiep: tenDoanhNghiep || `Doanh nghiệp ${mst}`,
      mst,
      diaDiem,
      loaiThongBao,
      tabId: fallbackTab,
      detailUrl,
      pdfPostbackTarget,
      pdfPostbackArg,
      pdfInputName,
    });
  }

  return results;
}

function parsePlainCopiedTable(text: string, fallbackTab: DkkdTabId): DkkdAnnouncementRaw[] {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const results: DkkdAnnouncementRaw[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mstMatch = MST_LABEL_REGEX.exec(line);
    if (!mstMatch) continue;

    const mst = normalizeMstDigits(mstMatch[1]);
    if (!mst || (mst.replace(/-/g, '').length !== 10 && mst.replace(/-/g, '').length !== 13)) {
      continue;
    }

    // Gom ngữ cảnh 2 dòng trước và 2 dòng sau (vì copy bảng trên web hay rớt xuống dòng giữa Tên DN và MÃ SỐ DN)
    const prev1 = lines[i - 1] || '';
    const prev2 = lines[i - 2] || '';
    const next1 = lines[i + 1] || '';
    const next2 = lines[i + 2] || '';

    // 1. Thời gian
    let thoiGian = '';
    for (const candidate of [line, prev1, prev2, next1]) {
      const m = DATE_TIME_REGEX.exec(candidate);
      if (m) {
        thoiGian = m[0].trim();
        break;
      }
    }

    // 2. Tên doanh nghiệp
    const beforeMst = line.slice(0, mstMatch.index).trim();
    let tenDoanhNghiep = '';
    if (beforeMst) {
      // Nếu cùng dòng tab-separated: [Thời gian]\t[Tên DN] MÃ SỐ DN: ...
      const parts = beforeMst.split('\t').map((p) => p.trim()).filter(Boolean);
      const lastNonDate = [...parts].reverse().find((p) => !DATE_TIME_REGEX.test(p) || p.length > 26);
      tenDoanhNghiep = (lastNonDate || beforeMst)
        .replace(DATE_TIME_REGEX, '')
        .replace(/\s+/g, ' ')
        .trim();
    }
    if (!tenDoanhNghiep && prev1 && !MST_LABEL_REGEX.test(prev1)) {
      const parts = prev1.split('\t').map((p) => p.trim()).filter(Boolean);
      const cand = [...parts].reverse().find((p) => !DATE_TIME_REGEX.test(p));
      if (cand && cand.length >= 4) {
        tenDoanhNghiep = cand;
      }
    }

    // 3. Địa điểm & Loại thông báo
    const afterMst = line.slice(mstMatch.index + mstMatch[0].length).trim();
    const afterCols = afterMst
      .split('\t')
      .map((p) => p.trim())
      .filter((p) => p && !/^xem$/i.test(p));

    let diaDiem = '';
    let loaiThongBao = '';

    if (afterCols.length >= 1) {
      diaDiem = afterCols[0];
    }
    if (afterCols.length >= 2) {
      loaiThongBao = afterCols[1];
    }

    if (!diaDiem) {
      for (const cand of [afterMst, next1, next2]) {
        const pm = PROVINCE_REGEX.exec(cand);
        if (pm) {
          diaDiem = pm[0].trim();
          break;
        }
      }
    }

    if (!loaiThongBao) {
      const noticeCandidates = [next1, next2]
        .filter((s) => s && !MST_LABEL_REGEX.test(s) && !DATE_TIME_REGEX.test(s))
        .flatMap((s) => s.split('\t').map((x) => x.trim()))
        .filter((s) => s && s !== diaDiem && !/^xem$/i.test(s) && s.length <= 60);
      loaiThongBao = noticeCandidates[0] || inferDefaultNotice(fallbackTab);
    }

    const resolvedTime = thoiGian || new Date().toLocaleDateString('vi-VN');
    const key = `${mst}|${fallbackTab}|${resolvedTime}`;
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      thoiGian: resolvedTime,
      tenDoanhNghiep: tenDoanhNghiep || `Doanh nghiệp ${mst}`,
      mst,
      diaDiem,
      loaiThongBao,
      tabId: fallbackTab,
      detailUrl: '',
    });
  }

  return results;
}

/**
 * Bộ tách đa định dạng cho chế độ Dự phòng ĐKKD:
 * - JSON từ Bookmarklet
 * - Mã nguồn HTML từ trang bocaodientu.dkkd.gov.vn
 * - Văn bản bôi đen Copy/Paste trực tiếp từ bảng trên trình duyệt
 */
export function parseDkkdFallbackInput(
  rawInput: string,
  fallbackTab: DkkdTabId,
): DkkdAnnouncementRaw[] {
  const text = String(rawInput || '').trim();
  if (!text) return [];

  // 1. Thử JSON từ Bookmarklet
  const jsonItems = parseJsonPayload(text, fallbackTab);
  if (jsonItems && jsonItems.length > 0) {
    return jsonItems;
  }

  // 2. Thử HTML bảng nếu có thẻ <tr / <td
  if (/<tr\b|<td\b|<table\b/i.test(text)) {
    const htmlItems = parseHtmlTablePayload(text, fallbackTab);
    if (htmlItems.length > 0) {
      return htmlItems;
    }
  }

  // 3. Tách văn bản bôi đen Copy/Paste từ bảng trình duyệt
  return parsePlainCopiedTable(text, fallbackTab);
}

/**
 * Bookmarklet 1 cú bấm: kéo lên thanh dấu trang hoặc dán vào Console khi đang mở bocaodientu.dkkd.gov.vn
 * để gom sạch toàn bộ các dòng trên TAB đang xem thành JSON sao chép vào Clipboard.
 */
export const DKKD_BOOKMARKLET_CODE =
  "javascript:(function(){var rows=Array.from(document.querySelectorAll('tr')),out=[],seen=new Set(),activeTab='DANG_KY_MOI';var tabEl=document.querySelector('.active,.selected,a[class*=active],li.active a');var tl=(tabEl&&tabEl.textContent||'').toUpperCase();if(tl.indexOf('VI PH')>=0||tl.indexOf('THU H')>=0)activeTab='VI_PHAM_THU_HOI';else if(tl.indexOf('GIẢI TH')>=0||tl.indexOf('GIAI TH')>=0)activeTab='GIAI_THE';else if(tl.indexOf('THÔNG BÁO THAY')>=0)activeTab='THONG_BAO_THAY_DOI';else if(tl.indexOf('THAY ĐỔI')>=0)activeTab='DANG_KY_THAY_DOI';else if(tl.indexOf('HTX')>=0)activeTab='HTX_TO_HOP_TAC';else if(tl.indexOf('KHÁC')>=0)activeTab='LOAI_KHAC';rows.forEach(function(tr){var t=(tr.innerText||'').replace(/\\s+/g,' ').trim();var m=/(?:M[ÃA]\\s*S[ỐO]\\s*DN|MSDN)\\s*[:\\-]?\\s*(\\d{10}(?:\\s*-\\s*\\d{3})?)/i.exec(t);if(!m)return;var mst=m[1].replace(/\\s+/g,'');var tds=Array.from(tr.querySelectorAll('td')).map(function(td){return(td.innerText||'').replace(/\\s+/g,' ').trim();});var dtM=/\\d{1,2}\\/\\d{1,2}\\/\\d{4}(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*(?:SA|CH|AM|PM))?)?/i.exec(t);var thoiGian=dtM?dtM[0]:'';var ci=tds.findIndex(function(x){return /M[ÃA]\\s*S[ỐO]\\s*DN/i.test(x);});var name=(ci>=0?tds[ci]:tds[1]||'').replace(/M[ÃA]\\s*S[ỐO]\\s*DN.*/i,'').trim();var diaDiem=ci>=0&&tds[ci+1]?tds[ci+1]:'';var loai=ci>=0&&tds[ci+2]&&!/^xem$/i.test(tds[ci+2])?tds[ci+2]:'';var a=tr.querySelector('a[href*=\"Download\"],a[href*=\"Pdf\"],a[href*=\"View\"],td:last-child a');var href=a&&a.getAttribute('href')||'';var detailUrl=href&&!/^javascript|^#/i.test(href)?new URL(href,location.href).toString():'';var k=mst+'|'+thoiGian;if(seen.has(k))return;seen.add(k);out.push({thoiGian:thoiGian,tenDoanhNghiep:name,mst:mst,diaDiem:diaDiem,loaiThongBao:loai,tabId:activeTab,detailUrl:detailUrl});});var json=JSON.stringify(out,null,2);if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(function(){alert('Đã sao chép '+out.length+' bố cáo ĐKKD! Hãy dán vào TraCuuMST Pro.');}).catch(function(){prompt('Sao chép JSON ('+out.length+' dòng):',json);});}else{prompt('Sao chép JSON ('+out.length+' dòng):',json);}})();";

/**
 * Tạo dữ liệu quét mẫu sát thực tế cho đủ 7 TAB ĐKKD (bao gồm cả mô phỏng SĐT & Email trích từ PDF
 * cho DN Đăng ký mới và DN Đang làm thủ tục thay đổi) dùng khi bật Demo hoặc chưa cập nhật Worker.
 */
export function generateSampleDkkdAnnouncements(tabs: DkkdTabId[]): DkkdAnnouncementRaw[] {
  const today = new Date();
  const dd = String(today.getDate()).padStart(2, '0');
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const yyyy = today.getFullYear();
  const dStr = `${dd}/${mm}/${yyyy}`;

  const catalog: Record<DkkdTabId, DkkdAnnouncementRaw[]> = {
    DANG_KY_MOI: [
      {
        thoiGian: `${dStr} 09:14:22 SA`,
        tenDoanhNghiep: 'CÔNG TY TNHH CÔNG NGHỆ VÀ THƯƠNG MẠI AN PHÁT VINA',
        mst: '0111620898',
        diaDiem: 'Thành phố Hà Nội',
        loaiThongBao: 'Đăng ký mới',
        tabId: 'DANG_KY_MOI',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
        extractedPhone: '0984 512 889',
        extractedEmail: 'ketoan@anphatvina.vn',
        extractedAddress: 'Số 28 Ngõ 102 Nguyễn Huy Tưởng, Phường Thanh Xuân Trung, Quận Thanh Xuân, Thành phố Hà Nội',
        extractedRepresentative: 'Nguyễn Hoàng Minh',
      },
      {
        thoiGian: `${dStr} 08:42:10 SA`,
        tenDoanhNghiep: 'CÔNG TY CỔ PHẦN VẬT LIỆU XANH HÒA BÌNH',
        mst: '0319694112',
        diaDiem: 'Thành phố Hồ Chí Minh',
        loaiThongBao: 'Đăng ký mới',
        tabId: 'DANG_KY_MOI',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
        extractedPhone: '0909 738 221',
        extractedEmail: 'lienhe@vatlieuxanhhb.com.vn',
        extractedAddress: '115 Đường Số 7, Khu phố 3, Phường An Phú, Thành phố Thủ Đức, Thành phố Hồ Chí Minh',
        extractedRepresentative: 'Trần Thị Thu Hà',
      },
    ],
    DANG_KY_THAY_DOI: [
      {
        thoiGian: `${dStr} 10:05:44 SA`,
        tenDoanhNghiep: 'CÔNG TY CỔ PHẦN FPT',
        mst: '0101248141',
        diaDiem: 'Thành phố Hà Nội',
        loaiThongBao: 'Đăng ký thay đổi',
        tabId: 'DANG_KY_THAY_DOI',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
        extractedPhone: '024 7300 7300',
        extractedEmail: 'ir.thaydoi@fpt.com.vn',
        extractedAddress: 'Số 10 Phố Phạm Văn Bạch, Phường Dịch Vọng, Quận Cầu Giấy, Thành phố Hà Nội',
        extractedRepresentative: 'Nguyễn Văn Khoa',
      },
      {
        thoiGian: `${dStr} 09:30:18 SA`,
        tenDoanhNghiep: 'CÔNG TY CỔ PHẦN SỮA VIỆT NAM',
        mst: '0300588569',
        diaDiem: 'Thành phố Hồ Chí Minh',
        loaiThongBao: 'Đăng ký thay đổi',
        tabId: 'DANG_KY_THAY_DOI',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
        extractedPhone: '028 5415 5555',
        extractedEmail: 'vinamilk.ketoan@vinamilk.com.vn',
        extractedAddress: 'Số 10 Tân Trào, Phường Tân Phú, Quận 7, Thành phố Hồ Chí Minh',
        extractedRepresentative: 'Mai Kiều Liên',
      },
    ],
    THONG_BAO_THAY_DOI: [
      {
        thoiGian: `${dStr} 10:21:09 SA`,
        tenDoanhNghiep: 'TẬP ĐOÀN VINGROUP - CÔNG TY CP',
        mst: '0101245486',
        diaDiem: 'Thành phố Hà Nội',
        loaiThongBao: 'Thông báo thay đổi nội dung ĐKDN',
        tabId: 'THONG_BAO_THAY_DOI',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
        extractedPhone: '024 3974 9999',
        extractedEmail: 'info.capnhat@vingroup.net',
        extractedAddress: 'Số 7 Đường Bằng Lăng 1, Khu đô thị sinh thái Vinhomes Riverside, Quận Long Biên, Thành phố Hà Nội',
        extractedRepresentative: 'Nguyễn Việt Quang',
      },
    ],
    VI_PHAM_THU_HOI: [
      {
        thoiGian: `${dStr} 11:12:03 SA`,
        tenDoanhNghiep: 'CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ ĐẠI PHÁT LỘC',
        mst: '0314567892',
        diaDiem: 'Thành phố Hồ Chí Minh',
        loaiThongBao: 'Thu hồi Giấy chứng nhận ĐKDN do cưỡng chế thuế',
        tabId: 'VI_PHAM_THU_HOI',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
      },
    ],
    GIAI_THE: [
      {
        thoiGian: `${dStr} 10:48:35 SA`,
        tenDoanhNghiep: 'CÔNG TY TNHH XÂY DỰNG VẬN TẢI MINH LONG',
        mst: '0106789012',
        diaDiem: 'Thành phố Hà Nội',
        loaiThongBao: 'Thông báo giải thể doanh nghiệp',
        tabId: 'GIAI_THE',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
      },
    ],
    LOAI_KHAC: [
      {
        thoiGian: `${dStr} 08:15:00 SA`,
        tenDoanhNghiep: 'CÔNG TY TNHH THIẾT BỊ Y TẾ PHÚ THỌ',
        mst: '2601089123',
        diaDiem: 'Tỉnh Phú Thọ',
        loaiThongBao: 'Thông báo sử dụng mẫu dấu / Loại khác',
        tabId: 'LOAI_KHAC',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
      },
    ],
    HTX_TO_HOP_TAC: [
      {
        thoiGian: `${dStr} 07:55:19 SA`,
        tenDoanhNghiep: 'HỢP TÁC XÃ NÔNG NGHIỆP SẠCH TUYÊN QUANG',
        mst: '5000881234',
        diaDiem: 'Tỉnh Tuyên Quang',
        loaiThongBao: 'Đăng ký mới Hợp tác xã',
        tabId: 'HTX_TO_HOP_TAC',
        detailUrl: 'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx',
      },
    ],
  };

  const out: DkkdAnnouncementRaw[] = [];
  for (const tab of tabs) {
    const items = catalog[tab];
    if (items) out.push(...items);
  }
  return out;
}
