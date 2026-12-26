# Kế hoạch Thiết kế Giao diện Menu & Lệnh tắt Telegram cho AICliStudio

> **Mục tiêu:** Xây dựng hệ thống Menu & Lệnh tắt điều khiển từ xa trên Telegram gọn gàng, thao tác 1 chạm, không spam khung chat, đồng thời bổ sung giao diện quản lý trên Web UI tuân thủ tuyệt đối [UI_DESIGN_SYSTEM.md](../../UI_DESIGN_SYSTEM.md).


## 0. Hiện trạng, phạm vi và nguyên tắc tương thích

Trước khi triển khai, đối chiếu code hiện tại trong `server/src/services/telegramBridgeService.ts`, `server/src/http/routes.ts`, `client/src/components/TelegramBridgeModal.tsx`, `client/src/api.ts` và test tương ứng. Đây là đợt **mở rộng** tính năng Telegram Bridge hiện hữu, không viết lại các luồng đang chạy.

| Hạng mục | Hiện trạng cần giữ/đối chiếu | Thay đổi dự kiến |
|---|---|---|
| `/status`, `/sessions`, `/use`, `/tail`, `/send`, `/menu`, `/help` | Đã có một phần; xác nhận chính xác handler, nút bàn phím và test hiện hữu trước khi sửa | Bổ sung alias `/tabs`; không làm mất cú pháp cũ nếu chưa có thông báo migration |
| Duyệt quyền `y/n`, `1/2` và tự trả phản hồi khi CLI idle | Đã có logic theo phiên | Mở rộng cấu hình và bảo đảm phản hồi gắn đúng phiên/prompt |
| Modal Telegram | Đang có cấu hình kết nối, trạng thái, test và thông báo | Nâng thành 2 tab, giữ tương thích API và hành vi lưu token hiện tại |
| Callback data | Handler hiện dùng action/session ID dạng cũ | Lập bảng migration action cũ → mới; chỉ bỏ định dạng cũ khi mọi nút cũ hết hiệu lực an toàn và test đã cập nhật |
| API | Router có nhóm `/telegram/*`; client có quy ước prefix API riêng | Kiểm tra mount prefix thực tế; phân biệt rõ path router `/telegram/...` với URL client `/api/telegram/...` (nếu router mount dưới `/api`) |

Không xóa hoặc đổi tên lệnh, cấu hình, callback, hay hành vi đang được người dùng sử dụng nếu chưa có fallback tương thích. Ghi rõ trong PR các thay đổi phá vỡ tương thích (nếu có).

---

## 1. Kiến trúc Menu & Lệnh tắt trên Telegram (`TelegramBridgeService`)

### 1.1. Danh sách lệnh chuẩn trên nút `≡ Menu` (`setMyCommands`)
Đăng ký tự động khi khởi động hoặc khi bấm **Đồng bộ Menu lên Bot**:
- `/tabs` *(alias `/status`, `/sessions`)* — Xem danh sách tab CLI đang mở, chuyển tab đích, mở tab mới hoặc tắt tab.
- `/tail` — Xem 20 dòng cuối màn hình TUI (có nút **Làm mới** cập nhật tại chỗ).
- `/git` — Xem nhanh nhánh & `git status -s` / `diff --stat` / `log -5` của dự án đang chọn (0 token AI).
- `/shortcuts` — Mở bảng Lệnh tắt dự án (AI Prompt mẫu, Git nhanh, Undo, `Ctrl+C`).
- `/undo` — Hoàn tác 1 bước qua Shadow Git (có xác nhận 2 bước an toàn).
- `/menu` — Hiện lại thanh bàn phím 2 hàng dưới ô chat.
- `/hide` — Ẩn thanh bàn phím dưới ô chat (`ReplyKeyboardRemove`) để mở rộng không gian đọc.
- `/help` — Xem tóm tắt hướng dẫn sử dụng.

