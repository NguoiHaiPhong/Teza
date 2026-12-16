# Teza — Kiến trúc Hệ thống

## 1. Mục tiêu sản phẩm
**Teza** là ứng dụng nhắn tin desktop gọn nhẹ và ưu tiên bảo mật cục bộ cho Windows, kết hợp lõi **Rust** độc lập với giao diện **Tauri v2 + React 19 + TypeScript + Tailwind CSS** (WebView2 trên Windows 10/11).

- **Lưu trữ cục bộ (Windows):** Mặc định tại `%LOCALAPPDATA%\Teza\` (hỗ trợ `--data-dir` và `--profile <name>`, tự động di trú từ `%LOCALAPPDATA%\litechat\` nếu tồn tại); tuyệt đối không ghi dữ liệu người dùng vào thư mục cài đặt (`Program Files`).
- **Mã hóa tại chỗ (At-Rest):**
  - Lịch sử hội thoại & chỉ mục tìm kiếm không dấu: **SQLite3MultipleCiphers** (mã hóa cấp trang `ChaCha20-Poly1305` + `FTS5`).
  - Kho Media cục bộ (`MediaVault`): mã hóa theo khối `64 KiB` bằng **AES-256-GCM** có hạn mức LRU và tùy chọn đồng bộ **Google Drive E2EE** (`drive.file`).
  - Khóa phiên, khóa CSDL, API key dịch thuật/AI và OAuth token: niêm phong qua **Windows DPAPI** (`CryptProtectData`).

## 2. Cấu trúc Monorepo

```text
litechat/
├── Cargo.toml                  # Rust workspace root (resolver = "2", MIT OR Apache-2.0)
├── LICENSE-MIT / LICENSE-APACHE / THIRD_PARTY_NOTICES.md / SECURITY.md
├── crates/
│   ├── zalo-core/              # Giao thức mạng, crypto, DPAPI, SQLite FTS5, dịch thuật, GDrive E2EE, Relay client
│   ├── teza-sqlite3mc/         # Liên kết tĩnh SQLite3MultipleCiphers (ChaCha20-Poly1305 + FTS5)
│   ├── teza-call/              # Động cơ gọi thoại 1-1 thuần Rust (signaling, UDP ZRTP relay, Opus/RTP)
│   ├── teza-video/             # Pipeline gọi video 1-1 thuần Rust (H.264/RTP/ZFrag/RTCP)
│   ├── teza-hub/               # Máy chủ Teza Mini Apps Hub (Store, duyệt nhóm & GroupDB realtime)
│   └── litechat-relay/         # Máy chủ Relay Proxy hai giao thức (SOCKS5h + HTTP CONNECT)
├── apps/
│   └── desktop/                # Ứng dụng Tauri v2 Desktop (productName: Teza)
│       ├── package.json
│       ├── src/                # React 19 + TypeScript + Tailwind UI + i18n (vi/en/ko)
│       └── src-tauri/          # Tauri Commands, Event Delta Bus, MiniApp protocol, Capture/OCR, Local API/MCP
├── site/                       # Trang chủ, Privacy Policy & Terms of Service (GitHub Pages)
├── deploy/relay-windows/       # Script & hướng dẫn triển khai Relay nội bộ trên Windows
└── docs/
    ├── ARCHITECTURE.md
    ├── LEGAL_AND_SECURITY.md
    ├── OFFLINE_INSTALL.md
    └── GDRIVE_OAUTH_SETUP.md
```

## 3. Ranh giới IPC, Sandbox & Bảo mật

### Tauri IPC & Event Delta Bus (`core://delta`)
Mọi giao tiếp giữa Frontend (`WebView2`) và Backend Rust đi qua **Tauri Commands** định kiểu chặt và **Event Delta Bus** (`core://delta`, `core://auth-state`, `core://connection-status`), gồm các nhóm lệnh chính:
- **Xác thực & Phiên:** `auth_check_session`, `auth_start_qr`, `auth_logout`, quản lý đa cửa sổ pop-out và hồ sơ tài khoản cô lập (`AccountRuntime`).
- **Hội thoại & Tin nhắn:** tải phân trang, gửi văn bản/đính kèm (snapshot nguyên tử & tự thử lại), phản ứng, thu hồi, chuyển tiếp, nhắc hẹn, bình chọn, tìm kiếm toàn văn FTS5 và đồng bộ lịch sử điện thoại/tệp cục bộ.
- **Chụp ảnh màn hình & OCR:** cửa sổ phủ toàn cục (`teza-capture-overlay`), cửa sổ ghim nổi (`teza-pin-*`), AI Vision OCR (Antigravity CLI / Cloud API) và Windows OCR fallback.
- **Kho Media & Đồng bộ:** giao thức nội bộ `teza-media://` có token xác thực phiên, sao lưu `.tezabak` và đồng bộ Google Drive E2EE.

### Hộp cát Mini Apps (`teza-app://`)
- Mỗi Mini App chạy trong `<iframe sandbox="allow-scripts allow-forms">` (opaque `null` origin, CSP nghiêm ngặt `connect-src 'none'`), không truy cập trực tiếp `window.__TAURI__`, `localStorage` hay mạng ngoài.
- Giao tiếp qua `window.Teza` SDK → xác thực `channelToken` 256-bit → kiểm tra quyền chi tiết phía Rust (`commands/miniapps.rs`).
- Mọi thao tác gửi tin nhắn/ảnh ra hội thoại (`chat.postSummary`, `chat.postImage`) luôn đi qua hộp thoại xem trước để người dùng xác nhận trực tiếp.
- Gói tải từ Kho Mini App chính thức bắt buộc xác thực chữ ký **Minisign Ed25519** và mã băm **SHA-256**.

### Local API & MCP cho Trợ lý AI
- Mặc định tắt; khi bật chỉ lắng nghe trên loopback `127.0.0.1` với xác thực **Bearer Token** ngẫu nhiên lưu bằng DPAPI.
- Áp dụng ma trận phân quyền 2 trục (**Quyền Teza `T0–T3`** × **Quyền Hệ thống `S0–S2`**) cùng nhật ký kiểm toán và cơ chế duyệt từng hành động nhạy cảm trước khi thực thi.
