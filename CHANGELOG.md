# Lịch sử phát hành Teza

Mọi thay đổi đáng chú ý của Teza Desktop được ghi nhận chi tiết theo từng phiên bản dưới đây. Nội dung của mỗi phiên bản cũng được tự động đính kèm vào trang GitHub Release và hộp thoại Auto-Update trong ứng dụng.

## [0.14.40] - 2026-12-23

### Sửa lỗi màn hình đen trên `Teza Media Viewer`
- **Cấp đầy đủ phân quyền Tauri v2 cho cửa sổ xem ảnh độc lập (`media-viewer`):** Bổ sung `capabilities/media-viewer.json` (`core:default` và quyền cửa sổ) để cửa sổ nhận được sự kiện `core://media-viewer-update` và `core://media-viewer-clear` mỗi lần mở ảnh tiếp theo sau khi ẩn cửa sổ, xử lý triệt để lỗi chỉ hiển thị nền đen `#0b0e14`.
- **Tự phục hồi trạng thái & báo lỗi ảnh rõ ràng:** Tự động đồng bộ lại trạng thái từ backend khi cửa sổ xem ảnh hiện lại (`visibilitychange`/`focus`), ghi nhận lỗi đăng ký sự kiện vào nhật ký chẩn đoán thay vì bỏ qua im lặng, bọc cửa sổ xem ảnh bằng `AppErrorBoundary`, thêm trạng thái báo lỗi + nút **Thử lại** khi ảnh hỏng/hết hạn, và thêm unit test xác thực capability để chống tái diễn.

## [0.14.39] - 2026-12-22

### Tăng cường bảo mật & toàn vẹn dữ liệu (Audit 3 đợt)
- **Bảo vệ truyền tệp mạng LAN (LAN Share):** Chặn lỗ hổng ghi tệp/chèn đường dẫn từ mã tệp không hợp lệ (`file_meta.id`), tắt chuyển hướng HTTP tự động chống SSRF, ràng buộc danh sách tệp/thư mục đã chọn qua hộp thoại hệ thống và khóa thao tác khi ứng dụng đang khóa mật khẩu.
- **Giữ nguyên Mark-of-the-Web cho Excel chứa Macro & khóa mật khẩu chặt chẽ hơn:** Bắt buộc gắn `:Zone.Identifier` cho mọi định dạng Excel có thể chứa macro (`.xls`, `.xlsm`, `.xlsb`, `.xltm`, `.xlam`), đổi `teza-media://` sang `cache-control: no-store` để không lưu đệm media rõ lên đĩa, ẩn MiniApp nhúng & đóng popup thông báo khi khóa mật khẩu, dừng sạch LAN Share/beacon khi đăng xuất hoặc hết phiên.
- **Ẩn danh nhật ký lỗi chuẩn hơn & toàn vẹn SQLite:** Chặn rò rỉ chuỗi mật khẩu/JSON có dấu ngoặc và đường dẫn tên người dùng có khoảng trắng trong `error_log.rs`, sửa nút Xóa log hoạt động cả khi tắt ghi log; lưu `msg_ts` riêng trong `gdrive_deleted_messages` để xóa/hết hạn tin cũ không làm tụt preview hay mất số chưa đọc của tin mới, giữ nguyên `ts` & người gửi trong chỉ mục tìm kiếm `messages_fts`, và thêm bảo vệ `account_epoch` chống đăng xuất nhầm khi chuyển tài khoản.

### Hoàn thiện giao diện Chat Cá nhân (1-1) & Hội thoại Nhóm
- **Thực thi quyền nhóm ngay trên khung soạn tin:** Hiển thị thanh thông báo khóa khi nhóm bật *"Chỉ trưởng/phó nhóm gửi tin"* (`lock_send_msg`), ẩn nút tạo bình chọn khi khóa bình chọn (`lock_create_poll`) và kiểm tra quyền khi ghim tin (`lock_create_post`).
- **Đồng nhất Tên gợi nhớ (`alias`) & thao tác nhóm:** Áp dụng đồng nhất tên gợi nhớ cho Album ảnh, Luồng trả lời (`ReplyThreadPanel`), bộ lọc tin đã ghim và trích dẫn ngoài trang; bổ sung quyền **Xóa với mọi người** cho trưởng/phó nhóm trên Album ảnh, tự lật thanh thả cảm xúc khi ở sát mép trên, cho phép nhấn avatar nhóm để mở thông tin nhóm, nén header gọn hơn ở cửa sổ hẹp, bật chỉ báo cùng mạng LAN cho nhóm và cập nhật trạng thái online theo phút trong Ngăn thông tin.

### Ổn định `Teza Media Viewer`, Unread/Scroll, Đồng bộ ADB 8 luồng & CI
- **Media Viewer độc lập & danh sách tin chưa đọc:** Sửa tranh chấp sự kiện khi đóng/mở nhanh tránh phát tiếng video ẩn, đồng bộ theme tối/cỡ chữ trên cửa sổ ảnh độc lập, bỏ qua bộ đệm trang cũ khi có tin chưa đọc mới hơn để không bỏ sót vạch chưa đọc, sửa lỗi nháp tên gợi nhớ khi chuyển nhanh giữa 2 hồ sơ người dùng và bịt các race `mark_read`.
- **Đồng bộ ADB 8 luồng, LAN Share & quy trình phát hành:** Quản lý toàn bộ luồng tải/ghi ADB bằng `JoinSet` để hủy sạch tức thì khi dừng, kiểm tra phiên tài khoản trước khi commit SQLite, tự fallback `sync:RECV` khi luồng `tar` chỉ trích xuất một phần, cache IP LAN giảm gọi DNS lặp, chặn chạy trùng tắt dịch vụ lúc thoát ứng dụng, hỗ trợ đổi tên nhóm thuần số, cập nhật trạng thái offline bạn bè chuẩn xác hơn và tối ưu workflow `release.yml`.

## [0.14.38] - 2026-12-22

### Cửa sổ xem ảnh & video độc lập (`Teza Media Viewer`)
- **Mở ảnh/video ở cửa sổ riêng không che khung chat:** Nhấn vào ảnh hoặc video trong hội thoại giờ sẽ mở bằng cửa sổ riêng tái sử dụng `Teza Media Viewer` (tự nhớ kích thước hợp lý, phóng to/xoay/OCR chọn chữ trên ảnh/lưu ảnh/chuyển tiếp/tải cả album đầy đủ), có nút **Ghim luôn trên cùng** và tự ẩn nhanh khi đóng hoặc nhấn `Esc`.
- **An toàn phiên & tùy chọn linh hoạt:** Tự động đóng sạch cửa sổ xem ảnh khi khóa PIN, đăng xuất, hết phiên hoặc thoát ứng dụng; hỗ trợ **Đi tới tin nhắn** ngay trên cửa sổ chính mà vẫn giữ cửa sổ ảnh mở, và cho phép bật/tắt chế độ mở cửa sổ riêng trong **Cài đặt → Giao diện**.