### 1.2. Bàn phím nhanh dưới ô chat (`ReplyKeyboardMarkup` — Rút gọn 2 hàng)
Giảm 35% chiều cao chiếm dụng so với bàn phím 3 hàng, bao phủ 95% thao tác hằng ngày:
- **Hàng 1:** `Tabs` · `Log (/tail)` · `Git Status`
- **Hàng 2:** `Đồng ý` · `Từ chối` · `Lệnh tắt`

**Cơ chế gộp thông minh cho cặp nút `Đồng ý` / `Từ chối`:**
- Tự động đọc `sessionPromptKind` của phiên đích:
  - Nếu đang ở menu chọn số (`❯ 1. Yes / 2. No` của Claude Code): gửi `1\r` hoặc `2\r`.
  - Nếu là prompt chữ (`(y/n)`, `[Y/n]`) hoặc mặc định: gửi `y\r` hoặc `n\r`.

### 1.3. Inline Menu Động 1 Tin Nhắn (`editMessageText`)
- Khi thao tác trên `/tabs`, `/tail`, `/git`, `/shortcuts`, bot sử dụng `editMessageText` cập nhật **ngay trên tin nhắn hiện tại** thay vì gửi tin nhắn mới liên tục.
- **Xử lý lỗi `400 Bad Request: message is not modified`:** Khi bấm `Làm mới` mà nội dung chưa thay đổi, bắt và bỏ qua lỗi này, chỉ phản hồi nhẹ qua `answerCallbackQuery("Chưa có thay đổi mới")`.

### 1.4. Phân tách 2 loại Lệnh tắt dự án (`TelegramShortcutItem`)
Tránh gửi nhầm lệnh hệ thống vào ô chat AI làm tốn token:
1. **`kind: 'git'` (Thực thi trực tiếp — 0 token AI):**
   - Chạy qua `execGitCommandInWorkspace(workspaceRoot, rawCommand, guard)` (`gitExecService.ts`) + `WorkspaceGuard` ngay trên `workspaceRoot` của phiên đang chọn (`new TelegramBridgeService(sessions, guard)` ở `server/src/index.ts`).
   - Mặc định có sẵn: `status -s`, `diff --stat`, `log -5 --oneline`.
2. **`kind: 'prompt'` (Gửi vào `stdin` của AI CLI):**
   - Đẩy chuỗi prompt hoặc slash command (`/compact`, `"Kiểm tra lỗi TypeScript và đề xuất cách sửa"`, `"/review"`) kèm `\r` vào phiên CLI đang chọn và kích hoạt bộ theo dõi phản hồi.

### 1.5. Điều khiển khẩn cấp & Vòng đời Tab CLI từ xa
- **Dừng lệnh khẩn cấp (`Ctrl+C`):** Nút trong bảng `Lệnh tắt` gửi byte `\x03` trực tiếp vào PTY để ngắt tác vụ AI/shell đang treo.
- **Mở phiên CLI mới từ xa (tối đa 4 phiên theo `PtySessionManager`):**
  - Trong `/tabs`, có nút `+ Mở phiên mới` → chọn thư mục từ `loadConfig().recentWorkspaces` → chọn `Codex` / `Claude` / `Agy` để khởi tạo PTY từ xa với `defaultPermissionMode`, `defaultReasoningEffort`, `defaultAgyModel` từ `loadConfig()`, kiểm tra `sessions.activeSessionCount() < 4` trước khi tạo.
- **Hoàn tác `/undo` an toàn:** Gọi `undoCheckpoint(workspaceRoot, guard)` và bắt lỗi khi workspace chưa có Shadow Git checkpoint để báo thân thiện về Telegram.
- **Đóng phiên (`Kill`) an toàn:** Nút `Tắt phiên` yêu cầu bấm xác nhận lần 2 (`Xác nhận tắt`) trước khi gọi `sessions.killSession(id)`.

