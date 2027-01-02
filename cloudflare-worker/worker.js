/**
 * TraCuuMST — Cloudflare Worker Backend Proxy
 * ES Module thuần chuẩn Web API (KHÔNG phụ thuộc thư viện Node.js).
 * Có thể sao chép trực tiếp vào Cloudflare Dashboard -> Workers -> Edit Code.
 *
 * Kiến trúc giải CAPTCHA Vision AI dự phòng 3 tầng (tự động chuyển mạch):
 * - Tầng 0 (Tùy chọn)   : CAPTCHA_SOLVER_URL (Server OCR cục bộ, VD: FastAPI ddddocr)
 * - Tầng 1 (Ưu tiên 1)  : Binding env.AI (Cloudflare Workers AI — 0 VNĐ, không cần API Key ngoài)
 *                         Ghi đè model tùy chọn: CF_AI_VISION_MODELS
 * - Tầng 2 (Dự phòng 1) : GROQ_API_KEY / GROQ_API_KEYS (Groq Vision API — 0 VNĐ, cực nhanh)
 *                         Ghi đè model tùy chọn: GROQ_VISION_MODELS
 * - Tầng 3 (Dự phòng 2) : GEMINI_API_KEY / GEMINI_API_KEYS (Google Gemini Vision API)
 *                         Ghi đè model tùy chọn: GEMINI_VISION_MODELS
 * - CORS                : ALLOWED_ORIGIN (mặc định '*')
 */

const GDT_BASE = 'https://tracuunnt.gdt.gov.vn/tcnnt';
const VIETQR_BASE = 'https://api.vietqr.io/v2/business';
const ESGOO_BASE = 'https://esgoo.net/api-mst';
const DKKD_ORIGIN = 'https://bocaodientu.dkkd.gov.vn';
const DKKD_ANNOUNCEMENTS_URL =
  'https://bocaodientu.dkkd.gov.vn/egazette/Forms/Egazette/DefaultAnnouncements.aspx';
const DKKD_PUBLIC_PORTAL_URLS = [
  'https://dichvuthongtin.dkkd.gov.vn/inf/default.aspx',
  'https://dichvuthongtin.dkkd.gov.vn/inf/Public/Default.aspx',
  'https://dichvuthongtin.dkkd.gov.vn/',
];
const MASOTHUE_ORIGIN = 'https://masothue.com';

const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
const VISION_HTTP_TIMEOUT_MS = 12000;

const CAPTCHA_PROMPT =
  'Read the exact 5 alphanumeric characters in this CAPTCHA image. Return ONLY the 5 lowercase letters or digits. No spaces, no punctuation, no explanation, no reasoning.';

const PDF_CONTACT_OCR_PROMPT =
  'You are reading a Vietnamese Business Registration Announcement (Bo cao dien tu DKKD) PDF page image. Extract the enterprise contact fields and return ONLY one valid JSON object with these exact keys: {"mst":"","tenDoanhNghiep":"","soDienThoai":"","email":"","diaChi":"","nguoiDaiDien":""}. Rules: (1) If the document shows both old and new info ("Sau khi thay doi" / "Noi dung thay doi"), ALWAYS extract the NEWEST phone number, email, address, and legal representative. (2) Ignore government hotlines (1800/1900) and government email domains (dkkd.gov.vn, mpi.gov.vn, gdt.gov.vn). (3) Use empty string "" if a field is missing or unreadable. Do NOT guess. Output ONLY raw JSON, no markdown, no explanation.';

const DEFAULT_CF_AI_VISION_MODELS = [
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/meta/llama-3.2-11b-vision-instruct',
];

const DEFAULT_GROQ_VISION_MODELS = [
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
];

const DEFAULT_GEMINI_VISION_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-helium',
];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_CAPTCHA_ATTEMPTS = 3;

export default {
  async fetch(request, env, ctx) {
    void ctx;
    let corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    };
    try {
      corsHeaders = buildCorsHeaders(request, env);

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

      // Route 1: Kiểm tra kết nối & cấu hình Worker (bao gồm 3-Tier Vision CAPTCHA & Kho gom 24/7 ĐKKD)
      if (pathname === '/api/health' && request.method === 'GET') {
        const hasCustomSolver = Boolean(
          env?.CAPTCHA_SOLVER_URL && String(env.CAPTCHA_SOLVER_URL).trim(),
        );
        const hasWorkersAI = Boolean(env?.AI && typeof env.AI.run === 'function');
        const groqKeys = collectGroqApiKeys(env);
        const geminiKeys = collectGeminiApiKeys(env);
        const hasGroqKey = groqKeys.length > 0;
        const hasGeminiKey = geminiKeys.length > 0;
        const visionTiers = [
          ...(hasCustomSolver ? ['custom'] : []),
          ...(hasWorkersAI ? ['workers-ai'] : []),
          ...(hasGroqKey ? ['groq'] : []),
          ...(hasGeminiKey ? ['gemini'] : []),
        ];

        const hasDkkdKv = hasDkkdKvBinding(env);
        let dkkdBufferCount = 0;
        let lastDkkdCronAt = null;
        try {
          const buf = await readDkkdBuffer(env);
          dkkdBufferCount = Array.isArray(buf.items) ? buf.items.length : 0;
          lastDkkdCronAt = buf.lastCronAt || buf.updatedAt || null;
        } catch {
          // Không làm lỗi /api/health nếu KV tạm bận
        }

        const hasD1 = hasD1Binding(env);
        let d1Stats = null;
        if (hasD1) {
          try {
            d1Stats = await readD1MetaStats(env);
          } catch {
            // Bỏ qua nếu chưa chạy d1-schema.sql
          }
        }

        return jsonResponse(
          {
            ok: true,
            hasCustomSolver,
            hasWorkersAI,
            hasGroqKey,
            groqKeyCount: groqKeys.length,
            hasGeminiKey,
            geminiKeyCount: geminiKeys.length,
            hasAnyVisionSolver: visionTiers.length > 0,
            visionTiers,
            visionModels: {
              workersAi: getCfAiVisionModels(env),
              groq: getGroqVisionModels(env),
              gemini: getGeminiVisionModels(env),
            },
            supportsLocalSession: true,
            supportsDkkdScan: true,
            supportsDkkdPdf: true,
            supportsDkkdPublicPdfSearch: true,
            supportsDkkdPdfOcr: true,
            supportsDkkdCronBuffer: true,
            supportsMasothueEnrich: true,
            supportsD1Directory: true,
            supportsD1AutoSync: true,
            hasDkkdKv,
            dkkdBufferCount,
            lastDkkdCronAt,
            hasD1,
            d1TotalBusinesses: d1Stats?.totalBusinesses ?? 0,
            d1WithPhone: d1Stats?.withPhone ?? 0,
            d1WithEmail: d1Stats?.withEmail ?? 0,
            d1LastImportedAt: d1Stats?.lastImportedAt || null,
            timestamp: new Date().toISOString(),
          },
          200,
          corsHeaders,
        );
      }

      // Route 2: Mở phiên GDT + trả về ảnh CAPTCHA cho trình duyệt tự giải cục bộ (không cần Gemini API)
      if (pathname === '/api/gdt-session' && request.method === 'GET') {
        return await handleGdtSession(url, corsHeaders);
      }

      // Route 3: Gửi mã CAPTCHA đã giải cục bộ từ trình duyệt lên GDT và trả về kết quả
      if (pathname === '/api/gdt-submit' && request.method === 'POST') {
        return await handleGdtSubmit(request, env, ctx, corsHeaders);
      }

      // Route 4: Tra cứu Mã số thuế thống nhất (giải CAPTCHA phía Worker / VietQR)
      if (pathname === '/api/tax-lookup' && request.method === 'GET') {
        const limited = checkPublicRateLimit(request, 'tax-lookup', 30, 60_000, corsHeaders);
        if (limited) return limited;
        return await handleTaxLookup(url, env, ctx, corsHeaders);
      }

      // Route 5: Bổ sung Người đại diện pháp luật, Ngày đăng ký & hồ sơ doanh nghiệp (RBAC kiểm soát SĐT/Email phía Worker)
      if (pathname === '/api/enrich-company' && request.method === 'GET') {
        const limited = checkPublicRateLimit(request, 'enrich-company', 60, 60_000, corsHeaders);
        if (limited) return limited;
        return await handleEnrichCompany(request, url, env, ctx, corsHeaders);
      }

      // Route 6: Quét Bố cáo Điện tử ĐKKD (chỉ Quản trị chính xác thực Firebase Token)
      if (pathname === '/api/dkkd-scan' && (request.method === 'GET' || request.method === 'POST')) {
        const authErr = await requirePrimaryAdminAccess(request, env, corsHeaders);
        if (authErr) return authErr;
        return await handleDkkdScan(request, url, env, corsHeaders);
      }

      // Route 7: Tải trung gian file PDF Bố cáo Điện tử ĐKKD (chỉ Quản trị chính)
      if (pathname === '/api/dkkd-pdf' && (request.method === 'GET' || request.method === 'POST')) {
        const authErr = await requirePrimaryAdminAccess(request, env, corsHeaders);
        if (authErr) return authErr;
        return await handleDkkdPdf(request, url, env, corsHeaders);
      }

      // Route 8: Đọc Kho đệm Bố cáo ĐKKD gom ngầm 24/7 (chỉ Quản trị chính)
      if (pathname === '/api/dkkd-buffer' && request.method === 'GET') {
        const authErr = await requirePrimaryAdminAccess(request, env, corsHeaders);
        if (authErr) return authErr;
        return await handleDkkdBuffer(url, env, corsHeaders);
      }

      // Route 9: Kích hoạt ngay 1 lượt gom ngầm 7 TAB trên Server (chỉ Quản trị chính)
      if (pathname === '/api/dkkd-cron-run' && request.method === 'POST') {
        const authErr = await requirePrimaryAdminAccess(request, env, corsHeaders);
        if (authErr) return authErr;
        return await handleDkkdCronRun(request, env, corsHeaders);
      }

      // Route 10: Đọc PDF Bố cáo dạng ảnh scan bằng Vision AI 3 tầng (chỉ Quản trị chính)
      if (pathname === '/api/dkkd-pdf-ocr' && request.method === 'POST') {
        const authErr = await requirePrimaryAdminAccess(request, env, corsHeaders);
        if (authErr) return authErr;
        return await handleDkkdPdfOcr(request, env, corsHeaders);
      }

      // Route 11: Thống kê nhanh Kho Cloudflare D1 (chỉ đọc 4 dòng từ d1_meta, 0 full-table scan)
      if (pathname === '/api/d1-stats' && request.method === 'GET') {
        return await handleD1Stats(env, corsHeaders);
      }

      // Route 12: Tra cứu 1 MST siêu tốc từ Kho Cloudflare D1 (1 row read, tách quyền SĐT/Email phía máy chủ)
      if (pathname === '/api/d1-lookup' && request.method === 'GET') {
        const limited = checkPublicRateLimit(request, 'd1-lookup', 120, 60_000, corsHeaders);
        if (limited) return limited;
        return await handleD1Lookup(request, url, env, corsHeaders);
      }

      // Route 13: Tra cứu lô tối đa 80 MST từ Kho Cloudflare D1 (tách quyền SĐT/Email phía máy chủ)
      if (pathname === '/api/d1-batch' && request.method === 'POST') {
        const limited = checkPublicRateLimit(request, 'd1-batch', 45, 60_000, corsHeaders);
        if (limited) return limited;
        return await handleD1Batch(request, env, corsHeaders);
      }

      // Route 14: Nạp dữ liệu doanh nghiệp vào Cloudflare D1 (chỉ Admin chính xác thực Firebase Token, chống trùng MST)
      if (pathname === '/api/d1-import' && request.method === 'POST') {
        return await handleD1Import(request, env, corsHeaders);
      }

      // Route 15: Đồng bộ tự động dữ liệu mới từ trình duyệt vào Cloudflare D1 (kiểm soát quyền từng trường phía máy chủ)
      if (pathname === '/api/d1-sync' && request.method === 'POST') {
        return await handleD1Sync(request, env, corsHeaders);
      }

      // Route 16: Làm mới & đồng bộ D1 xác thực hoàn toàn phía máy chủ (dùng cho cả khách chưa đăng nhập — không nhận dữ liệu tin cậy từ client)
      if (pathname === '/api/d1-refresh' && request.method === 'POST') {
        const limited = checkPublicRateLimit(request, 'd1-refresh', 20, 60_000, corsHeaders);
        if (limited) return limited;
        return await handleD1Refresh(request, env, corsHeaders);
      }

      return jsonResponse(
        {
          ok: false,
          error:
            'Không tìm thấy endpoint. Hỗ trợ: GET /api/health, GET /api/gdt-session, POST /api/gdt-submit, GET /api/tax-lookup, GET /api/enrich-company, GET|POST /api/dkkd-scan, GET|POST /api/dkkd-pdf, POST /api/dkkd-pdf-ocr, GET /api/dkkd-buffer, POST /api/dkkd-cron-run, GET /api/d1-stats, GET /api/d1-lookup, POST /api/d1-batch, POST /api/d1-import, POST /api/d1-sync và POST /api/d1-refresh',
        },
        404,
        corsHeaders,
      );
    } catch {
      return jsonResponse(
        {
          ok: false,
          error: 'Lỗi xử lý tạm thời trên Worker. Vui lòng thử lại.',
        },
        500,
        corsHeaders,
      );
    }
  },

  // Lịch tự động chạy ngầm 24/7 trên Cloudflare Edge (mỗi 15 phút, cả khi tắt máy tính)
  async scheduled(controller, env, ctx) {
    const task = runDkkdCronCollect(env, {
      source: 'cron',
      scheduledTime: controller?.scheduledTime
        ? new Date(controller.scheduledTime).toISOString()
        : new Date().toISOString(),
    }).catch(() => ({ ok: false }));
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};

/* ============================================================================
 * XỬ LÝ CORS & PHẢN HỒI JSON
 * ========================================================================== */

function isValidCorsOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function buildCorsHeaders(request, env) {
  const configured = (env?.ALLOWED_ORIGIN || '*').trim();
  const reqOrigin = request.headers.get('Origin') || '';
  const pathname = (() => {
    try {
      return new URL(request.url).pathname;
    } catch {
      return '/';
    }
  })();
  const isAuthAwareRequest =
    pathname.startsWith('/api/d1-') ||
    pathname.startsWith('/api/dkkd-') ||
    pathname === '/api/enrich-company' ||
    Boolean(request.headers.get('Authorization')) ||
    /\bauthorization\b/i.test(request.headers.get('Access-Control-Request-Headers') || '');

  let allowOrigin = '*';

  if (configured && configured !== '*') {
    const allowedList = configured
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedList.length === 1) {
      allowOrigin = allowedList[0];
    } else if (reqOrigin && allowedList.includes(reqOrigin)) {
      allowOrigin = reqOrigin;
    } else {
      allowOrigin = allowedList[0] || '';
    }
  } else if (isAuthAwareRequest) {
    // Không dùng wildcard '*' trên endpoint có xác thực Authorization: phản chiếu đúng Origin hợp lệ
    allowOrigin = isValidCorsOrigin(reqOrigin) ? reqOrigin : '';
  }

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Expose-Headers': 'X-Dkkd-Pdf-Source, Content-Disposition',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

/* ============================================================================
 * GIỚI HẠN TẦN SUẤT THEO IP & XÁC THỰC QUẢN TRỊ CHÍNH (24/7 PRODUCTION GUARD)
 * ========================================================================== */

const PUBLIC_RATE_LIMIT_BUCKETS = new Map();
const RATE_LIMIT_MAX_KEYS = 2000;

function getClientIpForRateLimit(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'unknown'
  );
}

function checkPublicRateLimit(request, bucketName, maxRequests, windowMs, corsHeaders) {
  const now = Date.now();
  if (PUBLIC_RATE_LIMIT_BUCKETS.size > RATE_LIMIT_MAX_KEYS) {
    for (const [k, v] of PUBLIC_RATE_LIMIT_BUCKETS.entries()) {
      if (now >= v.resetAt) {
        PUBLIC_RATE_LIMIT_BUCKETS.delete(k);
      }
    }
    if (PUBLIC_RATE_LIMIT_BUCKETS.size > RATE_LIMIT_MAX_KEYS) {
      PUBLIC_RATE_LIMIT_BUCKETS.clear();
    }
  }

  const ip = getClientIpForRateLimit(request);
  const key = `${bucketName}:${ip}`;
  const entry = PUBLIC_RATE_LIMIT_BUCKETS.get(key);

  if (!entry || now >= entry.resetAt) {
    PUBLIC_RATE_LIMIT_BUCKETS.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }

  if (entry.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return jsonResponse(
      {
        ok: false,
        error: `Bạn đang gửi quá nhiều yêu cầu. Vui lòng thử lại sau ${retryAfterSec} giây.`,
      },
      429,
      {
        ...corsHeaders,
        'Retry-After': String(retryAfterSec),
      },
    );
  }

  entry.count += 1;
  return null;
}

async function requirePrimaryAdminAccess(request, env, corsHeaders) {
  const access = await resolveD1CallerAccess(request, env);
  if (!access.authenticated || !access.isPrimaryAdmin) {
    return jsonResponse(
      {
        ok: false,
        error: 'Chức năng này chỉ dành cho tài khoản Quản trị chính đã đăng nhập.',
      },
      403,
      corsHeaders,
    );
  }
  return null;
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

async function handleTaxLookup(url, env, ctx, corsHeaders) {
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

  const hasSolver = hasAnyVisionCaptchaSolver(env);

  // Chế độ 3: Thuần VietQR (Nhanh, không cần CAPTCHA, luôn CHUA_XAC_THUC)
  if (provider === 'vietqr') {
    const vq = await lookupVietQR(cleanMst);
    const status = vq.ok ? 200 : vq.httpStatus || 502;
    delete vq.httpStatus;
    if (vq.ok && vq.found) {
      scheduleD1AutoUpsert(ctx, env, [taxLookupPayloadToD1Row(vq)]);
    }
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
            'Worker chưa bật tầng giải CAPTCHA nào (Workers AI [ai], GROQ_API_KEY, GEMINI_API_KEY hoặc CAPTCHA_SOLVER_URL) nên không thể giải CAPTCHA cổng Tổng cục Thuế.',
        }),
        503,
        corsHeaders,
      );
    }

    const gdt = await lookupGdt(cleanMst, entityType, env);
    const status = gdt.ok ? 200 : gdt.httpStatus || 502;
    delete gdt.httpStatus;
    if (gdt.ok && gdt.found) {
      scheduleD1AutoUpsert(ctx, env, [taxLookupPayloadToD1Row(gdt)]);
    }
    return jsonResponse(gdt, status, corsHeaders);
  }

  // Chế độ 1: HYBRID (Mặc định — GDT lấy trạng thái chính thức + VietQR làm đầy địa chỉ/tên)
  if (!hasSolver) {
    // Dự phòng an toàn khi Worker chưa bật bất kỳ tầng Vision AI / OCR nào
    const vq = await lookupVietQR(cleanMst);
    vq.warning =
      'Worker chưa bật tầng giải CAPTCHA nào (Workers AI, Groq, Gemini hoặc Custom Solver). Đã tạm dùng dữ liệu VietQR (Chưa xác thực trạng thái hoạt động thuế).';
    if (vq.ok && vq.found) {
      scheduleD1AutoUpsert(ctx, env, [taxLookupPayloadToD1Row(vq)]);
    }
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
        scheduleD1AutoUpsert(ctx, env, [taxLookupPayloadToD1Row(vq)]);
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
        scheduleD1AutoUpsert(ctx, env, [taxLookupPayloadToD1Row(merged)]);
        return jsonResponse(merged, 200, corsHeaders);
      }
    } catch {
      // Bỏ qua lỗi bổ sung VietQR, vẫn trả về nguyên vẹn kết quả GDT
    }
  }

  delete gdt.httpStatus;
  if (gdt.ok && gdt.found) {
    scheduleD1AutoUpsert(ctx, env, [taxLookupPayloadToD1Row(gdt)]);
  }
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

