import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Database,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Upload,
  FileSpreadsheet,
  Loader2,
  Square,
  Trash2,
  Terminal,
  ChevronDown,
  ChevronUp,
  Info,
  Sparkles,
} from 'lucide-react';
import type { AppSettings } from '../types';
import {
  fetchD1Stats,
  importBusinessesToD1,
  resetD1AvailabilityCache,
  type D1ImportProgress,
  type D1ImportRowInput,
  type D1ImportSummary,
  type D1StatsResponse,
} from '../services/d1DirectoryService';
import {
  normalizeImportEmail,
  normalizeImportMst,
  normalizeImportPhone,
} from '../services/contactDirectoryService';

interface D1DirectoryPanelProps {
  settings: AppSettings;
  onNotify: (type: 'ok' | 'err' | 'info', message: string) => void;
}

interface ParsedD1File {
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

function cleanCellValue(raw: unknown): string {
  const text = String(raw ?? '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const upper = text.toUpperCase();
  if (upper === '[NULL]' || upper === 'NULL' || upper === 'N/A' || upper === 'NONE' || text === '-') {
    return '';
  }
  return text;
}

function parseSqlInsertTextToRows(sqlText: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  const len = sqlText.length;
  let mode: 'SEEK_INSERT' | 'READ_HEADER' | 'SEEK_TUPLE' | 'IN_TUPLE' = 'SEEK_INSERT';
  let inLineComment = false;
  let inBlockComment = false;
  let prevChar = '';
  let wordBuf = '';
  let headerBuf = '';
  let headerParenDepth = 0;
  let headers: string[] = [];

  let tupleValues: string[] = [];
  let curToken = '';
  let inString = false;
  let pendingQuote = false;
  let hasString = false;
  let nestedParen = 0;

  const isWordChar = (c: string) =>
    (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_';

  const parseUnquoted = (raw: string) => {
    const t = raw.trim();
    return !t || /^null$/i.test(t) ? '' : t;
  };

  const emitTuple = () => {
    const val = hasString ? curToken : parseUnquoted(curToken);
    tupleValues.push(val);
    if (headers.length > 0) {
      const obj: Record<string, unknown> = {};
      for (let idx = 0; idx < headers.length; idx++) {
        obj[headers[idx]] = tupleValues[idx] ?? '';
      }
      rows.push(obj);
    }
    tupleValues = [];
    curToken = '';
    hasString = false;
    nestedParen = 0;
    mode = 'SEEK_TUPLE';
  };

  for (let i = 0; i < len; i++) {
    const ch = sqlText[i];

    if (mode === 'IN_TUPLE' && inString) {
      if (pendingQuote) {
        if (ch === "'") {
          curToken += "'";
          pendingQuote = false;
          continue;
        }
        inString = false;
        pendingQuote = false;
      } else {
        if (ch === "'") {
          pendingQuote = true;
        } else {
          curToken += ch;
        }
        continue;
      }
    }

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      prevChar = ch;
      continue;
    }
    if (inBlockComment) {
      if (prevChar === '*' && ch === '/') {
        inBlockComment = false;
        prevChar = '';
      } else {
        prevChar = ch;
      }
      continue;
    }

    if (mode !== 'IN_TUPLE') {
      if (prevChar === '-' && ch === '-') {
        if (mode === 'READ_HEADER' && headerBuf.endsWith('-')) headerBuf = headerBuf.slice(0, -1);
        inLineComment = true;
        wordBuf = '';
        prevChar = '';
        continue;
      }
      if (prevChar === '/' && ch === '*') {
        if (mode === 'READ_HEADER' && headerBuf.endsWith('/')) headerBuf = headerBuf.slice(0, -1);
        inBlockComment = true;
        wordBuf = '';
        prevChar = '';
        continue;
      }
    }

    if (mode === 'SEEK_INSERT') {
      if (isWordChar(ch)) {
        wordBuf += ch;
      } else {
        if (wordBuf.toUpperCase() === 'INSERT') {
          mode = 'READ_HEADER';
          headerBuf = `INSERT${ch}`;
          headerParenDepth = ch === '(' ? 1 : 0;
        }
        wordBuf = '';
      }
      prevChar = ch;
      continue;
    }

    if (mode === 'READ_HEADER') {
      headerBuf += ch;
      if (ch === '(') headerParenDepth += 1;
      else if (ch === ')' && headerParenDepth > 0) headerParenDepth -= 1;

      if (isWordChar(ch)) {
        wordBuf += ch;
      } else {
        if (headerParenDepth === 0 && wordBuf.toUpperCase() === 'VALUES') {
          const openIdx = headerBuf.indexOf('(');
          const closeIdx = headerBuf.lastIndexOf(')');
          if (openIdx !== -1 && closeIdx > openIdx) {
            headers = headerBuf
              .slice(openIdx + 1, closeIdx)
              .split(',')
              .map((part) => part.trim().replace(/^[\["`]|[\]"`]$/g, '').trim())
              .filter(Boolean);
          }
          mode = ch === '(' ? 'IN_TUPLE' : 'SEEK_TUPLE';
          headerBuf = '';
          wordBuf = '';
          if (ch === '(') {
            tupleValues = [];
            curToken = '';
            inString = false;
            pendingQuote = false;
            hasString = false;
            nestedParen = 0;
          }
        } else {
          wordBuf = '';
        }
      }
      prevChar = ch;
      continue;
    }

    if (mode === 'SEEK_TUPLE') {
      if (ch === '(') {
        tupleValues = [];
        curToken = '';
        inString = false;
        pendingQuote = false;
        hasString = false;
        nestedParen = 0;
        wordBuf = '';
        mode = 'IN_TUPLE';
      } else if (ch === ';') {
        wordBuf = '';
        mode = 'SEEK_INSERT';
      } else if (isWordChar(ch)) {
        wordBuf += ch;
      } else {
        if (wordBuf.toUpperCase() === 'INSERT') {
          mode = 'READ_HEADER';
          headerBuf = `INSERT${ch}`;
          headerParenDepth = ch === '(' ? 1 : 0;
        }
        wordBuf = '';
      }
      prevChar = ch;
      continue;
    }

    if (mode === 'IN_TUPLE') {
      if (ch === "'") {
        if (nestedParen === 0) {
          if (curToken.trim().toUpperCase() === 'N') curToken = '';
          hasString = true;
        }
        inString = true;
        pendingQuote = false;
      } else if (ch === '(') {
        nestedParen += 1;
        curToken += ch;
      } else if (ch === ')') {
        if (nestedParen > 0) {
          nestedParen -= 1;
          curToken += ch;
        } else {
          emitTuple();
        }
      } else if (ch === ',' && nestedParen === 0) {
        const val = hasString ? curToken : parseUnquoted(curToken);
        tupleValues.push(val);
        curToken = '';
        hasString = false;
      } else {
        curToken += ch;
      }
      prevChar = ch;
    }
  }

  return rows;
}

async function parseD1UploadFile(file: File): Promise<ParsedD1File> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  let rows: Record<string, unknown>[] = [];

  if (ext === 'sql') {
    const text = await file.text();
    rows = parseSqlInsertTextToRows(text);
  } else if (ext === 'json') {
    const text = await file.text();
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) {
      rows = parsed.filter(
        (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)),
      );
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const firstArrayVal = Object.values(obj).find((v) => Array.isArray(v));
      if (Array.isArray(firstArrayVal)) {
        rows = firstArrayVal.filter(
          (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)),
        );
      }
    }
  } else if (ext === 'csv' || ext === 'txt') {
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

interface CommandRowProps {
  id: string;
  label: string;
  command: string;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
}

const CommandRow: React.FC<CommandRowProps> = ({ id, label, command, copiedId, onCopy }) => {
  const copied = copiedId === id;
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium text-slate-600">{label}</div>
      <div className="flex items-center gap-2 bg-slate-900 text-slate-100 rounded-md px-3 py-2 font-mono text-[11px]">
        <code className="flex-1 overflow-x-auto whitespace-nowrap">{command}</code>
        <button
          type="button"
          onClick={() => onCopy(id, command)}
          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1 shrink-0 cursor-pointer"
          title="Sao chép lệnh"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span className="text-emerald-300">Đã chép</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Chép</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};

export const D1DirectoryPanel: React.FC<D1DirectoryPanelProps> = ({ settings, onNotify }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [stats, setStats] = useState<D1StatsResponse | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showCliGuide, setShowCliGuide] = useState(true);
  const [showExtraCols, setShowExtraCols] = useState(false);

  // State nạp delta trực tiếp từ trình duyệt
  const [parsedFile, setParsedFile] = useState<ParsedD1File | null>(null);
  const [parseError, setParseError] = useState('');
  const [parsing, setParsing] = useState(false);

  const [mstCol, setMstCol] = useState('');
  const [tenCol, setTenCol] = useState('');
  const [diaChiCol, setDiaChiCol] = useState('');
  const [daiDienCol, setDaiDienCol] = useState('');
  const [tinhTrangCol, setTinhTrangCol] = useState('');
  const [loaiHinhCol, setLoaiHinhCol] = useState('');
  const [ngayDkCol, setNgayDkCol] = useState('');
  const [nganhNgheCol, setNganhNgheCol] = useState('');
  const [coQuanThueCol, setCoQuanThueCol] = useState('');
  const [emailCol, setEmailCol] = useState('');
  const [phoneCol, setPhoneCol] = useState('');
  const [updatedAtCol, setUpdatedAtCol] = useState('');

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<D1ImportProgress | null>(null);
  const [summary, setSummary] = useState<D1ImportSummary | null>(null);

  const loadStats = useCallback(
    async (clearCache = false) => {
      if (clearCache) resetD1AvailabilityCache();
      setLoadingStats(true);
      const res = await fetchD1Stats(settings);
      setStats(res);
      setLoadingStats(false);
    },
    [settings],
  );

  useEffect(() => {
    void loadStats(false);
  }, [loadStats]);

  const handleCopyCommand = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      onNotify('err', 'Không thể sao chép tự động, vui lòng bôi đen lệnh để chép.');
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setParseError('');
    setSummary(null);
    setProgress(null);
    setParsing(true);

    try {
      const parsed = await parseD1UploadFile(file);
      if (parsed.rows.length === 0 || parsed.headers.length === 0) {
        setParseError('Tệp không có dữ liệu hoặc thiếu dòng tiêu đề cột (Header = top).');
        setParsedFile(null);
        return;
      }

      setParsedFile(parsed);
      const h = parsed.headers;
      setMstCol(
        detectColumn(h, ['businesscode', 'mst', 'masothue', 'taxcode', 'taxid', 'madn', 'madoanhnghiep']),
      );
      setTenCol(
        detectColumn(h, ['businessname', 'companyname', 'tenchinhThuc'.toLowerCase(), 'tencongty', 'tendoanhnghiep', 'fullname', 'name']),
      );
      setDiaChiCol(detectColumn(h, ['address', 'diachi', 'truso', 'diachitruso', 'businessaddress']));
      setDaiDienCol(
        detectColumn(h, ['representative', 'legalrepresentative', 'nguoidaidien', 'daidienphapluat', 'daidien', 'owner', 'director']),
      );
      setTinhTrangCol(detectColumn(h, ['status', 'businessstatus', 'tinhtrang', 'trangthai', 'tinhtranghoatdong']));
      setLoaiHinhCol(detectColumn(h, ['businesstype', 'companytype', 'loaihinh', 'loaihinhdn', 'type']));
      setNgayDkCol(
        detectColumn(h, ['establishmentdate', 'issuedate', 'registrationdate', 'ngaythanhlap', 'ngaydangky', 'ngaycap']),
      );
      setNganhNgheCol(
        detectColumn(h, ['mainindustry', 'industry', 'nganhnghechinh', 'nganhnghe', 'manganh', 'businessline']),
      );
      setCoQuanThueCol(detectColumn(h, ['taxauthority', 'coquanthue', 'cucthue', 'chicucthue', 'managedby']));
      setEmailCol(detectColumn(h, ['email', 'emailaddress', 'mail', 'thudientu']));
      setPhoneCol(detectColumn(h, ['phone', 'phonenumber', 'sodienthoai', 'sdt', 'dienthoai', 'mobile', 'tel']));
      setUpdatedAtCol(detectColumn(h, ['updateddate', 'updatedat', 'createddate', 'createdat', 'ngaycapnhat']));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không đọc được tệp.';
      setParseError(`Lỗi đọc tệp: ${msg}`);
      setParsedFile(null);
    } finally {
      setParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Chuẩn hóa & khử trùng MST ngay tại trình duyệt
  const preparedData = useMemo(() => {
    if (!parsedFile || !mstCol) {
      return {
        uniqueRows: [] as D1ImportRowInput[],
        rawCount: parsedFile?.rows.length || 0,
        duplicateMerged: 0,
        invalidSkipped: 0,
        withPhone: 0,
        withEmail: 0,
      };
    }

    const map = new Map<string, D1ImportRowInput>();
    let duplicateMerged = 0;
    let invalidSkipped = 0;

    for (const raw of parsedFile.rows) {
      const mst = normalizeImportMst(raw[mstCol]);
      if (!mst) {
        invalidSkipped += 1;
        continue;
      }

      const row: D1ImportRowInput = {
        mst,
        ten: tenCol ? cleanCellValue(raw[tenCol]) : undefined,
        diaChi: diaChiCol ? cleanCellValue(raw[diaChiCol]) : undefined,
        daiDien: daiDienCol ? cleanCellValue(raw[daiDienCol]) : undefined,
        tinhTrang: tinhTrangCol ? cleanCellValue(raw[tinhTrangCol]) : undefined,
        loaiHinh: loaiHinhCol ? cleanCellValue(raw[loaiHinhCol]) : undefined,
        ngayDk: ngayDkCol ? cleanCellValue(raw[ngayDkCol]) : undefined,
        nganhNghe: nganhNgheCol ? cleanCellValue(raw[nganhNgheCol]) : undefined,
        coQuanThue: coQuanThueCol ? cleanCellValue(raw[coQuanThueCol]) : undefined,
        email: emailCol ? normalizeImportEmail(raw[emailCol]) || undefined : undefined,
        phone: phoneCol ? normalizeImportPhone(raw[phoneCol]) || undefined : undefined,
        updatedAt: updatedAtCol ? cleanCellValue(raw[updatedAtCol]) : undefined,
      };

      const prev = map.get(mst);
      if (!prev) {
        map.set(mst, row);
      } else {
        duplicateMerged += 1;
        map.set(mst, {
          mst,
          ten: row.ten || prev.ten,
          diaChi: row.diaChi || prev.diaChi,
          daiDien: row.daiDien || prev.daiDien,
          tinhTrang: row.tinhTrang || prev.tinhTrang,
          loaiHinh: row.loaiHinh || prev.loaiHinh,
          ngayDk: row.ngayDk || prev.ngayDk,
          nganhNghe: row.nganhNghe || prev.nganhNghe,
          coQuanThue: row.coQuanThue || prev.coQuanThue,
          email: row.email || prev.email,
          phone: row.phone || prev.phone,
          updatedAt: row.updatedAt || prev.updatedAt,
        });
      }
    }

    const uniqueRows = Array.from(map.values());
    let withPhone = 0;
    let withEmail = 0;
    for (const r of uniqueRows) {
      if (r.phone) withPhone += 1;
      if (r.email) withEmail += 1;
    }

    return {
      uniqueRows,
      rawCount: parsedFile.rows.length,
      duplicateMerged,
      invalidSkipped,
      withPhone,
      withEmail,
    };
  }, [
    parsedFile,
    mstCol,
    tenCol,
    diaChiCol,
    daiDienCol,
    tinhTrangCol,
    loaiHinhCol,
    ngayDkCol,
    nganhNgheCol,
    coQuanThueCol,
    emailCol,
    phoneCol,
    updatedAtCol,
  ]);

  const handleStartBrowserImport = async () => {
    if (preparedData.uniqueRows.length === 0) {
      onNotify('err', 'Không có dòng MST hợp lệ nào để nạp lên Kho D1.');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setImporting(true);
    setSummary(null);

    try {
      const result = await importBusinessesToD1({
        rows: preparedData.uniqueRows,
        settings,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      setSummary(result);

      if (result.cancelled) {
        onNotify('info', `Đã dừng nạp D1 (${result.upserted.toLocaleString('vi-VN')} MST đã lưu).`);
      } else if (result.errors > 0 && result.upserted === 0) {
        onNotify('err', result.errorMessage || 'Nạp lên Cloudflare D1 thất bại.');
      } else {
        onNotify(
          'ok',
          `Đã nạp ${result.upserted.toLocaleString('vi-VN')} doanh nghiệp duy nhất vào Kho Cloudflare D1.`,
        );
      }

      if (result.upserted > 0) {
        void loadStats(true);
      }
    } finally {
      abortRef.current = null;
      setImporting(false);
    }
  };

  const handleStopImport = () => {
    abortRef.current?.abort();
  };

  const handleClearFile = () => {
    if (importing) return;
    setParsedFile(null);
    setParseError('');
    setProgress(null);
    setSummary(null);
  };

  const progressPercent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0;

  return (
    <div className="space-y-4">
      {/* Trạng thái thực tế của Kho D1 */}
      <div className="border border-slate-200 rounded-lg p-4 bg-white space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-md bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
              <Database className="w-4 h-4 text-blue-700" />
            </div>
            <div>
              <h4 className="text-xs font-semibold text-slate-900">
                Kho dữ liệu MST trên Cloudflare D1 (Binding: <span className="font-mono">MST_D1</span>)
              </h4>
              <p className="text-[11px] text-slate-500">
                Tra cứu 586.000+ doanh nghiệp trong ~50ms, giữ gói miễn phí 0 VNĐ và tự khử trùng MST tuyệt đối.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={loadingStats}
            onClick={() => void loadStats(true)}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
            Kiểm tra D1
          </button>
        </div>

        {loadingStats ? (
          <div className="text-xs text-slate-500 flex items-center gap-2 py-2">
            <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
            Đang kiểm tra trạng thái Cloudflare D1 từ Worker...
          </div>
        ) : stats?.hasD1 ? (
          <div className="space-y-2.5">
            {stats.schemaMissing ? (
              <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Đã gắn binding <span className="font-mono font-semibold">MST_D1</span> nhưng chưa tạo bảng{' '}
                  <span className="font-mono">businesses</span>. Hãy chạy lệnh Bước 3 bên dưới để khởi tạo bảng.
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-emerald-50 border border-emerald-200 rounded-md p-2.5">
                  <div className="text-[11px] text-emerald-700 font-medium">Trạng thái D1</div>
                  <div className="text-xs font-semibold text-emerald-900 mt-0.5 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    Đã kết nối
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-md p-2.5">
                  <div className="text-[11px] text-slate-500">Tổng DN (MST duy nhất)</div>
                  <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                    {stats.totalBusinesses.toLocaleString('vi-VN')}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-md p-2.5">
                  <div className="text-[11px] text-slate-500">DN có Số điện thoại</div>
                  <div className="text-sm font-bold font-mono tabular-nums text-blue-700 mt-0.5">
                    {stats.withPhone.toLocaleString('vi-VN')}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-md p-2.5">
                  <div className="text-[11px] text-slate-500">DN có Email</div>
                  <div className="text-sm font-bold font-mono tabular-nums text-indigo-700 mt-0.5">
                    {stats.withEmail.toLocaleString('vi-VN')}
                  </div>
                </div>
              </div>
            )}
            {stats.lastImportedAt && (
              <div className="text-[11px] text-slate-500">
                Cập nhật gần nhất:{' '}
                <span className="font-mono text-slate-700">
                  {new Date(stats.lastImportedAt).toLocaleString('vi-VN')}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">
                {stats?.error || 'Worker chưa được gắn D1 Database binding tên MST_D1.'}
              </div>
              <div className="text-[11px] text-amber-800">
                App vẫn hoạt động bình thường với Firestore & API Thuế. Ngay khi bạn tạo D1 và gắn binding{' '}
                <span className="font-mono font-semibold">MST_D1</span> theo 4 bước dưới đây, mọi lệnh tra cứu sẽ tự động ưu tiên đọc từ Kho D1 trong ~50ms.
              </div>
            </div>
          </div>
        )}

        {/* Ghi chú tối ưu Gói miễn phí 0 VNĐ */}
        <div className="bg-blue-50/70 border border-blue-100 rounded-md p-3 text-[11px] text-slate-700 space-y-1">
          <div className="font-semibold text-blue-900 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-blue-700 shrink-0" />
            Kiến trúc tối ưu để chạy bền vững ở gói Miễn phí Cloudflare D1 (0 VNĐ)
          </div>
          <ul className="list-disc list-inside space-y-0.5 text-slate-600">
            <li>
              <strong>Dung lượng gọn (~160–210 MB / 500 MB giới hạn):</strong> Bảng dùng <span className="font-mono">WITHOUT ROWID</span>, không tạo index phụ, ô trống lưu <span className="font-mono">NULL</span> (0 byte).
            </li>
            <li>
              <strong>Tránh trùng lặp MST tuyệt đối:</strong> Khóa chính <span className="font-mono">mst PRIMARY KEY</span> tự chuẩn hóa 9→10 số và gộp trường còn thiếu (<span className="font-mono">ON CONFLICT DO UPDATE</span>) thay vì tạo dòng trùng.
            </li>
            <li>
              <strong>Tiết kiệm quota đọc/ghi (5 triệu đọc/ngày · 100.000 ghi/ngày):</strong> Tra cứu 100% theo khóa chính (1 MST = 1 lượt đọc, không quét toàn bảng); dữ liệu 586.450 dòng được tách thành các gói 90.000 dòng/file để nạp an toàn mỗi ngày 1 gói mà không tốn phí.
            </li>
            <li>
              <strong>Tự động cập nhật dữ liệu mới (Đang bật):</strong> Mọi MST mới tra cứu (GDT / VietQR / MaSoThue), doanh nghiệp mới từ Bố cáo ĐKKD 24/7, SĐT/Email trích từ PDF hoặc cập nhật tay đều tự động gộp vào D1 (bỏ qua nếu không thay đổi để không tốn quota ghi).
            </li>
          </ul>
        </div>
      </div>

      {/* PHẦN A: Hướng dẫn nạp siêu tốc 586.450 dòng bằng CLI (0 VNĐ) */}
      <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
        <button
          type="button"
          onClick={() => setShowCliGuide((v) => !v)}
          className="w-full px-4 py-3 bg-slate-50 hover:bg-slate-100 text-left flex items-center justify-between gap-2 cursor-pointer"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
            <Terminal className="w-4 h-4 text-blue-700 shrink-0" />
            Phần 1 — Nạp toàn bộ 586.450 dòng từ DBeaver vào Cloudflare D1 (Khuyên dùng · 0 VNĐ)
          </div>
          {showCliGuide ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
        </button>

        {showCliGuide && (
          <div className="p-4 space-y-3.5 text-xs text-slate-700 border-t border-slate-200">
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">
                Bước 1. Đặt file <span className="font-mono">BusinessInfo.sql</span> (hoặc <span className="font-mono">.csv</span>) đã xuất từ DBeaver vào thư mục dự án
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Hệ thống hỗ trợ trực tiếp cả file <strong>.sql</strong> (SQL Server từ DBeaver), <strong>.csv</strong> và <strong>.json</strong>. Chép file đã xuất vào chung thư mục chứa dự án (nếu tên file khác, chỉ cần đổi tên trong lệnh Bước 2).
              </p>
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-slate-900">
                Bước 2. Chạy lệnh tự lọc trùng MST &amp; chia gói 90.000 dòng chuẩn Cloudflare D1
              </div>
              <CommandRow
                id="cmd-convert"
                label="Tự đọc file .sql của DBeaver, khử trùng MST, bỏ [NULL] và sinh ra d1_batch_01.sql → d1_batch_07.sql:"
                command="node scripts/convert-businessinfo-to-d1.mjs BusinessInfo.sql --out d1-export"
                copiedId={copiedId}
                onCopy={handleCopyCommand}
              />
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-slate-900">
                Bước 3. Tạo Cloudflare D1 &amp; gắn binding <span className="font-mono">MST_D1</span> (chỉ làm 1 lần)
              </div>
              <CommandRow
                id="cmd-create"
                label="3a. Tạo database D1 miễn phí (sau đó mở Cloudflare Dashboard → Workers → tracuumst → Settings → Bindings → Add → D1 Database, đặt Variable name là MST_D1 và chọn tracuumst-db):"
                command="npx wrangler d1 create tracuumst-db"
                copiedId={copiedId}
                onCopy={handleCopyCommand}
              />
              <CommandRow
                id="cmd-schema"
                label="3b. Tạo bảng businesses (WITHOUT ROWID) và bảng thống kê d1_meta:"
                command="npx wrangler d1 execute tracuumst-db --remote --file=cloudflare-worker/d1-schema.sql"
                copiedId={copiedId}
                onCopy={handleCopyCommand}
              />
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-slate-900">
                Bước 4. Nạp các gói dữ liệu (mỗi ngày 1 gói 90.000 dòng để luôn giữ gói 0 VNĐ)
              </div>
              <CommandRow
                id="cmd-batch"
                label="Ngày 1 chạy d1_batch_01.sql, Ngày 2 đổi thành d1_batch_02.sql... cho tới gói cuối cùng:"
                command="npx wrangler d1 execute tracuumst-db --remote --file=d1-export/d1_batch_01.sql"
                copiedId={copiedId}
                onCopy={handleCopyCommand}
              />
              <CommandRow
                id="cmd-meta"
                label="Sau khi nạp xong gói cuối cùng, chạy lệnh này để cập nhật tổng số DN hiển thị trên App:"
                command="npx wrangler d1 execute tracuumst-db --remote --file=d1-export/d1_update_meta.sql"
                copiedId={copiedId}
                onCopy={handleCopyCommand}
              />
            </div>
          </div>
        )}
      </div>

      {/* PHẦN B: Nạp bổ sung trực tiếp trên trình duyệt cho file nhỏ */}
      <div className="border border-slate-200 rounded-lg p-4 bg-white space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
              <Upload className="w-4 h-4 text-blue-700" />
              Phần 2 — Nạp bổ sung nhanh trên trình duyệt (file cập nhật nhỏ ≤ 30.000 dòng)
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Phù hợp khi bạn cần nạp thêm danh sách doanh nghiệp mới phát sinh (SQL, CSV, JSON, Excel). Hệ thống tự khử trùng MST và chỉ ghi đè các trường có dữ liệu mới.
            </p>
          </div>
          {parsedFile && !importing && (
            <button
              type="button"
              onClick={handleClearFile}
              className="px-2 py-1 text-[11px] text-slate-600 hover:text-red-700 hover:bg-red-50 border border-slate-200 rounded inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Trash2 className="w-3 h-3" />
              Chọn tệp khác
            </button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".sql,.csv,.json,.xlsx,.xls,.txt"
          className="hidden"
          onChange={(e) => void handleFileChange(e.target.files?.[0])}
        />

        {!parsedFile ? (
          <div
            onClick={() => !parsing && fileInputRef.current?.click()}
            className="border-2 border-dashed border-slate-300 hover:border-blue-500 hover:bg-blue-50/30 rounded-lg p-5 text-center cursor-pointer transition-colors"
          >
            {parsing ? (
              <div className="inline-flex items-center gap-2 text-xs text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                Đang đọc tệp và phát hiện cột dữ liệu...
              </div>
            ) : (
              <div className="space-y-1.5">
                <FileSpreadsheet className="w-7 h-7 text-blue-700 mx-auto" />
                <div className="text-xs font-semibold text-slate-800">
                  Nhấn để chọn tệp SQL / CSV / JSON / Excel nạp bổ sung vào D1
                </div>
                <div className="text-[11px] text-slate-500">
                  Hỗ trợ sẵn cấu trúc bảng <span className="font-mono">BusinessInfo</span> của DBeaver · Giữ nguyên số 0 đầu của MST và SĐT
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {/* Thông tin tệp & thống kê khử trùng */}
            <div className="bg-slate-50 border border-slate-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <FileSpreadsheet className="w-4 h-4 text-blue-700 shrink-0" />
                <span className="font-medium text-slate-900 truncate">{parsedFile.fileName}</span>
                <span className="text-[11px] text-slate-500 shrink-0">
                  ({parsedFile.fileSizeKb.toLocaleString('vi-VN')} KB · {preparedData.rawCount.toLocaleString('vi-VN')} dòng gốc)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
                <span className="text-emerald-700 font-semibold">
                  MST duy nhất: {preparedData.uniqueRows.length.toLocaleString('vi-VN')}
                </span>
                <span className="text-blue-700">
                  Gộp trùng: {preparedData.duplicateMerged.toLocaleString('vi-VN')}
                </span>
                {preparedData.invalidSkipped > 0 && (
                  <span className="text-amber-700">
                    Bỏ qua lỗi MST: {preparedData.invalidSkipped.toLocaleString('vi-VN')}
                  </span>
                )}
              </div>
            </div>

            {/* Cảnh báo nếu vượt quota 1 ngày */}
            {preparedData.uniqueRows.length > 90000 && (
              <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Tệp có <strong>{preparedData.uniqueRows.length.toLocaleString('vi-VN')} MST</strong> (vượt hạn mức 100.000 lượt ghi/ngày của gói D1 miễn phí). Bạn nên dùng <strong>Phần 1 (CLI chia gói 90.000 dòng)</strong> ở phía trên để nạp nhanh và miễn phí 100%.
                </span>
              </div>
            )}

            {/* Chọn 4 cột chính */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Cột MST <span className="text-red-600">*</span>
                </label>
                <select
                  value={mstCol}
                  disabled={importing}
                  onChange={(e) => setMstCol(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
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
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Cột Tên doanh nghiệp</label>
                <select
                  value={tenCol}
                  disabled={importing}
                  onChange={(e) => setTenCol(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="">(Không nạp)</option>
                  {parsedFile.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Cột Số điện thoại ({preparedData.withPhone.toLocaleString('vi-VN')})
                </label>
                <select
                  value={phoneCol}
                  disabled={importing}
                  onChange={(e) => setPhoneCol(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="">(Không nạp)</option>
                  {parsedFile.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Cột Email ({preparedData.withEmail.toLocaleString('vi-VN')})
                </label>
                <select
                  value={emailCol}
                  disabled={importing}
                  onChange={(e) => setEmailCol(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="">(Không nạp)</option>
                  {parsedFile.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Các cột hồ sơ DN mở rộng (tự nhận diện sẵn) */}
            <div>
              <button
                type="button"
                onClick={() => setShowExtraCols((v) => !v)}
                className="text-[11px] font-medium text-blue-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {showExtraCols ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                {showExtraCols ? 'Ẩn cấu hình cột phụ' : 'Xem / chỉnh các cột hồ sơ DN đã tự nhận diện (Địa chỉ, Đại diện, Trạng thái, Ngành nghề...)'}
              </button>

              {showExtraCols && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 mt-2 p-3 bg-slate-50 border border-slate-200 rounded-md">
                  {[
                    { label: 'Địa chỉ', value: diaChiCol, setter: setDiaChiCol },
                    { label: 'Người đại diện', value: daiDienCol, setter: setDaiDienCol },
                    { label: 'Tình trạng hoạt động', value: tinhTrangCol, setter: setTinhTrangCol },
                    { label: 'Loại hình DN', value: loaiHinhCol, setter: setLoaiHinhCol },
                    { label: 'Ngày thành lập', value: ngayDkCol, setter: setNgayDkCol },
                    { label: 'Ngành nghề chính', value: nganhNgheCol, setter: setNganhNgheCol },
                    { label: 'Cơ quan thuế', value: coQuanThueCol, setter: setCoQuanThueCol },
                    { label: 'Ngày cập nhật', value: updatedAtCol, setter: setUpdatedAtCol },
                  ].map((field) => (
                    <div key={field.label}>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">{field.label}</label>
                      <select
                        value={field.value}
                        disabled={importing}
                        onChange={(e) => field.setter(e.target.value)}
                        className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                      >
                        <option value="">(Không nạp)</option>
                        {parsedFile.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Nút hành động */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {!importing ? (
                <button
                  type="button"
                  disabled={!mstCol || preparedData.uniqueRows.length === 0 || !stats?.hasD1}
                  onClick={() => void handleStartBrowserImport()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-400 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Database className="w-3.5 h-3.5" />
                  Nạp {preparedData.uniqueRows.length.toLocaleString('vi-VN')} DN duy nhất vào D1
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStopImport}
                  className="px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  Dừng nạp
                </button>
              )}

              {!stats?.hasD1 && (
                <span className="text-[11px] text-amber-700">
                  Cần hoàn tất Bước 3 (gắn binding MST_D1) trước khi nạp.
                </span>
              )}
            </div>

            {/* Thanh tiến trình */}
            {progress && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600">
                  <span>
                    Tiến độ: {progressPercent}% ({progress.processed.toLocaleString('vi-VN')} /{' '}
                    {progress.total.toLocaleString('vi-VN')} MST)
                  </span>
                  <span>
                    Đã lưu: <strong className="text-emerald-700">{progress.upserted.toLocaleString('vi-VN')}</strong>
                    {progress.errors > 0 && (
                      <>
                        {' '}
                        · Lỗi: <strong className="text-red-600">{progress.errors.toLocaleString('vi-VN')}</strong>
                      </>
                    )}
                  </span>
                </div>
                <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-700 transition-all duration-200"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            )}

            {/* Tổng kết sau khi nạp */}
            {summary && (
              <div
                className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
                  summary.errors > 0 && summary.upserted === 0
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                {summary.errors > 0 && summary.upserted === 0 ? (
                  <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                )}
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    {summary.cancelled
                      ? 'Đã dừng nạp theo yêu cầu.'
                      : summary.errors > 0 && summary.upserted === 0
                        ? summary.errorMessage || 'Nạp vào Cloudflare D1 không thành công.'
                        : `Hoàn tất nạp ${summary.upserted.toLocaleString('vi-VN')} doanh nghiệp duy nhất vào Cloudflare D1.`}
                  </div>
                  <div className="text-[11px] opacity-90">
                    MST duy nhất: {summary.totalUnique.toLocaleString('vi-VN')} · Lưu thành công:{' '}
                    {summary.upserted.toLocaleString('vi-VN')} · Bỏ qua: {summary.skipped.toLocaleString('vi-VN')} · Lỗi:{' '}
                    {summary.errors.toLocaleString('vi-VN')}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {parseError && (
          <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{parseError}</span>
          </div>
        )}
      </div>
    </div>
  );
};
