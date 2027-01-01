# Lịch sử phát hành Teza

Mọi thay đổi đáng chú ý của Teza Desktop được tóm gọn theo từng phiên bản dưới đây. Nội dung này được hiển thị trong mục **Lịch sử phiên bản** ngoại tuyến của ứng dụng, hộp thoại **Có gì mới** và trang GitHub Releases.

## [0.14.59] - 2027-01-01
- [Mới] **Bot Studio — Trợ lý trả lời tự động đa vai trò**: gán bất kỳ tài khoản nào làm bot tự động trả lời tin nhắn riêng và nhóm, tách biệt tài khoản nhắn tin với nguồn AI sử dụng; hỗ trợ chế độ tự động linh hoạt đa năng (chăm sóc khách hàng, bán hàng, hỗ trợ kỹ thuật, tra cứu thông tin web, tán gẫu tự nhiên) hoặc phân vai riêng từng hội thoại, chia câu trả lời dài thành nhiều tin ngắn tự nhiên và đọc hiểu ngữ cảnh ảnh gửi gần đây kèm tin trích dẫn.
- [Mới] **Bộ nhớ hội thoại & Kiểm soát an toàn cho Bot**: tự ghi nhớ phong cách từng người và chủ đề trò chuyện, hỗ trợ nhập bộ nhớ từ tài khoản khác kèm xem trước chính xác thay đổi; tích hợp chế độ duyệt trước khi gửi, hạn mức lượt gửi mỗi giờ, tự tạm nghỉ khi bạn nhắn trực tiếp, nút dừng khẩn cấp và danh sách **Bỏ qua người gửi** ngay trong Bot Studio.
- [Mới] **Cửa sổ hội thoại đầy đủ cho từng tài khoản & Lưu vị trí cửa sổ**: chuyển nhanh giữa các tài khoản trực tiếp trên thanh tiêu đề hoặc nhấp đúp hội thoại trong **Hộp thư chung** để mở thẳng cửa sổ đầy đủ của đúng tài khoản mà không tải lại phiên; tự động ghi nhớ và khôi phục vị trí, kích thước cửa sổ đúng theo màn hình đích khi khởi động lại hoặc chuyển tài khoản.
- [Cải tiến] **Nâng cấp khung chat nhanh trong Hộp thư chung**: bổ sung đầy đủ bộ chọn **Emoji, Nhãn dán và GIF** (có nút chọn nguồn `Zalo` / `KLIPY` và nút thử lại khi mạng chậm), **dán ảnh `Ctrl+V`**, **kéo-thả tệp** kèm bước xác nhận gửi trước trong khay bản nháp (hiển thị rõ `Tài khoản gửi → Người nhận`), phát tin nhắn thoại, mở tệp đã nhận an toàn, thu hồi tin nhắn, thả cảm xúc nhanh (`Shift + Chuột trái`) và bấm trích dẫn để tìm ngược về tin gốc trong lịch sử.
- [Sửa lỗi] **Ổn định lịch hẹn giờ, tải tệp song song và đồng bộ đa tài khoản**: đảm bảo mỗi tài khoản chỉ chạy duy nhất một bộ hẹn giờ gửi tin, tránh ghi đè khi tải đồng thời nhiều tệp trùng tên, đồng bộ số tin chưa đọc cùng trạng thái Bot giữa cửa sổ chính và cửa sổ tài khoản phụ.