async function handleGdtSubmit(request, env, ctx, corsHeaders) {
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

    if (result.ok && result.found) {
      scheduleD1AutoUpsert(ctx, env, [taxLookupPayloadToD1Row(result)]);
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

    // Bước 3: Giải CAPTCHA Vision AI dự phòng 3 tầng (Tầng 0 Custom -> Tầng 1 Workers AI -> Tầng 2 Groq -> Tầng 3 Gemini)
    const solved = await solveCaptchaMultiTier(imageBase64, imageMimeType, env);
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
 * KIẾN TRÚC VISION AI DỰ PHÒNG 3 TẦNG GIẢI CAPTCHA (3-TIER VISION PIPELINE)
 * Tầng 0 (Tùy chọn)   : env.CAPTCHA_SOLVER_URL (Server OCR cục bộ)
 * Tầng 1 (Ưu tiên 1)  : Cloudflare Workers AI (env.AI.run — 0 VNĐ)
 * Tầng 2 (Dự phòng 1) : Groq Vision API (0 VNĐ, siêu nhanh)
 * Tầng 3 (Dự phòng 2) : Google Gemini Vision API (Flash)
 * ========================================================================== */

function parseModelList(rawValue, defaultList) {
  if (!rawValue || typeof rawValue !== 'string') return [...defaultList];
  const parsed = rawValue
    .split(/[,\n;]+/)
    .map((m) => m.trim())
    .filter(Boolean);
  return parsed.length > 0 ? [...new Set(parsed)] : [...defaultList];
}

function getCfAiVisionModels(env) {
  return parseModelList(env?.CF_AI_VISION_MODELS, DEFAULT_CF_AI_VISION_MODELS);
}

function getGroqVisionModels(env) {
  return parseModelList(env?.GROQ_VISION_MODELS, DEFAULT_GROQ_VISION_MODELS);
}

function getGeminiVisionModels(env) {
  const custom = env?.GEMINI_VISION_MODELS || env?.GEMINI_MODEL || '';
  return parseModelList(custom, DEFAULT_GEMINI_VISION_MODELS);
}

function collectGroqApiKeys(env) {
  const raw = [
    env?.GROQ_API_KEY,
    env?.GROQ_API_KEYS,
    env?.GROQ_API_KEY_2,
    env?.GROQ_API_KEY_3,
  ]
    .filter(Boolean)
    .flatMap((v) => String(v).split(/[,\n;]+/))
    .map((k) => k.trim())
    .filter(Boolean);
  return [...new Set(raw)];
}

function collectGeminiApiKeys(env) {
  const raw = [
    env?.GEMINI_API_KEY,
    env?.GEMINI_API_KEYS,
    env?.GEMINI_API_KEY_2,
    env?.GEMINI_API_KEY_3,
  ]
    .filter(Boolean)
    .flatMap((v) => String(v).split(/[,\n;]+/))
    .map((k) => k.trim())
    .filter(Boolean);
  return [...new Set(raw)];
}

function hasAnyVisionCaptchaSolver(env) {
  return Boolean(
    (env?.CAPTCHA_SOLVER_URL && String(env.CAPTCHA_SOLVER_URL).trim()) ||
      (env?.AI && typeof env.AI.run === 'function') ||
      collectGroqApiKeys(env).length > 0 ||
      collectGeminiApiKeys(env).length > 0,
  );
}

/**
 * Hậu xử lý dùng chung cho cả 3 tầng Vision AI:
 * 1. Xóa khối suy luận <think>...</think> (Gemma 4 / Qwen 3.8 / Reasoning models).
 * 2. Cắt markdown backticks, khoảng trắng, xuống dòng.
 * 3. Lọc ký tự chữ & số thường; nếu model viết dài hơn 5 ký tự thì tìm chuỗi đúng 5 ký tự ở cuối.
 * 4. Chỉ chấp nhận hợp lệ khi độ dài ĐÚNG BẰNG 5.
 */
function cleanCaptchaResult(rawText) {
  if (!rawText) return '';
  let text = String(rawText)
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think>[\s\S]*$/gi, ' ')
    .replace(/```[a-zA-Z0-9_-]*\r?\n/g, ' ')
    .replace(/```/g, ' ')
    .replace(/`/g, ' ')
    .trim();

  if (!text) return '';

  const compact = text.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (compact.length === 5) {
    return compact;
  }

  if (compact.length > 5) {
    const normalized = text.toLowerCase();
    const matches = [...normalized.matchAll(/(?:^|[^a-z0-9])([a-z0-9]{5})(?=$|[^a-z0-9])/g)];
    if (matches.length > 0) {
      return matches[matches.length - 1][1];
    }
  }

  return '';
}

function extractTextFromVisionResponse(result) {
  if (!result) return '';
  if (typeof result === 'string') return result;

  if (typeof result.response === 'string') return result.response;
  if (typeof result?.result?.response === 'string') return result.result.response;

  const choiceContent = result?.choices?.[0]?.message?.content;
  if (typeof choiceContent === 'string') return choiceContent;
  if (Array.isArray(choiceContent)) {
    return choiceContent
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }

  if (typeof result.text === 'string') return result.text;
  return '';
}

/**
 * Tầng 0 (Tùy chọn): Server OCR cục bộ (VD: FastAPI ddddocr)
 */
async function solveWithCustomSolver(env, imageBase64) {
  const customUrl = (env?.CAPTCHA_SOLVER_URL || '').trim();
  if (!customUrl) {
    return { ok: false, skipped: true, code: '', error: '' };
  }

  try {
    const res = await fetchWithTimeout(
      customUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64 }),
      },
      VISION_HTTP_TIMEOUT_MS,
    );
    if (!res.ok) {
      return {
        ok: false,
        skipped: false,
        code: '',
        error: `Custom Solver HTTP ${res.status}`,
      };
    }

    const contentType = res.headers.get('content-type') || '';
    let rawText = '';
    if (contentType.includes('application/json')) {
      const data = await res.json();
      rawText = String(data?.code ?? data?.text ?? data?.captcha ?? data?.result ?? '');
    } else {
      rawText = await res.text();
    }

    const cleaned = cleanCaptchaResult(rawText);
    if (cleaned.length === 5) {
      return { ok: true, skipped: false, code: cleaned, provider: 'custom', model: customUrl, error: '' };
    }
    return {
      ok: false,
      skipped: false,
      code: '',
      error: `Custom Solver trả về không đủ 5 ký tự hợp lệ.`,
    };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      code: '',
      error: `Custom Solver lỗi (${err?.name === 'AbortError' ? 'timeout 12s' : 'network'}).`,
    };
  }
}

/**
 * Tầng 1 (Ưu tiên số 1 — 0 VNĐ, không cần API Key ngoài): Cloudflare Workers AI (env.AI.run)
 */
async function solveWithWorkersAI(env, imageBase64, imageMimeType = 'image/png') {
  if (!env?.AI || typeof env.AI.run !== 'function') {
    return { ok: false, skipped: true, code: '', error: '', rateLimited: false, retryAfterSec: 0 };
  }

  const models = getCfAiVisionModels(env);
  const mime = imageMimeType && imageMimeType !== 'image/svg+xml' ? imageMimeType : 'image/png';
  const dataUri = `data:${mime};base64,${imageBase64}`;

  let lastError = '';
  let anyRateLimited = false;

  for (const model of models) {
    try {
      const result = await env.AI.run(model, {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: CAPTCHA_PROMPT },
              { type: 'image_url', image_url: { url: dataUri } },
            ],
          },
        ],
        temperature: 0,
        max_tokens: 128,
      });

      const rawText = extractTextFromVisionResponse(result);
      const cleaned = cleanCaptchaResult(rawText);
      if (cleaned.length === 5) {
        return {
          ok: true,
          skipped: false,
          code: cleaned,
          provider: 'workers-ai',
          model,
          error: '',
          rateLimited: false,
          retryAfterSec: 0,
        };
      }
      lastError = `Workers AI (${model}) trả về không đúng 5 ký tự.`;
    } catch (err) {
      const msg = String(err?.message || err || '');
      if (/429|rate limit|neurons|quota/i.test(msg)) {
        anyRateLimited = true;
      }
      lastError = `Workers AI (${model}): ${msg.slice(0, 140) || 'lỗi gọi model'}`;
    }
  }

  return {
    ok: false,
    skipped: false,
    code: '',
    error: lastError || 'Cloudflare Workers AI không giải được CAPTCHA.',
    rateLimited: anyRateLimited,
    retryAfterSec: anyRateLimited ? 20 : 0,
  };
}

/**
 * Tầng 2 (Dự phòng 1 — 0 VNĐ, siêu nhanh): Groq Vision API
 */
async function solveWithGroq(env, imageBase64, imageMimeType = 'image/png') {
  const groqKeys = collectGroqApiKeys(env);
  if (groqKeys.length === 0) {
    return { ok: false, skipped: true, code: '', error: '', rateLimited: false, retryAfterSec: 0 };
  }

  const models = getGroqVisionModels(env);
  const mime = imageMimeType && imageMimeType !== 'image/svg+xml' ? imageMimeType : 'image/png';
  const dataUri = `data:${mime};base64,${imageBase64}`;

  let lastError = '';
  let anyRateLimited = false;
  let minRetryAfterSec = 0;

  for (const model of models) {
    for (let idx = 0; idx < groqKeys.length; idx++) {
      const apiKey = groqKeys[idx];
      try {
        const res = await fetchWithTimeout(
          GROQ_CHAT_COMPLETIONS_URL,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              messages: [
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: CAPTCHA_PROMPT },
                    { type: 'image_url', image_url: { url: dataUri } },
                  ],
                },
              ],
              temperature: 0,
              max_tokens: 128,
            }),
          },
          VISION_HTTP_TIMEOUT_MS,
        );

        if (res.status === 429) {
          anyRateLimited = true;
          let rawMsg = '';
          try {
            const errJson = await res.json();
            rawMsg = String(errJson?.error?.message || '');
          } catch {
            // ignore
          }
          const retrySec = parseRetryAfterSeconds(rawMsg, res.headers.get('retry-after'), 20);
          if (minRetryAfterSec === 0 || (retrySec > 0 && retrySec < minRetryAfterSec)) {
            minRetryAfterSec = retrySec;
          }
          lastError = `Groq (${model}) chạm giới hạn tốc độ (429).`;
          continue;
        }

        if (!res.ok) {
          let apiErr = `Groq HTTP ${res.status} (${model})`;
          try {
            const errJson = await res.json();
            const msg = errJson?.error?.message;
            if (msg) apiErr = `Groq HTTP ${res.status} (${model}): ${String(msg).slice(0, 120)}`;
          } catch {
            // ignore
          }
          lastError = apiErr;
          // Lỗi 401/403 (key sai) -> thử key tiếp; lỗi 400/404 (model không hỗ trợ) -> nhảy sang model tiếp
          if (res.status === 401 || res.status === 403) continue;
          break;
        }

        const json = await res.json();
        const rawText = extractTextFromVisionResponse(json);
        const cleaned = cleanCaptchaResult(rawText);
        if (cleaned.length === 5) {
          return {
            ok: true,
            skipped: false,
            code: cleaned,
            provider: 'groq',
            model,
            error: '',
            rateLimited: false,
            retryAfterSec: 0,
          };
        }
        lastError = `Groq (${model}) trả về không đúng 5 ký tự.`;
        break;
      } catch (err) {
        lastError = `Groq (${model}) lỗi (${err?.name === 'AbortError' ? 'timeout 12s' : 'network'}).`;
        break;
      }
    }
  }

  return {
    ok: false,
    skipped: false,
    code: '',
    error: lastError || 'Groq Vision API không giải được CAPTCHA.',
    rateLimited: anyRateLimited,
    retryAfterSec: minRetryAfterSec || (anyRateLimited ? 20 : 0),
  };
}

/**
 * Tầng 3 (Dự phòng cuối): Google Gemini Vision API (hỗ trợ nhiều key & nhiều model Flash)
 */
async function solveWithGemini(env, imageBase64, imageMimeType = 'image/png') {
  const geminiKeys = collectGeminiApiKeys(env);
  if (geminiKeys.length === 0) {
    return { ok: false, skipped: true, code: '', error: '', rateLimited: false, retryAfterSec: 0 };
  }

  const models = getGeminiVisionModels(env);
  const mime = imageMimeType && imageMimeType !== 'image/svg+xml' ? imageMimeType : 'image/png';

  let lastError = '';
  let anyRateLimited = false;
  let minRetryAfterSec = 0;

  for (const model of models) {
    const geminiEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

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
                    { text: CAPTCHA_PROMPT },
                    {
                      inlineData: {
                        mimeType: mime,
                        data: imageBase64,
                      },
                    },
                  ],
                },
              ],
              generationConfig: {
                temperature: 0,
                maxOutputTokens: 128,
              },
            }),
          },
          VISION_HTTP_TIMEOUT_MS,
        );

        if (res.status === 429) {
          anyRateLimited = true;
          let rawMsg = '';
          try {
            const errJson = await res.json();
            rawMsg = String(errJson?.error?.message || '');
          } catch {
            // ignore
          }
          const retrySec = parseRetryAfterSeconds(rawMsg, res.headers.get('retry-after'), 45);
          if (minRetryAfterSec === 0 || (retrySec > 0 && retrySec < minRetryAfterSec)) {
            minRetryAfterSec = retrySec;
          }
          lastError = `Gemini (${model}) vượt giới hạn tốc độ (429).`;
          continue;
        }

        if (!res.ok) {
          let apiErr = `Gemini HTTP ${res.status} (${model})`;
          try {
            const errJson = await res.json();
            const msg = errJson?.error?.message;
            if (msg) apiErr = `Gemini HTTP ${res.status} (${model}): ${String(msg).slice(0, 120)}`;
          } catch {
            // ignore
          }
          lastError = apiErr;
          if (res.status === 401 || res.status === 403) continue;
          break;
        }

        const json = await res.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const candidateText = parts
          .filter((p) => !p?.thought && typeof p?.text === 'string')
          .map((p) => p.text)
          .join('');

        const cleaned = cleanCaptchaResult(candidateText);
        if (cleaned.length === 5) {
          return {
            ok: true,
            skipped: false,
            code: cleaned,
            provider: 'gemini',
            model,
            error: '',
            rateLimited: false,
            retryAfterSec: 0,
          };
        }
        const reason = json?.candidates?.[0]?.finishReason || 'INVALID_LENGTH';
        lastError = `Gemini (${model}) trả về không đủ 5 ký tự (${reason}).`;
        break;
      } catch (err) {
        lastError = `Gemini (${model}) lỗi (${err?.name === 'AbortError' ? 'timeout 12s' : 'network'}).`;
        break;
      }
    }
  }

  return {
    ok: false,
    skipped: false,
    code: '',
    error: lastError || 'Không gọi được Gemini API.',
    rateLimited: anyRateLimited,
    retryAfterSec: minRetryAfterSec || (anyRateLimited ? 45 : 0),
  };
}

/**
 * Bộ điều phối giải CAPTCHA dự phòng đa tầng tự động chuyển mạch:
 * Tầng 0 (Custom OCR) -> Tầng 1 (Workers AI) -> Tầng 2 (Groq Vision) -> Tầng 3 (Gemini Vision)
 */
async function solveCaptchaMultiTier(imageBase64, imageMimeType, env) {
  const tierErrors = [];
  let attemptedTiers = 0;
  let rateLimitedTiers = 0;
  let minRetryAfterSec = 0;

  const tiers = [
    () => solveWithCustomSolver(env, imageBase64),
    () => solveWithWorkersAI(env, imageBase64, imageMimeType),
    () => solveWithGroq(env, imageBase64, imageMimeType),
    () => solveWithGemini(env, imageBase64, imageMimeType),
  ];

  for (const runTier of tiers) {
    const res = await runTier();
    if (res.skipped) continue;
    attemptedTiers += 1;

    if (res.ok && res.code && res.code.length === 5) {
      return {
        code: res.code,
        provider: res.provider,
        model: res.model,
        error: '',
        rateLimited: false,
        retryAfterSec: 0,
      };
    }

    if (res.error) tierErrors.push(res.error);
    if (res.rateLimited) {
      rateLimitedTiers += 1;
      if (res.retryAfterSec > 0 && (minRetryAfterSec === 0 || res.retryAfterSec < minRetryAfterSec)) {
        minRetryAfterSec = res.retryAfterSec;
      }
    }
  }

  if (attemptedTiers === 0) {
    return {
      code: '',
      error:
        'Worker chưa bật tầng giải CAPTCHA nào (Workers AI [ai], GROQ_API_KEY, GEMINI_API_KEY hoặc CAPTCHA_SOLVER_URL).',
      rateLimited: false,
      retryAfterSec: 0,
    };
  }

  const allRateLimited = rateLimitedTiers > 0 && rateLimitedTiers === attemptedTiers;
  return {
    code: '',
    error: tierErrors.join(' | ') || 'Tất cả các tầng Vision AI đều không giải được CAPTCHA.',
    rateLimited: allRateLimited,
    retryAfterSec: allRateLimited ? minRetryAfterSec || 30 : 0,
  };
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
 * BỔ SUNG HỒ SƠ DOANH NGHIỆP ĐA NGUỒN: TRATENCONGTY + MASOTHUE (/api/enrich-company)
 * ========================================================================== */

function isAllowedTratencongtyUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'tratencongty.com' || parsed.hostname === 'www.tratencongty.com')
    );
  } catch {
    return false;
  }
}

function isAllowedMasothueUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'masothue.com' || parsed.hostname === 'www.masothue.com')
    );
  } catch {
    return false;
  }
}

function isCloudflareChallengeHtml(html, status) {
  if (status === 403 || status === 503 || status === 429) return true;
  const head = String(html || '').slice(0, 4000);
  return (
    /just a moment\.\.\./i.test(head) ||
    /attention required!\s*\|\s*cloudflare/i.test(head) ||
    /cf-browser-verification/i.test(head) ||
    /cdn-cgi\/challenge-platform/i.test(head) ||
    /enable javascript and cookies to continue/i.test(head)
  );
}

function sanitizeEnrichedPhone(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Loại bỏ số bị che trên masothue.com (VD: 091234xxxx, 0912***678, "Bị ẩn theo yêu cầu...")
  if (/[xX*#]|bị\s*ẩn|bi\s*an|đang\s*cập\s*nhật|dang\s*cap\s*nhat/i.test(s)) {
    return '';
  }
  let digits = s.replace(/\D/g, '');
  if (digits.startsWith('84') && digits.length >= 10 && digits.length <= 12) {
    digits = `0${digits.slice(2)}`;
  }
  if (digits.length < 9 || digits.length > 11) return '';
  if (!digits.startsWith('0')) return '';
  if (/^(1800|1900|000000)/.test(digits)) return '';
  return digits;
}

function sanitizeEnrichedEmail(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || /[*x]{3,}/i.test(s)) return '';
  const m = s.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  if (!m) return '';
  const email = m[0].toLowerCase();
  if (
    /@(?:tratencongty\.com|masothue\.com|example\.com|dkkd\.gov\.vn|mpi\.gov\.vn|gdt\.gov\.vn)$/i.test(
      email,
    )
  ) {
    return '';
  }
  return email;
}

function normalizeEnrichedDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    return `${iso[3].padStart(2, '0')}/${iso[2].padStart(2, '0')}/${iso[1]}`;
  }
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    return `${dmy[1].padStart(2, '0')}/${dmy[2].padStart(2, '0')}/${dmy[3]}`;
  }
  return '';
}

async function fetchMasothueSafe(targetUrl, options = {}, timeoutMs = 4500) {
  let currentUrl = targetUrl;
  let method = (options.method || 'GET').toUpperCase();
  let body = options.body;
  const baseHeaders = {
    'User-Agent': BROWSER_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
    Referer: `${MASOTHUE_ORIGIN}/`,
    ...(options.headers || {}),
  };

  for (let hop = 0; hop < 4; hop++) {
    if (!isAllowedMasothueUrl(currentUrl)) return null;
    const res = await fetchWithTimeout(
      currentUrl,
      {
        method,
        headers: baseHeaders,
        body: method === 'POST' ? body : undefined,
        redirect: 'manual',
      },
      timeoutMs,
    );

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return { res, finalUrl: currentUrl };
      try {
        await res.body?.cancel?.();
      } catch {
        // Bỏ qua lỗi hủy stream 3xx
      }
      let nextUrl = '';
      try {
        nextUrl = new URL(loc, currentUrl).toString();
      } catch {
        return null;
      }
      if (!isAllowedMasothueUrl(nextUrl)) return null;
      currentUrl = nextUrl;
      method = 'GET';
      body = undefined;
      continue;
    }

    return { res, finalUrl: currentUrl };
  }

  return null;
}

function parseMasothueProfileHtml(html, cleanMst) {
  const str = String(html || '');
  if (!str || !/table-taxinfo/i.test(str)) return null;

  const targetDigits = cleanMst.replace(/\D/g, '');
  const tableMatch = str.match(/<table[^>]*class=["'][^"']*table-taxinfo[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return null;
  const tableHtml = tableMatch[1];

  const rows = [];
  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;
  while ((trMatch = trRegex.exec(tableHtml)) !== null) {
    const rowHtml = trMatch[1];
    const cells = [];
    const tdRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let tdMatch;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      cells.push(tdMatch[1]);
    }
    if (cells.length >= 2) {
      rows.push({
        label: removeVietnameseTones(cleanHtmlText(cells[0])).toLowerCase().trim(),
        rawValueHtml: cells[1],
        value: cleanHtmlText(cells[1]).replace(/\s+/g, ' ').trim(),
      });
    }
  }

  // Kiểm tra chính xác MST trên trang hồ sơ (tránh ghép nhầm công ty khác)
  const mstRow = rows.find((r) => r.label.includes('ma so thue'));
  if (mstRow) {
    const foundDigits = mstRow.value.replace(/\D/g, '');
    if (foundDigits && foundDigits !== targetDigits) {
      return null;
    }
  } else if (!str.includes(cleanMst) && !str.replace(/\D/g, '').includes(targetDigits)) {
    return null;
  }

  const headerNameMatch =
    tableHtml.match(/<th[^>]*colspan=["']2["'][^>]*>([\s\S]*?)<\/th>/i) ||
    str.match(/<h1[^>]*class=["'][^"']*h1[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
  let tenChinhThuc = headerNameMatch ? cleanHtmlText(headerNameMatch[1]).trim() : '';
  if (tenChinhThuc) {
    // Bỏ tiền tố "0123456789 - " nếu lấy từ h1
    tenChinhThuc = tenChinhThuc.replace(new RegExp(`^${targetDigits}(?:-\\d{3})?\\s*[-–:]\\s*`, 'i'), '').trim();
  }

  const findRow = (pred) => rows.find((r) => pred(r.label));

  const tenQuocTeRow = findRow((l) => l.includes('ten quoc te'));
  const tenVietTatRow = findRow((l) => l.includes('ten viet tat'));
  const diaChiRow = findRow(
    (l) => l === 'dia chi' || l.includes('dia chi thue') || l.includes('dia chi tru so'),
  );
  const repRow = findRow((l) => l.includes('nguoi dai dien'));
  const phoneRow = findRow((l) => l.includes('dien thoai'));
  const emailRow = findRow((l) => l.includes('email') || l.includes('thu dien tu'));
  const dateRow = findRow((l) => l.includes('ngay hoat dong') || l.includes('ngay cap'));
  const taxOfficeRow = findRow((l) => l.includes('quan ly boi'));
  const typeRow = findRow((l) => l.includes('loai hinh'));
  const statusRow = findRow((l) => l.includes('tinh trang'));
  const industryRow = findRow(
    (l) => l.includes('nganh nghe chinh') || l.includes('nganh nghe kinh doanh'),
  );

  let nguoiDaiDien = '';
  if (repRow) {
    const repLinkMatch =
      repRow.rawValueHtml.match(/<span[^>]*itemprop=["']name["'][^>]*>([\s\S]*?)<\/span>/i) ||
      repRow.rawValueHtml.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
    nguoiDaiDien = (repLinkMatch ? cleanHtmlText(repLinkMatch[1]) : repRow.value)
      .split(/Ngoài ra|Cập nhật|Xem thêm/i)[0]
      .replace(/\s+/g, ' ')
      .trim();
    if (/^(đang cập nhật|chưa cập nhật|-|—)$/i.test(nguoiDaiDien)) {
      nguoiDaiDien = '';
    }
  }

  const cleanOptional = (val) => {
    const s = String(val || '').replace(/\s+/g, ' ').trim();
    if (!s || /^(đang cập nhật|chưa cập nhật|không có|-|—)$/i.test(s)) return '';
    return s;
  };

  const formatMainIndustry = (raw) => {
    const cleaned = cleanOptional(raw)
      .replace(/\s*\(ch[ií]nh\)\s*/gi, ' ')
      .replace(/\s*(?:Xem thêm|Chi tiết:).*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return '';
    const codeNameMatch = cleaned.match(/^(\d{4,5})\s*[-–:\s]\s*(.+)$/);
    const formatted = codeNameMatch
      ? `${codeNameMatch[1]} - ${codeNameMatch[2].trim()}`
      : cleaned;
    return formatted.slice(0, 300);
  };

  let nganhNgheChinh = formatMainIndustry(industryRow?.value);
  if (!nganhNgheChinh) {
    // Quét bảng "Ngành nghề kinh doanh" bên dưới table-taxinfo trên masothue.com (dòng chính thường in đậm <strong>/<b> hoặc gắn "(Chính)")
    const otherTableRegex = /<table[^>]*>([\s\S]*?)<\/table>/gi;
    let tblMatch;
    let firstCandidate = '';
    while ((tblMatch = otherTableRegex.exec(str)) !== null) {
      const fullTbl = tblMatch[0];
      if (/table-taxinfo/i.test(fullTbl)) continue;
      const tblInner = tblMatch[1];
      const normTblHeader = removeVietnameseTones(cleanHtmlText(tblInner.slice(0, 400))).toLowerCase();
      if (!normTblHeader.includes('nganh') && !/<td>\s*<strong>\s*<a[^>]*>\s*\d{4,5}\s*<\/a>/i.test(tblInner)) {
        continue;
      }

      const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let rm;
      while ((rm = rowRe.exec(tblInner)) !== null) {
        const tdCells = [];
        const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
        let tm;
        while ((tm = tdRe.exec(rm[1])) !== null) {
          tdCells.push(tm[1]);
        }
        if (tdCells.length < 2) continue;

        const codeText = cleanHtmlText(tdCells[0]).replace(/\s+/g, ' ').trim();
        const codeMatch = codeText.match(/^(\d{4,5})$/);
        if (!codeMatch) continue;

        const descText = cleanHtmlText(tdCells[1]).replace(/\s+/g, ' ').trim();
        if (!descText) continue;

        const formatted = formatMainIndustry(`${codeMatch[1]} - ${descText}`);
        if (!firstCandidate && formatted) {
          firstCandidate = formatted;
        }

        const isMain =
          /<(?:strong|b)\b/i.test(tdCells[0]) ||
          /<(?:strong|b)\b/i.test(tdCells[1]) ||
          /\(ch[ií]nh\)/i.test(descText);
        if (isMain && formatted) {
          nganhNgheChinh = formatted;
          break;
        }
      }
      if (nganhNgheChinh) break;
    }
    if (!nganhNgheChinh && firstCandidate) {
      nganhNgheChinh = firstCandidate;
    }
  }

  return {
    tenChinhThuc: cleanOptional(tenChinhThuc),
    tenQuocTe: cleanOptional(tenQuocTeRow?.value),
    tenVietTat: cleanOptional(tenVietTatRow?.value),
    nguoiDaiDien: cleanOptional(nguoiDaiDien),
    diaChi: cleanOptional(diaChiRow?.value),
    ngayDangKy: normalizeEnrichedDate(dateRow?.value),
    coQuanThue: cleanOptional(taxOfficeRow?.value),
    loaiHinh: cleanOptional(typeRow?.value),
    tinhTrangGoc: cleanOptional(statusRow?.value),
    nganhNgheChinh,
    soDienThoai: sanitizeEnrichedPhone(phoneRow?.value),
    email: sanitizeEnrichedEmail(emailRow?.value),
  };
}

async function enrichFromMasothue(cleanMst) {
  try {
    let profileUrl = '';
    let profileHtml = '';

    // Cách 1: Thử endpoint AJAX nhẹ của masothue.com để lấy thẳng URL hồ sơ doanh nghiệp
    try {
      const ajaxResult = await fetchMasothueSafe(
        `${MASOTHUE_ORIGIN}/Ajax/Search`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/javascript, */*; q=0.01',
            Origin: MASOTHUE_ORIGIN,
          },
          body: new URLSearchParams({
            q: cleanMst,
            type: 'auto',
            'force-search': '1',
          }).toString(),
        },
        3800,
      );
      if (ajaxResult?.res?.ok) {
        const ct = ajaxResult.res.headers.get('content-type') || '';
        const text = await ajaxResult.res.text();
        if (ct.includes('application/json') || text.trim().startsWith('{')) {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed.url === 'string' && parsed.url.trim()) {
            const candidate = new URL(parsed.url.trim(), MASOTHUE_ORIGIN).toString();
            if (isAllowedMasothueUrl(candidate)) {
              profileUrl = candidate;
            }
          }
        }
      }
    } catch {
      // Bỏ qua nếu Ajax/Search bị chặn hoặc timeout, chuyển sang tìm HTML chuẩn
    }

    // Cách 2: Nếu chưa có URL hồ sơ -> tìm qua /Search/?q={mst}&type=auto&force-search=1
    if (!profileUrl) {
      const searchResult = await fetchMasothueSafe(
        `${MASOTHUE_ORIGIN}/Search/?q=${encodeURIComponent(cleanMst)}&type=auto&force-search=1`,
        { method: 'GET' },
        4500,
      );
      if (!searchResult?.res) return null;
      const html = await searchResult.res.text();
      if (isCloudflareChallengeHtml(html, searchResult.res.status)) return null;

      if (/table-taxinfo/i.test(html)) {
        profileHtml = html;
      } else {
        const escapedMst = cleanMst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const linkRegex = new RegExp(
          `href=["']((?:https?:\\/\\/(?:www\\.)?masothue\\.com)?\\/${escapedMst}-[a-z0-9-]+)["']`,
          'i',
        );
        const match = html.match(linkRegex);
        if (match && match[1]) {
          const candidate = new URL(match[1], MASOTHUE_ORIGIN).toString();
          if (isAllowedMasothueUrl(candidate)) {
            profileUrl = candidate;
          }
        }
      }
    }

    if (!profileHtml && profileUrl) {
      const detailResult = await fetchMasothueSafe(profileUrl, { method: 'GET' }, 4500);
      if (!detailResult?.res) return null;
      const html = await detailResult.res.text();
      if (isCloudflareChallengeHtml(html, detailResult.res.status)) return null;
      profileHtml = html;
    }

    if (!profileHtml) return null;
    return parseMasothueProfileHtml(profileHtml, cleanMst);
  } catch {
    return null;
  }
}

async function enrichFromTratencongty(cleanMst) {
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
      4500,
    );
    if (!searchRes.ok) return null;

    const searchHtml = await searchRes.text();
    const linkMatch = searchHtml.match(
      /href=["'](https:\/\/www\.tratencongty\.com\/company\/[^"']+)["']/i,
    );
    if (!linkMatch || !linkMatch[1] || !isAllowedTratencongtyUrl(linkMatch[1])) {
      return null;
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
      4500,
    );
    if (!detailRes.ok) return null;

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
        /Đại diện pháp luật\s*:\s*([^:]{2,80}?)(?=\s+(?:Giám đốc|Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|Mã số thuế|Địa chỉ|Loại hình|Ngành nghề|$))/i,
      ) ||
      mainSection.match(
        /Giám đốc công ty\s*:\s*([^:]{2,80}?)(?=\s+(?:Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|Ngành nghề|$))/i,
      );

    const addrMatch = mainSection.match(
      /Địa chỉ\s*:\s*([^:]{5,240}?)(?=\s+(?:Đại diện pháp luật|Giám đốc|Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|Ngành nghề|$))/i,
    );

    const dateMatch =
      mainSection.match(/Ngày cấp giấy phép\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i) ||
      mainSection.match(/Ngày hoạt động\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);

    const typeMatch = mainSection.match(
      /Loại hình hoạt động\s*:\s*([^:]{3,100}?)(?=\s+(?:Mã số thuế|Địa chỉ|Đại diện pháp luật|Ngày cấp|Ngày hoạt động|Ngành nghề|$))/i,
    );

    const industryMatch =
      mainSection.match(
        /Ngành nghề chính\s*:\s*([^:]{3,280}?)(?=\s+(?:Ngành nghề|Đại diện pháp luật|Giám đốc|Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|Mã số thuế|Địa chỉ|Loại hình|Cơ quan thuế|$))/i,
      ) ||
      mainSection.match(
        /Ngành nghề kinh doanh\s*:\s*([^:]{3,280}?)(?=\s+(?:Đại diện pháp luật|Giám đốc|Ngày cấp|Ngày hoạt động|Điện thoại|Trạng thái|Mã số thuế|Địa chỉ|Loại hình|Cơ quan thuế|$))/i,
      );

    const phoneMatch = mainSection.match(
      /Điện thoại(?:\s+trụ sở)?\s*:\s*([0-9+().,\-\s]{8,24})/i,
    );

    const emailMatches = mainSection.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    const filteredEmail =
      emailMatches.find((e) => !/tratencongty|example\.com/i.test(e)) || '';

    const statusMatch = mainSection.match(
      /Trạng thái\s*:\s*([^:]{3,160}?)(?=\s+(?:Ngành nghề|Đại diện pháp luật|Giám đốc|Ngày cấp|Ngày hoạt động|Điện thoại|Mã số thuế|Địa chỉ|Loại hình|Cơ quan thuế|$))/i,
    );
    const rawTtcStatus = statusMatch ? statusMatch[1].replace(/\s+/g, ' ').trim() : '';
    const tinhTrangGoc =
      rawTtcStatus && !/^(đang cập nhật|chưa cập nhật|không có|-|—)$/i.test(rawTtcStatus)
        ? rawTtcStatus.slice(0, 180)
        : '';

    const rawTtcIndustry = industryMatch ? industryMatch[1].replace(/\s+/g, ' ').trim() : '';
    const nganhNgheChinh =
      rawTtcIndustry && !/^(đang cập nhật|chưa cập nhật|không có|-|—)$/i.test(rawTtcIndustry)
        ? rawTtcIndustry.slice(0, 300)
        : '';

    return {
      nguoiDaiDien: repMatch ? repMatch[1].replace(/\s+/g, ' ').trim() : '',
      diaChi: addrMatch ? addrMatch[1].replace(/\s+/g, ' ').trim() : '',
      ngayDangKy: dateMatch ? dateMatch[1].trim() : '',
      loaiHinh: typeMatch ? typeMatch[1].replace(/\s+/g, ' ').trim() : '',
      tinhTrangGoc,
      nganhNgheChinh,
      soDienThoai: sanitizeEnrichedPhone(phoneMatch ? phoneMatch[1] : ''),
      soDienThoaiImg,
      email: sanitizeEnrichedEmail(filteredEmail),
      emailImg,
    };
  } catch {
    return null;
  }
}

