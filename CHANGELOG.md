# Lịch sử phát hành Teza

Mọi thay đổi đáng chú ý của Teza Desktop được ghi nhận chi tiết theo từng phiên bản dưới đây. Nội dung của mỗi phiên bản cũng được tự động đính kèm vào trang GitHub Release và hộp thoại Auto-Update trong ứng dụng.

## [0.14.21] - 2026-12-15

### Cải tiến hiển thị trích dẫn (trả lời) tin nhắn đính kèm
- **Hiển thị rõ tên tệp khi trả lời tin nhắn đính kèm:** Giải mã đầy đủ `quote.attach` và `cliMsgType` trên cả WebSocket realtime, lịch sử đồng bộ (`sync2`) và tin nhắn trả lời gửi từ Teza, thay thế dòng `[Tin nhắn đính kèm]` chung chung bằng đúng tên tệp gốc (ví dụ `BaoCao_Thang12.xlsx`) hoặc nhãn loại phương tiện cụ thể (`[Hình ảnh]`, `[Video]`, `[Tin nhắn thoại]`, `[Nhãn dán]`).
- **Tự động khôi phục trích dẫn cũ trong cơ sở dữ liệu:** Các tin nhắn trả lời đã lưu từ phiên bản trước bị hiển thị `[Tin nhắn đính kèm]` được tự động đối chiếu hàng loạt theo `msg_id` / `cli_msg_id` trong SQLite để khôi phục tên tệp và ảnh thu nhỏ ngay khi mở hội thoại (vẫn đảm bảo không làm lộ nội dung tin nhắn đã thu hồi hoặc tin nhắn tự hủy hết hạn).
- **Nâng cấp giao diện khung trích dẫn & thanh đang trả lời:**
  - Hiển thị biểu tượng loại tệp/phương tiện ngay trước tên tệp trong khung trích dẫn (`MessageBubble`) và thanh đang trả lời (`Composer`, gồm cả chế độ soạn thảo RTF), kèm tooltip xem đầy đủ tên tệp dài.
  - Hiển thị ảnh thu nhỏ `32×32` ngay trong khung trích dẫn khi trả lời tin nhắn ảnh, ảnh GIF hoặc video (tự động đọc từ kho media cục bộ của Teza).
  - Sửa lỗi khung xem trước trả lời trong `Composer` và bản hiển thị tạm (optimistic) ưu tiên chuỗi placeholder thay vì tên tệp thực tế; lọc bỏ hoàn toàn mã nội bộ `teza-*` và tên cache nhãn dán khỏi khung trích dẫn.

### Quy trình phát hành
- **Ghi chú chi tiết cho từng bản phát hành:** Bổ sung `CHANGELOG.md` và cập nhật workflow GitHub Actions tự động đính kèm ghi chú thay đổi cụ thể của từng phiên bản vào GitHub Releases và `latest.json` (Auto-Update).

## [0.14.20] - 2026-12-14

### Sửa lỗi
- **Sửa lỗi tiến trình gửi ảnh dừng ở 99% khi gửi từ cửa sổ hội thoại riêng (pop-out):** Bổ sung cơ chế đảm bảo phát tín hiệu kết thúc (`stage: "done"`) ở backend upload media khi hoàn tất hoặc lỗi, giúp thanh tiến trình trên cửa sổ chính luôn dọn sạch đồng bộ.
- **Cô lập sự kiện tải xuống theo từng cửa sổ:** Gắn phạm vi phát sự kiện `core://download-progress` và `core://batch-save-progress` theo từng cửa sổ (`emit_to`) để tránh hiển thị nhầm thông báo tiến trình sang cửa sổ hội thoại khác.

## [0.14.19] - 2026-12-14

### Tính năng mới
- **Mở nhiều cửa sổ hội thoại riêng (Pop-out Chat Windows):** Hỗ trợ mở tối đa 6 cửa sổ hội thoại song song cùng lúc, có nút ghim luôn nổi trên cùng (Always on Top), mở lại trong cửa sổ chính, kéo thả tệp độc lập và tự động đóng đồng bộ khi khóa ứng dụng hoặc đăng xuất.
- **Chọn nhiều tin nhắn bằng cách giữ và kéo chuột trái:** Hỗ trợ kéo vùng chọn theo kiểu Telegram kèm `Shift+Click`, `Ctrl+C`, chuyển tiếp, xóa cục bộ và **Thu hồi hàng loạt (`Thu hồi (N)`)**.
- **Sắp xếp lại thanh chế độ xem & danh sách Phân loại:** Khôi phục các mục mặc định (`Ưu tiên`, `Ưu tiên thấp`, `Tất cả`, `Cloud`) hiển thị trực tiếp, đồng thời gom các thẻ phân loại tùy chỉnh vào menu `Phân loại ▾` gọn gàng.

### Cải tiến đồng bộ media
- Mở rộng đồng bộ media đám mây 30 ngày / vĩnh viễn, bảo vệ dung lượng cache LRU cho lịch sử đã liên kết lại và tự nhận diện thư mục `Zalo Received Files`.

## [0.14.18] - 2026-12-13

### Bảo mật & Hiệu năng
- Siết chặt thực thi TTL tự hủy tin nhắn không rò rỉ (zero-leak), đẩy bộ lọc người gửi xuống truy vấn SQL và tối ưu chỉ mục kho media toàn cục.
