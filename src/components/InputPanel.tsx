import React, { useRef, useState } from 'react';
import {
  FileSpreadsheet,
  ClipboardPaste,
  Search,
  Upload,
  Loader2,
  AlertCircle,
  CheckCircle2,
  X,
} from 'lucide-react';
import type { ProviderMode } from '../types';

interface InputPanelProps {
  suggestLeadingZero: boolean;
  onToggleSuggestLeadingZero: (value: boolean) => void;
  provider: ProviderMode;
  onChangeProvider: (provider: ProviderMode) => void;
  onFileSelected: (file: File) => void;
  onPasteSubmit: (rawText: string) => void;
  onQuickLookup: (mstInput: string) => Promise<void>;
  quickLookupLoading: boolean;
  quickLookupError: string;
  onClearQuickError: () => void;
  disabled?: boolean;
  currentSourceLabel: string;
  hasRows: boolean;
  onOpenMapper?: () => void;
  canRemapColumns?: boolean;
}

export const InputPanel: React.FC<InputPanelProps> = ({
  suggestLeadingZero,
  onToggleSuggestLeadingZero,
  provider,
  onChangeProvider,
  onFileSelected,
  onPasteSubmit,
  onQuickLookup,
  quickLookupLoading,
  quickLookupError,
  onClearQuickError,
  disabled = false,
  currentSourceLabel,
  hasRows,
  onOpenMapper,
  canRemapColumns = false,
}) => {
  const [activeTab, setActiveTab] = useState<'excel' | 'paste'>('excel');
  const [pasteText, setPasteText] = useState('');
  const [quickInput, setQuickInput] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (disabled) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onFileSelected(file);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onFileSelected(file);
      e.target.value = '';
    }
  };

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickInput.trim() || quickLookupLoading) return;
    await onQuickLookup(quickInput.trim());
  };

  const handlePasteAction = () => {
    if (!pasteText.trim() || disabled) return;
    onPasteSubmit(pasteText);
  };

  return (
    <section className="space-y-3.5 sm:space-y-4">
      {/* Thanh Tra cứu nhanh 1 MST đơn lẻ */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 sm:p-4">
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="shrink-0">
            <h1 className="text-sm font-semibold text-slate-900">
              Tra cứu nhanh Mã số thuế / CCCD
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Nhập MST 10 số, chi nhánh 13 số hoặc số CCCD 12 số để kiểm tra ngay
            </p>
          </div>

          <form
            onSubmit={handleQuickSubmit}
            className="flex-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                inputMode="text"
                value={quickInput}
                onChange={(e) => {
                  setQuickInput(e.target.value);
                  if (quickLookupError) onClearQuickError();
                }}
                placeholder="Ví dụ: 0100109106, 0100109106-001 hoặc 079092014568..."
                className="w-full h-11 sm:h-10 pl-9 pr-10 text-base sm:text-sm font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:font-sans placeholder:text-sm placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition-colors"
              />
              {quickInput && (
                <button
                  type="button"
                  onClick={() => {
                    setQuickInput('');
                    onClearQuickError();
                  }}
                  aria-label="Xóa ô nhập"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-2 rounded cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={!quickInput.trim() || quickLookupLoading}
              className="h-11 sm:h-10 w-full sm:w-auto px-4 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {quickLookupLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Đang tra...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  Tra cứu ngay
                </>
              )}
            </button>
          </form>
        </div>

        {quickLookupError && (
          <div className="mt-2.5 flex items-center gap-2 text-xs text-red-700">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{quickLookupError}</span>
          </div>
        )}
      </div>

      {/* Khu vực Nạp danh sách hàng loạt */}
      <div className="bg-white border border-slate-200 rounded-lg">
        {/* Thanh đầu mục & chọn phương thức nạp + nguồn dữ liệu */}
        <div className="px-3.5 sm:px-4 py-3 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="grid grid-cols-2 w-full sm:w-auto sm:inline-flex items-center p-1 bg-slate-100 rounded-md gap-1 sm:gap-0">
              <button
                type="button"
                onClick={() => setActiveTab('excel')}
                className={`min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium rounded transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'excel'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
                <span>Tải Excel / CSV</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('paste')}
                className={`min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium rounded transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'paste'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ClipboardPaste className="w-3.5 h-3.5 shrink-0" />
                <span>Dán danh sách</span>
              </button>
            </div>

            {canRemapColumns && onOpenMapper && (
              <button
                type="button"
                onClick={onOpenMapper}
                disabled={disabled}
                className="min-h-[36px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline whitespace-nowrap shrink-0 text-left sm:text-center cursor-pointer"
              >
                Chỉnh ánh xạ cột
              </button>
            )}
          </div>

          {/* Chọn nguồn tra cứu */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
            <span className="text-xs font-medium text-slate-500 whitespace-nowrap">
              Nguồn tra cứu:
            </span>
            <div className="grid grid-cols-3 w-full sm:w-auto sm:inline-flex items-center p-1 bg-slate-100 rounded-md gap-1 sm:gap-0">
              {(
                [
                  { id: 'hybrid', shortLabel: 'Đa nguồn', label: 'Đa nguồn (Khuyên dùng)' },
                  { id: 'vietqr', shortLabel: 'Trực tiếp', label: 'Nhanh trực tiếp' },
                  { id: 'gdt', shortLabel: 'Thuần GDT', label: 'Thuần GDT' },
                ] as Array<{ id: ProviderMode; shortLabel: string; label: string }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChangeProvider(item.id)}
                  className={`min-h-[36px] sm:min-h-0 px-2 sm:px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap text-center cursor-pointer ${
                    provider === item.id
                      ? 'bg-white text-blue-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span className="hidden sm:inline">{item.label}</span>
                  <span className="sm:hidden">{item.shortLabel}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Nội dung Tab nhập liệu */}
        <div className="p-3.5 sm:p-4">
          {activeTab === 'excel' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!disabled) setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`border border-dashed rounded-lg px-4 py-5 sm:px-6 sm:py-6 text-center transition-colors ${
                isDragging
                  ? 'border-blue-600 bg-blue-50/50'
                  : 'border-slate-300 bg-slate-50/50 hover:border-slate-400'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileChange}
                className="hidden"
              />
              <Upload className="w-6 h-6 text-slate-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-800">
                Kéo thả file bảng kê hóa đơn hoặc danh mục khách hàng / NCC vào đây
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-2xl mx-auto">
                Hỗ trợ <span className="font-mono">.xlsx</span>,{' '}
                <span className="font-mono">.xls</span>, <span className="font-mono">.csv</span> ·
                Tự động nhận diện dòng tiêu đề, cột MST, cột Tên công ty gốc và bảo toàn 100% cột gốc
              </p>
              <div className="mt-3.5 flex flex-col sm:flex-row items-center justify-center gap-2.5 sm:gap-3">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Chọn file từ thiết bị
                </button>
                {hasRows && currentSourceLabel && (
                  <span className="text-xs text-slate-500 inline-flex items-center gap-1.5 max-w-full">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    <span className="truncate">
                      Đang mở: <strong className="font-medium text-slate-700">{currentSourceLabel}</strong>
                    </span>
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                disabled={disabled}
                placeholder={
                  'Dán danh sách Mã số thuế tại đây (phân tách bằng xuống dòng, dấu phẩy, chấm phẩy, khoảng trắng hoặc copy trực tiếp 2 cột MST + Tên công ty từ Excel)...\nVí dụ:\n0100109106\tCông ty Cổ phần FPT\n0300588569\tCông ty Cổ phần Sữa Việt Nam'
                }
                className="w-full p-3 text-sm sm:text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:font-sans placeholder:text-xs placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
                <p className="text-xs text-slate-500">
                  Mẹo: Khi copy 2 cột <span className="font-medium text-slate-700">MST</span> và{' '}
                  <span className="font-medium text-slate-700">Tên công ty</span> từ Excel dán vào
                  đây, hệ thống sẽ tự đối chiếu lệch tên.
                </p>
                <div className="flex items-center justify-end gap-2">
                  {pasteText && (
                    <button
                      type="button"
                      onClick={() => setPasteText('')}
                      className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Xóa ô dán
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!pasteText.trim() || disabled}
                    onClick={handlePasteAction}
                    className="flex-1 sm:flex-none min-h-[40px] sm:min-h-0 px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Nạp vào danh sách kiểm tra
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tùy chọn tiền xử lý chuẩn hóa MST */}
          <div className="mt-3 pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <label className="inline-flex items-start sm:items-center gap-2 text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={suggestLeadingZero}
                onChange={(e) => onToggleSuggestLeadingZero(e.target.checked)}
                disabled={disabled}
                className="w-4 h-4 mt-0.5 sm:mt-0 rounded border-slate-300 text-blue-700 focus:ring-blue-600 shrink-0"
              />
              <span>
                Gợi ý bù số <span className="font-mono font-semibold">0</span> ở đầu nếu chuỗi có 9
                chữ số (do Excel tự cắt mất số 0 — luôn gắn cảnh báo kiểm tra lại)
              </span>
            </label>

            <span className="text-slate-500 leading-relaxed">
              {provider === 'vietqr'
                ? 'Nhanh trực tiếp: VietQR + Esgoo chạy thẳng trên trình duyệt (không CAPTCHA, tự chống 429).'
                : provider === 'gdt'
                  ? 'Thuần GDT: Gọi trực tiếp cổng tracuunnt.gdt.gov.vn qua Worker (tự dự phòng nếu bị chặn IP).'
                  : 'Đa nguồn: Ưu tiên VietQR (có trạng thái Cục Thuế + CCCD 12 số) + tự chuyển Esgoo chống 429, không cần Worker.'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
