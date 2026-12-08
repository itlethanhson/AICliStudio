# Kế hoạch Khắc phục Thanh Cuộn cho Phiên Codex Dài (`AICliStudio`)

> **Mục tiêu:** Bảo đảm người dùng có thể xem lại output dài của Codex CLI, cuộn lên đọc nội dung cũ và quay về cuối phiên mà không làm mất kết nối PTY/WebSocket, không phá hành vi nhập liệu và không ảnh hưởng các CLI khác.

> **Phạm vi:** Tập trung vào Codex CLI. Không áp dụng `--no-alt-screen` cho Claude hoặc Antigravity nếu chưa có kiểm chứng riêng. Trước khi sửa code, phải xác minh phiên bản Codex thực tế và tái hiện lỗi trên môi trường Windows mục tiêu.

---

## 0. Hiện trạng cần đối chiếu trước khi triển khai

Các file liên quan hiện tại:

- `server/src/adapters/CodexAdapter.ts`: xây dựng lệnh khởi chạy Codex cho cả chế độ `node-js` và `ps1`.
- `client/src/terminal/TerminalView.tsx`: đã có `scrollback: 20000`, `scrollToBottom()`, nút **Cuối** với `ArrowDownIcon`, Search addon và logic WebSocket.
- `client/src/index.css`: đã có `.xterm .xterm-viewport { overscroll-behavior: contain; }` và scrollbar tối dùng chung toàn ứng dụng.
- `@xterm/xterm`: terminal client lưu tối đa `20.000` dòng theo cấu hình hiện tại; đây là giới hạn bộ nhớ cuộn phía client, không phải lưu trữ vô hạn.

Vì nút **Cuối** đã tồn tại, không tạo nút thứ hai. Phần frontend chỉ cần kiểm tra, hoàn thiện accessibility và hồi quy hành vi hiện có.

---

## 1. Giả thuyết nguyên nhân và cách xác minh

### 1.1. Alternate Screen Mode của Codex

Codex TUI có thể chạy trong Alternate Screen Mode bằng chuỗi terminal như `\x1b[?1049h`. Khi đó, cách xterm.js quản lý buffer hiển thị và scrollback có thể khiến lịch sử cũ không thể cuộn như chế độ inline.

Đây là **giả thuyết cần kiểm chứng**, không mặc định kết luận rằng mọi trường hợp mất thanh cuộn đều do Alternate Screen.

Trước khi sửa:

1. Chạy đúng binary/entry point mà `CodexAdapter` đang dùng:
   - Node entry: `node <codex-entry> --help` và `node <codex-entry> --version`.
   - PowerShell entry: `powershell.exe ... -File <codex.ps1> --help` và `--version`.
2. Xác minh phiên bản Codex thực tế có hỗ trợ cờ `--no-alt-screen` và nội dung help khớp với mục đích: chạy inline, bảo toàn scrollback.
3. Tái hiện cùng một prompt tạo output dài:
   - Không có `--no-alt-screen`.
   - Có `--no-alt-screen`.
4. Ghi nhận tối thiểu: có xuất hiện scrollbar hay không, `term.buffer.active.baseY`, khả năng cuộn bằng wheel/drag, số dòng giữ lại và hành vi khi output tiếp tục chạy.
5. Chỉ áp dụng cờ nếu kiểm thử cho thấy Codex phiên bản đang dùng chấp nhận cờ và cải thiện đúng lỗi mà không làm hỏng prompt, resize, màu ANSI hoặc thao tác nhập.

### 1.2. CSS viewport của xterm.js

`.xterm-viewport` hiện đã có `overscroll-behavior: contain` và scrollbar tối toàn cục. Không mặc định ép `overflow-y: auto !important`, vì xterm.js tự quản lý viewport và việc ghi đè có thể gây lỗi cuộn, mất đồng bộ hoặc thay đổi hành vi giữa các trình duyệt.

Nếu sau khi bật inline mode thanh cuộn vẫn khó nhìn hoặc không kéo được:

- Kiểm tra computed style, `scrollHeight`, `clientHeight`, `scrollTop` và `overflow-y` trên `.xterm-viewport`.
- Chỉ bổ sung rule tối thiểu cần thiết, ưu tiên selector `.terminal-box .xterm .xterm-viewport`.
- Xác minh trên Chrome/Edge Windows cả khi output đang chạy và khi người dùng đã cuộn lên lịch sử.
- Không dùng `!important` nếu không chứng minh được rule của xterm.js đang thắng cascade và gây lỗi thực tế.

