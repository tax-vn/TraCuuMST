import type { TaxLookupResult } from '../types';

export interface SampleInputItem {
  mst: string;
  name: string;
  note: string;
}

/**
 * Bộ dữ liệu mẫu kế toán bao phủ đầy đủ các trường hợp biên:
 * - MST 10 số đang hoạt động
 * - MST chi nhánh 13 số
 * - MST bị Excel cắt mất số 0 đầu (9 số)
 * - MST rủi ro cao (Bỏ địa chỉ & Đã đóng MST)
 * - MST tạm ngừng kinh doanh
 * - MST chỉ có dữ liệu VietQR (Chưa xác thực thuế)
 * - MST bị lệch tên so với sổ sách gốc
 * - MST sai Checksum mod 11
 * - Số CCCD 12 số tra cứu cá nhân
 * - MST trùng lặp (khử trùng thông minh)
 * - MST hợp lệ cấu trúc nhưng không tìm thấy trên GDT
 */
export const SAMPLE_ACCOUNTING_INPUTS: SampleInputItem[] = [
  {
    mst: '0100109106',
    name: 'Công ty Cổ phần FPT',
    note: 'HĐ001245',
  },
  {
    mst: '0100109106-001',
    name: 'Chi nhánh Công ty Cổ phần FPT tại TP.HCM',
    note: 'HĐ001246',
  },
  {
    mst: '300588569', // Bị Excel cắt mất số 0 đầu -> gợi ý 0300588569 (Vinamilk)
    name: 'Công ty Cổ phần Sữa Việt Nam',
    note: 'HĐ001247 (Thiếu số 0)',
  },
  {
    mst: '0108912347',
    name: 'Công ty TNHH Thương mại Xây dựng Minh Khang',
    note: 'HĐ001248',
  },
  {
    mst: '0312456782',
    name: 'Công ty TNHH Vận tải & Giao nhận Hải Âu',
    note: 'HĐ001249',
  },
  {
    mst: '0304765434',
    name: 'Công ty TNHH Thiết bị Văn phòng Thành Đạt', // Cố tình lệch tên với sổ thuế
    note: 'HĐ001250',
  },
  {
    mst: '0315678906',
    name: 'Công ty Cổ phần Đầu tư Thương mại An Phú Thịnh',
    note: 'HĐ001251',
  },
  {
    mst: '0314223342',
    name: 'Công ty TNHH Giải pháp Công nghệ Nam Việt',
    note: 'HĐ001252',
  },
  {
    mst: '0100109109', // Sai Checksum mod 11 (chữ số cuối đúng phải là 6)
    name: 'Công ty TNHH Đầu tư Sao Mai (MST nhập sai)',
    note: 'HĐ001253',
  },
  {
    mst: '079092014568', // CCCD 12 số cá nhân
    name: 'Nguyễn Minh Quân (Hộ kinh doanh)',
    note: 'HĐ001254',
  },
  {
    mst: '0100109106', // Trùng lặp với dòng 1
    name: 'CTY CP FPT',
    note: 'HĐ001255 (Trùng MST)',
  },
  {
    mst: '0409988773', // Hợp lệ checksum nhưng không có trên GDT
    name: 'Công ty TNHH Dịch vụ Kỹ thuật Hưng Phát',
    note: 'HĐ001256',
  },
];

const nowIso = () => new Date().toISOString();