### Nâng cấp giao diện tin nhắn mới chưa đọc (cả 5 theme)
- **Thanh phân cách & pill tin mới rõ ràng, dễ nhận diện:** Nâng cấp thanh phân cách tin chưa đọc trong khung chat thành dải nhấn toàn chiều rộng có đường kẻ gradient `2px` và pill viền tương phản cao (tách biệt rõ với nhãn ngày trên cả `zalo-light`, `light`, `triforce`, `night-blue`, `dark`); nâng cấp nút cuộn xuống khi có tin mới thành pill hiển thị rõ số tin (`X tin mới`).
- **Dòng hội thoại chưa đọc nổi bật hơn ở Sidebar:** Bổ sung nền nhấn nhẹ, vạch nhấn cạnh trái, tăng chênh lệch độ đậm/màu chữ tiêu đề, tô màu nhấn mốc giờ và tăng độ tương phản badge chưa đọc (kể cả hội thoại tắt thông báo và chế độ thu gọn).

### Sửa triệt để lỗi nhảy cuộn lên trên khi chuyển hội thoại rồi quay lại
- **Chốt chính xác trạng thái đã đọc & chống đồng bộ ngược:** Sửa điều kiện đo vị trí sau khi danh sách ảo hóa render xong, cho phép tự đánh dấu đã đọc khi người dùng chủ động cuộn đọc tới tin cuối (kể cả lúc cửa sổ chưa focus hoặc ngay khi rời hội thoại đã đọc tới cuối), đồng thời thêm lớp bảo vệ ở cả Rust lẫn frontend ngăn các lượt đồng bộ danh sách hội thoại đang chạy song song ghi đè ngược `unread_count`.
- **Giữ ổn định vị trí cuộn của danh sách ảo hóa:** Khóa neo đáy ngay trước khi nạp cache hội thoại đã đọc, gắn `threadId` cho cửa sổ ảo hóa `VirtualizedTimelineRows` (hủy timer reconcile cũ khi đổi phòng), phân biệt thao tác cuộn lên thật của người dùng với việc giãn chiều cao bất đồng bộ khi ảnh tải xong, và chặn kích hoạt nhầm tải lịch sử cũ lúc vừa chuyển hội thoại.

## [0.14.37] - 2026-12-22

### Giao diện Cài đặt mới gọn gàng & ít phải cuộn
- **Chia 4 nhóm thanh điều hướng & tách 3 mục chuyên biệt:** Mở rộng khung Cài đặt, phân nhóm thanh bên trái thành *Tài khoản & Bảo mật*, *Hiển thị & Tương tác*, *Dữ liệu & Đồng bộ*, *Mở rộng & Hệ thống*, đồng thời tách riêng **Bảo mật & Khóa**, **Phím tắt** và **Đồng bộ & Sao lưu** để tìm nhanh trong 1 chạm.
- **Thanh sub-tab ngang dính cố định (`SubTabBar`):** Chia gọn nội dung dài trong *Lưu trữ & Media*, *Đồng bộ & Sao lưu*, *Giao diện*, *Thông báo*, *Quyền riêng tư Zalo*, *Bảo mật & Khóa* và *Hệ thống*; ô tìm kiếm Cài đặt (`Ctrl+F`) và các lối tắt (như `Ctrl+L`, khôi phục Google Drive) tự động mở đúng cả tab lẫn sub-tab tương ứng.

### Trình xem Lịch sử phiên bản (Changelog) ngoại tuyến
- **Xem mô tả đầy đủ mọi phiên bản ngay trong ứng dụng:** Bổ sung tab **Cài đặt → Hệ thống → Lịch sử phiên bản** (kèm nút mở nhanh ngay cạnh số phiên bản `Teza vX.Y.Z`), nhúng trực tiếp ở tầng Rust để hoạt động 100% ngoại tuyến mà không tăng dung lượng gói JS khởi động; hỗ trợ lọc nhanh theo tên tính năng (như `ADB`, `VietQR`, `LAN`) hoặc số phiên bản và đánh dấu phiên bản **Đang dùng**.
- **Hiển thị "Có gì mới" cả khi nâng cấp thủ công:** Khi cập nhật bằng bộ cài `.exe`/`.msi` tải tay, Teza tự đối chiếu changelog nhúng để hiển thị bảng tóm tắt tính năng mới đúng 1 lần duy nhất.

### Tăng tốc đồng bộ ADB USB & bỏ giới hạn quét 250.000 tin media
- **8 luồng tải song song qua cáp USB (4 luồng qua Wi-Fi ADB):** Tận dụng băng thông USB Type-C / USB 3.0 kèm hàng đợi gộp transaction SQLite `512` mục.
- **Quét lịch sử media không giới hạn bằng streaming SQLite:** Loại bỏ trần `250.000` tin nhắn khi quét & đối chiếu media ở cả đồng bộ ADB và khớp thư mục cục bộ.

### Sửa lỗi đồng bộ & hiển thị thông tin tài khoản tại "Hồ sơ cá nhân"
- **Hiển thị ngay tên & ảnh đại diện sau khi đăng nhập QR hoặc mở lại ứng dụng:** Làm mới đầy đủ hồ sơ cá nhân ngay sau khi xác nhận quét QR, phát sự kiện `core://profile-updated` lên giao diện khi luồng nền làm mới phiên, đồng bộ ngược vào `session.json` khi xem Hồ sơ cá nhân, và loại bỏ tình trạng hiển thị *"Tài khoản Teza"* hoặc *"Chưa đăng nhập"* dù tài khoản đã đăng nhập.

## [0.14.36] - 2026-12-21

