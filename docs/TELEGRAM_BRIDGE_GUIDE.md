# Hướng dẫn Tạo Telegram Bot & Kết nối Remote Mode trong AICliStudio

Tính năng **Telegram Bridge (Remote Mode)** cho phép bạn theo dõi trạng thái phiên CLI (`codex`, `claude`, `agy`), nhận thông báo khi CLI xin quyền (`y/n`) hoặc hoàn tất, và duyệt lệnh từ xa ngay trên Telegram Web / Mobile.

---

## 1. Tạo Bot Telegram & lấy `Bot Token` (`@BotFather`)

1. Mở [Telegram Web](https://web.telegram.org/k/) (hoặc ứng dụng Telegram trên điện thoại/máy tính).
2. Vào ô tìm kiếm, gõ **`@BotFather`** *(chọn tài khoản có dấu tích xanh chính thức của Telegram)*.
3. Bấm **START** và gửi lệnh:
   ```text
   /newbot
   ```
4. Nhập **tên hiển thị** cho bot (ví dụ: `AICliStudio Remote`).
5. Nhập **username** cho bot — bắt buộc kết thúc bằng `bot` và chưa có ai dùng (ví dụ: `aicli_son_bot`).
6. `@BotFather` sẽ trả về tin nhắn chứa **`Use this token to access the HTTP API:`** kèm chuỗi dạng:
   ```text
   1234567890:ABCdefGHIjklMNOpqrsTUVwxyz
   ```
   → **Sao chép chuỗi Bot Token này**.
7. **Bước bắt buộc:** Nhấn vào đường dẫn `t.me/<username_bot>` ngay trong tin nhắn của `@BotFather` để mở khung chat với bot vừa tạo, sau đó bấm **START**.
   > Telegram chặn bot tự gửi tin nhắn đầu tiên cho bạn nếu bạn chưa bấm **START** với bot đó.

---

## 2. Lấy `Chat ID` tài khoản Telegram của bạn

Để đảm bảo **chỉ duy nhất tài khoản của bạn** mới có quyền điều khiển Terminal trong AICliStudio, bạn cần lấy đúng `Chat ID` của mình:

1. Trên [Telegram Web](https://web.telegram.org/k/), tìm **`@userinfobot`** (hoặc `@RawDataBot`).
2. Bấm **START**.
3. Bot sẽ trả về thông tin tài khoản, tìm dòng:
   ```text
   Id: 123456789
   ```
   → **Sao chép dãy số này** (đây là `Chat ID` của bạn).

---

## 3. Cấu hình & Kết nối trong AICliStudio

1. **Đảm bảo server đã chạy bản build mới nhất**:
   ```powershell
   npm run build
   npm start
   ```
   *(Nếu server đang chạy từ trước khi cập nhật Telegram Bridge, hãy tắt và mở lại server để nạp API `/api/telegram/*`).*
2. Mở giao diện web AICliStudio, nhìn xuống thanh **Status Bar** ở góc dưới bên phải → bấm nút **`Telegram: OFF`** (hoặc biểu tượng bánh răng cạnh nút đó).
3. Trong popup **Telegram Bridge (Remote Mode)**:
   - Tick chọn **Bật Remote Mode (Telegram Bridge)**.
   - Dán **Bot Token** vào ô `Bot Token`.
   - Dán **Chat ID** vào ô `Chat ID của bạn`.
   - Chọn các tùy chọn thông báo:
     - **Gửi thông báo + nút Đồng ý/Từ chối khi CLI xin quyền (y/n)**
     - **Thông báo khi phiên CLI đóng**
     - **Báo khi AI làm xong một lượt từ 20 giây trở lên, kể cả lượt gửi từ web**
     - **Gửi câu trả lời của AI về Telegram cho prompt gửi từ Telegram**
4. Bấm **Gửi tin nhắn Test**:
   - Nếu thấy bot gửi tin nhắn `✅ AICliStudio kết nối Telegram Bridge thành công!` trên Telegram là đã thông.
5. Bấm **Lưu cấu hình**.
   - Thanh Status Bar sẽ chuyển sang **`Telegram: ON`** (màu xanh Emerald).
   - Từ lúc này bạn có thể bấm trực tiếp **`Telegram: ON / OFF`** trên Status Bar để bật/tắt nhanh Remote Mode.

---

## 4. Cách điều khiển từ xa trên Telegram

Khi chưa ghim tab, bot chỉ tự chọn nếu có đúng một phiên đang hoạt động. Khi có nhiều phiên hoặc phiên đã ghim đã đóng, dùng `/tabs` hoặc `/use <mã_phiên>` để chọn lại. Mỗi nút trong tin nhắn chỉ tác động lên phiên hoặc dự án ghi trong tin đó, kể cả khi bạn đã ghim tab khác. Nút gửi trước khi cập nhật bản này đã hết hiệu lực, hãy mở lại `/tabs` hoặc `/shortcuts`.

Tin gửi lúc AICliStudio tắt hoặc mất kết nối quá 60 giây sẽ bị bỏ qua. Bot báo số tin đã bỏ qua để bạn gửi lại nếu còn cần. Nếu máy chưa có mạng lúc khởi động, bot tự thử lại và bảng cấu hình hiện **Mất kết nối, đang thử lại**.

| Tình huống / Lệnh | Tác dụng |
| :--- | :--- |
| Bấm **✅ Đồng ý một lần** hoặc **❌ Từ chối** trong thông báo | Bot đối chiếu lại phiên và menu hiện tại, gửi đúng phím hiển thị. Chọn quyền lâu dài trực tiếp trong TUI nếu cần. |
| Dùng tính năng **Trả lời** của Telegram trên tin xin quyền rồi nhắn `y`, `yes`, `n`, `no` | Tin trả lời phải gắn với thông báo gốc. Nếu ứng dụng Telegram không gắn được tin trả lời, dùng nút trong thông báo. |
| Menu chưa rõ, tin cũ, bấm lặp, gửi số hoặc không chọn tin để trả lời | Bot không tự chọn thay người dùng. Mở TUI để kiểm tra. Nút cũ trước khi cập nhật hoặc khởi động lại đã hết hiệu lực. |
| Menu xin quyền đang mở trên TUI | Prompt mới bị giữ lại và bot báo lý do. Trả lời menu bằng nút, hoặc gửi `/stop` để hủy. |
| Nhắn `/tabs` (hoặc `/status`, `/sessions`) | Liệt kê các tab CLI kèm trạng thái, nút chọn tab, xem log, tắt tab và mở phiên mới |
| Nhắn `/use <mã_phiên>` | Ghim tab CLI làm đích điều khiển (gõ `/use` không kèm mã để bỏ ghim) |
| Nhắn `/tail` (hoặc `/tail 30`, `/tail <mã>`) | Xem 20 dòng cuối (tối đa 40 dòng) đúng như màn hình TUI đang hiện |
| Nhắn `/stop` hoặc bấm **⛔ Dừng** | Dừng lượt đang chạy. Gửi Esc cho Claude và Codex, Ctrl+C cho Agy và CLI tùy chỉnh |
| Nhắn `/quota` hoặc bấm **📊 Hạn mức** | Hạn mức và giờ hồi của Claude, Codex, Agy, kèm tài khoản Claude và Codex đã dùng trước đây |
| Nhắn `/git` | Xem git status, diff stat và 5 commit gần nhất, không tốn token AI |
| Nhắn `/shortcuts` | Mở bảng lệnh tắt của dự án |
| Nhắn `/undo` | Hoàn tác 1 bước Shadow Git, có bước xác nhận. Bot lưu checkpoint trước mỗi prompt và báo nếu không lưu được |
| Nhắn nội dung bất kỳ | Gửi tới tab đang chọn rồi trả câu trả lời của AI về Telegram khi lượt chạy xong |
| Nhắn lệnh của CLI như `/compact` | Gửi thẳng tới CLI, không tạo checkpoint |
| Nhắn `/send <nội dung>` | Gửi nguyên nội dung vào CLI. Dùng khi lệnh của CLI trùng tên lệnh bot, ví dụ `/send /status` |
| Gửi ảnh, file hoặc tin thoại | Chưa hỗ trợ. Bot báo lại và không gửi gì tới CLI |
| Bấm nút **`≡ Menu`** ở góc ô chat hoặc gõ `/menu` | Mở menu lệnh và bàn phím nút bấm nhanh dưới ô chat |
| Nhắn `/hide` | Ẩn bàn phím nút bấm nhanh |
| Nhắn `/help` | Hiển thị danh sách các lệnh hỗ trợ kèm bàn phím nút bấm nhanh |

---

## 5. Bảo mật & Lưu trữ

- Cấu hình Telegram được lưu cục bộ tại `~/.aiclistudio/telegram.json` (tách biệt khỏi workspace dự án).
- Backend (`telegramBridgeService.ts`) che `botToken` khi trả trạng thái về giao diện (`maskBotToken()`).
- Mọi tin nhắn hoặc nút bấm (`callback_query`) đến từ `chat_id` khác với `Chat ID` bạn đã khai báo đều bị **bỏ qua hoàn toàn**.

---

## 6. Xử lý lỗi thường gặp

| Lỗi | Nguyên nhân | Cách khắc phục |
| :--- | :--- | :--- |
| **`HTTP_404`** khi mở cấu hình hoặc Test | Backend đang chạy bản cũ chưa có route `/api/telegram/*` | Chạy `npm run build` và **khởi động lại server AICliStudio**, sau đó `F5` trình duyệt |
| **`Forbidden: bot was blocked by the user`** hoặc **`chat not found`** | Bạn chưa bấm **START** trong khung chat với bot vừa tạo | Mở link `t.me/<username_bot>` trên Telegram và bấm **START**, rồi Test lại |
| **`Unauthorized`** | Nhập sai hoặc thiếu ký tự trong `Bot Token` | Lấy lại token từ `@BotFather` (`/mybots` → chọn bot → `API Token`) |
| **`TELEGRAM_CONFIG_INCOMPLETE`** | Chưa nhập đủ cả `Bot Token` và `Chat ID` | Điền đầy đủ 2 trường trước khi bật Remote Mode |
