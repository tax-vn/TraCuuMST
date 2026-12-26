/**
 * Bảng mã tỉnh/thành phố theo 2 chữ số đầu của Mã số thuế doanh nghiệp (Thông tư 105/2020/TT-BTC).
 */
const MST_PROVINCE_PREFIX: Record<string, string> = {
  '01': 'TP Hà Nội',
  '02': 'TP Hải Phòng',
  '03': 'TP Hồ Chí Minh',
  '04': 'TP Đà Nẵng',
  '05': 'Tỉnh Hà Tây (TP Hà Nội)',
  '06': 'Tỉnh Nam Định',
  '07': 'Tỉnh Hà Nam',
  '08': 'Tỉnh Hải Dương',
  '09': 'Tỉnh Hưng Yên',
  '10': 'Tỉnh Thái Bình',
  '11': 'Tỉnh Long An',
  '12': 'Tỉnh Tiền Giang',
  '13': 'Tỉnh Bến Tre',
  '14': 'Tỉnh Đồng Tháp',
  '15': 'Tỉnh Vĩnh Long',
  '16': 'Tỉnh An Giang',
  '17': 'Tỉnh Kiên Giang',
  '18': 'TP Cần Thơ',
  '19': 'Tỉnh Hậu Giang',
  '20': 'Tỉnh Bạc Liêu',
  '21': 'Tỉnh Trà Vinh',
  '22': 'Tỉnh Sóc Trăng',
  '23': 'Tỉnh Bắc Ninh',
  '24': 'Tỉnh Bắc Giang',
  '25': 'Tỉnh Vĩnh Phúc',
  '26': 'Tỉnh Phú Thọ',
  '27': 'Tỉnh Ninh Bình',
  '28': 'Tỉnh Thanh Hóa',
  '29': 'Tỉnh Nghệ An',
  '30': 'Tỉnh Hà Tĩnh',
  '31': 'Tỉnh Quảng Bình',
  '32': 'Tỉnh Quảng Trị',
  '33': 'TP Huế',
  '34': 'Tỉnh Bình Thuận',
  '35': 'Tỉnh Bà Rịa - Vũng Tàu',
  '36': 'Tỉnh Đồng Nai',
  '37': 'Tỉnh Bình Dương',
  '38': 'Tỉnh Bình Phước',
  '39': 'Tỉnh Tây Ninh',
  '40': 'Tỉnh Quảng Nam',
  '41': 'Tỉnh Bình Định',
  '42': 'Tỉnh Khánh Hòa',
  '43': 'Tỉnh Quảng Ngãi',
  '44': 'Tỉnh Phú Yên',
  '45': 'Tỉnh Ninh Thuận',
  '46': 'Tỉnh Thái Nguyên',
  '47': 'Tỉnh Bắc Kạn',
  '48': 'Tỉnh Cao Bằng',
  '49': 'Tỉnh Lạng Sơn',
  '50': 'Tỉnh Tuyên Quang',
  '51': 'Tỉnh Hà Giang',
  '52': 'Tỉnh Yên Bái',
  '53': 'Tỉnh Lào Cai',
  '54': 'Tỉnh Hòa Bình',
  '55': 'Tỉnh Sơn La',
  '56': 'Tỉnh Điện Biên',
  '57': 'Tỉnh Quảng Ninh',
  '58': 'Tỉnh Lâm Đồng',
  '59': 'Tỉnh Gia Lai',
  '60': 'Tỉnh Đắk Lắk',
  '61': 'Tỉnh Kon Tum',
  '62': 'Tỉnh Lai Châu',
  '63': 'Tỉnh Đắk Nông',
  '64': 'Tỉnh Cà Mau',
};

