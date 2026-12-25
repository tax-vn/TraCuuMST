/**
 * TraCuuMST Pro — Cloudflare Worker Backend Proxy
 * ES Module thuần chuẩn Web API (KHÔNG phụ thuộc thư viện Node.js).
 * Có thể sao chép trực tiếp vào Cloudflare Dashboard -> Workers -> Edit Code.
 *
 * Biến môi trường (Settings -> Variables & Secrets):
 * - GEMINI_API_KEY      : Khóa API Google AI Studio dùng gemini-2.5-flash giải CAPTCHA GDT
 * - ALLOWED_ORIGIN      : Tên miền Frontend GitHub Pages (VD: https://user.github.io), mặc định '*'
 * - CAPTCHA_SOLVER_URL  : (Tùy chọn - Ưu tiên 1) URL API giải CAPTCHA cục bộ (nhận POST { imageBase64 })
 */

const GDT_BASE = 'https://tracuunnt.gdt.gov.vn/tcnnt';
const VIETQR_BASE = 'https://api.vietqr.io/v2/business';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_CAPTCHA_ATTEMPTS = 3;

export default {
  async fetch(request, env) {
    const corsHeaders = buildCorsHeaders(request, env);

    // Xử lý CORS Preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method !== 'GET') {
      return jsonResponse(
        { ok: false, error: 'Chỉ hỗ trợ phương thức GET và OPTIONS.' },
        405,
        corsHeaders,
      );
    }

    // Route 1: Kiểm tra kết nối & cấu hình Worker
    if (pathname === '/api/health') {
      return jsonResponse(
        {
          ok: true,
          hasGeminiKey: Boolean(env?.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim()),
          hasCustomSolver: Boolean(
            env?.CAPTCHA_SOLVER_URL && String(env.CAPTCHA_SOLVER_URL).trim(),
          ),
          timestamp: new Date().toISOString(),
        },
        200,
        corsHeaders,
      );
    }

    // Route 2: Tra cứu Mã số thuế thống nhất
    if (pathname === '/api/tax-lookup') {
      return handleTaxLookup(url, env, corsHeaders);
    }

    return jsonResponse(
      {
        ok: false,
        error: 'Không tìm thấy endpoint. Hỗ trợ: GET /api/health và GET /api/tax-lookup',
      },
      404,
      corsHeaders,
    );
  },
};

/* ============================================================================
 * XỬ LÝ CORS & PHẢN HỒI JSON
 * ========================================================================== */

function buildCorsHeaders(request, env) {
  const configured = (env?.ALLOWED_ORIGIN || '*').trim();
  let allowOrigin = '*';

  if (configured && configured !== '*') {
    const reqOrigin = request.headers.get('Origin') || '';
    const allowedList = configured
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedList.length === 1) {
      allowOrigin = allowedList[0];
    } else if (reqOrigin && allowedList.includes(reqOrigin)) {
      allowOrigin = reqOrigin;
    } else {
      allowOrigin = allowedList[0] || '*';
    }
  }

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(payload, status, corsHeaders) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders,
    },
  });
}

/* ============================================================================
 * ĐIỀU PHỐI TRA CỨU (/api/tax-lookup)
 * ========================================================================== */