### Tăng tốc vượt bậc đồng bộ ảnh/tệp Android qua ADB
- **Lưu nguyên bản ảnh `.jxl` vào Kho Media mã hóa:** Không còn chuyển đổi hàng loạt hàng chục nghìn ảnh `.jxl` sang JPEG/PNG trong lúc kéo từ Android — giảm mạnh thời gian đồng bộ và tiết kiệm dung lượng lưu trữ. Ảnh vẫn hiển thị mượt trong WebView2 nhờ giải mã theo yêu cầu qua giao thức `teza-media://`, đồng thời tự động chuyển đổi sang JPEG/PNG khi người dùng **Lưu ảnh**, **Lưu tất cả** hoặc **Chuyển tiếp ảnh**.
- **Gộp transaction SQLite & bỏ fsync từng tệp khi nhập hàng loạt:** Bổ sung `stage_bulk_relinked_bytes` và `commit_media_objects_batch` gom tối đa 64 mục trong 1 transaction SQLite (kèm trạng thái loại trừ Google Drive và alias thumbnail), loại bỏ nút cổ chai đĩa cứng khi nhập hàng chục nghìn ảnh.
- **Tùy chọn kéo nhanh qua luồng `tar` vào thư mục tạm trên PC (rút điện thoại sớm):** Bổ sung chế độ truyền 1 luồng `tar` duy nhất qua ADB (trình giải nén POSIX ustar + GNU LongName + PAX thuần Rust), chỉ trích xuất đúng các tệp khớp lịch sử chat vào bucket phẳng chống lỗi `MAX_PATH`/ký tự NTFS cấm, tự dọn tệp tạm an toàn và tự động chuyển về `sync:RECV` nếu thiết bị cũ không hỗ trợ `exec:tar`.
- **Cải thiện độ ổn định ADB:** Ưu tiên tự chọn đúng thiết bị có quyền đọc thư mục Zalo khi có nhiều thiết bị ADB cùng cắm, bỏ qua tệp rỗng `0 byte`, và tự tạm dừng rõ ràng khi đầy ổ đĩa hoặc mất kết nối cáp USB/Wi-Fi ADB.

### Hộp thoại Cập nhật & "Có gì mới" (What's New) trực quan hơn
- **Định dạng ghi chú phát hành sạch đẹp trong hộp thoại Cập nhật:** Nới rộng cửa sổ `UpdateModal`, hiển thị rõ tiêu đề, danh sách, chữ đậm, mã lệnh, ngày phát hành, nút **Để sau**, và tự động ẩn phần hướng dẫn cài đặt Offline thừa khỏi hộp thoại Auto-Update trong ứng dụng.
- **Tự hiện bảng "Có gì mới" 1 lần sau khi cập nhật xong:** Sau khi cài đặt bản mới và mở lại ứng dụng, Teza hiển thị tóm tắt tính năng mới đúng 1 lần (không làm phiền người cài mới và không bị cửa sổ WebApp nhúng che khuất).

### Nhật ký lỗi ẩn danh cục bộ (tùy chọn nâng cao dành cho Tester)
- **Tắt mặc định, chỉ lưu cục bộ khi Tester bật:** Bổ sung thẻ **Nhật ký lỗi ẩn danh cục bộ (Tester)** trong **Cài đặt → Hệ thống** (tìm nhanh qua ô tìm kiếm Cài đặt) để ghi nhận Rust panic, lỗi JS chưa bắt, lỗi render React (`AppErrorBoundary`) và lỗi kỹ thuật ADB đã phân loại (`bug` / `protocol_drift` tách biệt với sự cố môi trường/đầy ổ).
- **Lọc sạch dữ liệu nhạy cảm & báo lỗi 1 chạm:** Tự động che đường dẫn người dùng (`C:\Users\<user>`), query/fragment URL, header `Cookie`/`Authorization`, token, email, chuỗi hex dài và UID/SĐT dài; cho phép xem trước danh sách đã lọc, **Sao chép báo cáo** (dùng cả khi offline), **Báo lỗi GitHub** điền sẵn hoặc **Xóa nhật ký**.

## [0.14.35] - 2026-12-21

### Chia sẻ tệp trực tiếp qua mạng nội bộ (LAN)
- **Truyền nhận tệp tốc độ LAN không qua máy chủ đám mây:** Bổ sung tính năng **Chia sẻ tệp qua mạng LAN** (Gửi & Nhận bằng mã QR trình duyệt cho mọi thiết bị cùng Wi-Fi/LAN và thẻ **tải 1 chạm** giữa hai máy dùng Teza ngay trong khung chat), hỗ trợ chọn nhiều tệp/thư mục, quản lý phiên gửi đang mở và theo dõi tiến độ tải trực tiếp.
- **Menu đồng cấp Đính kèm (Zalo) & Chia sẻ LAN thông minh theo độ rộng cửa sổ:** Nút kẹp giấy trong khung soạn mở menu đồng cấp cho phép chọn **Đính kèm tệp / hình ảnh (Zalo)** hoặc **Chia sẻ tệp qua mạng LAN** (hiển thị nhãn nhận diện khi đối phương đang trực tuyến cùng LAN); khi thu hẹp cửa sổ khiến thanh công cụ trải lên dòng trên, cả hai nút được tách trực tiếp lên hàng công cụ trên để thao tác 1 chạm.

### Sửa tên nhóm & đổi ảnh nhóm nhanh
- **Đổi tên nhóm trực tiếp ngay cạnh avatar trên thanh tiêu đề chính:** Bổ sung nút bút chì cạnh tên nhóm (đồng bộ giao diện với đổi tên gợi nhớ người dùng, hiển thị cho trưởng/phó nhóm hoặc mọi thành viên khi nhóm không khóa đổi tên) cùng hộp thoại **Đổi tên nhóm** hỗ trợ `Enter` lưu / `Esc` hủy và kiểm tra giới hạn 100 ký tự.
- **Sửa tên nội tuyến & đổi ảnh đại diện nhóm ngay đầu bảng thông tin hội thoại `(i)`:** Cho phép chỉnh tên nhóm tại chỗ và bấm biểu tượng máy ảnh trên avatar nhóm để cập nhật ảnh đại diện nhanh mà không cần cuộn sâu vào mục quản trị nhóm.

### Tự nhận diện số tài khoản ngân hàng & mở thẻ VietQR tức thì
- **Chip VietQR ngay dưới tin nhắn chứa thông tin chuyển khoản:** Tự động nhận diện offline số tài khoản, tên ngân hàng, số tiền (`500k`, `1.5tr`, `2.500.000đ`, `350 nghìn`...), chủ tài khoản và nội dung chuyển khoản trong tin nhắn đến (lọc chặt các chuỗi nhiễu như dung lượng tệp `MB`/`KB`, ngày tháng, URL, SĐT thường và thẻ LAN).
- **Modal VietQR thuần offline:** Bấm chip để dựng mã VietQR SVG tức thì không cần gọi API ngoài, cho phép sao chép nhanh STK, chỉnh trực tiếp số tiền/nội dung CK, sao chép ảnh hoặc tải thẻ PNG.