## [0.14.58] - 2026-12-31
- [Mới] **Đa tài khoản & Hộp thư chung**: đăng nhập và chạy nền đồng thời nhiều tài khoản với dữ liệu hoàn toàn tách biệt; chuyển nhanh giữa **Hộp thư chung** và từng tài khoản ngay trên thanh tiêu đề gọn gàng (chỉ hiển thị các tab tài khoản khi có từ 2 tài khoản trở lên, dùng chung một thanh bên duy nhất); vào **Menu chính `≡` → Đa tài khoản** để gán nhãn phân loại, kéo-thả sắp xếp thứ tự, bật/tắt kết nối nền và chọn tài khoản hiển thị trong Hộp thư chung.
- [Mới] **Nhắn tin trọn vẹn ngay trong Hộp thư chung**: hỗ trợ trả lời trích dẫn, thả cảm xúc, gửi ảnh và nhiều tệp đúng hội thoại gốc ngay cả khi chuyển tab, xem ảnh phóng to, đồng bộ đầy đủ 3 chế độ hiển thị tin nhắn đã thu hồi, lọc theo tài khoản/chưa đọc và mở đúng hội thoại khi bấm vào thông báo của tài khoản nền.
- [Cải tiến] **Đồng bộ cài đặt giao diện & dùng chung tài nguyên giữa các tài khoản**: tất cả tài khoản dùng chung màu chủ đề, cỡ chữ, mật độ hiển thị, ngôn ngữ và các gói nhận diện chữ/giọng nói trên máy — không bị đặt lại giao diện mặc định hay tải lặp lại dữ liệu khi chuyển tài khoản chính.
- [Cải tiến] **Tái cấu trúc giao diện gọn mượt hơn**: tách biệt các khu vực hội thoại, cài đặt, gọi thoại, dịch thuật và gửi tệp để ứng dụng phản hồi nhanh, ổn định vị trí cuộn và giảm giật khi nhiều nhóm nhận tin đồng thời.
- [Sửa lỗi] **Khôi phục đúng nhóm chat khi có tin mới sau khi xóa lịch sử**: nhóm đã xóa hội thoại cục bộ sẽ tự hiện lại đúng tên và ảnh đại diện nhóm trên danh sách, thông báo nổi, đọc giọng nói và Buzz thay vì hiển thị nhầm tên người gửi.
- [Sửa lỗi] **Ổn định kết nối nền, phiên đăng nhập và tin nhắn hẹn giờ**: bảo vệ phiên đăng nhập khi chuyển đổi tài khoản hoặc gián đoạn mạng tạm thời, tự động kết nối lại tài khoản chạy nền, ưu tiên phản hồi khung chat khi nhiều thông báo đến dồn dập và giữ an toàn tệp đính kèm dùng chung cho tin nhắn hẹn giờ.

## [0.14.57] - 2026-12-30
- [Sửa lỗi] **Tự phục hồi kết nối gửi tin nhắn, ảnh và nhãn dán ngay sau khi cập nhật**: khi phiên kết nối vừa khởi tạo gặp lỗi mạng hoặc proxy hệ thống, Teza tự làm mới kết nối và chuyển sang máy chủ dự phòng (giữ nguyên mã tin để không gửi trùng) thay vì phải thoát ứng dụng mở lại, đồng thời hiển thị rõ nguyên nhân lỗi mạng để dễ xử lý.
- [Sửa lỗi] **Hết biểu tượng Teza trùng lặp ở khay hệ thống Windows**: gỡ sạch biểu tượng khay hệ thống và ngắt kết nối nền gọn gàng khi thoát ứng dụng hoặc tự cập nhật, không còn để lại nhiều biểu tượng thừa phải rê chuột mới biến mất.
- [Cải tiến] **Hiệu ứng thả cảm xúc nhanh mượt mà hơn** (`Shift + Chuột trái` / `Alt + Chuột trái`): biểu tượng bung to tại vị trí con trỏ chuột rồi lướt cong thu nhỏ về đúng nút đếm cảm xúc; khi bấm liên tiếp nhiều lần sẽ phun tỏa nhiều hướng trong khung bong bóng từ cùng một điểm và làm nút đếm nảy nhẹ khi hạ cánh.
- [Sửa lỗi] **Không bật nhầm trả lời tin nhắn** khi bấm nhanh `Shift + Chuột trái` ở vùng trống cùng dòng bên ngoài bong bóng tin nhắn.