async function handleTaxLookup(url, env, corsHeaders) {
  const rawMst = (url.searchParams.get('mst') || '').trim();
  const cleanMst = normalizeMstInput(rawMst);

  if (!cleanMst) {
    return jsonResponse(
      { ok: false, error: 'Thiếu tham số mst hợp lệ.' },
      400,
      corsHeaders,
    );
  }

  const providerParam = (url.searchParams.get('provider') || 'hybrid').toLowerCase();
  const provider =
    providerParam === 'gdt' || providerParam === 'vietqr' || providerParam === 'hybrid'
      ? providerParam
      : 'hybrid';

  const digitsOnly = cleanMst.replace(/\D/g, '');
  const entityParam = (url.searchParams.get('entityType') || '').toLowerCase();
  const entityType =
    digitsOnly.length === 12 ? 'cn' : entityParam === 'cn' ? 'cn' : 'dn';

  const hasSolver = Boolean(
    (env?.CAPTCHA_SOLVER_URL && String(env.CAPTCHA_SOLVER_URL).trim()) ||
      (env?.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim()),
  );

  // Chế độ 3: Thuần VietQR (Nhanh, không cần CAPTCHA, luôn CHUA_XAC_THUC)
  if (provider === 'vietqr') {
    const vq = await lookupVietQR(cleanMst);
    return jsonResponse(vq, vq.ok ? 200 : 502, corsHeaders);
  }

  // Chế độ 2: Thuần GDT
  if (provider === 'gdt') {
    if (!hasSolver) {
      return jsonResponse(
        buildEmptyResult({
          ok: false,
          source: 'GDT',
          mst: cleanMst,
          mucDoRuiRo: 'CHUA_XAC_THUC',
          warning:
            'Worker chưa cấu hình GEMINI_API_KEY hoặc CAPTCHA_SOLVER_URL nên không thể giải CAPTCHA cổng Tổng cục Thuế.',
        }),
        503,
        corsHeaders,
      );
    }

    const gdt = await lookupGdt(cleanMst, entityType, env);
    const status = gdt.ok ? 200 : gdt.httpStatus || 502;
    delete gdt.httpStatus;
    return jsonResponse(gdt, status, corsHeaders);
  }

  // Chế độ 1: HYBRID (Mặc định — GDT lấy trạng thái chính thức + VietQR làm đầy địa chỉ/tên)
  if (!hasSolver) {
    // Dự phòng an toàn khi chưa cấu hình GEMINI_API_KEY
    const vq = await lookupVietQR(cleanMst);
    vq.warning =
      'Worker chưa cấu hình GEMINI_API_KEY để giải CAPTCHA GDT. Đã tạm dùng dữ liệu VietQR (Chưa xác thực trạng thái hoạt động thuế).';
    return jsonResponse(vq, vq.ok ? 200 : 502, corsHeaders);
  }

  const gdt = await lookupGdt(cleanMst, entityType, env);

  // Nếu GDT lỗi tạm thời / bảo trì hoặc không giải được CAPTCHA sau 3 lần thử
  if (!gdt.ok) {
    const gdtStatus = gdt.httpStatus || 502;
    delete gdt.httpStatus;

    // Nếu sai CAPTCHA (422), trả về 422 để hàng đợi Client chủ động thử lại
    if (gdtStatus === 422) {
      return jsonResponse(gdt, 422, corsHeaders);
    }

    // Nếu GDT bảo trì hoặc timeout, thử dự phòng bằng VietQR kèm cảnh báo rõ ràng
    if (entityType === 'dn') {
      const vq = await lookupVietQR(cleanMst);
      if (vq.ok && vq.found) {
        vq.warning = `Cổng GDT tạm gián đoạn (${gdt.warning || 'lỗi kết nối'}). Đã lấy tạm tên/địa chỉ từ VietQR — CHƯA xác thực trạng thái hoạt động thuế.`;
        vq.captchaAttempts = gdt.captchaAttempts || 0;
        return jsonResponse(vq, 200, corsHeaders);
      }
    }

    return jsonResponse(gdt, gdtStatus, corsHeaders);
  }

  // GDT tra thành công: nếu tìm thấy doanh nghiệp nhưng thiếu địa chỉ / tên quốc tế / tên viết tắt -> gọi bổ sung VietQR
  if (
    gdt.found &&
    entityType === 'dn' &&
    (!gdt.diaChi || !gdt.tenQuocTe || !gdt.tenVietTat)
  ) {
    try {
      const vq = await lookupVietQR(cleanMst);
      if (vq.ok && vq.found) {
        const merged = {
          ...gdt,
          source: 'HYBRID',
          tenChinhThuc: gdt.tenChinhThuc || vq.tenChinhThuc,
          tenQuocTe: gdt.tenQuocTe || vq.tenQuocTe,
          tenVietTat: gdt.tenVietTat || vq.tenVietTat,
          diaChi: gdt.diaChi || vq.diaChi,
          // Giữ nguyên 100% trạng thái rủi ro & cơ quan thuế từ GDT
          tinhTrangGoc: gdt.tinhTrangGoc,
          mucDoRuiRo: gdt.mucDoRuiRo,
          coQuanThue: gdt.coQuanThue,
        };
        delete merged.httpStatus;
        return jsonResponse(merged, 200, corsHeaders);
      }
    } catch {
      // Bỏ qua lỗi bổ sung VietQR, vẫn trả về nguyên vẹn kết quả GDT
    }
  }

  delete gdt.httpStatus;
  return jsonResponse(gdt, 200, corsHeaders);
}

