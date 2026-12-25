import React, { useMemo } from 'react';
import { X, FileSpreadsheet, Check } from 'lucide-react';
import type { ParsedExcelWorkbook } from '../types';

interface ColumnMapperModalProps {
  isOpen: boolean;
  parsedWorkbook: ParsedExcelWorkbook | null;
  onChangeSheet: (sheetName: string) => void;
  onChangeHeaderRow: (headerRowIndex: number) => void;
  onChangeMapping: (mapping: {
    mstColIndex: number;
    nameColIndex: number;
    noteColIndex: number;
  }) => void;
  onConfirm: () => void;
  onClose: () => void;
}

export const ColumnMapperModal: React.FC<ColumnMapperModalProps> = ({
  isOpen,
  parsedWorkbook,
  onChangeSheet,
  onChangeHeaderRow,
  onChangeMapping,
  onConfirm,
  onClose,
}) => {
  const previewRows = useMemo(() => {
    if (!parsedWorkbook) return [];
    const start = parsedWorkbook.headerRowIndex >= 0 ? parsedWorkbook.headerRowIndex + 1 : 0;
    return parsedWorkbook.rawMatrix.slice(start, start + 6);
  }, [parsedWorkbook]);

  if (!isOpen || !parsedWorkbook) return null;

  const colCount =
    parsedWorkbook.headers.length || (parsedWorkbook.rawMatrix[0]?.length ?? 0);
  const columnOptions = Array.from({ length: colCount }, (_, idx) => {
    const headerName =
      parsedWorkbook.headerRowIndex >= 0
        ? parsedWorkbook.headers[idx] || `Cột ${idx + 1}`
        : `Cột ${idx + 1}`;
    const sampleVal = previewRows[0]?.[idx] || '';
    return {
      idx,
      label: sampleVal
        ? `Cột ${idx + 1}: ${headerName} (VD: ${sampleVal.slice(0, 28)})`
        : `Cột ${idx + 1}: ${headerName}`,
    };
  });

  const maxHeaderScan = Math.min(parsedWorkbook.rawMatrix.length, 20);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Ánh xạ cột dữ liệu Excel"
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-4xl max-h-[90vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileSpreadsheet className="w-5 h-5 text-blue-700 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-slate-900 truncate">
                Ánh xạ cột dữ liệu — {parsedWorkbook.fileName}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Kiểm tra lại dòng tiêu đề và các cột hệ thống đã tự nhận diện trước khi nạp vào bảng tra cứu
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cửa sổ ánh xạ"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Chọn Sheet */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Trang tính (Sheet)
              </label>
              <select
                value={parsedWorkbook.selectedSheet}
                onChange={(e) => onChangeSheet(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                {parsedWorkbook.sheetNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>

            {/* Chọn dòng tiêu đề */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Dòng tiêu đề bảng
              </label>
              <select
                value={parsedWorkbook.headerRowIndex}
                onChange={(e) => onChangeHeaderRow(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value={-1}>Không có dòng tiêu đề (dữ liệu bắt đầu từ dòng 1)</option>
                {Array.from({ length: maxHeaderScan }, (_, idx) => {
                  const rowSummary = (parsedWorkbook.rawMatrix[idx] || [])
                    .filter(Boolean)
                    .slice(0, 4)
                    .join(' | ');
                  return (
                    <option key={idx} value={idx}>
                      Dòng {idx + 1}: {rowSummary ? rowSummary.slice(0, 65) : '(Trống)'}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {/* 3 cột ánh xạ */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Cột Mã số thuế <span className="text-red-600">*</span>
              </label>
              <select
                value={parsedWorkbook.mstColIndex}
                onChange={(e) =>
                  onChangeMapping({
                    mstColIndex: Number(e.target.value),
                    nameColIndex: parsedWorkbook.nameColIndex,
                    noteColIndex: parsedWorkbook.noteColIndex,
                  })
                }
                className="w-full px-3 py-2 text-xs bg-white border border-blue-400 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                {columnOptions.map((col) => (
                  <option key={col.idx} value={col.idx}>
                    {col.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Cột Tên công ty gốc (đối chiếu lệch tên)
              </label>
              <select
                value={parsedWorkbook.nameColIndex}
                onChange={(e) =>
                  onChangeMapping({
                    mstColIndex: parsedWorkbook.mstColIndex,
                    nameColIndex: Number(e.target.value),
                    noteColIndex: parsedWorkbook.noteColIndex,
                  })
                }
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value={-1}>— Không dùng —</option>
                {columnOptions.map((col) => (
                  <option key={col.idx} value={col.idx}>
                    {col.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Cột Mã đối tượng / Ghi chú (tùy chọn)
              </label>
              <select
                value={parsedWorkbook.noteColIndex}
                onChange={(e) =>
                  onChangeMapping({
                    mstColIndex: parsedWorkbook.mstColIndex,
                    nameColIndex: parsedWorkbook.nameColIndex,
                    noteColIndex: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value={-1}>— Không dùng —</option>
                {columnOptions.map((col) => (
                  <option key={col.idx} value={col.idx}>
                    {col.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Bảng xem trước 6 dòng đầu */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-700">
                Xem trước dữ liệu (tối đa 6 dòng đầu tiên)
              </span>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                Tổng dòng dữ liệu ước tính:{' '}
                {Math.max(
                  parsedWorkbook.rawMatrix.length -
                    (parsedWorkbook.headerRowIndex >= 0 ? parsedWorkbook.headerRowIndex + 1 : 0),
                  0,
                )}
              </span>
            </div>
            <div className="border border-slate-200 rounded-md overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200">
                    {Array.from({ length: Math.min(colCount, 8) }, (_, idx) => {
                      const isMst = idx === parsedWorkbook.mstColIndex;
                      const isName = idx === parsedWorkbook.nameColIndex;
                      const isNote = idx === parsedWorkbook.noteColIndex;
                      const title =
                        parsedWorkbook.headerRowIndex >= 0
                          ? parsedWorkbook.headers[idx] || `Cột ${idx + 1}`
                          : `Cột ${idx + 1}`;
                      return (
                        <th
                          key={idx}
                          className={`px-3 py-2 font-semibold whitespace-nowrap ${
                            isMst
                              ? 'bg-blue-50 text-blue-800'
                              : isName
                                ? 'bg-emerald-50 text-emerald-800'
                                : isNote
                                  ? 'bg-amber-50 text-amber-800'
                                  : 'text-slate-600'
                          }`}
                        >
                          {title}
                          {isMst && ' [MST]'}
                          {isName && ' [Tên gốc]'}
                          {isNote && ' [Ghi chú]'}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {previewRows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-slate-50/70">
                      {Array.from({ length: Math.min(colCount, 8) }, (_, cIdx) => (
                        <td
                          key={cIdx}
                          className={`px-3 py-2 text-slate-700 whitespace-normal break-words max-w-[220px] ${
                            cIdx === parsedWorkbook.mstColIndex ? 'font-mono font-medium text-slate-900' : ''
                          }`}
                        >
                          {row[cIdx] || '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {colCount > 8 && (
              <p className="text-xs text-slate-500 mt-1.5">
                File có {colCount} cột (đang hiển thị 8 cột đầu; toàn bộ {colCount} cột gốc vẫn được giữ nguyên khi xuất Excel).
              </p>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2.5 rounded-b-lg">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
          >
            Hủy bỏ
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            Xác nhận nạp dữ liệu
          </button>
        </div>
      </div>
    </div>
  );
};
