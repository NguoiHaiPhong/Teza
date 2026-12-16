<div align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="76" height="76" alt="Teza Logo" />
  <h1>Teza</h1>
  <p><strong>Ứng dụng nhắn tin desktop mã nguồn mở cho Windows — nhanh, mã hóa cục bộ, tích hợp AI &amp; Mini Apps</strong></p>

  <p>
    <a href="https://github.com/NguoiHaiPhong/Teza/releases/latest">
      <img src="https://img.shields.io/github/v/release/NguoiHaiPhong/Teza?style=flat-square&color=0091ff&label=Phiên%20bản" alt="Latest Release" />
    </a>
    <a href="LICENSE-MIT">
      <img src="https://img.shields.io/badge/Giấy%20phép-MIT%20OR%20Apache--2.0-10b981?style=flat-square" alt="License: MIT OR Apache-2.0" />
    </a>
    <img src="https://img.shields.io/badge/Nền%20tảng-Windows%2010%2F11%20x64-2563eb?style=flat-square" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Công%20nghệ-Rust%20%2B%20Tauri%20v2%20%2B%20React%2019-f59e0b?style=flat-square" alt="Rust + Tauri v2 + React 19" />
    <a href="https://github.com/NguoiHaiPhong/Teza/releases">
      <img src="https://img.shields.io/github/downloads/NguoiHaiPhong/Teza/total?style=flat-square&color=6366f1&label=Lượt%20tải" alt="Total Downloads" />
    </a>
  </p>

  <p>
    <a href="https://github.com/NguoiHaiPhong/Teza/releases/latest">Tải bản mới nhất</a> ·
    <a href="CHANGELOG.md">Lịch sử thay đổi</a> ·
    <a href="#cài-đặt-trên-máy-không-có-internet-offline--mạng-nội-bộ">Cài đặt Offline</a> ·
    <a href="docs/ARCHITECTURE.md">Kiến trúc hệ thống</a> ·
    <a href="docs/LEGAL_AND_SECURITY.md">Pháp lý &amp; Bảo mật</a> ·
    <a href="https://nguoihaiphong.github.io/Teza/privacy.html">Chính sách riêng tư</a>
  </p>
</div>

---

## Giới thiệu sản phẩm

**Teza** là ứng dụng nhắn tin desktop mã nguồn mở (**unofficial client**) dành cho Windows, tương thích giao thức **Zalo Web/PC** với lõi **Rust (`zalo-core`)** kết hợp giao diện **Tauri v2 + React 19 + TypeScript + Tailwind CSS**.

Thay vì tiêu tốn nhiều tài nguyên trình duyệt, Teza hướng tới trải nghiệm làm việc nhanh, bảo mật tại chỗ (**SQLite3MultipleCiphers ChaCha20-Poly1305**, **Kho Media AES-256-GCM**, **Windows DPAPI**), hỗ trợ mạng doanh nghiệp qua **Relay Proxy**, cùng loạt công cụ năng suất chuyên sâu: **Chụp ảnh màn hình toàn cục có Ghim & AI Vision OCR**, **Trợ lý AI & dịch thuật lô lớn**, **Hệ sinh thái Mini Apps hộp cát offline**, **Gọi thoại/Video 1-1** và **Sao lưu Google Drive mã hóa đầu cuối (E2EE)**.

