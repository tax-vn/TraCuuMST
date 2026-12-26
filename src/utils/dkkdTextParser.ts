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
 * Bookmarklet Quét Tự Động nhiều trang (Trang 1 → N):
 * Kéo lên thanh dấu trang hoặc dán vào Console khi đang mở bocaodientu.dkkd.gov.vn (đã đăng nhập)
 * để tự động duyệt liền mạch Trang 1 → N bằng phiên trình duyệt hiện tại và sao chép toàn bộ JSON vào Clipboard.
 */
export const DKKD_BOOKMARKLET_CODE =
  "javascript:(async function(){var maxP=parseInt(prompt('Quét tự động từ Trang 1 đến Trang mấy? (1-10)','5')||'1',10);if(!maxP||maxP<1)maxP=1;if(maxP>10)maxP=10;var tip=document.createElement('div');tip.style.cssText='position:fixed;top:14px;right:14px;z-index:999999;background:#0f172a;color:#fff;padding:10px 14px;border-radius:8px;font:600 13px/1.4 sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.28)';document.body.appendChild(tip);function setTip(t){tip.textContent='TraCuuMST Pro: '+t;}function detectTab(doc){var el=doc.querySelector('.active,.selected,a[class*=active],li.active a');var tl=(el&&el.textContent||'').toUpperCase();if(tl.indexOf('VI PH')>=0||tl.indexOf('THU H')>=0)return'VI_PHAM_THU_HOI';if(tl.indexOf('GIẢI TH')>=0||tl.indexOf('GIAI TH')>=0)return'GIAI_THE';if(tl.indexOf('THÔNG BÁO THAY')>=0)return'THONG_BAO_THAY_DOI';if(tl.indexOf('THAY ĐỔI')>=0)return'DANG_KY_THAY_DOI';if(tl.indexOf('HTX')>=0)return'HTX_TO_HOP_TAC';if(tl.indexOf('KHÁC')>=0)return'LOAI_KHAC';return'DANG_KY_MOI';}var activeTab=detectTab(document),out=[],seen=new Set(),needLogin=false,pagesDone=0;function parseDoc(doc,pNum){var added=0;Array.from(doc.querySelectorAll('tr')).forEach(function(tr){var t=(tr.textContent||'').replace(/\\s+/g,' ').trim();var ec=tr.querySelector('.enterprise_code');var m=/(?:M[ÃA]\\s*S[ỐO]\\s*DN|MSDN)\\s*[:\\-]?\\s*(\\d{10}(?:\\s*-\\s*\\d{3})?)/i.exec(t)||(ec&&/(\\d{10}(?:\\s*-\\s*\\d{3})?)/.exec(ec.textContent||''));if(!m)return;var mst=m[1].replace(/\\s+/g,'');var tds=Array.from(tr.querySelectorAll('td')).map(function(td){return(td.textContent||'').replace(/\\s+/g,' ').trim();});var dtM=/\\d{1,2}\\/\\d{1,2}\\/\\d{4}(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*(?:SA|CH|AM|PM))?)?/i.exec(t);var thoiGian=dtM?dtM[0]:'';var en=tr.querySelector('.enterprise_name');var ci=tds.findIndex(function(x){return /M[ÃA]\\s*S[ỐO]\\s*DN/i.test(x);});var name=en?(en.textContent||'').replace(/\\s+/g,' ').trim():(ci>=0?tds[ci]:tds[1]||'').replace(/M[ÃA]\\s*S[ỐO]\\s*DN.*/i,'').trim();var diaDiem=ci>=0&&tds[ci+1]?tds[ci+1]:'';var loai=ci>=0&&tds[ci+2]&&!/^xem$/i.test(tds[ci+2])?tds[ci+2]:'';var a=tr.querySelector('a[href*=\"Download\"],a[href*=\"Pdf\"],a[href*=\"View\"],td:last-child a');var href=a&&a.getAttribute('href')||'';var detailUrl=href&&!/^javascript|^#/i.test(href)?new URL(href,location.href).toString():'';var k=mst+'|'+thoiGian;if(seen.has(k))return;seen.add(k);out.push({thoiGian:thoiGian,tenDoanhNghiep:name,mst:mst,diaDiem:diaDiem,loaiThongBao:loai,tabId:activeTab,pageNumber:pNum,detailUrl:detailUrl});added++;});return added;}var curDoc=document,curUrl=location.href;setTip('Đang đọc Trang 1/'+maxP+'...');if(parseDoc(curDoc,1)>0)pagesDone=1;for(var p=2;p<=maxP;p++){var links=Array.from(curDoc.querySelectorAll('a[href*=\"__doPostBack\"]'));var target=links.find(function(a){var h=a.getAttribute('href')||'';return h.indexOf(\"'Page$\"+p+\"'\")>=0||h.indexOf('\"Page$'+p+'\"')>=0;});if(!target)break;var pm=/__doPostBack\\s*\\(\\s*['\"]([^'\"]+)['\"]\\s*,\\s*['\"]([^'\"]*)['\"]\\s*\\)/i.exec(target.getAttribute('href')||'');if(!pm)break;setTip('Đang tự động chuyển sang Trang '+p+'/'+maxP+' ('+out.length+' DN)...');var form=curDoc.querySelector('form');var action=form&&form.getAttribute('action')?new URL(form.getAttribute('action'),curUrl).toString():curUrl;var fd=new URLSearchParams();Array.from(curDoc.querySelectorAll('input')).forEach(function(inp){var tp=(inp.type||'text').toLowerCase();if((tp==='hidden'||tp==='text')&&inp.name)fd.set(inp.name,inp.value||'');});fd.set('__EVENTTARGET',pm[1]);fd.set('__EVENTARGUMENT',pm[2]);try{var resp=await fetch(action,{method:'POST',credentials:'include',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:fd.toString()});var html=await resp.text();if(/goLogin=1|cần đăng nhập tài khoản/i.test(html)){needLogin=true;break;}curDoc=new DOMParser().parseFromString(html,'text/html');curUrl=resp.url||action;var n=parseDoc(curDoc,p);if(n===0)break;pagesDone=p;await new Promise(function(r){setTimeout(r,350);});}catch(e){break;}}tip.remove();var json=JSON.stringify(out,null,2);var msg='Đã gom '+out.length+' bố cáo ('+pagesDone+' trang)!'+(needLogin?' Lưu ý: Cổng ĐKKD yêu cầu đăng nhập tài khoản trên trình duyệt để đọc từ Trang 2 trở đi.':' Hãy dán vào TraCuuMST Pro.');if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(function(){alert(msg);}).catch(function(){prompt(msg,json);});}else{prompt(msg,json);}})();";


