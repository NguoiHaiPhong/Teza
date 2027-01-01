<div align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="80" height="80" alt="Teza Logo" />
  <h1>Teza</h1>
  <p><strong>Ứng dụng nhắn tin desktop mã nguồn mở cho Windows — gọn nhẹ, mã hóa cục bộ, truyền tệp LAN không giới hạn, Buzz, VietQR, OCR tiếng Việt offline &amp; Trợ lý AI</strong></p>

  <p>
    <a href="https://github.com/NguoiHaiPhong/Teza/releases/latest">
      <img src="https://img.shields.io/github/v/release/NguoiHaiPhong/Teza?style=flat-square&color=0091ff&label=Phiên%20bản" alt="Latest Release" />
    </a>
    <a href="https://github.com/NguoiHaiPhong/Teza/releases">
      <img src="https://img.shields.io/github/downloads/NguoiHaiPhong/Teza/total?style=flat-square&color=6366f1&label=Lượt%20tải" alt="Total Downloads" />
    </a>
    <img src="https://img.shields.io/badge/Nền%20tảng-Windows%2010%2F11%20x64-2563eb?style=flat-square" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Lõi-Rust%20%2B%20Tauri%20v2-f59e0b?style=flat-square" alt="Rust + Tauri v2" />
    <a href="LICENSE-MIT">
      <img src="https://img.shields.io/badge/Giấy%20phép-MIT%20OR%20Apache--2.0-10b981?style=flat-square" alt="License: MIT OR Apache-2.0" />
    </a>
  </p>

  <p>
    <a href="https://github.com/NguoiHaiPhong/Teza/releases/latest"><strong>⬇ Tải Teza cho Windows</strong></a> ·
    <a href="#điểm-nổi-bật-của-teza-cho-công-việc">Điểm nổi bật</a> ·
    <a href="#tính-năng-chi-tiết">Tính năng chi tiết</a> ·
    <a href="#cài-đặt--cập-nhật">Cài đặt &amp; Offline</a> ·
    <a href="CHANGELOG.md">Lịch sử thay đổi</a> ·
    <a href="docs/LEGAL_AND_SECURITY.md">Bảo mật &amp; Pháp lý</a>
  </p>
</div>

---

## Teza là gì?

**Teza** là ứng dụng nhắn tin desktop mã nguồn mở (*unofficial client*) dành cho Windows, tương thích giao thức **Zalo Web**, được xây dựng hoàn toàn bằng **Rust + Tauri v2 + React** nhằm tối ưu cho **tốc độ, quyền riêng tư tại chỗ và hiệu suất làm việc văn phòng hằng ngày**.

Bộ cài gọn nhẹ (~10–15 MB), đăng nhập nhanh bằng quét mã QR từ điện thoại, hoạt động độc lập không quảng cáo và tích hợp sẵn loạt tiện ích thực chiến: **lưu trữ cục bộ mã hóa vĩnh viễn**, **đồng bộ media cũ từ Android qua USB/Wi-Fi**, **truyền tệp mạng LAN không giới hạn dung lượng**, **Buzz nhắc khẩn cấp**, **VietQR offline**, **bôi đen & nhận diện chữ tiếng Việt offline**, **đa cửa sổ chat/xem ảnh** và **Trợ lý AI**.

---

## Điểm nổi bật của Teza cho công việc