## [0.14.56] - 2026-12-30
- [Mới] **Theo giao diện hệ thống (Sáng / Tối riêng biệt)**: trong *Cài đặt → Giao diện & Chat*, bật **Theo hệ thống** để tự động chuyển giữa một chủ đề sáng và một chủ đề tối theo cài đặt Windows; tắt để quay lại chủ đề đã chọn thủ công.
- [Mới] **Thu phóng giao diện 80%–150%** độc lập với cỡ chữ và mật độ hội thoại, đi kèm nút thu phóng nhanh trên thanh điều hướng trái và đồng bộ cả cửa sổ xem ảnh lẫn Web App nhúng.
- [Mới] **Thông báo nhiều thẻ xếp chồng & Thông báo ngay trong cửa sổ Teza**: hiển thị tối đa **1–5 thẻ thông báo** cùng lúc (mặc định 3 thẻ, chỉnh nhanh ngay trong **Menu chính `≡`** hoặc *Cài đặt → Thông báo*), tự gộp nhiều tin liên tiếp cùng hội thoại, bỏ dòng chữ phụ thừa cho thẻ gọn đẹp hơn và hiện thẻ thông báo ngay góc trên bên phải khi đang mở Teza ở cuộc trò chuyện khác.
- [Cải tiến] **Cải thiện độ tương phản trên cả 6 chủ đề màu**, giúp nội dung tin nhắn, trích dẫn và nền hội thoại dễ đọc hơn.
- [Cải tiến] **Cuộn xem thêm không giới hạn GIF, Meme, Sticker & Clip** cùng nút **Tải thêm** nhiều trang liên tiếp (hỗ trợ cả tìm kiếm, thịnh hành và tăng sức chứa *Kho của tôi* lên 500 mục); mở rộng danh sách Nhãn dán *Gần đây* (80), *Gợi ý* (160), tìm kiếm (80) kèm lối tắt mở nhanh **Cửa hàng Sticker**.
- [Sửa lỗi] **Trạng thái đang hoạt động ổn định hơn, vẫn bảo vệ thông báo trên điện thoại**: khắc phục lỗi hiển thị *"Truy cập 1 phút trước"* chỉ sau vài giây khi đang trò chuyện hoặc chuyển nhanh sang cửa sổ khác; vẫn ngừng tự đánh dấu đã đọc khi rời cửa sổ hoặc sau 60 giây không thao tác, và chỉ báo ngừng hoạt động khi khóa PIN, ẩn xuống khay hệ thống hoặc không tương tác đủ 3 phút.

## [0.14.55] - 2026-12-29
- [Cải tiến] **Ghi âm cuộc gọi theo tài khoản**. Mỗi tài khoản có thư mục WAV, bản chép lời, tóm tắt và tùy chọn tự động ghi âm riêng. Bạn có thể mở tệp trực tiếp trên máy.
- [Lưu ý] Bản ghi cũ của v0.14.54 không có thông tin chủ sở hữu. Teza giữ nguyên các tệp cũ tại `%LOCALAPPDATA%\Teza\call_recordings` và không tự đưa vào tài khoản nào.
- [Sửa lỗi] Hiển thị đủ danh sách khi vượt 200 bản ghi. Nếu Windows đang khóa tệp, Teza báo lỗi để bạn có thể thử xóa lại.
- [Sửa lỗi] **Đồng bộ Android** phân biệt ảnh thu nhỏ và ảnh gốc để hiển thị rõ tỷ lệ khớp và cho phép lần đồng bộ sau tự bổ sung bản đầy đủ.
- [Sửa lỗi] **Thông tin hội thoại** giữ đúng thứ tự ảnh khi làm mới thư viện có nhiều ảnh mới. Nếu mất mạng, bạn có thể tải lại từ trang bị gián đoạn.
- [Sửa lỗi] **Lưu ảnh xem trước** giữ nguyên liên kết tới ảnh gốc. Khi máy chủ từ chối truy cập, Teza vẫn cho phép thử tải lại.
- [Sửa lỗi] **Thông báo khi rời máy**. Teza ngừng báo đang hoạt động và ngừng tự đánh dấu tin đã đọc khi bạn chuyển sang ứng dụng khác, ẩn hoặc khóa Teza, hay không thao tác trong 60 giây.
- [Sửa lỗi] Hiển thị nội dung thông báo chỉnh sửa danh sách ghim trong nhóm khi phần mô tả chỉ có tên người thực hiện.
- [Bảo mật] Kiểm tra SHA-256 của gói nhận dạng giọng nói, chương trình và các mô hình do Teza tải.