> **Lưu ý:** Teza được phát triển từ nền tảng kỹ thuật `litechat`. Khi khởi chạy lần đầu, dữ liệu cục bộ từ `%LOCALAPPDATA%\litechat\` (nếu có) sẽ tự động di trú sang `%LOCALAPPDATA%\Teza\`.

---

## Tính năng nổi bật

### Nhắn tin, Đa cửa sổ & Tổ chức công việc
- **Giao diện 3 cột thích ứng & 5 chủ đề màu:** *Trắng sáng (Zalo)* *(mặc định cài mới)*, *Sáng dịu (Light)*, *Obsidian Vàng Kim*, *Night Blue*, *Dark Violet*; tùy chỉnh cỡ chữ (`Nhỏ / Vừa / Lớn`), mật độ hiển thị (`Thoáng / Gọn`), kéo chỉnh độ rộng cả **Danh sách hội thoại** lẫn **Bảng thông tin hội thoại (`280–560 px`)**.
- **Mở nhiều cửa sổ chat nổi (Pop-out):** Tách cùng lúc nhiều cuộc hội thoại thành cửa sổ độc lập để theo dõi song song.
- **Nhắn tin & cộng tác nhóm trọn vẹn:** Trích dẫn trả lời (`Ctrl + Click` hoặc nút nhanh), **Luồng trả lời (Thread)**, thả cảm xúc 300+ emoji & nhãn dán (*Sticker*), **Gọi thoại & Gọi video 1-1** (`teza-call` / `teza-video`), tạo **Bình chọn (Poll)**, **Nhắc hẹn (Reminder)**, **Bảng tin nhóm**, **Tin nhắn tự xóa (TTL)**, **Buzz**, kéo chuột chọn nhiều tin nhắn để chuyển tiếp/sao chép/thu hồi hàng loạt.
- **Lưu trữ & 3 chế độ hiển thị tin nhắn đã thu hồi:** Giữ bản lưu cục bộ của tin đã thu hồi kèm 3 chế độ hiển thị đồng bộ toàn app (**Hiện đầy đủ** / **Che nội dung như Zalo** có nút *Xem gốc* an toàn khi chia sẻ màn hình / **Ẩn hoàn toàn** khỏi luồng chat & tìm kiếm mà không xóa dữ liệu DB).
- **Tự động tải tệp `< 20 MB` & phục hồi gửi tệp Wi-Fi:** Tự động tải ngầm tài liệu văn phòng/PDF/ZIP dưới 20 MB vào `%USERPROFILE%\Downloads\Teza Received Files` (chặn tuyệt đối tệp thực thi nguy hiểm), mở trực tiếp tệp `.xls*`, và cơ chế snapshot + xoay `clientId` + hạ chunk tự động phục hồi lỗi mạng Wi-Fi (`112`).
- **Phân loại & Tìm kiếm siêu nhanh:** Thư mục mặc định + **Thư mục tùy chỉnh** (kéo sắp xếp, đồng bộ nhãn), hội thoại đã lưu trữ (*Archive*), **Trò chuyện ẩn khóa PIN**, tìm kiếm toàn văn không dấu SQLite FTS5 (`Ctrl + K`) ưu tiên tương tác gần nhất.

### Chụp ảnh màn hình toàn cục — Ghim màn hình & AI Vision OCR
- Hoạt động toàn cục từ bất kỳ ứng dụng Windows nào với phím tắt mặc định **`Ctrl + Shift + S`** (chụp ẩn Teza) và **`Ctrl + Alt + D`** (chụp kèm Teza — có thể tùy chỉnh trong Cài đặt).
- Tự nhận diện khung cửa sổ Windows, kính lúp `3.5×` kèm mã màu `#HEX`, thanh công cụ chữ L (thanh vẽ dọc cạnh phải gồm Chữ nhật, Elip, Mũi tên, Bút, Highlight, Làm mờ Mosaic, Chữ tiếng Việt IME; thanh thao tác ngang cạnh dưới).
- **Ghim ảnh nổi lên màn hình (`P`)** với thu phóng `40%–300%` và đổi độ mờ; **Chuyển tiếp ảnh chụp tới nhiều hội thoại (`F`)**; **AI Vision OCR tiếng Việt** giữ chuẩn dấu tiếng Việt (kèm nút chuyển nhanh sang Windows OCR).

### Trợ lý AI, Dịch thuật & Tự động hóa
- **Trợ lý AI đa động cơ:** Kết nối **Antigravity CLI (ACP)**, **Cloud API** (OpenAI-compatible / Gemini / Anthropic), hoặc **ZeroClaw**, hỗ trợ **MCP**, đọc/ghi **Obsidian Vault**, phân quyền 2 trục (`T0–T3` / `S0–S2`) và hộp thoại duyệt hành động rõ ràng.
- **Tin nhắn hẹn giờ:** Lên lịch gửi tin nhắn văn bản hoặc đính kèm tự động ngay trên máy.
- **Đa ngôn ngữ & Dịch hội thoại lô lớn:** Giao diện **Tiếng Việt**, **English**, **한국어**; dịch từng tin hoặc cả luồng hội thoại qua **Trợ lý AI**, **DeepL**, **Gemini**, **Azure Translator** với cơ chế gom lô dung lượng lớn.

### Hệ sinh thái Mini Apps hộp cát offline
- Chạy hoàn toàn trong `<iframe sandbox="allow-scripts allow-forms">` cách ly (opaque `null` origin), giao tiếp qua `window.Teza` SDK có kiểm soát quyền và hỗ trợ **Kho Mini App** xác thực chữ ký **Minisign Ed25519 + SHA-256**.
- **5 Mini App tích hợp sẵn:**
  1. **Đăng ký tăng ca (Manpower Daily `v2.3.0`):** Lưu Manpower chuẩn & lý do OT gợi ý, cập nhật gộp 1 tin duy nhất cho cả nhóm, xuất đúng mẫu Excel (`.xlsx`), **Copy ảnh**, **Xuất ảnh `.png`** và **Gửi ảnh báo cáo trực tiếp vào nhóm**.
  2. **Bảng tin Ghim (`v1.3.0`):** Ghim tin không giới hạn (độc lập trần 3 ghim), hỗ trợ cả Ghim cá nhân riêng tư và Bảng tin dùng chung cả nhóm kèm bình luận & nhảy về tin gốc.
  3. **Ghi chú hội thoại**, **Báo giá nhanh** và **Chia hóa đơn nhóm**.
- **Web App nhúng:** Ghim Notion, Jira, Google Drive hoặc cổng nội bộ ngay trên thanh bên Teza.