/* ============================================================================
 * LUỒNG TRA CỨU TRỰC TIẾP TỔNG CỤC THUẾ (tracuunnt.gdt.gov.vn)
 * ========================================================================== */

async function lookupGdt(mst, entityType, env) {
  const pageName = entityType === 'cn' ? 'mstcn.jsp' : 'mstdn.jsp';
  const pageUrl = `${GDT_BASE}/${pageName}`;
  const captchaBaseUrl = `${GDT_BASE}/captcha.png`;

  // Bước 1: Mở phiên GET & trích xuất Cookie (JSESSIONID)
  let cookieHeader = '';
  try {
    const initRes = await fetchWithTimeout(
      pageUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
        },
      },
      10000,
    );

    if (!initRes.ok) {
      return {
        ...buildEmptyResult({
          ok: false,
          source: 'GDT',
          mst,
          mucDoRuiRo: 'CHUA_XAC_THUC',
          warning: `Cổng GDT phản hồi mã HTTP ${initRes.status}.`,
        }),
        httpStatus: initRes.status >= 500 ? 503 : 502,
      };
    }

    cookieHeader = extractCookieHeader(initRes.headers);
  } catch (err) {
    return {
      ...buildEmptyResult({
        ok: false,
        source: 'GDT',
        mst,
        mucDoRuiRo: 'CHUA_XAC_THUC',
        warning: `Không thể kết nối tới cổng Tổng cục Thuế (${err?.name === 'AbortError' ? 'quá thời gian 10 giây' : 'lỗi mạng'}).`,
      }),
      httpStatus: 504,
    };
  }

  let attempts = 0;
  let lastWarning = 'Không thể giải đúng mã xác nhận CAPTCHA sau 3 lần thử.';

  while (attempts < MAX_CAPTCHA_ATTEMPTS) {
    attempts += 1;

    // Bước 2: Tải ảnh CAPTCHA & chuyển Base64 chuẩn Web API
    let imageBase64 = '';
    let imageMimeType = 'image/png';
    try {
      const capRes = await fetchWithTimeout(
        `${captchaBaseUrl}?uid=${Date.now()}_${attempts}`,
        {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5',
            Referer: pageUrl,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
        },
        10000,
      );

      if (!capRes.ok) {
        lastWarning = `Không tải được ảnh CAPTCHA (HTTP ${capRes.status}).`;
        continue;
      }

      const newCookies = extractCookieHeader(capRes.headers);
      if (newCookies) {
        cookieHeader = mergeCookieStrings(cookieHeader, newCookies);
      }

      const contentType = (capRes.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        lastWarning = 'Cổng GDT trả về trang HTML thay vì ảnh CAPTCHA (có thể đang bảo trì hoặc chặn IP).';
        continue;
      }

      const buf = await capRes.arrayBuffer();
      if (!buf || buf.byteLength < 100) {
        lastWarning = 'Ảnh CAPTCHA nhận về bị rỗng.';
        continue;
      }

      imageMimeType = detectImageMimeType(buf, contentType);
      imageBase64 = arrayBufferToBase64(buf);
    } catch {
      lastWarning = 'Lỗi tải ảnh CAPTCHA từ cổng GDT.';
      continue;
    }

    // Bước 3: Giải CAPTCHA 2 tầng (Custom Solver -> Gemini Vision API)
    const solved = await solveCaptchaTwoTier(imageBase64, imageMimeType, env);
    const captchaCode = solved.code;
    if (!captchaCode || captchaCode.length !== 5) {
      lastWarning = solved.error
        ? `Lỗi giải CAPTCHA: ${solved.error}`
        : `Bộ giải CAPTCHA trả về "${captchaCode || '(rỗng)'}" không đủ 5 ký tự hợp lệ.`;
      continue;
    }

    // Bước 4: Gửi Form POST & Bóc HTML thuần
    try {
      const formBody = new URLSearchParams({
        cm: 'cm',
        mst: entityType === 'cn' ? (mst.replace(/\D/g, '').length === 12 ? '' : mst) : mst,
        fullname: '',
        address: '',
        cmt: entityType === 'cn' && mst.replace(/\D/g, '').length === 12 ? mst.replace(/\D/g, '') : '',
        captcha: captchaCode,
      });

      const postRes = await fetchWithTimeout(
        pageUrl,
        {
          method: 'POST',
          headers: {
            'User-Agent': BROWSER_UA,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Origin: 'https://tracuunnt.gdt.gov.vn',
            Referer: pageUrl,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          body: formBody.toString(),
        },
        10000,
      );

      if (!postRes.ok) {
        lastWarning = `Cổng GDT trả về lỗi HTTP ${postRes.status} khi gửi form.`;
        continue;
      }

      const html = await postRes.text();

      // Sai mã CAPTCHA -> thử lại ngay
      if (/Vui lòng nhập đúng mã xác nhận/i.test(html)) {
        lastWarning = `Sai mã CAPTCHA ở lần thử ${attempts} (AI đọc: "${captchaCode}").`;
        continue;
      }

      // Không tìm thấy kết quả
      if (/Không tìm thấy kết quả/i.test(html)) {
        return buildEmptyResult({
          ok: true,
          found: false,
          source: 'GDT',
          mst,
          mucDoRuiRo: 'KHONG_TIM_THAY',
          captchaAttempts: attempts,
          warning: '',
        });
      }

      // Bóc bảng table.ta_border không cần cheerio
      const parsed = parseGdtResultTable(html, mst);
      if (!parsed) {
        // Trường hợp trang trả về lỗi bất định nhưng không có bảng
        lastWarning = 'Không đọc được bảng kết quả từ phản hồi HTML của GDT.';
        continue;
      }

      // Bước 5: Bóc trang chi tiết an toàn (timeout ngắn 4 giây — Graceful Degradation)
      let diaChi = '';
      let nguoiDaiDien = '';
      if (parsed.detailId) {
        const detail = await fetchGdtDetailSafely(
          pageUrl,
          parsed.detailId,
          parsed.mst || mst,
          cookieHeader,
        );
        diaChi = detail.diaChi || '';
        nguoiDaiDien = detail.nguoiDaiDien || '';
      }

      const mucDoRuiRo = classifyGdtStatus(parsed.tinhTrangGoc);

      return {
        ok: true,
        found: true,
        source: 'GDT',
        mst: parsed.mst || mst,
        tenChinhThuc: parsed.tenChinhThuc,
        tenQuocTe: '',
        tenVietTat: '',
        diaChi,
        nguoiDaiDien,
        coQuanThue: parsed.coQuanThue,
        ngayThayDoiThongTin: parsed.ngayThayDoiThongTin,
        tinhTrangGoc: parsed.tinhTrangGoc,
        mucDoRuiRo,
        captchaAttempts: attempts,
        fetchedAt: new Date().toISOString(),
        warning: '',
      };
    } catch (err) {
      lastWarning = `Lỗi gửi yêu cầu tra cứu GDT (${err?.name === 'AbortError' ? 'timeout' : 'network'}).`;
    }
  }

  return {
    ...buildEmptyResult({
      ok: false,
      source: 'GDT',
      mst,
      mucDoRuiRo: 'CHUA_XAC_THUC',
      captchaAttempts: attempts,
      warning: lastWarning,
    }),
    httpStatus: 422,
  };
}

