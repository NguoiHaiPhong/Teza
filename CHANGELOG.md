# Lịch sử phát hành Teza

Mọi thay đổi đáng chú ý của Teza Desktop được tóm gọn theo từng phiên bản dưới đây. Nội dung này được hiển thị trong mục **Lịch sử phiên bản** ngoại tuyến của ứng dụng, hộp thoại **Có gì mới** và trang GitHub Releases.

## [0.14.45] - 2026-12-24

### Gửi tệp nhanh thông minh hơn & chọn chế độ chia sẻ cho nhóm
- **Tự chọn đường truyền tốc độ cao nhất:** Đánh giá độ trễ (RTT) ngay sau khi bắt tay để tự chuyển thẳng sang kênh **Relay E2EE đa luồng** khi đường trực tiếp qua mạng ảo/VPN có độ trễ cao, đồng thời tự nâng cấp giữa chừng từ P2P trực tiếp sang Relay E2EE ngay tại vị trí byte đang tải nếu tốc độ thực tế xuống thấp.
- **Chọn tệp ngay trong 1 lần bấm & 3 chế độ gửi cho nhóm:** Nhấn **Gửi tệp nhanh** ở thanh soạn tin sẽ mở thẳng hộp thoại chọn tệp (trong chat 1-1 tự tạo phiên LAN hoặc P2P Internet và gửi thẻ ngay; trong nhóm cho phép chọn **P2P trực tiếp + tự động Relay**, **Chỉ mạng LAN nội bộ**, hoặc **Ưu tiên qua Relay để ẩn IP**).

### Xử lý gọn tin nhắn mã hóa đầu-cuối & cải thiện Thẻ hội thoại
- **Nhận diện đầy đủ tin nhắn mã hóa đầu-cuối (E2EE):** Hiển thị thông báo khóa gọn gàng thay cho chuỗi ký tự mã hóa khó đọc ở cả lịch sử tin chữ, media/video và dòng xem trước ngoài danh sách hội thoại.
- **Đổi tên `Thẻ hội thoại` & tối ưu hiển thị danh sách chat:** Đổi tên thống nhất *Thư mục hội thoại* thành **Thẻ hội thoại**; hàng tiêu đề hội thoại nay dành trọn không gian cho tên hiển thị + chấm màu thẻ, còn `(Tên gốc)` và các thẻ phân loại hiển thị ở hàng phụ gọn ngay bên dưới để không bị cắt mất nội dung khi tên hoặc thẻ dài.

## [0.14.44] - 2026-12-23

### Gửi tệp nhanh qua Internet (mã hóa đầu-cuối) & giao diện gọn hơn
- **Gửi tệp dung lượng lớn xuyên mạng Internet:** Bổ sung truyền tệp trực tiếp giữa 2 máy khác mạng (mã hóa đầu-cuối, tự ưu tiên kết nối P2P trực tiếp và tự tăng tốc đa luồng qua relay khi bị NAT đối xứng chặn), kèm thẻ tải trực tiếp trong khung chat, hiển thị tốc độ/kênh truyền, hỗ trợ mã PIN, hủy và nối tiếp khi gián đoạn.
- **Đơn giản hóa giao diện `Gửi tệp nhanh`:** Đổi tên thống nhất từ *Chia sẻ tệp qua mạng LAN* thành **Gửi tệp nhanh**, gộp còn 2 tab duy nhất (**Gửi** | **Nhận**), tự động chọn kênh phù hợp theo trạng thái cùng mạng, gửi thẻ vào chat trong 1 lần bấm, thu gọn tùy chọn nâng cao và chuyển phần cấu hình máy chủ Relay sang **Cài đặt → Mạng & Proxy**.

### Tự động chia nhỏ tin nhắn dài
- **Gửi tin nhắn dài không còn thất bại:** Tự động chia thông minh tin nhắn vượt quá ngưỡng ký tự thành nhiều đoạn an toàn theo đoạn văn/dòng, hiển thị bộ đếm khi soạn tin dài và thêm nút chuyển nhanh thành tệp `.txt` cho văn bản rất dài.

## [0.14.43] - 2026-12-23