## [0.14.54] - 2026-12-29
- [Mới] **Ghi âm cuộc gọi & Chép lời cuộc gọi**: ghi âm trực tiếp ngay trên thanh cuộc gọi (hoặc bật tự động ghi âm trong *Cài đặt → Cuộc gọi*), nghe lại, mở tệp ghi âm, chép lời tách riêng hai bên (*Bạn* / *Đối phương*) và tóm tắt nhanh bằng AI.
- [Mới] **Phụ đề cuộc gọi trực tiếp (`CC`)**: hiện lời nói hai chiều theo thời gian thực ngay trong lúc gọi, hỗ trợ dịch song ngữ trực tiếp, sao chép biên bản và tóm tắt sau cuộc gọi.
- [Mới] **Chuyển giọng nói thành văn bản ngay trên máy**: bấm biểu tượng micro ở khung nhập để nói thành chữ, hoặc bấm **Chép lời** trực tiếp trên mọi tin nhắn thoại; hỗ trợ Tiếng Việt, Tiếng Anh, Tiếng Hàn và tự động tải ngầm gói Tiếng Việt + Tiếng Anh khi mạng ổn định.
- [Cải tiến] **Cỡ chữ 4 mức rõ ràng hơn** (*Nhỏ · Vừa · Lớn · Rất lớn*) áp dụng đồng bộ cho nội dung tin nhắn, trích dẫn, tên người gửi và ô nhập liệu.
- [Sửa lỗi] **Ảnh mới đến, nhãn dán và gợi ý nhãn dán hiển thị tức thì**: khắc phục tình trạng người khác gửi ảnh kèm tin nhắn nhưng ảnh hiện chậm hoặc bị ẩn trên lịch sử chat lớn; tăng tốc rõ rệt gợi ý nhãn dán khi gõ.
- [Sửa lỗi] **Nhảy chính xác về tin nhắn gốc khi bấm vào đường link hoặc đính kèm** trong mục Liên kết/Tệp của hội thoại, Kho phương tiện và tin nhắn trích dẫn.
- [Sửa lỗi] **Nhận diện chữ trong ảnh (OCR) hoạt động ổn định trên mọi máy Windows**: đi kèm sẵn thư viện hệ thống cần thiết và tự động dùng bộ OCR tích hợp của Windows nếu máy chưa sẵn sàng.

## [0.14.53] - 2026-12-28
- [Mới] **Chọn hàng loạt hội thoại để Lưu trữ / Bỏ lưu trữ**: bật nhanh qua nút ô tích ở đầu danh sách, chuột phải → *Chọn nhiều hội thoại*, hoặc giữ `Ctrl + Click` / `Shift + Click` chọn theo dải — hỗ trợ **Chọn tất cả**, thao tác 1 lượt và nút **Hoàn tác** ngay lập tức.
- [Cải tiến] **Phân tách rạch ròi giữa Ưu tiên, Ưu tiên thấp và Lưu trữ**: mỗi cuộc hội thoại chỉ nằm ở đúng một nơi (không còn tình trạng vừa lưu trữ vừa ở ưu tiên thấp); khi bỏ lưu trữ sẽ luôn quay thẳng về mục **Ưu tiên**.
- [Sửa lỗi] **Lưu trữ hội thoại ổn định, hết tình trạng lúc được lúc không**: khắc phục xung đột đồng bộ phiên bản khi bấm lưu trữ liên tiếp hoặc đồng bộ cùng thiết bị khác; tự động thử lại khi lệch phiên bản và báo lỗi rõ ràng kèm hoàn tác nếu mất mạng.

## [0.14.52] - 2026-12-26
- [Mới] **Đọc thông báo & tin nhắn bằng giọng tiếng Việt (VieNeu TTS)**: đọc to tin nhắn mới, tóm tắt hội thoại hoặc câu trả lời của Trợ lý AI ngay trên máy — tùy chọn nhiều giọng đọc, tốc độ, âm lượng và phạm vi thông báo trong *Cài đặt → Trợ lý AI & Dịch thuật*; tự động tải ngầm bộ giọng nói khi mạng ổn định và hỗ trợ tạm dừng/nối tiếp.
- [Cải tiến] **Gộp thanh điều khiển cuộc gọi ngay trong thẻ hội thoại**: khi gọi thoại hoặc gọi video, thẻ cuộc hội thoại được ghim đầu danh sách, ẩn dòng xem trước tin nhắn mới và hiện thẳng các nút điều khiển gọn nhẹ (*Mic, Camera, Phóng to/Thu nhỏ video, Chọn thiết bị, Cúp máy*) ngay trong thẻ — không còn hộp cuộc gọi tách rời hay hiển thị trùng tên.
- [Sửa lỗi] **Gọi video & gọi thoại ổn định hơn**: khắc phục tình trạng tự ngắt cuộc gọi video sau vài giây; tự động nhận lại micro/loa khi bật hoặc cắm tai nghe sau lúc đã bắt máy; đóng sạch khung video khi kết thúc cuộc gọi và cho phép chọn nhanh camera ngay trong lúc gọi.