### 1.6. Ràng buộc kỹ thuật Telegram Bot API (`callback_data <= 64 bytes`)
Mọi `callback_data` đều dùng định dạng khóa ngắn + mã phiên rút gọn 8 ký tự (`shortId = sessionId.slice(0, 8)`):
- Chọn/xem/tắt phiên: `u:<short8>`, `t:<short8>`, `rf:<short8>`, `k:<short8>`, `kc:<short8>`
- Duyệt quyền: `ay:<short8>`, `dn:<short8>`, `a1:<short8>`, `d2:<short8>`
- Mở phiên mới: `nw:menu`, `nw:<wsIdx>:<cli>` (`wsIdx` từ `0..9`)
- Lệnh Git & Hệ thống: `g:st`, `g:df`, `g:lg`, `sig:int`, `un:ask`, `un:ok`
- Lệnh tắt tùy chỉnh: `sc:<shortId>` (tối đa 12 ký tự)


### 1.7. Định danh phiên và vòng đời callback
- Không dùng tiền tố 8 ký tự làm định danh duy nhất. Callback chỉ mang mã ngắn khi server có ánh xạ mã → `sessionId` đầy đủ và kiểm tra tính duy nhất; nếu không có ánh xạ, tra tất cả phiên theo tiền tố và từ chối khi có 0 hoặc nhiều hơn 1 kết quả.
- Mỗi callback phải kiểm tra phiên vẫn tồn tại, ở trạng thái cho phép thao tác, thuộc workspace hợp lệ và action được phép tại thời điểm xử lý; không tin dữ liệu callback chỉ vì Telegram phát ra.
- Callback hết hạn/không hợp lệ phải trả `answerCallbackQuery` giải thích ngắn gọn, không thực thi lệnh. Có thể dùng nonce/token ngắn hạn gắn với hành động và phiên để ngăn nút cũ bị tái sử dụng.
- Tất cả `callback_data` phải được kiểm tra bằng `Buffer.byteLength(value, 'utf8') <= 64`; test cả dữ liệu đầu vào biên, không chỉ các hằng số hiện tại.

### 1.8. Quy tắc xác định đích và duyệt prompt
- Nút duyệt quyền trong tin nhắn cảnh báo phải gắn với đúng `sessionId` và prompt đang chờ; chỉ gửi nếu phiên còn hoạt động, prompt chưa hết hạn và chưa được trả lời. Sau khi xử lý, đánh dấu prompt đã dùng để tránh gửi lặp.
- Nếu có nhiều phiên chờ quyền, tuyệt đối không suy đoán phiên đích từ `selectedSessionId` hoặc phiên hỏi gần nhất. Nút trong cảnh báo luôn ưu tiên phiên/prompt được gắn trên nút.
- Bàn phím `Đồng ý`/`Từ chối` chung chỉ hoạt động khi có đúng một prompt còn hiệu lực cho đích đã chọn. Nếu không có hoặc có nhiều prompt hợp lệ, yêu cầu người dùng mở `/tabs` và chọn nút duyệt trong thông báo tương ứng; không gửi ký tự mù vào terminal.
- Chọn câu trả lời theo loại prompt đã phát hiện (`y/n` hoặc `1/2`) tại thời điểm tạo cảnh báo; không dựa vào trạng thái có thể đã bị ghi đè bởi output phiên khác. Nếu prompt không phân loại được, không hiển thị nút duyệt tự động.

