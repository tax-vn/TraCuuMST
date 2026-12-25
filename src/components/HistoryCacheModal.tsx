import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  History,
  Database,
  Download,
  Upload,
  Trash2,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import {
  clearMstCache,
  deleteSession,
  exportCacheToJsonString,
  getAllSessions,
  getCacheStats,
  importCacheFromJsonString,
  type LookupSessionRecord,
} from '../services/db';

interface HistoryCacheModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRestoreSession: (session: LookupSessionRecord) => void;
}

export const HistoryCacheModal: React.FC<HistoryCacheModalProps> = ({
  isOpen,
  onClose,
  onRestoreSession,
}) => {
  const [activeTab, setActiveTab] = useState<'sessions' | 'cache'>('sessions');
  const [sessions, setSessions] = useState<LookupSessionRecord[]>([]);
  const [cacheStats, setCacheStats] = useState({
    total: 0,
    gdtOrHybrid: 0,
    vietqrOnly: 0,
    demoCount: 0,
  });
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = async () => {
    try {
      const [sessList, stats] = await Promise.all([getAllSessions(), getCacheStats()]);
      setSessions(sessList);
      setCacheStats(stats);
    } catch {
      setFeedback({ type: 'err', text: 'Không thể đọc dữ liệu từ IndexedDB trình duyệt.' });
    }
  };

  useEffect(() => {
    if (isOpen) {
      setFeedback(null);
      setConfirmClearCache(false);
      void loadData();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleDeleteSession = async (id?: number) => {
    if (typeof id !== 'number') return;
    await deleteSession(id);
    await loadData();
  };

  const handleExportJson = async () => {
    try {
      const json = await exportCacheToJsonString();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `TraCuuMST_Cache_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'ok',
        text: `Đã xuất ${cacheStats.total} bản ghi MST ra file JSON sao lưu.`,
      });
    } catch {
      setFeedback({ type: 'err', text: 'Lỗi khi xuất file sao lưu JSON.' });
    }
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const text = await file.text();
      const importedCount = await importCacheFromJsonString(text);
      await loadData();
      setFeedback({
        type: 'ok',
        text: `Đã nhập và hợp nhất thành công ${importedCount} bản ghi MST vào kho Cache cục bộ.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Không thể đọc file JSON sao lưu.',
      });
    }
  };

  const handleClearCache = async () => {
    await clearMstCache();
    setConfirmClearCache(false);
    await loadData();
    setFeedback({ type: 'ok', text: 'Đã xóa toàn bộ bộ nhớ đệm MST cục bộ.' });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Lịch sử phiên tra cứu và Kho bộ nhớ đệm MST"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-3xl max-h-[88vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setActiveTab('sessions')}
                className={`px-3 py-1.5 text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'sessions'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                Lịch sử phiên ({sessions.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('cache')}
                className={`px-3 py-1.5 text-xs font-medium rounded inline-flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'cache'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Database className="w-3.5 h-3.5" />
                Kho Cache MST ({cacheStats.total})
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng lịch sử và cache"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {feedback && (
            <div
              className={`p-3 rounded-md border text-xs flex items-center gap-2 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {activeTab === 'sessions' ? (
            sessions.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500 space-y-1">
                <p className="text-sm font-medium text-slate-700">Chưa có phiên tra cứu nào được lưu</p>
                <p>Mỗi lần hoàn tất tra cứu hàng loạt, hệ thống sẽ tự động lưu lịch sử phiên tại đây.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                {sessions.map((s) => (
                  <div
                    key={s.id}
                    className="p-3.5 bg-white hover:bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-semibold text-slate-900 whitespace-normal break-words">
                        {s.title}
                      </div>
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
                        <span>
                          {new Date(s.createdAt).toLocaleString('vi-VN', {
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <span>·</span>
                        <span>{s.totalRows} dòng ({s.uniqueMsts} MST)</span>
                        <span>·</span>
                        <span className="text-emerald-700">HĐ: {s.activeCount}</span>
                        <span>·</span>
                        <span className="text-red-700">Rủi ro: {s.highRiskCount}</span>
                        {s.mismatchCount > 0 && (
                          <>
                            <span>·</span>
                            <span className="text-orange-700">Lệch tên: {s.mismatchCount}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onRestoreSession(s);
                          onClose();
                        }}
                        className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Mở lại
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSession(s.id)}
                        aria-label="Xóa phiên"
                        className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="space-y-4">
              {/* Thống kê kho cache */}
              <div className="grid grid-cols-2 sm:grid-cols-4 border border-slate-200 rounded-lg divide-x divide-y sm:divide-y-0 divide-slate-200 overflow-hidden">
                <div className="p-3.5 bg-white">
                  <div className="text-[11px] text-slate-500">Tổng MST đã lưu</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                    {cacheStats.total}
                  </div>
                </div>
                <div className="p-3.5 bg-white">
                  <div className="text-[11px] text-slate-500">Chuẩn GDT / HYBRID</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700">
                    {cacheStats.gdtOrHybrid}
                  </div>
                </div>
                <div className="p-3.5 bg-white">
                  <div className="text-[11px] text-slate-500">Chỉ VietQR</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-sky-700">
                    {cacheStats.vietqrOnly}
                  </div>
                </div>
                <div className="p-3.5 bg-white">
                  <div className="text-[11px] text-slate-500">Dữ liệu Demo</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-600">
                    {cacheStats.demoCount}
                  </div>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                Kho bộ nhớ đệm lưu trực tiếp trong trình duyệt (IndexedDB) giúp tra cứu lại hàng trăm MST tức thì không tốn lượt gọi Worker. Bạn có thể sao lưu ra file <span className="font-mono">.json</span> để chia sẻ kho MST cho đồng nghiệp hoặc chuyển sang máy tính khác.
              </p>

              {/* Thao tác Sao lưu / Phục hồi / Xóa */}
              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportJson}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={cacheStats.total === 0}
                  onClick={handleExportJson}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Xuất sao lưu (.json)
                </button>
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Nhập từ file (.json)
                </button>

                {cacheStats.total > 0 && (
                  <div className="ml-auto">
                    {!confirmClearCache ? (
                      <button
                        type="button"
                        onClick={() => setConfirmClearCache(true)}
                        className="px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Xóa toàn bộ Cache
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-2">
                        <span className="text-xs text-red-700 font-medium">Xác nhận xóa?</span>
                        <button
                          type="button"
                          onClick={handleClearCache}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer"
                        >
                          Xóa ngay
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearCache(false)}
                          className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