| Nhu cầu hằng ngày | Cách Teza giải quyết |
| :--- | :--- |
| **Giữ trọn ảnh, video & tệp cũ** | Lưu cục bộ mã hóa vĩnh viễn trên ổ đĩa bạn chọn, tự tải sẵn tệp `< 20 MB` và hỗ trợ **kéo lại ảnh/video/tệp cũ từ điện thoại Android qua USB/Wi-Fi (ADB)** không cần root |
| **Quản lý tin nhắn đã thu hồi** | Lưu bản cục bộ kèm **3 chế độ hiển thị**: *Hiện đầy đủ* / *Che nội dung khi chia sẻ màn hình (có nút Xem gốc)* / *Ẩn hoàn toàn* |
| **Gửi tệp dung lượng lớn trong văn phòng** | **Chia sẻ tệp qua mạng LAN** tốc độ nội bộ, **không giới hạn dung lượng**; tải 1 chạm giữa 2 máy Teza ngay trong khung chat hoặc quét QR qua trình duyệt điện thoại |
| **Nhắc khẩn cấp / gọi chú ý ngay** | **Buzz** — gửi tín hiệu rung cửa sổ & âm báo khẩn cấp để đồng nghiệp chú ý tức thì |
| **Chuyển khoản nhanh từ tin nhắn** | Tự nhận diện STK + ngân hàng + số tiền trong tin nhắn đến → mở mã **VietQR offline tức thì**; lưu sẵn STK cá nhân để gửi nhanh bằng lệnh `/stk` |
| **Sao chép chữ trên ảnh & chụp màn hình** | **Live Text bôi đen chữ ngay trên ảnh** + **OCR tiếng Việt offline (~106 ms)** ngay trên CPU + **Chụp màn hình toàn cục có Ghim ảnh nổi (`Pin to Screen`)** |
| **Làm việc đa nhiệm / nhiều màn hình** | Tách **nhiều cửa sổ chat nổi (Pop-out)** + **cửa sổ xem ảnh/video độc lập có ghim luôn trên cùng** + **ghim tin không giới hạn** |
| **Quản lý nhiều tài khoản cùng lúc** | **Đa tài khoản & Hộp thư chung** với dữ liệu tách biệt, cửa sổ hội thoại đầy đủ riêng cho từng tài khoản, khung chat nhanh đầy đủ Emoji/Sticker/GIF/thoại/tệp kèm xác nhận trước khi gửi và tự nhớ kích thước cửa sổ |
| **Xử lý cuộc gọi & chép lời trực tiếp** | Điều khiển gọn ngay trong thẻ hội thoại, **thu nhỏ & tắt chuông cuộc gọi đến** khi bận, **ghi âm cuộc gọi theo tài khoản**, **phụ đề trực tiếp (`CC`)** & chép lời tin nhắn thoại offline (*TinyASR*) |
| **Thông báo gọn đẹp & không mất thông báo điện thoại** | **1–5 thẻ thông báo xếp chồng** tùy chỉnh nhanh + **thông báo nổi ngay trong khung Teza** khi đang ở hội thoại khác; tự ngừng đánh dấu đã đọc khi rời cửa sổ để điện thoại luôn nhận đủ tin |
| **Chủ động quyền riêng tư & bảo mật** | Tắt trạng thái *"Đang soạn tin"* độc lập 2 chiều, **khóa ứng dụng bằng mã PIN (`Ctrl+L`)**, dữ liệu & kho media trên đĩa **mã hóa hoàn toàn** |
| **AI, Bot tự động, giọng nói & dịch thuật** | **Trợ lý AI** (tóm tắt, soạn thiệp, **Meme Studio**, MCP/Obsidian), **Bot Studio trả lời tự động đa vai trò** (nhớ ngữ cảnh & phong cách, duyệt tin, bỏ qua người gửi), **đọc thông báo tiếng Việt (VieNeu TTS)**, **dịch cả hội thoại** (Việt–Anh–Hàn), **hẹn giờ gửi tin**, **5 Mini Apps** & ghim Web App |
| **Mạng nội bộ hạn chế & sao lưu đa máy** | Hỗ trợ **Mạng Relay nội bộ**, **bộ cài Offline**, và **sao lưu đa máy lên Google Drive cá nhân mã hóa đầu cuối (E2EE)** |
| **Nhẹ, nhanh & minh bạch** | Lõi **Rust + Tauri v2** (~10–15 MB), **100% mã nguồn mở**, không quảng cáo, không máy chủ trung gian lưu tin nhắn |

---

## Tính năng chi tiết

