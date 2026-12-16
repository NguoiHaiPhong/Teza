# Chính sách Bảo mật (Security Policy)

## Phiên bản được hỗ trợ

Các bản vá bảo mật được phát hành trực tiếp trên nhánh `main` và bản phát hành (Release) mới nhất của **Teza Desktop**:

| Phiên bản | Hỗ trợ vá bảo mật |
| :--- | :---: |
| Bản mới nhất (`v0.14.x`) | ✅ Có |
| Các phiên bản cũ hơn | ❌ Vui lòng cập nhật qua Auto-Update hoặc trang Releases |

---

## Báo cáo lỗ hổng bảo mật

Nếu bạn phát hiện lỗ hổng bảo mật trong **Teza** (liên quan đến lưu trữ khóa DPAPI, mã hóa kho dữ liệu cục bộ/Google Drive, hộp cát Mini Apps, Local API/MCP, hoặc chữ ký Auto-Update), **vui lòng không đăng công khai chi tiết khai thác trên GitHub Issues**.

Thay vào đó, hãy gửi báo cáo riêng tư qua một trong hai kênh sau:
1. **GitHub Private Vulnerability Reporting** (tab **Security → Advisories → Report a vulnerability** trên repo `NguoiHaiPhong/Teza`), hoặc
2. **Email trực tiếp:** `h2pdual@gmail.com` với tiêu đề `[Teza Security] <mô tả ngắn>`.

Vui lòng đính kèm phiên bản Teza, các bước tái hiện và đánh giá mức độ ảnh hưởng (nếu có). Chúng tôi sẽ phản hồi xác nhận trong vòng **72 giờ**.

---

## Tổng quan mô hình bảo mật của Teza

- **Không có máy chủ trung tâm thu thập dữ liệu người dùng:** Mọi tin nhắn, chỉ mục tìm kiếm và kho media được lưu trực tiếp trên máy người dùng (`%LOCALAPPDATA%\Teza\`).
- **Bảo vệ dữ liệu tại chỗ (At-Rest Encryption):**
  - Cơ sở dữ liệu lịch sử SQLite mã hóa ở cấp trang bằng **SQLite3MultipleCiphers (ChaCha20-Poly1305)**.
  - Kho Media cục bộ mã hóa theo từng khối `64 KiB` bằng **AES-256-GCM**.
  - Khóa phiên, khóa CSDL, API key dịch thuật/AI và OAuth token được niêm phong bằng **Windows DPAPI** (`CryptProtectData`).
- **Sao lưu Google Drive mã hóa đầu cuối (E2EE):** Tùy chọn hoàn toàn, chỉ dùng phạm vi hẹp `drive.file` trong thư mục `Teza Vault/` và mã hóa AES-256-GCM từ Sync Passphrase (PBKDF2-HMAC-SHA256 `600.000` vòng) ngay trên máy trước khi tải lên.
- **Cách ly Mini Apps & Trợ lý AI:**
  - Mini Apps chạy trong `<iframe sandbox="allow-scripts allow-forms">` (opaque `null` origin, không `allow-same-origin`), giao tiếp qua RPC kiểm tra quyền và xác thực gói Kho bằng chữ ký **Minisign Ed25519** + **SHA-256**.
  - Local API / MCP chỉ lắng nghe trên `127.0.0.1` với xác thực Bearer token và cơ chế phân quyền theo tầng (`T0–T3` / `S0–S2`).
- **Xác thực cập nhật:** Bản phát hành Auto-Update được ký số bằng **Ed25519**.