/* ============================================================================
 * BỘ GIẢI CAPTCHA 2 TẦNG (Custom Solver -> Gemini 2.5 Flash)
 * ========================================================================== */

async function solveCaptchaTwoTier(imageBase64, imageMimeType, env) {
  // Ưu tiên 1: Server giải CAPTCHA cục bộ (VD: FastAPI ddddocr)
  const customUrl = (env?.CAPTCHA_SOLVER_URL || '').trim();
  if (customUrl) {
    try {
      const res = await fetchWithTimeout(
        customUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64 }),
        },
        6000,
      );
      if (res.ok) {
        const contentType = res.headers.get('content-type') || '';
        let rawText = '';
        if (contentType.includes('application/json')) {
          const data = await res.json();
          rawText = String(
            data?.code ?? data?.text ?? data?.captcha ?? data?.result ?? '',
          );
        } else {
          rawText = await res.text();
        }
        const cleaned = sanitizeCaptchaCode(rawText);
        if (cleaned.length === 5) return { code: cleaned, error: '' };
      }
    } catch {
      // Dự phòng sang Gemini Vision nếu server cục bộ không phản hồi
    }
  }

  // Ưu tiên 2: Gemini Vision API (mặc định gemini-3.5-flash-lite, có thể đổi qua env.GEMINI_MODEL)
  const geminiKey = (env?.GEMINI_API_KEY || '').trim();
  if (!geminiKey) {
    return { code: '', error: 'Thiếu biến môi trường GEMINI_API_KEY trên Worker.' };
  }

  const geminiModel = (env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const geminiEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;

  try {
    const res = await fetchWithTimeout(
      `${geminiEndpoint}?key=${encodeURIComponent(geminiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: 'Read the exact 5 alphanumeric characters in this CAPTCHA image. Return ONLY the 5 characters in lowercase with no spaces, punctuation, or explanation.',
                },
                {
                  inlineData: {
                    mimeType: imageMimeType || 'image/png',
                    data: imageBase64,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            maxOutputTokens: 64,
          },
        }),
      },
      10000,
    );

    if (!res.ok) {
      let apiErr = `Gemini HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        const msg = errJson?.error?.message;
        if (msg) apiErr = `Gemini HTTP ${res.status}: ${msg}`;
      } catch {
        // Bỏ qua lỗi đọc body
      }
      return { code: '', error: apiErr };
    }

    const json = await res.json();
    const parts = json?.candidates?.[0]?.content?.parts || [];
    const candidateText = parts
      .filter((p) => !p?.thought && typeof p?.text === 'string')
      .map((p) => p.text)
      .join('');

    const cleaned = sanitizeCaptchaCode(candidateText);
    if (!cleaned) {
      const reason = json?.candidates?.[0]?.finishReason || 'UNKNOWN';
      return { code: '', error: `Gemini trả về rỗng (finishReason: ${reason}).` };
    }
    return { code: cleaned, error: '' };
  } catch (err) {
    return {
      code: '',
      error: `Không gọi được Gemini API (${err?.name === 'AbortError' ? 'timeout 10s' : 'lỗi mạng'}).`,
    };
  }
}