### Tự động kiểm tra & thông báo phiên bản mới ổn định hơn
- **Kiểm tra cập nhật định kỳ & tự thử lại thông minh:** Bổ sung lịch kiểm tra tự động mỗi **30 phút** khi ứng dụng chạy nền/khay hệ thống, tự kiểm tra lại khi mở cửa sổ trở lại (sau 15 phút), khi mạng kết nối lại hoặc khi lưu cấu hình Relay, kèm cơ chế tự thử lại (`2 → 5 → 15 phút`) nếu lần kiểm tra đầu lúc khởi động gặp lỗi mạng.
- **Hiển thị thanh cập nhật trên toàn màn hình & chống cache proxy:** Đưa thanh thông báo phiên bản mới lên đầu toàn khung ứng dụng (hiển thị cả khi đang mở WebApp, Mini App, Danh bạ hoặc chế độ 1 cột), tăng thời gian chờ lên 30 giây, gắn header `no-cache` chống bản tin cũ trên proxy và ghi nhận lỗi vào nhật ký chẩn đoán cục bộ khi tester bật log.

## [0.14.42] - 2026-12-23

### Dịch mặc định bằng Trợ lý AI & Đăng nhập Google 1-chạm
- **Đặt Trợ lý AI làm công cụ dịch mặc định:** Gỡ bỏ endpoint dịch công khai không ổn định và chuyển mặc định cả dịch hội thoại lẫn dịch trước khi gửi (`Ctrl+Shift+T`) sang **Trợ lý AI** (tài khoản đã cấu hình sẵn DeepL API key vẫn được giữ nguyên).
- **Lần đầu bấm Dịch tự nhảy sang bước đăng nhập tài khoản Google:** Khi người dùng bấm dịch hội thoại, dịch từng tin hoặc dịch trước khi gửi mà chưa bật AI hay chưa đăng nhập Google, Teza mở thẳng hộp thoại **Đăng nhập bằng Google** (tự tải Antigravity CLI nếu máy chưa có), đăng nhập xong tự bật Trợ lý AI và chạy tiếp ngay lệnh dịch mà không cần tạo tài khoản hay nhập API key DeepL.

## [0.14.41] - 2026-12-23

### Dịch mặc định bằng Google Translate (không cần API key)
- **Sẵn sàng dịch ngay khi cài:** Đặt **Google Translate** làm công cụ dịch mặc định cho cả dịch tin nhắn trong hội thoại lẫn khung dịch trước khi gửi (`Ctrl+Shift+T`), không cần nhập API key, hỗ trợ gom nhiều tin và hoạt động qua Corporate Relay.
- **Tương thích cấu hình cũ & linh hoạt chuyển đổi:** Tài khoản đã cấu hình sẵn DeepL API key hoặc Trợ lý AI vẫn được giữ nguyên; người dùng vẫn có thể chọn giữa **Google**, **DeepL** và **AI** ngay trong cài đặt dịch hoặc trên thanh dịch bản nháp.

### Mở thẳng "Cloud của tôi" & Sửa lỗi xóa tin nhắn
- **Thẻ `Cloud` trên thanh điều hướng mở thẳng hội thoại Cloud của tôi:** Nhấn biểu tượng **Cloud** ở cột trái sẽ chuyển ngay vào hội thoại **Cloud của tôi** mà không làm trống hay thay đổi danh sách hội thoại đang xem.
- **Sửa lỗi xóa tin nhắn sau khi nâng cấp:** Tự động bổ sung cột dữ liệu bị thiếu cho các cơ sở dữ liệu lịch sử cũ (từ bản `v0.14.38` trở về trước), khắc phục triệt để lỗi khi xóa tin nhắn trên phiên bản mới.

## [0.14.40] - 2026-12-23

### Sửa lỗi màn hình đen trên `Teza Media Viewer`
- **Cấp đầy đủ phân quyền cửa sổ cho `Teza Media Viewer`:** Khắc phục lỗi cửa sổ xem ảnh độc lập chỉ hiện nền đen khi đóng và mở lại ảnh tiếp theo.
- **Tự phục hồi trạng thái & báo lỗi ảnh rõ ràng:** Tự đồng bộ lại dữ liệu khi cửa sổ hiện lại, ghi nhận lỗi vào nhật ký chẩn đoán thay vì bỏ qua im lặng, bổ sung khung phục hồi lỗi giao diện và nút **Thử lại** khi ảnh không tải được.

