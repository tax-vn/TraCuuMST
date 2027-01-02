#!/usr/bin/env node
/**
 * Tra Cứu MST — Công cụ chuyển đổi CSV / JSON / SQL từ DBeaver (BusinessInfo) sang các gói SQL cho Cloudflare D1
 *
 * Đặc điểm tối ưu gói MIỄN PHÍ (0 VNĐ) cho 586.450+ dòng:
 * 1. Streaming từng đoạn (chạy siêu nhanh, tốn ít RAM, không phụ thuộc thư viện npm ngoài).
 * 2. Hỗ trợ trực tiếp file .sql xuất từ DBeaver (SQL Server N'...', multi-row INSERT, multi-line text, UTF-8 & UTF-16),
 *    cũng như file .csv và .json.
 * 3. Tự động chuẩn hóa & KHỬ TRÙNG LẶP MST tuyệt đối (gộp giữ lại SĐT, Email, Địa chỉ mới nhất không rỗng).
 * 4. Tự bỏ [NULL]/null/N/A và lưu ô rỗng dạng NULL (0 byte trong SQLite) để DB luôn nhỏ gọn dưới 500 MB.
 * 5. Tự động chia nhỏ thành từng gói 90.000 dòng (d1_batch_01.sql, d1_batch_02.sql, ...)
 *    để khớp hoàn hảo giới hạn 100.000 lượt ghi/ngày của Cloudflare D1 Free Tier.
 *
 * Cách dùng:
 *   node scripts/convert-businessinfo-to-d1.mjs BusinessInfo.sql --out d1-export --batch-rows 90000
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const EMPTY_CELLS = new Set([
  '',
  'null',
  '[null]',
  'none',
  'n/a',
  'na',
  '-',
  '--',
  '—',
  'undefined',
  'đang cập nhật',
  'chưa cập nhật',
  'không có',
]);

function parseArgs(argv) {
  const args = { input: '', outDir: 'd1-export', batchRows: 90000, multiRowValues: 40 };
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--out' && argv[i + 1]) {
      args.outDir = argv[++i];
    } else if ((token === '--batch-rows' || token === '--batch-size') && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 1 && n <= 200000) args.batchRows = Math.floor(n);
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (!args.input && !token.startsWith('--')) {
      args.input = token;
    }
  }
  return args;
}

function detectFileEncoding(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    if (bytesRead >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      return 'utf16le';
    }
    return 'utf8';
  } finally {
    fs.closeSync(fd);
  }
}

function normalizeHeader(h) {
  return String(h || '')
    .replace(/^\uFEFF/, '')
    .replace(/^[\[\"`]|[\]\"`]$/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function cleanCell(raw, maxLen = 400) {
  const s = String(raw ?? '')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  if (EMPTY_CELLS.has(s.toLowerCase())) return '';
  return s.length > maxLen ? s.slice(0, maxLen).trim() : s;
}

function normalizeMst(raw) {
  let s = cleanCell(raw, 40).replace(/\s+/g, '');
  if (!s) return '';
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  if (/^\d{13}$/.test(s)) s = `${s.slice(0, 10)}-${s.slice(10)}`;
  if (/^\d{9}$/.test(s)) s = `0${s}`;
  if (!/^[0-9\-]{10,14}$/.test(s)) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length !== 10 && digits.length !== 12 && digits.length !== 13) return '';
  return s;
}

function normalizePhone(raw) {
  const cleaned = cleanCell(raw, 80);
  if (!cleaned) return '';
  const parts = cleaned.split(/[;/|\n]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    let candidate = part.replace(/\.0+$/, '').trim();
    if (/^[1-9]\d{8,9}$/.test(candidate)) candidate = `0${candidate}`;
    if (/[xX*#]/.test(candidate)) continue;
    const digits = candidate.replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 15 && /^[0-9+().,\-\s]{6,40}$/.test(candidate)) {
      return candidate.slice(0, 40);
    }
  }
  return '';
}

function normalizeEmail(raw) {
  const cleaned = cleanCell(raw, 200);
  if (!cleaned) return '';
  const parts = cleaned.split(/[;,\s/|]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  for (const part of parts) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(part) && part.length <= 160) {
      return part;
    }
  }
  return '';
}

function normalizeDate(raw) {
  const cleaned = cleanCell(raw, 60);
  if (!cleaned) return '';
  const iso = cleaned.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const dmy = cleaned.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmy) return `${dmy[1].padStart(2, '0')}/${dmy[2].padStart(2, '0')}/${dmy[3]}`;
  return cleaned.slice(0, 24);
}

/**
 * Bộ tách 1 dòng CSV chuẩn RFC-4180 (hỗ trợ dấu phẩy bên trong ngoặc kép & "" escape).
 */