function detectImageMimeType(buffer, headerContentType) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'image/gif';
    }
  }
  if (headerContentType.includes('jpeg') || headerContentType.includes('jpg')) {
    return 'image/jpeg';
  }
  if (headerContentType.includes('gif')) {
    return 'image/gif';
  }
  return 'image/png';
}

function sanitizeCaptchaCode(raw) {
  return String(raw || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();
}

/* ============================================================================
 * BÓC HTML NHẸ KHÔNG CẦN CHEERIO & BÓC TRANG CHI TIẾT AN TOÀN
 * ========================================================================== */

function parseGdtResultTable(html, targetMst) {
  const tableMatch = html.match(
    /<table[^>]*class=["'][^"']*ta_border[^"']*["'][^>]*>([\s\S]*?)<\/table>/i,
  );
  if (!tableMatch) return null;

  const tableInner = tableMatch[1];
  const rowMatches = [...tableInner.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (rowMatches.length < 2) return null;

  const normalizedTarget = targetMst.replace(/\D/g, '');
  let fallbackRow = null;

  for (let i = 1; i < rowMatches.length; i++) {
    const rowHtml = rowMatches[i][1];
    // Bỏ qua dòng tiêu đề <th> hoặc dòng phân trang
    if (/<th[\s>]/i.test(rowHtml)) continue;

    const tdMatches = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)];
    if (tdMatches.length < 6) continue;

    const cells = tdMatches.map((m) => cleanHtmlText(m[1]));

    // Bảng GDT thường có 7 cột (cột 0 là STT) hoặc 6 cột (không có STT)
    const hasSttCol =
      cells.length >= 7 && /^\d{1,4}$/.test(cells[0]) && /\d{10}/.test(cells[1]);
    const offset = hasSttCol ? 1 : 0;

    if (cells.length < offset + 6) continue;

    const mstVal = cells[offset] || '';
    const tenChinhThuc = cells[offset + 1] || '';
    const coQuanThue = cells[offset + 2] || '';
    // cells[offset + 3] là Số CMT/CCCD
    const ngayThayDoiThongTin = cells[offset + 4] || '';
    const tinhTrangGoc = cells[offset + 5] || '';

    // Tìm tham số detail(...) trong thẻ <a> hoặc onclick của hàng
    const detailMatch = rowHtml.match(
      /detail\s*\(\s*['"]?([^'")\s,]+)['"]?\s*(?:,\s*['"]?([^'")\s]+)['"]?)?\)/i,
    );
    const detailId = detailMatch ? detailMatch[1] : '';

    const parsedRow = {
      mst: mstVal,
      tenChinhThuc,
      coQuanThue,
      ngayThayDoiThongTin,
      tinhTrangGoc,
      detailId,
    };

    if (!fallbackRow) fallbackRow = parsedRow;

    // Ưu tiên khớp chính xác MST tra cứu nếu bảng có nhiều dòng (chi nhánh / cá nhân)
    if (mstVal.replace(/\D/g, '') === normalizedTarget) {
      return parsedRow;
    }
  }

  return fallbackRow;
}

async function fetchGdtDetailSafely(pageUrl, detailId, mst, cookieHeader) {
  try {
    const body = new URLSearchParams({
      cm: 'detail',
      id: detailId || mst,
      mst: mst,
    });

    const res = await fetchWithTimeout(
      pageUrl,
      {
        method: 'POST',
        headers: {
          'User-Agent': BROWSER_UA,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          Origin: 'https://tracuunnt.gdt.gov.vn',
          Referer: pageUrl,
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
        body: body.toString(),
      },
      4000,
    );

    if (!res.ok) return { diaChi: '', nguoiDaiDien: '' };
    const html = await res.text();

    const diaChi = extractFieldFromDetailHtml(html, [
      'Địa chỉ trụ sở',
      'Địa chỉ nhận thông báo thuế',
      'Địa chỉ kinh doanh',
      'Địa chỉ',
    ]);
    const nguoiDaiDien = extractFieldFromDetailHtml(html, [
      'Người đại diện pháp luật',
      'Người đại diện',
      'Giám đốc',
      'Chủ doanh nghiệp',
    ]);

    return { diaChi, nguoiDaiDien };
  } catch {
    // Graceful Degradation: bỏ qua lỗi bước chi tiết
    return { diaChi: '', nguoiDaiDien: '' };
  }
}

function extractFieldFromDetailHtml(html, labels) {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(
      `<t[hd][^>]*>[^<]*${escaped}[^<]*<\\/t[hd]>\\s*<td[^>]*>([\\s\\S]*?)<\\/td>`,
      'i',
    );
    const match = html.match(regex);
    if (match && match[1]) {
      const value = cleanHtmlText(match[1]);
      if (value && value !== '-' && value !== '--') {
        return value;
      }
    }
  }
  return '';
}

/* ============================================================================
 * NGUỒN MIỄN PHÍ VIETQR BUSINESS API
 * ========================================================================== */

async function lookupVietQR(mst) {
  try {
    const res = await fetchWithTimeout(
      `${VIETQR_BASE}/${encodeURIComponent(mst)}`,
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json',
        },
      },
      8000,
    );

    if (!res.ok) {
      return buildEmptyResult({
        ok: false,
        source: 'VIETQR',
        mst,
        mucDoRuiRo: 'CHUA_XAC_THUC',
        warning: `VietQR API phản hồi lỗi HTTP ${res.status}.`,
      });
    }

    const json = await res.json();
    if (json?.code === '00' && json?.data) {
      const d = json.data;
      return {
        ok: true,
        found: true,
        source: 'VIETQR',
        mst: String(d.id || mst).trim(),
        tenChinhThuc: String(d.name || '').trim(),
        tenQuocTe: String(d.internationalName || '').trim(),
        tenVietTat: String(d.shortName || '').trim(),
        diaChi: String(d.address || '').trim(),
        nguoiDaiDien: '',
        coQuanThue: '',
        ngayThayDoiThongTin: '',
        tinhTrangGoc: '',
        // BẮT BUỘC CHUA_XAC_THUC — tuyệt đối không tự gắn nhãn HOAT_DONG từ VietQR
        mucDoRuiRo: 'CHUA_XAC_THUC',
        captchaAttempts: 0,
        fetchedAt: new Date().toISOString(),
        warning:
          'Dữ liệu từ VietQR chưa bao gồm trạng thái hoạt động thuế từ Tổng cục Thuế.',
      };
    }

    return buildEmptyResult({
      ok: true,
      found: false,
      source: 'VIETQR',
      mst,
      mucDoRuiRo: 'KHONG_TIM_THAY',
      warning: '',
    });
  } catch (err) {
    return buildEmptyResult({
      ok: false,
      source: 'VIETQR',
      mst,
      mucDoRuiRo: 'CHUA_XAC_THUC',
      warning: `Không thể gọi VietQR API (${err?.name === 'AbortError' ? 'quá thời gian 8 giây' : 'lỗi mạng'}).`,
    });
  }
}