const DOANHNGHIEPBIZ_ORIGIN = 'https://doanhnghiep.biz';

function isAllowedDoanhNghiepBizUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'doanhnghiep.biz' || parsed.hostname === 'www.doanhnghiep.biz')
    );
  } catch {
    return false;
  }
}

function extractSchemaItemprop(html, propName) {
  const escaped = propName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(
    `itemprop=["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/(?:span|td|th|a|h1|h2|div|p)>`,
    'i',
  );
  const m = html.match(rx);
  if (!m || !m[1]) return '';
  return cleanHtmlText(m[1]).replace(/\s+/g, ' ').trim();
}

function normalizeEnrichedDateString(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const dmy = s.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmy) {
    return `${dmy[1].padStart(2, '0')}/${dmy[2].padStart(2, '0')}/${dmy[3]}`;
  }
  const ymd = s.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (ymd) {
    return `${ymd[3].padStart(2, '0')}/${ymd[2].padStart(2, '0')}/${ymd[1]}`;
  }
  return '';
}

async function enrichFromDoanhNghiepBiz(cleanMst) {
  try {
    const searchUrl = `${DOANHNGHIEPBIZ_ORIGIN}/tim-kiem/?timkiem=${encodeURIComponent(cleanMst)}`;
    const searchRes = await fetchWithTimeout(
      searchUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'vi-VN,vi;q=0.9',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      },
      4500,
    );
    if (!searchRes.ok) return null;

    const searchHtml = await searchRes.text();
    if (isCloudflareChallengeHtml(searchHtml, searchRes.status)) return null;

    const escapedMst = cleanMst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isBranchMst = cleanMst.includes('-');
    // Nếu tra MST 10 số thì không khớp nhầm chi nhánh dạng 0312494555-001-...
    const slugPattern = isBranchMst
      ? new RegExp(`href=["'](\\/${escapedMst}-[a-z0-9-]+)["']`, 'i')
      : new RegExp(`href=["'](\\/${escapedMst}-(?!\\d{3}(?:-|["']))[a-z0-9-]+)["']`, 'i');

    const linkMatch = searchHtml.match(slugPattern);
    if (!linkMatch || !linkMatch[1]) {
      return null;
    }

    const detailUrl = new URL(linkMatch[1], DOANHNGHIEPBIZ_ORIGIN).toString();
    if (!isAllowedDoanhNghiepBizUrl(detailUrl)) {
      return null;
    }

    // Dự phòng nhanh từ thẻ tìm kiếm phòng khi trang chi tiết chậm
    const cardIdx = searchHtml.indexOf(linkMatch[1]);
    const cardSnippet =
      cardIdx >= 0 ? cleanHtmlText(searchHtml.slice(cardIdx, cardIdx + 1200)) : '';
    const cardRepMatch = cardSnippet.match(
      /Người đại diện\s*:\s*([^:]{2,80}?)(?=\s+(?:Ngày hoạt động|Địa chỉ|Mã số thuế|Tình trạng|$))/i,
    );
    const cardDateMatch = cardSnippet.match(
      /Ngày hoạt động\s*:\s*(\d{1,2}[/-]\d{1,2}[/-]\d{4})/i,
    );

    let detailHtml = '';
    try {
      const detailRes = await fetchWithTimeout(
        detailUrl,
        {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            'Accept-Language': 'vi-VN,vi;q=0.9',
            Referer: searchUrl,
          },
        },
        4500,
      );
      if (detailRes.ok) {
        const html = await detailRes.text();
        if (!isCloudflareChallengeHtml(html, detailRes.status)) {
          detailHtml = html;
        }
      }
    } catch {
      detailHtml = '';
    }

    if (!detailHtml) {
      const fallbackRep = cardRepMatch ? cardRepMatch[1].replace(/\s+/g, ' ').trim() : '';
      const fallbackDate = normalizeEnrichedDateString(cardDateMatch ? cardDateMatch[1] : '');
      if (!fallbackRep && !fallbackDate) return null;
      return {
        tenChinhThuc: '',
        tenQuocTe: '',
        tenVietTat: '',
        nguoiDaiDien: fallbackRep,
        diaChi: '',
        ngayDangKy: fallbackDate,
        loaiHinh: '',
        coQuanThue: '',
        tinhTrangGoc: '',
        nganhNgheChinh: '',
        soDienThoai: '',
        email: '',
      };
    }

    const ownerRow = detailHtml.match(/<tr[^>]+itemprop=["']Owner["'][^>]*>([\s\S]*?)<\/tr>/i);
    const ownerSpan = ownerRow
      ? ownerRow[1].match(/<span[^>]+itemprop=["']Owner["'][^>]*>([\s\S]*?)<\/span>/i)
      : null;
    const rawOwner = ownerSpan
      ? cleanHtmlText(ownerSpan[1]).replace(/\s+/g, ' ').trim()
      : extractSchemaItemprop(detailHtml, 'Owner');
    const nguoiDaiDien =
      rawOwner && !/^(đang cập nhật|chưa cập nhật|không có|-|—)$/i.test(rawOwner)
        ? rawOwner.slice(0, 120)
        : cardRepMatch
          ? cardRepMatch[1].replace(/\s+/g, ' ').trim()
          : '';

    const rawName = extractSchemaItemprop(detailHtml, 'name');
    const rawAltName = extractSchemaItemprop(detailHtml, 'alternateName');
    const rawAddress = extractSchemaItemprop(detailHtml, 'address');
    const rawStatus = extractSchemaItemprop(detailHtml, 'Status');
    const rawClass = extractSchemaItemprop(detailHtml, 'BusinessClass');
    const rawLine = extractSchemaItemprop(detailHtml, 'BusinessLine');
    const rawPhone = extractSchemaItemprop(detailHtml, 'Phone');
    const rawIncDate =
      extractSchemaItemprop(detailHtml, 'IncorporatedDate') ||
      extractSchemaItemprop(detailHtml, 'StartDate') ||
      (cardDateMatch ? cardDateMatch[1] : '');

    const emailMatch = detailHtml.match(
      /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
    );
    const candidateEmail =
      emailMatch && !/doanhnghiep\.biz|example\.com/i.test(emailMatch[1]) ? emailMatch[1] : '';

    return {
      tenChinhThuc: rawName.slice(0, 260),
      tenQuocTe: rawAltName.slice(0, 240),
      tenVietTat: '',
      nguoiDaiDien,
      diaChi: rawAddress.slice(0, 400),
      ngayDangKy: normalizeEnrichedDateString(rawIncDate),
      loaiHinh: rawClass.slice(0, 120),
      coQuanThue: '',
      tinhTrangGoc:
        rawStatus && !/^(đang cập nhật|chưa cập nhật|không có|-|—)$/i.test(rawStatus)
          ? rawStatus.slice(0, 180)
          : '',
      nganhNgheChinh:
        rawLine && !/^(đang cập nhật|chưa cập nhật|không có|-|—)$/i.test(rawLine)
          ? rawLine.slice(0, 300)
          : '',
      soDienThoai: sanitizeEnrichedPhone(rawPhone),
      email: sanitizeEnrichedEmail(candidateEmail),
    };
  } catch {
    return null;
  }
}

async function handleEnrichCompany(request, url, env, ctx, corsHeaders) {
  const rawMst = (url.searchParams.get('mst') || '').trim();
  const cleanMst = normalizeMstInput(rawMst);
  if (!cleanMst) {
    return jsonResponse({ ok: false, error: 'Thiếu tham số mst hợp lệ.' }, 400, corsHeaders);
  }

  const [access, dnBizSettled, ttcSettled, mstSettled] = await Promise.all([
    resolveD1CallerAccess(request, env),
    enrichFromDoanhNghiepBiz(cleanMst).then(
      (value) => ({ status: 'fulfilled', value }),
      () => ({ status: 'rejected', value: null }),
    ),
    enrichFromTratencongty(cleanMst).then(
      (value) => ({ status: 'fulfilled', value }),
      () => ({ status: 'rejected', value: null }),
    ),
    enrichFromMasothue(cleanMst).then(
      (value) => ({ status: 'fulfilled', value }),
      () => ({ status: 'rejected', value: null }),
    ),
  ]);

  const dnBiz = dnBizSettled.status === 'fulfilled' ? dnBizSettled.value : null;
  const ttc = ttcSettled.status === 'fulfilled' ? ttcSettled.value : null;
  const mstSite = mstSettled.status === 'fulfilled' ? mstSettled.value : null;

  const sources = [];
  if (dnBiz) sources.push('doanhnghiep.biz');
  if (ttc) sources.push('tratencongty');
  if (mstSite) sources.push('masothue');

  const fullPhone = dnBiz?.soDienThoai || ttc?.soDienThoai || mstSite?.soDienThoai || '';
  const fullEmail = dnBiz?.email || ttc?.email || mstSite?.email || '';

  const fullRecord = {
    tenChinhThuc: mstSite?.tenChinhThuc || dnBiz?.tenChinhThuc || '',
    tenQuocTe: mstSite?.tenQuocTe || dnBiz?.tenQuocTe || '',
    tenVietTat: mstSite?.tenVietTat || dnBiz?.tenVietTat || '',
    nguoiDaiDien: dnBiz?.nguoiDaiDien || ttc?.nguoiDaiDien || mstSite?.nguoiDaiDien || '',
    diaChi: dnBiz?.diaChi || ttc?.diaChi || mstSite?.diaChi || '',
    ngayDangKy: dnBiz?.ngayDangKy || ttc?.ngayDangKy || mstSite?.ngayDangKy || '',
    loaiHinh: dnBiz?.loaiHinh || ttc?.loaiHinh || mstSite?.loaiHinh || '',
    coQuanThue: mstSite?.coQuanThue || dnBiz?.coQuanThue || '',
    tinhTrangGoc: mstSite?.tinhTrangGoc || dnBiz?.tinhTrangGoc || ttc?.tinhTrangGoc || '',
    nganhNgheChinh: mstSite?.nganhNgheChinh || dnBiz?.nganhNgheChinh || ttc?.nganhNgheChinh || '',
    soDienThoai: fullPhone,
    email: fullEmail,
  };

  if (sources.length > 0) {
    scheduleD1AutoUpsert(ctx, env, [
      {
        mst: cleanMst,
        ten: fullRecord.tenChinhThuc,
        diaChi: fullRecord.diaChi,
        daiDien: fullRecord.nguoiDaiDien,
        tinhTrang: fullRecord.tinhTrangGoc,
        loaiHinh: fullRecord.loaiHinh,
        ngayDk: fullRecord.ngayDangKy,
        nganhNghe: fullRecord.nganhNgheChinh,
        coQuanThue: fullRecord.coQuanThue,
        email: fullRecord.email,
        phone: fullRecord.soDienThoai,
      },
    ]);
  }

  // Zero-Trust RBAC: chỉ trả SĐT/Email về trình duyệt nếu tài khoản được cấp quyền tương ứng
  const payload = {
    ok: true,
    sources,
    tenChinhThuc: fullRecord.tenChinhThuc,
    tenQuocTe: fullRecord.tenQuocTe,
    tenVietTat: fullRecord.tenVietTat,
    nguoiDaiDien: fullRecord.nguoiDaiDien,
    diaChi: fullRecord.diaChi,
    ngayDangKy: fullRecord.ngayDangKy,
    loaiHinh: fullRecord.loaiHinh,
    coQuanThue: fullRecord.coQuanThue,
    tinhTrangGoc: fullRecord.tinhTrangGoc,
    nganhNgheChinh: fullRecord.nganhNgheChinh,
    soDienThoai: access.canViewPhone ? fullPhone : '',
    soDienThoaiImg: access.canViewPhone ? ttc?.soDienThoaiImg || '' : '',
    email: access.canViewEmail ? fullEmail : '',
    emailImg: access.canViewEmail ? ttc?.emailImg || '' : '',
  };

  return jsonResponse(payload, 200, corsHeaders);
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
      rawCookies = combined.split(/,(?=\s*[a-zA-Z0-9_.-]+=)/);
    }
  }

  const pairs = [];
  for (const raw of rawCookies) {
    const str = String(raw);
    // Bỏ qua cookie xóa phiên (expires quá khứ hoặc max-age=0)
    if (/\bmax-age\s*=\s*0\b/i.test(str) || /\bexpires\s*=\s*[^;]*(?:1970|1999|2000)/i.test(str)) {
      continue;
    }
    const firstPart = str.split(';')[0].trim();
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0 && firstPart.slice(eqIdx + 1).trim() !== '') {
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
        if (k && v !== '') map.set(k, v);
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

/* ============================================================================
 * MODULE QUÉT BỐ CÁO ĐIỆN TỬ ĐKKD (7 TAB ASP.NET WEBFORMS + PROXY PDF)
 * 100% Web Standard API — không dùng Node.js Buffer / cheerio
 * ========================================================================== */

const DKKD_TAB_CONFIG = {
  DANG_KY_MOI: {
    label: 'ĐĂNG KÝ MỚI',
    defaultNotice: 'Đăng ký mới',
    matchKeywords: ['dang ky moi'],
    excludeKeywords: ['thay doi'],
  },
  DANG_KY_THAY_DOI: {
    label: 'ĐĂNG KÝ THAY ĐỔI',
    defaultNotice: 'Đăng ký thay đổi',
    matchKeywords: ['dang ky thay doi'],
    excludeKeywords: ['thong bao'],
  },
  THONG_BAO_THAY_DOI: {
    label: 'THÔNG BÁO THAY ĐỔI',
    defaultNotice: 'Thông báo thay đổi',
    matchKeywords: ['thong bao thay doi'],
    excludeKeywords: [],
  },
  VI_PHAM_THU_HOI: {
    label: 'VI PHẠM/ THU HỒI',
    defaultNotice: 'Vi phạm / Thu hồi',
    matchKeywords: ['vi pham', 'thu hoi'],
    excludeKeywords: [],
  },
  GIAI_THE: {
    label: 'GIẢI THỂ',
    defaultNotice: 'Giải thể',
    matchKeywords: ['giai the'],
    excludeKeywords: [],
  },
  LOAI_KHAC: {
    label: 'LOẠI KHÁC',
    defaultNotice: 'Loại khác',
    matchKeywords: ['loai khac'],
    excludeKeywords: [],
  },
  HTX_TO_HOP_TAC: {
    label: 'HTX, LHHTX, CÁC ĐVTT VÀ TỔ HỢP TÁC',
    defaultNotice: 'HTX / Tổ hợp tác',
    matchKeywords: ['htx', 'to hop tac', 'lhhtx'],
    excludeKeywords: [],
  },
};

function dkkdHeaders(
  cookieHeader,
  isPost = false,
  sameOrigin = false,
  targetUrl = DKKD_ANNOUNCEMENTS_URL,
  refererUrl = '',
) {
  let originVal = DKKD_ORIGIN;
  try {
    originVal = new URL(targetUrl).origin;
  } catch {
    originVal = DKKD_ORIGIN;
  }

  const headers = {
    'User-Agent': BROWSER_UA,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': isPost || sameOrigin ? 'same-origin' : 'none',
    'Sec-Fetch-User': '?1',
    'Sec-Ch-Ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    'Sec-Ch-Ua-Mobile': '?0',
    'Sec-Ch-Ua-Platform': '"Windows"',
  };
  if (isPost || sameOrigin || refererUrl) {
    headers.Referer = refererUrl || targetUrl || DKKD_ANNOUNCEMENTS_URL;
  }
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }
  if (isPost) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    headers.Origin = originVal;
  }
  return headers;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeCookieInput(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

/**
 * Gửi request tới cổng ĐKKD có tự động giữ Cookie qua chuỗi 307 (BPC) -> 302 (fw_auth / TCS_VIBRIP3) -> 200 OK,
 * khóa chặt mọi bước chuyển hướng trong phạm vi *.dkkd.gov.vn và tự thử lại 1 lần nếu chạm HTTP 429.
 */
async function fetchDkkdWithCookies(targetUrl, options, initialCookie = '', timeoutMs = 12000) {
  let currentUrl = targetUrl;
  let method = (options.method || 'GET').toUpperCase();
  let body = options.body;
  let cookieHeader = sanitizeCookieInput(initialCookie || '');
  let sameOrigin = Boolean(options.sameOrigin);
  let refererUrl = options.referer || '';
  let rateRetryUsed = false;

  if (!isAllowedDkkdUrl(currentUrl)) {
    throw new Error('URL đích không thuộc tên miền chính thức dkkd.gov.vn.');
  }

  for (let hop = 0; hop < 7; hop++) {
    const isPost = method === 'POST';
    const res = await fetchWithTimeout(
      currentUrl,
      {
        method,
        headers: dkkdHeaders(cookieHeader, isPost, sameOrigin, currentUrl, refererUrl),
        ...(isPost && body !== undefined ? { body } : {}),
        redirect: 'manual',
      },
      timeoutMs,
    );

    const newCookies = extractCookieHeader(res.headers);
    if (newCookies) {
      cookieHeader = mergeCookieStrings(cookieHeader, newCookies);
    }

    const status = res.status;
    if (status === 429 && !rateRetryUsed) {
      rateRetryUsed = true;
      try {
        await res.arrayBuffer();
      } catch {
        // ignore
      }
      await sleepMs(2200);
      continue;
    }

    const location = res.headers.get('location');
    if (location && (status === 301 || status === 302 || status === 303 || status === 307 || status === 308)) {
      let nextUrl = '';
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        return { res, cookieHeader, finalUrl: currentUrl };
      }
      if (!isAllowedDkkdUrl(nextUrl)) {
        return { res, cookieHeader, finalUrl: currentUrl };
      }
      refererUrl = currentUrl;
      currentUrl = nextUrl;
      sameOrigin = true;
      // 301/302/303 chuyển về GET theo chuẩn trình duyệt; 307/308 giữ nguyên method & body
      if (status === 301 || status === 302 || status === 303) {
        method = 'GET';
        body = undefined;
      }
      // Đọc bỏ body redirect nhỏ để giải phóng kết nối sạch trên Cloudflare Worker
      try {
        await res.arrayBuffer();
      } catch {
        // ignore
      }
      continue;
    }

    return { res, cookieHeader, finalUrl: currentUrl };
  }

  throw new Error('Quá số lần chuyển hướng cookie từ cổng ĐKKD.');
}

function isDkkdBlockedHtml(status, html) {
  if (status === 403 || status === 429 || status === 503) return true;
  const sample = String(html || '').slice(0, 6000).toLowerCase();
  if (!sample) return true;
  if (
    sample.includes('just a moment') ||
    sample.includes('cf-browser-verification') ||
    sample.includes('access denied') ||
    sample.includes('truy cập bị từ chối') ||
    sample.includes('request rejected') ||
    sample.includes('incapsula') ||
    sample.includes('the requested url was rejected')
  ) {
    return true;
  }
  return false;
}

function extractAspNetFormFields(html) {
  const fields = {};
  const inputRegex = /<input\b[^>]*>/gi;
  let m;
  while ((m = inputRegex.exec(html)) !== null) {
    const tag = m[0];
    const typeMatch = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(tag);
    const type = (typeMatch ? typeMatch[1] : 'text').toLowerCase();
    // Giữ hidden + text (loại trừ submit/button/image/reset/checkbox/radio không chọn)
    if (type !== 'hidden' && type !== 'text') continue;
    const nameMatch = /\bname\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!nameMatch) continue;
    const valueMatch = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (!(nameMatch[1] in fields)) {
      fields[nameMatch[1]] = valueMatch ? decodeHtmlEntities(valueMatch[1]) : '';
    }
  }

  // Fallback trực tiếp cho các trường chuẩn nếu attribute không chuẩn thứ tự
  for (const key of ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION']) {
    if (!(key in fields)) {
      const re = new RegExp(
        `name\\s*=\\s*["']${key}["'][^>]*value\\s*=\\s*["']([^"']*)["']`,
        'i',
      );
      const found = re.exec(html);
      if (found) fields[key] = decodeHtmlEntities(found[1]);
    }
  }

  return fields;
}

function extractFormActionUrl(html, baseUrl) {
  const formMatch = /<form\b[^>]*\baction\s*=\s*["']([^"']+)["']/i.exec(html);
  if (!formMatch) return baseUrl;
  try {
    return new URL(decodeHtmlEntities(formMatch[1]), baseUrl).toString();
  } catch {
    return baseUrl;
  }
}

function findDkkdTabControl(html, tabId) {
  const cfg = DKKD_TAB_CONFIG[tabId];
  if (!cfg) return null;

  const matchesLabel = (rawText) => {
    const norm = removeVietnameseTones(rawText).toLowerCase().replace(/\s+/g, ' ').trim();
    if (!norm) return false;
    if (cfg.excludeKeywords.some((ex) => norm.includes(ex))) return false;
    return cfg.matchKeywords.some((kw) => norm.includes(kw));
  };

  // 1. Ưu tiên tuyệt đối thẻ <a> của thanh TAB ĐKKD (LnkActiveAnnType / RptProdGroups) để không khớp nhầm menu điều hướng
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const candidates = [];
  let m;
  while ((m = anchorRegex.exec(html)) !== null) {
    const attrs = m[1];
    const innerText = cleanHtmlText(m[2]);
    const titleMatch = /\btitle\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const labelText = innerText || (titleMatch ? decodeHtmlEntities(titleMatch[1]) : '');
    if (!matchesLabel(labelText)) continue;

    const decodedAttrs = decodeHtmlEntities(attrs);
    const pbMatch =
      /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(decodedAttrs);
    if (pbMatch) {
      const target = pbMatch[1];
      const isTabLink = /LnkActiveAnnType|RptProdGroups/i.test(target) || /LnkActiveAnnType/i.test(decodedAttrs);
      const isMenuLink = /Menu/i.test(target) || /AspNet-Menu-Link/i.test(decodedAttrs);
      if (isMenuLink && !isTabLink) continue;
      candidates.push({
        priority: isTabLink ? 0 : 1,
        kind: 'postback',
        eventTarget: target,
        eventArgument: pbMatch[2] || '',
        isActive: /\bactive\b|\bselected\b|\bcurrent\b/i.test(decodedAttrs),
      });
      continue;
    }
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(decodedAttrs);
    if (hrefMatch && !hrefMatch[1].startsWith('javascript:') && !hrefMatch[1].startsWith('#')) {
      try {
        candidates.push({
          priority: 2,
          kind: 'link',
          url: new URL(hrefMatch[1], DKKD_ANNOUNCEMENTS_URL).toString(),
        });
      } catch {
        // ignore
      }
    }
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => a.priority - b.priority);
    return candidates[0];
  }

  // 2. Tìm trong <input type="submit|button"> có value khớp nhãn TAB
  const inputRegex = /<input\b([^>]*)>/gi;
  while ((m = inputRegex.exec(html)) !== null) {
    const attrs = m[1];
    const typeMatch = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    const type = (typeMatch ? typeMatch[1] : '').toLowerCase();
    if (type !== 'submit' && type !== 'button') continue;
    const valMatch = /\bvalue\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const label = valMatch ? decodeHtmlEntities(valMatch[1]) : '';
    if (!matchesLabel(label)) continue;

    const pbMatch =
      /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(
        decodeHtmlEntities(attrs),
      );
    if (pbMatch) {
      return {
        kind: 'postback',
        eventTarget: pbMatch[1],
        eventArgument: pbMatch[2] || '',
      };
    }
    const nameMatch = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (nameMatch) {
      return {
        kind: 'submit',
        inputName: nameMatch[1],
        inputValue: label,
      };
    }
  }

  return null;
}

function findDkkdPageControl(html, targetPage) {
  const pageStr = String(targetPage);
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  let ellipsisNext = null;
  const pageNumbers = [];

  while ((m = anchorRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const text = cleanHtmlText(m[2]);
    const pbMatch =
      /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
    if (!pbMatch) continue;

    const eventTarget = pbMatch[1];
    const eventArg = pbMatch[2] || '';

    const argPageMatch = /^Page\$(\d+)$/i.exec(eventArg);
    if (argPageMatch) {
      const pNum = parseInt(argPageMatch[1], 10);
      pageNumbers.push(pNum);
      if (pNum === targetPage) {
        return { eventTarget, eventArgument: eventArg, exact: true };
      }
      if (text === '...' && pNum > 1) {
        ellipsisNext = { eventTarget, eventArgument: eventArg, jumpPage: pNum, exact: false };
      }
      continue;
    }

    if (text === pageStr && (/page/i.test(eventArg) || /pager|grid|gv|ann|list/i.test(eventTarget))) {
      return { eventTarget, eventArgument: eventArg, exact: true };
    }
  }

  // Nếu trang mục tiêu lớn hơn nhóm số đang hiển thị (vd trang 6+) và có nút "..." -> nhảy nhóm trang
  if (ellipsisNext && targetPage > Math.max(0, ...pageNumbers)) {
    return ellipsisNext;
  }

  return null;
}

function detectDkkdHasNextPage(html, currentPage) {
  if (findDkkdPageControl(html, currentPage + 1)) return true;
  const nextRegex =
    /<a\b[^>]*__doPostBack\s*\(\s*['"][^'"]+['"]\s*,\s*['"]Page\$(Next|Last|\d+)['"]\s*\)[^>]*>/i;
  return nextRegex.test(decodeHtmlEntities(html));
}

function isDkkdLoginPromptHtml(html) {
  return /goLogin=1|cần đăng nhập tài khoản để thực hiện tìm kiếm bố cáo|đăng nhập tài khoản để/i.test(
    String(html || ''),
  );
}

async function openDkkdTabSessionOnce(tabId, initialCookie = '') {
  const initStep = await fetchDkkdWithCookies(
    DKKD_ANNOUNCEMENTS_URL,
    { method: 'GET', sameOrigin: false },
    initialCookie,
    12000,
  );
  let cookieHeader = initStep.cookieHeader;
  let html = await initStep.res.text();

  if (isDkkdBlockedHtml(initStep.res.status, html)) {
    return {
      ok: false,
      code: 'DKKD_BLOCKED',
      error: `Cổng Bố cáo Điện tử ĐKKD từ chối truy cập từ IP máy chủ (HTTP ${initStep.res.status}). Hãy dùng chế độ Dự phòng (Copy/Paste hoặc Bookmarklet).`,
    };
  }

  let currentUrl = extractFormActionUrl(html, initStep.finalUrl || DKKD_ANNOUNCEMENTS_URL);

  // Trang mặc định mở lên đã là TAB 1 (DANG_KY_MOI) -> không cần POST thừa nếu yêu cầu DANG_KY_MOI
  const isDefaultTabAlreadyLoaded =
    tabId === 'DANG_KY_MOI' && /ctl00_C_CtlList_ctl02_DivNew/i.test(html);

  const tabControl = isDefaultTabAlreadyLoaded ? null : findDkkdTabControl(html, tabId);
  if (tabControl && !tabControl.isActive) {
    if (tabControl.kind === 'link' && tabControl.url) {
      const tabStep = await fetchDkkdWithCookies(
        tabControl.url,
        { method: 'GET', sameOrigin: true },
        cookieHeader,
        12000,
      );
      cookieHeader = tabStep.cookieHeader;
      html = await tabStep.res.text();
      if (isDkkdBlockedHtml(tabStep.res.status, html)) {
        return {
          ok: false,
          code: 'DKKD_BLOCKED',
          error: `Cổng ĐKKD từ chối khi chuyển TAB (HTTP ${tabStep.res.status}).`,
        };
      }
      currentUrl = extractFormActionUrl(html, tabStep.finalUrl || tabControl.url);
    } else if (tabControl.kind === 'postback' || tabControl.kind === 'submit') {
      const fields = extractAspNetFormFields(html);
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) {
        body.set(k, v);
      }
      if (tabControl.kind === 'postback') {
        body.set('__EVENTTARGET', tabControl.eventTarget);
        body.set('__EVENTARGUMENT', tabControl.eventArgument || '');
      } else {
        body.set('__EVENTTARGET', '');
        body.set('__EVENTARGUMENT', '');
        body.set(tabControl.inputName, tabControl.inputValue || '');
      }

      const postStep = await fetchDkkdWithCookies(
        currentUrl,
        { method: 'POST', body: body.toString(), sameOrigin: true },
        cookieHeader,
        12000,
      );
      cookieHeader = postStep.cookieHeader;
      html = await postStep.res.text();
      if (isDkkdBlockedHtml(postStep.res.status, html)) {
        return {
          ok: false,
          code: 'DKKD_BLOCKED',
          error: `Cổng ĐKKD chặn truy vấn chuyển TAB ${DKKD_TAB_CONFIG[tabId]?.label || tabId} (HTTP ${postStep.res.status}).`,
        };
      }
      currentUrl = extractFormActionUrl(html, postStep.finalUrl || currentUrl);
    }
  }

  return { ok: true, html, cookieHeader, currentUrl, currentPage: 1 };
}

async function openDkkdTabSession(tabId, initialCookie = '') {
  let lastResult = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 650));
    }
    try {
      const res = await openDkkdTabSessionOnce(tabId, initialCookie);
      if (res.ok) return res;
      lastResult = res;
    } catch (err) {
      lastResult = {
        ok: false,
        code: err?.name === 'AbortError' ? 'DKKD_TIMEOUT' : 'DKKD_BLOCKED',
        error:
          err?.name === 'AbortError'
            ? `Cổng ĐKKD phản hồi chậm khi mở TAB ${DKKD_TAB_CONFIG[tabId]?.label || tabId}.`
            : `Lỗi kết nối tới cổng ĐKKD khi mở TAB ${DKKD_TAB_CONFIG[tabId]?.label || tabId}.`,
      };
    }
  }
  return (
    lastResult || {
      ok: false,
      code: 'DKKD_BLOCKED',
      error: `Không mở được TAB ${DKKD_TAB_CONFIG[tabId]?.label || tabId}.`,
    }
  );
}

