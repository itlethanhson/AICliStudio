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
     - **Thông báo khi phiên CLI kết thúc / hoàn thành**
4. Bấm **Gửi tin nhắn Test**:
   - Nếu thấy bot gửi tin nhắn `✅ AICliStudio kết nối Telegram Bridge thành công!` trên Telegram là đã thông.
5. Bấm **Lưu cấu hình**.
   - Thanh Status Bar sẽ chuyển sang **`Telegram: ON`** (màu xanh Emerald).
   - Từ lúc này bạn có thể bấm trực tiếp **`Telegram: ON / OFF`** trên Status Bar để bật/tắt nhanh Remote Mode.

---

## 4. Cách điều khiển từ xa trên Telegram

| Tình huống / Lệnh | Tác dụng |
| :--- | :--- |
| Bấm nút **`✅ Đồng ý (y)`** hoặc **`❌ Từ chối (n)`** | Gửi ngay `y` hoặc `n` vào phiên CLI đang hỏi quyền |
| Nhắn `y`, `yes`, `n`, `no` | Gửi `y` hoặc `n` tới phiên CLI đang chờ gần nhất |
| Nhắn `/status` hoặc `/sessions` | Liệt kê các phiên CLI đang chạy (`sessionId`, `cli`, thư mục dự án) |
| Nhắn `/send <nội dung>` | Gửi một dòng lệnh/phản hồi tùy ý (kèm Enter) vào phiên đang hoạt động |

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