### Kho Media mã hóa, Đồng bộ & Bảo mật doanh nghiệp
- **Mã hóa tại chỗ toàn diện:** SQLite mã hóa cấp trang (**SQLite3MultipleCiphers ChaCha20-Poly1305**), Kho Media mã hóa khối `64 KiB` (**AES-256-GCM**), khóa phiên/API key niêm phong bằng **Windows DPAPI**, khóa ứng dụng bằng **mã PIN** (`Ctrl + L`).
- **Đồng bộ lịch sử & Sao lưu E2EE:** Đồng bộ lịch sử từ điện thoại, khớp ảnh/tệp cục bộ từ thư mục người dùng chọn, sao lưu/khôi phục tệp **`.tezabak`** cục bộ hoặc đồng bộ mã hóa đầu cuối lên **Google Drive** (chỉ xin quyền hẹp `drive.file` trong `Teza Vault/`).
- **Mạng nội bộ Relay & Auto-Update:** Định tuyến qua **Mạng Relay** (`SOCKS5` / `HTTP CONNECT` cùng máy chủ `litechat-relay`), tự khởi động cùng Windows (tùy chọn trong Cài đặt), thông báo nổi 4 góc màn hình, và tự động cập nhật xác thực chữ ký **Ed25519**.

---

## Cài đặt & Cập nhật

### Yêu cầu hệ thống
- **Hệ điều hành:** Windows 10 hoặc Windows 11 (64-bit).
- **Thành phần đi kèm:** SQLite mã hóa và TLS/Crypto đã đóng gói tĩnh trong Teza. **Microsoft Edge WebView2 Runtime** là thành phần bắt buộc (bộ cài tự tải khi có Internet). Máy Windows 10 đời cũ, LTSC hoặc Windows Server có thể cần thêm **Microsoft Visual C++ 2015–2022 Redistributable (x64)**.

### Tải và cài đặt
1. Truy cập trang [Releases mới nhất](https://github.com/NguoiHaiPhong/Teza/releases/latest).
2. Tải về tệp cài đặt Windows:
   - `Teza_<phiên_bản>_x64-setup.exe` *(khuyến nghị cài đặt cá nhân)*, hoặc
   - `Teza_<phiên_bản>_x64_en-US.msi` *(triển khai hàng loạt / GPO)*.
3. Chạy bộ cài và đăng nhập bằng cách quét mã QR từ ứng dụng Zalo trên điện thoại (Teza không yêu cầu mật khẩu).

### Cài đặt trên máy không có Internet (Offline / Mạng nội bộ)
Chuẩn bị sẵn 2 gói chính thức của Microsoft cùng bộ cài Teza trên máy có mạng:

| Thành phần cần chuẩn bị | Link tải trực tiếp (Microsoft) | Ghi chú |
| :--- | :--- | :--- |
| **Microsoft Edge WebView2 Runtime** *(Evergreen Standalone x64, ~280 MB)* | [Tải `MicrosoftEdgeWebView2RuntimeInstallerX64.exe`](https://go.microsoft.com/fwlink/?linkid=2124701) | Bắt buộc dùng **Standalone Installer**, không dùng Bootstrapper |
| **Visual C++ 2015–2022 Redistributable** *(x64, ~24.4 MB)* | [Tải `VC_redist.x64.exe`](https://aka.ms/vs/17/release/vc_redist.x64.exe) | Cần cho Windows 10 cũ, LTSC, Windows Server |

> Xem chi tiết thứ tự cài, lệnh kiểm tra Registry và script Silent Install tại [docs/OFFLINE_INSTALL.md](docs/OFFLINE_INSTALL.md) · Hướng dẫn máy chủ Relay nội bộ tại [deploy/relay-windows/README.md](deploy/relay-windows/README.md).

---

## Bảng phím tắt nhanh

| Phím tắt | Chức năng |
| :--- | :--- |
| `Ctrl + Shift + S` | Chụp ảnh màn hình toàn cục (ẩn Teza) — có thể đổi trong Cài đặt |
| `Ctrl + Alt + D` | Chụp ảnh màn hình toàn cục (kèm cửa sổ Teza) |
| `Ctrl + K` | Tìm kiếm nhanh hội thoại & tin nhắn toàn văn không dấu (SQLite FTS5) |
| `Ctrl + F` | Tìm kiếm tin nhắn trong hội thoại đang mở |
| `Ctrl + Click` | Mở nhanh trả lời trích dẫn cho tin nhắn |
| `Ctrl + 1` – `Ctrl + 9` | Chuyển nhanh giữa các thư mục trên thanh bên |
| `Alt + ↑` / `Alt + ↓` | Di chuyển giữa các cuộc hội thoại |
| `Ctrl + L` | Khóa ứng dụng ngay lập tức bằng mã PIN |
| `Ctrl + V` | Dán trực tiếp ảnh / bảng Excel / tệp từ Clipboard vào khung soạn thảo |
| `Esc` | Đóng tuần tự lớp phủ / menu / khung tìm kiếm / bảng phụ / chế độ chọn nhiều |

---

## Dành cho nhà phát triển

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
- `apps/desktop`: Ứng dụng desktop Tauri v2 (`src-tauri` backend Rust + `src` React/TypeScript/Tailwind).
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
