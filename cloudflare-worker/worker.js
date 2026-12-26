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
const ESGOO_BASE = 'https://esgoo.net/api-mst';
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

    if (request.method !== 'GET' && request.method !== 'POST') {
      return jsonResponse(
        { ok: false, error: 'Chỉ hỗ trợ phương thức GET, POST và OPTIONS.' },
        405,
        corsHeaders,
      );
    }

    // Route 1: Kiểm tra kết nối & cấu hình Worker
    if (pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse(
        {
          ok: true,
          hasGeminiKey: collectGeminiApiKeys(env).length > 0,
          hasCustomSolver: Boolean(
            env?.CAPTCHA_SOLVER_URL && String(env.CAPTCHA_SOLVER_URL).trim(),
          ),
          supportsLocalSession: true,
          timestamp: new Date().toISOString(),
        },
        200,
        corsHeaders,
      );
    }

    // Route 2: Mở phiên GDT + trả về ảnh CAPTCHA cho trình duyệt tự giải cục bộ (không cần Gemini API)
    if (pathname === '/api/gdt-session' && request.method === 'GET') {
      return handleGdtSession(url, corsHeaders);
    }

    // Route 3: Gửi mã CAPTCHA đã giải cục bộ từ trình duyệt lên GDT và trả về kết quả
    if (pathname === '/api/gdt-submit' && request.method === 'POST') {
      return handleGdtSubmit(request, corsHeaders);
    }

    // Route 4: Tra cứu Mã số thuế thống nhất (giải CAPTCHA phía Worker / VietQR)
    if (pathname === '/api/tax-lookup' && request.method === 'GET') {
      return handleTaxLookup(url, env, corsHeaders);
    }

    // Route 5: Bổ sung Người đại diện pháp luật cho doanh nghiệp (CORS *)
    if (pathname === '/api/enrich-company' && request.method === 'GET') {
      return handleEnrichCompany(url, corsHeaders);
    }

    return jsonResponse(
      {
        ok: false,
        error:
          'Không tìm thấy endpoint. Hỗ trợ: GET /api/health, GET /api/gdt-session, POST /api/gdt-submit, GET /api/tax-lookup và GET /api/enrich-company',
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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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
    const status = vq.ok ? 200 : vq.httpStatus || 502;
    delete vq.httpStatus;
    return jsonResponse(vq, status, corsHeaders);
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

    // Nếu chạm giới hạn tốc độ Gemini (429) hoặc sai CAPTCHA (422) -> trả đúng mã để hàng đợi Client tự giãn cách
    if (gdtStatus === 429 || gdtStatus === 422) {
      return jsonResponse(gdt, gdtStatus, corsHeaders);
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
 * LUỒNG PHIÊN GIẢI CAPTCHA 100% CỤC BỘ TẠI TRÌNH DUYỆT (/api/gdt-session & /api/gdt-submit)
 * ========================================================================== */

async function fetchGdtCaptchaPayload(captchaUrl, pageUrl, cookieHeader, salt = 1) {
  const capJoin = captchaUrl.includes('?') ? '&' : '?';
  const capRes = await fetchWithTimeout(
    `${captchaUrl}${capJoin}uid=${Date.now()}_${salt}`,
    {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'image/svg+xml,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5',
        Referer: pageUrl,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
    },
    10000,
  );

  if (!capRes.ok) {
    const is429 = capRes.status === 429;
    const retryAfterSec = is429 ? parseRetryAfterSeconds('', capRes.headers.get('retry-after'), 30) : 0;
    return {
      ok: false,
      httpStatus: is429 ? 429 : capRes.status >= 500 ? 503 : 502,
      retryAfterSec,
      error: is429
        ? `Cổng GDT đang giới hạn tần suất (HTTP 429) khi tải CAPTCHA. Tạm nghỉ ${retryAfterSec} giây rồi thử lại.`
        : `Không tải được ảnh CAPTCHA từ GDT (HTTP ${capRes.status}).`,
      cookieHeader,
    };
  }

  let nextCookie = cookieHeader;
  const newCookies = extractCookieHeader(capRes.headers);
  if (newCookies) {
    nextCookie = mergeCookieStrings(nextCookie, newCookies);
  }

  const contentType = (capRes.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    return {
      ok: false,
      error: 'Cổng GDT trả về trang HTML thay vì ảnh CAPTCHA (có thể đang bảo trì hoặc chặn IP).',
      cookieHeader: nextCookie,
    };
  }

  const buf = await capRes.arrayBuffer();
  if (!buf || buf.byteLength < 60) {
    return {
      ok: false,
      error: 'Ảnh CAPTCHA nhận về bị rỗng.',
      cookieHeader: nextCookie,
    };
  }

  const imageMimeType = detectImageMimeType(buf, contentType);
  const imageBase64 = arrayBufferToBase64(buf);
  let rawSvg = '';
  if (imageMimeType === 'image/svg+xml') {
    rawSvg = new TextDecoder('utf-8').decode(new Uint8Array(buf));
  }

  return {
    ok: true,
    cookieHeader: nextCookie,
    imageMimeType,
    imageDataUrl: `data:${imageMimeType};base64,${imageBase64}`,
    rawSvg,
  };
}

async function handleGdtSession(url, corsHeaders) {
  const entityParam = (url.searchParams.get('entityType') || 'dn').toLowerCase();
  const entityType = entityParam === 'cn' ? 'cn' : 'dn';
  const pageName = entityType === 'cn' ? 'mstcn.jsp' : 'mstdn.jsp';
  const pageUrl = `${GDT_BASE}/${pageName}`;
  const captchaBaseUrl = `${GDT_BASE}/captcha.png`;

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
      const is429 = initRes.status === 429;
      const retryAfterSec = is429
        ? parseRetryAfterSeconds('', initRes.headers.get('retry-after'), 30)
        : 0;
      return jsonResponse(
        {
          ok: false,
          ...(is429 ? { retryAfterSec } : {}),
          error: is429
            ? `Cổng GDT đang giới hạn tần suất (HTTP 429). Tự động tạm nghỉ ${retryAfterSec} giây rồi thử lại.`
            : `Cổng GDT phản hồi mã HTTP ${initRes.status}.`,
        },
        is429 ? 429 : initRes.status >= 500 ? 503 : 502,
        corsHeaders,
      );
    }

    const cookieHeader = extractCookieHeader(initRes.headers);
    const initHtml = await initRes.text();
    if (/request rejected|the requested url was rejected/i.test(initHtml)) {
      return jsonResponse(
        {
          ok: false,
          error: 'Tường lửa cổng GDT đang từ chối IP máy chủ Cloudflare (WAF Request Rejected).',
        },
        503,
        corsHeaders,
      );
    }
    const formMeta = extractGdtFormMeta(initHtml, pageUrl, captchaBaseUrl);

    const cap = await fetchGdtCaptchaPayload(
      formMeta.captchaUrl,
      pageUrl,
      cookieHeader,
      1,
    );
    if (!cap.ok) {
      return jsonResponse(
        {
          ok: false,
          ...(cap.retryAfterSec ? { retryAfterSec: cap.retryAfterSec } : {}),
          error: cap.error,
        },
        cap.httpStatus || 502,
        corsHeaders,
      );
    }

    return jsonResponse(
      {
        ok: true,
        entityType,
        pageUrl,
        cookieHeader: cap.cookieHeader,
        formMeta,
        imageMimeType: cap.imageMimeType,
        imageDataUrl: cap.imageDataUrl,
        ...(cap.rawSvg ? { rawSvg: cap.rawSvg } : {}),
      },
      200,
      corsHeaders,
    );
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error: `Không thể kết nối tới cổng Tổng cục Thuế (${err?.name === 'AbortError' ? 'quá thời gian 10 giây' : 'lỗi mạng'}).`,
      },
      504,
      corsHeaders,
    );
  }
}

