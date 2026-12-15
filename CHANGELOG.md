# Lịch sử phát hành Teza

Mọi thay đổi đáng chú ý của Teza Desktop được ghi nhận chi tiết theo từng phiên bản dưới đây. Nội dung của mỗi phiên bản cũng được tự động đính kèm vào trang GitHub Release và hộp thoại Auto-Update trong ứng dụng.

## [0.14.24] - 2026-12-16

### Tự động tải tệp đính kèm dưới 20 MB như Zalo PC
- **Tự động lưu sẵn tệp đến dưới 20 MB (mặc định BẬT):** Các tệp công việc gửi đến trực tiếp qua WebSocket (Excel, Word, PDF, ZIP, văn bản...) có dung lượng dưới `20 MB` sẽ tự động tải ngầm (giới hạn tối đa `2` luồng song song) vào thư mục mặc định `%USERPROFILE%\Downloads\Teza Received Files` và tự cập nhật thẻ tin nhắn sang **`Đã lưu · Nhấn để mở`** + nút mở thư mục ngay lập tức không cần tải lại hay mở hộp thoại Save As.
- **Kiểm soát dung lượng & bảo mật 2 lớp:**
  - Tự động đọc `fileSize` từ payload Zalo để bỏ qua ngay tệp lớn hơn giới hạn (`0` byte mạng) kết hợp trần cứng trên luồng tải (`ensure_cached_url_with_max_bytes`); các tệp lớn hơn ngưỡng khi bấm tải thủ công vẫn mở hộp thoại **Save As** để người dùng chủ động chọn ổ lưu.
  - Chặn tuyệt đối không tự động tải mọi tệp thực thi nguy hiểm (`.exe`, `.msi`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.lnk`, `.scr`...) ở cả trước và sau khi kiểm tra MIME; bỏ qua bảng XML dán từ Excel (`Bang_Excel_*.xml`); ghi tệp tạm rồi đổi tên nguyên tử + tự đánh số chống trùng tên; giữ nguyên quy tắc mở trực tiếp tệp Excel `.xls*` không gắn `:Zone.Identifier`.
- **Tùy chỉnh trong *Cài đặt → Lưu trữ*:** Bổ sung mục riêng **Tự động tải tệp đính kèm** cho phép bật/tắt, chọn nhanh hạn mức (`10 / 20 / 50 / 100 MB`), chọn/mở/đặt lại thư mục nhận tệp, và tách riêng công tắc tự động cache **Video**.

### Tự động khởi động cùng Windows
- **Tự bật khởi động cùng Windows sau khi cài đặt:** Sử dụng trực tiếp Win32 `advapi32` Registry API (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Teza`) không cần quyền Administrator, hoạt động đồng bộ cho cả bộ cài **NSIS (`.exe`)** và **MSI (`.msi`)**. Tự bật ở lần chạy đầu sau cài đặt và ghi nhớ trạng thái để không bao giờ tự bật lại nếu người dùng đã chủ động tắt khi cập nhật (Auto-Update).
- **Quản lý linh hoạt trong *Cài đặt → Hệ thống*:** Thêm công tắc **Tự động khởi động cùng Windows** (mặc định mở cửa sổ chính giống Zalo PC) kèm tùy chọn phụ **Khởi động thu gọn xuống khay hệ thống**, tự nhận diện và đồng bộ cờ tắt từ Task Manager (*Startup Apps*).
- **Gỡ cài đặt sạch sẽ:** Bổ sung NSIS uninstall hook tự động dọn khóa Registry khởi động khi gỡ Teza khỏi Windows.

## [0.14.23] - 2026-12-15

### Trải nghiệm soạn thảo & Sao chép tin nhắn
- **Tự động focus vào ô soạn thảo khi dán hoặc đính kèm ảnh/tệp:** Khi dán ảnh từ clipboard (`Ctrl+V`), kéo-thả tệp, chọn tệp đính kèm, dán bảng Excel dạng ảnh/XML, hoặc bấm Đính kèm từ trình chỉnh sửa ảnh chụp màn hình, Teza tự động đặt con trỏ sẵn vào ô nhập chú thích để gõ nội dung hoặc nhấn `Enter` gửi ngay lập tức không cần click tay (vẫn giữ nguyên vị trí con trỏ nếu đang gõ sẵn bên trong ô nhập).
- **Chặn triệt để lỗi copy tin nhắn dính 7 biểu tượng cảm xúc:** Gắn thuộc tính chặn chọn/chặn sao chép (`data-no-copy="true"`, `user-select: none`) cho thanh 7 biểu tượng reaction nổi khi rê chuột ở cả tin nhắn đơn và album ảnh, ô avatar nhóm và nút *"N trả lời · Xem luồng"*; đồng thời bổ sung bộ lọc `onCopy` sạch cho cửa sổ luồng trả lời (`ReplyThreadPanel`).