### 1. Lưu trữ vĩnh viễn, đồng bộ media & sao lưu riêng tư
- **Kho lưu trữ cục bộ mã hóa:** Toàn bộ lịch sử tin nhắn và kho media được mã hóa ngay trên máy tính (tùy chọn ổ đĩa lưu, tự động tải sẵn tệp công việc dưới `20 MB`, chặn tuyệt đối tệp thực thi nguy hiểm).
- **Đồng bộ ảnh/video/tệp cũ từ điện thoại Android (ADB — không cần root):** Kéo trực tiếp media cũ từ điện thoại vào kho mã hóa PC qua cáp **USB (8 luồng song song)** hoặc **Wi-Fi ADB**, giữ nguyên định dạng `.jxl` tiết kiệm dung lượng và tự giải mã mượt khi xem/lưu.
- **3 chế độ hiển thị tin nhắn đã thu hồi:** Giữ bản lưu cục bộ nhưng linh hoạt chọn *Hiện đầy đủ*, *Che nội dung* (an toàn khi chia sẻ màn hình, bấm **Xem gốc** khi cần) hoặc *Ẩn hoàn toàn*.
- **Sao lưu & đồng bộ nhiều máy (E2EE):** Xuất/khôi phục toàn bộ lịch sử bằng 1 tệp `.tezabak` cục bộ, hoặc đồng bộ mã hóa đầu cuối qua chính **Google Drive cá nhân** (chỉ xin quyền hẹp `drive.file` trong thư mục `Teza Vault/`).

### 2. Giao tiếp tốc độ cao & công cụ văn phòng thực chiến
- **Buzz (Nhắc khẩn cấp):** Gửi tín hiệu rung cửa sổ kèm âm báo giúp đồng nghiệp/đối tác chú ý ngay lập tức khi có việc gấp.
- **Chia sẻ tệp qua mạng LAN không giới hạn dung lượng & Gửi thư mục trực tiếp:** Truyền nhiều tệp hoặc cả thư mục tốc độ mạng nội bộ không qua đám mây (tự nhận diện đồng nghiệp cùng mạng LAN để **tải 1 chạm ngay trong khung chat** hoặc quét **mã QR** từ điện thoại), hỗ trợ **gửi thư mục nén `.zip`** ngay từ khung chat và tự chuyển sang gửi nhanh LAN/P2P khi vượt giới hạn dung lượng.
- **Tự nhận diện STK ngân hàng & VietQR Offline tức thì:** Tự động nhận diện số tài khoản, ngân hàng, số tiền và nội dung chuyển khoản ngay dưới tin nhắn đến để bật mã VietQR quét chuyển tiền mà không cần gọi API ngoài; lưu sẵn tài khoản cá nhân để gửi nhanh bằng lệnh `/stk`.
- **Chụp màn hình toàn cục, Ghim ảnh nổi & OCR tiếng Việt Offline:**
  - Hoạt động từ mọi ứng dụng Windows với **`Ctrl + Shift + S`** (ẩn Teza) hoặc **`Ctrl + Alt + D`** (kèm Teza), tự bám khung cửa sổ, kính lúp `3.5×` kèm mã màu `#HEX`, vẽ mũi tên/chữ tiếng Việt/làm mờ Mosaic và chuyển tiếp tới nhiều hội thoại (`F`).
  - **Ghim ảnh nổi lên màn hình (`P`)** với thu phóng `40%–300%` và chỉnh độ mờ để vừa đối chiếu vừa làm việc.
  - **Bôi đen & sao chép chữ trực tiếp trên ảnh (Live Text)** nhờ bộ **OCR tiếng Việt Offline (~106 ms, PP-OCRv5)** tự tải ngầm chạy thẳng trên CPU (hỗ trợ thêm AI Vision OCR & Windows OCR).
- **Đa cửa sổ thực thụ & cộng tác nhóm trọn vẹn:**
  - Tách nhiều **cửa sổ chat nổi (Pop-out)** và **cửa sổ xem ảnh/video độc lập (`Teza Media Viewer`)** có nút **Ghim luôn trên cùng** để vừa xem tài liệu vừa nhắn tin.
  - Đầy đủ **Gọi thoại & Video 1-1** (điều khiển gọn ngay trong thẻ hội thoại, **ghi âm cuộc gọi**, **phụ đề trực tiếp `CC`**), **nhập tin bằng giọng nói & chép lời tin nhắn thoại offline**, **Kho GIF / Meme / Sticker / Clip cuộn vô hạn** + **Meme Studio**, **Luồng trả lời (Thread)**, **Bình chọn**, **Nhắc hẹn**, **Bảng tin nhóm**, **Tin nhắn tự xóa (TTL)**, **Hẹn giờ gửi tin**, **Chọn hàng loạt hội thoại để lưu trữ**, **Đặt tên gợi nhớ đồng bộ cả trong nhóm chung**, **Thả cảm xúc nhanh (`Shift + Click`)**, **Kéo chuột chọn nhiều tin nhắn**, dán bảng Excel trực tiếp và tự phục hồi gửi tệp khi mạng Wi-Fi chập chờn.