### 1.9. An toàn thao tác điều khiển từ xa
- Xác minh `chatId` cấu hình cho **mọi** message và callback trước khi thực hiện bất kỳ hành động nào. Từ chối mặc định khi cấu hình thiếu, sai định dạng hoặc không khớp; không dùng username làm cơ chế phân quyền thay thế.
- `/send` và shortcut `kind: 'prompt'` là khả năng điều khiển CLI từ xa. Hiển thị rõ CLI/workspace/phiên đích trước khi gửi; áp dụng giới hạn độ dài, loại bỏ dữ liệu điều khiển không mong muốn và ghi audit tối thiểu (thời gian, action, session, kết quả), không ghi Bot Token hoặc bí mật trong nội dung.
- Shortcut `kind: 'git'` chỉ nhận các subcommand nằm trong allowlist. Không nối `command` do UI/cấu hình cung cấp vào shell command tùy ý; dùng API thực thi Git hiện có với tham số/đối số đã validate và `WorkspaceGuard` trên workspace của phiên đích. Từ chối nếu workspace không xác định hoặc không thuộc phạm vi cho phép.
- `Ctrl+C` có thể hủy tác vụ hoặc thay đổi trạng thái công việc; hiển thị phiên đích và yêu cầu xác nhận trong UI Telegram trước khi gửi. Mở/đóng phiên, thao tác Git có tính phá hủy và Undo cũng phải xác nhận hai bước, có timeout, chỉ dùng một lần.
- Undo phải cho xem checkpoint/hash, thời điểm và tóm tắt thay đổi trước khi xác nhận. Nêu rõ file chưa theo dõi, file bị sửa ngoài checkpoint và giới hạn của Shadow Git; không gọi `git clean`/xóa file nếu chưa xác định chính xác phạm vi và có xác nhận rõ ràng.
- Thao tác tạo phiên mới phải kiểm tra lại workspace nằm trong danh sách `recentWorkspaces` tại thời điểm thực thi, CLI hợp lệ, quota PTY còn chỗ và giới hạn số phiên; không tin `wsIdx` cũ nếu danh sách workspace đã thay đổi.
- Bot Token chỉ lưu phía server, không bao giờ trả nguyên văn qua status/API, đưa vào log, thông báo Telegram hay lỗi. Trường token để trống nghĩa là giữ token hiện có; phải có hành vi xóa token riêng, tường minh, nếu sản phẩm cần hỗ trợ xóa.

### 1.10. Quy tắc cập nhật tin nhắn Telegram
- `editMessageText` chỉ sửa message do bot gửi. Lưu `chat_id` + `message_id` của message điều khiển do bot tạo; không giả định có thể sửa message lệnh do người dùng gửi.
- Quy định rõ một message điều khiển dùng chung hay một message riêng cho từng màn hình/tab. Khi chưa có message ID hợp lệ, gửi message mới và lưu ID làm message điều khiển kế tiếp.
- Bắt riêng lỗi `message is not modified` và phản hồi nhẹ bằng `answerCallbackQuery`; với các lỗi khác (message đã xóa, hết quyền, lỗi mạng, nội dung vượt giới hạn), ghi nhận lỗi phù hợp và fallback gửi message mới khi an toàn. Tránh vòng lặp gửi lại gây spam.
- Nội dung HTML phải escape dữ liệu workspace, label, output CLI và shortcut; cắt ngắn theo giới hạn Telegram, không cắt giữa entity HTML. Các output/log từ terminal được coi là dữ liệu không tin cậy.

---

## 2. Giao diện Quản lý trên Web UI (`TelegramBridgeModal.tsx`)

Tuân thủ 100% quy chuẩn tại [UI_DESIGN_SYSTEM.md](../../UI_DESIGN_SYSTEM.md):

### 2.1. Quy chuẩn Màu sắc & Component bắt buộc
- **Khung Modal:** `.modal-backdrop` (`role="dialog"`, `aria-modal="true"`) + `.modal-card` (`max-width: 620px`, nền `--bg-surface: #10151c`, viền `--border-strong: rgba(255, 255, 255, 0.16)`, `border-radius: 10px`, `padding: 20px`).
- **Bảng màu:**
  - Nền input / danh sách: `--bg-canvas` (`#090d12`), card phụ: `--bg-elevated` (`#18202a`), hover: `--bg-hover` (`#202b38`).
  - Nút chính / trạng thái Active: `--accent` (`#10b981`), hover `--accent-hover` (`#059669`), badge chữ `#34d399`.
  - Checkbox & Radio (`16px × 16px`, `appearance: none`): viền `#059669`, nền khi chọn `#047857` (hover `#065f46`), dấu tick trắng `#ffffff`.
  - Cảnh báo: `#f59e0b` (`#fbbf24`) · Nguy hiểm / Xóa: `#ef4444` (`#fca5a5`).
