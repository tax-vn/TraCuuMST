import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Upload,
  FileSpreadsheet,
  Database,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Square,
  Trash2,
  Mail,
  Phone,
  Info,
} from 'lucide-react';
import type { CompanyEmailRecord, CompanyPhoneRecord } from '../types';
import {
  bulkImportCompanyContacts,
  normalizeImportEmail,
  normalizeImportMst,
  normalizeImportPhone,
  type BulkImportProgress,
  type BulkImportSummary,
} from '../services/contactDirectoryService';

interface BulkContactImportPanelProps {
  adminEmail: string;
  onNotify: (type: 'ok' | 'err' | 'info', message: string) => void;
  onContactsImported: (
    emails: Record<string, CompanyEmailRecord>,
    phones: Record<string, CompanyPhoneRecord>,
  ) => void;
}

interface ParsedContactFile {
  fileName: string;
  fileSizeKb: number;
  headers: string[];
  rows: Record<string, unknown>[];
}

function normalizeHeaderKey(header: string): string {
  return header
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function detectColumn(headers: string[], priorityPatterns: string[]): string {
  const normalizedMap = headers.map((h) => ({ raw: h, key: normalizeHeaderKey(h) }));
  for (const pattern of priorityPatterns) {
    const exact = normalizedMap.find((item) => item.key === pattern);
    if (exact) return exact.raw;
  }
  for (const pattern of priorityPatterns) {
    const partial = normalizedMap.find((item) => item.key.includes(pattern));
    if (partial) return partial.raw;
  }
  return '';
}

async function parseContactUploadFile(file: File): Promise<ParsedContactFile> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  let rows: Record<string, unknown>[] = [];

  if (ext === 'json') {
    const text = await file.text();
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) {
      rows = parsed.filter(
        (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)),
      );
    } else if (parsed && typeof parsed === 'object') {
      // DBeaver xuất JSON thường bọc trong object: { "BusinessInfo": [ {...}, {...} ] }
      const obj = parsed as Record<string, unknown>;
      const firstArrayVal = Object.values(obj).find((v) => Array.isArray(v));
      if (Array.isArray(firstArrayVal)) {
        rows = firstArrayVal.filter(
          (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)),
        );
      }
    }
  } else if (ext === 'csv' || ext === 'txt') {
    // Đọc dạng chuỗi UTF-8 + raw: true để giữ nguyên số 0 đầu của MST và SĐT (VD: 0111620898, 0909...)
    const text = await file.text();
    const wb = XLSX.read(text, { type: 'string', raw: true });
    const firstSheet = wb.SheetNames[0];
    if (firstSheet) {
      rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[firstSheet], {
        defval: '',
        raw: true,
      });
    }
  } else {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', raw: false });
    const firstSheet = wb.SheetNames[0];
    if (firstSheet) {
      rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[firstSheet], {
        defval: '',
        raw: false,
      });
    }
  }

  const headerSet = new Set<string>();
  const sampleLimit = Math.min(rows.length, 50);
  for (let i = 0; i < sampleLimit; i++) {
    for (const k of Object.keys(rows[i])) {
      if (k && !k.startsWith('__EMPTY')) {
        headerSet.add(k);
      }
    }
  }

  return {
    fileName: file.name,
    fileSizeKb: Math.max(1, Math.round(file.size / 1024)),
    headers: Array.from(headerSet),
    rows,
  };
}