## [0.14.51] - 2026-12-26
- [Mới] **Thả cảm xúc nhanh bằng chuột**: giữ `Shift + Chuột trái` (có thể đổi sang `Alt + Chuột trái` hoặc tắt trong *Cài đặt → Phím tắt*) vào bất kỳ tin nhắn, ảnh, GIF hay nhãn dán nào để thả cảm xúc ngay — bấm lặp lại để tăng `+1`, tùy chọn 6 biểu cảm mặc định (`❤️ 👍 😆 😮 😢 😠`).
- [Mới] **Thêm phím tắt điều hướng nhanh**: nhấn `Alt + Shift + ↓` / `Alt + Shift + ↑` để nhảy thẳng tới hội thoại chưa đọc tiếp theo, và `Ctrl + ,` để mở nhanh cửa sổ Cài đặt.
- [Cải tiến] **Bảng tra cứu Phím tắt đầy đủ hơn** trong *Cài đặt → Phím tắt*, liệt kê rõ mọi phím tắt chuột & bàn phím đang hoạt động để dễ nhớ và tra cứu.

## [0.14.50] - 2026-12-26
- [Mới] **Gửi thư mục trực tiếp trong khung chat**: chọn **Gửi thư mục (`.zip`)** trong menu kẹp giấy `📎` hoặc kéo-thả thẳng thư mục vào khung chat để tự động nén giữ nguyên cấu trúc thư mục con; nếu thư mục vượt giới hạn dung lượng, Teza tự mở **Gửi tệp nhanh (LAN / P2P)** với đúng thư mục đó.
- [Sửa lỗi] **Xem mượt ảnh GIF do người khác gửi** (từ các kho GIF phổ biến như Tenor, GIPHY, Guggy và KLIPY): khắc phục triệt để lỗi báo *"Không tải được nội dung media"* trên cả kết nối trực tiếp lẫn qua máy chủ Relay, đồng thời lưu đầy đủ trong mục Ảnh/Video của hội thoại và khi đồng bộ lịch sử.

## [0.14.49] - 2026-12-26
- [Mới] **Bản đồ hướng dẫn tương tác (6 màn hình · 21 điểm nổi bật)** với giao diện tương phản cao, khoanh sáng nhiều vùng cùng lúc kèm chú thích gạch đầu dòng dễ hiểu; bấm biểu tượng **la bàn** ở cột trái hoặc nhấn `F1` để mở lại bất cứ lúc nào.
- [Mới] **Trung tâm Khám phá tính năng (`F1`)** cho phép tìm nhanh không dấu 19 tính năng nổi bật, chỉ thẳng vị trí trên giao diện hoặc bấm **Mở thử** ngay lập tức.
- [Cải tiến] **Mượt mà hơn trên đường truyền mạng chậm**: ưu tiên tải ảnh của cuộc hội thoại đang mở và ảnh bạn bấm phóng to; hiển thị bản xem trước tức thì rồi tự nâng lên ảnh nét, đồng thời tự tạm hoãn tải tệp chạy nền khi mạng yếu để không gây giật lag.
- [Cải tiến] **Gọn gàng hơn trong Menu `≡` và Cài đặt**: sắp xếp lại Menu `≡` thành 3 nhóm trực quan (*Tiện ích nhanh*, *Hội thoại & Bạn bè*, *Hệ thống*) và tinh gọn Cài đặt từ 16 xuống còn **11 mục** (gộp *Trợ lý AI & Dịch thuật*, *Quyền riêng tư & Bảo mật*, *Hệ thống*) kèm ô tìm cài đặt nhanh.

## [0.14.48] - 2026-12-25
- [Mới] **Kho GIF, Meme, Sticker & Clip KLIPY** tích hợp sẵn trong ô chọn biểu cảm, kèm **Kho cục bộ tự động lưu** chống trùng để dùng lại ngoại tuyến.
- [Cải tiến] **Meme Studio nâng cấp**: mở chế độ tạo trống trực tiếp, bỏ giới hạn 3 lượt, thêm tab **Mẫu Meme** từ KLIPY & kho cá nhân, tùy chỉnh vị trí và cỡ chữ.
- [Cải tiến] **Soạn & Tạo thiệp AI** gộp gọn 2 tab (*Tin nhắn đẹp* | *Thiệp / GIF AI*), hỗ trợ 5 phong cách vẽ AI và tùy chọn xuất ảnh không phủ chữ.
- [Cải tiến] **Giao diện gọn thoáng hơn**: giãn khoảng cách danh sách hội thoại, bỏ thẻ trùng lặp, gom **Mức ưu tiên** thành 1 hàng 3 nút, gửi **BUZZ** 1 chạm mượt mà, thêm nút bỏ lưu trữ nhanh 1 chạm (kể cả Cloud của tôi).
- [Sửa lỗi] **Nhảy đúng về ảnh gốc** khi bấm vào tin nhắn trả lời ảnh; ẩn dòng chữ `[Ảnh GIF]` thừa dưới GIF đã tải; cập nhật ngay preview sidebar sau khi thu hồi tin nhắn.
- [Sửa lỗi] **Chụp màn hình (`Ctrl+Shift+S`)** ẩn hoàn toàn mọi cửa sổ Teza không còn bóng mờ; sửa lỗi hiển thị thumbnail Kho cục bộ và menu chuột phải không bị cắt ở cuối màn hình.