export const DEMO_TAX_DIRECTORY: Record<string, Omit<TaxLookupResult, 'fetchedAt'>> = {
  '0100109106': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0100109106',
    tenChinhThuc: 'CÔNG TY CỔ PHẦN FPT',
    tenQuocTe: 'FPT CORPORATION',
    tenVietTat: 'FPT CORP',
    diaChi: 'Số 10 phố Phạm Văn Bạch, Phường Dịch Vọng, Quận Cầu Giấy, Thành phố Hà Nội, Việt Nam',
    nguoiDaiDien: 'NGUYỄN VĂN KHOA',
    coQuanThue: 'Thuế cơ sở 5 TP Hà Nội',
    ngayDangKy: '13/09/1988',
    loaiHinh: 'Công ty Cổ phần',
    email: 'ketoan@fpt.com.vn',
    soDienThoai: '024 7300 7300',
    ngayThayDoiThongTin: '14/08/2025',
    tinhTrangGoc: 'NNT đang hoạt động (đã được cấp GCN ĐKT)',
    mucDoRuiRo: 'HOAT_DONG',
    captchaAttempts: 1,
    warning: '',
  },
  '0100109106-001': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0100109106-001',
    tenChinhThuc: 'CHI NHÁNH CÔNG TY CỔ PHẦN FPT TẠI THÀNH PHỐ HỒ CHÍ MINH',
    tenQuocTe: 'FPT CORPORATION - HO CHI MINH CITY BRANCH',
    tenVietTat: 'FPT HCM',
    diaChi: 'Lô T2, Đường D1, Khu Công Nghệ Cao, Phường Tân Phú, Thành phố Thủ Đức, Thành phố Hồ Chí Minh',
    nguoiDaiDien: 'HOÀNG VIỆT ANH',
    coQuanThue: 'Thuế cơ sở 2 TP Hồ Chí Minh',
    ngayDangKy: '18/05/1995',
    loaiHinh: 'Chi nhánh doanh nghiệp',
    email: 'hoadon.hcm@fpt.com.vn',
    soDienThoai: '028 7300 7300',
    ngayThayDoiThongTin: '03/04/2025',
    tinhTrangGoc: 'NNT đang hoạt động (đã được cấp GCN ĐKT)',
    mucDoRuiRo: 'HOAT_DONG',
    captchaAttempts: 1,
    warning: '',
  },
  '0300588569': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0300588569',
    tenChinhThuc: 'CÔNG TY CỔ PHẦN SỮA VIỆT NAM',
    tenQuocTe: 'VIETNAM DAIRY PRODUCTS JOINT STOCK COMPANY',
    tenVietTat: 'VINAMILK',
    diaChi: 'Số 10 đường Tân Trào, Phường Tân Phú, Quận 7, Thành phố Hồ Chí Minh, Việt Nam',
    nguoiDaiDien: 'MAI KIỀU LIÊN',
    coQuanThue: 'Thuế cơ sở 7 TP Hồ Chí Minh',
    ngayDangKy: '20/11/2003',
    loaiHinh: 'Công ty Cổ phần',
    email: 'vinamilk@vinamilk.com.vn',
    soDienThoai: '028 5415 5555',
    ngayThayDoiThongTin: '22/09/2025',
    tinhTrangGoc: 'NNT đang hoạt động (đã được cấp GCN ĐKT)',
    mucDoRuiRo: 'HOAT_DONG',
    captchaAttempts: 1,
    warning: '',
  },
  '0108912347': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0108912347',
    tenChinhThuc: 'CÔNG TY TNHH THƯƠNG MẠI XÂY DỰNG MINH KHANG',
    tenQuocTe: 'MINH KHANG CONSTRUCTION TRADING COMPANY LIMITED',
    tenVietTat: 'MINH KHANG CO.,LTD',
    diaChi: 'Số 48 ngõ 120 đường Trường Chinh, Phường Phương Mai, Quận Đống Đa, Thành phố Hà Nội',
    nguoiDaiDien: 'TRẦN QUỐC BẢO',
    coQuanThue: 'Thuế cơ sở 4 TP Hà Nội',
    ngayDangKy: '14/03/2019',
    loaiHinh: 'Công ty TNHH Hai thành viên trở lên',
    email: 'ketoan@minhkhangxd.vn',
    soDienThoai: '0904 512 889',
    ngayThayDoiThongTin: '19/11/2025',
    tinhTrangGoc: 'NNT không hoạt động tại địa chỉ đã đăng ký',
    mucDoRuiRo: 'RUI_RO_CAO',
    captchaAttempts: 2,
    warning: 'Cảnh báo rủi ro hóa đơn đầu vào: Doanh nghiệp đã bỏ địa chỉ kinh doanh theo thông báo cơ quan thuế.',
  },
  '0312456782': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0312456782',
    tenChinhThuc: 'CÔNG TY TNHH VẬN TẢI VÀ GIAO NHẬN HẢI ÂU',
    tenQuocTe: 'HAI AU LOGISTICS AND TRANSPORT COMPANY LIMITED',
    tenVietTat: 'HAI AU LOGISTICS',
    diaChi: 'Số 215/14 đường Nguyễn Xí, Phường 13, Quận Bình Thạnh, Thành phố Hồ Chí Minh',
    nguoiDaiDien: 'LÊ THỊ THU HƯƠNG',
    coQuanThue: 'Thuế cơ sở 14 TP Hồ Chí Minh',
    ngayDangKy: '21/07/2014',
    loaiHinh: 'Công ty TNHH Một thành viên',
    email: 'ops@haiaulogistics.vn',
    soDienThoai: '028 3511 4920',
    ngayThayDoiThongTin: '05/01/2026',
    tinhTrangGoc: 'NNT tạm ngừng kinh doanh có thời hạn (từ 01/01/2026 đến 31/12/2026)',
    mucDoRuiRo: 'TAM_NGUNG',
    captchaAttempts: 1,
    warning: 'Kiểm tra ngày lập hóa đơn: không được phát sinh hóa đơn trong giai đoạn tạm ngừng.',
  },
  '0304765434': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0304765434',
    tenChinhThuc: 'CÔNG TY TNHH SẢN XUẤT BAO BÌ NHỰA ĐẠI NAM PHÁT',
    tenQuocTe: 'DAI NAM PHAT PLASTIC PACKAGING MANUFACTURING CO., LTD',
    tenVietTat: 'DAI NAM PHAT',
    diaChi: 'Lô B4-2 Khu công nghiệp Tân Tạo, Phường Tân Tạo A, Quận Bình Tân, Thành phố Hồ Chí Minh',
    nguoiDaiDien: 'PHẠM VĂN HÙNG',
    coQuanThue: 'Thuế cơ sở 9 TP Hồ Chí Minh',
    ngayDangKy: '09/06/2008',
    loaiHinh: 'Công ty TNHH Hai thành viên trở lên',
    email: 'kt@dainamphatpack.vn',
    soDienThoai: '028 3750 8821',
    ngayThayDoiThongTin: '11/07/2025',
    tinhTrangGoc: 'NNT đang hoạt động (đã được cấp GCN ĐKT)',
    mucDoRuiRo: 'HOAT_DONG',
    captchaAttempts: 1,
    warning: '',
  },
  '0315678906': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0315678906',
    tenChinhThuc: 'CÔNG TY CỔ PHẦN ĐẦU TƯ THƯƠNG MẠI AN PHÚ THỊNH',
    tenQuocTe: 'AN PHU THINH INVESTMENT TRADING JSC',
    tenVietTat: 'AN PHU THINH',
    diaChi: 'Tầng 5, số 82 đường Võ Văn Tần, Phường Võ Thị Sáu, Quận 3, Thành phố Hồ Chí Minh',
    nguoiDaiDien: 'ĐỖ HOÀNG NAM',
    coQuanThue: 'Thuế cơ sở 3 TP Hồ Chí Minh',
    ngayDangKy: '15/04/2018',
    loaiHinh: 'Công ty Cổ phần',
    ngayThayDoiThongTin: '28/10/2025',
    tinhTrangGoc: 'NNT ngừng hoạt động và đã hoàn thành thủ tục chấm dứt hiệu lực MST (đã đóng MST)',
    mucDoRuiRo: 'RUI_RO_CAO',
    captchaAttempts: 1,
    warning: 'Mã số thuế đã chấm dứt hiệu lực — không chấp nhận hạch toán hóa đơn phát sinh sau ngày đóng.',
  },
  '0314223342': {
    ok: true,
    found: true,
    source: 'VIETQR',
    mst: '0314223342',
    tenChinhThuc: 'CÔNG TY TNHH GIẢI PHÁP CÔNG NGHỆ NAM VIỆT',
    tenQuocTe: 'NAM VIET TECHNOLOGY SOLUTIONS CO., LTD',
    tenVietTat: 'NAM VIET TECH',
    diaChi: 'Số 168 đường Nguyễn Văn Linh, Phường Tân Thuận Tây, Quận 7, Thành phố Hồ Chí Minh',
    nguoiDaiDien: '',
    coQuanThue: 'Thuế cơ sở 7 TP Hồ Chí Minh',
    ngayDangKy: '02/11/2017',
    loaiHinh: 'Công ty TNHH',
    ngayThayDoiThongTin: '',
    tinhTrangGoc: '',
    mucDoRuiRo: 'CHUA_XAC_THUC',
    captchaAttempts: 0,
    warning: 'Dữ liệu mẫu từ VietQR — chưa đối chiếu trạng thái hoạt động từ Tổng cục Thuế.',
  },
  '079092014568': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '8391042765',
    tenChinhThuc: 'NGUYỄN MINH QUÂN',
    tenQuocTe: '',
    tenVietTat: '',
    diaChi: 'Phường 14, Quận 10, Thành phố Hồ Chí Minh',
    nguoiDaiDien: 'NGUYỄN MINH QUÂN',
    coQuanThue: 'Thuế cơ sở 10 TP Hồ Chí Minh',
    ngayDangKy: '12/05/2021',
    loaiHinh: 'Hộ kinh doanh',
    email: 'minhquan.hkd@gmail.com',
    soDienThoai: '0918 334 772',
    ngayThayDoiThongTin: '12/05/2025',
    tinhTrangGoc: 'NNT đang hoạt động (MST cá nhân tra theo CCCD 079092014568)',
    mucDoRuiRo: 'HOAT_DONG',
    captchaAttempts: 1,
    warning: '',
  },
  '0409988773': {
    ok: true,
    found: false,
    source: 'DEMO',
    mst: '0409988773',
    tenChinhThuc: '',
    tenQuocTe: '',
    tenVietTat: '',
    diaChi: '',
    nguoiDaiDien: '',
    coQuanThue: '',
    ngayThayDoiThongTin: '',
    tinhTrangGoc: '',
    mucDoRuiRo: 'KHONG_TIM_THAY',
    captchaAttempts: 1,
    warning: 'Không tìm thấy Mã số thuế này trên cổng Tổng cục Thuế.',
  },
  '0306731335': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0306731335',
    tenChinhThuc: 'CÔNG TY CỔ PHẦN ĐẦU TƯ THẾ GIỚI DI ĐỘNG',
    tenQuocTe: 'MOBILE WORLD INVESTMENT CORPORATION',
    tenVietTat: 'MWG',
    diaChi: 'Số 222 đường Yersin, Phường Phú Cường, Thành phố Thủ Dầu Một, Tỉnh Bình Dương',
    nguoiDaiDien: 'NGUYỄN ĐỨC TÀI',
    coQuanThue: 'Thuế cơ sở 25 TP Hồ Chí Minh',
    ngayDangKy: '16/01/2009',
    loaiHinh: 'Công ty Cổ phần',
    ngayThayDoiThongTin: '15/06/2025',
    tinhTrangGoc: 'NNT đang hoạt động (đã được cấp GCN ĐKT)',
    mucDoRuiRo: 'HOAT_DONG',
    captchaAttempts: 1,
    warning: '',
  },
  '0100100008': {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: '0100100008',
    tenChinhThuc: 'NGÂN HÀNG THƯƠNG MẠI CỔ PHẦN NGOẠI THƯƠNG VIỆT NAM',
    tenQuocTe: 'JOINT STOCK COMMERCIAL BANK FOR FOREIGN TRADE OF VIETNAM',
    tenVietTat: 'VIETCOMBANK',
    diaChi: 'Số 198 Trần Quang Khải, Phường Lý Thái Tổ, Quận Hoàn Kiếm, Thành phố Hà Nội',
    nguoiDaiDien: 'LÊ QUANG VINH',
    coQuanThue: 'Thuế cơ sở 1 TP Hà Nội',
    ngayDangKy: '02/06/2008',
    loaiHinh: 'Tổ chức tín dụng / Ngân hàng',
    ngayThayDoiThongTin: '20/08/2025',
    tinhTrangGoc: 'NNT đang hoạt động (đã được cấp GCN ĐKT)',
    mucDoRuiRo: 'HOAT_DONG',
    captchaAttempts: 1,
    warning: '',
  },
};