function parseCsvLine(line, delimiter = ',') {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function detectColumnIndices(headers) {
  const keys = headers.map((h) => normalizeHeader(h));
  const findIdx = (patterns) => {
    for (const p of patterns) {
      const exact = keys.findIndex((k) => k === p);
      if (exact !== -1) return exact;
    }
    for (const p of patterns) {
      const partial = keys.findIndex((k) => k.includes(p));
      if (partial !== -1) return partial;
    }
    return -1;
  };

  return {
    mst: findIdx(['businesscode', 'masothue', 'mst', 'taxcode', 'enterprisecode', 'companycode']),
    ten: findIdx([
      'businessname',
      'companyname',
      'enterprisename',
      'tenchinhthuc',
      'tendoanhnghiep',
      'tencongty',
      'fullname',
      'name',
    ]),
    diaChi: findIdx(['address', 'diachi', 'diachitruso', 'headquarters']),
    daiDien: findIdx([
      'legalrepresentative',
      'representative',
      'nguoidaidien',
      'daidien',
      'director',
      'owner',
      'giamdoc',
    ]),
    tinhTrang: findIdx([
      'status',
      'businessstatus',
      'taxstatus',
      'tinhtrang',
      'tinhtranggoc',
      'trangthai',
    ]),
    loaiHinh: findIdx(['businesstype', 'companytype', 'legaltype', 'loaihinh', 'type']),
    ngayDk: findIdx([
      'establishmentdate',
      'registrationdate',
      'issueddate',
      'ngaydangky',
      'ngaythanhlap',
      'ngayhoatdong',
      'ngaycap',
    ]),
    nganhNghe: findIdx([
      'mainindustry',
      'primaryindustry',
      'industry',
      'nganhnghechinh',
      'nganhnghe',
      'manganh',
    ]),
    coQuanThue: findIdx(['taxauthority', 'taxoffice', 'coquanthue', 'quanlyboi']),
    email: findIdx(['email', 'emailaddress', 'contactemail', 'thudientu']),
    phone: findIdx(['phone', 'phonenumber', 'sodienthoai', 'dienthoai', 'sdt', 'mobile', 'tel']),
    updatedAt: findIdx(['updateddate', 'modifieddate', 'createddate', 'updatedat']),
  };
}

function sqlVal(str) {
  if (!str) return 'NULL';
  return `'${str.replace(/'/g, "''")}'`;
}

function mergeRecord(existing, incoming) {
  if (!existing) return incoming;
  // Giữ bản ghi mới hơn nếu có timestamp, đồng thời không bao giờ làm mất dữ liệu đã có khi ô mới bị rỗng
  const incomingNewer =
    Boolean(incoming.updatedAt) &&
    (!existing.updatedAt || incoming.updatedAt >= existing.updatedAt);

  const pick = (a, b) => (incomingNewer ? b || a : a || b);
  return {
    mst: existing.mst,
    ten: pick(existing.ten, incoming.ten),
    diaChi: pick(existing.diaChi, incoming.diaChi),
    daiDien: pick(existing.daiDien, incoming.daiDien),
    tinhTrang: pick(existing.tinhTrang, incoming.tinhTrang),
    loaiHinh: pick(existing.loaiHinh, incoming.loaiHinh),
    ngayDk: pick(existing.ngayDk, incoming.ngayDk),
    nganhNghe: pick(existing.nganhNghe, incoming.nganhNghe),
    coQuanThue: pick(existing.coQuanThue, incoming.coQuanThue),
    email: pick(existing.email, incoming.email),
    phone: pick(existing.phone, incoming.phone),
    updatedAt: incomingNewer ? incoming.updatedAt : existing.updatedAt,
  };
}

function pushRowFromCols(cols, colMap, dedupMap, stats) {
  stats.totalInput += 1;
  const mst = normalizeMst(cols[colMap.mst]);
  if (!mst) {
    stats.invalidMst += 1;
    return;
  }

  const rec = {
    mst,
    ten: colMap.ten !== -1 ? cleanCell(cols[colMap.ten], 280) : '',
    diaChi: colMap.diaChi !== -1 ? cleanCell(cols[colMap.diaChi], 420) : '',
    daiDien: colMap.daiDien !== -1 ? cleanCell(cols[colMap.daiDien], 140) : '',
    tinhTrang: colMap.tinhTrang !== -1 ? cleanCell(cols[colMap.tinhTrang], 180) : '',
    loaiHinh: colMap.loaiHinh !== -1 ? cleanCell(cols[colMap.loaiHinh], 110) : '',
    ngayDk: colMap.ngayDk !== -1 ? normalizeDate(cols[colMap.ngayDk]) : '',
    nganhNghe: colMap.nganhNghe !== -1 ? cleanCell(cols[colMap.nganhNghe], 240) : '',
    coQuanThue: colMap.coQuanThue !== -1 ? cleanCell(cols[colMap.coQuanThue], 160) : '',
    email: colMap.email !== -1 ? normalizeEmail(cols[colMap.email]) : '',
    phone: colMap.phone !== -1 ? normalizePhone(cols[colMap.phone]) : '',
    updatedAt: colMap.updatedAt !== -1 ? cleanCell(cols[colMap.updatedAt], 32) : '',
  };

  const existing = dedupMap.get(mst);
  if (existing) stats.duplicatesMerged += 1;
  dedupMap.set(mst, mergeRecord(existing, rec));
}

function parseSqlUnquotedToken(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || /^null$/i.test(trimmed)) return '';
  return trimmed;
}

