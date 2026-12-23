<div align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="80" height="80" alt="Teza Logo" />
  <h1>Teza</h1>
  <p><strong>Trải nghiệm nhắn tin Zalo trên Windows nhẹ hơn, giữ trọn ảnh cũ &amp; tin thu hồi, gửi tệp LAN không giới hạn, Buzz, VietQR, OCR tiếng Việt offline &amp; Trợ lý AI — 100% mã nguồn mở</strong></p>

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
    <a href="#so-sánh-nhanh-zalo-pc-gốc-vs-teza">So sánh với Zalo PC</a> ·
    <a href="#tính-năng-nổi-bật">Tính năng nổi bật</a> ·
    <a href="#cài-đặt--cập-nhật">Cài đặt &amp; Offline</a> ·
    <a href="CHANGELOG.md">Lịch sử thay đổi</a> ·
    <a href="docs/LEGAL_AND_SECURITY.md">Bảo mật &amp; Pháp lý</a>
  </p>
</div>

---

## Teza là gì?

**Teza** là ứng dụng nhắn tin Windows mã nguồn mở (*unofficial client*) tương thích tài khoản **Zalo Web/PC**, được xây dựng lại hoàn toàn bằng **Rust + Tauri v2 + React** để phục vụ **nhu cầu làm việc hằng ngày tốc độ cao**.

Bạn chỉ cần cài bộ cài gọn nhẹ (~10–15 MB) và **quét mã QR từ điện thoại** giống hệt Zalo PC — nhưng đổi lại là hàng loạt công cụ giải quyết trực diện những bất tiện quen thuộc khi làm việc trên Zalo PC: **không lo mất ảnh cũ**, **xem lại tin đã thu hồi**, **truyền tệp qua mạng LAN không giới hạn dung lượng**, **Buzz nhắc khẩn cấp**, **tạo mã VietQR ngay dưới tin nhắn**, **bôi đen chữ tiếng Việt trên ảnh không cần mạng**, **mở nhiều cửa sổ chat/ảnh song song** và **tích hợp Trợ lý AI**.

---

## So sánh nhanh: Zalo PC gốc vs Teza