/**
 * Sinh kết quả Demo cho bất kỳ MST hợp lệ nào khi chạy ở Chế độ Demo.
 */
export function lookupDemoTaxResult(
  mstChuan: string,
  provider: 'hybrid' | 'gdt' | 'vietqr',
  entityType: 'dn' | 'cn',
): TaxLookupResult {
  const preset = DEMO_TAX_DIRECTORY[mstChuan];
  if (preset) {
    if (provider === 'vietqr' && preset.found) {
      return {
        ...preset,
        source: 'VIETQR',
        coQuanThue: '',
        nguoiDaiDien: '',
        ngayThayDoiThongTin: '',
        tinhTrangGoc: '',
        mucDoRuiRo: 'CHUA_XAC_THUC',
        captchaAttempts: 0,
        fetchedAt: nowIso(),
        warning: 'Chế độ VietQR (Demo): chỉ lấy tên & địa chỉ, chưa xác thực trạng thái hoạt động thuế.',
      };
    }
    return {
      ...preset,
      source: preset.source === 'VIETQR' ? 'VIETQR' : 'DEMO',
      fetchedAt: nowIso(),
    };
  }

  // Với các MST hợp lệ khác người dùng nhập thử ở chế độ Demo
  const lastDigit = Number(mstChuan.replace(/\D/g, '').slice(-1));
  if (entityType === 'cn') {
    return {
      ok: true,
      found: true,
      source: 'DEMO',
      mst: `8${mstChuan.slice(3, 12)}`,
      tenChinhThuc: `CÁ NHÂN NỘP THUẾ MẪU (${mstChuan.slice(-4)})`,
      tenQuocTe: '',
      tenVietTat: '',
      diaChi: 'Phường Sài Gòn, TP Hồ Chí Minh (Dữ liệu mô phỏng Demo)',
      nguoiDaiDien: `CÁ NHÂN NỘP THUẾ MẪU (${mstChuan.slice(-4)})`,
      coQuanThue: 'Thuế cơ sở 1 TP Hồ Chí Minh',
      ngayDangKy: '10/10/2022',
      loaiHinh: 'Cá nhân nộp thuế',
      ngayThayDoiThongTin: '10/10/2025',
      tinhTrangGoc: 'NNT đang hoạt động (Dữ liệu Demo)',
      mucDoRuiRo: 'HOAT_DONG',
      captchaAttempts: 1,
      fetchedAt: nowIso(),
      warning: '',
    };
  }

  if (provider === 'vietqr') {
    return {
      ok: true,
      found: true,
      source: 'VIETQR',
      mst: mstChuan,
      tenChinhThuc: `CÔNG TY TNHH MẪU DEMO ${mstChuan.slice(-4)}`,
      tenQuocTe: `DEMO ENTERPRISE ${mstChuan.slice(-4)} CO., LTD`,
      tenVietTat: `DEMO ${mstChuan.slice(-4)}`,
      diaChi: 'Tầng 3, Tòa nhà Tài chính, Phường Hoàn Kiếm, TP Hà Nội',
      nguoiDaiDien: '',
      coQuanThue: 'Thuế cơ sở 1 TP Hà Nội',
      ngayDangKy: '15/03/2020',
      loaiHinh: 'Công ty TNHH',
      ngayThayDoiThongTin: '',
      tinhTrangGoc: '',
      mucDoRuiRo: 'CHUA_XAC_THUC',
      captchaAttempts: 0,
      fetchedAt: nowIso(),
      warning: '',
    };
  }

  const isSuspended = lastDigit === 2 || lastDigit === 5;
  const isHighRisk = lastDigit === 7;

  return {
    ok: true,
    found: true,
    source: 'DEMO',
    mst: mstChuan,
    tenChinhThuc: `CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ MẪU ${mstChuan.slice(-4)}`,
    tenQuocTe: `SAMPLE TRADING SERVICES ${mstChuan.slice(-4)} CO., LTD`,
    tenVietTat: `SAMPLE ${mstChuan.slice(-4)}`,
    diaChi: 'Số 125 đường Điện Biên Phủ, Phường Tân Định, TP Hồ Chí Minh',
    nguoiDaiDien: 'NGUYỄN HOÀNG ANH',
    coQuanThue: 'Thuế cơ sở 1 TP Hồ Chí Minh',
    ngayDangKy: '18/11/2018',
    loaiHinh: 'Công ty TNHH',
    ngayThayDoiThongTin: '18/11/2025',
    tinhTrangGoc: isHighRisk
      ? 'NNT không hoạt động tại địa chỉ đã đăng ký'
      : isSuspended
        ? 'NNT tạm ngừng kinh doanh có thời hạn'
        : 'NNT đang hoạt động (đã được cấp GCN ĐKT)',
    mucDoRuiRo: isHighRisk ? 'RUI_RO_CAO' : isSuspended ? 'TAM_NGUNG' : 'HOAT_DONG',
    captchaAttempts: 1,
    fetchedAt: nowIso(),
    warning: '',
  };
}
