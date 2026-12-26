/**
 * Bộ xác định Cơ quan thuế quản lý theo mô hình "Thuế cơ sở"
 * căn cứ Quyết định 1378/QĐ-CT ngày 30/06/2025 của Cục trưởng Cục Thuế (hiệu lực từ 01/07/2025)
 * và Nghị quyết 202/2025/QH15 về sắp xếp 34 đơn vị hành chính cấp tỉnh.
 */

function stripAccents(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function normalizeKey(str: string): string {
  return stripAccents(str)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/^(phuong|p\.?|xa|x\.?|thi tran|tt\.?|dac khu|quan|q\.?|huyen|h\.?|thi xa|tx\.?|thanh pho|tp\.?)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 2 chữ số đầu của MST 10/13 số -> 34 tỉnh/thành phố mới (sau sáp nhập theo NQ 202/2025/QH15).
 */
const MST_PROVINCE_2025: Record<string, string> = {
  '01': 'TP Hà Nội',
  '02': 'TP Hải Phòng',
  '03': 'TP Hồ Chí Minh',
  '04': 'TP Đà Nẵng',
  '05': 'TP Hà Nội', // Hà Tây cũ
  '06': 'Tỉnh Ninh Bình', // Nam Định -> Ninh Bình
  '07': 'Tỉnh Ninh Bình', // Hà Nam -> Ninh Bình
  '08': 'TP Hải Phòng', // Hải Dương -> Hải Phòng
  '09': 'Tỉnh Hưng Yên',
  '10': 'Tỉnh Hưng Yên', // Thái Bình -> Hưng Yên
  '11': 'Tỉnh Tây Ninh', // Long An -> Tây Ninh
  '12': 'Tỉnh Đồng Tháp', // Tiền Giang -> Đồng Tháp
  '13': 'Tỉnh Vĩnh Long', // Bến Tre -> Vĩnh Long
  '14': 'Tỉnh Đồng Tháp',
  '15': 'Tỉnh Vĩnh Long',
  '16': 'Tỉnh An Giang',
  '17': 'Tỉnh An Giang', // Kiên Giang -> An Giang
  '18': 'TP Cần Thơ',
  '19': 'TP Cần Thơ', // Hậu Giang -> Cần Thơ
  '20': 'Tỉnh Cà Mau', // Bạc Liêu -> Cà Mau
  '21': 'Tỉnh Vĩnh Long', // Trà Vinh -> Vĩnh Long
  '22': 'TP Cần Thơ', // Sóc Trăng -> Cần Thơ
  '23': 'Tỉnh Bắc Ninh',
  '24': 'Tỉnh Bắc Ninh', // Bắc Giang -> Bắc Ninh
  '25': 'Tỉnh Phú Thọ', // Vĩnh Phúc -> Phú Thọ
  '26': 'Tỉnh Phú Thọ',
  '27': 'Tỉnh Ninh Bình',
  '28': 'Tỉnh Thanh Hóa',
  '29': 'Tỉnh Nghệ An',
  '30': 'Tỉnh Hà Tĩnh',
  '31': 'Tỉnh Quảng Trị', // Quảng Bình -> Quảng Trị
  '32': 'Tỉnh Quảng Trị',
  '33': 'TP Huế',
  '34': 'Tỉnh Lâm Đồng', // Bình Thuận -> Lâm Đồng
  '35': 'TP Hồ Chí Minh', // Bà Rịa - Vũng Tàu -> TP Hồ Chí Minh
  '36': 'Tỉnh Đồng Nai',
  '37': 'TP Hồ Chí Minh', // Bình Dương -> TP Hồ Chí Minh
  '38': 'Tỉnh Đồng Nai', // Bình Phước -> Đồng Nai
  '39': 'Tỉnh Tây Ninh',
  '40': 'TP Đà Nẵng', // Quảng Nam -> TP Đà Nẵng
  '41': 'Tỉnh Gia Lai', // Bình Định -> Gia Lai
  '42': 'Tỉnh Khánh Hòa',
  '43': 'Tỉnh Quảng Ngãi',
  '44': 'Tỉnh Đắk Lắk', // Phú Yên -> Đắk Lắk
  '45': 'Tỉnh Khánh Hòa', // Ninh Thuận -> Khánh Hòa
  '46': 'Tỉnh Thái Nguyên',
  '47': 'Tỉnh Thái Nguyên', // Bắc Kạn -> Thái Nguyên
  '48': 'Tỉnh Cao Bằng',
  '49': 'Tỉnh Lạng Sơn',
  '50': 'Tỉnh Tuyên Quang',
  '51': 'Tỉnh Tuyên Quang', // Hà Giang -> Tuyên Quang
  '52': 'Tỉnh Lào Cai', // Yên Bái -> Lào Cai
  '53': 'Tỉnh Lào Cai',
  '54': 'Tỉnh Phú Thọ', // Hòa Bình -> Phú Thọ
  '55': 'Tỉnh Sơn La',
  '56': 'Tỉnh Điện Biên',
  '57': 'Tỉnh Quảng Ninh',
  '58': 'Tỉnh Lâm Đồng',
  '59': 'Tỉnh Gia Lai',
  '60': 'Tỉnh Đắk Lắk',
  '61': 'Tỉnh Quảng Ngãi', // Kon Tum -> Quảng Ngãi
  '62': 'Tỉnh Lai Châu',
  '63': 'Tỉnh Lâm Đồng', // Đắk Nông -> Lâm Đồng
  '64': 'Tỉnh Cà Mau',
};

/**
 * Nhận diện tỉnh/thành phố (bao gồm cả tên 63 tỉnh cũ) và quy đổi thẳng sang 34 tỉnh/TP mới năm 2025.
 */
const PROVINCE_TO_2025: Array<[RegExp, string]> = [
  [/\b(?:tp\.?\s*|thanh pho\s*)?(?:ho chi minh|hcm)\b/i, 'TP Hồ Chí Minh'],
  [/\bbinh duong\b/i, 'TP Hồ Chí Minh'],
  [/\bba ria\s*-?\s*vung tau\b/i, 'TP Hồ Chí Minh'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?ha noi\b/i, 'TP Hà Nội'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?da nang\b/i, 'TP Đà Nẵng'],
  [/\bquang nam\b/i, 'TP Đà Nẵng'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?hai phong\b/i, 'TP Hải Phòng'],
  [/\bhai duong\b/i, 'TP Hải Phòng'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?can tho\b/i, 'TP Cần Thơ'],
  [/\bhau giang\b/i, 'TP Cần Thơ'],
  [/\bsoc trang\b/i, 'TP Cần Thơ'],
  [/\b(?:thua thien\s*-?\s*hue|(?:tp\.?\s*|thanh pho\s*)?hue)\b/i, 'TP Huế'],
  [/\bdong nai\b/i, 'Tỉnh Đồng Nai'],
  [/\bbinh phuoc\b/i, 'Tỉnh Đồng Nai'],
  [/\btay ninh\b/i, 'Tỉnh Tây Ninh'],
  [/\blong an\b/i, 'Tỉnh Tây Ninh'],
  [/\bbac ninh\b/i, 'Tỉnh Bắc Ninh'],
  [/\bbac giang\b/i, 'Tỉnh Bắc Ninh'],
  [/\bhung yen\b/i, 'Tỉnh Hưng Yên'],
  [/\bthai binh\b/i, 'Tỉnh Hưng Yên'],
  [/\bninh binh\b/i, 'Tỉnh Ninh Bình'],
  [/\bnam dinh\b/i, 'Tỉnh Ninh Bình'],
  [/\bha nam\b/i, 'Tỉnh Ninh Bình'],
  [/\bphu tho\b/i, 'Tỉnh Phú Thọ'],
  [/\bvinh phuc\b/i, 'Tỉnh Phú Thọ'],
  [/\bhoa binh\b/i, 'Tỉnh Phú Thọ'],
  [/\bthai nguyen\b/i, 'Tỉnh Thái Nguyên'],
  [/\bbac kan\b/i, 'Tỉnh Thái Nguyên'],
  [/\btuyen quang\b/i, 'Tỉnh Tuyên Quang'],
  [/\bha giang\b/i, 'Tỉnh Tuyên Quang'],
  [/\blao cai\b/i, 'Tỉnh Lào Cai'],
  [/\byen bai\b/i, 'Tỉnh Lào Cai'],
  [/\bquang tri\b/i, 'Tỉnh Quảng Trị'],
  [/\bquang binh\b/i, 'Tỉnh Quảng Trị'],
  [/\bquang ngai\b/i, 'Tỉnh Quảng Ngãi'],
  [/\bkon tum\b/i, 'Tỉnh Quảng Ngãi'],
  [/\bgia lai\b/i, 'Tỉnh Gia Lai'],
  [/\bbinh dinh\b/i, 'Tỉnh Gia Lai'],
  [/\bdak lak\b/i, 'Tỉnh Đắk Lắk'],
  [/\bphu yen\b/i, 'Tỉnh Đắk Lắk'],
  [/\bkhanh hoa\b/i, 'Tỉnh Khánh Hòa'],
  [/\bninh thuan\b/i, 'Tỉnh Khánh Hòa'],
  [/\blam dong\b/i, 'Tỉnh Lâm Đồng'],
  [/\bdak nong\b/i, 'Tỉnh Lâm Đồng'],
  [/\bbinh thuan\b/i, 'Tỉnh Lâm Đồng'],
  [/\bdong thap\b/i, 'Tỉnh Đồng Tháp'],
  [/\btien giang\b/i, 'Tỉnh Đồng Tháp'],
  [/\bvinh long\b/i, 'Tỉnh Vĩnh Long'],
  [/\bben tre\b/i, 'Tỉnh Vĩnh Long'],
  [/\btra vinh\b/i, 'Tỉnh Vĩnh Long'],
  [/\ban giang\b/i, 'Tỉnh An Giang'],
  [/\bkien giang\b/i, 'Tỉnh An Giang'],
  [/\bca mau\b/i, 'Tỉnh Cà Mau'],
  [/\bbac lieu\b/i, 'Tỉnh Cà Mau'],
  [/\bquang ninh\b/i, 'Tỉnh Quảng Ninh'],
  [/\bthanh hoa\b/i, 'Tỉnh Thanh Hóa'],
  [/\bnghe an\b/i, 'Tỉnh Nghệ An'],
  [/\bha tinh\b/i, 'Tỉnh Hà Tĩnh'],
  [/\bcao bang\b/i, 'Tỉnh Cao Bằng'],
  [/\blang son\b/i, 'Tỉnh Lạng Sơn'],
  [/\bson la\b/i, 'Tỉnh Sơn La'],
  [/\bdien bien\b/i, 'Tỉnh Điện Biên'],
  [/\blai chau\b/i, 'Tỉnh Lai Châu'],
];

/* ============================================================================
 * 29 THUẾ CƠ SỞ THÀNH PHỐ HỒ CHÍ MINH (QUYẾT ĐỊNH 1378/QĐ-CT — HIỆU LỰC 01/07/2025)
 * Bao gồm địa bàn 168 phường/xã/đặc khu mới & quận/huyện/TP cũ (HCM + Bình Dương + BR-VT)
 * ========================================================================== */

const HCMC_UNIT_RULES: Array<{ unit: number; districts: string[]; wards: string[] }> = [
  {
    unit: 1,
    districts: ['1', 'quan 1'],
    wards: ['tan dinh', 'ben thanh', 'sai gon', 'cau ong lanh', 'da kao', 'ben nghe', 'nguyen thai binh', 'pham ngu lao', 'cau kho', 'co giang', 'nguyen cu trinh'],
  },
  {
    unit: 2,
    districts: ['thu duc', '2', 'quan 2', '9', 'quan 9'],
    wards: [
      'hiep binh', 'tam binh', 'thu duc', 'linh xuan', 'long binh', 'tang nhon phu',
      'phuoc long', 'long phuoc', 'long truong', 'an khanh', 'binh trung', 'cat lai',
      'thao dien', 'an phu', 'truong tho', 'linh chieu', 'linh tay', 'linh dong',
      'linh trung', 'binh tho', 'hiep binh chanh', 'hiep binh phuoc', 'tam phu', 'hiep phu',
      'tan phu', 'phu huu', 'phuoc binh', 'truong thanh', 'long thanh my', 'thanh my loi',
    ],
  },
  {
    unit: 3,
    districts: ['3', 'quan 3'],
    wards: ['ban co', 'xuan hoa', 'nhieu loc', 'vo thi sau'],
  },
  {
    unit: 4,
    districts: ['4', 'quan 4'],
    wards: ['vinh hoi', 'khanh hoi', 'xom chieu'],
  },
  {
    unit: 5,
    districts: ['5', 'quan 5'],
    wards: ['cho quan', 'an dong', 'cho lon'],
  },
  {
    unit: 6,
    districts: ['6', 'quan 6'],
    wards: ['binh tien', 'binh tay', 'binh phu', 'phu lam'],
  },
  {
    unit: 7,
    districts: ['7', 'quan 7', 'nha be'],
    wards: [
      'tan my', 'tan hung', 'tan thuan', 'phu thuan', 'nha be', 'hiep phuoc',
      'tan phong', 'tan phu', 'tan quy', 'tan kieng', 'tan thuan dong', 'tan thuan tay',
      'binh thuan', 'phu my', 'phuoc kien', 'phuoc loc', 'nhon duc', 'long thoi',
    ],
  },
  {
    unit: 8,
    districts: ['8', 'quan 8'],
    wards: ['chanh hung', 'binh dong', 'phu dinh', 'rach ong', 'hung phu', 'xom cui'],
  },
  {
    unit: 9,
    districts: ['binh tan'],
    wards: [
      'binh tan', 'binh hung hoa', 'binh tri dong', 'an lac', 'tan tao',
      'binh hung hoa a', 'binh hung hoa b', 'binh tri dong a', 'binh tri dong b',
      'an lac a', 'tan tao a',
    ],
  },
  {
    unit: 10,
    districts: ['10', 'quan 10'],
    wards: ['vuon lai', 'dien hong', 'hoa hung'],
  },
  {
    unit: 11,
    districts: ['11', 'quan 11'],
    wards: ['hoa binh', 'phu tho', 'binh thoi', 'minh phung'],
  },
  {
    unit: 12,
    districts: ['12', 'quan 12', 'hoc mon'],
    wards: [
      'dong hung thuan', 'trung my tay', 'tan thoi hiep', 'thoi an', 'an phu dong',
      'hoc mon', 'ba diem', 'xuan thoi son', 'dong thanh',
      'thanh xuan', 'thanh loc', 'hiep thanh', 'tan chanh hiep', 'tan hung thuan', 'tan thoi nhat',
      'xuan thoi thuong', 'xuan thoi dong', 'thoi tam thon', 'tan hiep', 'tan xuan', 'nhi binh',
    ],
  },
  {
    unit: 13,
    districts: ['phu nhuan'],
    wards: ['duc nhuan', 'cau kieu', 'phu nhuan'],
  },
  {
    unit: 14,
    districts: ['binh thanh'],
    wards: ['gia dinh', 'binh thanh', 'binh loi trung', 'thanh my tay', 'binh quoi'],
  },
  {
    unit: 15,
    districts: ['go vap'],
    wards: ['hanh thong', 'an nhon', 'go vap', 'thong tay hoi', 'an hoi tay', 'an hoi dong'],
  },
  {
    unit: 16,
    districts: ['tan binh'],
    wards: ['tan son hoa', 'tan son nhat', 'tan hoa', 'bay hien', 'tan binh', 'tan son'],
  },
  {
    unit: 17,
    districts: ['tan phu'],
    wards: [
      'tay thanh', 'tan son nhi', 'phu tho hoa', 'phu thanh', 'tan phu',
      'son ky', 'tan quy', 'tan thanh', 'hoa thanh', 'hiep tan', 'phu trung',
    ],
  },
  {
    unit: 18,
    districts: ['binh chanh'],
    wards: [
      'vinh loc', 'tan vinh loc', 'binh loi', 'tan nhut', 'binh chanh', 'hung long', 'binh hung',
      'vinh loc a', 'vinh loc b', 'tan tuc', 'pham van hai', 'le minh xuan', 'phong phu', 'an phu tay', 'da phuoc', 'quy duc', 'tan kien',
    ],
  },
  {
    unit: 19,
    districts: ['cu chi'],
    wards: [
      'an nhon tay', 'thai my', 'nhuan duc', 'tan an hoi', 'cu chi', 'phu hoa dong', 'binh my',
      'tan phu trung', 'tan thong hoi', 'phuoc vinh an', 'trung an', 'hoa phu', 'trung lap ha', 'trung lap thuong',
    ],
  },
  {
    unit: 20,
    districts: ['can gio'],
    wards: ['binh khanh', 'can gio', 'an thoi dong', 'thanh an', 'can thanh', 'long hoa', 'ly nhon', 'tam thon hiep'],
  },
  {
    unit: 21,
    districts: ['ba ria', 'long dat', 'long dien', 'dat do'],
    wards: ['ba ria', 'long huong', 'tam long', 'dat do', 'long hai', 'long dien', 'phuoc hai', 'phuoc hung', 'phuoc tinh'],
  },
  {
    unit: 22,
    districts: ['phu my', 'tan thanh'],
    wards: ['phu my', 'tan thanh', 'tan phuoc', 'tan hai', 'chau pha', 'my xuan', 'hac dich', 'phuoc hoa'],
  },
  {
    unit: 23,
    districts: ['xuyen moc', 'chau duc'],
    wards: [
      'hoa hiep', 'binh chau', 'ho tram', 'xuyen moc', 'hoa hoi', 'bau lam',
      'ngai giao', 'binh gia', 'kim long', 'chau duc', 'xuan son', 'nghia thanh', 'phuoc buu',
    ],
  },
  {
    unit: 24,
    districts: ['vung tau', 'con dao'],
    wards: ['vung tau', 'tam thang', 'rach dua', 'phuoc thang', 'long son', 'con dao', 'thang tam', 'thang nhat', 'thang nhi', 'nguyen an ninh'],
  },
  {
    unit: 25,
    districts: ['thu dau mot'],
    wards: ['binh duong', 'chanh hiep', 'thu dau mot', 'phu loi', 'phu cuong', 'hiep thanh', 'chanh nghia', 'phu hoa', 'phu tho', 'phu my', 'dinh hoa', 'hoa phu', 'tuong binh hiep'],
  },
  {
    unit: 26,
    districts: ['di an'],
    wards: ['dong hoa', 'di an', 'tan dong hiep', 'an binh', 'binh an', 'binh thang', 'tan binh'],
  },
  {
    unit: 27,
    districts: ['thuan an'],
    wards: ['thuan an', 'thuan giao', 'binh hoa', 'lai thieu', 'an phu', 'vinh phu', 'binh nham', 'hung dinh', 'an thanh'],
  },
  {
    unit: 28,
    districts: ['tan uyen', 'bac tan uyen', 'phu giao'],
    wards: [
      'vinh tan', 'binh chuan', 'tan uyen', 'tan hiep', 'tan khanh',
      'bac tan uyen', 'thuong tan', 'an long', 'phuoc thanh', 'phuoc hoa', 'phu giao',
      'uyen hung', 'thai hoa', 'tan phuoc khanh', 'khanh binh', 'hoi nghia', 'phu chanh',
    ],
  },
  {
    unit: 29,
    districts: ['ben cat', 'bau bang', 'dau tieng'],
    wards: [
      'thoi hoa', 'phu an', 'tay nam', 'long nguyen', 'ben cat', 'chanh phu hoa', 'hoa loi',
      'tru van tho', 'bau bang', 'minh thanh', 'long hoa', 'dau tieng', 'thanh an', 'my phuoc', 'tan dinh',
    ],
  },
];

/* ============================================================================
 * 25 THUẾ CƠ SỞ THÀNH PHỐ HÀ NỘI (QUYẾT ĐỊNH 1378/QĐ-CT — HIỆU LỰC 01/07/2025)
 * ========================================================================== */

const HANOI_UNIT_RULES: Array<{ unit: number; districts: string[]; wards: string[] }> = [
  {
    unit: 1,
    districts: ['hoan kiem'],
    wards: ['hoan kiem', 'cua nam', 'ly thai to', 'trang tien', 'hang bai', 'hang trong', 'hang dao', 'hang bac', 'phan chu trinh', 'tran hung dao', 'dong xuan'],
  },
  {
    unit: 2,
    districts: ['ba dinh'],
    wards: ['ba dinh', 'ngoc ha', 'giang vo', 'dien bien', 'doi can', 'kim ma', 'lieu giai', 'cong vi', 'thanh cong', 'truc bach', 'quan thanh', 'ngoc khanh'],
  },
  {
    unit: 3,
    districts: ['hai ba trung'],
    wards: ['hai ba trung', 'bach mai', 'vinh tuy', 'le dai hanh', 'pho hue', 'bach khoa', 'minh khai', 'thanh nhan', 'truong dinh', 'dong nhan', 'pham dinh ho'],
  },
  {
    unit: 4,
    districts: ['dong da'],
    wards: ['dong da', 'kim lien', 'van mieu - quoc tu giam', 'van mieu', 'lang', 'o cho dua', 'lang ha', 'lang thuong', 'trung liet', 'phuong mai', 'kham thien', 'nam dong', 'quang trung', 'thinh quang', 'trung tu'],
  },
  {
    unit: 5,
    districts: ['cau giay'],
    wards: ['cau giay', 'nghia do', 'yen hoa', 'dich vong', 'dich vong hau', 'mai dich', 'nghia tan', 'quan hoa', 'trung hoa'],
  },
  {
    unit: 6,
    districts: ['thanh xuan'],
    wards: ['thanh xuan', 'khuong dinh', 'phuong liet', 'nhan chinh', 'thanh xuan trung', 'thanh xuan bac', 'thanh xuan nam', 'khuong mai', 'khuong trung', 'thuong dinh', 'ha dinh'],
  },
  {
    unit: 7,
    districts: ['tay ho'],
    wards: ['tay ho', 'phu thuong', 'hong ha', 'quang an', 'nhat tan', 'tu lien', 'xuan la', 'buoi', 'thuy khue', 'yen phu'],
  },
  {
    unit: 8,
    districts: ['nam tu liem'],
    wards: ['tu liem', 'xuan phuong', 'tay mo', 'dai mo', 'my dinh 1', 'my dinh 2', 'me tri', 'phu do', 'cau dien', 'trung van', 'phuong canh'],
  },
  {
    unit: 9,
    districts: ['bac tu liem'],
    wards: ['tay tuu', 'phu dien', 'xuan dinh', 'dong ngac', 'thuong cat', 'co nhue 1', 'co nhue 2', 'duc thang', 'minh khai', 'xuan tao', 'thuy phuong', 'lien mac', 'phuc dien'],
  },
  {
    unit: 10,
    districts: ['dong anh'],
    wards: ['thuy lam', 'dong anh', 'phuc thinh', 'thien loc', 'vinh thanh'],
  },
  {
    unit: 11,
    districts: ['long bien'],
    wards: ['long bien', 'bo de', 'viet hung', 'phuc loi', 'ngoc lam', 'ngoc thuy', 'gia thuy', 'sai dong', 'thach ban', 'duc giang', 'giang bien', 'phuc dong', 'cu khoi'],
  },
  {
    unit: 12,
    districts: ['gia lam'],
    wards: ['gia lam', 'thuan an', 'bat trang', 'phu dong', 'trau quy', 'yen vien', 'da ton', 'duong xa'],
  },
  {
    unit: 13,
    districts: ['hoang mai'],
    wards: ['linh nam', 'hoang mai', 'vinh hung', 'tuong mai', 'dinh cong', 'hoang liet', 'yen so', 'dai kim', 'giap bat', 'mai dong', 'tan mai', 'thinh liet', 'tran phu'],
  },
  {
    unit: 14,
    districts: ['thanh tri'],
    wards: ['thanh tri', 'dai thanh', 'nam phu', 'ngoc hoi', 'thanh liet', 'van dien', 'tu hiep', 'tan trieu'],
  },
  {
    unit: 15,
    districts: ['ha dong'],
    wards: ['ha dong', 'duong noi', 'yen nghia', 'phu luong', 'kien hung', 'bien giang', 'dong mai', 'van quan', 'mo lao', 'la khe', 'van phuc', 'ha cau', 'quang trung', 'phu la', 'phu lam'],
  },
  {
    unit: 16,
    districts: ['son tay'],
    wards: ['son tay', 'tung thien', 'doai phuong'],
  },
  {
    unit: 17,
    districts: ['ba vi'],
    wards: ['minh chau', 'quang oai', 'vat lai', 'co do', 'bat bat', 'suoi hai', 'ba vi', 'yen bai'],
  },
  {
    unit: 18,
    districts: ['soc son', 'me linh'],
    wards: ['soc son', 'da phuc', 'noi bai', 'trung gia', 'kim anh', 'me linh', 'yen lang', 'tien thang', 'quang minh'],
  },
  {
    unit: 19,
    districts: ['thuong tin', 'phu xuyen'],
    wards: ['thuong tin', 'thuong phuc', 'chuong duong', 'hong van', 'phu xuyen', 'phuong duc', 'chuyen my', 'dai xuyen'],
  },
  {
    unit: 20,
    districts: ['ung hoa', 'my duc'],
    wards: ['van dinh', 'ung thien', 'hoa xa', 'my duc', 'hong son', 'phuc lam', 'huong son'],
  },
  {
    unit: 21,
    districts: ['chuong my', 'thanh oai'],
    wards: ['chuong my', 'thanh oai', 'binh minh', 'tam hung', 'dan hoa', 'phu nghia', 'xuan mai', 'tran phu', 'hoa binh', 'quang bi'],
  },
  {
    unit: 22,
    districts: ['thach that', 'quoc oai'],
    wards: ['thach that', 'ha bang', 'tay phuong', 'hoa lac', 'yen trung', 'quoc oai', 'hung thinh', 'kieu phu', 'phu cat'],
  },
  {
    unit: 23,
    districts: ['hoai duc'],
    wards: ['hoai duc', 'duong lieu', 'son dong', 'an khanh', 'tram troi', 'kim chung', 'van canh'],
  },
  {
    unit: 24,
    districts: ['dan phuong'],
    wards: ['dan phuong', 'lien ha', 'lien minh', 'phung'],
  },
  {
    unit: 25,
    districts: ['phuc tho'],
    wards: ['phuc loc', 'phuc tho', 'hat mon'],
  },
];

function findUnitNumber(
  rules: Array<{ unit: number; districts: string[]; wards: string[] }>,
  districtNorm: string,
  wardNorm: string,
  extraHints: string[],
): number | null {
  // Ưu tiên 1: Khớp chính xác quận/huyện/TP cũ (tránh trùng tên phường như Tân Phú, An Phú, Phú Mỹ)
  if (districtNorm) {
    for (const rule of rules) {
      if (rule.districts.includes(districtNorm)) {
        return rule.unit;
      }
    }
  }

  // Ưu tiên 2: Khớp tên phường/xã/đặc khu mới 2025
  if (wardNorm) {
    for (const rule of rules) {
      if (rule.wards.includes(wardNorm)) {
        return rule.unit;
      }
    }
  }

  // Ưu tiên 3: Quét các đoạn text bổ sung (tên Chi cục Thuế cũ hoặc đoạn địa chỉ chưa gán nhãn Phường/Quận)
  for (const hint of extraHints) {
    if (!hint) continue;
    for (const rule of rules) {
      if (rule.districts.includes(hint)) {
        return rule.unit;
      }
    }
  }
  for (const hint of extraHints) {
    if (!hint) continue;
    for (const rule of rules) {
      if (rule.wards.includes(hint)) {
        return rule.unit;
      }
    }
  }

  return null;
}

function cleanSegment(seg: string): string {
  return seg
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectProvince2025(text: string): string {
  const norm = stripAccents(text).toLowerCase();
  for (const [regex, canonical] of PROVINCE_TO_2025) {
    if (regex.test(norm)) {
      return canonical;
    }
  }
  return '';
}

/**
 * Xác định Cơ quan thuế quản lý theo mô hình Thuế cơ sở (Quyết định 1378/QĐ-CT — từ 01/07/2025):
 * 1. Nếu nguồn trả về đã theo chuẩn mới ("Thuế cơ sở ...", "Chi cục Thuế Doanh nghiệp lớn") -> giữ nguyên.
 * 2. Nếu địa chỉ / tên Chi cục Thuế cũ thuộc TP Hồ Chí Minh hoặc TP Hà Nội -> quy đổi chính xác sang
 *    "Thuế cơ sở 1..29 TP Hồ Chí Minh" hoặc "Thuế cơ sở 1..25 TP Hà Nội".
 * 3. Các tỉnh/thành phố khác -> chuẩn hóa theo 34 Thuế tỉnh/thành phố mới sau sáp nhập 2025.
 */
export function resolveTaxAuthority(
  mst?: string,
  address?: string,
  explicitCoQuanThue?: string,
): string {
  const explicit = String(explicitCoQuanThue || '').trim();
  const normExplicit = stripAccents(explicit).toLowerCase();

  // Giữ nguyên nếu đã là chuẩn mới Thuế cơ sở hoặc Thuế Doanh nghiệp lớn
  if (
    explicit &&
    (normExplicit.startsWith('thue co so ') ||
      normExplicit.includes('doanh nghiep lon'))
  ) {
    return explicit;
  }

  const rawAddress = String(address || '').trim();
  const segments = rawAddress
    .split(',')
    .map(cleanSegment)
    .filter((s) => s && !/^vi[eệ]t\s*nam$/i.test(s));

  let province = '';
  let districtRaw = '';
  let wardRaw = '';
  const extraHints: string[] = [];

  // Quét từ cuối địa chỉ lên để lấy Tỉnh/TP (quy đổi sang 34 tỉnh mới), Quận/Huyện cũ, Phường/Xã
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    const norm = stripAccents(seg).toLowerCase();

    if (!province) {
      const p = detectProvince2025(seg);
      if (p) {
        province = p;
        // Nếu đoạn này là Bình Dương / Bà Rịa - Vũng Tàu thì vẫn có thể tiếp tục lấy quận/TP ở đoạn trước
        continue;
      }
    }

    if (
      !districtRaw &&
      /^(quan|q\.|huyen|h\.|thi xa|tx\.|thanh pho|tp\.?)\s+/i.test(norm)
    ) {
      districtRaw = seg
        .replace(/^q\.\s*/i, 'Quận ')
        .replace(/^h\.\s*/i, 'Huyện ')
        .replace(/^tx\.\s*/i, 'Thị xã ')
        .replace(/^tp\.?\s*/i, 'TP ');
      continue;
    }

    if (
      !wardRaw &&
      /^(phuong|p\.|xa|x\.|thi tran|tt\.|dac khu)\s+/i.test(norm)
    ) {
      wardRaw = seg
        .replace(/^p\.\s*/i, 'Phường ')
        .replace(/^x\.\s*/i, 'Xã ')
        .replace(/^tt\.\s*/i, 'Thị trấn ');
      continue;
    }

    // Lưu gợi ý phụ (VD: "Thủ Dầu Một", "Bình Thạnh" khi không ghi tiền tố Quận/TP)
    const cleanHint = normalizeKey(seg);
    if (cleanHint && cleanHint.length <= 32) {
      extraHints.push(cleanHint);
    }
  }

  // Khai thác thêm thông tin từ explicitCoQuanThue kiểu cũ (VD: "Chi cục Thuế Quận Bình Thạnh")
  if (explicit && explicit !== '-' && explicit !== '--') {
    if (!province) {
      province = detectProvince2025(explicit);
    }
    const oldSubMatch = normExplicit.match(
      /(?:chi cuc thue|doi thue(?:\s+lien huyen)?|cuc thue)\s+(?:khu vuc\s+)?(.+)/i,
    );
    if (oldSubMatch && oldSubMatch[1]) {
      const cleanedOld = normalizeKey(oldSubMatch[1].split('-')[0] || '');
      if (cleanedOld) {
        extraHints.unshift(cleanedOld);
      }
    }
  }

  // Dự phòng Tỉnh/TP mới theo 2 chữ số đầu của MST doanh nghiệp (10 hoặc 13 chữ số)
  const digits = String(mst || '').replace(/\D/g, '');
  if (!province && (digits.length === 10 || digits.length === 13)) {
    province = MST_PROVINCE_2025[digits.slice(0, 2)] || '';
  }

  const districtNorm = districtRaw ? normalizeKey(districtRaw) : '';
  const wardNorm = wardRaw ? normalizeKey(wardRaw) : '';

  // 1. Tra chính xác 29 Thuế cơ sở TP Hồ Chí Minh (QĐ 1378/QĐ-CT)
  if (province === 'TP Hồ Chí Minh') {
    const unit = findUnitNumber(HCMC_UNIT_RULES, districtNorm, wardNorm, extraHints);
    if (unit) {
      return `Thuế cơ sở ${unit} TP Hồ Chí Minh`;
    }
  }

  // 2. Tra chính xác 25 Thuế cơ sở TP Hà Nội (QĐ 1378/QĐ-CT)
  if (province === 'TP Hà Nội') {
    const unit = findUnitNumber(HANOI_UNIT_RULES, districtNorm, wardNorm, extraHints);
    if (unit) {
      return `Thuế cơ sở ${unit} TP Hà Nội`;
    }
  }

  // 3. Các tỉnh/thành phố khác: chuẩn hóa theo mô hình Thuế cơ sở + Thuế tỉnh/TP mới (34 tỉnh/TP)
  if (districtRaw && province) {
    return `Thuế cơ sở khu vực ${districtRaw} - ${province}`;
  }
  if (wardRaw && province) {
    return `Thuế cơ sở (${wardRaw}) - ${province}`;
  }
  if (province) {
    return `Thuế ${province}`;
  }
  if (explicit && explicit !== '-' && explicit !== '--') {
    return explicit.replace(/^Chi cục Thuế\s+/i, 'Thuế cơ sở khu vực ');
  }

  return '';
}