/* ============================================================================
 * BỘ PHÂN LOẠI TRẠNG THÁI RỦI RO THUẾ (classifyGdtStatus)
 * ========================================================================== */

function classifyGdtStatus(tinhTrangGoc) {
  const norm = removeVietnameseTones(String(tinhTrangGoc || '')).toLowerCase().trim();
  if (!norm) return 'CHUA_XAC_THUC';

  // 1. RỦI RO CAO (Đỏ — Cảnh báo rủi ro hóa đơn đầu vào)
  const highRiskPatterns = [
    'khong hoat dong tai dia chi',
    'bo dia chi',
    'ngung hoat dong',
    'da dong mst',
    'cham dut hieu luc',
    'cuong che',
  ];
  if (highRiskPatterns.some((p) => norm.includes(p))) {
    return 'RUI_RO_CAO';
  }

  // 2. TẠM NGỪNG (Vàng)
  const suspendedPatterns = [
    'tam ngung',
    'tam nghi',
    'dang lam thu tuc',
    'chuyen co quan thue',
  ];
  if (suspendedPatterns.some((p) => norm.includes(p))) {
    return 'TAM_NGUNG';
  }

  // 3. ĐANG HOẠT ĐỘNG (Xanh lá) — kiểm tra phủ định chặt chẽ
  if (
    norm.includes('dang hoat dong') &&
    !norm.includes('khong hoat dong') &&
    !norm.includes('tam ngung') &&
    !norm.includes('ngung hoat dong')
  ) {
    return 'HOAT_DONG';
  }

  return 'CHUA_XAC_THUC';
}