async function navigateDkkdSessionToPage(session, targetPage) {
  if (targetPage <= 1 || session.currentPage === targetPage) {
    return { ok: true, reached: true, loginRequiredForPagination: false };
  }

  // Cho phép tối đa 2 bước nhảy nếu cần nhấn "..." trước khi chọn đúng trang đích
  for (let hop = 0; hop < 3; hop++) {
    const pageControl = findDkkdPageControl(session.html, targetPage);
    if (!pageControl) {
      return { ok: true, reached: false, loginRequiredForPagination: false };
    }

    const fields = extractAspNetFormFields(session.html);
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) {
      body.set(k, v);
    }
    body.set('__EVENTTARGET', pageControl.eventTarget);
    body.set('__EVENTARGUMENT', pageControl.eventArgument);

    const pageStep = await fetchDkkdWithCookies(
      session.currentUrl,
      { method: 'POST', body: body.toString(), sameOrigin: true },
      session.cookieHeader,
      12000,
    );
    session.cookieHeader = pageStep.cookieHeader;
    const nextHtml = await pageStep.res.text();

    if (isDkkdBlockedHtml(pageStep.res.status, nextHtml)) {
      return {
        ok: false,
        code: 'DKKD_BLOCKED',
        error: `Cổng ĐKKD chặn chuyển sang trang ${targetPage} (HTTP ${pageStep.res.status}).`,
      };
    }

    if (isDkkdLoginPromptHtml(nextHtml)) {
      return {
        ok: true,
        reached: false,
        loginRequiredForPagination: true,
      };
    }

    session.html = nextHtml;
    session.currentUrl = extractFormActionUrl(nextHtml, pageStep.finalUrl || session.currentUrl);
    if (pageControl.exact) {
      session.currentPage = targetPage;
      return { ok: true, reached: true, loginRequiredForPagination: false };
    }
    // Nhảy qua nhóm "..." -> nghỉ ngắn rồi tiếp tục bấm đúng targetPage
    await sleepMs(250);
  }

  return { ok: true, reached: false, loginRequiredForPagination: false };
}

async function openDkkdPageState(tabId, page, initialCookie = '') {
  const session = await openDkkdTabSession(tabId, initialCookie);
  if (!session.ok) return session;

  if (page > 1) {
    const nav = await navigateDkkdSessionToPage(session, page);
    if (!nav.ok) return nav;
    if (nav.loginRequiredForPagination) {
      return {
        ok: true,
        html: '',
        cookieHeader: session.cookieHeader,
        currentUrl: session.currentUrl,
        loginRequiredForPagination: true,
      };
    }
  }

  return {
    ok: true,
    html: session.html,
    cookieHeader: session.cookieHeader,
    currentUrl: session.currentUrl,
    loginRequiredForPagination: false,
  };
}

