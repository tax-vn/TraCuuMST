import React, { useState } from 'react';
import {
  X,
  CheckCircle2,
  XCircle,
  Loader2,
  Server,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  AppSettings,
  CacheDurationDays,
  CaptchaSolverMode,
  D1RefreshDays,
  WorkerHealthResponse,
} from '../types';
import {
  checkWorkerHealth,
  getEnvApiBaseUrl,
  resolveWorkerBaseUrl,
} from '../services/taxApiClient';

interface SettingsModalProps {
  isOpen: boolean;
  settings: AppSettings;
  onSave: (next: AppSettings) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  settings,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [testing, setTesting] = useState(false);
  const [healthResult, setHealthResult] = useState<WorkerHealthResponse | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  // Đồng bộ mỗi khi mở modal
  React.useEffect(() => {
    if (isOpen) {
      setDraft(settings);
      setHealthResult(null);
    }
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const envUrl = getEnvApiBaseUrl();
  const resolved = resolveWorkerBaseUrl(draft);

  const handleTestHealth = async () => {
    setTesting(true);
    setHealthResult(null);
    const res = await checkWorkerHealth(resolved.baseUrl);
    setHealthResult(res);
    setTesting(false);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      ...draft,
      workerUrl: draft.workerUrl.trim().replace(/\/+$/, ''),
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Cài đặt Cloudflare Worker và Hàng đợi"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl max-h-[90vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Server className="w-5 h-5 text-blue-700 shrink-0" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Cài đặt Kết nối Worker & Hàng đợi Tra cứu
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Thay đổi URL Cloudflare Worker tức thì mà không cần biên dịch lại ứng dụng
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cài đặt"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* URL Cloudflare Worker */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-800">
              URL Cloudflare Worker (Ưu tiên 1 — lưu trên trình duyệt)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={draft.workerUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  setDraft({
                    ...draft,
                    workerUrl: val,
                  });
                }}
                placeholder="https://tracuums-worker.your-subdomain.workers.dev"
                className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
              <button
                type="button"
                disabled={testing}
                onClick={handleTestHealth}
                className="px-3.5 py-2 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 disabled:opacity-50 rounded-md inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {testing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Đang kiểm tra...
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Kiểm tra kết nối Worker
                  </>
                )}
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              Thứ tự đọc URL: (1) Ô nhập trên → (2) Biến môi trường{' '}
              <span className="font-mono">VITE_API_BASE_URL</span>{' '}
              {envUrl ? `(${envUrl})` : '(chưa đặt)'} → (3) Route cùng tên miền{' '}
              <span className="font-mono">/api/*</span>. Đang áp dụng:{' '}
              <span className="font-mono text-slate-700">
                {resolved.baseUrl || '(Cùng tên miền /api/*)'}
              </span>
            </p>

            {/* Kết quả kiểm tra /api/health */}
            {healthResult && (
              <div
                className={`p-3 rounded-md border text-xs space-y-1 ${
                  healthResult.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {healthResult.ok ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      Kết nối Worker & CORS thành công
                    </>
                  ) : (
                    <>
                      <XCircle className="w-4 h-4 text-red-700 shrink-0" />
                      Kết nối Worker thất bại
                    </>
                  )}
                </div>
                {healthResult.ok ? (
                  <div className="text-emerald-800 space-y-1 pl-5.5">
                    <div>
                      Giải CAPTCHA cục bộ (Trình duyệt):{' '}
                      <strong>
                        {healthResult.supportsLocalSession
                          ? 'Sẵn sàng (SVG Vector + Tesseract OCR — 0 VNĐ)'
                          : 'Chưa cập nhật Worker bản mới'}
                      </strong>
                    </div>
                    <div>
                      Tầng 0 — CAPTCHA_SOLVER_URL (Server OCR cục bộ):{' '}
                      <strong>{healthResult.hasCustomSolver ? 'Đã bật' : 'Không dùng'}</strong>
                    </div>
                    <div>
                      Tầng 1 — Cloudflare Workers AI (<span className="font-mono">env.AI</span>, 0 VNĐ):{' '}
                      <strong>
                        {healthResult.hasWorkersAI
                          ? `Sẵn sàng${healthResult.visionModels?.workersAi?.[0] ? ` (${healthResult.visionModels.workersAi[0]})` : ''}`
                          : 'Chưa gắn binding [ai]'}
                      </strong>
                    </div>
                    <div>
                      Tầng 2 — Groq Vision API (0 VNĐ, tốc độ cao):{' '}
                      <strong>
                        {healthResult.hasGroqKey
                          ? `Đã cấu hình (${healthResult.groqKeyCount || 1} key)`
                          : 'Chưa cấu hình (tùy chọn)'}
                      </strong>
                    </div>
                    <div>
                      Tầng 3 — Gemini Vision API (Dự phòng cuối):{' '}
                      <strong>
                        {healthResult.hasGeminiKey
                          ? `Đã cấu hình (${healthResult.geminiKeyCount || 1} key)`
                          : 'Chưa cấu hình (tùy chọn)'}
                      </strong>
                    </div>
                    <div>
                      Kho gom Bố cáo ĐKKD 24/7 (Cron 15 phút + KV):{' '}
                      <strong>
                        {healthResult.supportsDkkdCronBuffer
                          ? healthResult.hasDkkdKv
                            ? `Sẵn sàng (${healthResult.dkkdBufferCount ?? 0} bố cáo trong kho 7 ngày${
                                healthResult.lastDkkdCronAt
                                  ? ` · Cron gần nhất ${new Date(healthResult.lastDkkdCronAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`
                                  : ''
                              })`
                            : 'Đã bật Cron 15 phút · Chưa gắn KV binding DKKD_KV'
                          : 'Chưa cập nhật bản Worker mới'}
                      </strong>
                    </div>
                    <div>
                      Tải PDF công khai theo MST &amp; Vision AI OCR:{' '}
                      <strong>
                        {healthResult.supportsDkkdPublicPdfSearch && healthResult.supportsDkkdPdfOcr
                          ? 'Sẵn sàng (dichvuthongtin.dkkd.gov.vn + Vision AI 3 tầng)'
                          : 'Chưa cập nhật bản Worker mới'}
                      </strong>
                    </div>
                    <div>
                      Bổ sung hồ sơ DN đa nguồn (TraTenCongTy + MaSoThue):{' '}
                      <strong>
                        {healthResult.supportsMasothueEnrich
                          ? 'Sẵn sàng (chạy song song, tự lọc SĐT bị che)'
                          : 'Chưa cập nhật bản Worker mới'}
                      </strong>
                    </div>
                    <div>
                      Kho dữ liệu MST Cloudflare D1 (<span className="font-mono">MST_D1</span>, 0 VNĐ):{' '}
                      <strong>
                        {healthResult.supportsD1Directory
                          ? healthResult.hasD1
                            ? `Sẵn sàng (${(healthResult.d1TotalBusinesses ?? 0).toLocaleString('vi-VN')} DN · ${(healthResult.d1WithPhone ?? 0).toLocaleString('vi-VN')} SĐT · ${(healthResult.d1WithEmail ?? 0).toLocaleString('vi-VN')} Email${healthResult.supportsD1AutoSync ? ' · Tự động cập nhật mới' : ''})`
                            : 'Chưa gắn binding D1 MST_D1'
                          : 'Chưa cập nhật bản Worker mới'}
                      </strong>
                    </div>
                  </div>
                ) : (
                  <p className="pl-5.5">{healthResult.error}</p>
                )}
              </div>
            )}
          </div>

          {/* Cơ chế giải mã CAPTCHA GDT */}
          <div className="pt-3 border-t border-slate-100 space-y-1.5">
            <label className="block text-xs font-semibold text-slate-800">
              Cơ chế giải mã CAPTCHA Tổng cục Thuế
            </label>
            <select
              value={draft.captchaSolverMode || 'local_first'}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  captchaSolverMode: e.target.value as CaptchaSolverMode,
                })
              }
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="local_first">
                Ưu tiên giải cục bộ (SVG Vector + Tesseract.js), dự phòng Worker AI khi ảnh khó (Khuyên dùng)
              </option>
              <option value="local_only">
                100% cục bộ trên trình duyệt — không gọi AI, không cần GEMINI_API_KEY
              </option>
              <option value="worker_ai">
                Giải trực tiếp trên Cloudflare Worker (Vision AI 3 tầng: Workers AI → Groq → Gemini)
              </option>
            </select>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Chế độ cục bộ dùng thuật toán bóc vector SVG 24×32 + OCR Tesseract.js chạy ngay trong trình duyệt của bạn, hoàn toàn miễn phí và không cần GEMINI_API_KEY.
            </p>
          </div>

          {/* Thời hạn Cache IndexedDB */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                Thời hạn bộ nhớ đệm (IndexedDB Cache)
              </label>
              <select
                value={draft.cacheDays}
                onChange={(e) =>
                  setDraft({ ...draft, cacheDays: Number(e.target.value) as CacheDurationDays })
                }
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value={1}>1 ngày</option>
                <option value={7}>7 ngày (Mặc định khuyên dùng)</option>
                <option value={30}>30 ngày</option>
                <option value={0}>Luôn tra mới (không dùng Cache)</option>
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Bản ghi VietQR cũ trong cache sẽ tự động được nâng cấp lên GDT khi bạn tra ở chế độ Kết hợp / GDT.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                Số luồng & độ trễ an toàn (GDT / HYBRID)
              </label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={draft.gdtConcurrency}
                  onChange={(e) =>
                    setDraft({ ...draft, gdtConcurrency: Number(e.target.value) as 1 | 2 })
                  }
                  className="px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900"
                >
                  <option value={1}>1 luồng (Tuần tự)</option>
                  <option value={2}>2 luồng (Tối đa)</option>
                </select>
                <input
                  type="number"
                  min={1200}
                  max={8000}
                  step={100}
                  value={draft.gdtDelayMs}
                  onChange={(e) =>
                    setDraft({ ...draft, gdtDelayMs: Number(e.target.value) || 2500 })
                  }
                  className="px-2.5 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900"
                  title="Độ trễ giữa các MST (ms)"
                />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                Khuyến nghị: 1 luồng · 2500ms để tránh cổng .gov.vn báo HTTP 429.
              </p>
            </div>
          </div>

          {/* Cấu hình VietQR & Tự động làm mới Kho D1 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                Số luồng & độ trễ (Nguồn VietQR)
              </label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={draft.vietqrConcurrency}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      vietqrConcurrency: Number(e.target.value) as 1 | 2 | 3,
                    })
                  }
                  className="px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900"
                >
                  <option value={1}>1 luồng</option>
                  <option value={2}>2 luồng (Mặc định)</option>
                  <option value={3}>3 luồng</option>
                </select>
                <input
                  type="number"
                  min={250}
                  max={3000}
                  step={50}
                  value={draft.vietqrDelayMs}
                  onChange={(e) =>
                    setDraft({ ...draft, vietqrDelayMs: Number(e.target.value) || 500 })
                  }
                  className="px-2.5 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                Tự động làm mới dữ liệu cũ trên Kho D1
              </label>
              <select
                value={draft.d1RefreshDays ?? 90}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    d1RefreshDays: Number(e.target.value) as D1RefreshDays,
                  })
                }
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value={30}>30 ngày (hoặc khi thiếu trạng thái thuế)</option>
                <option value={90}>90 ngày (Mặc định khuyên dùng)</option>
                <option value={180}>180 ngày</option>
                <option value={0}>Tắt (chỉ dùng dữ liệu D1, chỉ tra mới khi bấm Tra lại)</option>
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Khi bản ghi D1 quá hạn hoặc thiếu trạng thái thuế, hệ thống tự tra mới và đồng bộ ngược vào D1 (kể cả khi chưa đăng nhập); nếu cổng thuế bận sẽ tự dự phòng bằng dữ liệu D1 sẵn có.
              </p>
            </div>
          </div>

          {/* Hướng dẫn nhanh cài đặt Cloudflare Worker */}
          <div className="border border-slate-200 rounded-md overflow-hidden">
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="w-full px-3.5 py-2.5 bg-slate-50 text-left text-xs font-semibold text-slate-700 flex items-center justify-between cursor-pointer hover:bg-slate-100"
            >
              <span>Hướng dẫn nhanh triển khai Cloudflare Worker (miễn phí 100.000 lượt/ngày)</span>
              {showGuide ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showGuide && (
              <ol className="p-3.5 text-xs text-slate-600 space-y-1.5 list-decimal list-inside bg-white">
                <li>
                  Đăng nhập Cloudflare Dashboard → <strong>Workers & Pages</strong> → tạo Worker mới → chọn <strong>Edit Code</strong>.
                </li>
                <li>
                  Dán toàn bộ nội dung tệp <span className="font-mono text-slate-800">cloudflare-worker/worker.js</span> và bấm <strong>Deploy</strong>.
                </li>
                <li>
                  Vào <strong>Settings → Bindings → Add → Workers AI</strong> đặt tên biến là <span className="font-mono text-slate-800">AI</span> để bật Tầng 1 giải CAPTCHA miễn phí (0 VNĐ, không cần API key ngoài).
                </li>
                <li>
                  Vào <strong>Settings → Variables and Secrets</strong>, thêm <span className="font-mono text-slate-800">ALLOWED_ORIGIN</span> (tên miền ứng dụng hoặc <span className="font-mono">*</span>). Tùy chọn thêm <span className="font-mono text-slate-800">GROQ_API_KEY</span> (Tầng 2) và <span className="font-mono text-slate-800">GEMINI_API_KEY</span> (Tầng 3) để dự phòng tự động.
                </li>
                <li>
                  (Khuyên dùng — 0 VNĐ) Vào <strong>Storage &amp; Databases → KV</strong> tạo 1 namespace (VD: <span className="font-mono text-slate-800">dkkd_buffer</span>), rồi gắn vào Worker tại <strong>Settings → Bindings → Add → KV Namespace</strong> với tên biến <span className="font-mono text-slate-800">DKKD_KV</span> để lưu Bố cáo ĐKKD tự động gom ngầm mỗi 15 phút 24/7 kể cả khi tắt máy.
                </li>
                <li>
                  Dán đường dẫn <span className="font-mono text-slate-800">https://...workers.dev</span> vào ô phía trên, bấm <strong>Kiểm tra kết nối Worker</strong> rồi Lưu cài đặt.
                </li>
              </ol>
            )}
          </div>

          {/* Footer */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md cursor-pointer"
            >
              Lưu cài đặt
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