### 3. Quyền riêng tư chủ động & ít bị làm phiền
- **Thu nhỏ & tắt chuông cuộc gọi đến:** Bấm thu nhỏ, bấm ra nền ngoài hoặc nhấn `Esc` để tắt chuông lập tức và tiếp tục thao tác trên Teza mà không từ chối cuộc gọi của đối phương.
- **Tắt trạng thái "Đang soạn tin" độc lập 2 chiều:** Tự do ẩn thông báo *đang gõ* gửi đi và/hoặc ẩn nhãn *đang gõ* của người khác.
- **Khóa ứng dụng bằng mã PIN (`Ctrl + L`)** & **Trò chuyện ẩn khóa PIN:** Khóa ngay màn hình chat khi rời bàn làm việc.
- **Tối ưu cho mạng doanh nghiệp / nhà máy:** Hỗ trợ định tuyến qua **Mạng Relay nội bộ** (`litechat-relay`) và hướng dẫn cài đặt hoàn toàn **Offline**.

### 4. Trợ lý AI, Dịch đa ngôn ngữ, Tìm kiếm siêu tốc & Mini Apps
- **Trợ lý AI đa động cơ & Bot Studio trả lời tự động:** Kết nối **Antigravity CLI (ACP)**, **Cloud API** (OpenAI-compatible / Gemini / Anthropic) hoặc **ZeroClaw** để tóm tắt hội thoại, soạn thảo, kết nối **MCP** & **Obsidian Vault** với cơ chế phân quyền và duyệt hành động rõ ràng; đồng thời cho phép gán tài khoản làm **Bot trả lời tự động đa vai trò** có bộ nhớ hội thoại, đọc ngữ cảnh ảnh/trích dẫn, duyệt trước khi gửi, hạn mức giờ, dừng khẩn cấp và danh sách bỏ qua người gửi.
- **Dịch đa ngôn ngữ cả hội thoại theo lô lớn:** Giao diện **Tiếng Việt / English / 한국어**; dịch từng tin hoặc cả cuộc hội thoại qua **Trợ lý AI**, **DeepL**, **Gemini**, **Azure Translator**.
- **Tìm kiếm cụm từ chính xác siêu tốc (`Ctrl + K`):** Tìm ngay tại thanh bên cả hội thoại lẫn tin nhắn nhiều năm đã lưu cục bộ (khớp cụm từ liền kề, không dấu/có dấu ưu tiên đúng dấu tiếng Việt).
- **5 Mini App văn phòng tích hợp sẵn & Web App nhúng:**
  - *Đăng ký tăng ca (Manpower Daily)* xuất bảng Excel `.xlsx`, copy/gửi ảnh báo cáo PNG sắc nét vào nhóm; *Bảng tin Ghim không giới hạn*; *Ghi chú hội thoại*; *Báo giá nhanh*; *Chia hóa đơn nhóm*.
  - Ghim sẵn **Notion, Jira, Google Drive** hoặc cổng nội bộ ngay trên thanh bên.
- **Đọc thông báo & tin nhắn bằng giọng tiếng Việt (VieNeu TTS):** Đọc to tin nhắn mới, tóm tắt hội thoại hoặc câu trả lời của Trợ lý AI ngay trên máy với nhiều giọng đọc và tốc độ tùy chọn.
- **Giao diện linh hoạt, độ tương phản cao & Thu phóng độc lập:** 6 chủ đề màu (*Trắng sáng*, *Sáng dịu*, *Obsidian Vàng Kim*, *Night Blue*, *Xanh than*, *Dark Tím*). Trong **Cài đặt → Giao diện & Chat**, bật **Theo hệ thống** để tự động chuyển giữa một gói sáng và một gói tối theo cài đặt Windows; tắt tùy chọn này để quay về gói đã chọn thủ công. Hỗ trợ **thu phóng giao diện 80%–150%** độc lập với cỡ chữ và mật độ hội thoại (đồng bộ cả cửa sổ xem ảnh & Web App nhúng).
- **Thông báo nhiều thẻ xếp chồng & Thông báo ngay trong khung Teza:** Hiển thị tối đa **1–5 thẻ thông báo cùng lúc** (mặc định 3 thẻ, chỉnh nhanh trong **Menu chính `≡`** hoặc *Cài đặt → Thông báo*), tùy chọn 4 góc màn hình, tự gộp tin liên tiếp cùng hội thoại và hiện thẻ thông báo ngay góc trên bên phải khi đang mở Teza ở hội thoại khác.
- **Bản đồ hướng dẫn tương tác (`F1`) & Lịch sử phiên bản ngoại tuyến:** Kéo đổi độ rộng thanh bên, tra cứu nhanh tính năng qua phím `F1` và xem **Lịch sử phiên bản** ngoại tuyến ngay trong Cài đặt.