function parseDkkdAnnouncementRows(html, tabId) {
  const cfg = DKKD_TAB_CONFIG[tabId] || { defaultNotice: '' };
  const items = [];
  const seenKeys = new Set();

  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;

  while ((trMatch = trRegex.exec(html)) !== null) {
    const rowHtml = trMatch[1];
    // Chỉ xử lý dòng có chứa MÃ SỐ DN / MSDN hoặc thẻ enterprise_code (TAB 7 HTX dùng ": 2200776555")
    const rowPlain = cleanHtmlText(rowHtml);
    const enterpriseCodeMatch =
      /<div[^>]*class\s*=\s*["'][^"']*enterprise_code[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(
        rowHtml,
      );
    const codeText = enterpriseCodeMatch ? cleanHtmlText(enterpriseCodeMatch[1]) : '';
    const mstMatch =
      /(?:M[ÃA]\s*S[ỐO]\s*DN|M[ÃA]\s*S[ỐO]\s*DOANH\s*NGHI[ỆE]P|MSDN|MST)\s*[:\-]?\s*(\d{10}(?:\s*-\s*\d{3})?)/i.exec(
        rowPlain,
      ) ||
      (codeText ? /(\d{10}(?:\s*-\s*\d{3})?)/.exec(codeText) : null);
    if (!mstMatch) continue;

    const mst = normalizeMstInput(mstMatch[1]);
    if (!mst || (mst.replace(/-/g, '').length !== 10 && mst.replace(/-/g, '').length !== 13)) {
      continue;
    }

    const cells = [];
    const tdRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      cells.push({
        html: tdMatch[1],
        text: cleanHtmlText(tdMatch[1]),
      });
    }

    if (cells.length < 2) continue;

    // 1. Thời gian (thường ở cột 1: VD 26/12/2026 12:13:57 SA)
    let thoiGian = '';
    for (const c of cells) {
      const dtMatch =
        /\b\d{1,2}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:SA|CH|AM|PM))?)?/i.exec(
          c.text,
        );
      if (dtMatch) {
        thoiGian = dtMatch[0].trim();
        break;
      }
    }

    // 2. Cột Tên doanh nghiệp + MÃ SỐ DN / HTX
    const enterpriseNameMatch =
      /<p[^>]*class\s*=\s*["'][^"']*enterprise_name[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(
        rowHtml,
      );
    const companyCellIndex = cells.findIndex(
      (c) =>
        /enterprise_code|enterprise_name/i.test(c.html) ||
        /(?:M[ÃA]\s*S[ỐO]\s*DN|MSDN|MST)\s*[:\-]?\s*\d{10}/i.test(c.text),
    );
    const companyCell = companyCellIndex >= 0 ? cells[companyCellIndex] : cells[1];
    let tenDoanhNghiep = enterpriseNameMatch
      ? cleanHtmlText(enterpriseNameMatch[1])
      : companyCell.text
          .replace(
            /(?:M[ÃA]\s*S[ỐO]\s*DN|M[ÃA]\s*S[ỐO]\s*DOANH\s*NGHI[ỆE]P|MSDN|MST)?\s*[:\-]?\s*\d{10}(?:\s*-\s*\d{3})?.*/i,
            '',
          )
          .replace(/\s+/g, ' ')
          .trim();

    // 3. Địa điểm (thường ở cột ngay sau cột Tên doanh nghiệp)
    let diaDiem = '';
    if (companyCellIndex >= 0 && cells[companyCellIndex + 1]) {
      diaDiem = cells[companyCellIndex + 1].text;
    } else if (cells.length >= 3) {
      diaDiem = cells[2].text;
    }

    // 4. Loại thông báo (cột sau Địa điểm)
    let loaiThongBao = cfg.defaultNotice;
    if (companyCellIndex >= 0 && cells[companyCellIndex + 2]) {
      const t = cells[companyCellIndex + 2].text;
      if (t && !/^xem$/i.test(t) && !/^tải/i.test(t)) {
        loaiThongBao = t;
      }
    } else if (cells.length >= 4 && cells[3].text && !/^xem$/i.test(cells[3].text)) {
      loaiThongBao = cells[3].text;
    }

    // 5. Link Xem / Postback PDF (thường nằm ở ô cuối cùng hoặc thẻ <a>/<input> trong dòng)
    let detailUrl = '';
    let pdfPostbackTarget = '';
    let pdfPostbackArg = '';
    let pdfInputName = '';

    const actionHtml = cells[cells.length - 1]?.html || rowHtml;
    const linkCandidates = [actionHtml, rowHtml];
    for (const frag of linkCandidates) {
      if (detailUrl || pdfPostbackTarget || pdfInputName) break;

      const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let am;
      while ((am = aRegex.exec(frag)) !== null) {
        const attrs = decodeHtmlEntities(am[1]);
        const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
        const pbM =
          /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
        if (pbM) {
          pdfPostbackTarget = pbM[1];
          pdfPostbackArg = pbM[2] || '';
          break;
        }
        if (hrefM && hrefM[1] && !hrefM[1].startsWith('#') && !hrefM[1].startsWith('javascript:')) {
          try {
            detailUrl = new URL(hrefM[1], DKKD_ANNOUNCEMENTS_URL).toString();
            break;
          } catch {
            // ignore
          }
        }
      }

      if (!detailUrl && !pdfPostbackTarget) {
        const inputImgM =
          /<input\b[^>]*type\s*=\s*["']?(?:image|submit|button)["']?[^>]*name\s*=\s*["']([^"']+)["'][^>]*>/i.exec(
            frag,
          ) ||
          /<input\b[^>]*name\s*=\s*["']([^"']+)["'][^>]*type\s*=\s*["']?(?:image|submit|button)["']?[^>]*>/i.exec(
            frag,
          );
        if (inputImgM) {
          pdfInputName = decodeHtmlEntities(inputImgM[1]);
        }
      }
    }

    const dedupeKey = `${mst}|${tabId}|${thoiGian}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    items.push({
      thoiGian: thoiGian || new Date().toLocaleDateString('vi-VN'),
      tenDoanhNghiep: tenDoanhNghiep || `Doanh nghiệp ${mst}`,
      mst,
      diaDiem,
      loaiThongBao,
      tabId,
      detailUrl,
      pdfPostbackTarget: pdfPostbackTarget || undefined,
      pdfPostbackArg: pdfPostbackArg || undefined,
      pdfInputName: pdfInputName || undefined,
    });
  }

  return items;
}

async function handleDkkdScan(request, url, env, corsHeaders) {
  let bodyPayload = {};
  if (request.method === 'POST') {
    try {
      bodyPayload = (await request.json()) || {};
    } catch {
      bodyPayload = {};
    }
  }

  const rawTab = String(
    bodyPayload.tab || url.searchParams.get('tab') || 'DANG_KY_MOI',
  )
    .trim()
    .toUpperCase();
  const tab = DKKD_TAB_CONFIG[rawTab] ? rawTab : 'DANG_KY_MOI';

  const rawPage = parseInt(
    String(bodyPayload.page ?? url.searchParams.get('page') ?? '1'),
    10,
  );
  const rawFromPage = parseInt(
    String(bodyPayload.fromPage ?? url.searchParams.get('fromPage') ?? rawPage),
    10,
  );
  const rawToPage = parseInt(
    String(bodyPayload.toPage ?? url.searchParams.get('toPage') ?? rawPage),
    10,
  );

  const fromPage = Number.isFinite(rawFromPage) ? Math.min(Math.max(rawFromPage, 1), 10) : 1;
  const toPage = Number.isFinite(rawToPage)
    ? Math.min(Math.max(rawToPage, fromPage), 10)
    : fromPage;

  const dkkdCookie = sanitizeCookieInput(
    bodyPayload.dkkdCookie || env?.DKKD_SESSION_COOKIE || '',
  );
  const rawStrategy = String(
    bodyPayload.scanStrategy ?? url.searchParams.get('scanStrategy') ?? 'default',
  )
    .trim()
    .toLowerCase();
  const scanStrategy = rawStrategy === 'multi_slice' ? 'multi_slice' : 'default';
  const rawSliceLimit = parseInt(
    String(bodyPayload.sliceLimit ?? url.searchParams.get('sliceLimit') ?? '6'),
    10,
  );
  const sliceLimit = Number.isFinite(rawSliceLimit)
    ? Math.min(Math.max(rawSliceLimit, 2), 8)
    : 6;

  try {
    const session = await openDkkdTabSession(tab, dkkdCookie);
    if (!session.ok) {
      return jsonResponse(
        {
          ok: false,
          code: session.code || 'DKKD_BLOCKED',
          tab,
          page: fromPage,
          error: session.error,
        },
        502,
        corsHeaders,
      );
    }

    const allItems = [];
    const seenGlobalKeys = new Set();
    const pagesScanned = [];
    let loginRequiredForPagination = false;
    let lastPageSignature = '';
    let lastPageNum = fromPage;
    let sliceSummary = null;

    // Chế độ Quét sâu không cần đăng nhập: Lấy Trang 1 toàn quốc + phân mảnh Trang 1 theo bộ lọc công khai (nếu cổng hỗ trợ)
    if (scanStrategy === 'multi_slice' && !dkkdCookie) {
      const baseItems = parseDkkdAnnouncementRows(session.html, tab);
      for (const item of baseItems) {
        const key = `${item.mst}|${item.tabId}|${item.thoiGian}`;
        if (seenGlobalKeys.has(key)) continue;
        seenGlobalKeys.add(key);
        allItems.push({ ...item, pageNumber: 1 });
      }
      if (allItems.length > 0) {
        pagesScanned.push(1);
      }

      sliceSummary = await scanDkkdTabWithPublicSlices(
        session,
        tab,
        sliceLimit,
        seenGlobalKeys,
      );
      if (sliceSummary.items.length > 0) {
        allItems.push(...sliceSummary.items);
      }
    } else {
      for (let targetPage = fromPage; targetPage <= toPage; targetPage++) {
        if (targetPage > session.currentPage) {
          if (targetPage > fromPage) {
            await sleepMs(350);
          }
          const nav = await navigateDkkdSessionToPage(session, targetPage);
          if (!nav.ok) {
            if (allItems.length > 0) {
              break;
            }
            return jsonResponse(
              {
                ok: false,
                code: nav.code || 'DKKD_BLOCKED',
                tab,
                page: targetPage,
                error: nav.error,
              },
              502,
              corsHeaders,
            );
          }

          if (nav.loginRequiredForPagination) {
            loginRequiredForPagination = true;
            break;
          }

          if (!nav.reached) {
            break;
          }
        }

        const pageItems = parseDkkdAnnouncementRows(session.html, tab);
        const pageSignature = pageItems
          .slice(0, 3)
          .map((x) => `${x.mst}|${x.thoiGian}`)
          .join('||');

        // Nếu cổng ĐKKD trả lại y hệt dữ liệu trang trước (không chuyển trang thực sự) -> dừng sạch
        if (targetPage > fromPage && pageSignature && pageSignature === lastPageSignature) {
          break;
        }

        let addedOnThisPage = 0;
        for (const item of pageItems) {
          const key = `${item.mst}|${item.tabId}|${item.thoiGian}`;
          if (seenGlobalKeys.has(key)) continue;
          seenGlobalKeys.add(key);
          allItems.push({ ...item, pageNumber: targetPage });
          addedOnThisPage += 1;
        }

        if (addedOnThisPage > 0) {
          pagesScanned.push(targetPage);
          lastPageSignature = pageSignature;
          lastPageNum = targetPage;
        } else if (targetPage > fromPage) {
          break;
        }

        if (targetPage < toPage && !detectDkkdHasNextPage(session.html, targetPage)) {
          break;
        }
      }
    }

    const loginNotice =
      'Cổng bocaodientu.dkkd.gov.vn yêu cầu đăng nhập tài khoản VNeID/ĐKKD để chuyển sang Trang 2 trở đi. Để quét trọn vẹn mà không cần đăng nhập, hãy dùng chế độ "Trang 1 mới nhất + Kho gom 24/7" (tự động gom liên tục mỗi 15 phút cả khi tắt máy), hoặc dán Cookie phiên ĐKKD nếu bạn có tài khoản.';

    if (loginRequiredForPagination && allItems.length === 0) {
      return jsonResponse(
        {
          ok: false,
          code: 'DKKD_LOGIN_REQUIRED',
          loginRequiredForPagination: true,
          tab,
          page: fromPage,
          pagesScanned: [],
          totalFound: 0,
          hasNextPage: false,
          items: [],
          error: loginNotice,
          scannedAt: new Date().toISOString(),
        },
        200,
        corsHeaders,
      );
    }

    if (allItems.length === 0) {
      const hasTable = /<table\b/i.test(session.html);
      return jsonResponse(
        {
          ok: false,
          code: hasTable ? 'DKKD_PARSE_ERROR' : 'DKKD_BLOCKED',
          tab,
          page: fromPage,
          pagesScanned: [],
          totalFound: 0,
          hasNextPage: false,
          items: [],
          error: hasTable
            ? `Không bóc tách được dòng bố cáo nào ở TAB ${DKKD_TAB_CONFIG[tab].label} (trang ${fromPage}). Cổng ĐKKD có thể vừa đổi cấu trúc HTML hoặc chưa có bản ghi.`
            : 'Cổng Bố cáo Điện tử ĐKKD không trả về bảng dữ liệu (có thể đang bảo trì hoặc chặn IP).',
        },
        200,
        corsHeaders,
      );
    }

    return jsonResponse(
      {
        ok: true,
        tab,
        page: lastPageNum,
        pagesScanned,
        requestedPages: toPage - fromPage + 1,
        scanStrategy,
        ...(sliceSummary
          ? {
              slicesAttempted: sliceSummary.attempted,
              slicesSucceeded: sliceSummary.succeeded,
              sliceAddedCount: sliceSummary.items.length,
              sliceLabels: sliceSummary.labels,
              sliceNote: sliceSummary.note,
            }
          : {}),
        totalFound: allItems.length,
        hasNextPage: !loginRequiredForPagination && detectDkkdHasNextPage(session.html, lastPageNum),
        loginRequiredForPagination,
        ...(loginRequiredForPagination
          ? { code: 'DKKD_LOGIN_REQUIRED', warning: loginNotice }
          : {}),
        items: allItems,
        scannedAt: new Date().toISOString(),
      },
      200,
      corsHeaders,
    );
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return jsonResponse(
      {
        ok: false,
        code: isTimeout ? 'DKKD_TIMEOUT' : 'DKKD_BLOCKED',
        tab,
        page: fromPage,
        error: isTimeout
          ? 'Quá thời gian kết nối tới bocaodientu.dkkd.gov.vn. Hãy thử lại hoặc dùng chế độ Dự phòng (Copy/Paste / Bookmarklet).'
          : 'Không thể kết nối tới bocaodientu.dkkd.gov.vn từ Cloudflare Worker. Hãy dùng chế độ Dự phòng (Copy/Paste hoặc Bookmarklet).',
      },
      isTimeout ? 504 : 502,
      corsHeaders,
    );
  }
}

function isAllowedDkkdUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    return host === 'dkkd.gov.vn' || host.endsWith('.dkkd.gov.vn');
  } catch {
    return false;
  }
}

function isPdfBuffer(arrayBuffer, contentType) {
  if (!arrayBuffer || arrayBuffer.byteLength < 64) return false;
  const bytes = new Uint8Array(arrayBuffer.slice(0, 8));
  // Header chuẩn %PDF-
  const hasPdfMagic =
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  if (hasPdfMagic) return true;
  return (contentType || '').toLowerCase().includes('application/pdf') && arrayBuffer.byteLength > 512;
}

function buildPdfBinaryResponse(buf, sourceLabel, corsHeaders) {
  return new Response(buf, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Cache-Control': 'no-store',
      'X-Dkkd-Pdf-Source': sourceLabel || 'direct',
      ...corsHeaders,
    },
  });
}

/* ============================================================================
 * LUỒNG TÌM KIẾM MST CÔNG KHAI TRÊN dichvuthongtin.dkkd.gov.vn -> TAB BỐ CÁO ĐIỆN TỬ -> PDF
 * Hoạt động 100% ở phiên khách "public" KHÔNG cần đăng nhập VNeID/ĐKKD
 * ========================================================================== */

function buildAspNetPostBody(html, extraFields = {}) {
  const fields = {
    ...extractAspNetFormFields(html),
    ...extractAspNetSelectDefaults(html),
    ...extraFields,
  };
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    body.set(k, String(v ?? ''));
  }
  return body;
}

function findPublicPortalSearchControls(html) {
  const inputRegex = /<input\b([^>]*)>/gi;
  let m;
  const textCandidates = [];
  const submitCandidates = [];

  while ((m = inputRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const typeM = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    const type = (typeM ? typeM[1] : 'text').toLowerCase();
    const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!nameM) continue;
    const name = nameM[1];
    const idM = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const id = idM ? idM[1] : '';
    const valM = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const value = valM ? valM[1] : '';
    const placeholderM = /\bplaceholder\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const placeholder = placeholderM ? placeholderM[1] : '';
    const clsM = /\bclass\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const cls = clsM ? clsM[1] : '';
    const normMeta = removeVietnameseTones(`${name} ${id} ${placeholder} ${cls}`).toLowerCase();

    if (type === 'text' || type === 'search') {
      let score = 0;
      if (/search|timkiem|keyword|header|ent|fldsearch|txtsearch/i.test(normMeta)) score += 35;
      if (/header|top|master|searchbox/i.test(normMeta)) score += 20;
      if (/doanh nghiep|ma so|mst|ten doanh nghiep/i.test(normMeta)) score += 25;
      if (/order|don hang|tham chieu|receipt/i.test(normMeta)) score -= 35;
      if (/captcha|password|user|email|phone|date|from|to/i.test(normMeta)) score -= 50;
      textCandidates.push({ name, id, score });
    } else if (type === 'submit' || type === 'button' || type === 'image') {
      const normBtn = removeVietnameseTones(`${name} ${id} ${value} ${cls}`).toLowerCase();
      let score = 0;
      if (normBtn.includes('tim kiem') || normBtn.includes('search') || normBtn.includes('btnsearch')) {
        score += 40;
      }
      if (/header|top|master|search/i.test(normBtn)) score += 20;
      if (/login|dang nhap|cart|gio hang|order|don hang/i.test(normBtn)) score -= 50;
      if (score > 0) {
        submitCandidates.push({ kind: type === 'image' ? 'image' : 'submit', name, value, score });
      }
    }
  }

  // Tìm thêm nút <a> TÌM KIẾM >> dùng __doPostBack
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((m = anchorRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const text = removeVietnameseTones(cleanHtmlText(m[2])).toLowerCase();
    const pbM = /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
    if (!pbM) continue;
    const norm = removeVietnameseTones(`${text} ${pbM[1]}`).toLowerCase();
    let score = 0;
    if (text.includes('tim kiem') || norm.includes('btnsearch') || norm.includes('lnksearch')) {
      score += 45;
    }
    if (/header|top|master|search/i.test(norm)) score += 15;
    if (/login|dang nhap|order|don hang/i.test(norm)) score -= 50;
    if (score > 0) {
      submitCandidates.push({
        kind: 'postback',
        eventTarget: pbM[1],
        eventArgument: pbM[2] || '',
        score,
      });
    }
  }

  textCandidates.sort((a, b) => b.score - a.score);
  submitCandidates.sort((a, b) => b.score - a.score);

  return {
    inputName: textCandidates[0]?.name || '',
    submit: submitCandidates[0] || null,
  };
}

function findPublicPortalEnterpriseDetailControl(html, cleanMst, currentUrl) {
  const mstDigits = cleanMst.replace(/\D/g, '');
  const mstRegex = new RegExp(mstDigits.replace(/(\d{10})(\d{3})/, '$1\\s*-?\\s*$2'));

  // 1. Tìm trong từng dòng <tr> / khối chứa đúng MST mục tiêu
  const blockRegex = /<(?:tr|li|div)\b[^>]*>([\s\S]{10,2500}?)<\/(?:tr|li|div)>/gi;
  const candidates = [];
  let bm;
  while ((bm = blockRegex.exec(html)) !== null) {
    const blockHtml = bm[1];
    if (!mstRegex.test(blockHtml)) continue;
    const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRegex.exec(blockHtml)) !== null) {
      const attrs = decodeHtmlEntities(am[1]);
      const text = cleanHtmlText(am[2]);
      const normText = removeVietnameseTones(text).toLowerCase();
      if (/dang nhap|login|gio hang|dat hang/.test(normText)) continue;

      const pbM = /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
      if (pbM) {
        let score = 40;
        if (/ent|comp|name|detail|info|ctllist|gv|grid/i.test(pbM[1])) score += 25;
        if (text.length >= 6) score += 10;
        candidates.push({
          kind: 'postback',
          eventTarget: pbM[1],
          eventArgument: pbM[2] || '',
          score,
        });
        continue;
      }

      const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (hrefM && hrefM[1] && !hrefM[1].startsWith('#') && !hrefM[1].startsWith('javascript:')) {
        try {
          const fullUrl = new URL(hrefM[1], currentUrl).toString();
          if (!isAllowedDkkdUrl(fullUrl)) continue;
          let score = 45;
          if (/enterprise|info|detail|search|public|entid|id=/i.test(fullUrl)) score += 30;
          if (/goLogin|login/i.test(fullUrl)) score -= 80;
          candidates.push({ kind: 'link', url: fullUrl, score });
        } catch {
          // ignore
        }
      }
    }
  }

  // 2. Fallback: link trực tiếp chứa EnterpriseInfo / EntId trên toàn trang
  if (candidates.length === 0) {
    const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRegex.exec(html)) !== null) {
      const attrs = decodeHtmlEntities(am[1]);
      const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (hrefM && hrefM[1] && !hrefM[1].startsWith('#') && !hrefM[1].startsWith('javascript:')) {
        if (/EnterpriseInfo|EnterpriseDetail|EntId=|ent_id=|Public\/Default\.aspx\?/i.test(hrefM[1])) {
          try {
            const fullUrl = new URL(hrefM[1], currentUrl).toString();
            if (isAllowedDkkdUrl(fullUrl) && !/goLogin|login/i.test(fullUrl)) {
              candidates.push({ kind: 'link', url: fullUrl, score: 50 });
            }
          } catch {
            // ignore
          }
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

function findPublicPortalBocaoTabControl(html, currentUrl) {
  const candidates = [];

  // 1. Thẻ <a> (VD: tab "BỐ CÁO ĐIỆN TỬ")
  const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const label = removeVietnameseTones(cleanHtmlText(m[2])).toLowerCase();
    if (!label.includes('bo cao dien tu') && !label.includes('bo cao')) continue;
    // Bỏ qua menu điều hướng trên cùng sang trang danh sách chung DefaultAnnouncements.aspx
    if (/DefaultAnnouncements\.aspx/i.test(attrs)) continue;

    const isActive =
      /\bclass\s*=\s*["'][^"']*(?:active|selected|current|tab-active)[^"']*["']/i.test(attrs);
    const pbM = /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
    if (pbM) {
      candidates.push({
        kind: 'postback',
        eventTarget: pbM[1],
        eventArgument: pbM[2] || '',
        isActive,
        score: label === 'bo cao dien tu' ? 100 : 70,
      });
      continue;
    }

    const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (hrefM && hrefM[1] && !hrefM[1].startsWith('#') && !hrefM[1].startsWith('javascript:')) {
      try {
        const fullUrl = new URL(hrefM[1], currentUrl).toString();
        if (isAllowedDkkdUrl(fullUrl) && !/DefaultAnnouncements\.aspx/i.test(fullUrl)) {
          candidates.push({
            kind: 'link',
            url: fullUrl,
            isActive,
            score: label === 'bo cao dien tu' ? 95 : 65,
          });
        }
      } catch {
        // ignore
      }
    }
  }

  // 2. Thẻ <input type="submit|button"> hoặc <li/div onclick="__doPostBack(...)">
  const inputRegex = /<input\b([^>]*)>/gi;
  while ((m = inputRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const typeM = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    const type = (typeM ? typeM[1] : '').toLowerCase();
    if (type !== 'submit' && type !== 'button') continue;
    const valM = /\bvalue\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const label = removeVietnameseTones(valM ? valM[1] : '').toLowerCase();
    if (!label.includes('bo cao dien tu') && !label.includes('bo cao')) continue;

    const pbM = /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
    if (pbM) {
      candidates.push({
        kind: 'postback',
        eventTarget: pbM[1],
        eventArgument: pbM[2] || '',
        isActive: false,
        score: label === 'bo cao dien tu' ? 95 : 65,
      });
      continue;
    }

    const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (nameM) {
      candidates.push({
        kind: 'submit',
        inputName: nameM[1],
        inputValue: valM ? valM[1] : '',
        isActive: false,
        score: label === 'bo cao dien tu' ? 90 : 60,
      });
    }
  }

  const tagPbRegex = /<(?:li|div|span|button)\b([^>]*__doPostBack[^>]*)>([\s\S]{0,160}?)<\/(?:li|div|span|button)>/gi;
  while ((m = tagPbRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const label = removeVietnameseTones(cleanHtmlText(m[2])).toLowerCase();
    if (!label.includes('bo cao dien tu') && !label.includes('bo cao')) continue;
    const pbM = /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
    if (pbM) {
      candidates.push({
        kind: 'postback',
        eventTarget: pbM[1],
        eventArgument: pbM[2] || '',
        isActive: /\bclass\s*=\s*["'][^"']*(?:active|selected|current)[^"']*["']/i.test(attrs),
        score: label === 'bo cao dien tu' ? 90 : 60,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

function extractPublicPortalPdfTriggers(html, currentUrl, opts = {}) {
  const { cleanMst = '', tab = '', loaiThongBao = '', thoiGian = '' } = opts;
  const targetNoticeNorm = removeVietnameseTones(
    loaiThongBao || DKKD_TAB_CONFIG[tab]?.defaultNotice || '',
  )
    .toLowerCase()
    .trim();
  const targetDateMatch = String(thoiGian || '').match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/);
  const targetDate = targetDateMatch ? targetDateMatch[0] : '';
  const mstDigits = cleanMst.replace(/\D/g, '');

  const triggers = [];
  const seenSig = new Set();

  const pushTrigger = (trig, rowMeta, rowIndex) => {
    const sig =
      trig.kind === 'link'
        ? `link:${trig.url}`
        : trig.kind === 'postback'
          ? `pb:${trig.eventTarget}|${trig.eventArgument}`
          : `in:${trig.inputName}`;
    if (seenSig.has(sig)) return;
    seenSig.add(sig);

    let score = Math.max(0, 40 - rowIndex * 4); // Ưu tiên dòng mới nhất ở trên cùng
    if (trig.looksLikePdf) score += 45;
    if (mstDigits && rowMeta.normText.includes(mstDigits)) score += 20;
    if (targetDate && rowMeta.rawText.includes(targetDate)) score += 25;
    if (targetNoticeNorm && rowMeta.normText.includes(targetNoticeNorm)) score += 18;
    // Ưu tiên nhóm Thay đổi / Đăng ký mới (luôn chứa SĐT & Email đầy đủ nhất)
    if (rowMeta.normText.includes('thay doi') || rowMeta.normText.includes('dang ky moi')) {
      score += 10;
    }

    triggers.push({ ...trig, score, rowIndex });
  };

  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;
  let rowIndex = 0;

  while ((trMatch = trRegex.exec(html)) !== null) {
    const rowHtml = trMatch[1];
    if (/<th[\s>]/i.test(rowHtml)) continue;
    const rowText = cleanHtmlText(rowHtml);
    const normRowText = removeVietnameseTones(rowText).toLowerCase();

    const looksLikeAnnouncementRow =
      /\b\d{1,2}\/\d{1,2}\/\d{4}\b/.test(rowText) ||
      /pdf|bo cao|dang ky moi|thay doi|giai the|vi pham|ma so dn/.test(normRowText) ||
      (mstDigits && rowText.replace(/\D/g, '').includes(mstDigits));
    if (!looksLikeAnnouncementRow) continue;

    const rowMeta = { rawText: rowText, normText: normRowText };
    let foundInRow = false;

    // 1. <input type="image|submit|button"> (rất phổ biến cho icon PDF đỏ trên ASP.NET WebForms)
    const inputRegex = /<input\b([^>]*)>/gi;
    let im;
    while ((im = inputRegex.exec(rowHtml)) !== null) {
      const attrs = decodeHtmlEntities(im[1]);
      const typeM = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
      const type = (typeM ? typeM[1] : '').toLowerCase();
      if (type !== 'image' && type !== 'submit' && type !== 'button') continue;
      const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (!nameM) continue;
      const valM = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(attrs);
      const looksLikePdf = /pdf|download|view|export|print|gazette|ann|file|btnpdf|imgpdf/i.test(attrs);
      pushTrigger(
        {
          kind: type === 'image' ? 'image_input' : 'submit_input',
          inputName: nameM[1],
          inputValue: valM ? valM[1] : '',
          looksLikePdf,
        },
        rowMeta,
        rowIndex,
      );
      foundInRow = true;
    }

    // 2. <a ...> chứa __doPostBack hoặc href tải PDF hoặc onclick window.open(...)
    const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRegex.exec(rowHtml)) !== null) {
      const attrs = decodeHtmlEntities(am[1]);
      const inner = am[2] || '';
      const combined = `${attrs} ${inner}`;
      const looksLikePdf = /pdf|download|getfile|viewpdf|export|gazette|ann|xem|tai/i.test(combined);
      if (/goLogin|login|dat hang|order|cart/i.test(combined)) continue;

      const pbM = /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
      if (pbM) {
        pushTrigger(
          {
            kind: 'postback',
            eventTarget: pbM[1],
            eventArgument: pbM[2] || '',
            looksLikePdf,
          },
          rowMeta,
          rowIndex,
        );
        foundInRow = true;
        continue;
      }

      const openM = /window\.open\s*\(\s*['"]([^'"]+)['"]/i.exec(attrs);
      if (openM && openM[1]) {
        try {
          const fullUrl = new URL(openM[1], currentUrl).toString();
          if (isAllowedDkkdUrl(fullUrl)) {
            pushTrigger({ kind: 'link', url: fullUrl, looksLikePdf: true }, rowMeta, rowIndex);
            foundInRow = true;
            continue;
          }
        } catch {
          // ignore
        }
      }

      const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (hrefM && hrefM[1] && !hrefM[1].startsWith('#') && !hrefM[1].startsWith('javascript:')) {
        try {
          const fullUrl = new URL(hrefM[1], currentUrl).toString();
          if (isAllowedDkkdUrl(fullUrl) && (looksLikePdf || /pdf|file|download|gazette|ann/i.test(fullUrl))) {
            pushTrigger({ kind: 'link', url: fullUrl, looksLikePdf }, rowMeta, rowIndex);
            foundInRow = true;
          }
        } catch {
          // ignore
        }
      }
    }

    if (foundInRow) rowIndex += 1;
  }

  triggers.sort((a, b) => b.score - a.score);
  return triggers;
}

function extractEmbeddedPdfUrlFromHtml(html, baseUrl) {
  const patterns = [
    /(?:src|href|data)\s*=\s*["']([^"']*(?:\.pdf|Download|GetFile|ViewPdf|ExportPdf|GetPdf)[^"']*)["']/i,
    /window\.open\s*\(\s*["']([^"']*(?:\.pdf|Download|GetFile|ViewPdf|ExportPdf|GetPdf)[^"']*)["']/i,
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (!m || !m[1]) continue;
    try {
      const candidate = new URL(decodeHtmlEntities(m[1]), baseUrl).toString();
      if (isAllowedDkkdUrl(candidate) && !/goLogin|login/i.test(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return '';
}

async function executePublicPortalPdfTrigger(trigger, session) {
  let step;
  if (trigger.kind === 'link') {
    step = await fetchDkkdWithCookies(
      trigger.url,
      { method: 'GET', sameOrigin: true, referer: session.currentUrl },
      session.cookieHeader,
      12000,
    );
  } else if (trigger.kind === 'postback') {
    const body = buildAspNetPostBody(session.html, {
      __EVENTTARGET: trigger.eventTarget,
      __EVENTARGUMENT: trigger.eventArgument || '',
    });
    step = await fetchDkkdWithCookies(
      session.actionUrl,
      { method: 'POST', body: body.toString(), sameOrigin: true, referer: session.currentUrl },
      session.cookieHeader,
      12000,
    );
  } else if (trigger.kind === 'image_input') {
    const body = buildAspNetPostBody(session.html, {
      __EVENTTARGET: '',
      __EVENTARGUMENT: '',
      [`${trigger.inputName}.x`]: '8',
      [`${trigger.inputName}.y`]: '8',
    });
    step = await fetchDkkdWithCookies(
      session.actionUrl,
      { method: 'POST', body: body.toString(), sameOrigin: true, referer: session.currentUrl },
      session.cookieHeader,
      12000,
    );
  } else {
    const body = buildAspNetPostBody(session.html, {
      __EVENTTARGET: '',
      __EVENTARGUMENT: '',
      [trigger.inputName]: trigger.inputValue || '',
    });
    step = await fetchDkkdWithCookies(
      session.actionUrl,
      { method: 'POST', body: body.toString(), sameOrigin: true, referer: session.currentUrl },
      session.cookieHeader,
      12000,
    );
  }

  const ct = step.res.headers.get('content-type') || '';
  const buf = await step.res.arrayBuffer();
  if (step.res.ok && isPdfBuffer(buf, ct)) {
    return { ok: true, buffer: buf };
  }

  if (step.res.ok && ct.includes('text/html')) {
    const respHtml = new TextDecoder().decode(buf);
    const embeddedUrl = extractEmbeddedPdfUrlFromHtml(respHtml, step.finalUrl || session.currentUrl);
    if (embeddedUrl) {
      const subStep = await fetchDkkdWithCookies(
        embeddedUrl,
        { method: 'GET', sameOrigin: true, referer: step.finalUrl || session.currentUrl },
        step.cookieHeader,
        12000,
      );
      const subBuf = await subStep.res.arrayBuffer();
      if (subStep.res.ok && isPdfBuffer(subBuf, subStep.res.headers.get('content-type') || '')) {
        return { ok: true, buffer: subBuf };
      }
    }
    if (isDkkdLoginPromptHtml(respHtml)) {
      return { ok: false, loginRequired: true };
    }
  }

  return { ok: false, loginRequired: false };
}

/**
 * Tự động hóa luồng công khai 0 cần đăng nhập trên dichvuthongtin.dkkd.gov.vn:
 * 1) Mở phiên khách public -> 2) Tìm chính xác MST ở ô Tìm doanh nghiệp ->
 * 3) Mở hồ sơ Thông tin cơ bản -> 4) Chuyển tab BỐ CÁO ĐIỆN TỬ -> 5) Tải PDF mới nhất.
 */
async function fetchDkkdPdfViaPublicPortalSearch(cleanMst, opts = {}) {
  const { tab = '', loaiThongBao = '', thoiGian = '', dkkdCookie = '' } = opts;

  // Bước 1: Mở phiên khách công khai tại dichvuthongtin.dkkd.gov.vn
  let html = '';
  let cookieHeader = sanitizeCookieInput(dkkdCookie || '');
  let currentUrl = '';
  let lastFailReason = 'Không thể mở cổng dichvuthongtin.dkkd.gov.vn.';

  for (const entryUrl of DKKD_PUBLIC_PORTAL_URLS) {
    try {
      const initStep = await fetchDkkdWithCookies(
        entryUrl,
        { method: 'GET', sameOrigin: false },
        cookieHeader,
        10000,
      );
      const text = await initStep.res.text();
      if (initStep.res.ok && !isDkkdBlockedHtml(initStep.res.status, text)) {
        html = text;
        cookieHeader = initStep.cookieHeader;
        currentUrl = initStep.finalUrl || entryUrl;
        break;
      }
      lastFailReason = `Cổng dichvuthongtin.dkkd.gov.vn phản hồi HTTP ${initStep.res.status}.`;
    } catch (err) {
      lastFailReason =
        err?.name === 'AbortError'
          ? 'Quá thời gian kết nối tới dichvuthongtin.dkkd.gov.vn.'
          : 'Lỗi kết nối tới dichvuthongtin.dkkd.gov.vn.';
    }
  }

  if (!html) {
    return { ok: false, code: 'PUBLIC_PORTAL_UNAVAILABLE', error: lastFailReason };
  }

  // Bước 2: Tìm ô "Tìm doanh nghiệp" và gửi truy vấn MST
  const searchControls = findPublicPortalSearchControls(html);
  if (!searchControls.inputName) {
    return {
      ok: false,
      code: 'PUBLIC_SEARCH_FORM_MISSING',
      error: 'Không tìm thấy ô tìm kiếm doanh nghiệp công khai trên dichvuthongtin.dkkd.gov.vn.',
    };
  }

  const searchActionUrl = extractFormActionUrl(html, currentUrl);
  const searchExtra = { [searchControls.inputName]: cleanMst };
  if (searchControls.submit?.kind === 'postback') {
    searchExtra.__EVENTTARGET = searchControls.submit.eventTarget;
    searchExtra.__EVENTARGUMENT = searchControls.submit.eventArgument || '';
  } else if (searchControls.submit?.kind === 'image') {
    searchExtra.__EVENTTARGET = '';
    searchExtra.__EVENTARGUMENT = '';
    searchExtra[`${searchControls.submit.name}.x`] = '8';
    searchExtra[`${searchControls.submit.name}.y`] = '8';
  } else if (searchControls.submit?.kind === 'submit') {
    searchExtra.__EVENTTARGET = '';
    searchExtra.__EVENTARGUMENT = '';
    searchExtra[searchControls.submit.name] = searchControls.submit.value || '';
  } else {
    searchExtra.__EVENTTARGET = searchControls.inputName;
    searchExtra.__EVENTARGUMENT = '';
  }

  const searchStep = await fetchDkkdWithCookies(
    searchActionUrl,
    {
      method: 'POST',
      body: buildAspNetPostBody(html, searchExtra).toString(),
      sameOrigin: true,
      referer: currentUrl,
    },
    cookieHeader,
    11000,
  );
  cookieHeader = searchStep.cookieHeader;
  html = await searchStep.res.text();
  currentUrl = searchStep.finalUrl || searchActionUrl;

  if (isDkkdBlockedHtml(searchStep.res.status, html)) {
    return {
      ok: false,
      code: 'DKKD_BLOCKED',
      error: `Cổng dichvuthongtin.dkkd.gov.vn tạm chặn tìm kiếm MST ${cleanMst} (HTTP ${searchStep.res.status}).`,
    };
  }

  // Bước 3: Nếu kết quả trả về là danh sách doanh nghiệp (chưa mở thẳng trang Thông tin cơ bản có tab Bố cáo điện tử) -> bấm mở hồ sơ khớp MST
  let bocaoTab = findPublicPortalBocaoTabControl(html, currentUrl);
  if (!bocaoTab) {
    const detailCtrl = findPublicPortalEnterpriseDetailControl(html, cleanMst, currentUrl);
    if (detailCtrl) {
      let detailStep;
      if (detailCtrl.kind === 'link') {
        detailStep = await fetchDkkdWithCookies(
          detailCtrl.url,
          { method: 'GET', sameOrigin: true, referer: currentUrl },
          cookieHeader,
          11000,
        );
      } else {
        const detailAction = extractFormActionUrl(html, currentUrl);
        const body = buildAspNetPostBody(html, {
          __EVENTTARGET: detailCtrl.eventTarget,
          __EVENTARGUMENT: detailCtrl.eventArgument || '',
        });
        detailStep = await fetchDkkdWithCookies(
          detailAction,
          { method: 'POST', body: body.toString(), sameOrigin: true, referer: currentUrl },
          cookieHeader,
          11000,
        );
      }
      cookieHeader = detailStep.cookieHeader;
      const detailHtml = await detailStep.res.text();
      if (detailStep.res.ok && !isDkkdBlockedHtml(detailStep.res.status, detailHtml)) {
        html = detailHtml;
        currentUrl = detailStep.finalUrl || currentUrl;
        bocaoTab = findPublicPortalBocaoTabControl(html, currentUrl);
      }
    }
  }

  // Bước 4: Chuyển sang tab "BỐ CÁO ĐIỆN TỬ"
  if (bocaoTab && !bocaoTab.isActive) {
    let tabStep;
    if (bocaoTab.kind === 'link') {
      tabStep = await fetchDkkdWithCookies(
        bocaoTab.url,
        { method: 'GET', sameOrigin: true, referer: currentUrl },
        cookieHeader,
        11000,
      );
    } else if (bocaoTab.kind === 'postback') {
      const tabAction = extractFormActionUrl(html, currentUrl);
      const body = buildAspNetPostBody(html, {
        __EVENTTARGET: bocaoTab.eventTarget,
        __EVENTARGUMENT: bocaoTab.eventArgument || '',
      });
      tabStep = await fetchDkkdWithCookies(
        tabAction,
        { method: 'POST', body: body.toString(), sameOrigin: true, referer: currentUrl },
        cookieHeader,
        11000,
      );
    } else {
      const tabAction = extractFormActionUrl(html, currentUrl);
      const body = buildAspNetPostBody(html, {
        __EVENTTARGET: '',
        __EVENTARGUMENT: '',
        [bocaoTab.inputName]: bocaoTab.inputValue || '',
      });
      tabStep = await fetchDkkdWithCookies(
        tabAction,
        { method: 'POST', body: body.toString(), sameOrigin: true, referer: currentUrl },
        cookieHeader,
        11000,
      );
    }
    cookieHeader = tabStep.cookieHeader;
    const tabHtml = await tabStep.res.text();
    if (tabStep.res.ok && !isDkkdBlockedHtml(tabStep.res.status, tabHtml)) {
      html = tabHtml;
      currentUrl = tabStep.finalUrl || currentUrl;
    }
  }

  // Bước 5: Tìm nút PDF trên dòng bố cáo mới nhất / khớp loại và tải file nhị phân %PDF-
  const triggers = extractPublicPortalPdfTriggers(html, currentUrl, {
    cleanMst,
    tab,
    loaiThongBao,
    thoiGian,
  });

  if (triggers.length === 0) {
    return {
      ok: false,
      code: 'PDF_NOT_FOUND',
      error: `Không tìm thấy file PDF công khai ở tab Bố cáo điện tử cho MST ${cleanMst}.`,
    };
  }

  const session = {
    html,
    cookieHeader,
    currentUrl,
    actionUrl: extractFormActionUrl(html, currentUrl),
  };

  for (const trigger of triggers.slice(0, 2)) {
    const attempt = await executePublicPortalPdfTrigger(trigger, session);
    if (attempt.ok && attempt.buffer) {
      return { ok: true, buffer: attempt.buffer, source: 'public-search' };
    }
  }

  return {
    ok: false,
    code: 'PDF_NOT_FOUND',
    error: `Đã mở hồ sơ công khai MST ${cleanMst} nhưng cổng ĐKKD không trả về tệp PDF hợp lệ.`,
  };
}

async function handleDkkdPdf(request, url, env, corsHeaders) {
  let bodyPayload = {};
  if (request.method === 'POST') {
    try {
      bodyPayload = (await request.json()) || {};
    } catch {
      bodyPayload = {};
    }
  }

  const rawMst = String(bodyPayload.mst ?? url.searchParams.get('mst') ?? '').trim();
  const cleanMst = normalizeMstInput(rawMst);
  const mstDigits = cleanMst.replace(/\D/g, '');
  const hasValidMst = mstDigits.length === 10 || mstDigits.length === 13;

  const detailUrl = String(bodyPayload.detailUrl ?? url.searchParams.get('detailUrl') ?? '').trim();
  const rawTab = String(bodyPayload.tab ?? url.searchParams.get('tab') ?? 'DANG_KY_MOI')
    .trim()
    .toUpperCase();
  const tab = DKKD_TAB_CONFIG[rawTab] ? rawTab : 'DANG_KY_MOI';
  const rawPage = parseInt(String(bodyPayload.page ?? url.searchParams.get('page') ?? '1'), 10);
  const page = Number.isFinite(rawPage) ? Math.min(Math.max(rawPage, 1), 10) : 1;
  const postbackTarget = String(
    bodyPayload.postbackTarget ?? url.searchParams.get('postbackTarget') ?? '',
  ).trim();
  const postbackArg = String(
    bodyPayload.postbackArg ?? url.searchParams.get('postbackArg') ?? '',
  ).trim();
  const inputName = String(
    bodyPayload.inputName ?? url.searchParams.get('inputName') ?? '',
  ).trim();
  const loaiThongBao = String(
    bodyPayload.loaiThongBao ?? url.searchParams.get('loaiThongBao') ?? '',
  ).trim();
  const thoiGian = String(
    bodyPayload.thoiGian ?? url.searchParams.get('thoiGian') ?? '',
  ).trim();
  const dkkdCookie = sanitizeCookieInput(
    bodyPayload.dkkdCookie || env?.DKKD_SESSION_COOKIE || '',
  );

  if (!hasValidMst && !detailUrl && !postbackTarget && !inputName) {
    return jsonResponse(
      { ok: false, code: 'PDF_NOT_FOUND', error: 'Thiếu Mã số thuế hoặc đường dẫn tải file PDF Bố cáo.' },
      400,
      corsHeaders,
    );
  }

  let publicSearchError = '';
  let publicSearchTried = false;

  const tryPublicPortalSearch = async () => {
    if (!hasValidMst || publicSearchTried) return null;
    publicSearchTried = true;
    const pubRes = await fetchDkkdPdfViaPublicPortalSearch(cleanMst, {
      tab,
      loaiThongBao,
      thoiGian,
      dkkdCookie,
    });
    if (pubRes.ok && pubRes.buffer) {
      return buildPdfBinaryResponse(pubRes.buffer, 'public-search', corsHeaders);
    }
    publicSearchError = pubRes.error || '';
    return null;
  };

  try {
    // Ưu tiên 1 (Khi không có Cookie đăng nhập ĐKKD): đi thẳng luồng Tìm kiếm MST công khai trên dichvuthongtin.dkkd.gov.vn
    // để tránh mất thời gian vào đường dẫn danh sách bị chặn đăng nhập (goLogin=1)
    const isDirectPdfFileUrl = Boolean(detailUrl && /\.pdf(?:$|\?)/i.test(detailUrl));
    if (!dkkdCookie && hasValidMst && !isDirectPdfFileUrl) {
      const pubResponse = await tryPublicPortalSearch();
      if (pubResponse) return pubResponse;
    }

    // Trường hợp 2: Có đường dẫn trực tiếp (kiểm tra chặt chỉ cho phép domain dkkd.gov.vn chống SSRF)
    if (detailUrl) {
      if (!isAllowedDkkdUrl(detailUrl)) {
        return jsonResponse(
          { ok: false, code: 'PDF_BLOCKED', error: 'Chỉ cho phép tải file PDF từ tên miền chính thức dkkd.gov.vn.' },
          400,
          corsHeaders,
        );
      }

      const directStep = await fetchDkkdWithCookies(
        detailUrl,
        { method: 'GET', sameOrigin: false },
        dkkdCookie,
        12000,
      );
      const directRes = directStep.res;
      const ct = directRes.headers.get('content-type') || '';
      const buf = await directRes.arrayBuffer();

      if (directRes.ok && isPdfBuffer(buf, ct)) {
        return buildPdfBinaryResponse(buf, 'direct', corsHeaders);
      }

      // Nếu trả về trang HTML chứa iframe/link PDF -> thử tải tiếp link PDF bên trong
      if (directRes.ok && ct.includes('text/html')) {
        const html = new TextDecoder().decode(buf);
        const pdfCandidate = extractEmbeddedPdfUrlFromHtml(html, directStep.finalUrl || detailUrl);
        if (pdfCandidate) {
          const subStep = await fetchDkkdWithCookies(
            pdfCandidate,
            { method: 'GET', sameOrigin: true, referer: directStep.finalUrl || detailUrl },
            directStep.cookieHeader,
            12000,
          );
          const subBuf = await subStep.res.arrayBuffer();
          if (subStep.res.ok && isPdfBuffer(subBuf, subStep.res.headers.get('content-type') || '')) {
            return buildPdfBinaryResponse(subBuf, 'direct', corsHeaders);
          }
        }
      }
    }

    // Trường hợp 3: Nút "Xem" trên DefaultAnnouncements.aspx dùng ASP.NET WebForms PostBack / ImageButton
    if (postbackTarget || inputName) {
      const state = await openDkkdPageState(tab, page, dkkdCookie);
      if (state.ok) {
        const fields = extractAspNetFormFields(state.html);
        const body = new URLSearchParams();
        for (const [k, v] of Object.entries(fields)) {
          body.set(k, v);
        }
        if (postbackTarget) {
          body.set('__EVENTTARGET', postbackTarget);
          body.set('__EVENTARGUMENT', postbackArg);
        } else {
          body.set('__EVENTTARGET', '');
          body.set('__EVENTARGUMENT', '');
          body.set(`${inputName}.x`, '8');
          body.set(`${inputName}.y`, '8');
        }

        const pdfStep = await fetchDkkdWithCookies(
          state.currentUrl,
          { method: 'POST', body: body.toString(), sameOrigin: true, referer: state.currentUrl },
          state.cookieHeader,
          12000,
        );
        const pdfRes = pdfStep.res;
        const ct = pdfRes.headers.get('content-type') || '';
        const buf = await pdfRes.arrayBuffer();
        if (pdfRes.ok && isPdfBuffer(buf, ct)) {
          return buildPdfBinaryResponse(buf, 'postback', corsHeaders);
        }

        // Nếu bị chặn đăng nhập -> dự phòng ngay sang luồng Tìm kiếm MST công khai
        if (ct.includes('text/html')) {
          const respHtml = new TextDecoder().decode(buf);
          if (/goLogin=1|đăng nhập tài khoản/i.test(respHtml)) {
            const pubResponse = await tryPublicPortalSearch();
            if (pubResponse) return pubResponse;
            return jsonResponse(
              {
                ok: false,
                code: 'PDF_LOGIN_REQUIRED',
                error:
                  publicSearchError ||
                  'Cổng ĐKKD yêu cầu đăng nhập ở trang danh sách và hiện chưa tải được PDF công khai theo MST. Bạn có thể tải PDF về máy rồi kéo-thả vào mục Quét PDF hàng loạt.',
              },
              401,
              corsHeaders,
            );
          }
        }
      }
    }

    // Dự phòng cuối: nếu vẫn chưa thử luồng tìm kiếm MST công khai -> thử ngay
    if (hasValidMst && !publicSearchTried) {
      const pubResponse = await tryPublicPortalSearch();
      if (pubResponse) return pubResponse;
    }

    return jsonResponse(
      {
        ok: false,
        code: 'PDF_NOT_FOUND',
        error:
          publicSearchError ||
          'Không thể tải trực tiếp file PDF Bố cáo từ cổng ĐKKD (có thể doanh nghiệp chưa phát hành PDF công khai hoặc cổng đang giới hạn tốc độ). Bạn vẫn có thể kéo-thả file PDF vào mục Dự phòng.',
      },
      404,
      corsHeaders,
    );
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return jsonResponse(
      {
        ok: false,
        code: isTimeout ? 'PDF_TIMEOUT' : 'PDF_BLOCKED',
        error: isTimeout
          ? 'Quá thời gian tải file PDF Bố cáo từ cổng ĐKKD.'
          : 'Không thể tải file PDF Bố cáo do cổng ĐKKD tạm gián đoạn kết nối.',
      },
      isTimeout ? 504 : 502,
      corsHeaders,
    );
  }
}

/* ============================================================================
 * ĐỌC PDF BỐ CÁO DẠNG ẢNH SCAN BẰNG VISION AI 3 TẦNG (/api/dkkd-pdf-ocr)
 * Tầng 1: Cloudflare Workers AI (0đ) -> Tầng 2: Groq Vision (0đ) -> Tầng 3: Gemini Vision
 * ========================================================================== */

const PDF_OCR_IGNORED_DOMAINS = [
  'dkkd.gov.vn',
  'mpi.gov.vn',
  'dangkykinhdoanh.gov.vn',
  'gdt.gov.vn',
  'mof.gov.vn',
];

function sanitizeOcrImageItem(rawItem) {
  if (typeof rawItem !== 'string') return null;
  const trimmed = rawItem.trim();
  if (!trimmed || trimmed.length > 2400000) return null;

  let mimeType = 'image/jpeg';
  let base64 = trimmed;
  const dataUriMatch = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (dataUriMatch) {
    mimeType = dataUriMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataUriMatch[1].toLowerCase();
    base64 = dataUriMatch[2].replace(/\s+/g, '');
  } else if (/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
    base64 = trimmed.replace(/\s+/g, '');
  } else {
    return null;
  }

  if (base64.length < 100 || base64.length > 2400000) return null;
  return {
    mimeType,
    base64,
    dataUri: `data:${mimeType};base64,${base64}`,
  };
}

function cleanOcrTextValue(val, maxLen = 240) {
  const s = String(val ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  if (/^(null|undefined|none|n\/a|không có|khong co|-|--)$/i.test(s)) return '';
  return s.slice(0, maxLen);
}

function parseVisionPdfOcrJson(rawText) {
  if (!rawText) return null;
  let text = String(rawText)
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think>[\s\S]*$/gi, ' ')
    .replace(/```(?:json)?\r?\n?/gi, ' ')
    .replace(/```/g, ' ')
    .trim();

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;

  let parsed;
  try {
    parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const rawMst = cleanOcrTextValue(parsed.mst || parsed.msdn || parsed.taxCode, 20);
  const mst = rawMst ? normalizeMstInput(rawMst) : '';

  let soDienThoai = cleanOcrTextValue(
    parsed.soDienThoai || parsed.phone || parsed.dienThoai || parsed.sdt,
    40,
  );
  if (soDienThoai) {
    const phoneMatch = /(?:\+?84|0)[\d.\-\s()]{7,18}/.exec(soDienThoai);
    soDienThoai = phoneMatch ? phoneMatch[0].replace(/\s+/g, ' ').replace(/[.\-\s]+$/, '').trim() : '';
    const digits = soDienThoai.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 13 || digits.startsWith('1800') || digits.startsWith('1900')) {
      soDienThoai = '';
    }
  }

  let email = cleanOcrTextValue(parsed.email || parsed.thuDienTu, 160).toLowerCase();
  if (email) {
    const em = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.exec(email);
    email = em ? em[0].toLowerCase() : '';
    if (email && PDF_OCR_IGNORED_DOMAINS.some((dom) => email.endsWith(dom))) {
      email = '';
    }
  }

  const tenDoanhNghiep = cleanOcrTextValue(parsed.tenDoanhNghiep || parsed.companyName, 240);
  const diaChi = cleanOcrTextValue(parsed.diaChi || parsed.address, 300);
  const nguoiDaiDien = cleanOcrTextValue(parsed.nguoiDaiDien || parsed.representative, 120);

  return {
    mst,
    tenDoanhNghiep,
    soDienThoai,
    email,
    diaChi,
    nguoiDaiDien,
  };
}

async function ocrPdfImagesWithWorkersAI(env, images, promptText) {
  if (!env?.AI || typeof env.AI.run !== 'function') {
    return { ok: false, skipped: true, error: '' };
  }
  const models = getCfAiVisionModels(env);
  let lastError = '';

  for (const model of models) {
    try {
      const result = await env.AI.run(model, {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: promptText },
              ...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUri } })),
            ],
          },
        ],
        temperature: 0,
        max_tokens: 512,
      });
      const rawText = extractTextFromVisionResponse(result);
      const parsed = parseVisionPdfOcrJson(rawText);
      if (parsed) {
        return { ok: true, skipped: false, provider: 'workers-ai', model, data: parsed };
      }
      lastError = `Workers AI (${model}) không trả về JSON hợp lệ.`;
    } catch (err) {
      lastError = `Workers AI (${model}): ${String(err?.message || err || 'lỗi').slice(0, 120)}`;
    }
  }

  return { ok: false, skipped: false, error: lastError || 'Workers AI không đọc được ảnh PDF.' };
}

async function ocrPdfImagesWithGroq(env, images, promptText) {
  const groqKeys = collectGroqApiKeys(env);
  if (groqKeys.length === 0) {
    return { ok: false, skipped: true, error: '' };
  }
  const models = getGroqVisionModels(env);
  let lastError = '';

  for (const model of models) {
    for (const apiKey of groqKeys) {
      try {
        const res = await fetchWithTimeout(
          GROQ_CHAT_COMPLETIONS_URL,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              messages: [
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: promptText },
                    ...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUri } })),
                  ],
                },
              ],
              temperature: 0,
              max_tokens: 512,
            }),
          },
          VISION_HTTP_TIMEOUT_MS,
        );

        if (res.status === 429) {
          lastError = `Groq (${model}) chạm giới hạn tốc độ (429).`;
          continue;
        }
        if (!res.ok) {
          lastError = `Groq HTTP ${res.status} (${model}).`;
          if (res.status === 401 || res.status === 403) continue;
          break;
        }

        const json = await res.json();
        const rawText = extractTextFromVisionResponse(json);
        const parsed = parseVisionPdfOcrJson(rawText);
        if (parsed) {
          return { ok: true, skipped: false, provider: 'groq', model, data: parsed };
        }
        lastError = `Groq (${model}) không trả về JSON hợp lệ.`;
        break;
      } catch (err) {
        lastError = `Groq (${model}) lỗi (${err?.name === 'AbortError' ? 'timeout' : 'network'}).`;
        break;
      }
    }
  }

  return { ok: false, skipped: false, error: lastError || 'Groq Vision không đọc được ảnh PDF.' };
}

async function ocrPdfImagesWithGemini(env, images, promptText) {
  const geminiKeys = collectGeminiApiKeys(env);
  if (geminiKeys.length === 0) {
    return { ok: false, skipped: true, error: '' };
  }
  const models = getGeminiVisionModels(env);
  let lastError = '';

  for (const model of models) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    for (const geminiKey of geminiKeys) {
      try {
        const res = await fetchWithTimeout(
          `${endpoint}?key=${encodeURIComponent(geminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: promptText },
                    ...images.map((img) => ({
                      inlineData: { mimeType: img.mimeType, data: img.base64 },
                    })),
                  ],
                },
              ],
              generationConfig: {
                temperature: 0,
                maxOutputTokens: 512,
              },
            }),
          },
          VISION_HTTP_TIMEOUT_MS,
        );

        if (res.status === 429) {
          lastError = `Gemini (${model}) vượt giới hạn tốc độ (429).`;
          continue;
        }
        if (!res.ok) {
          lastError = `Gemini HTTP ${res.status} (${model}).`;
          if (res.status === 401 || res.status === 403) continue;
          break;
        }

        const json = await res.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const candidateText = parts
          .filter((p) => !p?.thought && typeof p?.text === 'string')
          .map((p) => p.text)
          .join('');
        const parsed = parseVisionPdfOcrJson(candidateText);
        if (parsed) {
          return { ok: true, skipped: false, provider: 'gemini', model, data: parsed };
        }
        lastError = `Gemini (${model}) không trả về JSON hợp lệ.`;
        break;
      } catch (err) {
        lastError = `Gemini (${model}) lỗi (${err?.name === 'AbortError' ? 'timeout' : 'network'}).`;
        break;
      }
    }
  }

  return { ok: false, skipped: false, error: lastError || 'Gemini Vision không đọc được ảnh PDF.' };
}