const PROVINCE_ALIASES: Array<[RegExp, string]> = [
  [/\b(?:tp\.?\s*|thanh pho\s*)?(?:ho chi minh|hcm)\b/i, 'TP Hồ Chí Minh'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?ha noi\b/i, 'TP Hà Nội'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?da nang\b/i, 'TP Đà Nẵng'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?hai phong\b/i, 'TP Hải Phòng'],
  [/\b(?:tp\.?\s*|thanh pho\s*)?can tho\b/i, 'TP Cần Thơ'],
  [/\b(?:thua thien\s*-?\s*hue|(?:tp\.?\s*|thanh pho\s*)?hue)\b/i, 'TP Huế'],
  [/\bbinh duong\b/i, 'Tỉnh Bình Dương'],
  [/\bdong nai\b/i, 'Tỉnh Đồng Nai'],
  [/\bba ria\s*-?\s*vung tau\b/i, 'Tỉnh Bà Rịa - Vũng Tàu'],
  [/\blong an\b/i, 'Tỉnh Long An'],
  [/\bbac ninh\b/i, 'Tỉnh Bắc Ninh'],
  [/\bbac giang\b/i, 'Tỉnh Bắc Giang'],
  [/\bquang ninh\b/i, 'Tỉnh Quảng Ninh'],
  [/\bthanh hoa\b/i, 'Tỉnh Thanh Hóa'],
  [/\bnghe an\b/i, 'Tỉnh Nghệ An'],
  [/\bha tinh\b/i, 'Tỉnh Hà Tĩnh'],
  [/\bkhanh hoa\b/i, 'Tỉnh Khánh Hòa'],
  [/\blam dong\b/i, 'Tỉnh Lâm Đồng'],
  [/\bdak lak\b/i, 'Tỉnh Đắk Lắk'],
  [/\bgia lai\b/i, 'Tỉnh Gia Lai'],
  [/\bbinh dinh\b/i, 'Tỉnh Bình Định'],
  [/\bquang nam\b/i, 'Tỉnh Quảng Nam'],
  [/\bquang ngai\b/i, 'Tỉnh Quảng Ngãi'],
  [/\bphu yen\b/i, 'Tỉnh Phú Yên'],
  [/\bbinh thuan\b/i, 'Tỉnh Bình Thuận'],
  [/\bninh thuan\b/i, 'Tỉnh Ninh Thuận'],
  [/\btay ninh\b/i, 'Tỉnh Tây Ninh'],
  [/\bbinh phuoc\b/i, 'Tỉnh Bình Phước'],
  [/\btien giang\b/i, 'Tỉnh Tiền Giang'],
  [/\bben tre\b/i, 'Tỉnh Bến Tre'],
  [/\bvinh long\b/i, 'Tỉnh Vĩnh Long'],
  [/\bdong thap\b/i, 'Tỉnh Đồng Tháp'],
  [/\ban giang\b/i, 'Tỉnh An Giang'],
  [/\bkien giang\b/i, 'Tỉnh Kiên Giang'],
  [/\bhau giang\b/i, 'Tỉnh Hậu Giang'],
  [/\bsoc trang\b/i, 'Tỉnh Sóc Trăng'],
  [/\bbac lieu\b/i, 'Tỉnh Bạc Liêu'],
  [/\bca mau\b/i, 'Tỉnh Cà Mau'],
  [/\btra vinh\b/i, 'Tỉnh Trà Vinh'],
  [/\bhung yen\b/i, 'Tỉnh Hưng Yên'],
  [/\bhai duong\b/i, 'Tỉnh Hải Dương'],
  [/\bthai binh\b/i, 'Tỉnh Thái Bình'],
  [/\bnam dinh\b/i, 'Tỉnh Nam Định'],
  [/\bha nam\b/i, 'Tỉnh Hà Nam'],
  [/\bninh binh\b/i, 'Tỉnh Ninh Bình'],
  [/\bvinh phuc\b/i, 'Tỉnh Vĩnh Phúc'],
  [/\bphu tho\b/i, 'Tỉnh Phú Thọ'],
  [/\bthai nguyen\b/i, 'Tỉnh Thái Nguyên'],
  [/\bquang binh\b/i, 'Tỉnh Quảng Bình'],
  [/\bquang tri\b/i, 'Tỉnh Quảng Trị'],
  [/\bhoa binh\b/i, 'Tỉnh Hòa Bình'],
  [/\bson la\b/i, 'Tỉnh Sơn La'],
  [/\bdien bien\b/i, 'Tỉnh Điện Biên'],
  [/\blai chau\b/i, 'Tỉnh Lai Châu'],
  [/\blao cai\b/i, 'Tỉnh Lào Cai'],
  [/\byen bai\b/i, 'Tỉnh Yên Bái'],
  [/\bha giang\b/i, 'Tỉnh Hà Giang'],
  [/\btuyen quang\b/i, 'Tỉnh Tuyên Quang'],
  [/\bcao bang\b/i, 'Tỉnh Cao Bằng'],
  [/\bbac kan\b/i, 'Tỉnh Bắc Kạn'],
  [/\blang son\b/i, 'Tỉnh Lạng Sơn'],
  [/\bkon tum\b/i, 'Tỉnh Kon Tum'],
  [/\bdak nong\b/i, 'Tỉnh Đắk Nông'],
];