### 1.3. Giới hạn và vòng đời scrollback

`scrollback: 20000` chỉ giới hạn số dòng trong bộ nhớ của terminal client. Cần kiểm tra rõ:

- Khi reconnect WebSocket, `term.reset()` có xóa lịch sử hay không.
- Khi chuyển tab/đổi phiên, `TerminalView` có bị unmount hay vẫn mounted theo nguyên tắc hiện có.
- Khi server gửi serialized headless buffer, lịch sử có được phục hồi đầy đủ hay chỉ output từ thời điểm kết nối.
- Khi vượt quá 20.000 dòng, hệ thống cắt dòng cũ như thế nào và UI có thông báo giới hạn hay không.

Không mở rộng phạm vi sang lưu lịch sử vô hạn hoặc ghi transcript nếu chưa có yêu cầu riêng.

---

## 2. Phương án chỉnh sửa

### 2.1. Backend (`server/src/adapters/CodexAdapter.ts`)

- Sau khi xác minh help/version, thêm `'--no-alt-screen'` vào `cliArgs` cho Codex.
- Cờ phải được truyền đúng cho cả hai nhánh:
  - Node: `[resolved.targetPath, ...cliArgs]`.
  - PowerShell: `[..., resolved.targetPath, ...cliArgs]`.
- Không làm mất hoặc đổi thứ tự bất hợp lý của các tùy chọn hiện có: `--model`, `--dangerously-bypass-approvals-and-sandbox` và `-c model_reasoning_effort=...`.
- Không thêm cờ vào `detectAvailability()` nếu lệnh `--version` không cần cờ đó; chỉ thêm vào lệnh khởi chạy PTY.
- Nếu Codex phiên bản cũ không hỗ trợ cờ, phải có lỗi rõ ràng hoặc cơ chế tương thích đã được quyết định trước; không âm thầm truyền cờ làm phiên khởi động thất bại.
- Không áp dụng thay đổi này cho `ClaudeAdapter` hoặc `AntigravityAdapter`.

### 2.2. Frontend CSS (`client/src/index.css`)

- Giữ nguyên scrollbar tối dùng chung theo `UI_DESIGN_SYSTEM.md` nếu đã đủ tương phản.
- Chỉ bổ sung hoặc điều chỉnh rule `.xterm .xterm-viewport` sau khi đo thực tế:
  - `overflow-y: auto` chỉ khi cần và không gây xung đột với xterm.js.
  - `overscroll-behavior: contain` giữ nguyên.
  - `scrollbar-width: thin` và `scrollbar-color` chỉ khai báo riêng nếu scrollbar global không áp dụng đúng.
  - Pseudo-element WebKit có thumb rõ trên nền `#090d12`/`#10151c`, nhưng không dùng màu quá sáng gây lệch design system.
- Không dùng scrollbar trắng mặc định.
- Kiểm tra layout khi terminal nằm bên trái/phải, khi panel Inspector mở và khi thay đổi kích thước cột.

### 2.3. Tiện ích điều hướng nhanh (`client/src/terminal/TerminalView.tsx`)

Nút **Cuối** đã có trong toolbar và đang gọi:

```ts
termRef.current?.scrollToBottom();
termRef.current?.focus();
```

Không tạo nút mới. Cần hoàn thiện/kiểm tra:

- Có nhãn hiển thị **Cuối**, `title` và accessible name phù hợp.
- Dùng `ArrowDownIcon` inline SVG, không dùng emoji.
- Không làm mất focus terminal sau khi nhảy cuối.
- Nếu `termRef.current` chưa sẵn sàng, thao tác không được gây lỗi.
- Nút hoạt động sau reconnect và sau khi đổi kích thước terminal.
- Không tự động gọi `scrollToBottom()` mỗi lần có output nếu người dùng đang cuộn lên đọc lịch sử. Chỉ tự cuộn khi viewport vốn đang ở gần cuối; nếu đang xem lịch sử, giữ nguyên vị trí đọc.

Nếu cần phát hiện trạng thái đang ở cuối, dùng API/buffer của xterm.js hoặc đo viewport một cách an toàn; không truy cập private field không ổn định nếu không có fallback.