async function handleGdtSubmit(request, corsHeaders) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { ok: false, error: 'Nội dung JSON gửi lên /api/gdt-submit không hợp lệ.' },
      400,
      corsHeaders,
    );
  }

  const cleanMst = normalizeMstInput(body?.mst || '');
  if (!cleanMst) {
    return jsonResponse({ ok: false, error: 'Thiếu tham số mst hợp lệ.' }, 400, corsHeaders);
  }

  const digitsOnly = cleanMst.replace(/\D/g, '');
  const entityType =
    digitsOnly.length === 12
      ? 'cn'
      : String(body?.entityType || '').toLowerCase() === 'cn'
        ? 'cn'
        : 'dn';
  const providerParam = String(body?.provider || 'hybrid').toLowerCase();
  const provider = providerParam === 'gdt' ? 'gdt' : 'hybrid';
  const captchaCode = sanitizeCaptchaCode(body?.captchaCode || '');
  const cookieHeader = String(body?.cookieHeader || '');
  const attemptNum = Number(body?.attempt) || 1;

  const pageName = entityType === 'cn' ? 'mstcn.jsp' : 'mstdn.jsp';
  const pageUrl = `${GDT_BASE}/${pageName}`;
  const captchaBaseUrl = `${GDT_BASE}/captcha.png`;

  const formMeta = {
    actionUrl: pageUrl,
    captchaUrl: String(body?.formMeta?.captchaUrl || captchaBaseUrl),
    defaults:
      body?.formMeta?.defaults && typeof body.formMeta.defaults === 'object'
        ? body.formMeta.defaults
        : {},
    inputNames: Array.isArray(body?.formMeta?.inputNames)
      ? body.formMeta.inputNames
      : [],
  };

  if (!captchaCode || captchaCode.length < 4) {
    const fresh = await fetchGdtCaptchaPayload(
      formMeta.captchaUrl,
      pageUrl,
      cookieHeader,
      attemptNum + 1,
    );
    return jsonResponse(
      {
        ok: false,
        wrongCaptcha: true,
        warning: `Mã CAPTCHA giải cục bộ "${captchaCode || '(rỗng)'}" chưa đủ ký tự hợp lệ.`,
        cookieHeader: fresh.cookieHeader || cookieHeader,
        ...(fresh.ok
          ? {
              imageMimeType: fresh.imageMimeType,
              imageDataUrl: fresh.imageDataUrl,
              ...(fresh.rawSvg ? { rawSvg: fresh.rawSvg } : {}),
            }
          : {}),
      },
      200,
      corsHeaders,
    );
  }

  try {
    const formBody = buildGdtFormBody(formMeta, cleanMst, entityType, captchaCode);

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
      const is429 = postRes.status === 429;
      const retryAfterSec = is429
        ? parseRetryAfterSeconds('', postRes.headers.get('retry-after'), 30)
        : 0;
      return jsonResponse(
        {
          ...buildEmptyResult({
            ok: false,
            source: 'GDT',
            mst: cleanMst,
            mucDoRuiRo: 'CHUA_XAC_THUC',
            captchaAttempts: attemptNum,
            warning: is429
              ? `Cổng GDT đang giới hạn tần suất (HTTP 429) khi gửi form. Tự động tạm nghỉ ${retryAfterSec} giây rồi tra tiếp.`
              : `Cổng GDT trả về lỗi HTTP ${postRes.status} khi gửi form.`,
          }),
          ...(is429 ? { retryAfterSec } : {}),
        },
        is429 ? 429 : postRes.status >= 500 ? 503 : 502,
        corsHeaders,
      );
    }

    const html = await postRes.text();
    const decodedPlain = cleanHtmlText(html);
    const normPlain = removeVietnameseTones(decodedPlain).toLowerCase();

    // Sai mã CAPTCHA -> lấy ngay ảnh CAPTCHA mới trên cùng JSESSIONID trả về cho trình duyệt
    if (
      normPlain.includes('nhap dung ma xac nhan') ||
      normPlain.includes('ma xac nhan khong dung') ||
      normPlain.includes('sai ma xac nhan')
    ) {
      const wantRefresh = body?.fetchNextCaptcha !== false;
      const fresh = wantRefresh
        ? await fetchGdtCaptchaPayload(
            formMeta.captchaUrl,
            pageUrl,
            cookieHeader,
            attemptNum + 1,
          )
        : { ok: false, cookieHeader };
      if (fresh.httpStatus === 429) {
        return jsonResponse(
          {
            ...buildEmptyResult({
              ok: false,
              source: 'GDT',
              mst: cleanMst,
              mucDoRuiRo: 'CHUA_XAC_THUC',
              captchaAttempts: attemptNum,
              warning: fresh.error,
            }),
            retryAfterSec: fresh.retryAfterSec || 30,
          },
          429,
          corsHeaders,
        );
      }
      return jsonResponse(
        {
          ok: false,
          wrongCaptcha: true,
          warning: `Sai mã CAPTCHA ở lần thử cục bộ ${attemptNum} (OCR đọc: "${captchaCode}").`,
          cookieHeader: fresh.cookieHeader || cookieHeader,
          ...(fresh.ok
            ? {
                imageMimeType: fresh.imageMimeType,
                imageDataUrl: fresh.imageDataUrl,
                ...(fresh.rawSvg ? { rawSvg: fresh.rawSvg } : {}),
              }
            : {}),
        },
        200,
        corsHeaders,
      );
    }

    // Không tìm thấy kết quả
    if (
      normPlain.includes('khong tim thay ket qua') ||
      normPlain.includes('khong tim thay nguoi nop thue') ||
      normPlain.includes('khong co du lieu')
    ) {
      return jsonResponse(
        buildEmptyResult({
          ok: true,
          found: false,
          source: 'GDT',
          mst: cleanMst,
          mucDoRuiRo: 'KHONG_TIM_THAY',
          captchaAttempts: attemptNum,
          warning: '',
        }),
        200,
        corsHeaders,
      );
    }

    const parsed = parseGdtResultTable(html, cleanMst);
    if (!parsed) {
      const diag = extractGdtDiagnostic(html, formMeta.inputNames);
      const fresh = await fetchGdtCaptchaPayload(
        formMeta.captchaUrl,
        pageUrl,
        cookieHeader,
        attemptNum + 1,
      );
      return jsonResponse(
        {
          ok: false,
          wrongCaptcha: true,
          warning: `Không đọc được bảng kết quả từ phản hồi HTML của GDT (${diag}).`,
          cookieHeader: fresh.cookieHeader || cookieHeader,
          ...(fresh.ok
            ? {
                imageMimeType: fresh.imageMimeType,
                imageDataUrl: fresh.imageDataUrl,
                ...(fresh.rawSvg ? { rawSvg: fresh.rawSvg } : {}),
              }
            : {}),
        },
        200,
        corsHeaders,
      );
    }

    let diaChi = parsed.diaChi || '';
    let nguoiDaiDien = '';
    if (parsed.detailId || parsed.detailHref) {
      const detail = await fetchGdtDetailSafely(
        pageUrl,
        parsed.detailId,
        parsed.detailHref,
        parsed.mst || cleanMst,
        cookieHeader,
      );
      diaChi = diaChi || detail.diaChi || '';
      nguoiDaiDien = detail.nguoiDaiDien || '';
    }

    const mucDoRuiRo = classifyGdtStatus(parsed.tinhTrangGoc);
    let result = {
      ok: true,
      found: true,
      source: 'GDT',
      mst: parsed.mst || cleanMst,
      tenChinhThuc: parsed.tenChinhThuc,
      tenQuocTe: '',
      tenVietTat: '',
      diaChi,
      nguoiDaiDien,
      coQuanThue: parsed.coQuanThue,
      ngayThayDoiThongTin: parsed.ngayThayDoiThongTin,
      tinhTrangGoc: parsed.tinhTrangGoc,
      mucDoRuiRo,
      captchaAttempts: attemptNum,
      fetchedAt: new Date().toISOString(),
      warning: '',
    };

    // Chế độ HYBRID: chỉ bổ sung VietQR trên Worker khi trình duyệt không tự làm giàu bằng IP cục bộ
    if (
      !body?.skipWorkerVietqr &&
      provider === 'hybrid' &&
      entityType === 'dn' &&
      (!result.diaChi || !result.tenQuocTe || !result.tenVietTat)
    ) {
      try {
        const vq = await lookupVietQR(cleanMst);
        if (vq.ok && vq.found) {
          result = {
            ...result,
            source: 'HYBRID',
            tenChinhThuc: result.tenChinhThuc || vq.tenChinhThuc,
            tenQuocTe: result.tenQuocTe || vq.tenQuocTe,
            tenVietTat: result.tenVietTat || vq.tenVietTat,
            diaChi: result.diaChi || vq.diaChi,
            tinhTrangGoc: result.tinhTrangGoc,
            mucDoRuiRo: result.mucDoRuiRo,
            coQuanThue: result.coQuanThue,
          };
        }
      } catch {
        // Bỏ qua lỗi bổ sung VietQR
      }
    }

    return jsonResponse(result, 200, corsHeaders);
  } catch (err) {
    return jsonResponse(
      buildEmptyResult({
        ok: false,
        source: 'GDT',
        mst: cleanMst,
        mucDoRuiRo: 'CHUA_XAC_THUC',
        captchaAttempts: attemptNum,
        warning: `Lỗi gửi yêu cầu tra cứu GDT (${err?.name === 'AbortError' ? 'timeout' : 'network'}).`,
      }),
      504,
      corsHeaders,
    );
  }
}

