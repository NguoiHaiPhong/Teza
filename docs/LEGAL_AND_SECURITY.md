# Kiểm kê Tuân thủ Bản quyền & Bảo mật (`Teza`)

Tài liệu này là checklist bắt buộc cho mọi giai đoạn phát triển và phát hành của **Teza** (khởi nguồn từ `litechat`).

## 1. Quy tắc Bản quyền & Giấy phép
1. **Giấy phép dự án:** Toàn bộ mã nguồn Teza trong monorepo được phân phối theo giấy phép kép **`MIT OR Apache-2.0`** ([`LICENSE-MIT`](../LICENSE-MIT) và [`LICENSE-APACHE`](../LICENSE-APACHE)).
2. **Không sao chép mã nguồn GPLv3:** Tuyệt đối không copy mã nguồn từ `tdesktop` hay bất kỳ dự án GPLv3 nào. Chỉ tham khảo nguyên lý UX/UI và kiến trúc phần mềm hiện đại rồi tự viết mới hoàn toàn bằng Rust và TypeScript/React.
3. **Không phân phối tài sản độc quyền bên thứ ba:**
   - Không đưa gói đóng gói web/desktop (`web-bundle/`, `app.asar`), APK/XAPK, `.so`, `.dex`, hay `.wasm` độc quyền vào repo.
   - Tính năng khớp lịch sử tệp cục bộ chỉ đọc ảnh/tài liệu thông thường trong thư mục người dùng chủ động chọn — tuyệt đối không đọc CSDL mã hóa hay khóa bảo mật của ứng dụng bên thứ ba.
4. **Ghi nhận đầy đủ thư viện & tham khảo nguồn mở:**
   - Duy trì tệp [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) (và `NOTICE` trong các crate con) ghi nhận rõ các dự án tham khảo nguồn mở (`ctdozlite`, `zca-js`) cùng các thư viện lõi (`Tauri`, `SQLite3MultipleCiphers`, `ring`, `opus-pure`, `React`, `Lucide`, và các crate `MPL-2.0` dùng nguyên bản).
   - Không nhúng bộ sticker hay tài sản đồ họa có bản quyền chưa được cấp phép vào mã nguồn/binary.
5. **Nhận diện thương hiệu độc lập & Miễn trừ trách nhiệm:**
   - Tên sản phẩm chính thức là **Teza** (tên monorepo/crate lịch sử là `litechat` / `zalo-core`), sử dụng logo và biểu tượng riêng, không gây nhầm lẫn là phần mềm chính thức của **Zalo / VNG**.
   - Công khai rõ tuyên bố miễn trừ trách nhiệm *unofficial client* trong `README.md` và `site/terms.html`.

## 2. Quy tắc Bảo mật & Kiểm soát Kỹ thuật

| Hạng mục | Thực trạng cần tránh | Chuẩn bắt buộc trong `Teza` |
| :--- | :--- | :--- |
| **Lưu trữ dữ liệu Windows** | Ghi dữ liệu vào thư mục cài đặt (`Program Files`) | Luôn dùng `%LOCALAPPDATA%\Teza\` (tự di trú từ `%LOCALAPPDATA%\litechat\` nếu có), trừ khi chỉ định `--data-dir`. |
| **Mã hóa CSDL & Media tại chỗ** | Lưu SQLite hoặc tệp cache dạng plaintext | Mã hóa CSDL cấp trang bằng **SQLite3MultipleCiphers (`ChaCha20-Poly1305`)** và Kho Media bằng **AES-256-GCM** (khối `64 KiB`). |
| **Khóa phiên, API Key & OAuth Token** | Lưu bí mật plaintext trong JSON hoặc log | Niêm phong bằng **Windows DPAPI** (`CryptProtectData`), ghi tệp nguyên tử (*atomic write*) và không ghi bí mật ra log. |
| **Sinh số ngẫu nhiên (`ParamCipher v2`)** | Dùng PRNG yếu seed bằng timestamp/PID | Bắt buộc dùng CSPRNG của hệ điều hành (`getrandom`). |
| **Local API / MCP** | Mở HTTP mở rộng `0.0.0.0`, `CORS *` hoặc không xác thực | Tắt mặc định; khi bật chỉ bind `127.0.0.1`, bắt buộc xác thực **Bearer Token**, phân quyền 2 trục (`T0–T3` / `S0–S2`) và yêu cầu duyệt hành động rủi ro. |
| **Hộp cát Mini Apps** | Cho iframe `allow-same-origin` hoặc chạy gói không xác thực | Bắt buộc `sandbox="allow-scripts allow-forms"`, CSP chặt, xác thực `channelToken`, kiểm định tĩnh 0 lỗi, xác thực chữ ký **Minisign Ed25519 + SHA-256** cho Store, và luôn xác nhận người dùng trước khi gửi tin/ảnh vào chat. |
| **Tự động tải tệp đính kèm** | Tự lưu/chạy tệp thực thi nguy hiểm | Chặn tuyệt đối các đuôi thực thi (`.exe`, `.msi`, `.bat`, `.ps1`, `.vbs`, `.lnk`, `.scr`...), kiểm tra trần dung lượng trước & trong khi tải, ghi tạm nguyên tử. |
| **Thông báo, Dialog & Auto-Start** | Spawn `powershell.exe` rời rạc | Dùng cửa sổ Tauri/Win32 trực tiếp, Windows Shell Dialog bản địa và Win32 Registry API (`HKCU\...\Run`, không cần Admin). |
| **Auto-Update Windows** | Cập nhật không chữ ký | Dùng Tauri Updater có xác thực chữ ký **Ed25519** (`latest.json.sig`). |