---

### Bản ghi và chép lời cuộc gọi

- Từ v0.14.55, Teza lưu WAV, bản chép lời, tóm tắt và cache chép lời tin nhắn thoại trong thư mục riêng theo tài khoản ở `%LOCALAPPDATA%\Teza\accounts\UID\voice`. Các tệp này ở dạng thường và có thể đọc trực tiếp bằng tài khoản Windows hiện tại. Ghi âm tự động mặc định tắt. Hãy thông báo cho người tham gia trước khi ghi âm.
- Bản ghi cũ ở `%LOCALAPPDATA%\Teza\call_recordings` và cache cũ ở `%LOCALAPPDATA%\Teza\stt\voice_transcripts.json` chưa có UID. Teza giữ nguyên các tệp này, không mã hóa hồi tố hay tự gán cho tài khoản mới. Mở thư mục cũ bằng File Explorer để tự quản lý các bản WAV trước đây.
- Chép lời dùng TinyASR trên máy. Tính năng tóm tắt AI có thể gửi tên người tham gia và nội dung chép lời tới nhà cung cấp đã cấu hình.
- Khi khôi phục bằng ADB, Teza phân biệt ảnh gốc và ảnh xem trước để hiển thị rõ số ảnh chỉ có bản thu nhỏ và cho phép lần đồng bộ sau bổ sung bản đầy đủ.

## Minh bạch trước khi dùng

- **Đăng nhập an toàn** bằng mã QR từ điện thoại như trên bản web. Cơ sở dữ liệu tin nhắn và kho media sử dụng mã hóa riêng. Bản ghi cuộc gọi và bản chép lời được lưu dưới dạng tệp thông thường như mô tả ở trên.
- **Tập trung cho công việc (Chat 1-1 & Nhóm):** Teza không tích hợp mạng xã hội (Nhật ký/Khoảnh khắc) và hiện tập trung vào gọi thoại/video 1-1 (chưa hỗ trợ gọi nhóm nhiều người).
- **100% mã nguồn mở:** Không thu thập dữ liệu người dùng, không quảng cáo và không có máy chủ trung gian lưu tin nhắn.

---

## Cài đặt & Cập nhật