/* ============================================================================
 * LUỒNG TRA CỨU TRỰC TIẾP TỔNG CỤC THUẾ (tracuunnt.gdt.gov.vn)
 * ========================================================================== */

async function lookupGdt(mst, entityType, env) {
  const pageName = entityType === 'cn' ? 'mstcn.jsp' : 'mstdn.jsp';
  const pageUrl = `${GDT_BASE}/${pageName}`;
  const captchaBaseUrl = `${GDT_BASE}/captcha.png`;

  // Bước 1: Mở phiên GET, trích xuất Cookie (JSESSIONID) & đọc cấu trúc <form> thực tế
  let cookieHeader = '';
  let formMeta = {
    actionUrl: pageUrl,
    captchaUrl: captchaBaseUrl,
    defaults: {},
    inputNames: [],
  };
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
      const is429 = initRes.status === 429;
      const retryAfterSec = is429
        ? parseRetryAfterSeconds('', initRes.headers.get('retry-after'), 30)
        : 0;
      return {
        ...buildEmptyResult({
          ok: false,
          source: 'GDT',
          mst,
          mucDoRuiRo: 'CHUA_XAC_THUC',
          warning: is429
            ? `Cổng GDT đang giới hạn tần suất (HTTP 429). Tự động tạm nghỉ ${retryAfterSec} giây rồi thử lại.`
            : `Cổng GDT phản hồi mã HTTP ${initRes.status}.`,
        }),
        ...(is429 ? { retryAfterSec } : {}),
        httpStatus: is429 ? 429 : initRes.status >= 500 ? 503 : 502,
      };
    }

    cookieHeader = extractCookieHeader(initRes.headers);
    const initHtml = await initRes.text();
    if (/request rejected|the requested url was rejected/i.test(initHtml)) {
      return {
        ...buildEmptyResult({
          ok: false,
          source: 'GDT',
          mst,
          mucDoRuiRo: 'CHUA_XAC_THUC',
          warning: 'Tường lửa cổng GDT đang từ chối IP máy chủ Cloudflare (WAF Request Rejected).',
        }),
        httpStatus: 503,
      };
    }
    formMeta = extractGdtFormMeta(initHtml, pageUrl, captchaBaseUrl);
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
      const capJoin = formMeta.captchaUrl.includes('?') ? '&' : '?';
      const capRes = await fetchWithTimeout(
        `${formMeta.captchaUrl}${capJoin}uid=${Date.now()}_${attempts}`,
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
        if (capRes.status === 429) {
          const retryAfterSec = parseRetryAfterSeconds('', capRes.headers.get('retry-after'), 30);
          return {
            ...buildEmptyResult({
              ok: false,
              source: 'GDT',
              mst,
              mucDoRuiRo: 'CHUA_XAC_THUC',
              captchaAttempts: attempts,
              warning: `Cổng GDT đang giới hạn tần suất (HTTP 429) khi tải CAPTCHA. Tạm nghỉ ${retryAfterSec} giây.`,
            }),
            retryAfterSec,
            httpStatus: 429,
          };
        }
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
    if (solved.rateLimited) {
      return {
        ...buildEmptyResult({
          ok: false,
          source: 'GDT',
          mst,
          mucDoRuiRo: 'CHUA_XAC_THUC',
          captchaAttempts: attempts,
          warning: solved.error,
        }),
        retryAfterSec: solved.retryAfterSec || 45,
        httpStatus: 429,
      };
    }

    const captchaCode = solved.code;
    if (!captchaCode || captchaCode.length !== 5) {
      lastWarning = solved.error
        ? `Lỗi giải CAPTCHA: ${solved.error}`
        : `Bộ giải CAPTCHA trả về "${captchaCode || '(rỗng)'}" không đủ 5 ký tự hợp lệ.`;
      continue;
    }

    // Bước 4: Gửi Form POST thẳng về pageUrl (tránh action lỗi gây 404 trên mstcn.jsp) & Bóc HTML thuần
    try {
      const formBody = buildGdtFormBody(formMeta, mst, entityType, captchaCode);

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
        if (postRes.status === 429) {
          const retryAfterSec = parseRetryAfterSeconds('', postRes.headers.get('retry-after'), 30);
          return {
            ...buildEmptyResult({
              ok: false,
              source: 'GDT',
              mst,
              mucDoRuiRo: 'CHUA_XAC_THUC',
              captchaAttempts: attempts,
              warning: `Cổng GDT đang giới hạn tần suất (HTTP 429) khi gửi form. Tự động tạm nghỉ ${retryAfterSec} giây rồi tra tiếp.`,
            }),
            retryAfterSec,
            httpStatus: 429,
          };
        }
        lastWarning = `Cổng GDT trả về lỗi HTTP ${postRes.status} khi gửi form.`;
        continue;
      }

      const html = await postRes.text();
      const decodedPlain = cleanHtmlText(html);
      const normPlain = removeVietnameseTones(decodedPlain).toLowerCase();

      // Sai mã CAPTCHA -> thử lại ngay
      if (
        normPlain.includes('nhap dung ma xac nhan') ||
        normPlain.includes('ma xac nhan khong dung') ||
        normPlain.includes('sai ma xac nhan')
      ) {
        lastWarning = `Sai mã CAPTCHA ở lần thử ${attempts} (AI đọc: "${captchaCode}").`;
        continue;
      }

      // Không tìm thấy kết quả
      if (
        normPlain.includes('khong tim thay ket qua') ||
        normPlain.includes('khong tim thay nguoi nop thue') ||
        normPlain.includes('khong co du lieu')
      ) {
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

      // Bóc bảng kết quả động (hỗ trợ cả mstdn.jsp lẫn mstcn.jsp với mọi số cột 4..9)
      const parsed = parseGdtResultTable(html, mst);
      if (!parsed) {
        const diag = extractGdtDiagnostic(html, formMeta.inputNames);
        lastWarning = `Không đọc được bảng kết quả từ phản hồi HTML của GDT (${diag}).`;
        continue;
      }

      // Bước 5: Bóc trang chi tiết an toàn (timeout ngắn 4 giây — Graceful Degradation)
      let diaChi = parsed.diaChi || '';
      let nguoiDaiDien = '';
      if (parsed.detailId || parsed.detailHref) {
        const detail = await fetchGdtDetailSafely(
          pageUrl,
          parsed.detailId,
          parsed.detailHref,
          parsed.mst || mst,
          cookieHeader,
        );
        diaChi = diaChi || detail.diaChi || '';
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

  // Ưu tiên 2: Gemini Vision API (hỗ trợ 1 hoặc nhiều key cách nhau dấu phẩy, hoặc GEMINI_API_KEY_2 / _3)
  const geminiKeys = collectGeminiApiKeys(env);
  if (geminiKeys.length === 0) {
    return { code: '', error: 'Thiếu biến môi trường GEMINI_API_KEY trên Worker.', rateLimited: false, retryAfterSec: 0 };
  }

  const geminiModel = (env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const geminiEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;

  let lastRateLimitError = '';
  let minRetryAfterSec = 0;

  for (let idx = 0; idx < geminiKeys.length; idx++) {
    const geminiKey = geminiKeys[idx];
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

      if (res.status === 429) {
        let rawMsg = '';
        try {
          const errJson = await res.json();
          rawMsg = String(errJson?.error?.message || '');
        } catch {
          // Bỏ qua lỗi đọc body
        }
        const retrySec = parseRetryAfterSeconds(rawMsg, res.headers.get('retry-after'));
        if (minRetryAfterSec === 0 || (retrySec > 0 && retrySec < minRetryAfterSec)) {
          minRetryAfterSec = retrySec;
        }
        lastRateLimitError = `Vượt giới hạn tốc độ Gemini Free Tier (15 lượt/phút). Vui lòng chờ khoảng ${retrySec} giây rồi thử lại.`;
        // Nếu còn key dự phòng -> tự chuyển sang key kế tiếp ngay
        if (idx < geminiKeys.length - 1) {
          continue;
        }
        return {
          code: '',
          error: lastRateLimitError,
          rateLimited: true,
          retryAfterSec: minRetryAfterSec || 45,
        };
      }

      if (!res.ok) {
        let apiErr = `Gemini HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          const msg = errJson?.error?.message;
          if (msg) apiErr = `Gemini HTTP ${res.status}: ${msg}`;
        } catch {
          // Bỏ qua lỗi đọc body
        }
        return { code: '', error: apiErr, rateLimited: false, retryAfterSec: 0 };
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
        return {
          code: '',
          error: `Gemini trả về rỗng (finishReason: ${reason}).`,
          rateLimited: false,
          retryAfterSec: 0,
        };
      }
      return { code: cleaned, error: '', rateLimited: false, retryAfterSec: 0 };
    } catch (err) {
      return {
        code: '',
        error: `Không gọi được Gemini API (${err?.name === 'AbortError' ? 'timeout 10s' : 'lỗi mạng'}).`,
        rateLimited: false,
        retryAfterSec: 0,
      };
    }
  }

  return {
    code: '',
    error: lastRateLimitError || 'Không gọi được Gemini API.',
    rateLimited: Boolean(lastRateLimitError),
    retryAfterSec: minRetryAfterSec || 45,
  };
}

function collectGeminiApiKeys(env) {
  const raw = [
    env?.GEMINI_API_KEY,
    env?.GEMINI_API_KEY_2,
    env?.GEMINI_API_KEY_3,
  ]
    .filter(Boolean)
    .flatMap((v) => String(v).split(/[,\n;]+/))
    .map((k) => k.trim())
    .filter(Boolean);
  return [...new Set(raw)];
}

function parseRetryAfterSeconds(message, headerVal, defaultSec = 45) {
  const fromHeader = Number(headerVal);
  if (Number.isFinite(fromHeader) && fromHeader > 0) {
    return Math.ceil(fromHeader);
  }
  const match = String(message || '').match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  if (match) {
    return Math.max(5, Math.ceil(Number(match[1])));
  }
  return defaultSec;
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
  const headText = new TextDecoder('utf-8')
    .decode(bytes.slice(0, Math.min(bytes.length, 160)))
    .trim()
    .toLowerCase();
  if (headText.includes('<svg') || headerContentType.includes('svg')) {
    return 'image/svg+xml';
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
 * TỰ ĐỘNG ĐỌC CẤU TRÚC FORM GDT & BÓC HTML NHẸ KHÔNG CẦN CHEERIO
 * ========================================================================== */

function extractGdtFormMeta(initHtml, pageUrl, fallbackCaptchaUrl) {
  const defaults = {};
  const inputNames = [];

  // Tìm form tra cứu (ưu tiên form có chứa captcha hoặc mst)
  const formMatches = [...initHtml.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/gi)];
  let targetFormAttrs = '';
  let targetFormInner = initHtml;

  for (const fm of formMatches) {
    if (/captcha|mst|cmt/i.test(fm[2])) {
      targetFormAttrs = fm[1] || '';
      targetFormInner = fm[2] || '';
      break;
    }
  }

  // Đọc action URL nếu có
  let actionUrl = pageUrl;
  const actionMatch = targetFormAttrs.match(/action\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i);
  if (actionMatch) {
    const rawAction = (actionMatch[1] || actionMatch[2] || '').trim();
    if (rawAction && !rawAction.startsWith('#') && !rawAction.startsWith('javascript:')) {
      try {
        actionUrl = new URL(rawAction, pageUrl).toString();
      } catch {
        actionUrl = pageUrl;
      }
    }
  }

  // Đọc đường dẫn ảnh CAPTCHA thực tế nếu có
  let captchaUrl = fallbackCaptchaUrl;
  const capImgMatch = initHtml.match(
    /<img[^>]*src\s*=\s*["']([^"']*captcha[^"']*)["'][^>]*>/i,
  );
  if (capImgMatch && capImgMatch[1]) {
    try {
      const parsedCap = new URL(capImgMatch[1].trim(), pageUrl);
      parsedCap.search = '';
      captchaUrl = parsedCap.toString();
    } catch {
      captchaUrl = fallbackCaptchaUrl;
    }
  }

  // Đọc toàn bộ thẻ <input> trong form
  const inputMatches = [...targetFormInner.matchAll(/<input\b([^>]*)>/gi)];
  for (const im of inputMatches) {
    const attrs = im[1] || '';
    const typeMatch = attrs.match(/type\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i);
    const inputType = ((typeMatch?.[1] || typeMatch?.[2] || 'text')).toLowerCase();
    if (inputType === 'button' || inputType === 'submit' || inputType === 'reset') {
      continue;
    }

    const nameMatch = attrs.match(/name\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i);
    const name = (nameMatch?.[1] || nameMatch?.[2] || '').trim();
    if (!name) continue;

    const valMatch = attrs.match(/value\s*=\s*(?:["']([^"']*)["']|([^\s>]*))/i);
    const value = valMatch ? decodeHtmlEntities(valMatch[1] ?? valMatch[2] ?? '') : '';

    if (!(name in defaults)) {
      defaults[name] = value;
      inputNames.push(name);
    }
  }

  return { actionUrl, captchaUrl, defaults, inputNames };
}

function buildGdtFormBody(formMeta, mst, entityType, captchaCode) {
  const digits = mst.replace(/\D/g, '');
  const isCccd12 = entityType === 'cn' && digits.length === 12;

  const params = new URLSearchParams();
  const baseFields = {
    cm: 'cm',
    mst: '',
    fullname: '',
    address: '',
    cmt: '',
    captcha: '',
    ...formMeta.defaults,
  };

  // Đảm bảo lệnh tra cứu cm luôn được thiết lập
  if (!baseFields.cm) {
    baseFields.cm = 'cm';
  }

  // Tìm tên ô nhập MST, CMT/CCCD và CAPTCHA thực tế trên form
  const keys = Object.keys(baseFields);
  const mstKey = keys.find((k) => /^mst\d*$/i.test(k)) || 'mst';
  const cmtKeys = keys.filter((k) => /cmt|cccd|cmnd/i.test(k));
  const captchaKey = keys.find((k) => /captcha/i.test(k)) || 'captcha';

  if (isCccd12) {
    baseFields[mstKey] = '';
    if (cmtKeys.length > 0) {
      for (const ck of cmtKeys) {
        baseFields[ck] = digits;
      }
    } else {
      baseFields.cmt = digits;
      baseFields.cmt2 = digits;
    }
  } else {
    baseFields[mstKey] = mst;
    for (const ck of cmtKeys) {
      baseFields[ck] = '';
    }
  }

  baseFields[captchaKey] = captchaCode;

  for (const [k, v] of Object.entries(baseFields)) {
    params.set(k, String(v ?? ''));
  }

  return params;
}

/**
 * Trích xuất toàn bộ thẻ <table> kể cả khi có bảng lồng nhau (balanced scanner).
 */
function extractHtmlTables(html) {
  const tables = [];
  const tokenRegex = /<\/?table\b[^>]*>/gi;
  const stack = [];
  let match;

  while ((match = tokenRegex.exec(html)) !== null) {
    const tag = match[0];
    const isClosing = tag.startsWith('</');
    if (!isClosing) {
      stack.push({ start: match.index, openTag: tag });
    } else if (stack.length > 0) {
      const opened = stack.pop();
      tables.push({
        openTag: opened.openTag,
        fullHtml: html.slice(opened.start, match.index + tag.length),
        innerHtml: html.slice(opened.start + opened.openTag.length, match.index),
      });
    }
  }

  return tables;
}

function parseGdtResultTable(html, targetMst) {
  const allTables = extractHtmlTables(html);
  if (allTables.length === 0) return null;

  // Ưu tiên bảng có class ta_border, sau đó xét các bảng khác có cột MST
  const sortedTables = [
    ...allTables.filter((t) => /ta_border/i.test(t.openTag)),
    ...allTables.filter((t) => !/ta_border/i.test(t.openTag)),
  ];

  const normalizedTarget = targetMst.replace(/\D/g, '');

  for (const table of sortedTables) {
    const rowMatches = [...table.innerHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
    if (rowMatches.length < 2) continue;

    // Tìm dòng tiêu đề để tự ánh xạ vị trí từng cột (hỗ trợ 4..9 cột)
    let headerRowIdx = -1;
    let colMap = {
      mst: -1,
      name: -1,
      taxAuth: -1,
      cmt: -1,
      date: -1,
      note: -1,
    };

    for (let i = 0; i < Math.min(rowMatches.length, 3); i++) {
      const rHtml = rowMatches[i][1];
      const cellMatches = [...rHtml.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)];
      if (cellMatches.length < 4) continue;

      const headerTexts = cellMatches.map((m) =>
        removeVietnameseTones(cleanHtmlText(m[1])).toLowerCase(),
      );

      const mstIdx = headerTexts.findIndex(
        (t) => t === 'mst' || t.includes('ma so thue'),
      );
      const nameIdx = headerTexts.findIndex(
        (t) => t.includes('ten nguoi nop thue') || t.includes('ten nnt') || t.includes('ten to chuc') || t.includes('ho va ten') || t === 'ten',
      );

      if (mstIdx !== -1 && nameIdx !== -1) {
        headerRowIdx = i;
        colMap = {
          mst: mstIdx,
          name: nameIdx,
          diaChi: headerTexts.findIndex((t) => t.includes('dia chi')),
          taxAuth: headerTexts.findIndex((t) => t.includes('co quan thue') || t.includes('cqt')),
          cmt: headerTexts.findIndex((t) => t.includes('cmt') || t.includes('cccd') || t.includes('can cuoc') || t.includes('chung minh')),
          date: headerTexts.findIndex((t) => t.includes('ngay')),
          note: headerTexts.findIndex((t) => t.includes('ghi chu') || t.includes('trang thai') || t.includes('tinh trang')),
        };
        break;
      }
    }

    if (headerRowIdx === -1) continue;

    let fallbackRow = null;

    for (let i = headerRowIdx + 1; i < rowMatches.length; i++) {
      const rowHtml = rowMatches[i][1];
      if (/<th[\s>]/i.test(rowHtml)) continue;

      const tdMatches = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)];
      if (tdMatches.length < 4) continue;

      const cells = tdMatches.map((m) => cleanHtmlText(m[1]));

      // Bỏ qua dòng phân trang
      if (/^trang\s+\d+/i.test(removeVietnameseTones(cells.join(' ')))) continue;

      // Tự động định vị chính xác cột MST 10 hoặc 13 số ngay trong dòng dữ liệu
      // -> triệt tiêu 100% lỗi lệch 1 cột khi dòng dữ liệu có thêm cột STT so với tiêu đề
      const actualMstIdx = cells.findIndex((c) =>
        /^\d{10}(-\d{3})?$/.test(c.replace(/\s+/g, '')),
      );
      if (actualMstIdx === -1) continue;

      const shift = actualMstIdx - colMap.mst;
      const getCell = (mappedIdx) => {
        if (mappedIdx < 0) return '';
        const idx = mappedIdx + shift;
        return idx >= 0 && idx < cells.length ? (cells[idx] || '').trim() : '';
      };

      const mstVal = cells[actualMstIdx].replace(/\s+/g, '');
      let tenChinhThuc = getCell(colMap.name);
      if (!tenChinhThuc || tenChinhThuc === mstVal) {
        tenChinhThuc = (cells[actualMstIdx + 1] || '').trim();
      }

      const diaChiCol = getCell(colMap.diaChi);
      let coQuanThue = getCell(colMap.taxAuth);
      if (coQuanThue === tenChinhThuc) {
        coQuanThue = (cells[actualMstIdx + 2] || '').trim();
      }

      let ngayThayDoiThongTin = getCell(colMap.date);
      if (!ngayThayDoiThongTin) {
        ngayThayDoiThongTin =
          cells.find((c, idx) => idx > actualMstIdx && /\b\d{2}\/\d{2}\/\d{4}\b/.test(c)) || '';
      }

      let tinhTrangGoc = getCell(colMap.note);
      if (!tinhTrangGoc) {
        // Nếu cột ghi chú bị lệch hoặc không khớp header -> tìm ở các ô cuối cùng
        for (let k = cells.length - 1; k > actualMstIdx + 1; k--) {
          const val = (cells[k] || '').trim();
          if (val && val !== coQuanThue && val !== ngayThayDoiThongTin && val !== diaChiCol) {
            tinhTrangGoc = val;
            break;
          }
        }
      }

      const detailMatch = rowHtml.match(
        /detail\s*\(\s*['"]?([^'")\s,]+)['"]?\s*(?:,\s*['"]?([^'")\s]+)['"]?)?\)/i,
      );
      const detailId = detailMatch ? detailMatch[1] : '';

      const hrefMatch = rowHtml.match(
        /href\s*=\s*["']([^"']*(?:id=|mst=|detail)[^"']*)["']/i,
      );
      const detailHref = hrefMatch ? decodeHtmlEntities(hrefMatch[1]) : '';

      const parsedRow = {
        mst: mstVal,
        tenChinhThuc,
        diaChi: diaChiCol,
        coQuanThue,
        ngayThayDoiThongTin,
        tinhTrangGoc,
        detailId,
        detailHref,
      };

      if (!fallbackRow) fallbackRow = parsedRow;

      if (mstVal.replace(/\D/g, '') === normalizedTarget) {
        return parsedRow;
      }
    }

    if (fallbackRow) return fallbackRow;
  }

  return null;
}

function extractGdtDiagnostic(html, inputNames) {
  const redMatch = html.match(
    /<(?:span|font|div|p)[^>]*(?:color\s*:\s*red|color=["']?red|class=["'][^"']*(?:err|warn|msg))[^>]*>([\s\S]*?)<\/(?:span|font|div|p)>/i,
  );
  const redText = redMatch ? cleanHtmlText(redMatch[1]).slice(0, 120) : '';
  const tableCount = (html.match(/<table\b/gi) || []).length;
  const hasTaBorder = /ta_border/i.test(html);
  const fieldsHint = inputNames.length > 0 ? inputNames.slice(0, 8).join(',') : 'none';

  const parts = [];
  if (redText) parts.push(`Thông báo GDT: "${redText}"`);
  parts.push(`tables=${tableCount}, ta_border=${hasTaBorder ? 'có' : 'không'}, form=[${fieldsHint}]`);
  return parts.join(' | ');
}

async function fetchGdtDetailSafely(pageUrl, detailId, detailHref, mst, cookieHeader) {
  try {
    let res;
    if (detailHref && !detailHref.toLowerCase().startsWith('javascript:')) {
      const targetUrl = new URL(detailHref, pageUrl).toString();
      res = await fetchWithTimeout(
        targetUrl,
        {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: pageUrl,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
        },
        4000,
      );
    } else {
      const body = new URLSearchParams({
        cm: 'detail',
        id: detailId || mst,
        mst: mst,
      });

      res = await fetchWithTimeout(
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
    }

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
 * NGUỒN MIỄN PHÍ VIETQR BUSINESS API + DỰ PHÒNG ESGOO CHỐNG 429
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
      const is429 = res.status === 429;
      if (is429) {
        const esFallback = await lookupEsgoo(mst);
        if (esFallback.ok && esFallback.found) {
          return esFallback;
        }
      }
      const retryAfterSec = is429
        ? parseRetryAfterSeconds('', res.headers.get('retry-after'), 30)
        : 0;
      return {
        ...buildEmptyResult({
          ok: false,
          source: 'VIETQR',
          mst,
          mucDoRuiRo: 'CHUA_XAC_THUC',
          warning: is429
            ? `VietQR API đang giới hạn tần suất (HTTP 429). Tạm nghỉ ${retryAfterSec} giây rồi thử lại.`
            : `VietQR API phản hồi lỗi HTTP ${res.status}.`,
        }),
        ...(is429 ? { retryAfterSec } : {}),
        httpStatus: is429 ? 429 : res.status >= 500 ? 503 : 502,
      };
    }

    const json = await res.json();
    if (json?.code === '00' && json?.data) {
      const d = json.data;
      const tinhTrangGoc = String(d.status || '').trim();
      const mucDoRuiRo = classifyGdtStatus(tinhTrangGoc);
      const updatedIso = String(json?.metadata?.updatedAt || '').trim();
      const isoMatch = updatedIso.match(/^(\d{4})-(\d{2})-(\d{2})/);
      const ngayThayDoi = isoMatch ? `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}` : '';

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
        ngayThayDoiThongTin: ngayThayDoi,
        tinhTrangGoc,
        mucDoRuiRo,
        captchaAttempts: 0,
        fetchedAt: new Date().toISOString(),
        warning: tinhTrangGoc
          ? ''
          : 'Dữ liệu từ VietQR chưa bao gồm dòng trạng thái hoạt động từ Tổng cục Thuế.',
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
    const esFallback = await lookupEsgoo(mst);
    if (esFallback.ok && esFallback.found) {
      return esFallback;
    }
    return buildEmptyResult({
      ok: false,
      source: 'VIETQR',
      mst,
      mucDoRuiRo: 'CHUA_XAC_THUC',
      warning: `Không thể gọi VietQR API (${err?.name === 'AbortError' ? 'quá thời gian 8 giây' : 'lỗi mạng'}).`,
    });
  }
}

async function lookupEsgoo(mst) {
  try {
    const res = await fetchWithTimeout(
      `${ESGOO_BASE}/${encodeURIComponent(mst)}.htm`,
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
        warning: `Esgoo API phản hồi lỗi HTTP ${res.status}.`,
      });
    }
    const json = await res.json();
    if (json?.error === 0 && json.data && !Array.isArray(json.data)) {
      const d = json.data;
      const ten = String(d.ten || '').trim();
      const dc = String(d.dc || '').trim();
      const daidien = d.daidien && d.daidien !== 'null' ? String(d.daidien).trim() : '';
      const tinhtrang = d.tinhtrang && d.tinhtrang !== 'null' ? String(d.tinhtrang).trim() : '';
      const hoatdong = String(d.hoatdong || '').trim();
      const isoMatch = !hoatdong.startsWith('1970-01-01') ? hoatdong.match(/^(\d{4})-(\d{2})-(\d{2})/) : null;
      const ngayThayDoi = isoMatch ? `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}` : '';

      if (ten || dc) {
        return {
          ok: true,
          found: true,
          source: 'VIETQR',
          mst: String(d.mst || mst).trim(),
          tenChinhThuc: ten,
          tenQuocTe: '',
          tenVietTat: '',
          diaChi: dc,
          nguoiDaiDien: daidien,
          coQuanThue: '',
          ngayDangKy: ngayThayDoi,
          loaiHinh: '',
          ngayThayDoiThongTin: ngayThayDoi,
          tinhTrangGoc: tinhtrang,
          mucDoRuiRo: classifyGdtStatus(tinhtrang),
          captchaAttempts: 0,
          fetchedAt: new Date().toISOString(),
          warning: '',
        };
      }
    }
    return buildEmptyResult({
      ok: true,
      found: false,
      source: 'VIETQR',
      mst,
      mucDoRuiRo: 'KHONG_TIM_THAY',
      warning: '',
    });
  } catch {
    return buildEmptyResult({
      ok: false,
      source: 'VIETQR',
      mst,
      mucDoRuiRo: 'CHUA_XAC_THUC',
      warning: 'Không thể kết nối nguồn dự phòng Esgoo.',
    });
  }
}

/* ============================================================================
 * BỔ SUNG NGƯỜI ĐẠI DIỆN PHÁP LUẬT, NGÀY ĐĂNG KÝ & LOẠI HÌNH (/api/enrich-company)
 * ========================================================================== */

async function handleEnrichCompany(url, corsHeaders) {
  const rawMst = (url.searchParams.get('mst') || '').trim();
  const cleanMst = normalizeMstInput(rawMst);
  if (!cleanMst) {
    return jsonResponse({ ok: false, error: 'Thiếu tham số mst hợp lệ.' }, 400, corsHeaders);
  }

  const emptyPayload = {
    ok: true,
    nguoiDaiDien: '',
    diaChi: '',
    ngayDangKy: '',
    loaiHinh: '',
  };

  try {
    const searchRes = await fetchWithTimeout(
      `https://www.tratencongty.com/search/${encodeURIComponent(cleanMst)}`,
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'vi-VN,vi;q=0.9',
        },
      },
      5000,
    );
    if (!searchRes.ok) {
      return jsonResponse(emptyPayload, 200, corsHeaders);
    }

    const searchHtml = await searchRes.text();
    const linkMatch = searchHtml.match(
      /href=["'](https:\/\/www\.tratencongty\.com\/company\/[^"']+)["']/i,
    );
    if (!linkMatch || !linkMatch[1]) {
      return jsonResponse(emptyPayload, 200, corsHeaders);
    }

    const detailRes = await fetchWithTimeout(
      linkMatch[1],
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'vi-VN,vi;q=0.9',
          Referer: `https://www.tratencongty.com/search/${encodeURIComponent(cleanMst)}`,
        },
      },
      5000,
    );
    if (!detailRes.ok) {
      return jsonResponse(emptyPayload, 200, corsHeaders);
    }

    const detailHtml = await detailRes.text();
    const plain = cleanHtmlText(
      detailHtml
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' '),
    );

    // Trích xuất ảnh base64 Số điện thoại / Email từ HTML gốc TRƯỚC khi loại bỏ thẻ HTML
    const detailMainHtml = detailHtml.split(/Doanh nghiệp mới cập nhật/i)[0] || detailHtml;
    const phoneImgMatch =
      detailMainHtml.match(
        /Điện thoại(?:\s+trụ sở)?\s*:?\s*(?:<[^>]+>)*\s*<img[^>]+src="(data:image\/[^"]+)"/i,
      ) ||
      detailMainHtml.match(
        /Điện thoại[^<:]{0,30}:\s*(?:<[^>]+>)*\s*<img[^>]+src="(data:image\/[^"]+)"/i,
      );
    const emailImgMatch = detailMainHtml.match(
      /Email[^<:]{0,20}:\s*(?:<[^>]+>)*\s*<img[^>]+src="(data:image\/[^"]+)"/i,
    );
    const soDienThoaiImg = phoneImgMatch ? phoneImgMatch[1].trim() : '';
    const emailImg = emailImgMatch ? emailImgMatch[1].trim() : '';

    // Chỉ lấy phần hồ sơ chính trước danh sách "Doanh nghiệp mới cập nhật"
    const mainSection = plain.split(/Doanh nghiệp mới cập nhật/i)[0] || plain;

    const repMatch =
      mainSection.match(
        /Đại diện pháp luật\s*:\s*([^:]{2,80}?)(?=\s+(?:Giám đốc|Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|Mã số thuế|Địa chỉ|Loại hình|$))/i,
      ) ||
      mainSection.match(
        /Giám đốc công ty\s*:\s*([^:]{2,80}?)(?=\s+(?:Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|$))/i,
      );

    const addrMatch = mainSection.match(
      /Địa chỉ\s*:\s*([^:]{5,240}?)(?=\s+(?:Đại diện pháp luật|Giám đốc|Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|$))/i,
    );

    const dateMatch =
      mainSection.match(/Ngày cấp giấy phép\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i) ||
      mainSection.match(/Ngày hoạt động\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);

    const typeMatch = mainSection.match(
      /Loại hình hoạt động\s*:\s*([^:]{3,100}?)(?=\s+(?:Mã số thuế|Địa chỉ|Đại diện pháp luật|Ngày cấp|Ngày hoạt động|$))/i,
    );

    const phoneMatch = mainSection.match(
      /Điện thoại(?:\s+trụ sở)?\s*:\s*([0-9+().,\-\s]{8,24})/i,
    );

    const emailMatches = mainSection.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    const filteredEmail =
      emailMatches.find((e) => !/tratencongty|example\.com/i.test(e)) || '';

    const nguoiDaiDien = repMatch ? repMatch[1].replace(/\s+/g, ' ').trim() : '';
    const diaChi = addrMatch ? addrMatch[1].replace(/\s+/g, ' ').trim() : '';
    const ngayDangKy = dateMatch ? dateMatch[1].trim() : '';
    const loaiHinh = typeMatch ? typeMatch[1].replace(/\s+/g, ' ').trim() : '';
    const soDienThoai = phoneMatch ? phoneMatch[1].replace(/\s+/g, ' ').trim() : '';
    const email = filteredEmail.trim();

    return jsonResponse(
      {
        ok: true,
        nguoiDaiDien,
        diaChi,
        ngayDangKy,
        loaiHinh,
        soDienThoai,
        soDienThoaiImg,
        email,
        emailImg,
      },
      200,
      corsHeaders,
    );
  } catch {
    return jsonResponse(emptyPayload, 200, corsHeaders);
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