export const BulkContactImportPanel: React.FC<BulkContactImportPanelProps> = ({
  adminEmail,
  onNotify,
  onContactsImported,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [parsedFile, setParsedFile] = useState<ParsedContactFile | null>(null);
  const [parseError, setParseError] = useState('');
  const [parsing, setParsing] = useState(false);

  const [mstCol, setMstCol] = useState('');
  const [phoneCol, setPhoneCol] = useState('');
  const [emailCol, setEmailCol] = useState('');
  const [noteCol, setNoteCol] = useState('');

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<BulkImportProgress | null>(null);
  const [summary, setSummary] = useState<BulkImportSummary | null>(null);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setParseError('');
    setSummary(null);
    setProgress(null);
    setParsing(true);

    try {
      const parsed = await parseContactUploadFile(file);
      if (parsed.rows.length === 0 || parsed.headers.length === 0) {
        setParseError('Tệp không có dữ liệu hoặc không tìm thấy tên cột. Vui lòng xuất có tiêu đề cột (Header = top).');
        setParsedFile(null);
        return;
      }

      setParsedFile(parsed);
      setMstCol(
        detectColumn(parsed.headers, [
          'businesscode',
          'masothue',
          'mst',
          'taxcode',
          'enterprisecode',
          'companycode',
          'code',
        ]),
      );
      setPhoneCol(
        detectColumn(parsed.headers, [
          'phone',
          'phonenumber',
          'sodienthoai',
          'dienthoai',
          'sdt',
          'telephone',
          'tel',
          'mobile',
          'hotline',
          'contactphone',
          'dt',
        ]),
      );
      setEmailCol(
        detectColumn(parsed.headers, [
          'email',
          'emailaddress',
          'contactemail',
          'thudientu',
          'mail',
        ]),
      );
      setNoteCol('');
    } catch {
      setParseError('Không thể đọc tệp đã chọn. Hãy chọn tệp .CSV (UTF-8), .JSON hoặc .XLSX xuất từ DBeaver/Excel.');
      setParsedFile(null);
    } finally {
      setParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Thống kê nhanh dữ liệu hợp lệ trước khi nạp
  const analysis = useMemo(() => {
    if (!parsedFile || !mstCol || (!phoneCol && !emailCol)) {
      return {
        uniqueMsts: 0,
        validEmailCount: 0,
        validPhoneCount: 0,
        skippedCount: parsedFile?.rows.length || 0,
        previewRows: [] as Array<{
          rowNumber: number;
          rawMst: string;
          mst: string;
          email: string;
          phone: string;
          valid: boolean;
          reason: string;
        }>,
      };
    }

    const mstSet = new Set<string>();
    const emailMstSet = new Set<string>();
    const phoneMstSet = new Set<string>();
    let skippedCount = 0;

    const previewRows: Array<{
      rowNumber: number;
      rawMst: string;
      mst: string;
      email: string;
      phone: string;
      valid: boolean;
      reason: string;
    }> = [];

    for (let i = 0; i < parsedFile.rows.length; i++) {
      const r = parsedFile.rows[i];
      const rawMst = String(r[mstCol] ?? '').trim();
      const mst = normalizeImportMst(rawMst);
      const email = emailCol ? normalizeImportEmail(r[emailCol]) : '';
      const phone = phoneCol ? normalizeImportPhone(r[phoneCol]) : '';

      const valid = Boolean(mst && (email || phone));
      if (valid) {
        mstSet.add(mst);
        if (email) emailMstSet.add(mst);
        if (phone) phoneMstSet.add(mst);
      } else {
        skippedCount += 1;
      }

      if (previewRows.length < 6) {
        previewRows.push({
          rowNumber: i + 1,
          rawMst,
          mst,
          email,
          phone,
          valid,
          reason: !mst
            ? 'MST không hợp lệ'
            : !email && !phone
              ? 'Trống Email & SĐT'
              : 'Hợp lệ',
        });
      }
    }

    return {
      uniqueMsts: mstSet.size,
      validEmailCount: emailMstSet.size,
      validPhoneCount: phoneMstSet.size,
      skippedCount,
      previewRows,
    };
  }, [parsedFile, mstCol, phoneCol, emailCol]);

  const handleStartImport = async () => {
    if (!parsedFile || !mstCol || (!phoneCol && !emailCol) || analysis.uniqueMsts === 0) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setImporting(true);
    setSummary(null);

    try {
      const items = parsedFile.rows.map((r) => ({
        mst: String(r[mstCol] ?? ''),
        email: emailCol ? String(r[emailCol] ?? '') : '',
        phone: phoneCol ? String(r[phoneCol] ?? '') : '',
        note: noteCol ? String(r[noteCol] ?? '') : '',
      }));

      const result = await bulkImportCompanyContacts({
        items,
        updatedByEmail: adminEmail,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });

      setSummary(result);
      if (Object.keys(result.emailRecords).length > 0 || Object.keys(result.phoneRecords).length > 0) {
        onContactsImported(result.emailRecords, result.phoneRecords);
      }

      if (result.cancelled) {
        onNotify(
          'info',
          `Đã dừng nạp danh bạ. Đã lưu ${result.savedPhones} SĐT và ${result.savedEmails} Email trước khi dừng.`,
        );
      } else if (result.errors > 0) {
        onNotify(
          'err',
          `Hoàn tất nạp với ${result.errors} dòng lỗi. Đã lưu ${result.savedPhones} SĐT và ${result.savedEmails} Email.`,
        );
      } else {
        onNotify(
          'ok',
          `Đã nạp thành công ${result.savedPhones} SĐT và ${result.savedEmails} Email vào kho bảo mật Firebase.`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi khi nạp danh bạ lên Firebase.';
      onNotify('err', msg);
    } finally {
      setImporting(false);
      abortRef.current = null;
    }
  };

  const progressPct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : 0;

  return (
    <div className="space-y-4">
      {/* Hướng dẫn gọn chuẩn xuất từ DBeaver */}
      <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-3.5 text-xs text-blue-950 space-y-1.5">
        <div className="flex items-center gap-2 font-semibold text-blue-900">
          <Database className="w-4 h-4 text-blue-700 shrink-0" />
          Nạp nhanh danh bạ Email & Số điện thoại từ DBeaver (bảng BusinessInfo) hoặc Excel
        </div>
        <p className="text-blue-900/90 leading-relaxed">
          Trong DBeaver, chọn <strong>Export Data → CSV</strong> (Encoding <strong>UTF-8</strong>, Header <strong>top</strong>) hoặc <strong>JSON</strong> rồi tải tệp lên đây. Hệ thống tự động nhận diện cột <code className="font-mono bg-white/80 px-1 rounded">BusinessCode</code> (MST), tự giữ số 0 đầu, gộp trùng và lưu vào kho tách đôi bảo mật (chỉ thành viên được cấp quyền mới xem được).
        </p>
      </div>

      {/* Khu vực chọn tệp */}
      {!parsedFile ? (
        <div className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-lg p-8 text-center transition-colors bg-slate-50/60">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.json,.xlsx,.xls"
            onChange={(e) => void handleFileChange(e.target.files?.[0])}
            className="hidden"
          />
          <div className="w-11 h-11 rounded-md bg-white border border-slate-200 mx-auto flex items-center justify-center mb-3">
            {parsing ? (
              <Loader2 className="w-5 h-5 text-blue-700 animate-spin" />
            ) : (
              <Upload className="w-5 h-5 text-blue-700" />
            )}
          </div>
          <p className="text-sm font-semibold text-slate-900">
            {parsing ? 'Đang đọc tệp dữ liệu...' : 'Chọn tệp CSV, JSON hoặc Excel xuất từ DBeaver'}
          </p>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            Hỗ trợ <span className="font-mono">.csv</span> (khuyên dùng), <span className="font-mono">.json</span>, <span className="font-mono">.xlsx</span>. Khuyến nghị nạp từng đợt 1.000 – 5.000 dòng có Email/SĐT.
          </p>
          <button
            type="button"
            disabled={parsing}
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-400 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Chọn tệp từ máy tính
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Thông tin tệp đã chọn */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <FileSpreadsheet className="w-4 h-4 text-blue-700 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {parsedFile.fileName}
                </div>
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {parsedFile.rows.length.toLocaleString('vi-VN')} dòng · {parsedFile.headers.length} cột · {parsedFile.fileSizeKb.toLocaleString('vi-VN')} KB
                </div>
              </div>
            </div>
            {!importing && (
              <button
                type="button"
                onClick={() => {
                  setParsedFile(null);
                  setSummary(null);
                  setProgress(null);
                  setParseError('');
                }}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 border border-slate-200 bg-white rounded-md inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Chọn tệp khác
              </button>
            )}
          </div>

          {/* Ánh xạ 4 cột */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Cột Mã số thuế <span className="text-red-600">*</span>
              </label>
              <select
                value={mstCol}
                disabled={importing}
                onChange={(e) => setMstCol(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="">-- Chọn cột MST --</option>
                {parsedFile.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Cột Số điện thoại
              </label>
              <select
                value={phoneCol}
                disabled={importing}
                onChange={(e) => setPhoneCol(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="">-- Không nạp SĐT --</option>
                {parsedFile.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Cột Email doanh nghiệp
              </label>
              <select
                value={emailCol}
                disabled={importing}
                onChange={(e) => setEmailCol(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="">-- Không nạp Email --</option>
                {parsedFile.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Cột Ghi chú (tùy chọn)
              </label>
              <select
                value={noteCol}
                disabled={importing}
                onChange={(e) => setNoteCol(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="">-- Bỏ qua --</option>
                {parsedFile.headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Tóm tắt số lượng trước khi nạp */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
              <div className="text-[11px] text-slate-500">MST hợp lệ (duy nhất)</div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                {analysis.uniqueMsts.toLocaleString('vi-VN')}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
              <div className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                <Phone className="w-3 h-3 text-blue-700" />
                Số điện thoại hợp lệ
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-blue-700 mt-0.5">
                {analysis.validPhoneCount.toLocaleString('vi-VN')}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
              <div className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                <Mail className="w-3 h-3 text-emerald-700" />
                Email hợp lệ
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                {analysis.validEmailCount.toLocaleString('vi-VN')}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
              <div className="text-[11px] text-slate-500">Dòng bỏ qua (trống/lỗi)</div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-500 mt-0.5">
                {analysis.skippedCount.toLocaleString('vi-VN')}
              </div>
            </div>
          </div>

          {analysis.uniqueMsts > 5000 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex items-start gap-2">
              <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Tệp có <strong>{analysis.uniqueMsts.toLocaleString('vi-VN')} MST</strong>. Gói Firebase miễn phí giới hạn khoảng 20.000 lượt ghi/ngày (mỗi MST có cả Email + SĐT tính 2 lượt ghi). Bạn nên lọc trước trong DBeaver chỉ các dòng có Email/SĐT hoặc chia nhỏ tệp 5.000 dòng/lần.
              </span>
            </div>
          )}

          {/* Bảng xem trước 6 dòng đầu */}
          {analysis.previewRows.length > 0 && (
            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                Xem trước chuẩn hóa 6 dòng đầu tiên
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] text-slate-500 bg-white">
                    <th className="px-3 py-2 w-12">#</th>
                    <th className="px-3 py-2">MST chuẩn</th>
                    <th className="px-3 py-2">Số điện thoại</th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2 text-right">Kiểm tra</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {analysis.previewRows.map((row) => (
                    <tr key={row.rowNumber} className="bg-white">
                      <td className="px-3 py-1.5 font-mono text-slate-400">{row.rowNumber}</td>
                      <td className="px-3 py-1.5 font-mono font-medium text-slate-900">
                        {row.mst || <span className="text-red-600">{row.rawMst || '—'}</span>}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-slate-700">{row.phone || '—'}</td>
                      <td className="px-3 py-1.5 font-mono text-slate-700">{row.email || '—'}</td>
                      <td className="px-3 py-1.5 text-right whitespace-nowrap">
                        {row.valid ? (
                          <span className="text-[11px] font-semibold text-emerald-700">Hợp lệ</span>
                        ) : (
                          <span className="text-[11px] text-slate-400">{row.reason}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Tiến độ nạp trực tiếp */}
          {(importing || progress) && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800">
                  {importing ? 'Đang nạp dữ liệu lên kho bảo mật Firebase...' : 'Tiến độ nạp'}
                </span>
                <span className="font-mono tabular-nums text-slate-600">
                  {progress?.processed.toLocaleString('vi-VN') || 0} / {progress?.total.toLocaleString('vi-VN') || 0} MST ({progressPct}%)
                </span>
              </div>
              <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-700 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600">
                <span>Đã lưu SĐT: <strong className="text-blue-700">{progress?.savedPhones || 0}</strong></span>
                <span>Đã lưu Email: <strong className="text-emerald-700">{progress?.savedEmails || 0}</strong></span>
                <span>Bỏ qua: <strong>{progress?.skipped || 0}</strong></span>
              </div>
            </div>
          )}

          {/* Kết quả sau khi nạp xong */}
          {summary && !importing && (
            <div
              className={`p-3.5 rounded-lg border text-xs flex items-start gap-2.5 ${
                summary.errors > 0
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-950'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">
                  {summary.cancelled ? 'Đã dừng nạp danh bạ giữa chừng' : 'Hoàn tất nạp danh bạ doanh nghiệp'}
                </div>
                <p>
                  Đã lưu <strong>{summary.savedPhones.toLocaleString('vi-VN')}</strong> Số điện thoại và{' '}
                  <strong>{summary.savedEmails.toLocaleString('vi-VN')}</strong> Email cho{' '}
                  <strong>{summary.uniqueValidMsts.toLocaleString('vi-VN')}</strong> MST duy nhất. Các dòng đang hiển thị trong bảng tra cứu sẽ tự động cập nhật ngay lập tức.
                </p>
              </div>
            </div>
          )}

          {/* Nút hành động */}
          <div className="flex items-center justify-end gap-2 pt-1">
            {importing ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="px-4 py-2 text-xs font-semibold text-red-700 bg-white border border-red-300 hover:bg-red-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Dừng nạp
              </button>
            ) : (
              <button
                type="button"
                disabled={!mstCol || (!phoneCol && !emailCol) || analysis.uniqueMsts === 0}
                onClick={() => void handleStartImport()}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Database className="w-3.5 h-3.5" />
                Nạp {analysis.uniqueMsts.toLocaleString('vi-VN')} MST vào kho bảo mật
              </button>
            )}
          </div>
        </div>
      )}

      {parseError && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{parseError}</span>
        </div>
      )}
    </div>
  );
};
