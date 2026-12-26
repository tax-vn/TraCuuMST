import React, { useState } from 'react';
import { Download, Smartphone, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  // Ẩn nút cài đặt nếu ứng dụng đã đang chạy ở chế độ Web App (standalone)
  if (isInstalled) {
    return null;
  }

  // Luồng cài trực tiếp 1 bấm trên Chrome / Edge / Android
  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Cài đặt TraCuuMST Pro thành ứng dụng trên máy tính / điện thoại"
        className="px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className="hidden lg:inline">Cài đặt App</span>
        <span className="lg:hidden">Cài App</span>
      </button>
    );
  }

  // Luồng hướng dẫn cài đặt trên iOS Safari (hoặc trình duyệt không phát beforeinstallprompt)
  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuideModal(true)}
          title="Cài đặt TraCuuMST Pro lên Màn hình chính iPhone / iPad"
          className="px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
          <span>Cài App</span>
        </button>

        {showGuideModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Hướng dẫn cài đặt ứng dụng trên iPhone / iPad"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowGuideModal(false);
            }}
          >
            <div className="w-full max-w-sm rounded-lg bg-white border border-slate-200 p-5 shadow-xl space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4 text-blue-700" />
                  Cài đặt trên iPhone / iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowGuideModal(false)}
                  aria-label="Đóng hướng dẫn"
                  className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="text-xs text-slate-600 space-y-2 leading-relaxed list-decimal pl-4">
                <li>
                  Bấm biểu tượng <strong className="text-slate-900 inline-flex items-center gap-0.5"><Share className="w-3.5 h-3.5 inline text-blue-700" /> Chia sẻ</strong> ở thanh công cụ Safari.
                </li>
                <li>
                  Cuộn xuống và chọn <strong className="text-slate-900">Thêm vào MH chính (Add to Home Screen)</strong>.
                </li>
                <li>
                  Bấm <strong className="text-slate-900">Thêm</strong> để mở TraCuuMST Pro như ứng dụng độc lập.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="w-full py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md cursor-pointer"
              >
                Đã hiểu
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