## [0.14.39] - 2026-12-22

### Bảo mật & toàn vẹn dữ liệu
- **Gia cố truyền tệp mạng LAN:** Chặn ghi tệp ngoài thư mục hợp lệ, tắt chuyển hướng tự động, ràng buộc đúng tệp/thư mục đã chọn và khóa thao tác khi ứng dụng đang khóa PIN.
- **Bảo vệ tệp Excel chứa macro & khóa ứng dụng chặt hơn:** Giữ cảnh báo an toàn cho mọi tệp Excel có thể chứa macro (`.xls`, `.xlsm`, `.xlsb`, `.xltm`, `.xlam`), tắt lưu đệm đĩa cho luồng xem media cục bộ, ẩn Mini App nhúng & đóng popup thông báo khi khóa PIN và dừng sạch dịch vụ LAN khi đăng xuất.
- **An toàn nhật ký & dữ liệu lịch sử:** Siết chặt lọc dữ liệu nhạy cảm trong nhật ký lỗi, đảm bảo xóa tin cũ không làm sai lệch tin xem trước hay số chưa đọc mới hơn và bảo vệ chống xung đột khi chuyển tài khoản.

### Cải thiện giao diện Chat 1-1, Nhóm & Độ ổn định
- **Thực thi quyền nhóm trên khung chat:** Hiển thị thanh khóa khi nhóm bật chế độ chỉ trưởng/phó nhóm gửi tin, ẩn nút tạo bình chọn và ghim tin theo đúng quyền.
- **Đồng nhất Tên gợi nhớ & thao tác nhóm:** Áp dụng tên gợi nhớ xuyên suốt Album ảnh, Luồng trả lời, bộ lọc tin ghim và trích dẫn; thêm quyền xóa với mọi người trên Album ảnh cho quản trị nhóm, tự lật thanh cảm xúc khi sát mép trên, nhấn avatar nhóm để mở thông tin, bật chỉ báo cùng LAN cho nhóm và cập nhật trạng thái online theo phút.
- **Ổn định `Teza Media Viewer`, đồng bộ ADB & CI:** Chống phát tiếng video ẩn khi đóng/mở nhanh, đồng bộ theme/cỡ chữ cho cửa sổ xem ảnh, dừng sạch luồng ADB tức thì với fallback từng tệp, hỗ trợ tên nhóm thuần số và tối ưu tốc độ build phát hành.

## [0.14.38] - 2026-12-22

### Cửa sổ xem ảnh & video độc lập (`Teza Media Viewer`)
- **Mở ảnh/video ở cửa sổ riêng không che khung chat:** Nhấn ảnh hoặc video sẽ mở trên cửa sổ độc lập có phóng to, xoay, bôi đen chữ trên ảnh, lưu, chuyển tiếp, duyệt album và nút **Ghim luôn trên cùng**.
- **An toàn phiên & tùy chọn linh hoạt:** Tự động đóng sạch khi khóa PIN, đăng xuất hoặc thoát ứng dụng; hỗ trợ **Đi tới tin nhắn** mà vẫn giữ cửa sổ ảnh mở; cho phép bật/tắt trong **Cài đặt → Giao diện**.

### Giao diện tin nhắn chưa đọc & sửa lỗi nhảy cuộn
- **Tin mới chưa đọc nổi bật trên cả 5 chủ đề màu:** Nâng cấp thanh phân cách tin chưa đọc toàn chiều rộng, nút cuộn xuống hiện số tin mới và làm rõ dòng hội thoại chưa đọc ở thanh bên.
- **Sửa triệt để lỗi nhảy cuộn khi chuyển hội thoại:** Chốt chính xác trạng thái đã đọc khi cuộn tới tin cuối, chống ghi đè ngược số chưa đọc từ các lượt đồng bộ nền và giữ ổn định vị trí cuộn khi ảnh tải xong.

## [0.14.37] - 2026-12-22

### Giao diện Cài đặt gọn gàng & Lịch sử phiên bản ngoại tuyến
- **Tái bố cục Cài đặt theo 4 nhóm & thanh `SubTabBar`:** Tách riêng *Bảo mật & Khóa*, *Phím tắt* và *Đồng bộ & Sao lưu*; chia gọn các mục dài bằng thanh sub-tab ngang cố định và tự nhảy đúng mục khi tìm kiếm (`Ctrl+F`).
- **Trình xem Lịch sử phiên bản ngoại tuyến:** Cho phép xem và lọc nhanh ghi chú mọi phiên bản ngay trong **Cài đặt → Hệ thống → Lịch sử phiên bản** không cần Internet; tự hiện bảng **Có gì mới** 1 lần kể cả khi nâng cấp thủ công.

