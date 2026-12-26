import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../services/firebase';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  isQuotaError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '', isQuotaError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error?.message || 'Đã xảy ra lỗi không mong muốn.';
    const isQuotaError = /quota exceeded/i.test(raw);
    let friendly = raw;

    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
      if (parsed && typeof parsed.error === 'string') {
        if (/permission/i.test(parsed.error)) {
          friendly = `Không đủ quyền truy cập dữ liệu Firestore (${parsed.operationType || 'read/write'} tại ${parsed.path || 'database'}). Vui lòng đăng nhập lại bằng tài khoản Google đã xác minh email.`;
        } else {
          friendly = parsed.error;
        }
      }
    } catch {
      // Giữ nguyên chuỗi thông báo gốc
    }

    return { hasError: true, message: friendly, isQuotaError };
  }

  componentDidCatch(error: Error): void {
    console.error('TraCuuMST Pro ErrorBoundary:', error);
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const upgradeUrl = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/firestore/databases/${FIRESTORE_DATABASE_ID}/data?openUpgradeDialog=true`;

    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 space-y-4 shadow-sm">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold text-slate-900">
                Ứng dụng gặp sự cố tạm thời
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed whitespace-normal break-words">
                {this.state.message}
              </p>
              {this.state.isQuotaError && (
                <p className="text-xs text-slate-600 leading-relaxed">
                  Hạn mức miễn phí hàng ngày của Firestore sẽ được làm mới vào ngày hôm sau. Bạn có thể xem chi tiết tại{' '}
                  <a
                    href={upgradeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-blue-700 underline font-medium"
                  >
                    Firebase Console
                  </a>
                  .
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '', isQuotaError: false });
              }}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
            >
              Thử tiếp tục
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Tải lại trang
            </button>
          </div>
        </div>
      </div>
    );
  }
}
