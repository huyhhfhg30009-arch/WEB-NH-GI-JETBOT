# Kế Hoạch Cập Nhật Giao Diện, Đánh Giá 1–5 Sao & Bảng Xếp Hạng Dự Án

## 1. Tinh Gọn Bố Cục Trang Web (Xóa Mục Thông Số Linh Kiện & Hướng Dẫn Lắp Ráp)
- **Thanh điều hướng (Top Navigation & Footer)**:
  - Loại bỏ 2 liên kết `Thông số linh kiện` và `Hướng dẫn lắp ráp`.
  - Cập nhật thanh điều hướng gồm: `Dự án 3D`, `Bảng xếp hạng`, và `Buồng lái 3D`.
- **Nội dung trang chính**:
  - Xóa hoàn toàn 2 phân khu **Thông số kỹ thuật linh kiện NVIDIA JetBot chuẩn** (`#hardware-specs`) và **Quy trình lắp ráp cơ điện tử 4 giai đoạn** (`#assembly-guide`) khỏi giao diện chính.
  - Cập nhật thanh thống kê nhanh (Quick Stats) trên Hero để hiển thị: *Tổng số dự án đã nộp*, *Dự án có giả lập điều khiển*, *Điểm trung bình toàn sàn (★)*, và *Tổng lượt đánh giá 1–5 sao*.

---

## 2. Đổi Hành Vi Nút Trên Thẻ Dự Án & Hệ Thống Đánh Giá 1–5 Sao Theo Tên
- **Cập nhật 2 nút hành động trên mỗi thẻ dự án (Project Card)**:
  - **Nút chính ("Trải nghiệm trực tiếp ↗")**: Chuyển thành thẻ liên kết mở trực tiếp đường dẫn `webappUrl` của dự án sang một **tab trình duyệt mới** (`target="_blank" rel="noopener noreferrer"`).
  - **Nút thứ hai ("★ Đánh giá (1–5 sao)")**: Thay thế nút "Mở tab mới" cũ bằng nút mở **Cửa sổ Đánh giá Dự án (Rating Modal)**, đồng thời hiển thị điểm trung bình hiện tại (ví dụ: `★ 4.8 (12 đánh giá)`).
- **Cửa sổ Đánh giá Dự án (1–5 Sao kèm Tên & Nhận xét)**:
  - **Biểu mẫu chấm điểm**:
    - Nhập **Tên người đánh giá** (bắt buộc, tự động điền sẵn tên Google nếu đã đăng nhập, mỗi tên có thể đánh giá riêng biệt hoặc cập nhật đánh giá của tên đó cho dự án).
    - Chọn **Số sao từ 1 đến 5 sao** (tương tác hover/click trực quan với nhãn: *1 sao - Cần cải thiện* đến *5 sao - Xuất sắc*).
    - Nhập **Nhận xét ngắn** (không bắt buộc).
  - **Danh sách lịch sử đánh giá**: Hiển thị danh sách những người đã đánh giá dự án đó (Tên người chấm, số sao `★★★★★`, nhận xét và thời gian).

---

## 3. Bổ Sung Mục "Bảng Xếp Hạng Dự Án Được Đánh Giá Cao Nhất" (Leaderboard)
- **Vị trí & Giao diện**:
  - Đặt ngay phía trên danh sách dự án (`#leaderboard`), thiết kế theo phong cách bảng xếp hạng công nghệ NVIDIA (`#161F30` với viền `#76B900` cho Top 1–3).
- **Thuật toán xếp hạng**:
  - Sắp xếp các dự án theo **Điểm sao trung bình giảm dần** (Average Rating từ cao xuống thấp); nếu bằng điểm trung bình thì ưu tiên dự án có **Tổng số lượt đánh giá nhiều hơn**.
- **Thông tin hiển thị trên Bảng xếp hạng**:
  - Thứ hạng (`#1`, `#2`, `#3`...), Ảnh thu nhỏ, Tên dự án, Tên tác giả/Nhóm, Điểm trung bình (`★ 4.9 / 5.0`), Tổng số người đã đánh giá, nút **Trải nghiệm trực tiếp ↗** (mở tab mới) và nút **Đánh giá ngay**.

---

## 4. Đồng Bộ Cơ Sở Dữ Liệu Cloud SQL (PostgreSQL) & API
- **Cập nhật Schema & API**:
  - Bổ sung bảng `project_ratings` trong PostgreSQL (`src/db/schema.ts`) lưu `projectId`, `reviewerName`, `stars` (1–5), `comment`, `createdAt`, đồng thời hỗ trợ lưu trữ dự phòng đồng bộ trong `localStorage`.
  - Bổ sung endpoint `POST /api/projects/:id/rate` để lưu đánh giá 1–5 sao theo tên người chấm và trả về danh sách đánh giá cập nhật.