### Tăng tốc đồng bộ ADB USB & hiển thị hồ sơ cá nhân
- **Tăng tốc đồng bộ Android qua USB (8 luồng) & bỏ giới hạn quét lịch sử:** Tận dụng băng thông USB tốc độ cao (4 luồng qua Wi-Fi ADB) và hỗ trợ quét lịch sử media không giới hạn.
- **Hiển thị ngay thông tin tại "Hồ sơ cá nhân":** Cập nhật lập tức tên và ảnh đại diện sau khi đăng nhập QR hoặc mở lại ứng dụng.

## [0.14.36] - 2026-12-21

### Tăng tốc đồng bộ ảnh/tệp Android qua ADB
- **Lưu nguyên bản ảnh `.jxl` vào kho mã hóa:** Không còn phải chuyển đổi hàng loạt trong lúc đồng bộ giúp tiết kiệm thời gian và ổ cứng; ảnh vẫn xem mượt trong ứng dụng và tự chuyển sang JPEG/PNG khi lưu hoặc chuyển tiếp.
- **Gộp ghi dữ liệu hàng loạt & chế độ kéo nhanh qua thư mục tạm (`tar`):** Giảm nghẽn ổ đĩa khi nhập hàng chục nghìn ảnh, cho phép rút cáp điện thoại sớm hơn và tự chuyển chế độ dự phòng trên thiết bị cũ.

### Hộp thoại Cập nhật & Nhật ký lỗi ẩn danh (Tester)
- **Hộp thoại Cập nhật & "Có gì mới" trực quan hơn:** Trình bày rõ ghi chú phát hành trong hộp thoại Auto-Update và tự hiện tóm tắt tính năng mới 1 lần sau khi nâng cấp.
- **Nhật ký lỗi ẩn danh cục bộ (tắt mặc định):** Tùy chọn nâng cao trong **Cài đặt → Hệ thống** giúp tester ghi nhận sự cố cục bộ đã lọc sạch dữ liệu cá nhân, sao chép hoặc gửi báo lỗi nhanh.

## [0.14.35] - 2026-12-21

### Chia sẻ tệp trực tiếp qua mạng nội bộ (LAN)
- **Truyền nhận tệp tốc độ LAN không giới hạn dung lượng:** Hỗ trợ chọn nhiều tệp hoặc cả thư mục, **tải 1 chạm** giữa hai máy dùng Teza ngay trong khung chat và mã QR cho điện thoại/trình duyệt cùng Wi-Fi.
- **Menu đính kèm đồng cấp thông minh:** Nút kẹp giấy cho phép chọn nhanh giữa đính kèm thông thường và chia sẻ qua mạng LAN (có nhãn nhận diện khi đối phương cùng mạng nội bộ).

### Tự nhận diện STK, VietQR Offline & Quản lý nhóm
- **Thẻ VietQR tức thì dưới tin nhắn chuyển khoản:** Tự nhận diện offline số tài khoản, ngân hàng, số tiền và nội dung chuyển khoản trong tin nhắn đến để dựng mã VietQR quét ngay, cho phép sửa số tiền, copy ảnh hoặc lưu PNG.
- **Đổi tên nhóm & ảnh nhóm nhanh:** Cho phép sửa tên nhóm ngay cạnh avatar trên thanh tiêu đề hoặc đổi tên/ảnh nhóm trực tiếp tại đầu bảng thông tin hội thoại.
- **Đồng bộ tên gợi nhớ, trả lời kèm tệp & trạng thái online:** Giữ bền tên gợi nhớ sau khi làm mới và hiển thị đồng nhất trong nhóm chung; giữ đúng trích dẫn khi trả lời kèm tệp và cập nhật trạng thái hoạt động hai chiều chính xác hơn.

## [0.14.34] - 2026-12-21