async function handleDkkdPdfOcr(request, env, corsHeaders) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { ok: false, error: 'Nội dung JSON gửi lên /api/dkkd-pdf-ocr không hợp lệ.' },
      400,
      corsHeaders,
    );
  }

  const rawImages = Array.isArray(body?.images) ? body.images.slice(0, 2) : [];
  const images = rawImages.map(sanitizeOcrImageItem).filter(Boolean);
  if (images.length === 0) {
    return jsonResponse(
      { ok: false, error: 'Thiếu ảnh trang PDF hợp lệ (hỗ trợ tối đa 2 trang JPEG/PNG).' },
      400,
      corsHeaders,
    );
  }

  const mstHint = normalizeMstInput(body?.mst || '');
  const promptText = mstHint
    ? `${PDF_CONTACT_OCR_PROMPT} Expected enterprise tax code (MST): ${mstHint}.`
    : PDF_CONTACT_OCR_PROMPT;

  const tierErrors = [];
  let attempted = 0;
  const tiers = [
    () => ocrPdfImagesWithWorkersAI(env, images, promptText),
    () => ocrPdfImagesWithGroq(env, images, promptText),
    () => ocrPdfImagesWithGemini(env, images, promptText),
  ];

  for (const runTier of tiers) {
    const res = await runTier();
    if (res.skipped) continue;
    attempted += 1;
    if (res.ok && res.data) {
      return jsonResponse(
        {
          ok: true,
          provider: res.provider,
          model: res.model,
          ...res.data,
        },
        200,
        corsHeaders,
      );
    }
    if (res.error) tierErrors.push(res.error);
  }

  if (attempted === 0) {
    return jsonResponse(
      {
        ok: false,
        error:
          'Worker chưa cấu hình tầng Vision AI nào (Workers AI [ai], GROQ_API_KEY hoặc GEMINI_API_KEY) để đọc PDF ảnh scan.',
      },
      503,
      corsHeaders,
    );
  }

  return jsonResponse(
    {
      ok: false,
      error: tierErrors.join(' | ') || 'Các tầng Vision AI không trích được dữ liệu từ ảnh PDF.',
    },
    422,
    corsHeaders,
  );
}

/* ============================================================================
 * PHÂN MẢNH TRANG 1 THEO BỘ LỌC CÔNG KHAI (KHÔNG CẦN ĐĂNG NHẬP ĐKKD)
 * ========================================================================== */

const PRIORITY_PROVINCE_KEYWORDS = [
  'ho chi minh',
  'ha noi',
  'binh duong',
  'dong nai',
  'da nang',
  'hai phong',
  'bac ninh',
  'can tho',
  'long an',
  'ba ria',
];

function extractAspNetSelectDefaults(html) {
  const defaults = {};
  const selectRegex = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
  let m;
  while ((m = selectRegex.exec(html)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!nameM) continue;
    const selectName = decodeHtmlEntities(nameM[1]);
    let selectedValue = '';
    let firstValue = null;
    const optRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let om;
    while ((om = optRegex.exec(body)) !== null) {
      const oAttrs = om[1];
      const valM = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(oAttrs);
      const val = valM ? decodeHtmlEntities(valM[1]) : cleanHtmlText(om[2]);
      if (firstValue === null) firstValue = val;
      if (/\bselected\b/i.test(oAttrs)) {
        selectedValue = val;
        break;
      }
    }
    defaults[selectName] = selectedValue || firstValue || '';
  }
  return defaults;
}

function extractPublicLocationFilterControl(html) {
  const selectRegex = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
  let m;
  let best = null;

  while ((m = selectRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const body = m[2];
    const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!nameM) continue;
    const selectName = nameM[1];
    const idM = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const selectId = idM ? idM[1] : '';

    const options = [];
    const optRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let om;
    while ((om = optRegex.exec(body)) !== null) {
      const oAttrs = decodeHtmlEntities(om[1]);
      const valM = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(oAttrs);
      const value = valM ? valM[1].trim() : '';
      const label = cleanHtmlText(om[2]);
      if (!value || value === '0' || value === '-1' || !label) continue;
      const normLabel = removeVietnameseTones(label).toLowerCase();
      if (
        normLabel.includes('tat ca') ||
        normLabel.includes('chon tinh') ||
        normLabel.includes('chon thanh pho') ||
        normLabel.includes('all')
      ) {
        continue;
      }
      options.push({ value, label, normLabel });
    }

    if (options.length < 10) continue;

    // Kiểm tra xem dropdown có phải danh sách Tỉnh/Thành Việt Nam hay không
    const looksLikeProvinceName = /city|province|tinh|location|diaphuong|area|place/i.test(
      `${selectName} ${selectId}`,
    );
    const vnCityHits = options.filter(
      (o) =>
        o.normLabel.includes('ha noi') ||
        o.normLabel.includes('ho chi minh') ||
        o.normLabel.includes('da nang') ||
        o.normLabel.includes('hai phong') ||
        o.normLabel.includes('can tho'),
    ).length;

    if (!looksLikeProvinceName && vnCityHits < 3) continue;

    const pbM =
      /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);

    const score = vnCityHits * 10 + (looksLikeProvinceName ? 25 : 0) + (pbM ? 5 : 0);
    if (!best || score > best.score) {
      best = {
        score,
        selectName,
        postbackTarget: pbM ? pbM[1] : '',
        postbackArg: pbM ? pbM[2] || '' : '',
        options,
      };
    }
  }

  if (!best) return null;

  // Tìm thêm nút Tìm kiếm / Lọc trên cùng form nếu dropdown không có auto-postback
  let submitName = '';
  let submitValue = '';
  let submitPostbackTarget = '';
  let submitPostbackArg = '';

  const btnRegex = /<input\b([^>]*)>/gi;
  while ((m = btnRegex.exec(html)) !== null) {
    const attrs = decodeHtmlEntities(m[1]);
    const typeM = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    const type = (typeM ? typeM[1] : '').toLowerCase();
    if (type !== 'submit' && type !== 'button') continue;
    const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const valM = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const rawLabel = valM ? valM[1] : '';
    const norm = removeVietnameseTones(`${rawLabel} ${nameM ? nameM[1] : ''}`).toLowerCase();
    if (norm.includes('tim') || norm.includes('search') || norm.includes('loc') || norm.includes('filter')) {
      submitName = nameM ? nameM[1] : '';
      submitValue = rawLabel;
      break;
    }
  }

  if (!submitName) {
    const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    while ((m = anchorRegex.exec(html)) !== null) {
      const attrs = decodeHtmlEntities(m[1]);
      const text = removeVietnameseTones(cleanHtmlText(m[2])).toLowerCase();
      if (!text.includes('tim') && !text.includes('search') && !text.includes('loc')) continue;
      const pbM =
        /__doPostBack\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i.exec(attrs);
      if (pbM) {
        submitPostbackTarget = pbM[1];
        submitPostbackArg = pbM[2] || '';
        break;
      }
    }
  }

  return {
    ...best,
    submitName,
    submitValue,
    submitPostbackTarget,
    submitPostbackArg,
  };
}

function pickPriorityLocationOptions(options, sliceLimit) {
  const picked = [];
  const used = new Set();

  for (const kw of PRIORITY_PROVINCE_KEYWORDS) {
    if (picked.length >= sliceLimit) break;
    const found = options.find((o) => !used.has(o.value) && o.normLabel.includes(kw));
    if (found) {
      used.add(found.value);
      picked.push(found);
    }
  }

  for (const opt of options) {
    if (picked.length >= sliceLimit) break;
    if (!used.has(opt.value)) {
      used.add(opt.value);
      picked.push(opt);
    }
  }

  return picked;
}

async function scanDkkdTabWithPublicSlices(session, tabId, sliceLimit, seenGlobalKeys) {
  const filterCtrl = extractPublicLocationFilterControl(session.html);
  if (!filterCtrl || filterCtrl.options.length === 0) {
    return {
      attempted: 0,
      succeeded: 0,
      labels: [],
      items: [],
      note:
        'Trang công khai hiện tại không mở bộ lọc khu vực không đăng nhập — đã lấy trọn Trang 1 toàn quốc (kết hợp Kho gom ngầm 24/7 để tích lũy đủ dữ liệu cả ngày).',
    };
  }

  const targets = pickPriorityLocationOptions(filterCtrl.options, sliceLimit);
  const collected = [];
  const succeededLabels = [];
  let attempted = 0;
  let loginBlocked = false;
  let consecutiveEmpty = 0;

  // Giữ bản chụp state gốc của TAB để mỗi lát lọc xuất phát sạch sẽ
  let workingHtml = session.html;
  let workingUrl = session.currentUrl;
  let workingCookie = session.cookieHeader;

  for (const opt of targets) {
    attempted += 1;
    if (attempted > 1) {
      await sleepMs(260);
    }

    const fields = {
      ...extractAspNetFormFields(workingHtml),
      ...extractAspNetSelectDefaults(workingHtml),
    };
    fields[filterCtrl.selectName] = opt.value;

    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) {
      body.set(k, v);
    }

    if (filterCtrl.postbackTarget) {
      body.set('__EVENTTARGET', filterCtrl.postbackTarget);
      body.set('__EVENTARGUMENT', filterCtrl.postbackArg || '');
    } else if (filterCtrl.submitPostbackTarget) {
      body.set('__EVENTTARGET', filterCtrl.submitPostbackTarget);
      body.set('__EVENTARGUMENT', filterCtrl.submitPostbackArg || '');
    } else if (filterCtrl.submitName) {
      body.set('__EVENTTARGET', '');
      body.set('__EVENTARGUMENT', '');
      body.set(filterCtrl.submitName, filterCtrl.submitValue || '');
    } else {
      body.set('__EVENTTARGET', filterCtrl.selectName);
      body.set('__EVENTARGUMENT', '');
    }

    try {
      const step = await fetchDkkdWithCookies(
        workingUrl,
        { method: 'POST', body: body.toString(), sameOrigin: true },
        workingCookie,
        10000,
      );
      workingCookie = step.cookieHeader;
      const sliceHtml = await step.res.text();

      if (isDkkdBlockedHtml(step.res.status, sliceHtml)) {
        break;
      }
      if (isDkkdLoginPromptHtml(sliceHtml)) {
        loginBlocked = true;
        break;
      }

      workingHtml = sliceHtml;
      workingUrl = extractFormActionUrl(sliceHtml, step.finalUrl || workingUrl);

      const rows = parseDkkdAnnouncementRows(sliceHtml, tabId);
      let addedHere = 0;
      for (const item of rows) {
        const key = `${item.mst}|${item.tabId}|${item.thoiGian}`;
        if (seenGlobalKeys.has(key)) continue;
        seenGlobalKeys.add(key);
        collected.push({ ...item, pageNumber: 1 });
        addedHere += 1;
      }

      if (addedHere > 0) {
        succeededLabels.push(opt.label);
        consecutiveEmpty = 0;
      } else {
        consecutiveEmpty += 1;
        if (consecutiveEmpty >= 2) break;
      }
    } catch {
      break;
    }
  }

  let note = '';
  if (succeededLabels.length > 0) {
    note = `Đã mở rộng thêm ${collected.length} bố cáo mới từ ${succeededLabels.length} nhóm khu vực công khai (${succeededLabels.join(', ')}).`;
  } else if (loginBlocked) {
    note =
      'Cổng ĐKKD yêu cầu đăng nhập cho bộ lọc tìm kiếm — đã giữ nguyên trọn Trang 1 toàn quốc và tự kết hợp Kho gom ngầm 24/7.';
  } else {
    note =
      'Đã lấy trọn Trang 1 toàn quốc (bộ lọc khu vực không trả thêm bản ghi mới ngoài Trang 1).';
  }

  return {
    attempted,
    succeeded: succeededLabels.length,
    labels: succeededLabels,
    items: collected,
    note,
  };
}

/* ============================================================================
 * KHO GOM NGẦM 24/7 TOÀN QUỐC (CLOUDFLARE CRON MỖI 15 PHÚT + WORKERS KV)
 * ========================================================================== */

const DKKD_BUFFER_KV_KEY = 'dkkd_rolling_buffer_v1';
const DKKD_BUFFER_MAX_ITEMS = 3000;
const DKKD_BUFFER_RETENTION_DAYS = 7;

function hasDkkdKvBinding(env) {
  return Boolean(
    env?.DKKD_KV &&
      typeof env.DKKD_KV.get === 'function' &&
      typeof env.DKKD_KV.put === 'function',
  );
}

function createEmptyDkkdBuffer() {
  return {
    version: 1,
    updatedAt: null,
    lastCronAt: null,
    lastCronStatus: 'idle',
    lastCronAdded: 0,
    lastCronScannedTabs: 0,
    lastCronTotalFetched: 0,
    totalCronRuns: 0,
    items: [],
  };
}

async function readDkkdBuffer(env) {
  if (hasDkkdKvBinding(env)) {
    try {
      const stored = await env.DKKD_KV.get(DKKD_BUFFER_KV_KEY, 'json');
      if (stored && typeof stored === 'object' && Array.isArray(stored.items)) {
        globalThis.__dkkdRollingBufferMem = stored;
        return stored;
      }
    } catch {
      // fallback về bộ nhớ tạm isolate nếu KV lỗi thoáng qua
    }
  }

  if (
    globalThis.__dkkdRollingBufferMem &&
    Array.isArray(globalThis.__dkkdRollingBufferMem.items)
  ) {
    return globalThis.__dkkdRollingBufferMem;
  }

  return createEmptyDkkdBuffer();
}

async function mergeAndSaveDkkdBuffer(env, newItems, meta = {}) {
  const nowIso = new Date().toISOString();
  const cutoffMs = Date.now() - DKKD_BUFFER_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const current = await readDkkdBuffer(env);

  const byKey = new Map();
  for (const existing of Array.isArray(current.items) ? current.items : []) {
    if (!existing || !existing.mst || !existing.tabId) continue;
    const key = existing.key || `${existing.mst}|${existing.tabId}|${existing.thoiGian || ''}`;
    const capMs = existing.capturedAt ? Date.parse(existing.capturedAt) : Date.now();
    if (Number.isFinite(capMs) && capMs < cutoffMs) continue;
    byKey.set(key, { ...existing, key });
  }

  let addedCount = 0;
  const newlyAddedItems = [];
  for (const item of Array.isArray(newItems) ? newItems : []) {
    if (!item || !item.mst || !item.tabId) continue;
    const key = `${item.mst}|${item.tabId}|${item.thoiGian || ''}`;
    const prev = byKey.get(key);
    if (!prev) {
      addedCount += 1;
      const entry = {
        key,
        capturedAt: nowIso,
        thoiGian: item.thoiGian || '',
        tenDoanhNghiep: item.tenDoanhNghiep || `Doanh nghiệp ${item.mst}`,
        mst: item.mst,
        diaDiem: item.diaDiem || '',
        loaiThongBao: item.loaiThongBao || '',
        tabId: item.tabId,
        detailUrl: item.detailUrl || '',
        pageNumber: item.pageNumber || 1,
        ...(item.pdfPostbackTarget ? { pdfPostbackTarget: item.pdfPostbackTarget } : {}),
        ...(item.pdfPostbackArg ? { pdfPostbackArg: item.pdfPostbackArg } : {}),
        ...(item.pdfInputName ? { pdfInputName: item.pdfInputName } : {}),
      };
      byKey.set(key, entry);
      newlyAddedItems.push(entry);
    } else if (!prev.detailUrl && item.detailUrl) {
      byKey.set(key, { ...prev, detailUrl: item.detailUrl });
    }
  }

  const mergedList = Array.from(byKey.values())
    .sort((a, b) => {
      const ta = Date.parse(a.capturedAt || '') || 0;
      const tb = Date.parse(b.capturedAt || '') || 0;
      return tb - ta;
    })
    .slice(0, DKKD_BUFFER_MAX_ITEMS);

  const nextBuffer = {
    version: 1,
    updatedAt: nowIso,
    lastCronAt: meta.cronAt || nowIso,
    lastCronStatus: meta.status || 'ok',
    lastCronAdded: addedCount,
    lastCronScannedTabs:
      typeof meta.scannedTabs === 'number' ? meta.scannedTabs : current.lastCronScannedTabs || 0,
    lastCronTotalFetched:
      typeof meta.totalFetched === 'number' ? meta.totalFetched : newItems.length,
    totalCronRuns: (current.totalCronRuns || 0) + (meta.incrementRun ? 1 : 0),
    items: mergedList,
  };

  globalThis.__dkkdRollingBufferMem = nextBuffer;

  let persistedToKv = false;
  if (hasDkkdKvBinding(env)) {
    try {
      await env.DKKD_KV.put(DKKD_BUFFER_KV_KEY, JSON.stringify(nextBuffer));
      persistedToKv = true;
    } catch {
      persistedToKv = false;
    }
  }

  return {
    addedCount,
    newlyAddedItems,
    totalStored: mergedList.length,
    updatedAt: nowIso,
    persistedToKv,
    buffer: nextBuffer,
  };
}