### Bảng Thông tin Hội thoại mới — Gọn gàng & Kéo chỉnh độ rộng
- **Cho phép kéo chỉnh độ rộng bảng thông tin (`280px – 560px`):** Bổ sung thanh kéo dọc ở mép trái bảng thông tin (tự giới hạn không lấn khung chat, nháy đúp vào thanh kéo để đặt lại mặc định `340px`, lưu bền cấu hình trên máy). Lưới ảnh trong tab **Ảnh** tự động điều chỉnh số cột (3 → 4 → 5 ảnh/hàng) theo độ rộng bảng.
- **Tái cấu trúc bố cục theo thứ tự ưu tiên:**
  - Chỉ ghim thanh tiêu đề trên cùng; đưa toàn bộ khối Hồ sơ + 4 nút thao tác nhanh + vùng thao tác cuối trang (Xóa lịch sử, Rời nhóm) vào chung 1 vùng cuộn thống nhất giúp không gian xem rộng thoáng hơn hẳn trên màn hình laptop.
  - Đưa **Kho Ảnh · Tệp · Link** lên ưu tiên hàng đầu và mở sẵn ngay dưới 4 nút nhanh, tích hợp gọn thông tin dung lượng cục bộ cùng nút **Kho Media** / **Dọn dẹp**.
  - Thu gọn mặc định các mục phụ ít dùng hơn (**Bảng tin nhóm / Nhắc hẹn**, **Thành viên nhóm** kèm nút `+ Thêm` ngay tiêu đề, và mục **Thiết lập & Quản trị** gộp *Tin nhắn tự xóa TTL* cùng *Quản trị nhóm & Mini App*); tự động bung mở khi nhảy nhanh tới cài đặt TTL.
  - Gộp `ID` thành nút pill sao chép 1 chạm kèm nút **Xem hồ sơ** cùng hàng.

## [0.14.22] - 2026-12-15

### Giao diện & Chủ đề
- **Chủ đề mới "Trắng sáng (Zalo)" (`zalo-light`):** Bổ sung bảng màu trắng sáng hiện đại theo phong cách Zalo PC (thanh điều hướng xanh `#0091ff`, danh sách hội thoại trắng tinh, bong bóng tin đi xanh nhạt `#e5efff`, đồng bộ cả MiniApp) bên cạnh chủ đề *Sáng dịu*.
- **Gỡ bỏ hoàn toàn hiệu ứng hạt sáng ánh kim (`TriforceEffects`):** Xóa bỏ toàn bộ hiệu ứng đom đóm/bụi sáng nền, CSS animation và nút gạt liên quan trong Cài đặt để giao diện gọn nhẹ, tiết kiệm CPU/GPU hơn.

### Trải nghiệm soạn thảo & thao tác nhanh
- **Tự động đặt con trỏ vào ô soạn thảo khi mở hội thoại:** Khi chọn hoặc chuyển cuộc hội thoại (kể cả mở từ tìm kiếm, thông báo hoặc cửa sổ riêng), con trỏ tự động focus sẵn vào ô nhập tin nhắn để gõ ngay không cần click thêm.
- **`Ctrl + Click chuột trái` để trả lời tin nhắn:** Hỗ trợ giữ `Ctrl` + click chuột trái vào bất kỳ đâu trên bóng tin nhắn (trừ link/nút) để trả lời nhanh; đồng thời giới hạn double-click trả lời chỉ hoạt động ở vùng nền trống bên ngoài bóng tin nhắn để thao tác bôi đen chữ không còn bị xung đột.

### Tệp đính kèm & Mở lại tệp đã tải
- **Mở trực tiếp tệp đã tải / tệp tự gửi không cần tải lại:** Ghi nhớ đường dẫn tệp đã tải (kể cả tải hàng loạt) và tệp do chính bạn gửi đi trong SQLite mã hóa, tự kiểm tra tệp còn tồn tại trên máy. Khi click lại vào thẻ tệp đã lưu, Teza mở trực tiếp bằng ứng dụng mặc định kèm nút mở thư mục chứa tệp (`FolderOpen`); nếu tệp đã bị xóa/di chuyển ngoài Windows, Teza tự động chuyển sang tải lại mượt mà.
- **Cho phép mở trực tiếp tệp Excel `.xls*` (không gắn Mark of the Web):** Cho phép mở thẳng toàn bộ tệp Excel (`.xls`, `.xlsx`, `.xlsm`, `.xlsb`, `.xlt*`, `.xla*`) và không gắn nhãn `:Zone.Identifier` khi tải/mở tệp Excel để chỉnh sửa làm việc ngay không bị vướng thanh cảnh báo Protected View (vẫn giữ chặn các tệp thực thi nguy hiểm như `.exe`, `.bat`, `.ps1`, `.msi`...).

### Thông báo trên Taskbar & Khay hệ thống
- **Hiển thị số tin nhắn chưa đọc trên icon Taskbar (Windows):** Tự động vẽ badge đỏ chữ trắng sắc nét (`1`–`99`, `99+`) phủ lên icon Teza trên thanh Taskbar (hỗ trợ riêng từng cửa sổ pop-out và đồng bộ theo cài đặt chế độ đếm + hội thoại tắt thông báo; tự ẩn khi khóa Passcode hoặc đăng xuất).
- **Đồng bộ khay hệ thống (System Tray):** Hiển thị chấm đỏ trên icon Tray và cập nhật tooltip (`Teza — N chưa đọc`) khi có tin nhắn mới.

### Tối ưu hiệu năng gửi ảnh chụp màn hình
- **Tăng tốc gửi ảnh chụp màn hình gấp 5–10×:**
  - Tự động nén ảnh chụp màn hình lớn (không trong suốt) sang JPEG chất lượng cao (`Q92`, giữ chuẩn HD tới `2560px`) để giảm dung lượng từ `3–5 MB` xuống `~200–450 KB` (chỉ còn `1–2` chunk upload lên Zalo thay vì `14–20` chunk), vẫn giữ nguyên PNG lossless cho vùng cắt nhỏ (`≤ 350 KB`) hoặc ảnh có nền trong suốt.
  - Sửa lỗi nén PNG trùng 2 lần đồng bộ trong `ScreenshotEditorModal`, đọc nhanh kích thước ảnh trực tiếp từ header PNG/JPEG (`< 0.05 ms`) thay vì giải mã toàn bộ pixel, và lưu trực tiếp tệp chụp tạm cho luồng chụp vùng đính kèm nhanh (`0` lần chuyển đổi Base64 qua IPC).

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