| Nhu cầu thực tế hằng ngày | Zalo PC gốc | Teza |
| :--- | :--- | :--- |
| **Ảnh, video & tệp cũ** | Dễ bị hết hạn / không tải lại được trên PC | **Lưu cục bộ mã hóa vĩnh viễn** trên ổ đĩa bạn chọn + **kéo lại ảnh/tệp cũ trực tiếp từ điện thoại Android qua USB/Wi-Fi (ADB)** không cần root |
| **Tin nhắn đã thu hồi** | Mất hẳn nội dung ngay khi đối phương thu hồi | **Lưu lại bản gốc cục bộ** với **3 chế độ hiển thị**: *Hiện đầy đủ* / *Che lịch sự khi chia sẻ màn hình (bấm Xem gốc)* / *Ẩn hoàn toàn* |
| **Gửi tệp nặng trong công ty / văn phòng** | Giới hạn dung lượng & phải đẩy qua máy chủ đám mây | **Chia sẻ tệp qua mạng LAN** tốc độ nội bộ, **không giới hạn dung lượng**; tải 1 chạm giữa 2 máy Teza hoặc quét QR từ điện thoại |
| **Gọi gấp / nhắc chú ý ngay lập tức** | Không có tính năng rung cửa sổ | **Buzz** — gửi tín hiệu rung cửa sổ & âm báo khẩn cấp để đồng nghiệp chú ý ngay |
| **Chuyển khoản từ tin nhắn** | Phải copy tay STK sang ứng dụng ngân hàng | **Tự nhận diện STK + ngân hàng + số tiền** trong tin nhắn đến → mở mã **VietQR offline tức thì**, hoặc gõ `/stk` để gửi thẻ STK của bạn |
| **Copy chữ trên ảnh & chụp màn hình** | Phụ thuộc cloud; ít tùy biến cửa sổ ghim | **Live Text bôi đen chữ ngay trên ảnh** + **OCR tiếng Việt offline (~106 ms)** ngay trên CPU + **Chụp màn hình toàn cục có Ghim ảnh nổi (`Pin to Screen`)** |
| **Làm việc đa nhiệm / nhiều màn hình** | 1 cửa sổ chat duy nhất; giới hạn 3 tin ghim nhóm | **Mở nhiều cửa sổ chat nổi (Pop-out)** + **Cửa sổ xem ảnh/video độc lập có ghim luôn trên cùng** + **Ghim tin không giới hạn** |
| **Cuộc gọi đến khi đang bận** | Chỉ có **Nghe** hoặc **Từ chối** (phải chờ dừng chuông mới thao tác tiếp) | **Thu nhỏ & tắt chuông cuộc gọi đến** về thanh nổi gọn gàng để tiếp tục nhắn tin mà **không ngắt cuộc gọi** của người gọi |
| **Quyền riêng tư khi gõ & khóa máy** | Không tắt riêng được trạng thái đang soạn tin | **Tắt trạng thái "Đang soạn tin" độc lập 2 chiều**, **khóa nhanh bằng mã PIN (`Ctrl+L`)**, dữ liệu & kho media trên đĩa **mã hóa hoàn toàn** |
| **Công cụ văn phòng, AI & dịch thuật** | Chưa tích hợp | **Hẹn giờ gửi tin**, **Dịch hàng loạt cả hội thoại** (Việt–Anh–Hàn), **Trợ lý AI** (tóm tắt, soạn thảo, MCP/Obsidian), **Mini Apps** (tăng ca xuất Excel/PNG, báo giá, chia bill...) & ghim Web App (Notion/Jira) |
| **Mạng nội bộ bị chặn & sao lưu đa máy** | Cần mạng mở trực tiếp tới Zalo | Hỗ trợ **Mạng Relay nội bộ**, **bộ cài Offline**, và **sao lưu đa máy lên Google Drive cá nhân mã hóa đầu cuối (E2EE)** |
| **Trọng lượng & tính minh bạch** | Bộ cài & mức tiêu thụ nặng (Electron), mã nguồn đóng | Lõi **Rust + Tauri v2** (~10–15 MB), **100% mã nguồn mở**, không quảng cáo, không máy chủ trung gian lưu tin nhắn |

---

## Tính năng nổi bật

### 1. Không bao giờ lo mất ảnh cũ, lịch sử hay tin nhắn đã thu hồi
- **Kho lưu trữ cục bộ mã hóa vĩnh viễn:** Tự động lưu lịch sử tin nhắn và tự tải sẵn tệp công việc dưới `20 MB` (chặn tuyệt đối tệp thực thi nguy hiểm) vào thư mục bạn chọn; đổi ổ lưu kho media linh hoạt bất cứ lúc nào.
- **Khôi phục ảnh/video/tệp cũ từ điện thoại Android (ADB — không cần root):** Kéo trực tiếp media Zalo cũ từ điện thoại qua cáp **USB (8 luồng song song)** hoặc **Wi-Fi ADB**, giữ nguyên định dạng `.jxl` tiết kiệm ổ cứng và tự giải mã mượt khi xem/lưu.
- **3 chế độ hiển thị tin nhắn đã thu hồi:** Giữ nguyên dữ liệu trong máy nhưng tùy biến cách hiển thị: *Hiện đầy đủ*, *Che nội dung như Zalo* (an toàn khi chiếu màn hình, bấm **Xem gốc** khi cần) hoặc *Ẩn hoàn toàn*.
- **Sao lưu & đồng bộ nhiều máy riêng tư (E2EE):** Xuất/khôi phục toàn bộ dữ liệu bằng 1 tệp `.tezabak` cục bộ, hoặc đồng bộ mã hóa đầu cuối qua chính **Google Drive cá nhân** (chỉ xin quyền hẹp `drive.file` trong thư mục `Teza Vault/`).