### Sửa lỗi đồng bộ Tên gợi nhớ, Trả lời kèm tệp & Trạng thái hoạt động
- **Tên gợi nhớ bền vững sau Refresh & hiển thị đồng nhất trong nhóm chung:** Sửa lỗi phân trang/fallback `/api/alias/list/v2` → v1 tránh bị cắt cụt xóa alias khi làm mới, hủy cache danh bạ ngay sau khi đổi tên, lưu cục bộ tên gợi nhớ cho cả thành viên nhóm chưa từng nhắn riêng (giữ nguyên tên Zalo gốc khi xóa alias), và hiển thị đồng bộ tên gợi nhớ trong bong bóng tin nhắn nhóm, trích dẫn, cảm xúc, danh sách thành viên, `@mention`, tin ghim và bảng luồng phản hồi.
- **Trả lời tin nhắn kèm tệp giữ nguyên trích dẫn & tự đóng thanh trả lời:** Khắc phục lỗi khi trả lời một tin nhắn (kể cả tin tệp) rồi đính kèm tệp kèm lời nhắn khiến lời nhắn bị mất trích dẫn và thanh *Đang trả lời...* bị treo mãi; giờ đây lời nhắn được gửi đúng trích dẫn trước khi tải tệp và tự đóng thanh trả lời trong mọi trường hợp.
- **Trạng thái trực tuyến & "Truy cập ... trước" chính xác hai chiều:** Bổ sung nhịp báo hoạt động chuẩn Zalo (`api/social/profile/ping` định kỳ khi đang tương tác & `api/social/profile/deactive` khi thoát/đăng xuất), hợp nhất danh sách `onlines` với `lastActionTime`, làm mới định kỳ 75 giây kèm tự hạ trạng thái khi đối phương rời mạng, và cập nhật tức thời khi nhận tin mới, đang gõ, đã xem hoặc tín hiệu Teza LAN.

## [0.14.34] - 2026-12-21

### Đồng bộ ảnh, video & tệp từ điện thoại Android qua ADB (không cần root)
- **Kéo trực tiếp media Zalo cũ từ Android vào kho mã hóa PC:** Bổ sung thẻ **Đồng bộ ảnh/video/tệp từ điện thoại Android (ADB)** trong **Cài đặt → Lưu trữ → Đồng bộ lịch sử điện thoại**, hỗ trợ cả cáp USB lẫn **Gỡ lỗi không dây (Wi-Fi ADB)** ngay trên Android 11–14 mà không cần root và không tạo tệp tạm trên điện thoại hay ổ đĩa PC.
- **Khớp định danh chuẩn Zalo Android & giải mã JXL ngay trong RAM:** Tự động đối chiếu ảnh, video, `cacheimg` và tệp đính kèm theo quy tắc ánh xạ của Zalo Android (`md5(attachment_url + cli_msg_id)`, `md5(url)`, `base36(md5(url))`, tiền tố `<32-hex>_` và thư mục `group_<id>`) cho cả luồng ADB lẫn luồng **Khớp thư mục cục bộ**; kéo chọn lọc chỉ các mục chưa có trên PC qua **4 luồng TCP ADB `sync:RECV` song song**, tự giải mã ảnh `.jxl` sang JPEG/PNG rồi mã hóa lưu thẳng vào Media Vault.
- **Linh hoạt phạm vi & tự tải công cụ ADB chính chủ:** Cho phép **Quét & Đối chiếu** trước khi kéo (hiển thị số lượng khớp và dung lượng ước tính), lọc theo mốc thời gian (**30 ngày / 3 tháng / 1 năm / Tất cả**), loại dữ liệu (**Ảnh / Video / Tệp**) hoặc chọn riêng **từng hội thoại cụ thể**, kèm nút **Dừng / tiếp tục lại không tải trùng** và nút tải tự động bộ **Android Platform Tools (~7 MB)** chính chủ từ Google nếu máy chưa cài sẵn `adb`.
- **Mặc định chỉ lưu cục bộ trên PC (tùy chọn bật/tắt đồng bộ Google Drive):** Các ảnh/media cũ kéo về qua ADB mặc định được gắn cờ loại trừ đồng bộ đám mây (`cloud_excluded = 1`) để tránh làm đầy dung lượng Google Drive; người dùng có thể bật công tắc **Đồng bộ ảnh/tệp kéo từ ADB lên Google Drive** bất cứ lúc nào nếu muốn sao lưu lên Drive.

## [0.14.33] - 2026-12-19

### Quyền riêng tư trạng thái đang soạn tin
- **Tách riêng 2 công tắc trong Cài đặt → Quyền riêng tư Zalo:** Cho phép bật/tắt độc lập **Cho người khác thấy tôi đang soạn tin** (chặn gửi sự kiện `typing_send` ở cả khung soạn lẫn tầng bridge) và **Hiển thị khi người khác đang soạn tin** (ẩn nhãn đang soạn ở thanh bên và tiêu đề hội thoại), hỗ trợ tìm nhanh trong Cài đặt và tự đồng bộ tức thì giữa cửa sổ chính với các cửa sổ chat tách riêng.

### Trải nghiệm cuộc gọi thoại & video
- **Âm chờ gọi đi (Outgoing Ringback):** Tự phát âm chờ chuẩn 425 Hz (tút 1s / nghỉ 3s) khi bắt đầu quay số hoặc chờ bên kia bắt máy cho cả gọi thoại và gọi video, tự dừng khi kết nối hoặc kết thúc, tôn trọng cài đặt tắt âm thông báo và khóa PIN.
- **Kéo thả thanh cuộc gọi nổi & thanh cuộc gọi đến đã thu nhỏ:** Bổ sung tay nắm kéo vị trí thanh cuộc gọi bằng chuột hoặc phím mũi tên (**Home** / nhấp đúp để đặt lại vị trí giữa), tự giữ trong khung cửa sổ và tự đảo bảng chọn thiết bị âm thanh lên trên khi kéo gần mép dưới.

