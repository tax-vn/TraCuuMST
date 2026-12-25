import React, { useState } from 'react';
import { X, FileSpreadsheet, Download, Check } from 'lucide-react';
import type { BatchRow, MisaObjectType } from '../types';
import { exportAccountingExcel } from '../utils/exportService';

interface ExportModalProps {
  isOpen: boolean;
  rows: BatchRow[];
  hasOriginalFileCols: boolean;
  baseFileName: string;
  onClose: () => void;
  onExported: (message: string) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  rows,
  hasOriginalFileCols,
  baseFileName,
  onClose,
  onExported,
}) => {
  const [exportMode, setExportMode] = useState<'append' | 'report3Sheets'>('report3Sheets');
  const [misaObjectType, setMisaObjectType] = useState<MisaObjectType>('NCC');

  if (!isOpen) return null;

  const handleExport = () => {
    exportAccountingExcel(rows, {
      mode: exportMode,
      misaObjectType,
      baseFileName,
    });
    onExported(
      exportMode === 'append'
        ? 'Đã xuất file Excel nối kết quả vào bảng gốc (ép kiểu chuỗi @ bảo toàn số 0).'
        : 'Đã xuất báo cáo kế toán 3 sheet chuẩn MISA / SmartPro.',
    );
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Xuất file Excel chuẩn kế toán"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Xuất Excel (.xlsx) Chuẩn Kế toán
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tự động ép kiểu văn bản (@) cho mọi cột Mã số thuế & Mã đối tượng để không mất số 0 đầu
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng xuất Excel"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* Chọn kiểu xuất */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold text-slate-800">
              Chọn định dạng tệp xuất
            </label>

            <button
              type="button"
              onClick={() => setExportMode('report3Sheets')}
              className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer ${
                exportMode === 'report3Sheets'
                  ? 'border-blue-600 bg-blue-50/50'
                  : 'border-slate-200 hover:border-slate-300 bg-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900">
                  1. Báo cáo tổng hợp 3 sheet sạch (Dòng 1 tiêu đề, không gộp ô)
                </span>
                {exportMode === 'report3Sheets' && (
                  <Check className="w-4 h-4 text-blue-700 shrink-0" />
                )}
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Gồm <span className="font-mono text-slate-800">KetQua_TongHop</span>,{' '}
                <span className="font-mono text-slate-800">CanhBao_RuiRo</span> (tách riêng rủi ro cao, tạm ngừng, lệch tên, sai cấu trúc) và{' '}
                <span className="font-mono text-slate-800">DM_DoiTuong_GoiY</span> nạp phần mềm MISA / SmartPro.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setExportMode('append')}
              className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer ${
                exportMode === 'append'
                  ? 'border-blue-600 bg-blue-50/50'
                  : 'border-slate-200 hover:border-slate-300 bg-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900">
                  2. Nối trực tiếp vào file gốc
                </span>
                {exportMode === 'append' && (
                  <Check className="w-4 h-4 text-blue-700 shrink-0" />
                )}
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                {hasOriginalFileCols
                  ? 'Giữ nguyên 100% các cột và thứ tự dòng của tệp Excel/CSV gốc, nối thêm cột kết quả thuế và cảnh báo rủi ro ngay phía bên phải.'
                  : 'Giữ nguyên thứ tự danh sách đã nạp và nối đầy đủ cột kết quả tra cứu ngay bên phải.'}
              </p>
            </button>
          </div>

          {/* Tùy chọn phân loại đối tượng cho sheet DM_DoiTuong_GoiY (MISA / SmartPro) */}
          {exportMode === 'report3Sheets' && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <label className="block text-xs font-semibold text-slate-800">
                Loại đối tượng trên sheet <span className="font-mono">DM_DoiTuong_GoiY</span> (MISA / SmartPro)
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'NCC', label: 'Nhà cung cấp', hint: 'Mã NCC_...' },
                    { id: 'KH', label: 'Khách hàng', hint: 'Mã KH_...' },
                    { id: 'KH_NCC', label: 'Khách hàng & NCC', hint: 'Mã DT_...' },
                  ] as Array<{ id: MisaObjectType; label: string; hint: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMisaObjectType(opt.id)}
                    className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer ${
                      misaObjectType === opt.id
                        ? 'border-blue-600 bg-blue-50/60 text-blue-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">{opt.hint}</div>
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">
                Nếu tệp đầu vào đã có cột Mã đối tượng gốc, hệ thống sẽ ưu tiên giữ nguyên mã đó.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between rounded-b-lg">
          <span className="text-xs font-mono tabular-nums text-slate-500">
            Tổng xuất: {rows.length} dòng
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="button"
              disabled={rows.length === 0}
              onClick={handleExport}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Tải xuống .xlsx
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
