# Phân chia chức năng trong Teza Desktop

Teza dùng React, Tauri và một kho trạng thái hội thoại dùng chung. Khi thay đổi một chức năng, hãy bắt đầu từ điểm vào của chức năng đó trong thư mục [src/features](src/features).

| Phạm vi | Điểm vào | Trách nhiệm |
| --- | --- | --- |
| Cài đặt | [settings](src/features/settings/index.tsx) | Điều hướng, xác nhận khi rời trang và giữ bản nháp qua các lần đổi tab. Mỗi trang có tệp riêng. |
| Thông tin hội thoại | [drawer](src/features/drawer/index.ts) | Tải trang media, thử lại, giới hạn bộ nhớ đệm và ghép dữ liệu cục bộ với kết quả máy chủ. |
| Danh sách tin | [conversation](src/features/conversation/index.ts) | Đọc thông tin người gửi, tải tin cũ, giữ vị trí cuộn, nhảy đến tin ghim và hủy thao tác trễ. |
| Gửi tin | [outbox](src/features/outbox/index.ts) | Xếp hàng theo hội thoại, hiển thị tin tạm, xử lý xác nhận và loại bỏ kết quả của phiên cũ. |
| Trợ lý và dịch | [ai](src/features/ai/index.ts), [translation](src/features/translation/index.ts) | Cấu hình nhà cung cấp, chia lô dịch và quản lý bộ nhớ đệm bản dịch. |
| Cuộc gọi và đồng bộ | [calls](src/features/calls/index.ts), [sync](src/features/sync/index.ts) | Chọn thiết bị và theo dõi trạng thái đồng bộ điện thoại. |

## Cửa sổ chính

[App.tsx](src/App.tsx) khởi tạo các hook, chọn màn hình đăng nhập hoặc hội thoại và ghép các vùng giao diện. Mỗi cửa sổ có phiên hook riêng. Khi thêm thao tác, hãy tìm nơi đang quản lý trạng thái và vòng đời của thao tác trong [src/app](src/app).

| Khi cần sửa | Nơi bắt đầu |
| --- | --- |
| Đăng nhập, đổi tài khoản và dọn dữ liệu phiên cũ | [session](src/app/session) |
| Chuyển hội thoại, tải trang cũ, vẽ danh sách tin | [useOpenThread](src/app/conversation/useOpenThread.ts), [useOpenHistory](src/app/conversation/useOpenHistory.ts), [TimelineViewport](src/app/conversation/TimelineViewport.tsx) |
| Soạn, gửi lại, tải lên hoặc hủy tải tệp | [composer](src/app/composer), [useUploadControls](src/app/media/useUploadControls.ts) |
| Ghim tin, đổi tên nhóm và phân quyền | [conversation](src/app/conversation), [groups](src/app/groups), [ProfileDialogs](src/app/contacts/ProfileDialogs.tsx) |
| Đăng ký sự kiện và xử lý khi đóng cửa sổ | [events](src/app/events), [desktopEvents](src/infrastructure/ipc/desktopEvents.ts), [subscriptions](src/infrastructure/ipc/subscriptions.ts) |

Hook trong `app` nối trạng thái của cửa sổ với các chức năng dùng chung. Khai báo đầu vào theo những trường thực sự cần dùng, chẳng hạn bằng `Pick`. Đặt quy tắc dùng lại được trong `features` và truyền dữ liệu vào qua điểm vào công khai. Tránh truyền đối tượng trạng thái của cả cửa sổ vào một chức năng. Khi tách hiệu ứng, kiểm tra thời điểm đăng ký, hủy đăng ký và dọn dẹp cả những tác vụ hoàn tất sau khi đổi tài khoản.

Bộ kiểm tra kiến trúc báo lỗi nếu `App.tsx` có từ 2.000 dòng hoặc nếu mã trong `features` hay `infrastructure/ipc` import ngược từ `app` hoặc `App.tsx`. Quy tắc chiều phụ thuộc áp dụng cả cho kiểu dữ liệu. Chuyển kiểu dùng chung xuống lớp độc lập nếu cần.

## Khi thêm chức năng

- Đặt mã xử lý dữ liệu thuần ở thư mục con `domain`. Truyền dữ liệu đầu vào để có thể kiểm thử mà không cần dựng giao diện.
- Xuất những thành phần cần cho bên ngoài từ `index.ts` hoặc `index.tsx`. Để các trang và hàm nội bộ trong cùng thư mục chức năng.
- Đặt lệnh và sự kiện Tauri mới ở [infrastructure/ipc](src/infrastructure/ipc). [bridge.ts](src/bridge.ts) duy trì các điểm gọi cũ. Khi tách lệnh, kiểm tra tên và tham số trong [ipcContract.test.ts](tests/ipcContract.test.ts).
- Đọc trạng thái cần hiển thị từ [chatStore](src/stores/chatStore.ts). Với danh sách tin, thay đổi số tin chưa đọc hay thứ tự ở hội thoại khác cần giữ nguyên tham chiếu dữ liệu người gửi. Nếu tên, ảnh hoặc bí danh thay đổi, danh sách cần cập nhật.
- Dùng [delivery.rs](src-tauri/src/delivery.rs) cho quy tắc gửi văn bản và ghi lịch sử chung. Chat và chuyển tiếp truyền thời hạn của hội thoại đích. Local API, MCP và lịch gửi giữ giá trị 0. Mỗi nơi gọi vẫn xử lý quyền, phiên tài khoản và cách ứng phó lỗi của mình.

## Kiểm tra trước khi mở PR

Tại `apps/desktop`, chạy `pnpm exec tsc --noEmit` và `pnpm test`. Lệnh test kiểm tra đồ thị import trước khi chạy các bài kiểm thử. Dùng `pnpm check:architecture` khi chỉ cần kiểm tra ranh giới mô-đun. Bộ kiểm tra theo dõi import và re-export tĩnh. Các sự kiện và lời gọi động vẫn cần được kiểm thử theo luồng sử dụng.

Khi đổi Rust, chạy `cargo test --locked -p zalo-core -p litechat-desktop --lib --no-fail-fast` từ thư mục gốc.

Trong chế độ xem trước, thử mở tin ghim, chuyển A → B → A trong lúc đang tải, mở lại các thẻ Ảnh, Tệp, Link và gửi hai tin liên tiếp. Khi kiểm tra hiệu năng, đặt React Profiler bên trong `VirtualizedTimelineRows` ở bản đo riêng. Cập nhật bản xem trước và số chưa đọc của B khi A đang mở. Kiểm tra rằng danh sách A không cập nhật nếu dữ liệu hiển thị giữ nguyên, rồi thêm tin vào A để xác nhận tin mới vẫn xuất hiện.