### Tự động tải ngầm gói OCR tiếng Việt (PP-OCRv5 Offline)
- **Sẵn sàng sao chép chữ trên ảnh mà không hiện hộp thoại làm phiền:** Khi mở Teza (sau 4 giây để không ảnh hưởng tốc độ khởi động), nếu chưa cài gói **PP-OCRv5 + Microsoft ONNX Runtime (~25 MB)**, Teza tự động tải ngầm và kiểm tra SHA-256 ở nền (tôn trọng cấu hình Relay/Proxy).
- **Dự phòng tự tải khi mở ảnh trong Lightbox:** Nếu lúc mở ứng dụng chưa có mạng hoặc gói đang tải dở, khi mở ảnh trong `MediaLightbox` sẽ tiếp tục/chờ tải ngầm 1 luồng duy nhất và tự động kích hoạt lớp chọn chữ **Live Text** ngay khi cài xong, giữ chế độ cục bộ (`local_vi_installed_only`) cho quét tự động để không gửi ảnh ra dịch vụ đám mây.

## [0.14.32] - 2026-12-18

### Tối ưu hiệu năng toàn diện: mượt tối đa trên cơ sở dữ liệu lịch sử lớn
- **Tách riêng 3 kênh kết nối SQLite WAL cố định & nới rộng page cache:** Tách hoàn toàn kênh đọc hội thoại **`chat`** (`48 MiB` lịch sử / `12 MiB` metadata), kênh tìm kiếm **`search`** chuyên dụng (`192 MiB` giữ ấm toàn bộ chỉ mục FTS5 mã hóa ChaCha20) và `3` slot nền (`pool`) — loại bỏ triệt để tình trạng mở hội thoại hoặc tải danh sách hội thoại bị đứng chờ khi đang tìm kiếm, đồng thời không còn xả/nạp lạnh cache định kỳ gây khựng.
- **Tăng tốc tìm kiếm FTS5 gấp 5–6 lần & hủy tức thì khi gõ tiếp:** Tối ưu lại truy vấn FTS5 và quét chuỗi con bằng CTE gọn `16 byte/dòng` (`WITH fts_sorted / sub_hits AS MATERIALIZED`) kèm kiểm chứng `(thread_id, msg_id)` chống `rowid` cũ, giải mã theo lô 32 dòng với DTO `SearchPreview`, và ngắt truy vấn SQLite ngay qua `progress_handler` (`search_cancel`) + hàng đợi `createSearchQueue` (nhấn **Enter** tìm ngay).
- **Mở hội thoại & chuyển qua lại gần như tức thì (0 ms):** Bổ sung bộ nhớ đệm LRU trong RAM cho `32` hội thoại mở gần nhất (`threadPageCache`) tự đồng bộ thời gian thực theo `core://delta` và đối soát ngầm không gây nháy trắng; tối ưu `VirtualizedTimelineRows` mount thẳng từ dòng cuối ngay frame đầu tiên và gom kiểm tra mở hội thoại vào `load_thread_page_bundle` kèm tìm kiếm nhắc hẹn theo index `GLOB`.
- **Gỡ triệt để các cơ chế bóp hiệu năng khi ẩn khay hệ thống / nhàn rỗi:** Giữ WebView2 chính luôn ở chế độ `NORMAL` (kèm bảo vệ khôi phục tại `WindowEvent::Focused(true)`, cuộc gọi đến, cửa sổ chat tách riêng và chụp màn hình), dừng xả bộ đệm ảnh/sticker/SQLite/OCR khi ẩn xuống khay hệ thống; khôi phục làm nóng sẵn cửa sổ chụp màn hình (`prewarm_overlay_window`) và giữ ấm cửa sổ thông báo để thao tác chụp màn hình và hiện thông báo tức thì.
- **Nới rộng bộ nhớ đệm phương tiện & giao diện:** Tăng ngân sách `mediaCache` lên `160 MiB` (`800` mục, ảnh đơn tối đa `24 MiB`), cache tên hội thoại chuẩn hóa bằng `WeakMap` (`createThreadTitleScorer`), tăng giới hạn cache thành viên nhóm (`100`), kho media máy chủ (`32`), bản dịch (`2.000`), sticker và WebApp giữ ấm (`6` tab / `30` phút); sửa lỗi tranh chấp thứ tự OCR trên trình xem ảnh `MediaLightbox`.

## [0.14.29] - 2026-12-17

### Khóa ứng dụng Teza bằng mã PIN: luôn dễ tìm & lưu bền vững
- **Luôn hiển thị nút Khóa ứng dụng ở thanh dọc bên trái & Menu chính (`☰`):** Không còn ẩn nút ổ khóa khi chưa đặt mã PIN — nếu đã bật mã PIN sẽ **khóa ngay lập tức** (kèm phím tắt **`Ctrl+L`**), còn nếu chưa bật sẽ tự mở thẳng tới mục **Đặt mã khóa PIN** để thiết lập trong 1 chạm.
- **Lối tắt Khóa PIN ngay trong tab Quyền riêng tư:** Bổ sung thẻ trạng thái **Khóa ứng dụng bằng mã PIN** ngay đầu mục **Cài đặt → Quyền riêng tư Zalo** giúp bật/quản lý hoặc khóa ngay mà không cần tìm xuống tab cuối.
- **Lưu cấu hình mã PIN bền vững ở tầng hệ thống (`passcode.json`):** Bổ sung lệnh lưu/đọc nguyên tử (`app_get_passcode_config`, `app_save_passcode_config`) trong thư mục dữ liệu gốc của Teza và tự động di chuyển cấu hình cũ từ `localStorage` sang — không còn bị mất mã PIN hoặc biến mất nút khóa khi chuyển giữa bản thử nghiệm/bản cài đặt hay khi làm mới bộ đệm WebView2.

## [0.14.28] - 2026-12-17

### Bôi đen & sao chép chữ trực tiếp trên ảnh (Live Text như Zalo PC)
- **Tự động nhận diện chữ ngay khi mở ảnh trong Lightbox:** Khi mở ảnh bằng trình xem ảnh (`MediaLightbox`) và đã cài gói **VN Offline (PP-OCRv5 + Microsoft ONNX Runtime)**, Teza tự quét nền sau `220 ms` kèm bộ nhớ đệm LRU (`24` ảnh) và trả về tọa độ chuẩn hóa cho từng dòng chữ (hỗ trợ cả Windows OCR).
- **Lớp chữ SVG trong suốt khóa theo phóng to / kéo / xoay:** Rê chuột trực tiếp lên chữ trong ảnh để bôi đen với con trỏ `I-beam` mượt mà; nhấn **`Ctrl+C`** thông minh tự chép đoạn chữ đang bôi đen (hoặc chép ảnh nếu chưa bôi đen), kèm nút bật/tắt **`T`**, nút **Chép toàn bộ chữ** và tùy chọn trong menu chuột phải.