### Cài đặt nhanh (3 bước)
1. Tải bản mới nhất tại **[Releases mới nhất](https://github.com/NguoiHaiPhong/Teza/releases/latest)**:
   - `Teza_<phiên_bản>_x64-setup.exe` *(khuyến nghị cài đặt cá nhân)*, hoặc
   - `Teza_<phiên_bản>_x64_en-US.msi` *(triển khai hàng loạt / IT GPO)*.
2. Chạy bộ cài trên **Windows 10 / 11 (64-bit)** *(hỗ trợ tự cập nhật có xác thực chữ ký số cho các phiên bản sau)*.
3. Mở Teza và **quét mã QR từ điện thoại** để bắt đầu sử dụng.

> **Lưu ý di trú:** Nếu máy từng dùng phiên bản cũ `litechat`, lần chạy đầu tiên Teza sẽ tự động chuyển dữ liệu từ `%LOCALAPPDATA%\litechat\` sang `%LOCALAPPDATA%\Teza\`.

### Cài đặt trên máy không có Internet (Offline / Mạng nội bộ)
Chuẩn bị sẵn 2 gói chính thức từ Microsoft cùng bộ cài Teza trên USB hoặc thư mục mạng nội bộ:

| Thành phần cần chuẩn bị | Link tải trực tiếp (Microsoft) | Ghi chú |
| :--- | :--- | :--- |
| **Microsoft Edge WebView2 Runtime** *(Evergreen Standalone x64, ~280 MB)* | [Tải `MicrosoftEdgeWebView2RuntimeInstallerX64.exe`](https://go.microsoft.com/fwlink/?linkid=2124701) | Bắt buộc dùng **Standalone Installer**, không dùng Bootstrapper |
| **Visual C++ 2015–2022 Redistributable** *(x64, ~24.4 MB)* | [Tải `VC_redist.x64.exe`](https://aka.ms/vs/17/release/vc_redist.x64.exe) | Cần cho Windows 10 đời cũ, LTSC, Windows Server |

> Xem hướng dẫn cài Offline từng bước & script Silent Install tại [docs/OFFLINE_INSTALL.md](docs/OFFLINE_INSTALL.md) · Hướng dẫn dựng máy chủ Relay nội bộ tại [deploy/relay-windows/README.md](deploy/relay-windows/README.md).

---

## Phím tắt hay dùng

| Phím tắt | Chức năng |
| :--- | :--- |
| `Ctrl + Shift + S` | Chụp ảnh màn hình toàn cục (ẩn Teza) — có thể tùy chỉnh trong Cài đặt |
| `Ctrl + Alt + D` | Chụp ảnh màn hình toàn cục (kèm cửa sổ Teza) |
| `Ctrl + K` | Tìm kiếm nhanh hội thoại & cụm từ tin nhắn toàn văn không dấu/có dấu |
| `Ctrl + F` | Tìm kiếm tin nhắn trong hội thoại đang mở |
| `Ctrl + Click` | Mở nhanh trả lời trích dẫn cho tin nhắn |
| `Shift + Click` | Thả cảm xúc nhanh vào tin nhắn, ảnh, GIF hoặc nhãn dán (tùy chỉnh trong Cài đặt) |
| `Ctrl + 1` – `Ctrl + 9` | Chuyển nhanh giữa các thư mục trên thanh bên |
| `Alt + ↑` / `Alt + ↓` | Di chuyển nhanh giữa các cuộc hội thoại |
| `Alt + Shift + ↑` / `↓` | Nhảy nhanh tới hội thoại chưa đọc trước / tiếp theo |
| `Ctrl + ,` | Mở nhanh cửa sổ Cài đặt |
| `F1` | Mở Trung tâm Khám phá tính năng & Bản đồ hướng dẫn tương tác |
| `Ctrl + L` | Khóa ứng dụng ngay lập tức bằng mã PIN |
| `Ctrl + V` | Dán trực tiếp ảnh / bảng Excel / tệp từ Clipboard vào khung soạn thảo |
| `Esc` | Đóng tuần tự lớp phủ / menu / khung tìm kiếm / tắt chuông & thu nhỏ cuộc gọi đến |

---

## Góc kỹ thuật & Dành cho nhà phát triển

<details>
<summary><strong>Xem kiến trúc bảo mật, cấu trúc Monorepo và lệnh build từ mã nguồn</strong></summary>

### Nền tảng bảo mật & kỹ thuật
- **Mã hóa tại chỗ:** Cơ sở dữ liệu **SQLite3MultipleCiphers (ChaCha20-Poly1305)** mã hóa cấp trang + chỉ mục tìm kiếm **FTS5** tách kênh đọc/tìm kiếm WAL riêng; **Kho Media AES-256-GCM** phân khối `64 KiB`; niêm phong khóa bằng **Windows DPAPI**.
- **Cách ly Mini Apps:** Chạy trong `<iframe sandbox="allow-scripts allow-forms">` (opaque `null` origin), giao tiếp qua `window.Teza` SDK có kiểm soát quyền và xác thực chữ ký **Minisign Ed25519 + SHA-256**.
- **Nhật ký chẩn đoán ẩn danh (Tester):** Tắt mặc định; khi bật sẽ tự động lọc sạch token, cookie, đường dẫn người dùng, email và SĐT trước khi lưu cục bộ.
- Chi tiết kiến trúc hệ thống xem tại [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Yêu cầu môi trường build
- **Node.js 22+** và **pnpm 10+**
- **Rust stable** (target `x86_64-pc-windows-msvc`)
- **Microsoft Edge WebView2 Runtime**

### Cấu trúc Monorepo
- `crates/zalo-core`: Lõi giao thức mạng, mã hóa (`ParamCipher v2`, `signkey`, AES-CBC/GCM), DPAPI, phiên đăng nhập, dịch thuật, Google Drive E2EE, Relay client và SQLite + FTS5.
- `crates/teza-sqlite3mc`: Tích hợp tĩnh **SQLite3MultipleCiphers** (mã hóa cấp trang ChaCha20-Poly1305 + FTS5).
- `crates/teza-call`: Động cơ gọi thoại 1-1 thuần Rust (signaling, UDP ZRTP relay, Opus/RTP).
- `crates/teza-video`: Pipeline gọi video 1-1 thuần Rust (H.264/RTP/ZFrag/RTCP).
- `crates/teza-hub`: Máy chủ **Teza Mini Apps Hub** độc lập (Store, duyệt nhóm & GroupDB thời gian thực).
- `crates/litechat-relay`: Máy chủ Relay Proxy hai giao thức (`SOCKS5h` + `HTTP CONNECT`) cho mạng nội bộ.
- `apps/desktop`: Ứng dụng desktop Tauri v2 (`src-tauri` backend Rust + `src` React 19/TypeScript/Tailwind).
- `site`: Trang giới thiệu, [Privacy Policy](site/privacy.html) và [Terms of Service](site/terms.html) (GitHub Pages).

### Lệnh phát triển & kiểm thử

```powershell
# Cài đặt dependencies frontend
cd apps/desktop
pnpm install

# Chạy phát triển (Vite / Tauri Desktop)
pnpm dev
pnpm tauri dev

# Kiểm thử, kiểm tra kiểu & build frontend
pnpm test
pnpm exec tsc --noEmit
pnpm build

# Kiểm thử & clippy toàn bộ workspace Rust
cd ../..
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Đóng gói bộ cài Windows (.exe NSIS / .msi)
cd apps/desktop
pnpm tauri build
```

Khi chạy `pnpm dev`, mở [trang kiểm tra giao diện](http://localhost:1420/?view=appearance-lab) để so sánh sáu chủ đề bằng dữ liệu mẫu. Trang này chỉ có trong môi trường phát triển.

</details>

---

## Ghi nhận, Miễn trừ trách nhiệm & Giấy phép

### Ghi nhận nguồn mở (Acknowledgments)
- Dự án được viết mới bằng Rust và TypeScript, có tham khảo cấu trúc giao thức từ cộng đồng mã nguồn mở (gồm **`ctdozlite`** theo giấy phép `MIT OR Apache-2.0` và **`zca-js`** theo giấy phép `MIT`). Danh sách đầy đủ các thư viện và thông báo bản quyền bên thứ ba được ghi nhận tại [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Dự án **không** sao chép mã nguồn GPLv3 và **không** phân phối tệp đóng gói, khóa bí mật hay tài sản đồ họa độc quyền của bên thứ ba (xem thêm [docs/LEGAL_AND_SECURITY.md](docs/LEGAL_AND_SECURITY.md) và [SECURITY.md](SECURITY.md)).

### Miễn trừ trách nhiệm (Disclaimer)
- **Teza** là phần mềm **bên thứ ba không chính thức (unofficial client)**, phát triển độc lập cho mục đích nghiên cứu kỹ thuật và khả năng tương thích (*interoperability*), hoàn toàn **không** liên kết, tài trợ, xác nhận hay đại diện cho **Zalo / Công ty Cổ phần VNG**.
- Tên gọi và thương hiệu **"Zalo"** thuộc quyền sở hữu của chủ sở hữu hợp pháp tương ứng.
- Việc sử dụng ứng dụng khách bên thứ ba có thể không nằm trong phạm vi hỗ trợ chính thức của nền tảng gốc; người dùng tự chịu trách nhiệm tuân thủ Điều khoản dịch vụ (ToS) của nền tảng và không sử dụng phần mềm cho mục đích spam hay lạm dụng tự động hóa.

### Giấy phép (License)
Phân phối theo giấy phép kép **`MIT OR Apache-2.0`** — bạn có thể chọn tuân thủ theo một trong hai giấy phép:
- [MIT License (`LICENSE-MIT`)](LICENSE-MIT)
- [Apache License, Version 2.0 (`LICENSE-APACHE`)](LICENSE-APACHE)
- Thông báo bản quyền thư viện bên thứ ba: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