## [0.14.47] - 2026-12-24
- [Sửa lỗi] **Tạo và chỉnh ảnh AI trong Meme Studio ổn định hơn trên Windows**: nhận kết quả mượt với tên thư mục tiếng Việt, tên ngắn và đường dẫn có định dạng khác nhau.
- [Sửa lỗi] **Hỗ trợ nhập mô tả ảnh tự nhiên bằng tiếng Việt** có dấu hai chấm, dấu gạch chéo hoặc giá tiền (như *Nền: bãi biển*, *24/7*, *$100*) mà không bị chặn nhầm.
- [Cải tiến] **Ảnh AI xuất ra nhẹ hơn và hỗ trợ ảnh chụp dọc** xoay tự động khi chọn tệp thủ công; hủy yêu cầu tạo ảnh phản hồi nhanh hơn.
- [Sửa lỗi] **Cải thiện xác nhận BUZZ**: không hiện nhầm trong khung trả lời nhánh, không bị kẹt nút khi gõ bộ gõ tiếng Việt/Hàn và bấm vùng trống trong hộp thoại không làm đóng nhầm.

## [0.14.46] - 2026-12-24
- [Mới] **Meme Studio**: chuột phải vào tin nhắn hoặc ảnh để chế meme, thêm chữ, emoji và hiệu ứng động (GIF).
- [Mới] **AI gợi ý lời meme và tạo, chỉnh ảnh** bằng Antigravity đã đăng nhập, không cần khóa API riêng.
- [Mới] **Dịch chữ trong ảnh**: bôi đen một đoạn hoặc dịch toàn bộ chữ trong ảnh, ảnh chụp màn hình.
- [Mới] **Giao diện tối Xanh than** dịu mắt, tông màu quen thuộc.
- [Cải tiến] **Bấm ra ngoài để đóng ảnh** nhanh như Zalo.
- [Mới] **AI soạn tin nhắn đẹp**: câu đối, lời chúc, thiệp ảnh hoặc GIF chỉ từ một câu mô tả.
- [Mới] **Tin nhắn hẹn giờ gửi theo thẻ hội thoại**, soạn sẵn định dạng và đính kèm tệp.
- [Mới] **Nhắc sinh nhật** kèm gợi ý thiệp chúc mừng do AI tạo.
- [Cải tiến] **Nhãn dán mở tức thì** nhờ kho tải sẵn; **tìm tin trong hội thoại nhanh hơn**.
- [Sửa lỗi] **Không còn gửi BUZZ nhầm** khi bấm phím: BUZZ luôn hỏi xác nhận trước khi gửi.
- [Sửa lỗi] **Thẻ tài khoản ngân hàng hiển thị gọn**; chụp ảnh không còn gửi lặp khi mở nhiều cửa sổ.

## [0.14.45] - 2026-12-24
- [Cải tiến] **Gửi tệp nhanh tự chọn đường truyền tốt nhất**, ổn định hơn khi dùng VPN hoặc khác mạng.
- [Mới] **Chọn tệp gửi nhanh chỉ 1 lần bấm**; trong nhóm có thể chọn gửi nội bộ hoặc ẩn địa chỉ mạng.
- [Sửa lỗi] **Tin nhắn mã hóa hiển thị gọn gàng**, không còn hiện chuỗi ký tự lạ.
- [Cải tiến] **Đổi tên thành "Thẻ hội thoại"** và tách hàng phụ để tên dài, thẻ dài không bị cắt mất chữ.