### Đồng bộ ảnh, video & tệp cũ từ điện thoại Android (ADB)
- **Kéo media cũ từ Android vào kho mã hóa PC không cần root:** Hỗ trợ kết nối qua cáp USB và **Gỡ lỗi không dây (Wi-Fi ADB)** trên Android 11–14, tự tải công cụ Platform Tools chính chủ nếu máy chưa cài sẵn.
- **Linh hoạt phạm vi đồng bộ & bảo vệ dung lượng đám mây:** Cho phép quét đối chiếu trước khi kéo, lọc theo thời gian (*30 ngày / 3 tháng / 1 năm / Tất cả*), loại dữ liệu (*Ảnh / Video / Tệp*) hoặc từng hội thoại; hỗ trợ dừng/tiếp tục không tải trùng và mặc định chỉ lưu cục bộ (tùy chọn bật đồng bộ Google Drive).

## [0.14.33] - 2026-12-19

### Quyền riêng tư soạn tin, Cuộc gọi & OCR tự động
- **Tách riêng 2 công tắc trạng thái đang soạn tin:** Cho phép bật/tắt độc lập việc gửi trạng thái đang gõ và hiển thị trạng thái đang gõ của người khác trong **Cài đặt → Quyền riêng tư**.
- **Âm chờ gọi đi & kéo thả thanh cuộc gọi nổi:** Bổ sung âm chờ khi quay số gọi thoại/video và tay nắm kéo di chuyển thanh cuộc gọi nổi / cuộc gọi đã thu nhỏ.
- **Tự tải ngầm gói OCR tiếng Việt offline:** Tự động tải nền gói nhận diện chữ tiếng Việt (~25 MB, xác thực SHA-256) sau khi mở ứng dụng để sẵn sàng bôi đen chữ trên ảnh mà không làm chậm khởi động.

## [0.14.32] - 2026-12-18

### Tối ưu hiệu năng toàn diện cho lịch sử tin nhắn lớn
- **Tách riêng luồng đọc chat & luồng tìm kiếm:** Loại bỏ tình trạng mở hoặc cuộn hội thoại bị chờ khi đang tìm kiếm; tăng tốc tìm kiếm toàn văn gấp 5–6 lần và hủy truy vấn cũ tức thì khi gõ tiếp.
- **Chuyển hội thoại mượt mà & giữ bộ đệm thông minh:** Bổ sung bộ đệm RAM cho 32 hội thoại mở gần nhất, mở thẳng dòng tin cuối không nháy khung hình, nới rộng bộ đệm ảnh/sticker và giữ sẵn cửa sổ chụp màn hình để thao tác tức thì.

## [0.14.29] - 2026-12-17

### Khóa ứng dụng bằng mã PIN bền vững & dễ truy cập
- **Nút Khóa luôn hiển thị ở thanh bên & Menu chính:** Nhấn hoặc bấm `Ctrl+L` để khóa ngay nếu đã đặt PIN, hoặc mở nhanh màn hình thiết lập PIN trong 1 chạm; thêm lối tắt quản lý khóa ngay trong mục *Quyền riêng tư*.
- **Lưu cấu hình PIN ở tầng hệ thống:** Đảm bảo không bị mất mã PIN khi nâng cấp phiên bản hoặc làm mới bộ đệm trình duyệt.

## [0.14.28] - 2026-12-17

### Bôi đen chữ trên ảnh (Live Text), Tìm kiếm chính xác & Cảm xúc nâng cao
- **Bôi đen & sao chép chữ trực tiếp trên ảnh:** Tự động nhận diện chữ tiếng Việt cục bộ khi mở ảnh trong trình xem, hỗ trợ kéo chọn theo mức phóng/xoay, nhấn `Ctrl+C` thông minh và phím tắt `T` bật/tắt lớp chữ.
- **Tìm kiếm cụm từ chính xác ngay tại thanh bên (`Ctrl+K`):** Tìm khớp cụm từ liền kề ưu tiên đúng dấu tiếng Việt, hiển thị song song *Hội thoại* và *Tin nhắn* ngay dưới ô tìm kiếm thanh bên mà không mất danh sách khi bấm xem từng kết quả.
- **Thả nhiều loại cảm xúc, cộng dồn & xem chi tiết người thả:** Hỗ trợ thả cộng dồn liên tiếp nhiều lần, thanh 7 biểu tượng dùng gần nhất chỉ bật khi rê đúng vào tin nhắn nhận được kèm nút gỡ cảm xúc, xem tooltip và danh sách đầy đủ người đã thả trên cả tin đơn lẫn album ảnh.