async function switchDkkdSessionTab(session, tabId) {
  if (!session || !session.html) {
    return openDkkdTabSession(tabId, '');
  }

  const tabControl = findDkkdTabControl(session.html, tabId);
  if (!tabControl) {
    return openDkkdTabSession(tabId, session.cookieHeader || '');
  }
  if (tabControl.isActive) {
    return { ...session, ok: true, currentPage: 1 };
  }

  try {
    if (tabControl.kind === 'link' && tabControl.url) {
      const tabStep = await fetchDkkdWithCookies(
        tabControl.url,
        { method: 'GET', sameOrigin: true },
        session.cookieHeader,
        11000,
      );
      const nextHtml = await tabStep.res.text();
      if (!isDkkdBlockedHtml(tabStep.res.status, nextHtml) && !isDkkdLoginPromptHtml(nextHtml)) {
        return {
          ok: true,
          html: nextHtml,
          cookieHeader: tabStep.cookieHeader,
          currentUrl: extractFormActionUrl(nextHtml, tabStep.finalUrl || tabControl.url),
          currentPage: 1,
        };
      }
    } else if (tabControl.kind === 'postback' || tabControl.kind === 'submit') {
      const fields = extractAspNetFormFields(session.html);
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) {
        body.set(k, v);
      }
      if (tabControl.kind === 'postback') {
        body.set('__EVENTTARGET', tabControl.eventTarget);
        body.set('__EVENTARGUMENT', tabControl.eventArgument || '');
      } else {
        body.set('__EVENTTARGET', '');
        body.set('__EVENTARGUMENT', '');
        body.set(tabControl.inputName, tabControl.inputValue || '');
      }

      const postStep = await fetchDkkdWithCookies(
        session.currentUrl,
        { method: 'POST', body: body.toString(), sameOrigin: true },
        session.cookieHeader,
        11000,
      );
      const nextHtml = await postStep.res.text();
      if (!isDkkdBlockedHtml(postStep.res.status, nextHtml) && !isDkkdLoginPromptHtml(nextHtml)) {
        return {
          ok: true,
          html: nextHtml,
          cookieHeader: postStep.cookieHeader,
          currentUrl: extractFormActionUrl(nextHtml, postStep.finalUrl || session.currentUrl),
          currentPage: 1,
        };
      }
    }
  } catch {
    // fallback xuống mở phiên mới ở dưới
  }

  return openDkkdTabSession(tabId, '');
}

async function runDkkdCronCollect(env, opts = {}) {
  const allTabIds = Object.keys(DKKD_TAB_CONFIG);
  const requestedTabs =
    Array.isArray(opts.tabs) && opts.tabs.length > 0
      ? opts.tabs
          .map((t) => String(t).trim().toUpperCase())
          .filter((t) => Boolean(DKKD_TAB_CONFIG[t]))
      : allTabIds;

  const tabsToScan = requestedTabs.length > 0 ? requestedTabs : allTabIds;
  const collected = [];
  const errors = [];
  let scannedTabsOk = 0;
  let sharedSession = null;

  for (let i = 0; i < tabsToScan.length; i++) {
    const tabId = tabsToScan[i];
    if (i > 0) {
      await sleepMs(260);
    }

    try {
      const nextSession =
        sharedSession && sharedSession.ok
          ? await switchDkkdSessionTab(sharedSession, tabId)
          : await openDkkdTabSession(tabId, '');

      if (!nextSession.ok) {
        errors.push({ tab: tabId, error: nextSession.error || 'Không mở được TAB.' });
        sharedSession = null;
        continue;
      }

      sharedSession = nextSession;
      const rows = parseDkkdAnnouncementRows(nextSession.html, tabId);
      if (rows.length > 0) {
        scannedTabsOk += 1;
        for (const r of rows) {
          collected.push({ ...r, pageNumber: 1 });
        }
      }
    } catch (err) {
      errors.push({
        tab: tabId,
        error: err instanceof Error ? err.message : 'Lỗi kết nối cổng ĐKKD.',
      });
      sharedSession = null;
    }
  }

  const status =
    scannedTabsOk === tabsToScan.length
      ? 'ok'
      : scannedTabsOk > 0
        ? 'partial'
        : 'error';

  let saved = {
    persistedToKv: false,
    addedCount: 0,
    totalStored: collected.length,
    updatedAt: new Date().toISOString(),
  };
  try {
    saved = await mergeAndSaveDkkdBuffer(env, collected, {
      cronAt: opts.scheduledTime || new Date().toISOString(),
      status,
      scannedTabs: scannedTabsOk,
      totalFetched: collected.length,
      incrementRun: true,
    });
  } catch (err) {
    errors.push({
      tab: 'KV_SAVE',
      error: err instanceof Error ? err.message : 'Lỗi ghi kho đệm KV.',
    });
  }

  let d1Synced = 0;
  if (hasD1Binding(env) && Array.isArray(saved.newlyAddedItems) && saved.newlyAddedItems.length > 0) {
    try {
      const cronRows = saved.newlyAddedItems.map((it) => ({
        mst: it.mst,
        ten: it.tenDoanhNghiep && !it.tenDoanhNghiep.startsWith('Doanh nghiệp ') ? it.tenDoanhNghiep : '',
        diaChi: it.diaDiem || '',
        tinhTrang:
          it.tabId === 'GIAI_THE'
            ? 'Đang làm thủ tục giải thể'
            : it.tabId === 'VI_PHAM_THU_HOI'
              ? 'Cảnh báo vi phạm / thu hồi (Bố cáo ĐKKD)'
              : it.tabId === 'DANG_KY_MOI'
                ? 'Đang hoạt động'
                : '',
        ngayDk: it.tabId === 'DANG_KY_MOI' ? String(it.thoiGian || '').slice(0, 10) : '',
      }));
      const res = await upsertRecordsIntoD1WithMeta(env, cronRows, { fillMissingOnly: true });
      d1Synced = res.written;
    } catch {
      // Không làm lỗi Cron nếu D1 tạm bận
    }
  }

  return {
    ok: scannedTabsOk > 0,
    hasKv: hasDkkdKvBinding(env),
    persistedToKv: saved.persistedToKv,
    status,
    scannedTabs: scannedTabsOk,
    requestedTabs: tabsToScan.length,
    totalFetched: collected.length,
    addedCount: saved.addedCount,
    d1Synced,
    totalStored: saved.totalStored,
    updatedAt: saved.updatedAt,
    errors,
  };
}

async function handleDkkdBuffer(url, env, corsHeaders) {
  const hasKv = hasDkkdKvBinding(env);
  const summaryOnly =
    url.searchParams.get('summaryOnly') === '1' ||
    url.searchParams.get('summaryOnly') === 'true';
  const sinceRaw = (url.searchParams.get('since') || '').trim();
  const sinceMs = sinceRaw ? Date.parse(sinceRaw) : NaN;
  const tabsRaw = (url.searchParams.get('tabs') || '').trim();
  const allowedTabs = tabsRaw
    ? new Set(
        tabsRaw
          .split(',')
          .map((t) => t.trim().toUpperCase())
          .filter((t) => Boolean(DKKD_TAB_CONFIG[t])),
      )
    : null;
  const rawLimit = parseInt(url.searchParams.get('limit') || '600', 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), DKKD_BUFFER_MAX_ITEMS)
    : 600;

  const buffer = await readDkkdBuffer(env);
  const allItems = Array.isArray(buffer.items) ? buffer.items : [];

  const tabCounts = {};
  let newSinceCount = 0;
  const filtered = [];

  for (const item of allItems) {
    if (!item || !item.tabId) continue;
    tabCounts[item.tabId] = (tabCounts[item.tabId] || 0) + 1;
    if (allowedTabs && !allowedTabs.has(item.tabId)) continue;

    const capMs = item.capturedAt ? Date.parse(item.capturedAt) : NaN;
    const isAfterSince =
      !Number.isFinite(sinceMs) || (Number.isFinite(capMs) && capMs > sinceMs);
    if (isAfterSince) {
      newSinceCount += 1;
      if (!summaryOnly && filtered.length < limit) {
        filtered.push(item);
      }
    }
  }

  return jsonResponse(
    {
      ok: true,
      hasKv,
      retentionDays: DKKD_BUFFER_RETENTION_DAYS,
      maxItems: DKKD_BUFFER_MAX_ITEMS,
      updatedAt: buffer.updatedAt || null,
      lastCronAt: buffer.lastCronAt || buffer.updatedAt || null,
      lastCronStatus: buffer.lastCronStatus || 'idle',
      lastCronAdded: buffer.lastCronAdded || 0,
      lastCronScannedTabs: buffer.lastCronScannedTabs || 0,
      lastCronTotalFetched: buffer.lastCronTotalFetched || 0,
      totalCronRuns: buffer.totalCronRuns || 0,
      totalStored: allItems.length,
      newSinceCount,
      tabCounts,
      items: summaryOnly ? [] : filtered,
      timestamp: new Date().toISOString(),
    },
    200,
    corsHeaders,
  );
}

async function handleDkkdCronRun(request, env, corsHeaders) {
  let body = {};
  try {
    body = (await request.json()) || {};
  } catch {
    body = {};
  }

  const result = await runDkkdCronCollect(env, {
    source: 'manual',
    tabs: Array.isArray(body.tabs) ? body.tabs : undefined,
  });

  return jsonResponse(result, result.ok ? 200 : 502, corsHeaders);
}

/* ============================================================================
 * KHO CƠ SỞ DỮ LIỆU MST CLOUDFLARE D1 (586K+ DN — FREE TIER & ZERO-TRUST RBAC)
 * ========================================================================== */

const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0780326060';
const DEFAULT_FIREBASE_DB_ID = 'ai-studio-tracuumstpro-879d0686-0305-44ff-81bd-fb6a087268e3';
const D1_PRIMARY_ADMIN_EMAIL = 'thongbao.khaithue@gmail.com';
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const D1_EMPTY_CELL_SET = new Set([
  '',
  'null',
  '[null]',
  'none',
  'n/a',
  'na',
  '-',
  '--',
  '—',
  'undefined',
  'đang cập nhật',
  'chưa cập nhật',
  'không có',
]);

let cachedFirebaseJwks = null;
let cachedFirebaseJwksAt = 0;
const memberPermCache = new Map();

function hasD1Binding(env) {
  return Boolean(env?.MST_D1 && typeof env.MST_D1.prepare === 'function');
}

function base64UrlToUint8Array(b64url) {
  const padded = String(b64url || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(String(b64url || '').length / 4) * 4, '=');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtJsonPart(b64url) {
  const bytes = base64UrlToUint8Array(b64url);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function fetchFirebaseJwks(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedFirebaseJwks && now - cachedFirebaseJwksAt < 3600 * 1000) {
    return cachedFirebaseJwks;
  }
  const res = await fetchWithTimeout(FIREBASE_JWKS_URL, { method: 'GET' }, 6000);
  if (!res.ok) {
    throw new Error(`Không tải được Firebase JWKS (HTTP ${res.status}).`);
  }
  const data = await res.json();
  if (!data || !Array.isArray(data.keys)) {
    throw new Error('Dữ liệu Firebase JWKS không hợp lệ.');
  }
  cachedFirebaseJwks = data.keys;
  cachedFirebaseJwksAt = now;
  return cachedFirebaseJwks;
}

/**
 * Xác thực mật mã học chữ ký RS256 của Firebase Auth ID Token bằng Web Crypto API chuẩn.
 */
async function verifyFirebaseIdToken(idToken, env) {
  const cleanToken = String(idToken || '').trim();
  const parts = cleanToken.split('.');
  if (parts.length !== 3) return null;

  let header;
  let payload;
  try {
    header = decodeJwtJsonPart(parts[0]);
    payload = decodeJwtJsonPart(parts[1]);
  } catch {
    return null;
  }

  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const projectId = String(env?.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const expectedIss = `https://securetoken.google.com/${projectId}`;
  const nowSec = Math.floor(Date.now() / 1000);

  if (
    !payload ||
    payload.aud !== projectId ||
    payload.iss !== expectedIss ||
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    (typeof payload.iat === 'number' && payload.iat > nowSec + 300)
  ) {
    return null;
  }

  let keys;
  try {
    keys = await fetchFirebaseJwks(false);
  } catch {
    return null;
  }

  let jwk = keys.find((k) => k && k.kid === header.kid);
  if (!jwk) {
    try {
      keys = await fetchFirebaseJwks(true);
      jwk = keys.find((k) => k && k.kid === header.kid);
    } catch {
      return null;
    }
  }
  if (!jwk) return null;

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlToUint8Array(parts[2]);
    const valid = await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      cryptoKey,
      signature,
      signingInput,
    );
    if (!valid) return null;
  } catch {
    return null;
  }

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  return {
    uid: payload.sub,
    email,
    emailVerified: payload.email_verified === true,
  };
}

/**
 * Xác định quyền truy cập SĐT/Email phía máy chủ (Zero-Trust RBAC):
 * - Admin chính (thongbao.khaithue@gmail.com): toàn quyền tức thì, 0 lượt đọc Firestore.
 * - Tài khoản con: kiểm tra tài liệu /memberPermissions/{callerEmail} bằng chính Bearer token của người dùng.
 * - Khách chưa đăng nhập: chỉ đọc thông tin doanh nghiệp công khai, cắt bỏ 100% Email & SĐT.
 */
async function resolveD1CallerAccess(request, env) {
  const guest = {
    authenticated: false,
    isPrimaryAdmin: false,
    active: false,
    canViewEmail: false,
    canViewPhone: false,
    canEditContact: false,
    email: '',
  };

  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return guest;

  const token = match[1].trim();
  const verified = await verifyFirebaseIdToken(token, env);
  if (!verified || !verified.email || !verified.emailVerified) {
    return guest;
  }

  if (verified.email === D1_PRIMARY_ADMIN_EMAIL) {
    return {
      authenticated: true,
      isPrimaryAdmin: true,
      active: true,
      canViewEmail: true,
      canViewPhone: true,
      canEditContact: true,
      email: verified.email,
    };
  }

  const cached = memberPermCache.get(verified.email);
  if (cached && Date.now() - cached.at < 60 * 1000) {
    return cached.access;
  }

  const projectId = String(env?.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const dbId = String(env?.FIREBASE_DB_ID || DEFAULT_FIREBASE_DB_ID).trim();
  const permUrl =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/${encodeURIComponent(dbId)}/documents/memberPermissions/${encodeURIComponent(verified.email)}`;

  let access = {
    authenticated: true,
    isPrimaryAdmin: false,
    active: false,
    canViewEmail: false,
    canViewPhone: false,
    canEditContact: false,
    email: verified.email,
  };

  try {
    const res = await fetchWithTimeout(
      permUrl,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      },
      5000,
    );
    if (res.ok) {
      const docJson = await res.json();
      const fields = docJson?.fields || {};
      const active = fields.active?.booleanValue === true;
      access = {
        authenticated: true,
        isPrimaryAdmin: false,
        active,
        canViewEmail: active && fields.canViewEmail?.booleanValue === true,
        canViewPhone: active && fields.canViewPhone?.booleanValue === true,
        canEditContact: active && fields.canEditContact?.booleanValue === true,
        email: verified.email,
      };
    }
  } catch {
    // Nếu Firestore tạm bận -> giữ nguyên mặc định không lộ SĐT/Email
  }

  memberPermCache.set(verified.email, { at: Date.now(), access });
  return access;
}

function cleanD1String(raw, maxLen = 300) {
  const s = String(raw ?? '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || D1_EMPTY_CELL_SET.has(s.toLowerCase())) return null;
  return s.length > maxLen ? s.slice(0, maxLen).trim() : s;
}

function normalizeD1Mst(raw) {
  let s = String(raw ?? '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, '')
    .trim();
  if (!s) return '';
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  if (/^\d{13}$/.test(s)) s = `${s.slice(0, 10)}-${s.slice(10)}`;
  if (/^\d{9}$/.test(s)) s = `0${s}`;
  if (!/^[0-9\-]{10,14}$/.test(s)) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length !== 10 && digits.length !== 12 && digits.length !== 13) return '';
  return s;
}

function normalizeD1Phone(raw) {
  const cleaned = cleanD1String(raw, 80);
  if (!cleaned) return null;
  const parts = cleaned.split(/[;/|\n]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    let candidate = part.replace(/\.0+$/, '').trim();
    if (/^[1-9]\d{8,9}$/.test(candidate)) candidate = `0${candidate}`;
    if (/[xX*#]/.test(candidate)) continue;
    const digits = candidate.replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 15 && /^[0-9+().,\-\s]{6,40}$/.test(candidate)) {
      return candidate.slice(0, 40);
    }
  }
  return null;
}

function normalizeD1Email(raw) {
  const cleaned = cleanD1String(raw, 200);
  if (!cleaned) return null;
  const parts = cleaned.split(/[;,\s/|]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  for (const part of parts) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(part) && part.length <= 160) {
      return part;
    }
  }
  return null;
}

function formatD1RowForClient(row, access) {
  if (!row) return null;
  const tinhTrangGoc = String(row.tinh_trang || '').trim();
  const item = {
    mst: String(row.mst || '').trim(),
    tenChinhThuc: String(row.ten || '').trim(),
    diaChi: String(row.dia_chi || '').trim(),
    nguoiDaiDien: String(row.dai_dien || '').trim(),
    tinhTrangGoc,
    mucDoRuiRo: classifyGdtStatus(tinhTrangGoc),
    loaiHinh: String(row.loai_hinh || '').trim(),
    ngayDangKy: String(row.ngay_dk || '').trim(),
    nganhNgheChinh: String(row.nganh_nghe || '').trim(),
    coQuanThue: String(row.co_quan_thue || '').trim(),
    updatedAt: String(row.updated_at || '').trim(),
    hasEmail: Boolean(row.email),
    hasPhone: Boolean(row.phone),
  };

  if (access?.canViewEmail && row.email) {
    item.email = String(row.email).trim();
  }
  if (access?.canViewPhone && row.phone) {
    item.soDienThoai = String(row.phone).trim();
  }

  return item;
}

async function readD1MetaStats(env) {
  if (!hasD1Binding(env)) {
    return {
      hasD1: false,
      totalBusinesses: 0,
      withPhone: 0,
      withEmail: 0,
      lastImportedAt: null,
    };
  }
  try {
    const res = await env.MST_D1.prepare(
      `SELECT k, v FROM d1_meta WHERE k IN ('total_businesses', 'with_phone', 'with_email', 'last_imported_at')`,
    ).all();
    const map = {};
    for (const r of res?.results || []) {
      map[r.k] = r.v;
    }
    return {
      hasD1: true,
      totalBusinesses: Number(map.total_businesses || 0) || 0,
      withPhone: Number(map.with_phone || 0) || 0,
      withEmail: Number(map.with_email || 0) || 0,
      lastImportedAt: map.last_imported_at || null,
    };
  } catch {
    return {
      hasD1: true,
      totalBusinesses: 0,
      withPhone: 0,
      withEmail: 0,
      lastImportedAt: null,
      schemaMissing: true,
    };
  }
}

async function ensureD1Schema(env) {
  await env.MST_D1.batch([
    env.MST_D1.prepare(
      `CREATE TABLE IF NOT EXISTS businesses (
        mst TEXT PRIMARY KEY NOT NULL,
        ten TEXT NOT NULL DEFAULT '',
        dia_chi TEXT,
        dai_dien TEXT,
        tinh_trang TEXT,
        loai_hinh TEXT,
        ngay_dk TEXT,
        nganh_nghe TEXT,
        co_quan_thue TEXT,
        email TEXT,
        phone TEXT,
        updated_at TEXT
      ) WITHOUT ROWID`,
    ),
    env.MST_D1.prepare(
      `CREATE TABLE IF NOT EXISTS d1_meta (
        k TEXT PRIMARY KEY NOT NULL,
        v TEXT NOT NULL
      ) WITHOUT ROWID`,
    ),
    env.MST_D1.prepare(`INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('total_businesses', '0')`),
    env.MST_D1.prepare(`INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('with_phone', '0')`),
    env.MST_D1.prepare(`INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('with_email', '0')`),
    env.MST_D1.prepare(`INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('last_imported_at', '')`),
  ]);
}

async function handleD1Stats(env, corsHeaders) {
  if (!hasD1Binding(env)) {
    return jsonResponse(
      {
        ok: true,
        hasD1: false,
        totalBusinesses: 0,
        withPhone: 0,
        withEmail: 0,
        lastImportedAt: null,
      },
      200,
      corsHeaders,
    );
  }
  const stats = await readD1MetaStats(env);
  return jsonResponse({ ok: true, ...stats }, 200, corsHeaders);
}

async function handleD1Lookup(request, url, env, corsHeaders) {
  if (!hasD1Binding(env)) {
    return jsonResponse({ ok: true, hasD1: false, found: false, item: null }, 200, corsHeaders);
  }

  const rawMst = (url.searchParams.get('mst') || '').trim();
  const cleanMst = normalizeD1Mst(rawMst);
  if (!cleanMst) {
    return jsonResponse({ ok: false, error: 'Tham số mst không hợp lệ.' }, 400, corsHeaders);
  }

  const [access, row] = await Promise.all([
    resolveD1CallerAccess(request, env),
    env.MST_D1.prepare(
      `SELECT mst, ten, dia_chi, dai_dien, tinh_trang, loai_hinh, ngay_dk, nganh_nghe, co_quan_thue, email, phone, updated_at
       FROM businesses WHERE mst = ? LIMIT 1`,
    )
      .bind(cleanMst)
      .first()
      .catch(() => null),
  ]);

  if (!row) {
    return jsonResponse({ ok: true, hasD1: true, found: false, item: null }, 200, corsHeaders);
  }

  return jsonResponse(
    {
      ok: true,
      hasD1: true,
      found: true,
      item: formatD1RowForClient(row, access),
    },
    200,
    corsHeaders,
  );
}

async function handleD1Batch(request, env, corsHeaders) {
  if (!hasD1Binding(env)) {
    return jsonResponse({ ok: true, hasD1: false, items: {} }, 200, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Payload JSON không hợp lệ.' }, 400, corsHeaders);
  }

  const rawList = Array.isArray(body?.msts) ? body.msts : [];
  const uniqueMsts = [];
  const seen = new Set();
  for (const raw of rawList) {
    const clean = normalizeD1Mst(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    uniqueMsts.push(clean);
    if (uniqueMsts.length >= 80) break;
  }

  if (uniqueMsts.length === 0) {
    return jsonResponse({ ok: true, hasD1: true, items: {} }, 200, corsHeaders);
  }

  const placeholders = uniqueMsts.map(() => '?').join(',');
  const [access, queryRes] = await Promise.all([
    resolveD1CallerAccess(request, env),
    env.MST_D1.prepare(
      `SELECT mst, ten, dia_chi, dai_dien, tinh_trang, loai_hinh, ngay_dk, nganh_nghe, co_quan_thue, email, phone, updated_at
       FROM businesses WHERE mst IN (${placeholders})`,
    )
      .bind(...uniqueMsts)
      .all()
      .catch(() => ({ results: [] })),
  ]);

  const items = {};
  for (const row of queryRes?.results || []) {
    const formatted = formatD1RowForClient(row, access);
    if (formatted && formatted.mst) {
      items[formatted.mst] = formatted;
    }
  }

  return jsonResponse({ ok: true, hasD1: true, items }, 200, corsHeaders);
}

async function handleD1Import(request, env, corsHeaders) {
  if (!hasD1Binding(env)) {
    return jsonResponse(
      {
        ok: false,
        error:
          'Cloudflare Worker chưa gắn D1 database binding MST_D1. Vui lòng tạo D1 và gắn binding MST_D1 trong Cloudflare Dashboard.',
      },
      503,
      corsHeaders,
    );
  }

  const access = await resolveD1CallerAccess(request, env);
  if (!access.authenticated || !access.isPrimaryAdmin) {
    return jsonResponse(
      { ok: false, error: 'Chỉ tài khoản Quản trị chính đã đăng nhập mới có quyền nạp dữ liệu vào Kho D1.' },
      403,
      corsHeaders,
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Payload JSON không hợp lệ.' }, 400, corsHeaders);
  }

  await ensureD1Schema(env);

  // Tùy chọn đếm lại số liệu thực tế từ bảng businesses vào d1_meta (khi Admin chủ động bấm sau khi nạp CLI)
  if (body?.action === 'recount_meta') {
    const countsRow = await env.MST_D1.prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN phone IS NOT NULL AND TRIM(phone) != '' THEN 1 ELSE 0 END) AS with_phone,
        SUM(CASE WHEN email IS NOT NULL AND TRIM(email) != '' THEN 1 ELSE 0 END) AS with_email
       FROM businesses`,
    ).first();

    const total = Number(countsRow?.total || 0) || 0;
    const withPhone = Number(countsRow?.with_phone || 0) || 0;
    const withEmail = Number(countsRow?.with_email || 0) || 0;
    const nowIso = new Date().toISOString();

    await env.MST_D1.batch([
      env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('total_businesses', ?)`).bind(
        String(Math.floor(total)),
      ),
      env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('with_phone', ?)`).bind(
        String(Math.floor(withPhone)),
      ),
      env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('with_email', ?)`).bind(
        String(Math.floor(withEmail)),
      ),
      env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('last_imported_at', ?)`).bind(
        nowIso,
      ),
    ]);

    const stats = await readD1MetaStats(env);
    return jsonResponse({ ok: true, ...stats }, 200, corsHeaders);
  }

  // Tùy chọn đồng bộ lại bộ đếm (chỉ chạy khi Admin chủ động bấm cuối đợt nạp)
  if (body?.action === 'update_meta') {
    const total = Number(body.totalBusinesses);
    const withPhone = Number(body.withPhone);
    const withEmail = Number(body.withEmail);
    const nowIso = new Date().toISOString();

    if (
      Number.isFinite(total) &&
      total >= 0 &&
      Number.isFinite(withPhone) &&
      withPhone >= 0 &&
      Number.isFinite(withEmail) &&
      withEmail >= 0
    ) {
      await env.MST_D1.batch([
        env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('total_businesses', ?)`).bind(
          String(Math.floor(total)),
        ),
        env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('with_phone', ?)`).bind(
          String(Math.floor(withPhone)),
        ),
        env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('with_email', ?)`).bind(
          String(Math.floor(withEmail)),
        ),
        env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('last_imported_at', ?)`).bind(
          nowIso,
        ),
      ]);
      const stats = await readD1MetaStats(env);
      return jsonResponse({ ok: true, ...stats }, 200, corsHeaders);
    }

    return jsonResponse({ ok: false, error: 'Tham số thống kê không hợp lệ.' }, 400, corsHeaders);
  }

  const rawRows = Array.isArray(body?.rows) ? body.rows : [];
  if (rawRows.length === 0) {
    return jsonResponse({ ok: false, error: 'Danh sách rows trống.' }, 400, corsHeaders);
  }
  if (rawRows.length > 300) {
    return jsonResponse(
      { ok: false, error: 'Mỗi lô nạp tối đa 300 dòng để tối ưu bộ nhớ Worker.' },
      400,
      corsHeaders,
    );
  }

  // Khử trùng lặp ngay trong lô theo MST chuẩn hóa
  const dedup = new Map();
  let skipped = 0;
  const todayStr = new Date().toISOString().slice(0, 10);

  for (const row of rawRows) {
    if (!row || typeof row !== 'object') {
      skipped += 1;
      continue;
    }
    const mst = normalizeD1Mst(row.mst);
    if (!mst) {
      skipped += 1;
      continue;
    }
    const rec = {
      mst,
      ten: cleanD1String(row.ten, 280) || '',
      dia_chi: cleanD1String(row.diaChi, 420),
      dai_dien: cleanD1String(row.daiDien, 140),
      tinh_trang: cleanD1String(row.tinhTrang, 180),
      loai_hinh: cleanD1String(row.loaiHinh, 110),
      ngay_dk: cleanD1String(row.ngayDk, 32),
      nganh_nghe: cleanD1String(row.nganhNghe, 240),
      co_quan_thue: cleanD1String(row.coQuanThue, 160),
      email: normalizeD1Email(row.email),
      phone: normalizeD1Phone(row.phone),
      updated_at: cleanD1String(row.updatedAt, 32) || todayStr,
    };

    const prev = dedup.get(mst);
    if (!prev) {
      dedup.set(mst, rec);
    } else {
      dedup.set(mst, {
        mst,
        ten: rec.ten || prev.ten,
        dia_chi: rec.dia_chi || prev.dia_chi,
        dai_dien: rec.dai_dien || prev.dai_dien,
        tinh_trang: rec.tinh_trang || prev.tinh_trang,
        loai_hinh: rec.loai_hinh || prev.loai_hinh,
        ngay_dk: rec.ngay_dk || prev.ngay_dk,
        nganh_nghe: rec.nganh_nghe || prev.nganh_nghe,
        co_quan_thue: rec.co_quan_thue || prev.co_quan_thue,
        email: rec.email || prev.email,
        phone: rec.phone || prev.phone,
        updated_at: rec.updated_at || prev.updated_at,
      });
    }
  }

  const uniqueEntries = Array.from(dedup.values());
  if (uniqueEntries.length === 0) {
    return jsonResponse({ ok: true, upserted: 0, skipped }, 200, corsHeaders);
  }

  const upsertSql = `INSERT INTO businesses (mst,ten,dia_chi,dai_dien,tinh_trang,loai_hinh,ngay_dk,nganh_nghe,co_quan_thue,email,phone,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(mst) DO UPDATE SET
      ten = COALESCE(NULLIF(excluded.ten,''), businesses.ten),
      dia_chi = COALESCE(NULLIF(excluded.dia_chi,''), businesses.dia_chi),
      dai_dien = COALESCE(NULLIF(excluded.dai_dien,''), businesses.dai_dien),
      tinh_trang = COALESCE(NULLIF(excluded.tinh_trang,''), businesses.tinh_trang),
      loai_hinh = COALESCE(NULLIF(excluded.loai_hinh,''), businesses.loai_hinh),
      ngay_dk = COALESCE(NULLIF(excluded.ngay_dk,''), businesses.ngay_dk),
      nganh_nghe = COALESCE(NULLIF(excluded.nganh_nghe,''), businesses.nganh_nghe),
      co_quan_thue = COALESCE(NULLIF(excluded.co_quan_thue,''), businesses.co_quan_thue),
      email = COALESCE(NULLIF(excluded.email,''), businesses.email),
      phone = COALESCE(NULLIF(excluded.phone,''), businesses.phone),
      updated_at = COALESCE(NULLIF(excluded.updated_at,''), businesses.updated_at)`;

  const statements = uniqueEntries.map((r) =>
    env.MST_D1.prepare(upsertSql).bind(
      r.mst,
      r.ten,
      r.dia_chi,
      r.dai_dien,
      r.tinh_trang,
      r.loai_hinh,
      r.ngay_dk,
      r.nganh_nghe,
      r.co_quan_thue,
      r.email,
      r.phone,
      r.updated_at,
    ),
  );

  // Ghi 100 lệnh mỗi batch D1 để tối ưu tốc độ và tránh vượt kích thước gói HTTP
  const BATCH_CHUNK = 100;
  for (let i = 0; i < statements.length; i += BATCH_CHUNK) {
    await env.MST_D1.batch(statements.slice(i, i + BATCH_CHUNK));
  }

  return jsonResponse(
    {
      ok: true,
      upserted: uniqueEntries.length,
      skipped,
    },
    200,
    corsHeaders,
  );
}