### Tìm kiếm cụm từ chính xác & tìm trực tiếp trong thanh bên
- **Tìm kiếm cụm từ liền kề `%có không%` ưu tiên đúng dấu tiếng Việt:** Nâng cấp truy vấn FTS5 toàn cục và trong hội thoại sang khớp cụm từ liền kề (`"t1" + "t2"*`), loại bỏ kết quả rời rạc/đảo vị trí; khi gõ có dấu tiếng Việt vẫn giữ kết quả liền kề không dấu để không sót tin nhắn nhưng xếp toàn bộ tin khớp đúng dấu lên đầu tiên.
- **Tìm hội thoại + tin nhắn hợp nhất ngay dưới ô *"Tìm hội thoại, tin nhắn, SĐT..."*:** Tách rõ 2 mục **Hội thoại** (khớp tên/tên gợi nhớ/SĐT, gọn 8 dòng đầu kèm *Xem thêm*) và **Tin nhắn** (debounce `180 ms`, tô sáng đoạn ngữ cảnh khớp cụm từ có dấu/không dấu & Choseong tiếng Hàn, tôn trọng hội thoại ẩn và chế độ ẩn tin đã thu hồi).
- **Duyệt kết quả mượt mà & định tuyến `Ctrl+K`:** Bấm vào kết quả tin nhắn nhảy thẳng tới đúng tin nhắn trong khung chat mà **giữ nguyên từ khóa và danh sách kết quả bên trái** để xem tiếp các tin khác; **`Ctrl+K`** focus thẳng vào ô tìm kiếm thanh bên (tự chuyển về hộp thoại `QuickSearchModal` ở cửa sổ chat rời, thanh bên thu gọn hoặc màn hình Danh bạ/Mini App).

### Cảm xúc chuẩn Zalo PC: thả nhiều loại, bấm cộng dồn & xem rõ ai đã thả
- **Thả nhiều loại icon & bấm liên tiếp cộng dồn (`×2`, `×3`, `×5`...):** Bấm bất kỳ icon nào trên thanh 7 icon dùng gần nhất hoặc bảng mở rộng `+` đều cộng dồn tức thì (0ms optimistic UI, xếp hàng tuần tự tránh lệch khi bấm nhanh hoặc trùng WebSocket echo) mà không xóa mất các loại icon khác đã thả và không tự đóng sập thanh chọn khi vừa bấm.
- **Giữ vùng kích hoạt gọn gàng & nút gỡ cảm xúc rõ ràng:** Thanh 7 icon dùng gần nhất chỉ hiện khi rê chuột vào đúng vùng bong bóng tin nhắn nhận được (không hiện trên tin nhắn của chính mình và không bật khi rê khoảng trống ngoài dòng); bổ sung nút **`✕` (Bỏ tất cả cảm xúc của bạn)** ngay cạnh thanh hover và trong bảng chi tiết để đồng bộ đúng lệnh gỡ `rType=-1` của máy chủ Zalo.
- **Xem chi tiết ai đã thả đầy đủ (cả tin lịch sử & album ảnh):** Trích xuất và lưu trữ `reaction_actors` ngay từ lịch sử tin nhắn trong `zalo-core`; rê chuột vào pill cảm xúc hiện tooltip tên người thả tức thì (`Bạn, Minh Anh, Hùng và 2 người khác`); bấm vào pill mở bảng **Biểu cảm** gộp **1 dòng / 1 người** ở tab *Tất cả*, hiện đầy đủ tên gợi nhớ + avatar trong chat 1-1 lẫn nhóm, hỗ trợ bấm mở nhanh hồ sơ và đồng bộ trọn vẹn lên **`PhotoAlbumBubble`**.

## [0.14.27] - 2026-12-17

### OCR Tiếng Việt Offline siêu tốc (PP-OCRv5 + Microsoft ONNX Runtime)
- **Nhận diện chính xác 100% dấu ghép tiếng Việt ngay trên CPU (~106 ms):** Tích hợp bộ model **PP-OCRv5 mobile tinh chỉnh riêng cho tiếng Việt toàn dòng** chạy qua lõi **Microsoft ONNX Runtime (`onnxruntime.dll` C++ chính chủ)** nạp động lúc chạy — nhanh hơn hàng chục lần so với gửi ảnh lên AI, chuẩn từng dấu ghép (`ế, ệ, ữ, ợ, ẳ, ẵ, ặ...`) trên cả nền sáng lẫn nền tối, và giữ nguyên cột bảng bằng ký tự tab.
- **Tải theo nhu cầu (~25 MB), không làm nặng bộ cài & 0 MB RAM khi nhàn rỗi:** Chỉ tải một lần khi bấm **VN Offline** (có thanh tiến trình trực tiếp, hỗ trợ Relay/Proxy và kiểm tra toàn vẹn **SHA-256 kép** cho cả gói nén lẫn DLL/model); tự động giải phóng phiên ONNX sau 3 phút nhàn rỗi, khi ẩn xuống khay hệ thống hoặc thoát app.
- **Thanh chuyển 3 chế độ OCR & chống ghi đè kết quả cũ:** Cho phép chuyển linh hoạt **VN Offline / AI Vision / Windows** ngay trên khung chụp màn hình & ảnh ghim, kèm bộ đếm tuần tự loại bỏ tình trạng kết quả OCR cũ ghi đè lên ảnh mới.

### Thu nhỏ / Tắt chuông cuộc gọi đến không cần hủy cuộc gọi
- **Tiếp tục thao tác trên Teza khi không muốn nghe và cũng không muốn từ chối:** Bổ sung nút **Thu nhỏ & tắt chuông**, nút tắt chuông riêng trên hộp thoại, hỗ trợ bấm ra nền ngoài hoặc nhấn **`Esc`** để tắt chuông lập tức và thu gọn về **thanh nổi nhỏ gọn phía trên cùng** (tương thích cả chế độ WebApp) mà không gửi lệnh hủy tới người gọi.
- **Linh hoạt hoàn toàn:** Từ thanh nổi có thể bấm **Nghe máy**, **Từ chối**, **Mở rộng**, mở hội thoại người gọi hoặc bấm **`×`** để ẩn hoàn toàn thanh thông báo; mọi cuộc gọi mới đến (`call_id` khác) sẽ tự động hiện và đổ chuông lại bình thường.

