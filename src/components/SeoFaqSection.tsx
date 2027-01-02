import React, { useState } from 'react';
import { ChevronDown, ShieldCheck, FileSpreadsheet, SearchCheck, Building2 } from 'lucide-react';

interface FaqItem {
  question: string;
  answer: string;
}

const SEO_FAQ_ITEMS: FaqItem[] = [
  {
    question: 'Tra Cứu MST lấy dữ liệu từ nguồn nào và có chính xác không?',
    answer:
      'Hệ thống kết hợp kho dữ liệu doanh nghiệp tốc độ cao với nguồn đối chiếu trực tiếp từ cổng tra cứu người nộp thuế của Tổng cục Thuế (tracuunnt.gdt.gov.vn) và VietQR Business API, giúp trả về tên chính thức, địa chỉ trụ sở, cơ quan thuế quản lý và nguyên văn tình trạng hoạt động thuế mới nhất.',
  },
  {
    question: 'Có thể tra cứu hàng loạt Mã số thuế từ bảng kê hóa đơn Excel không?',
    answer:
      'Có. Bạn chỉ cần kéo thả tệp Excel (.xlsx, .xls) hoặc CSV trực tiếp vào ứng dụng, chọn cột chứa Mã số thuế và cột Tên công ty (tùy chọn). Hệ thống tự động bù số 0 đầu bị Excel cắt mất, tra cứu hàng loạt, cảnh báo rủi ro hóa đơn và xuất lại tệp Excel giữ nguyên 100% các cột gốc.',
  },
  {
    question: 'Công cụ phát hiện những rủi ro hóa đơn đầu vào nào?',
    answer:
      'Ứng dụng tự động phân loại 3 nhóm trạng thái: Rủi ro cao (người nộp thuế không hoạt động tại địa chỉ đã đăng ký, bỏ địa chỉ kinh doanh, đã ngừng hoạt động hoặc đã đóng mã số thuế), Tạm ngừng (tạm ngừng kinh doanh có thời hạn) và Đang hoạt động, đồng thời cảnh báo khi tên nhà cung cấp trên hóa đơn bị lệch so với tên đăng ký thuế.',
  },
  {
    question: 'Có hỗ trợ tra cứu Mã số thuế hộ kinh doanh hoặc cá nhân bằng số CCCD 12 số không?',
    answer:
      'Có. Bạn nhập trực tiếp dãy 12 số Căn cước công dân vào ô Tra cứu nhanh hoặc đưa vào danh sách Excel, hệ thống sẽ tự nhận diện đối tượng cá nhân/hộ kinh doanh để tra cứu tình trạng thuế tương ứng.',
  },
  {
    question: 'Dữ liệu bảng kê hóa đơn tải lên có được bảo mật không?',
    answer:
      'Toàn bộ tệp Excel/CSV bảng kê hóa đơn của bạn được đọc và xử lý trực tiếp trên trình duyệt của thiết bị. Hệ thống chỉ gửi mã số thuế cần tra cứu để lấy thông tin pháp lý công khai của doanh nghiệp, không tải nội dung hóa đơn hay số tiền lên máy chủ.',
  },
];

export const SeoFaqSection: React.FC = () => {
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  return (
    <section
      aria-labelledby="seo-guide-heading"
      className="bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-5 mt-4"
    >
      <div className="space-y-1.5">
        <h2
          id="seo-guide-heading"
          className="text-base sm:text-lg font-semibold text-slate-900"
        >
          Công cụ Tra cứu Mã số thuế Doanh nghiệp, CCCD &amp; Kiểm tra Rủi ro Hóa đơn đầu vào
        </h2>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-4xl">
          <strong>Tra Cứu MST</strong> hỗ trợ kế toán, doanh nghiệp và hộ kinh doanh xác minh nhanh tình trạng hoạt động thuế của đối tác trước khi kê khai khấu trừ thuế GTGT và hạch toán chi phí hợp lệ.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <article className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-1.5">
          <div className="flex items-center gap-2 text-blue-700">
            <SearchCheck className="w-4 h-4 shrink-0" />
            <h3 className="text-xs font-semibold text-slate-900">
              Tra cứu MST 10, 13 số &amp; CCCD 12 số
            </h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Tự động chuẩn hóa định dạng, bù số 0 đầu bị Excel cắt mất và kiểm tra đồng thời doanh nghiệp, chi nhánh lẫn hộ kinh doanh.
          </p>
        </article>

        <article className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-1.5">
          <div className="flex items-center gap-2 text-red-700">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <h3 className="text-xs font-semibold text-slate-900">
              Cảnh báo rủi ro hóa đơn đầu vào
            </h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Phát hiện tức thì nhà cung cấp bỏ địa chỉ kinh doanh, ngừng hoạt động, tạm ngừng có thời hạn hoặc lệch tên công ty trên hóa đơn.
          </p>
        </article>

        <article className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-1.5">
          <div className="flex items-center gap-2 text-emerald-700">
            <FileSpreadsheet className="w-4 h-4 shrink-0" />
            <h3 className="text-xs font-semibold text-slate-900">
              Tra hàng loạt &amp; Xuất Excel kế toán
            </h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Tải lên bảng kê hóa đơn Excel/CSV, tra cứu tự động hàng trăm mã số thuế và tải về báo cáo giữ nguyên toàn bộ cột dữ liệu gốc.
          </p>
        </article>

        <article className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-1.5">
          <div className="flex items-center gap-2 text-slate-700">
            <Building2 className="w-4 h-4 shrink-0" />
            <h3 className="text-xs font-semibold text-slate-900">
              Cập nhật Cơ quan thuế cơ sở mới
            </h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Hiển thị đầy đủ địa chỉ trụ sở mới nhất, loại hình doanh nghiệp, ngày đăng ký và cơ quan quản lý theo mô hình Thuế cơ sở.
          </p>
        </article>
      </div>

      <div className="pt-2 border-t border-slate-100 space-y-2">
        <h3 className="text-sm font-semibold text-slate-900">Câu hỏi thường gặp</h3>
        <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
          {SEO_FAQ_ITEMS.map((item, idx) => {
            const isOpen = openIndex === idx;
            return (
              <div key={item.question} className="bg-white">
                <button
                  type="button"
                  onClick={() => setOpenIndex(isOpen ? null : idx)}
                  aria-expanded={isOpen}
                  className="w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <span>{item.question}</span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
                      isOpen ? 'rotate-180 text-blue-700' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <p className="px-3.5 pb-3 text-xs text-slate-600 leading-relaxed">
                    {item.answer}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