function taxLookupPayloadToD1Row(result) {
  return {
    mst: result?.mst || '',
    ten: result?.tenChinhThuc || '',
    diaChi: result?.diaChi || '',
    daiDien: result?.nguoiDaiDien || '',
    tinhTrang: result?.tinhTrangGoc || '',
    loaiHinh: result?.loaiHinh || '',
    ngayDk: result?.ngayDangKy || '',
    nganhNghe: result?.nganhNgheChinh || '',
    coQuanThue: result?.coQuanThue || '',
    email: result?.email || '',
    phone: result?.soDienThoai || '',
    // Luôn đóng dấu ngày đồng bộ thực tế trên D1 (YYYY-MM-DD) để tránh mốc ngày thay đổi cũ gây vòng lặp tra lại
    updatedAt: new Date().toISOString().slice(0, 10),
  };
}

function scheduleD1AutoUpsert(ctx, env, rows, options = {}) {
  if (!hasD1Binding(env) || !Array.isArray(rows) || rows.length === 0) return;
  const task = upsertRecordsIntoD1WithMeta(env, rows, options).catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(task);
  }
}

/**
 * Tự động gộp bản ghi mới vào D1 thông minh (chống trùng MST, bỏ qua nếu không có thay đổi để tiết kiệm quota ghi miễn phí,
 * và tự cộng dồn d1_meta mà không bao giờ quét toàn bảng COUNT(*)).
 */
async function upsertRecordsIntoD1WithMeta(env, rawRows, options = {}) {
  if (!hasD1Binding(env) || !Array.isArray(rawRows) || rawRows.length === 0) {
    return { written: 0, unchanged: 0, skipped: 0, deltaTotal: 0 };
  }

  const fillMissingOnly = Boolean(options.fillMissingOnly);
  const todayStr = new Date().toISOString().slice(0, 10);
  const dedup = new Map();
  let skipped = 0;

  for (const row of rawRows) {
    if (!row || typeof row !== 'object') {
      skipped += 1;
      continue;
    }
    const mst = normalizeD1Mst(row.mst);
    if (!mst) {
      skipped += 1;
      continue;
    }

    const rec = {
      mst,
      ten: cleanD1String(row.ten, 280),
      dia_chi: cleanD1String(row.diaChi, 420),
      dai_dien: cleanD1String(row.daiDien, 140),
      tinh_trang: cleanD1String(row.tinhTrang, 180),
      loai_hinh: cleanD1String(row.loaiHinh, 110),
      ngay_dk: cleanD1String(row.ngayDk, 32),
      nganh_nghe: cleanD1String(row.nganhNghe, 240),
      co_quan_thue: cleanD1String(row.coQuanThue, 160),
      email: normalizeD1Email(row.email),
      phone: normalizeD1Phone(row.phone),
      updated_at: cleanD1String(row.updatedAt, 32) || todayStr,
    };

    if (
      !rec.ten &&
      !rec.dia_chi &&
      !rec.dai_dien &&
      !rec.tinh_trang &&
      !rec.loai_hinh &&
      !rec.ngay_dk &&
      !rec.nganh_nghe &&
      !rec.co_quan_thue &&
      !rec.email &&
      !rec.phone
    ) {
      skipped += 1;
      continue;
    }

    const prev = dedup.get(mst);
    if (!prev) {
      dedup.set(mst, rec);
    } else {
      dedup.set(mst, {
        mst,
        ten: rec.ten || prev.ten,
        dia_chi: rec.dia_chi || prev.dia_chi,
        dai_dien: rec.dai_dien || prev.dai_dien,
        tinh_trang: rec.tinh_trang || prev.tinh_trang,
        loai_hinh: rec.loai_hinh || prev.loai_hinh,
        ngay_dk: rec.ngay_dk || prev.ngay_dk,
        nganh_nghe: rec.nganh_nghe || prev.nganh_nghe,
        co_quan_thue: rec.co_quan_thue || prev.co_quan_thue,
        email: rec.email || prev.email,
        phone: rec.phone || prev.phone,
        updated_at: rec.updated_at || prev.updated_at,
      });
    }
  }

  const entries = Array.from(dedup.values()).slice(0, 100);
  if (entries.length === 0) {
    return { written: 0, unchanged: 0, skipped, deltaTotal: 0 };
  }

  const existingMap = new Map();
  const READ_CHUNK = 80;
  for (let i = 0; i < entries.length; i += READ_CHUNK) {
    const chunkMsts = entries.slice(i, i + READ_CHUNK).map((e) => e.mst);
    const placeholders = chunkMsts.map(() => '?').join(',');
    try {
      const res = await env.MST_D1.prepare(
        `SELECT mst, ten, dia_chi, dai_dien, tinh_trang, loai_hinh, ngay_dk, nganh_nghe, co_quan_thue, email, phone, updated_at
         FROM businesses WHERE mst IN (${placeholders})`,
      )
        .bind(...chunkMsts)
        .all();
      for (const r of res?.results || []) {
        if (r && r.mst) existingMap.set(String(r.mst), r);
      }
    } catch {
      await ensureD1Schema(env);
    }
  }

  const fieldsToCompare = [
    'ten',
    'dia_chi',
    'dai_dien',
    'tinh_trang',
    'loai_hinh',
    'ngay_dk',
    'nganh_nghe',
    'co_quan_thue',
    'email',
    'phone',
  ];

  const isExistingTimestampOld = (rawUpdated) => {
    return isD1TimestampOlderThanDays(rawUpdated, 7);
  };

  const toWrite = [];
  let unchanged = 0;
  let deltaTotal = 0;
  let deltaPhone = 0;
  let deltaEmail = 0;

  for (const rec of entries) {
    const cur = existingMap.get(rec.mst);
    if (!cur) {
      toWrite.push(rec);
      deltaTotal += 1;
      if (rec.phone) deltaPhone += 1;
      if (rec.email) deltaEmail += 1;
      continue;
    }

    let changed = false;
    for (const f of fieldsToCompare) {
      const incomingVal = rec[f] || '';
      const currentVal = String(cur[f] || '').trim();
      if (!incomingVal) continue;
      if (fillMissingOnly) {
        if (!currentVal) {
          changed = true;
          break;
        }
      } else if (incomingVal !== currentVal) {
        changed = true;
        break;
      }
    }

    // Nếu là lượt tra mới xác thực lại bản ghi cũ (>7 ngày) dù nội dung không đổi -> làm mới mốc updated_at để không lặp lại tra GDT
    if (!changed && !fillMissingOnly && isExistingTimestampOld(cur.updated_at)) {
      rec.updated_at = todayStr;
      changed = true;
    }

    if (!changed) {
      unchanged += 1;
      continue;
    }

    toWrite.push(rec);
    if (rec.phone && !String(cur.phone || '').trim()) deltaPhone += 1;
    if (rec.email && !String(cur.email || '').trim()) deltaEmail += 1;
  }

  if (toWrite.length === 0) {
    return { written: 0, unchanged, skipped, deltaTotal: 0 };
  }

  const upsertSql = fillMissingOnly
    ? `INSERT INTO businesses (mst,ten,dia_chi,dai_dien,tinh_trang,loai_hinh,ngay_dk,nganh_nghe,co_quan_thue,email,phone,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(mst) DO UPDATE SET
         ten = COALESCE(NULLIF(businesses.ten,''), excluded.ten),
         dia_chi = COALESCE(NULLIF(businesses.dia_chi,''), excluded.dia_chi),
         dai_dien = COALESCE(NULLIF(businesses.dai_dien,''), excluded.dai_dien),
         tinh_trang = COALESCE(NULLIF(businesses.tinh_trang,''), excluded.tinh_trang),
         loai_hinh = COALESCE(NULLIF(businesses.loai_hinh,''), excluded.loai_hinh),
         ngay_dk = COALESCE(NULLIF(businesses.ngay_dk,''), excluded.ngay_dk),
         nganh_nghe = COALESCE(NULLIF(businesses.nganh_nghe,''), excluded.nganh_nghe),
         co_quan_thue = COALESCE(NULLIF(businesses.co_quan_thue,''), excluded.co_quan_thue),
         email = COALESCE(NULLIF(businesses.email,''), excluded.email),
         phone = COALESCE(NULLIF(businesses.phone,''), excluded.phone),
         updated_at = COALESCE(NULLIF(excluded.updated_at,''), businesses.updated_at)`
    : `INSERT INTO businesses (mst,ten,dia_chi,dai_dien,tinh_trang,loai_hinh,ngay_dk,nganh_nghe,co_quan_thue,email,phone,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(mst) DO UPDATE SET
         ten = COALESCE(NULLIF(excluded.ten,''), businesses.ten),
         dia_chi = COALESCE(NULLIF(excluded.dia_chi,''), businesses.dia_chi),
         dai_dien = COALESCE(NULLIF(excluded.dai_dien,''), businesses.dai_dien),
         tinh_trang = COALESCE(NULLIF(excluded.tinh_trang,''), businesses.tinh_trang),
         loai_hinh = COALESCE(NULLIF(excluded.loai_hinh,''), businesses.loai_hinh),
         ngay_dk = COALESCE(NULLIF(excluded.ngay_dk,''), businesses.ngay_dk),
         nganh_nghe = COALESCE(NULLIF(excluded.nganh_nghe,''), businesses.nganh_nghe),
         co_quan_thue = COALESCE(NULLIF(excluded.co_quan_thue,''), businesses.co_quan_thue),
         email = COALESCE(NULLIF(excluded.email,''), businesses.email),
         phone = COALESCE(NULLIF(excluded.phone,''), businesses.phone),
         updated_at = COALESCE(NULLIF(excluded.updated_at,''), businesses.updated_at)`;

  const statements = toWrite.map((r) =>
    env.MST_D1.prepare(upsertSql).bind(
      r.mst,
      r.ten || '',
      r.dia_chi,
      r.dai_dien,
      r.tinh_trang,
      r.loai_hinh,
      r.ngay_dk,
      r.nganh_nghe,
      r.co_quan_thue,
      r.email,
      r.phone,
      r.updated_at,
    ),
  );

  const nowIso = new Date().toISOString();
  if (deltaTotal > 0) {
    statements.push(
      env.MST_D1.prepare(
        `INSERT INTO d1_meta (k, v) VALUES ('total_businesses', ?)
         ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(COALESCE(NULLIF(d1_meta.v,''),'0') AS INTEGER) + ? AS TEXT)`,
      ).bind(String(deltaTotal), deltaTotal),
    );
  }
  if (deltaPhone > 0) {
    statements.push(
      env.MST_D1.prepare(
        `INSERT INTO d1_meta (k, v) VALUES ('with_phone', ?)
         ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(COALESCE(NULLIF(d1_meta.v,''),'0') AS INTEGER) + ? AS TEXT)`,
      ).bind(String(deltaPhone), deltaPhone),
    );
  }
  if (deltaEmail > 0) {
    statements.push(
      env.MST_D1.prepare(
        `INSERT INTO d1_meta (k, v) VALUES ('with_email', ?)
         ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(COALESCE(NULLIF(d1_meta.v,''),'0') AS INTEGER) + ? AS TEXT)`,
      ).bind(String(deltaEmail), deltaEmail),
    );
  }
  statements.push(
    env.MST_D1.prepare(`INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('last_imported_at', ?)`).bind(nowIso),
  );

  await env.MST_D1.batch(statements);
  return { written: toWrite.length, unchanged, skipped, deltaTotal };
}

/**
 * Route đồng bộ tự động dữ liệu mới từ trình duyệt lên Cloudflare D1 (Zero-Trust RBAC):
 * - Bắt buộc xác thực Firebase Auth ID Token (RS256).
 * - Chỉ cho phép Admin chính hoặc Tài khoản con đang hoạt động (active === true).
 * - Tách chặt quyền sửa Email/SĐT ngay tại Worker: nếu không có quyền canEditContact + canViewEmail/Phone thì tự cắt bỏ trường nhạy cảm.
 */
async function handleD1Sync(request, env, corsHeaders) {
  if (!hasD1Binding(env)) {
    return jsonResponse({ ok: true, hasD1: false, written: 0, unchanged: 0, skipped: 0 }, 200, corsHeaders);
  }

  const access = await resolveD1CallerAccess(request, env);
  if (!access.authenticated || (!access.isPrimaryAdmin && !access.active)) {
    return jsonResponse(
      { ok: false, error: 'Cần đăng nhập tài khoản được cấp quyền để đồng bộ dữ liệu lên Kho D1.' },
      403,
      corsHeaders,
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Payload JSON không hợp lệ.' }, 400, corsHeaders);
  }

  const rawRows = Array.isArray(body?.rows) ? body.rows : [];
  if (rawRows.length === 0) {
    return jsonResponse({ ok: true, hasD1: true, written: 0, unchanged: 0, skipped: 0 }, 200, corsHeaders);
  }
  if (rawRows.length > 100) {
    return jsonResponse({ ok: false, error: 'Mỗi lượt đồng bộ tự động tối đa 100 bản ghi.' }, 400, corsHeaders);
  }

  const allowEmailWrite = access.isPrimaryAdmin || (access.canEditContact && access.canViewEmail);
  const allowPhoneWrite = access.isPrimaryAdmin || (access.canEditContact && access.canViewPhone);

  const sanitizedRows = rawRows
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      mst: r.mst,
      ten: r.ten,
      diaChi: r.diaChi,
      daiDien: r.daiDien,
      tinhTrang: r.tinhTrang,
      loaiHinh: r.loaiHinh,
      ngayDk: r.ngayDk,
      nganhNghe: r.nganhNghe,
      coQuanThue: r.coQuanThue,
      email: allowEmailWrite ? r.email : '',
      phone: allowPhoneWrite ? r.phone : '',
      updatedAt: r.updatedAt,
    }));

  const result = await upsertRecordsIntoD1WithMeta(env, sanitizedRows, {
    fillMissingOnly: body?.fillMissingOnly === true,
  });

  return jsonResponse({ ok: true, hasD1: true, ...result }, 200, corsHeaders);
}

function isD1TimestampOlderThanDays(rawUpdated, days) {
  const s = String(rawUpdated || '').trim();
  if (!s) return true;
  let ms = NaN;
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmy) {
    ms = Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
  } else {
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    ms = iso
      ? Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))
      : Date.parse(s);
  }
  if (!Number.isFinite(ms)) return true;
  return Date.now() - ms > days * 24 * 60 * 60 * 1000;
}

/**
 * Tra cứu độc lập phía máy chủ cho 1 MST từ nguồn công khai (VietQR + Esgoo + dự phòng chính thức Tổng cục Thuế GDT)
 * để tạo bản ghi 100% do Worker xác thực trước khi ghi vào Cloudflare D1.
 */
async function fetchServerVerifiedBusinessForD1(mst, env, allowGdtFallback = true) {
  const digits = mst.replace(/\D/g, '');
  const isPersonal = digits.length === 12;

  const [vqSettled, esSettled] = await Promise.allSettled([
    lookupVietQR(mst),
    isPersonal ? Promise.resolve(null) : lookupEsgoo(mst),
  ]);

  const vq = vqSettled.status === 'fulfilled' && vqSettled.value?.ok && vqSettled.value?.found
    ? vqSettled.value
    : null;
  const es = esSettled.status === 'fulfilled' && esSettled.value?.ok && esSettled.value?.found
    ? esSettled.value
    : null;

  // Nếu IP Worker bị VietQR giới hạn 429 và Esgoo chưa có đủ tên + trạng thái thuế -> tra trực tiếp cổng chính thức Tổng cục Thuế (GDT)
  let gdt = null;
  const hasCoreFromFastApis = Boolean(
    (vq?.tenChinhThuc || es?.tenChinhThuc) &&
    (vq?.tinhTrangGoc || es?.tinhTrangGoc),
  );
  if (!hasCoreFromFastApis && allowGdtFallback && hasAnyVisionCaptchaSolver(env)) {
    try {
      const gdtRes = await lookupGdt(mst, isPersonal ? 'cn' : 'dn', env);
      if (gdtRes?.ok && gdtRes?.found) {
        gdt = gdtRes;
      }
    } catch {
      // Bỏ qua nếu cổng GDT tạm gián đoạn
    }
  }

  let dnBiz = null;
  let ttc = null;
  let mstSite = null;

  // Bổ sung hồ sơ chi tiết (đại diện, ngày ĐK, loại hình, ngành nghề, liên hệ công khai) nếu còn thiếu
  const needsProfileEnrich =
    !isPersonal &&
    (!gdt?.nguoiDaiDien || !es?.ngayDangKy || !vq?.tinhTrangGoc);
  if (needsProfileEnrich) {
    const [dnBizSettled, ttcSettled, mstSettled] = await Promise.allSettled([
      enrichFromDoanhNghiepBiz(mst),
      enrichFromTratencongty(mst),
      enrichFromMasothue(mst),
    ]);
    dnBiz = dnBizSettled.status === 'fulfilled' ? dnBizSettled.value : null;
    ttc = ttcSettled.status === 'fulfilled' ? ttcSettled.value : null;
    mstSite = mstSettled.status === 'fulfilled' ? mstSettled.value : null;
  }

  const ten = cleanD1String(
    gdt?.tenChinhThuc || vq?.tenChinhThuc || es?.tenChinhThuc || mstSite?.tenChinhThuc || dnBiz?.tenChinhThuc || '',
    280,
  );
  const diaChi = cleanD1String(
    gdt?.diaChi || vq?.diaChi || es?.diaChi || dnBiz?.diaChi || ttc?.diaChi || mstSite?.diaChi || '',
    420,
  );
  const daiDien = cleanD1String(
    gdt?.nguoiDaiDien || es?.nguoiDaiDien || dnBiz?.nguoiDaiDien || ttc?.nguoiDaiDien || mstSite?.nguoiDaiDien || vq?.nguoiDaiDien || '',
    140,
  );
  const tinhTrang = cleanD1String(
    gdt?.tinhTrangGoc || vq?.tinhTrangGoc || es?.tinhTrangGoc || mstSite?.tinhTrangGoc || dnBiz?.tinhTrangGoc || ttc?.tinhTrangGoc || '',
    180,
  );
  const loaiHinh = cleanD1String(
    dnBiz?.loaiHinh || ttc?.loaiHinh || mstSite?.loaiHinh || es?.loaiHinh || '',
    110,
  );
  const ngayDk = cleanD1String(
    es?.ngayDangKy || dnBiz?.ngayDangKy || ttc?.ngayDangKy || mstSite?.ngayDangKy || '',
    32,
  );
  const nganhNghe = cleanD1String(
    mstSite?.nganhNgheChinh || dnBiz?.nganhNgheChinh || ttc?.nganhNgheChinh || '',
    240,
  );
  const coQuanThue = cleanD1String(
    gdt?.coQuanThue || mstSite?.coQuanThue || vq?.coQuanThue || es?.coQuanThue || '',
    160,
  );
  const email = normalizeD1Email(dnBiz?.email || ttc?.email || mstSite?.email || '');
  const phone = normalizeD1Phone(dnBiz?.soDienThoai || ttc?.soDienThoai || mstSite?.soDienThoai || '');

  if (!ten && !diaChi && !tinhTrang) {
    return null;
  }

  return {
    mst,
    ten,
    diaChi,
    daiDien,
    tinhTrang,
    loaiHinh,
    ngayDk,
    nganhNghe,
    coQuanThue,
    email,
    phone,
    updatedAt: new Date().toISOString().slice(0, 10),
  };
}

/**
 * Route làm mới & đồng bộ Cloudflare D1 100% xác thực phía máy chủ (Zero-Trust):
 * - Hoạt động cả khi người dùng CHƯA đăng nhập (khách tra cứu nhanh / hàng loạt).
 * - Client chỉ gửi danh sách mã số thuế (`{ msts: [...] }`, tối đa 5 MST/lượt) — tuyệt đối KHÔNG tin dữ liệu doanh nghiệp từ client.
 * - Worker tự kiểm tra D1: nếu bản ghi đã có đủ tên + trạng thái thuế và cập nhật trong vòng 7 ngày thì bỏ qua ngay (0 lượt ghi, 0 gọi nguồn ngoài).
 * - Nếu bản ghi chưa có, thiếu trạng thái thuế hoặc đã cũ -> Worker tự tra trực tiếp từ VietQR/Esgoo/Tổng cục Thuế GDT rồi ghi ngược vào D1.
 */
async function handleD1Refresh(request, env, corsHeaders) {
  if (!hasD1Binding(env)) {
    return jsonResponse({ ok: true, hasD1: false, refreshed: 0, skippedFresh: 0 }, 200, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Payload JSON không hợp lệ.' }, 400, corsHeaders);
  }

  const rawMsts = Array.isArray(body?.msts) ? body.msts : [];
  const uniqueMsts = [];
  const seen = new Set();
  for (const raw of rawMsts) {
    const mst = normalizeD1Mst(raw);
    if (mst && !seen.has(mst)) {
      seen.add(mst);
      uniqueMsts.push(mst);
      if (uniqueMsts.length >= 5) break;
    }
  }

  if (uniqueMsts.length === 0) {
    return jsonResponse({ ok: true, hasD1: true, refreshed: 0, skippedFresh: 0 }, 200, corsHeaders);
  }

  // Đọc nhanh hiện trạng trên D1 (tối đa 5 row reads) để chỉ làm mới những MST thật sự cần
  const existingMap = new Map();
  try {
    const placeholders = uniqueMsts.map(() => '?').join(',');
    const res = await env.MST_D1.prepare(
      `SELECT mst, ten, dia_chi, dai_dien, tinh_trang, ngay_dk, updated_at FROM businesses WHERE mst IN (${placeholders})`,
    )
      .bind(...uniqueMsts)
      .all();
    for (const r of res?.results || []) {
      if (r && r.mst) existingMap.set(String(r.mst), r);
    }
  } catch {
    await ensureD1Schema(env);
  }

  const mstsToRefresh = [];
  let skippedFresh = 0;

  for (const mst of uniqueMsts) {
    const cur = existingMap.get(mst);
    if (!cur) {
      mstsToRefresh.push(mst);
      continue;
    }
    const isPersonal = mst.replace(/\D/g, '').length === 12;
    const hasCoreFields =
      Boolean(String(cur.ten || '').trim()) &&
      Boolean(String(cur.tinh_trang || '').trim()) &&
      (isPersonal ||
        (Boolean(String(cur.dai_dien || '').trim()) &&
          Boolean(String(cur.ngay_dk || '').trim())));
    const isFresh = hasCoreFields && !isD1TimestampOlderThanDays(cur.updated_at, 7);
    if (isFresh) {
      skippedFresh += 1;
    } else {
      mstsToRefresh.push(mst);
    }
  }

  if (mstsToRefresh.length === 0) {
    return jsonResponse(
      { ok: true, hasD1: true, refreshed: 0, unchanged: 0, skippedFresh },
      200,
      corsHeaders,
    );
  }

  // Chạy tuần tự an toàn (tối đa 2 lượt dự phòng GDT mỗi request để không vượt giới hạn tần suất cổng .gov.vn)
  const verifiedRows = [];
  let gdtFallbackCount = 0;
  for (const mst of mstsToRefresh) {
    try {
      const allowGdt = gdtFallbackCount < 2;
      const row = await fetchServerVerifiedBusinessForD1(mst, env, allowGdt);
      if (allowGdt) gdtFallbackCount += 1;
      if (row) verifiedRows.push(row);
    } catch {
      // Bỏ qua lỗi từng MST riêng lẻ
    }
  }

  if (verifiedRows.length === 0) {
    return jsonResponse(
      { ok: true, hasD1: true, refreshed: 0, unchanged: 0, skippedFresh },
      200,
      corsHeaders,
    );
  }

  const writeResult = await upsertRecordsIntoD1WithMeta(env, verifiedRows, {
    fillMissingOnly: false,
  });

  return jsonResponse(
    {
      ok: true,
      hasD1: true,
      refreshed: writeResult.written,
      unchanged: writeResult.unchanged,
      skippedFresh,
    },
    200,
    corsHeaders,
  );
}