- **Icon & CSS tái sử dụng:**
  - **100% Inline Stroke SVG** (`strokeWidth="2"`, `aria-hidden="true"`), **tuyệt đối không dùng emoji** trên giao diện Web.
  - Tái sử dụng đúng các class chuẩn trong `client/src/index.css`: `.git-mgr-tabs`, `.git-mgr-tab`, `.git-mgr-box`, `.dir-list`, `.dir-item`, `.btn`, `.btn-primary`, `.btn-icon-mini`, `.badge`.
  - Chiều cao input/select/button chuẩn `32px`, `outline: none` khi focus, thanh cuộn tối (`scrollbar-color: #374151 transparent`).

### 2.2. Bố cục 2 Tab gọn trong `TelegramBridgeModal.tsx`
1. **Tab 1 — Kết nối & Thông báo:**
   - Công tắc bật/tắt **Remote Mode (Telegram Bridge)** + badge trạng thái (`Đang chạy` / `Đang tắt`).
   - Ô nhập **Bot Token** (`type="password"`, hiển thị bản che `123456...WXYZ` nếu đã lưu) & **Chat ID**.
   - 4 tùy chọn checkbox xanh lá đậm:
     - Gửi thông báo + nút duyệt khi CLI xin quyền (`y/n` hoặc `1/2`).
     - Thông báo khi phiên CLI kết thúc.
     - Tự động trả phản hồi của AI về Telegram sau 3.5s nghỉ (`autoReplyOnIdle`).
     - Hiển thị bàn phím nhanh 2 hàng dưới ô chat (`showReplyKeyboard`).
   - Nút **Gửi tin nhắn Test** & **Lưu cấu hình**.
2. **Tab 2 — Menu & Lệnh tắt dự án:**
   - Danh sách các Lệnh tắt tùy chỉnh (`label`, loại `AI Prompt` hoặc `Git 0-token`, nội dung lệnh, checkbox bật/tắt, nút xóa SVG `TrashIcon`).
   - Form thêm nhanh 1 dòng: `[Tên nút (vd: Check Build)]` + `[Loại: AI Prompt | Git]` + `[Nội dung lệnh]` + nút `+ Thêm`.
   - Nút **Đồng bộ Menu lên Bot** (`POST /api/telegram/sync-menu`) để cập nhật tức thì `setMyCommands` và bàn phím trên Telegram không cần khởi động lại server.

---

## 3. Cấu trúc Lưu trữ & REST API

### 3.1. Mở rộng `~/.aiclistudio/telegram.json` (Tương thích ngược)
```json
{
  "enabled": true,
  "botToken": "...",
  "chatId": "...",
  "notifyOnPermission": true,
  "notifyOnComplete": true,
  "autoReplyOnIdle": true,
  "showReplyKeyboard": true,
  "shortcuts": [
    { "id": "sc1", "label": "Git Diff Stat", "kind": "git", "command": "diff --stat", "enabled": true },
    { "id": "sc2", "label": "Git Log 5", "kind": "git", "command": "log -5 --oneline", "enabled": true },
    { "id": "sc3", "label": "Tóm tắt tiến độ", "kind": "prompt", "command": "Tóm tắt ngắn gọn các thay đổi vừa làm và việc tiếp theo.", "enabled": true },
    { "id": "sc4", "label": "Compact Context", "kind": "prompt", "command": "/compact", "enabled": true }
  ]
}
```

### 3.2. Endpoints (`/api/telegram/*` trong `server/src/http/routes.ts`)
- `GET /api/telegram/status` — Trả trạng thái + `autoReplyOnIdle`, `showReplyKeyboard`, `shortcuts` (luôn che `botToken`).
- `PUT /api/telegram/config` — Lưu toàn bộ cấu hình & danh sách `shortcuts`.
- `POST /api/telegram/toggle` — Bật/tắt nhanh từ Status Bar.
- `POST /api/telegram/test` — Kiểm tra kết nối `getMe` + gửi tin nhắn test.
- `POST /api/telegram/sync-menu` — Đẩy lại `setMyCommands` + cập nhật bàn phím (`ReplyKeyboardMarkup` hoặc `ReplyKeyboardRemove`) ngay lập tức.