function parseInsertHeaderColumns(headerSql) {
  // Lấy danh sách cột trong dấu (...) nằm trước từ khóa VALUES
  const openIdx = headerSql.indexOf('(');
  const closeIdx = headerSql.lastIndexOf(')');
  if (openIdx === -1 || closeIdx === -1 || closeIdx <= openIdx) {
    return null;
  }
  const inner = headerSql.slice(openIdx + 1, closeIdx);
  return inner
    .split(',')
    .map((part) => part.trim().replace(/^[\[\"`]|[\]\"`]$/g, '').trim())
    .filter(Boolean);
}

/**
 * Bộ đọc streaming cho file .sql xuất từ DBeaver (SQL Server / PostgreSQL / MySQL / SQLite):
 * - Đọc theo từng khối 1 MB nên không tốn RAM dù file .sql nặng 300–600 MB.
 * - Hỗ trợ chuỗi N'...', chuỗi có dấu xuống dòng, dấu nháy đơn thoát '' ('' -> '), multi-row VALUES (...),(...),
 *   comment -- / /* ... *\/ và các hàm như CAST('...' AS DateTime).
 */
async function readRowsFromSql(filePath, dedupMap, stats) {
  const encoding = detectFileEncoding(filePath);
  const stream = fs.createReadStream(filePath, { encoding, highWaterMark: 1024 * 1024 });

  // Trạng thái máy phân tích ký tự
  // mode: 'SEEK_INSERT' | 'READ_HEADER' | 'SEEK_TUPLE' | 'IN_TUPLE'
  let mode = 'SEEK_INSERT';
  let inLineComment = false;
  let inBlockComment = false;
  let prevChar = '';

  let wordBuf = '';
  let headerBuf = '';
  let headerParenDepth = 0;
  let colMap = null;
  let loggedCols = false;

  // Trạng thái khi đang đọc 1 bộ giá trị (...) trong VALUES
  let tupleValues = [];
  let curToken = '';
  let inString = false;
  let pendingQuote = false;
  let hasString = false;
  let nestedParen = 0;
  let tupleCount = 0;

  const finalizeTuple = () => {
    const val = hasString ? curToken : parseSqlUnquotedToken(curToken);
    tupleValues.push(val);
    if (colMap) {
      pushRowFromCols(tupleValues, colMap, dedupMap, stats);
      tupleCount += 1;
      if (tupleCount % 100000 === 0) {
        console.log(`  ... đã xử lý ${tupleCount.toLocaleString('vi-VN')} dòng SQL (MST duy nhất hiện tại: ${dedupMap.size.toLocaleString('vi-VN')})`);
      }
    }
    tupleValues = [];
    curToken = '';
    hasString = false;
    nestedParen = 0;
    mode = 'SEEK_TUPLE';
  };

  const isWordChar = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_';

  for await (const chunk of stream) {
    const len = chunk.length;
    for (let i = 0; i < len; i++) {
      let ch = chunk[i];

      // 1) Đang ở trong chuỗi '...' của 1 giá trị tuple
      if (mode === 'IN_TUPLE' && inString) {
        if (pendingQuote) {
          if (ch === "'") {
            // Dấu nháy đơn thoát '' -> 1 ký tự '
            curToken += "'";
            pendingQuote = false;
            continue;
          }
          // Dấu ' trước đó là đóng chuỗi; tiếp tục xử lý ký tự hiện tại bên ngoài chuỗi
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

      // 2) Đang bỏ qua comment -- hoặc /* ... */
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

      // 3) Phát hiện bắt đầu comment bên ngoài chuỗi
      if (mode !== 'IN_TUPLE') {
        if (prevChar === '-' && ch === '-') {
          // Xóa dấu '-' vừa ghi vào headerBuf nếu đang đọc header
          if (mode === 'READ_HEADER' && headerBuf.endsWith('-')) {
            headerBuf = headerBuf.slice(0, -1);
          }
          inLineComment = true;
          wordBuf = '';
          prevChar = '';
          continue;
        }
        if (prevChar === '/' && ch === '*') {
          if (mode === 'READ_HEADER' && headerBuf.endsWith('/')) {
            headerBuf = headerBuf.slice(0, -1);
          }
          inBlockComment = true;
          wordBuf = '';
          prevChar = '';
          continue;
        }
      }

      // 4) Xử lý theo từng trạng thái
      if (mode === 'SEEK_INSERT') {
        if (isWordChar(ch)) {
          wordBuf += ch;
        } else {
          if (wordBuf.toUpperCase() === 'INSERT') {
            mode = 'READ_HEADER';
            headerBuf = 'INSERT' + ch;
            headerParenDepth = ch === '(' ? 1 : 0;
            wordBuf = '';
          } else {
            wordBuf = '';
          }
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
            const headers = parseInsertHeaderColumns(headerBuf);
            if (!headers || headers.length === 0) {
              throw new Error(
                'File .sql không có danh sách tên cột sau tên bảng (VD: INSERT INTO BusinessInfo (BusinessCode, ...) VALUES ...). Trong DBeaver, vui lòng bật tùy chọn "Include column names" khi xuất SQL hoặc xuất sang CSV (Header = top).',
              );
            }
            colMap = detectColumnIndices(headers);
            if (colMap.mst === -1) {
              throw new Error(
                `Không tìm thấy cột Mã số thuế trong câu lệnh INSERT của file .sql. Các cột đọc được: ${headers.slice(0, 15).join(', ')}`,
              );
            }
            if (!loggedCols) {
              console.log('Đã nhận diện cột SQL:', colMap);
              loggedCols = true;
            }
            mode = 'SEEK_TUPLE';
            headerBuf = '';
            wordBuf = '';
            // Nếu ký tự kết thúc từ khóa VALUES chính là '(' (VD: VALUES(...)) thì vào tuple luôn
            if (ch === '(') {
              tupleValues = [];
              curToken = '';
              inString = false;
              pendingQuote = false;
              hasString = false;
              nestedParen = 0;
              mode = 'IN_TUPLE';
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
          // Phòng trường hợp 2 lệnh INSERT liên tiếp không có dấu ';' ở giữa
          if (wordBuf.toUpperCase() === 'INSERT') {
            mode = 'READ_HEADER';
            headerBuf = 'INSERT' + ch;
            headerParenDepth = ch === '(' ? 1 : 0;
            wordBuf = '';
          } else {
            wordBuf = '';
          }
        }
        prevChar = ch;
        continue;
      }

      if (mode === 'IN_TUPLE') {
        if (ch === "'") {
          if (nestedParen === 0) {
            // Bỏ tiền tố N của SQL Server Unicode literal: N'...'
            if (curToken.trim().toUpperCase() === 'N') {
              curToken = '';
            }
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
            finalizeTuple();
          }
        } else if (ch === ',' && nestedParen === 0) {
          const val = hasString ? curToken : parseSqlUnquotedToken(curToken);
          tupleValues.push(val);
          curToken = '';
          hasString = false;
        } else {
          curToken += ch;
        }
        prevChar = ch;
      }
    }
  }

  // Trường hợp kết thúc file ngay sau dấu ')' cuối cùng với pendingQuote (không xảy ra trong SQL chuẩn nhưng xử lý an toàn)
  if (mode === 'IN_TUPLE' && inString && pendingQuote) {
    inString = false;
    pendingQuote = false;
  }

  if (stats.totalInput === 0) {
    throw new Error(
      'Không đọc được câu lệnh INSERT INTO ... VALUES (...) nào trong file .sql. Vui lòng kiểm tra lại file xuất từ DBeaver.',
    );
  }
}

async function readRowsFromCsv(filePath, dedupMap, stats) {
  const encoding = detectFileEncoding(filePath);
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding }),
    crlfDelay: Infinity,
  });

  let delimiter = ',';
  let colMap = null;
  let pendingLine = '';

  const processRecordLine = (fullLine) => {
    if (!colMap) {
      // Tự nhận diện dấu phẩy, chấm phẩy hoặc tab
      const commas = (fullLine.match(/,/g) || []).length;
      const semis = (fullLine.match(/;/g) || []).length;
      const tabs = (fullLine.match(/\t/g) || []).length;
      if (tabs > commas && tabs > semis) delimiter = '\t';
      else if (semis > commas) delimiter = ';';

      const headers = parseCsvLine(fullLine, delimiter);
      colMap = detectColumnIndices(headers);
      if (colMap.mst === -1) {
        throw new Error(
          `Không tìm thấy cột Mã số thuế trong header CSV: ${headers.slice(0, 12).join(', ')}`,
        );
      }
      console.log('Đã nhận diện cột CSV:', colMap);
      return;
    }

    const cols = parseCsvLine(fullLine, delimiter);
    pushRowFromCols(cols, colMap, dedupMap, stats);
  };

  for await (const rawLine of rl) {
    if (!pendingLine && !rawLine.trim()) continue;
    pendingLine = pendingLine ? `${pendingLine} ${rawLine}` : rawLine;
    // Kiểm tra số lượng dấu " chẵn -> dòng CSV đã đóng đầy đủ
    const quoteCount = (pendingLine.match(/"/g) || []).length;
    if (quoteCount % 2 !== 0) continue;

    processRecordLine(pendingLine);
    pendingLine = '';
  }

  if (pendingLine.trim()) {
    processRecordLine(pendingLine);
  }
}

async function readRowsFromJson(filePath, dedupMap, stats) {
  const encoding = detectFileEncoding(filePath);
  const text = await fs.promises.readFile(filePath, encoding);
  const parsed = JSON.parse(text);
  let arr = [];
  if (Array.isArray(parsed)) {
    arr = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const firstArr = Object.values(parsed).find((v) => Array.isArray(v));
    if (Array.isArray(firstArr)) arr = firstArr;
  }
  if (arr.length === 0) {
    throw new Error('File JSON không có mảng bản ghi hợp lệ.');
  }

  const headers = Object.keys(arr[0] || {});
  const colMap = detectColumnIndices(headers);
  if (colMap.mst === -1) {
    throw new Error(`Không tìm thấy cột MST trong JSON: ${headers.join(', ')}`);
  }
  console.log('Đã nhận diện cột JSON:', colMap);

  for (const row of arr) {
    if (!row || typeof row !== 'object') continue;
    const cols = headers.map((h) => row[h]);
    pushRowFromCols(cols, colMap, dedupMap, stats);
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.input) {
    console.log(
      'Cách dùng: node scripts/convert-businessinfo-to-d1.mjs <file.sql|file.csv|file.json> [--out d1-export] [--batch-rows 90000]',
    );
    process.exit(args.help ? 0 : 1);
  }

  const inputPath = path.resolve(args.input);
  if (!fs.existsSync(inputPath)) {
    console.error(`Không tìm thấy file: ${inputPath}`);
    process.exit(1);
  }

  const dedupMap = new Map();
  const stats = { totalInput: 0, invalidMst: 0, duplicatesMerged: 0 };

  const ext = path.extname(inputPath).toLowerCase();
  console.log(`Đang đọc và khử trùng lặp MST từ: ${inputPath} ...`);
  if (ext === '.json') {
    await readRowsFromJson(inputPath, dedupMap, stats);
  } else if (ext === '.sql') {
    await readRowsFromSql(inputPath, dedupMap, stats);
  } else {
    await readRowsFromCsv(inputPath, dedupMap, stats);
  }

  const uniqueRecords = Array.from(dedupMap.values()).sort((a, b) => a.mst.localeCompare(b.mst));
  let withPhone = 0;
  let withEmail = 0;
  for (const r of uniqueRecords) {
    if (r.phone) withPhone += 1;
    if (r.email) withEmail += 1;
  }

  const outDir = path.resolve(args.outDir);
  await fs.promises.mkdir(outDir, { recursive: true });

  const totalBatches = Math.max(1, Math.ceil(uniqueRecords.length / args.batchRows));
  const nowIso = new Date().toISOString();
  const batchFiles = [];

  for (let b = 0; b < totalBatches; b++) {
    const slice = uniqueRecords.slice(b * args.batchRows, (b + 1) * args.batchRows);
    if (slice.length === 0) continue;

    const batchNum = String(b + 1).padStart(2, '0');
    const fileName = `d1_batch_${batchNum}.sql`;
    const filePath = path.join(outDir, fileName);
    const stream = fs.createWriteStream(filePath, { encoding: 'utf8' });

    stream.write(`-- Tra Cuu MST D1 Batch ${batchNum}/${String(totalBatches).padStart(2, '0')} (${slice.length} unique MSTs)\n`);

    for (let i = 0; i < slice.length; i += args.multiRowValues) {
      const group = slice.slice(i, i + args.multiRowValues);
      const valuesSql = group
        .map(
          (r) =>
            `(${sqlVal(r.mst)},${sqlVal(r.ten || '')},${sqlVal(r.diaChi)},${sqlVal(r.daiDien)},${sqlVal(r.tinhTrang)},${sqlVal(r.loaiHinh)},${sqlVal(r.ngayDk)},${sqlVal(r.nganhNghe)},${sqlVal(r.coQuanThue)},${sqlVal(r.email)},${sqlVal(r.phone)},${sqlVal(r.updatedAt || nowIso.slice(0, 10))})`,
        )
        .join(',\n');

      stream.write(
        `INSERT INTO businesses (mst,ten,dia_chi,dai_dien,tinh_trang,loai_hinh,ngay_dk,nganh_nghe,co_quan_thue,email,phone,updated_at) VALUES\n${valuesSql}\n` +
          `ON CONFLICT(mst) DO UPDATE SET\n` +
          `  ten = COALESCE(NULLIF(excluded.ten,''), businesses.ten),\n` +
          `  dia_chi = COALESCE(NULLIF(excluded.dia_chi,''), businesses.dia_chi),\n` +
          `  dai_dien = COALESCE(NULLIF(excluded.dai_dien,''), businesses.dai_dien),\n` +
          `  tinh_trang = COALESCE(NULLIF(excluded.tinh_trang,''), businesses.tinh_trang),\n` +
          `  loai_hinh = COALESCE(NULLIF(excluded.loai_hinh,''), businesses.loai_hinh),\n` +
          `  ngay_dk = COALESCE(NULLIF(excluded.ngay_dk,''), businesses.ngay_dk),\n` +
          `  nganh_nghe = COALESCE(NULLIF(excluded.nganh_nghe,''), businesses.nganh_nghe),\n` +
          `  co_quan_thue = COALESCE(NULLIF(excluded.co_quan_thue,''), businesses.co_quan_thue),\n` +
          `  email = COALESCE(NULLIF(excluded.email,''), businesses.email),\n` +
          `  phone = COALESCE(NULLIF(excluded.phone,''), businesses.phone),\n` +
          `  updated_at = COALESCE(NULLIF(excluded.updated_at,''), businesses.updated_at);\n`,
      );
    }

    await new Promise((resolve, reject) => {
      stream.end(() => resolve());
      stream.on('error', reject);
    });
    batchFiles.push({ fileName, count: slice.length });
  }

  // Tạo file cập nhật bộ đếm d1_meta (để Web App đọc stats chỉ tốn 4 rows read, không bao giờ quét toàn bảng)
  const metaPath = path.join(outDir, 'd1_update_meta.sql');
  const metaSql = [
    '-- Cập nhật bộ đếm thống kê D1 (0 full-table scan khi mở Web App)',
    `INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('total_businesses', '${uniqueRecords.length}');`,
    `INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('with_phone', '${withPhone}');`,
    `INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('with_email', '${withEmail}');`,
    `INSERT OR REPLACE INTO d1_meta (k, v) VALUES ('last_imported_at', '${nowIso}');`,
    '',
  ].join('\n');
  await fs.promises.writeFile(metaPath, metaSql, 'utf8');

  console.log('\n=== HOÀN TẤT CHUYỂN ĐỔI & KHỬ TRÙNG LẶP MST ===');
  console.log(`- Tổng dòng đọc từ file gốc : ${stats.totalInput.toLocaleString('vi-VN')}`);
  console.log(`- Dòng trùng MST đã gộp     : ${stats.duplicatesMerged.toLocaleString('vi-VN')}`);
  console.log(`- Dòng sai/thiếu MST đã bỏ  : ${stats.invalidMst.toLocaleString('vi-VN')}`);
  console.log(`- Tổng MST duy nhất xuất ra : ${uniqueRecords.length.toLocaleString('vi-VN')}`);
  console.log(`  + Có Số điện thoại        : ${withPhone.toLocaleString('vi-VN')}`);
  console.log(`  + Có Email                : ${withEmail.toLocaleString('vi-VN')}`);
  console.log(`- Thư mục đầu ra            : ${outDir}`);
  console.log(`- Số gói SQL (${args.batchRows.toLocaleString('vi-VN')} dòng/gói): ${batchFiles.length}`);
  console.log('\nHướng dẫn nạp lên Cloudflare D1 (giữ gói MIỄN PHÍ 100.000 dòng ghi/ngày):');
  console.log('  Bước 1 (chạy 1 lần): npx wrangler d1 execute tracuumst-db --remote --file=cloudflare-worker/d1-schema.sql');
  console.log('  Bước 2 (chạy mỗi ngày 1 gói 90.000 dòng để luôn ở gói 0 VNĐ):');
  for (const bf of batchFiles) {
    console.log(`    npx wrangler d1 execute tracuumst-db --remote --file=${path.join(args.outDir, bf.fileName)}   # (${bf.count.toLocaleString('vi-VN')} MST)`);
  }
  console.log(`  Bước 3 (sau khi nạp xong): npx wrangler d1 execute tracuumst-db --remote --file=${path.join(args.outDir, 'd1_update_meta.sql')}`);
}

main().catch((err) => {
  console.error('Lỗi:', err instanceof Error ? err.message : err);
  process.exit(1);
});