### Đặt tên gợi nhớ & Gửi nhanh số tài khoản kèm mã VietQR Offline
- **Đặt tên gợi nhớ mọi nơi như Zalo PC:** Hỗ trợ sửa và xóa tên gợi nhớ trực tiếp từ thanh tiêu đề hội thoại, menu chuột phải và cửa sổ Hồ sơ người dùng (`EditAliasModal`), giữ nguyên tên gốc song song.
- **Gửi nhanh số tài khoản & VietQR Offline (`/stk`):** Lưu trữ danh sách tài khoản ngân hàng an toàn trong SQLite mã hóa, hỗ trợ 59 ngân hàng Việt Nam, sinh mã **NAPAS EMVCo VietQR 100% offline** (hỗ trợ cả số tài khoản dài với QR V9/V10), gửi nhanh qua nút công cụ hoặc lệnh gõ **`/stk`**.

### Tối ưu sâu mức tiêu thụ RAM (Đợt 1 & Đợt 2)
- **Tách và nạp lười toàn bộ cửa sổ phụ:** Giảm gói khởi động chính `index.js` xuống chỉ còn **3.63 kB**; không còn nạp trước ẩn cửa sổ chụp màn hình khi mở máy; tự hủy cửa sổ chụp màn hình sau 120s và cửa sổ thông báo sau 45s không dùng kèm xóa ngay bitmap trên canvas.
- **Hạ mức RAM WebView2 & SQLite bản địa:** Gọi trực tiếp `ICoreWebView2_19::SetMemoryUsageTargetLevel(LOW)` và `PRAGMA shrink_memory` khi ẩn xuống khay hệ thống hoặc ẩn tab WebApp; giảm trần WAL reader pool (`4 → 2`) và bộ đệm SQLite (`120 MB → 24 MB`).
- **Giới hạn LRU theo dung lượng byte:** Áp trần bộ nhớ cho cache media (`24 MB / 250 mục`, hạ còn `4 MB` khi thu xuống khay), cache sticker runtime, cache thành viên nhóm và bản dịch.

### Cải tiến giao diện, Tìm nhanh `Ctrl+K` & Cấu trúc mã nguồn
- **Khung soạn thảo tự thích ứng & thu nhỏ cửa sổ giữ hội thoại đang mở:** Đưa nút Tin nhắn nhanh & Ghi âm vào menu gọn; khi ô nhập bị hẹp `< 2×` vùng công cụ thì tự đưa thanh công cụ lên dòng trên và mở rộng các nút ra ngoài; khi thu nhỏ cửa sổ Teza dưới `640px` sẽ ưu tiên giữ nguyên cuộc hội thoại đang active thay vì ẩn mất.
- **Sửa triệt để tìm nhanh `Ctrl+K` ở tầng SQL:** Lọc trực tiếp hội thoại ẩn và tin nhắn đã thu hồi ngay trong truy vấn FTS5 SQL, tránh bỏ sót kết quả hợp lệ và tăng tốc tìm kiếm.
- **Tái cấu trúc mô-đun `App.tsx`:** Tách 5 thành phần độc lập (`AppRail`, `ThreadSidebar`, `ChatInfoDrawer`, `AppContextMenus`, `AppToastBanners`) giúp kiểm soát trạng thái và bảo trì ổn định hơn.

## [0.14.26] - 2026-12-16

### Mini App Đăng ký tăng ca (Manpower Daily) `v2.3.0` — Copy, Xuất & Gửi ảnh báo cáo vào nhóm
- **Bỏ xuất CSV, thay bằng bộ 3 thao tác ảnh PNG sắc nét:**
  - **Copy ảnh (`Teza.ui.copyImage`):** vẽ bảng báo cáo *Manpower Control Daily* 100% offline trên `<canvas>` tỷ lệ `2×` (nền trắng, rộng `1720 px`, giữ chuẩn bố cục Excel gồm bảng tóm tắt *Sản xuất / VP*, thẻ KPI tổng, màu `SUB Total` `#DCE6F1`, `TOTAL / SUM` `#F2F2F2`, tô đỏ `Bal < 0`, tự động xuống dòng cho lý do OT dài và phần chú giải) rồi sao chép trực tiếp vào Clipboard Windows bản địa để dán tức thì bằng `Ctrl+V`.
  - **Xuất ảnh `.png` (`Teza.ui.exportImage`):** lưu ảnh báo cáo PNG độ phân giải cao qua hộp thoại *Save As* bản địa của Windows (giữ nguyên tính năng xuất bảng tính Excel `.xlsx`).
  - **Gửi ảnh vào nhóm (`Teza.chat.postImage`):** mở hộp thoại xem trước ảnh PNG kèm chú thích tùy chọn (có thể để trống) và tự động focus nút **Gửi ảnh vào hội thoại** để người dùng xác nhận 1 chạm, gửi ảnh trực tiếp vào nhóm Zalo kèm cơ chế tự thử lại chống lỗi Wi-Fi.
- **Bảo mật & Tự động nâng cấp:** kiểm tra chặt magic header PNG, giới hạn kích thước tối đa `8 MiB / 8192×8192 px`, chặn gửi thật trong Sandbox Preview, và tự động nâng cấp liền mạch từ `2.2.0` → `2.3.0` cho các nhóm đã cài bản mẫu built-in ngay khi mở Mini App.

### Tùy chọn 3 chế độ hiển thị tin nhắn đã thu hồi
- **Tách riêng hiển thị khỏi lưu trữ gốc (không xóa dữ liệu trong máy):** bổ sung 3 chế độ ngay dưới mục *Lưu trữ tin nhắn đã thu hồi* trong **Cài đặt → Lưu trữ** và nút chuyển nhanh trong **Bảng thông tin hội thoại → Thiết lập hội thoại**:
  - **Hiện đầy đủ *(mặc định)*:** giữ nguyên nội dung gốc kèm huy hiệu `Đã thu hồi` nếu đã lưu.
  - **Che nội dung (an toàn khi chia sẻ màn hình):** hiển thị gọn như Zalo (*«Tin nhắn đã được thu hồi»*), che cả khung trích dẫn và ẩn khỏi tìm kiếm; bấm **`Xem gốc`** để hé lộ tạm từng tin riêng lẻ và **`Ẩn lại`** ngay trên bong bóng tin.
  - **Ẩn hoàn toàn:** ẩn hẳn tin nhắn đã thu hồi khỏi luồng chat chính, luồng trả lời (`ReplyThreadPanel`), tìm kiếm trong chat và tìm nhanh (`Ctrl+K`), kèm gợi ý **`Hiện lại`** 1 chạm nếu toàn bộ tin đang tải đều bị ẩn hoặc khi nhảy vào trích dẫn của tin đang ẩn.
