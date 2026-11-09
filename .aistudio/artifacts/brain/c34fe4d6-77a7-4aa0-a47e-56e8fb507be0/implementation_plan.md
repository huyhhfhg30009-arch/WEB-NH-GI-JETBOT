# Kế hoạch Triển khai: Tìm kiếm YouTube trực tiếp & Chế độ Nghe nhạc Độc lập

## 1. Mục tiêu Cập nhật
Theo yêu cầu và phản hồi từ Host:
1. **Tìm kiếm YouTube trực tiếp bằng tên bài hát**: Người dùng chỉ cần gõ tên bài hát (VD: "Lofi chill", "Chúng ta của tương lai"...) là có danh sách kết quả YouTube để bấm nghe ngay lập tức trên máy.
2. **Không tự phát nhạc khi tải bài mới**: Khi Host thêm bài vào kho chung, giữ nguyên bài hát đang phát hiện tại, không tự động chuyển hay nhảy bài.
3. **Không ép đồng bộ bài đang nghe của Host sang Khách (Mỗi máy nghe riêng)**:
   - **Kho bài hát chung**: Host thêm bài thì toàn bộ người xem trên mọi thiết bị đều thấy bài đó trong danh mục.
   - **Trạng thái phát độc lập**: Máy của Host nghe bài nào thì chỉ máy Host phát; máy của Khách nghe bài nào thì chỉ máy Khách phát; không ép buộc hay làm gián đoạn bài của nhau.

---

## 2. Các Thay đổi Kỹ thuật Chi tiết

### Bước 1: Backend API Tìm kiếm YouTube (`server.ts`)
- Thêm endpoint `GET /api/music/search-youtube?q={query}`.
- Sử dụng cơ chế tìm kiếm video YouTube an toàn qua YouTube suggest / search renderer API:
  - Trích xuất: `videoId`, `title`, `author` (channel), `thumbnailUrl`.
  - Trả về top 5 - 8 kết quả chính xác nhất.
  - Có rate limiter và bộ lọc từ khóa nhạy cảm (không hiển thị các bài hát có tiêu đề/nội dung nhạy cảm theo chính sách kiểm duyệt).

### Bước 2: Tích hợp Giao diện Tìm kiếm YouTube trong Widget Nổi & Modal Host (`src/index.ts`)
- **Trong Mini Widget nổi (`#floating-music-widget`)**:
  - Thêm thanh tìm kiếm: `🔍 Nhập tên bài hát YouTube để phát ngay...`
  - Nhập tên và bấm **Tìm kiếm** (hoặc nhấn Enter) -> hiển thị danh sách kết quả kèm ảnh thumbnail, tên bài hát và nghệ sĩ.
  - Bấm vào bất kỳ bài nào trong danh sách kết quả -> phát bài hát đó ngay trên máy của người dùng.
- **Trong Modal Quản trị Nhạc của Host (`#music-manager-modal`)**:
  - Tích hợp thêm khung tìm kiếm YouTube trực tiếp ngay trong form thêm bài:
    - Host gõ tên bài hát -> bấm kết quả -> tự động điền URL và tiêu đề, hoặc có nút **`+ Thêm vào kho chung`**.

### Bước 3: Giữ nguyên bài đang phát khi Host tải bài mới lên
- Trong hàm `handleHostAddMusicSubmit`:
  - Thêm bài mới vào `this.musicPlaylist` và lưu vào Cloud Firestore `music_tracks`.
  - **LOẠI BỎ** việc gán `this.currentTrackIndex = length - 1` và **LOẠI BỎ** việc gọi `this.startCurrentTrackPlayback()`.
  - Giữ nguyên `this.currentTrackIndex` và trạng thái phát hiện tại.
  - Hiển thị thông báo: `✓ Đã thêm bài hát vào kho nhạc chung (vẫn giữ bài đang phát)`.

### Bước 4: Chế độ Nghe nhạc Độc lập (Không ép đồng bộ Playback)
- **Đồng bộ danh sách bài hát (Playlist Sync)**: Vẫn duy trì qua `subscribeToFirestoreMusicTracks` để khi Host thêm bài, danh sách của mọi máy đều có bài mới.
- **Tắt ép buộc đồng bộ trạng thái phát**:
  - Khi Host bấm Play/Pause/Next/Prev hoặc chọn bài, chỉ cập nhật máy của Host.
  - Không gửi lệnh ép chuyển bài sang máy của khách.
  - Máy của khách tự do nghe bất kỳ bài nào trong danh mục hoặc tìm kiếm bài riêng.
  - Cập nhật giao diện: hiển thị nhãn `🎵 Kho nhạc chung` và `🎧 Thiết bị của bạn`.

---

## 4. Trạng thái Hoàn thành (Completed)
- [x] **API Tìm kiếm YouTube (`server.ts`)**: Đã xây dựng endpoint `/api/music/search-youtube?q=...` với bộ lọc kiểm duyệt nội dung, trích xuất chính xác `videoId`, `title`, `channel`, `thumbnail`, `duration`, `url`.
- [x] **Tìm kiếm & Phát ngay trên Web (`src/index.ts`)**:
  - Tích hợp thanh tìm kiếm bài hát YouTube trong Mini Widget nổi (`#floating-music-widget`).
  - Hiển thị danh sách kết quả kèm ảnh thumbnail, tên kênh, thời lượng và nút `▶ Phát` ngay lập tức.
  - Tích hợp thanh tìm kiếm bài hát YouTube trong Modal Quản trị Host (`#music-manager-modal`) với nút `+ Thêm vào kho chung` 1-chạm.
- [x] **Giữ nguyên bài đang phát khi Host thêm bài**: Khi tải/thêm bài hát mới vào kho chung, bài hát đang nghe không bị gián đoạn hay tự động chuyển sang bài mới.
- [x] **Phát nhạc độc lập trên từng thiết bị**: Kho bài hát được đồng bộ chung qua Cloud Firestore, nhưng mỗi thiết bị tự do chọn bài, dừng/phát và nghe riêng mà không bị ép đồng bộ bài của nhau.
- [x] **Kiểm thử**: `compile_applet` và `lint_applet` đều hoàn thành xuất sắc 100%. API tìm kiếm đã được kiểm thử thực tế và trả về kết quả mượt mà.