### 2. Giao tiếp nhanh & công cụ văn phòng thực chiến
- **Buzz (Nhắc khẩn cấp):** Gửi tín hiệu rung cửa sổ kèm âm báo giúp đồng nghiệp/đối tác chú ý ngay lập tức khi có việc gấp.
- **Chia sẻ tệp qua mạng LAN không giới hạn dung lượng:** Gửi nhiều tệp hoặc cả thư mục tốc độ mạng nội bộ không qua máy chủ đám mây; tự nhận diện đồng nghiệp đang dùng Teza cùng LAN để **tải 1 chạm ngay trong khung chat**, hoặc hiện **mã QR** để điện thoại/máy khác tải qua trình duyệt.
- **Tự nhận diện STK ngân hàng & VietQR Offline tức thì:** Tự động bắt số tài khoản, ngân hàng, số tiền và nội dung chuyển khoản ngay dưới tin nhắn đến để bật mã QR quét chuyển tiền mà không cần gọi API ngoài; lưu sẵn tài khoản cá nhân để gửi nhanh bằng lệnh `/stk`.
- **Chụp màn hình toàn cục, Ghim ảnh nổi & OCR tiếng Việt Offline:**
  - Chụp từ mọi ứng dụng Windows với **`Ctrl + Shift + S`** (ẩn Teza) hoặc **`Ctrl + Alt + D`** (kèm Teza), tự bám khung cửa sổ, kính lúp `3.5×` kèm mã màu `#HEX`, vẽ mũi tên/chữ tiếng Việt/làm mờ Mosaic, chuyển tiếp tới nhiều hội thoại (`F`).
  - **Ghim ảnh nổi trên màn hình (`P`)** với thu phóng `40%–300%` và chỉnh độ mờ để đối chiếu số liệu.
  - **Bôi đen & copy chữ trực tiếp trên ảnh (Live Text)** nhờ bộ **OCR tiếng Việt Offline (~106 ms, PP-OCRv5)** tự tải ngầm chạy cục bộ trên CPU (hỗ trợ thêm AI Vision OCR & Windows OCR).
- **Đa cửa sổ thực thụ & cộng tác nhóm trọn vẹn:**
  - Tách nhiều **cửa sổ chat nổi (Pop-out)** và **cửa sổ xem ảnh/video độc lập (`Teza Media Viewer`)** có nút **Ghim luôn trên cùng** để vừa xem tài liệu vừa nhắn tin.
  - Đầy đủ **Gọi thoại & Video 1-1**, **Luồng trả lời (Thread)**, **Bình chọn**, **Nhắc hẹn**, **Bảng tin nhóm**, **Tin nhắn tự xóa (TTL)**, **Hẹn giờ gửi tin**, **Đặt tên gợi nhớ đồng bộ cả trong nhóm chung**, **Cảm xúc cộng dồn & xem rõ ai đã thả**, **Kéo chuột chọn nhiều tin nhắn**, dán bảng Excel đẹp và tự phục hồi gửi tệp khi mạng Wi-Fi chập chờn (`112`).

### 3. Quyền riêng tư chủ động & ít bị làm phiền
- **Thu nhỏ & tắt chuông cuộc gọi đến:** Bấm thu nhỏ, bấm ra ngoài hoặc nhấn `Esc` để tắt chuông lập tức và tiếp tục thao tác trên Teza mà không từ chối cuộc gọi của đối phương.
- **Ẩn/hiện trạng thái "Đang soạn tin" 2 chiều:** Tự do tắt báo *đang gõ* gửi đi và/hoặc ẩn nhãn *đang gõ* của người khác.
- **Khóa ứng dụng nhanh bằng mã PIN (`Ctrl + L`)** & **Trò chuyện ẩn khóa PIN:** Khóa ngay màn hình chat khi rời bàn làm việc; toàn bộ lịch sử, media và thông tin phiên trên máy đều được mã hóa tại chỗ.
- **Chạy tốt trong mạng công ty / nhà máy hạn chế Internet:** Hỗ trợ định tuyến qua **Mạng Relay nội bộ** (`litechat-relay`) và hướng dẫn cài đặt hoàn toàn **Offline**.