- **Đồng bộ tức thì giữa mọi cửa sổ:** thay đổi chế độ hiển thị tự cập nhật đồng bộ sang toàn bộ cửa sổ chat nổi (pop-out).

## [0.14.25] - 2026-12-16

### Chụp ảnh màn hình toàn cục phong cách Zalo PC — Ghim màn hình & AI Vision OCR
- **Chụp màn hình bất cứ lúc nào từ mọi ứng dụng Windows:** Hỗ trợ phím tắt toàn cục (Global Hotkey) hoạt động ngay cả khi Teza đang thu gọn xuống khay hệ thống hoặc không active, mở lớp phủ toàn màn hình không viền (`teza-capture-overlay`) khởi động tức thì không chớp trắng.
- **Tự động bám cửa sổ, kính lúp & thanh công cụ chữ L chuẩn Zalo PC:**
  - Tự nhận diện khung cửa sổ Windows khi rê chuột kèm kính lúp phóng đại `3.5×` và mã màu `#HEX`.
  - Bố cục thanh công cụ tách đúng phong cách Zalo PC: **thanh vẽ dọc bên cạnh phải** (Chữ nhật, Elip, Mũi tên, Bút vẽ, Bút nhớ, Làm mờ/che thông tin Mosaic đã sửa lỗi lệch hệ tọa độ, Chữ hỗ trợ gõ tiếng Việt IME, Hoàn tác/Làm lại + bảng nét/màu) và **thanh thao tác ngang bên cạnh dưới** (OCR, Ghim màn hình `P`, Lưu tệp `Ctrl+S`, Chép ảnh & đóng `Ctrl+C`, Hủy `Esc`, **Chuyển tiếp tới nhiều hội thoại bất kỳ `F`**, Đính kèm `Shift+Enter`, Gửi ngay `Enter` hoặc nháy đúp trong vùng chọn).
- **Ghim ảnh chụp lên màn hình (Pin to Screen):** Hỗ trợ ghim nhiều ảnh chụp nổi trên mọi cửa sổ, kéo di chuyển tự do, lăn chuột phóng to/thu nhỏ `40%–300%`, đổi độ mờ `100% / 65%`, trích xuất chữ (OCR), chuyển tiếp, sao chép hoặc lưu trực tiếp từ cửa sổ ghim.
- **Nhận diện chữ tiếng Việt chính xác bằng AI Vision OCR:** Ưu tiên dùng **AI Vision** (Antigravity CLI ACP hỗ trợ khối ảnh đa phương thức trực tiếp & Cloud API `image_url`, tuân thủ chặt chính sách Relay/Isolated) giúp giữ trọn dấu tiếng Việt thay vì phụ thuộc vào Windows OCR vốn thiếu gói `vi-VN`, kèm nút chuyển đổi nhanh `AI Vision / Windows` ngay trên khung kết quả OCR.
- **Tùy chỉnh phím tắt chụp ảnh không xung đột Zalo PC:** Đổi phím tắt mặc định sang **`Ctrl+Shift+S`** (chụp ẩn Teza) và **`Ctrl+Alt+D`** (chụp kèm Teza) để tránh đụng `Ctrl+Alt+S` của Zalo PC; bổ sung bộ ghi phím tắt trực tiếp kèm kiểm tra xung đột hệ thống ngay trong **Cài đặt → Hệ thống → Phím tắt**.

### Dịch thuật bằng Trợ lý AI & Gửi theo lô dung lượng lớn
- **Thêm động cơ dịch bằng Trợ lý AI:** Cho phép chọn trực tiếp **Antigravity CLI**, **Cloud API** hoặc **ZeroClaw** ngay trong cài đặt Dịch thuật để dịch hội thoại và soạn thảo đa ngôn ngữ không cần phụ thuộc duy nhất khóa DeepL.
- **Gom lô dịch lớn thông minh:** Mở rộng gói dịch nhiều tin nhắn trong một lượt tối ưu theo giới hạn ngữ cảnh (**DeepL tới 50 tin / 80 KB**, **AI tới 80 tin / 16.000 ký tự**) giúp dịch lịch sử hội thoại nhanh, mượt và tiết kiệm yêu cầu hơn.

### Khắc phục lỗi gửi tệp `Lỗi giao thức (112)` trên mạng Wi-Fi
- **Snapshot tệp nguyên tử (`≤ 16 MB`):** Đọc cố định dữ liệu tệp vào bộ nhớ trước khi tải lên giúp đảm bảo `totalSize` luôn khớp 100% dung lượng thực, loại bỏ lỗi `112` khi tệp Excel `.xlsx` đang mở bị tự lưu hoặc đọc từ OneDrive/SMB.
- **Cơ chế thử lại tải tệp tối ưu cho mạng Wi-Fi:**
  - Khóa trần chunk `3 MiB` (tránh bị Zalo từ chối mã `201`) và tự động hạ kích thước chunk xuống `512 KiB` → `256 KB` ở các lần thử lại kèm xoay `clientId` mới ở bước upload (và khi bấm **Thử lại** sau lỗi `112`).
  - Gửi kèm header `nretry` + `Connection: close` khi retry để loại bỏ socket keep-alive bị đứt trên Wi-Fi/NAT, mở rộng nhịp backoff cho `112 / 220 / 272`, tự động làm mới `getServerInfo` khi retry và khi bật/tắt Relay, khử trùng lặp cookie `zpw_sek` trên `*.zalo.me`, và gắn nhãn chẩn đoán `[upload/finalize · host]` nếu vẫn gặp lỗi mạng.

### Cải tiến giao diện & Sửa lỗi khác
- **Tìm kiếm hội thoại ưu tiên tương tác gần nhất:** Sắp xếp kết quả tìm kiếm hội thoại theo lịch sử nhắn tin gần nhất lên đầu tại Thanh bên, Tìm nhanh (`Ctrl+K`), Chuyển tiếp, Thư mục và Tin nhắn hẹn giờ.
- **Đặt chủ đề "Trắng sáng (Zalo)" làm mặc định** cho lần cài đặt Teza đầu tiên.
- **Sửa lỗi bộ đếm ngược Buzz bị đứng ở `1s`** sau khi gửi Buzz.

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
