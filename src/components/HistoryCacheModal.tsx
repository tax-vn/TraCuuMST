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
  Cloud,
  CloudDownload,
  Loader2,
  LogIn,
} from 'lucide-react';
import {
  clearMstCache,
  deleteSession,
  exportCacheToJsonString,
  getAllSessions,
  getCacheStats,
  importCacheFromJsonString,
  saveCachedResult,
  type LookupSessionRecord,
} from '../services/db';
import { useFirebaseAuth } from '../contexts/FirebaseAuthContext';
import {
  deleteCloudSession,
  listCloudSessions,
  loadCloudSessionRows,
  pullRecentCloudCache,
  type CloudSessionSummary,
} from '../services/cloudSyncService';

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
  const { user, signingIn, signInWithGoogle, permissions } = useFirebaseAuth();
  const [activeTab, setActiveTab] = useState<'sessions' | 'cache'>('sessions');
  const [sessions, setSessions] = useState<LookupSessionRecord[]>([]);
  const [cloudSessions, setCloudSessions] = useState<CloudSessionSummary[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [restoringCloudId, setRestoringCloudId] = useState<string | null>(null);
  const [pullingCloudCache, setPullingCloudCache] = useState(false);
  const [cacheStats, setCacheStats] = useState({
    total: 0,
    gdtOrHybrid: 0,
    vietqrOnly: 0,
    dkkdAnnouncementsCount: 0,
    dkkdScanLogsCount: 0,
    dkkdRiskFlagCount: 0,
  });
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const isAdmin = permissions.isPrimaryAdmin;

  const loadData = async (uid?: string | null, allowCloud?: boolean) => {
    try {
      const [sessList, stats] = await Promise.all([getAllSessions(), getCacheStats()]);
      setSessions(sessList);
      setCacheStats(stats);
    } catch {
      setFeedback({ type: 'err', text: 'Không thể đọc dữ liệu từ trình duyệt.' });
    }

    if (uid && allowCloud) {
      setCloudLoading(true);
      try {
        const cloudList = await listCloudSessions(uid, 25);
        setCloudSessions(cloudList);
      } catch {
        setCloudSessions([]);
      } finally {
        setCloudLoading(false);
      }
    } else {
      setCloudSessions([]);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setFeedback(null);
      setConfirmClearCache(false);
      if (!isAdmin) {
        setActiveTab('sessions');
      }
      void loadData(user?.uid, isAdmin);
    }
  }, [isOpen, user?.uid, isAdmin]);

  if (!isOpen) return null;

  const handleDeleteSession = async (id?: number) => {
    if (typeof id !== 'number') return;
    await deleteSession(id);
    await loadData(user?.uid, isAdmin);
  };

  const handleRestoreCloudSession = async (cs: CloudSessionSummary) => {
    if (!user) return;
    setRestoringCloudId(cs.id);
    setFeedback(null);
    try {
      const rows = await loadCloudSessionRows(user.uid, cs.id);
      const uniqueSet = new Set(rows.filter((r) => r.lookupKey).map((r) => r.lookupKey));
      const mismatchCount = rows.filter((r) => r.isNameMismatch).length;
      onRestoreSession({
        createdAt: new Date(cs.createdAtMs).toISOString(),
        title: cs.title,
        sourceName: cs.fileName || 'Firebase',
        provider: cs.provider,
        totalRows: rows.length || cs.totalRows,
        uniqueMsts: uniqueSet.size,
        activeCount: cs.activeCount,
        highRiskCount: cs.highRiskCount,
        suspendedCount: cs.suspendedCount,
        mismatchCount,
        rows,
      });
      onClose();
    } catch {
      setFeedback({
        type: 'err',
        text: 'Không thể tải chi tiết phiên từ Firebase. Vui lòng thử lại.',
      });
    } finally {
      setRestoringCloudId(null);
    }
  };

  const handleDeleteCloudSession = async (sessionId: string) => {
    if (!user) return;
    try {
      await deleteCloudSession(user.uid, sessionId);
      setCloudSessions((prev) => prev.filter((item) => item.id !== sessionId));
      setFeedback({ type: 'ok', text: 'Đã xóa phiên lưu trên đám mây Firebase.' });
    } catch {
      setFeedback({ type: 'err', text: 'Không thể xóa phiên trên Firebase.' });
    }
  };

  const handlePullCloudCache = async () => {
    if (!user) return;
    setPullingCloudCache(true);
    setFeedback(null);
    try {
      const cloudEntries = await pullRecentCloudCache(user.uid, 100);
      for (const entry of cloudEntries) {
        await saveCachedResult(entry.mst, entry.result);
      }
      await loadData(user.uid, isAdmin);
      setFeedback({
        type: 'ok',
        text:
          cloudEntries.length > 0
            ? `Đã tải và hợp nhất ${cloudEntries.length} bản ghi MST từ Firebase vào kho Cache cục bộ.`
            : 'Chưa có bản ghi MST nào trên đám mây Firebase của bạn.',
      });
    } catch {
      setFeedback({
        type: 'err',
        text: 'Không thể tải kho Cache MST từ Firebase. Vui lòng kiểm tra kết nối mạng.',
      });
    } finally {
      setPullingCloudCache(false);
    }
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
        text: `Đã xuất sao lưu JSON gồm ${cacheStats.total} MST, ${cacheStats.dkkdAnnouncementsCount} bố cáo ĐKKD và ${cacheStats.dkkdScanLogsCount} nhật ký quét.`,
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
      const imported = await importCacheFromJsonString(text);
      await loadData(user?.uid, isAdmin);
      const extras: string[] = [];
      if (imported.dkkdAnnouncementsCount > 0) {
        extras.push(`${imported.dkkdAnnouncementsCount} bố cáo ĐKKD`);
      }
      if (imported.dkkdScanLogsCount > 0) {
        extras.push(`${imported.dkkdScanLogsCount} đợt quét`);
      }
      setFeedback({
        type: 'ok',
        text: `Đã nhập và hợp nhất ${imported.mstCacheCount} MST${extras.length > 0 ? ` cùng ${extras.join(', ')}` : ''} vào kho dữ liệu cục bộ.`,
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
    await loadData(user?.uid, isAdmin);
    setFeedback({ type: 'ok', text: 'Đã xóa toàn bộ bộ nhớ đệm MST cục bộ.' });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-3.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isAdmin ? 'Lịch sử phiên tra cứu và Kho bộ nhớ đệm MST' : 'Lịch sử tra cứu trên thiết bị'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-3xl max-h-[88vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          {isAdmin ? (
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
                  Lịch sử phiên ({sessions.length + cloudSessions.length})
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
          ) : (
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-semibold text-slate-900 inline-flex items-center gap-2">
                <History className="w-4 h-4 text-blue-700 shrink-0" />
                <span>Lịch sử tra cứu ({sessions.length})</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Các đợt tra cứu hàng loạt được lưu trực tiếp trên thiết bị này để bạn mở lại nhanh.
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng lịch sử tra cứu"
            className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-4">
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

          {/* Thanh trạng thái đồng bộ đám mây Firebase — chỉ hiển thị cho quản trị chính */}
          {isAdmin && (
            <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="flex items-center gap-2 text-slate-700 min-w-0">
                <Cloud className="w-4 h-4 text-blue-700 shrink-0" />
                {user ? (
                  <span className="truncate">
                    Đang đồng bộ đám mây Firebase với{' '}
                    <strong className="text-slate-900">{user.email || user.displayName}</strong>
                  </span>
                ) : (
                  <span>
                    Đăng nhập Google để tự động lưu lịch sử phiên, kho Cache MST và cài đặt lên đám mây Firebase.
                  </span>
                )}
              </div>
              {!user && (
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={() => void signInWithGoogle()}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
                >
                  {signingIn ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogIn className="w-3.5 h-3.5" />
                  )}
                  Đăng nhập Google
                </button>
              )}
            </div>
          )}

          {!isAdmin || activeTab === 'sessions' ? (
            <div className="space-y-4">
              {/* Danh sách phiên lưu trên đám mây Firebase — chỉ hiển thị cho quản trị chính */}
              {isAdmin && user && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                      <Cloud className="w-3.5 h-3.5 text-blue-700" />
                      Phiên trên đám mây Firebase ({cloudSessions.length})
                    </h4>
                    {cloudLoading && (
                      <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Đang tải...
                      </span>
                    )}
                  </div>

                  {!cloudLoading && cloudSessions.length === 0 ? (
                    <div className="p-3.5 border border-dashed border-slate-200 rounded-lg text-xs text-slate-500">
                      Chưa có phiên nào trên đám mây. Khi bạn hoàn tất tra cứu hàng loạt, phiên sẽ tự động được lưu tại đây.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 border border-blue-200/80 rounded-lg overflow-hidden">
                      {cloudSessions.map((cs) => (
                        <div
                          key={cs.id}
                          className="p-3.5 bg-white hover:bg-blue-50/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="text-sm font-semibold text-slate-900 whitespace-normal break-words">
                              {cs.title}
                            </div>
                            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
                              <span>
                                {new Date(cs.createdAtMs).toLocaleString('vi-VN', {
                                  day: '2-digit',
                                  month: '2-digit',
                                  year: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                              <span>·</span>
                              <span>{cs.totalRows} dòng</span>
                              <span>·</span>
                              <span className="text-emerald-700">HĐ: {cs.activeCount}</span>
                              <span>·</span>
                              <span className="text-red-700">Rủi ro: {cs.highRiskCount}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={restoringCloudId === cs.id}
                              onClick={() => void handleRestoreCloudSession(cs)}
                              className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-60 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              {restoringCloudId === cs.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <FolderOpen className="w-3.5 h-3.5" />
                              )}
                              Mở lại
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteCloudSession(cs.id)}
                              aria-label="Xóa phiên trên Firebase"
                              className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Danh sách phiên lưu cục bộ trên trình duyệt */}
              <div className="space-y-2">
                {isAdmin && user && (
                  <h4 className="text-xs font-semibold text-slate-700">
                    Phiên lưu trên trình duyệt này ({sessions.length})
                  </h4>
                )}
                {sessions.length === 0 ? (
                  <div className="py-10 px-4 text-center text-xs text-slate-500 space-y-1 border border-slate-200 rounded-lg">
                    <p className="text-sm font-medium text-slate-700">
                      Chưa có lịch sử tra cứu nào trên thiết bị này
                    </p>
                    <p>
                      Mỗi khi hoàn tất tra cứu danh sách MST, hệ thống sẽ tự động lưu tại đây để bạn mở lại bất cứ lúc nào.
                    </p>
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
                            className="flex-1 sm:flex-none min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            Mở lại
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSession(s.id)}
                            aria-label="Xóa phiên"
                            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Thống kê kho cache */}
              <div className="grid grid-cols-2 sm:grid-cols-3 border border-slate-200 rounded-lg divide-x divide-y divide-slate-200 overflow-hidden">
                <div className="p-3.5 bg-white">
                  <div className="text-[11px] text-slate-500">Tổng MST trong DB</div>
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
                {permissions.isPrimaryAdmin && (
                  <>
                    <div className="p-3.5 bg-white">
                      <div className="text-[11px] text-slate-500">Bố cáo ĐKKD đã quét</div>
                      <div className="mt-1 text-xl font-bold font-mono tabular-nums text-blue-700">
                        {cacheStats.dkkdAnnouncementsCount}
                      </div>
                    </div>
                    <div className="p-3.5 bg-white">
                      <div className="text-[11px] text-slate-500">Cảnh báo Vi phạm / Giải thể</div>
                      <div className="mt-1 text-xl font-bold font-mono tabular-nums text-red-700">
                        {cacheStats.dkkdRiskFlagCount}
                      </div>
                    </div>
                    <div className="p-3.5 bg-white">
                      <div className="text-[11px] text-slate-500">Nhật ký đợt quét ĐKKD</div>
                      <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-700">
                        {cacheStats.dkkdScanLogsCount}
                      </div>
                    </div>
                  </>
                )}
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                Kho dữ liệu lưu trực tiếp trong trình duyệt (IndexedDB) giúp tra cứu lại tức thì ngay cả khi ngoại tuyến. Bạn có thể xuất/nhập file sao lưu <span className="font-mono">.json</span> để chuyển dữ liệu sang máy tính khác an toàn.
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
                  disabled={cacheStats.total === 0 && cacheStats.dkkdAnnouncementsCount === 0}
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

                {user && (
                  <button
                    type="button"
                    disabled={pullingCloudCache}
                    onClick={() => void handlePullCloudCache()}
                    className="px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 disabled:opacity-60 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {pullingCloudCache ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudDownload className="w-3.5 h-3.5" />
                    )}
                    Tải Cache từ Firebase
                  </button>
                )}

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