function stripAccents(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function cleanSegment(seg: string): string {
  return seg
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Xác định Cơ quan thuế quản lý hiển thị cho mỗi doanh nghiệp / hộ kinh doanh:
 * 1. Nếu nguồn GDT đã trả về `explicitCoQuanThue` -> ưu tiên giữ nguyên 100%.
 * 2. Nếu chưa có (từ VietQR / Esgoo) -> suy ra từ địa chỉ trụ sở (Quận/Huyện/Phường + Tỉnh/TP)
 *    hoặc 2 chữ số đầu của MST 10/13 số (mã địa bàn thuế theo Thông tư 105/2020/TT-BTC).
 */
export function resolveTaxAuthority(
  mst?: string,
  address?: string,
  explicitCoQuanThue?: string,
): string {
  const explicit = String(explicitCoQuanThue || '').trim();
  if (explicit && explicit !== '-' && explicit !== '--') {
    return explicit;
  }

  const rawAddress = String(address || '').trim();
  const segments = rawAddress
    .split(',')
    .map(cleanSegment)
    .filter((s) => s && !/^vi[eệ]t\s*nam$/i.test(s));

  let province = '';
  let district = '';
  let ward = '';

  // Quét từ cuối địa chỉ lên để lấy Tỉnh/TP, Quận/Huyện/Thị xã, Phường/Xã
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    const norm = stripAccents(seg).toLowerCase();

    if (!province) {
      for (const [regex, canonical] of PROVINCE_ALIASES) {
        if (regex.test(norm)) {
          province = canonical;
          break;
        }
      }
      if (province) continue;
    }

    if (
      !district &&
      /^(quan|q\.|huyen|h\.|thi xa|tx\.|thanh pho|tp\.)\s+/i.test(norm)
    ) {
      district = seg
        .replace(/^q\.\s*/i, 'Quận ')
        .replace(/^h\.\s*/i, 'Huyện ')
        .replace(/^tx\.\s*/i, 'Thị xã ')
        .replace(/^tp\.?\s*/i, 'TP ');
      continue;
    }

    if (
      !ward &&
      /^(phuong|p\.|xa|x\.|thi tran|tt\.)\s+/i.test(norm)
    ) {
      ward = seg
        .replace(/^p\.\s*/i, 'Phường ')
        .replace(/^x\.\s*/i, 'Xã ')
        .replace(/^tt\.\s*/i, 'Thị trấn ');
    }
  }

  // Dự phòng tỉnh/TP theo 2 chữ số đầu của MST doanh nghiệp (10 hoặc 13 chữ số)
  const digits = String(mst || '').replace(/\D/g, '');
  if (!province && (digits.length === 10 || digits.length === 13)) {
    const prefix = digits.slice(0, 2);
    province = MST_PROVINCE_PREFIX[prefix] || '';
  }

  if (district && province) {
    return `Chi cục Thuế ${district} - ${province}`;
  }
  if (ward && province) {
    return `Cục Thuế ${province} (${ward})`;
  }
  if (province) {
    return `Cục Thuế ${province}`;
  }
  if (district) {
    return `Chi cục Thuế ${district}`;
  }

  return '';
}