/* ============================================================================
 * TIỆN ÍCH THUẦN WEB API (Cookie, Base64, Timeout, HTML Decode)
 * ========================================================================== */

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractCookieHeader(headers) {
  let rawCookies = [];
  if (typeof headers.getSetCookie === 'function') {
    rawCookies = headers.getSetCookie();
  } else {
    const combined = headers.get('set-cookie');
    if (combined) {
      // Tách an toàn không cắt nhầm dấu phẩy trong Expires=Wed, 21 Oct ...
      rawCookies = combined.split(/,(?=\s*[a-zA-Z0-9_-]+=)/);
    }
  }

  const pairs = [];
  for (const raw of rawCookies) {
    const firstPart = String(raw).split(';')[0].trim();
    if (firstPart && firstPart.includes('=')) {
      pairs.push(firstPart);
    }
  }
  return pairs.join('; ');
}

function mergeCookieStrings(existing, incoming) {
  const map = new Map();
  for (const str of [existing, incoming]) {
    if (!str) continue;
    for (const part of str.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) map.set(k, v);
      }
    }
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function cleanHtmlText(htmlFragment) {
  if (!htmlFragment) return '';
  const withoutTags = String(htmlFragment)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(text) {
  return String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function removeVietnameseTones(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function normalizeMstInput(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF\s]/g, '')
    .replace(/[^0-9-]/g, '');
  const digits = cleaned.replace(/-/g, '');
  if (digits.length === 13) {
    return `${digits.slice(0, 10)}-${digits.slice(10)}`;
  }
  return digits;
}

function buildEmptyResult(overrides) {
  return {
    ok: true,
    found: false,
    source: 'GDT',
    mst: '',
    tenChinhThuc: '',
    tenQuocTe: '',
    tenVietTat: '',
    diaChi: '',
    nguoiDaiDien: '',
    coQuanThue: '',
    ngayThayDoiThongTin: '',
    tinhTrangGoc: '',
    mucDoRuiRo: 'KHONG_TIM_THAY',
    captchaAttempts: 0,
    fetchedAt: new Date().toISOString(),
    warning: '',
    ...overrides,
  };
}