---

## 3. Kiểm thử tự động

### 3.1. Backend adapter

Bổ sung unit test cho `CodexAdapter` hoặc helper xây dựng args để kiểm tra:

1. `--no-alt-screen` xuất hiện đúng một lần trong lệnh khởi chạy.
2. Cả nhánh Node và PowerShell đều nhận được cờ.
3. `--model` vẫn giữ đúng giá trị.
4. Permission mode `full-access` vẫn truyền `--dangerously-bypass-approvals-and-sandbox`.
5. Reasoning effort vẫn truyền đúng `-c model_reasoning_effort="..."`.
6. Không làm thay đổi lệnh `detectAvailability()` ngoài hành vi cần thiết.
7. Không truyền cờ sang adapter khác.
8. Trường hợp Codex không hỗ trợ cờ được xử lý theo chính sách tương thích đã chốt.

### 3.2. Frontend/terminal behavior

Nếu hạ tầng test cho phép, kiểm tra:

- Nút **Cuối** gọi `scrollToBottom()` và focus terminal.
- Không phát sinh lỗi khi terminal chưa mount hoặc đã dispose.
- Khi output mới đến lúc người dùng đang ở cuối, terminal tiếp tục theo dõi output mới.
- Khi người dùng đã cuộn lên, output mới không kéo viewport về cuối ngoài ý muốn.
- Sau reconnect, nút **Cuối** vẫn hoạt động.
- Thanh cuộn hiển thị đúng khi output vượt quá chiều cao viewport.

Nếu không có DOM test phù hợp cho xterm.js, ghi nhận đây là kiểm thử thủ công bắt buộc thay vì tạo test giả không phản ánh renderer thật.

---

## 4. Kiểm thử thủ công và xác minh thực tế

1. Chạy `npm run build` (`shared`, `server`, `client`) và `npm test`.
2. Kiểm tra `codex --help`/entry point thực tế trước khi bật cờ.
3. Khởi động lại AICliStudio sau khi build.
4. Mở một phiên Codex và tạo output dài hơn nhiều lần chiều cao terminal.
5. Kiểm tra:
   - Thanh cuộn dọc xuất hiện.
   - Có thể kéo thanh cuộn, dùng wheel, PageUp/PageDown và phím điều hướng để xem output cũ.
   - Output cũ không bị mất ngay khi output mới tiếp tục chạy.
   - Nút **Cuối** đưa viewport về dòng mới nhất và focus lại terminal.
   - Khi đang đọc lịch sử, output mới không tự kéo xuống cuối.
   - Khi đã ở gần cuối, output mới vẫn theo dõi dòng mới nhất.
   - Ctrl+C, nhập prompt, copy/search và resize vẫn hoạt động.
6. Kiểm tra reconnect WebSocket và chuyển qua lại giữa nhiều tab/phiên.
7. Kiểm tra panel terminal ở cả vị trí trái và phải, cùng Side Inspector và các kích thước cửa sổ khác nhau.
8. Kiểm tra phiên Codex có model, reasoning effort và permission mode khác nhau.
9. Kiểm tra Claude và Agy không bị thay đổi hành vi.
10. Kiểm tra Windows Chrome và Edge; ghi nhận phiên bản browser, Codex CLI và kết quả.

---

## 5. Tiêu chí hoàn thành

Chỉ đánh dấu hoàn thành khi tất cả điều kiện sau đạt:

- Codex CLI phiên bản thực tế hỗ trợ và chạy ổn định với `--no-alt-screen`, hoặc đã có phương án tương thích được chốt rõ.
- Output dài của Codex có thể cuộn lên xem lại trong giới hạn `scrollback: 20000`.
- Nút **Cuối** hiện có hoạt động ổn định, không tạo nút trùng và không làm mất focus/WS.
- Người dùng đang đọc lịch sử không bị kéo xuống cuối ngoài ý muốn.
- Tùy chọn model, permission, reasoning effort và cả hai entry point Node/PowerShell vẫn hoạt động.
- Build và toàn bộ test pass.
- Claude/Agy không bị ảnh hưởng.
- Không có scrollbar trắng, emoji UI hoặc vi phạm `UI_DESIGN_SYSTEM.md`.
- Tài liệu ghi rõ giới hạn 20.000 dòng và hành vi khi reconnect/vượt giới hạn.