## [0.14.27] - 2026-12-17

### OCR tiếng Việt Offline siêu tốc, Thu nhỏ cuộc gọi đến & Gửi nhanh VietQR
- **OCR tiếng Việt Offline (~106 ms trên CPU):** Tích hợp bộ nhận diện chữ tiếng Việt chạy hoàn toàn cục bộ, giữ chuẩn dấu tiếng Việt và cột bảng, tải theo nhu cầu (~25 MB) và tự giải phóng RAM khi nhàn rỗi; hỗ trợ chuyển nhanh 3 chế độ *VN Offline / AI Vision / Windows*.
- **Thu nhỏ & tắt chuông cuộc gọi đến không cần từ chối:** Bấm thu nhỏ, bấm ra ngoài hoặc nhấn `Esc` để tắt chuông và thu gọn về thanh nổi phía trên giúp tiếp tục nhắn tin mà không ngắt cuộc gọi.
- **Đặt tên gợi nhớ nhanh & gửi STK kèm mã VietQR Offline (`/stk`):** Chỉnh sửa tên gợi nhớ ngay từ tiêu đề, menu chuột phải hoặc hồ sơ; lưu danh sách tài khoản ngân hàng mã hóa (hỗ trợ 59 ngân hàng Việt Nam) và gửi nhanh mã VietQR offline bằng lệnh `/stk`.
- **Tối ưu khởi động & giao diện hẹp:** Nạp lười các cửa sổ phụ giúp khởi động nhẹ hơn và giữ nguyên hội thoại đang mở khi thu hẹp cửa sổ.

## [0.14.26] - 2026-12-16

### Mini App Đăng ký tăng ca `v2.3.0` & 3 chế độ hiển thị tin đã thu hồi
- **Bổ sung bộ 3 thao tác ảnh báo cáo sắc nét:** Cho phép *Copy ảnh* vào Clipboard, *Xuất ảnh `.png`* chất lượng cao và *Gửi ảnh báo cáo trực tiếp vào nhóm* song song với xuất bảng Excel `.xlsx`.
- **3 chế độ hiển thị tin nhắn đã thu hồi:** Tách riêng hiển thị khỏi dữ liệu lưu trữ cục bộ với 3 lựa chọn *Hiện đầy đủ*, *Che nội dung* (an toàn khi chia sẻ màn hình, bấm *Xem gốc* từng tin khi cần) và *Ẩn hoàn toàn*, đồng bộ ngay trên mọi cửa sổ pop-out.

## [0.14.25] - 2026-12-16

### Chụp ảnh màn hình toàn cục — Ghim ảnh nổi & Dịch thuật AI lô lớn
- **Chụp màn hình từ mọi ứng dụng Windows:** Phím tắt toàn cục `Ctrl+Shift+S` (ẩn Teza) và `Ctrl+Alt+D` (kèm Teza), tùy chỉnh và kiểm tra xung đột phím tắt trong Cài đặt; tự bám cửa sổ, kính lúp `3.5×` kèm mã màu `#HEX`, bộ công cụ vẽ, làm mờ Mosaic, chữ tiếng Việt và chuyển tiếp tới nhiều hội thoại (`F`).
- **Ghim ảnh chụp nổi lên màn hình (`P`):** Kéo di chuyển tự do, phóng to/thu nhỏ `40%–300%`, đổi độ mờ, sao chép, lưu hoặc quét chữ OCR trực tiếp trên ảnh ghim.
- **Dịch thuật bằng Trợ lý AI theo lô lớn & ổn định gửi tệp Wi-Fi:** Cho phép chọn trực tiếp Trợ lý AI để dịch cả hội thoại nhiều tin cùng lúc; bổ sung cơ chế đọc cố định tệp và tự hạ kích thước gói thử lại giúp gửi tệp ổn định hơn trên mạng Wi-Fi chập chờn.
- **Cải thiện khác:** Ưu tiên hội thoại tương tác gần nhất khi tìm kiếm, đặt chủ đề *Trắng sáng* làm mặc định và sửa lỗi bộ đếm ngược Buzz.