## [0.14.44] - 2026-12-23
- [Mới] **Gửi tệp nhanh qua Internet**, hỗ trợ tệp lớn, mã PIN và nối tiếp khi gián đoạn.
- [Cải tiến] **Giao diện Gửi tệp nhanh gọn còn 2 mục** (*Gửi* | *Nhận*), gửi thẻ vào chat trong 1 lần bấm.
- [Mới] **Tự chia nhỏ tin nhắn dài** để không còn lỗi gửi thất bại, kèm nút chuyển nhanh thành tệp `.txt`.

## [0.14.43] - 2026-12-23
- [Cải tiến] **Tự động kiểm tra bản mới định kỳ** khi chạy nền và tự thử lại nếu mạng chập chờn.
- [Cải tiến] **Thanh thông báo cập nhật hiện rõ trên mọi màn hình** kể cả khi mở Danh bạ hay Mini App.

## [0.14.42] - 2026-12-23
- [Mới] **Dịch mặc định bằng Trợ lý AI** cho cả đọc tin nhắn lẫn dịch trước khi gửi (`Ctrl+Shift+T`).
- [Cải tiến] **Đăng nhập Google 1 chạm** ngay lần đầu bấm Dịch, không cần tạo tài khoản hay nhập khóa riêng.

## [0.14.41] - 2026-12-23
- [Cải tiến] **Mở thẳng "Cloud của tôi"** khi bấm biểu tượng Cloud ở cột trái.
- [Sửa lỗi] **Khắc phục lỗi xóa tin nhắn** trên lịch sử cũ sau khi nâng cấp phiên bản.

## [0.14.40] - 2026-12-23
- [Sửa lỗi] **Sửa lỗi màn hình đen trên `Teza Media Viewer`** khi đóng rồi mở lại ảnh khác.
- [Cải tiến] **Thêm nút Thử lại** rõ ràng nếu ảnh tạm thời chưa tải được.

## [0.14.39] - 2026-12-22
- [Cải tiến] **Tăng cường bảo mật** khi gửi tệp nội bộ, mở tệp Excel và khóa ứng dụng bằng mã PIN.
- [Cải tiến] **Đồng nhất tên gợi nhớ và quyền nhóm** trên thanh chat, Album ảnh và luồng trả lời.
- [Sửa lỗi] **Ổn định trình xem ảnh và đồng bộ điện thoại**, hạn chế lỗi giật hoặc treo nền.

## [0.14.38] - 2026-12-22
- [Mới] **Cửa sổ xem ảnh/video riêng (`Teza Media Viewer`)** có phóng to, xoay, chọn chữ trên ảnh và ghim nổi.
- [Cải tiến] **Tin nhắn chưa đọc dễ nhận biết hơn** trên tất cả chủ đề màu.
- [Sửa lỗi] **Sửa lỗi nhảy ngược lên trên** sau khi đã đọc tin rồi chuyển qua hội thoại khác.

## [0.14.37] - 2026-12-22
- [Cải tiến] **Sắp xếp lại Cài đặt gọn gàng theo nhóm** kèm thanh chuyển mục ngang (`SubTabBar`) dễ tìm hơn.
- [Mới] **Xem Lịch sử phiên bản ngoại tuyến** ngay trong Cài đặt và bảng **Có gì mới** sau khi cập nhật.
- [Cải tiến] **Tăng tốc đồng bộ từ điện thoại qua USB** và hiển thị đúng thông tin trong **Hồ sơ cá nhân**.

## [0.14.36] - 2026-12-21
- [Cải tiến] **Đồng bộ ảnh từ điện thoại nhanh hơn nhiều lần**, giữ nguyên ảnh gốc `.jxl` tiết kiệm dung lượng.
- [Mới] **Tự hiện tóm tắt tính năng mới** 1 lần sau khi nâng cấp ứng dụng.
- [Mới] **Nhật ký lỗi ẩn danh cục bộ** (tắt mặc định) giúp tester gửi báo lỗi an toàn hơn.

## [0.14.35] - 2026-12-21
- [Mới] **Chia sẻ tệp trực tiếp trong mạng nội bộ**, gửi nhanh nhiều tệp/thư mục không giới hạn dung lượng.
- [Mới] **Tự hiện mã VietQR** ngay dưới tin nhắn chuyển khoản để quét hoặc lưu ảnh nhanh.
- [Cải tiến] **Đổi tên và ảnh nhóm ngay tại thanh tiêu đề**, đồng bộ tên gợi nhớ ổn định hơn.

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