### 4. Trợ lý AI, Dịch đa ngôn ngữ, Tìm kiếm siêu tốc & Mini Apps
- **Trợ lý AI đa động cơ:** Kết nối **Antigravity CLI (ACP)**, **Cloud API** (OpenAI-compatible / Gemini / Anthropic) hoặc **ZeroClaw** để tóm tắt hội thoại, hỗ trợ soạn thảo, kết nối **MCP** & **Obsidian Vault** với cơ chế phân quyền và duyệt hành động rõ ràng.
- **Dịch đa ngôn ngữ cả hội thoại theo lô lớn:** Giao diện **Tiếng Việt / English / 한국어**; dịch từng tin hoặc cả cuộc hội thoại qua **Trợ lý AI**, **DeepL**, **Gemini**, **Azure Translator**.
- **Tìm kiếm cụm từ chính xác siêu tốc (`Ctrl + K`):** Tìm ngay tại thanh bên cả hội thoại lẫn tin nhắn nhiều năm (khớp cụm từ liền kề, không dấu/có dấu ưu tiên đúng dấu tiếng Việt).
- **5 Mini App văn phòng tích hợp sẵn & Web App nhúng:**
  - *Đăng ký tăng ca (Manpower Daily)* xuất bảng Excel `.xlsx`, copy/gửi ảnh báo cáo PNG sắc nét vào nhóm; *Bảng tin Ghim không giới hạn* (vượt trần 3 tin); *Ghi chú hội thoại*; *Báo giá nhanh*; *Chia hóa đơn nhóm*.
  - Ghim sẵn **Notion, Jira, Google Drive** hoặc cổng nội bộ ngay trên thanh bên.
- **Tùy biến giao diện thoải mái:** 5 chủ đề màu (*Trắng sáng Zalo*, *Sáng dịu*, *Obsidian Vàng Kim*, *Night Blue*, *Dark Violet*), cỡ chữ, mật độ, kéo chỉnh độ rộng thanh bên, thông báo nổi 4 góc và xem **Lịch sử phiên bản** ngoại tuyến ngay trong Cài đặt.

---

## Minh bạch trước khi dùng

Để bạn yên tâm và có kỳ vọng chính xác ngay từ đầu:
- **Hoạt động song song an toàn:** Đăng nhập bằng mã QR từ điện thoại giống Zalo Web/PC (không cần nhập mật khẩu); mọi dữ liệu lịch sử & media lưu cục bộ đều nằm trên máy của bạn và được mã hóa.
- **Tập trung cho công việc (Chat 1-1 & Nhóm):** Teza không tích hợp mạng xã hội (Nhật ký/Khoảnh khắc) và hiện tập trung vào gọi thoại/video 1-1 (chưa hỗ trợ gọi nhóm nhiều người).
- **Phần mềm bên thứ ba mã nguồn mở:** Không thu thập dữ liệu người dùng, không quảng cáo và không có máy chủ trung gian lưu tin nhắn; toàn bộ mã nguồn đều công khai để kiểm chứng.

---

## Cài đặt & Cập nhật

### Cài đặt nhanh (3 bước)
1. Tải bản mới nhất tại **[Releases mới nhất](https://github.com/NguoiHaiPhong/Teza/releases/latest)**:
   - `Teza_<phiên_bản>_x64-setup.exe` *(khuyến nghị cài đặt cá nhân)*, hoặc
   - `Teza_<phiên_bản>_x64_en-US.msi` *(triển khai hàng loạt / IT GPO)*.
2. Chạy bộ cài trên **Windows 10 / 11 (64-bit)** *(hỗ trợ tự cập nhật có xác thực chữ ký số cho các phiên bản sau)*.
3. Mở Teza và **quét mã QR bằng Zalo trên điện thoại** để bắt đầu sử dụng.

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
| `Ctrl + 1` – `Ctrl + 9` | Chuyển nhanh giữa các thư mục trên thanh bên |
| `Alt + ↑` / `Alt + ↓` | Di chuyển nhanh giữa các cuộc hội thoại |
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
