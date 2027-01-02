-- ============================================================================
-- Tra Cứu MST — Schema Cloudflare D1 tối ưu gói MIỄN PHÍ (0 VNĐ)
-- - Chống trùng lặp tuyệt đối: mst TEXT PRIMARY KEY NOT NULL (WITHOUT ROWID)
-- - Không tạo secondary index thừa -> giảm ~50% dung lượng DB (~160–210 MB cho 586K dòng,
--   an toàn dưới giới hạn 500 MB/DB của Free Tier) và giảm 3x lượt ghi (1 dòng = 1 write).
-- - Bảng d1_meta lưu tổng số liệu (đọc chỉ tốn 4 rows thay vì full-table scan 586K rows).
-- ============================================================================

CREATE TABLE IF NOT EXISTS businesses (
  mst TEXT PRIMARY KEY NOT NULL,
  ten TEXT NOT NULL DEFAULT '',
  dia_chi TEXT,
  dai_dien TEXT,
  tinh_trang TEXT,
  loai_hinh TEXT,
  ngay_dk TEXT,
  nganh_nghe TEXT,
  co_quan_thue TEXT,
  email TEXT,
  phone TEXT,
  updated_at TEXT
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS d1_meta (
  k TEXT PRIMARY KEY NOT NULL,
  v TEXT NOT NULL
) WITHOUT ROWID;

INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('total_businesses', '0');
INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('with_phone', '0');
INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('with_email', '0');
INSERT OR IGNORE INTO d1_meta (k, v) VALUES ('last_imported_at', '');