### 3.3. Validate cấu hình và hợp đồng API
- `GET /telegram/status` chỉ trả dữ liệu cần cho UI; tuyệt đối không trả token đầy đủ. `shortcuts` chỉ gồm trường đã validate, không chứa dữ liệu nội bộ nhạy cảm.
- `PUT /telegram/config` phải validate kiểu, giới hạn số shortcut, độ dài `id`/`label`/`command`, loại `kind`, ký tự điều khiển và subcommand Git allowlist. Quy ước rõ danh sách `shortcuts` được gửi lên là **thay thế toàn bộ danh sách**; trường bị bỏ qua giữ giá trị cũ, trường gửi sai phải trả lỗi cụ thể và không lưu cấu hình dở dang.
- Chuẩn hóa `id` shortcut duy nhất, không cho ID trùng hoặc callback ID có ký tự ngoài tập cho phép. Không dựa vào `enabled` do client gửi mà bỏ qua kiểm tra server.
- `POST /telegram/sync-menu` phải kiểm tra cấu hình/bot token; khi Bridge tắt hoặc cấu hình thiếu, trả lỗi có mã rõ ràng và không báo đồng bộ thành công giả. Khi Telegram API lỗi, giữ trạng thái hiện tại và trả lỗi an toàn.
- Ghi rõ endpoint theo hai lớp: router định nghĩa `/telegram/...`; URL gọi từ client có thể là `/api/telegram/...` tùy mount prefix thực tế của ứng dụng. Không tạo hai prefix chồng nhau.
- Đọc cấu hình cũ không có `autoReplyOnIdle`, `showReplyKeyboard`, `shortcuts` phải dùng default tương thích; lỗi validate cấu hình mới không được làm mất token/cấu hình cũ.

---

## 4. Lộ trình Triển khai & Kiểm thử

1. **Bước 1 — Đối chiếu hiện trạng & chốt hợp đồng:**
   - Đọc service/routes/client API/modal/tests hiện có; cập nhật bảng mục 0, xác định tương thích lệnh/callback và xác nhận API mount prefix trước khi sửa.
2. **Bước 2 — Backend (`telegramBridgeService.ts` & `routes.ts`):**
   - Mở rộng schema `TelegramBridgeConfig` (`autoReplyOnIdle`, `showReplyKeyboard`, `shortcuts`) với default tương thích và validate server-side.
   - Cài đặt định tuyến `callback_data <= 64 bytes` bằng mã phiên ngắn có ánh xạ/kiểm tra duy nhất theo mục 1.7 (không coi `shortId` 8 ký tự là duy nhất), `editMessageText` (bắt lỗi `message is not modified`), gộp thông minh `Đồng ý`/`Từ chối`, `/git`, `/undo` 2 bước, `Ctrl+C` (`\x03`), mở/tắt phiên từ xa và endpoint `POST /api/telegram/sync-menu`.
3. **Bước 3 — Frontend (`api.ts` & `TelegramBridgeModal.tsx`):**
   - Nâng cấp modal lên 2 Tab (**Kết nối & Thông báo** / **Menu & Lệnh tắt dự án**) với 100% Inline SVG, Dark Slate + Deep Green checkbox đúng chuẩn `UI_DESIGN_SYSTEM.md`.
4. **Bước 4 — Kiểm thử & Tài liệu (`telegramBridgeService.test.ts`, `TELEGRAM_BRIDGE_GUIDE.md`):**
   - Viết unit test kiểm tra: callback không nhập nhằng và không quá 64 byte; chat sai bị từ chối ở message/callback; phiên/prompt hết hạn hoặc nhiều phiên chờ; lưu/đọc cấu hình cũ và mới; validate shortcut và allowlist Git; token không lộ; `editMessageText` và các lỗi/fallback; đồng bộ menu khi bot tắt/lỗi API; phân loại `prompt` vs `git`; xử lý `autoReplyOnIdle`.
   - Chạy `npm run build` (`shared`, `server`, `client`) và `npm test`; kiểm tra quét 0 emoji trên `TelegramBridgeModal.tsx`. Kiểm thử thủ công Telegram với ít nhất hai phiên đồng thời, prompt hết hạn, callback cũ, bot tắt, message điều khiển bị xóa và chat không được cấp quyền.