## [0.14.24] - 2026-12-16

### Tự động tải tệp dưới 20 MB & Khởi động cùng Windows
- **Tự động lưu sẵn tệp công việc dưới 20 MB:** Tệp tài liệu/PDF/ZIP dưới `20 MB` được tải ngầm sẵn vào thư mục nhận tệp mặc định để mở ngay 1 chạm, chặn tuyệt đối tệp thực thi nguy hiểm và cho phép tùy chỉnh hạn mức (`10 / 20 / 50 / 100 MB`) trong **Cài đặt → Lưu trữ**.
- **Tự động khởi động cùng Windows:** Hỗ trợ bật/tắt trực tiếp trong **Cài đặt → Hệ thống** (không cần quyền Quản trị), kèm tùy chọn khởi động thu gọn xuống khay hệ thống và tự dọn sạch khi gỡ cài đặt.

## [0.14.23] - 2026-12-15

### Trải nghiệm soạn thảo & Bảng thông tin hội thoại kéo chỉnh độ rộng
- **Tự động đặt con trỏ vào khung nhập khi dán/đính kèm** và chặn triệt để lỗi copy tin nhắn bị dính thanh biểu tượng cảm xúc.
- **Kéo chỉnh độ rộng bảng thông tin (`280px – 560px`):** Lưới ảnh tự co giãn theo độ rộng bảng, ưu tiên đưa *Kho Ảnh · Tệp · Link* lên đầu và thu gọn gọn gàng các mục quản trị phụ.

## [0.14.22] - 2026-12-15

### Chủ đề Trắng sáng, Mở lại tệp đã tải & Badge Taskbar
- **Chủ đề *Trắng sáng* mới & gỡ hiệu ứng hạt nền:** Bổ sung bảng màu trắng sáng hiện đại, gọn nhẹ và tiết kiệm CPU/GPU hơn.
- **Thao tác nhanh:** Tự focus khung nhập khi chuyển hội thoại, giữ `Ctrl + Click` để trả lời nhanh và tăng tốc gửi ảnh chụp màn hình gấp 5–10× bằng nén thông minh.
- **Mở trực tiếp tệp đã tải / tự gửi & thông báo Taskbar:** Click lại thẻ tệp đã lưu để mở ngay kèm nút mở thư mục; hiển thị badge số tin chưa đọc sắc nét trên icon Taskbar và khay hệ thống.

## [0.14.21] - 2026-12-15

### Cải tiến hiển thị trích dẫn tin nhắn đính kèm
- **Hiển thị rõ tên tệp & ảnh thu nhỏ trong khung trích dẫn:** Thay nhãn đính kèm chung chung bằng đúng tên tệp gốc hoặc ảnh thu nhỏ `32×32` khi trả lời ảnh/GIF/video, đồng thời tự khôi phục trích dẫn cũ trong cơ sở dữ liệu cục bộ.
- **Ghi chú phát hành tự động:** Tích hợp `CHANGELOG.md` vào quy trình phát hành và cập nhật tự động.

## [0.14.20] - 2026-12-14

### Sửa lỗi
- **Sửa lỗi tiến trình gửi ảnh dừng ở 99% từ cửa sổ chat tách riêng (pop-out)** và cô lập thông báo tiến trình tải xuống theo đúng từng cửa sổ.

## [0.14.19] - 2026-12-14

### Đa cửa sổ chat nổi & Chọn nhiều tin nhắn
- **Mở nhiều cửa sổ hội thoại riêng (Pop-out):** Mở song song tối đa 6 cửa sổ chat, có nút ghim luôn trên cùng, kéo thả tệp độc lập và tự đóng khi khóa PIN hoặc đăng xuất.
- **Kéo chuột chọn nhiều tin nhắn & sắp xếp phân loại:** Hỗ trợ giữ kéo chọn nhiều tin để sao chép, chuyển tiếp hoặc thu hồi hàng loạt; gom gọn thẻ phân loại tùy chỉnh và mở rộng đồng bộ media đám mây.

## [0.14.18] - 2026-12-13

### Bảo mật & Hiệu năng
- Siết chặt thực thi tin nhắn tự hủy (TTL) không rò rỉ dữ liệu, đẩy bộ lọc người gửi xuống truy vấn SQL và tối ưu chỉ mục kho media toàn cục.
