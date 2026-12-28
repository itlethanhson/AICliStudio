# AICliStudio

> **Local Web Studio cho Codex CLI, Claude Code CLI và Antigravity CLI (`agy`)** — kết hợp Terminal thực (`node-pty` / ConPTY + `xterm.js`), Smart Prompt Composer, Shadow Git `/undo`, Shared Context Handoff, và trình duyệt file + so sánh Git Diff bằng Monaco Editor cục bộ.

---

## 1. Công nghệ sử dụng (Tech Stack)

Dự án được tổ chức theo mô hình **npm workspaces** gồm 3 package: `shared`, `server`, `client`.

| Thành phần | Công nghệ / Thư viện | Phiên bản / Ghi chú |
| :--- | :--- | :--- |
| **Runtime & Ngôn ngữ** | Node.js, TypeScript | `Node >= 22.0.0`, `TypeScript ^5.7.2` |
| **Backend HTTP & WS** | Express, `ws` | `express ^4.21.2`, `ws ^8.18.0` (chỉ bind `127.0.0.1:3456`) |
| **Terminal & PTY** | `node-pty`, `@xterm/headless`, `@xterm/addon-serialize` | ConPTY trên Windows, lưu state màn hình VT trên server để replay khi reconnect |
| **Frontend UI** | React, Vite | `react ^19.0.0`, `vite ^6.0.3` |
| **Frontend Terminal** | `@xterm/xterm`, `addon-fit`, `addon-search`, `addon-web-links`, `addon-webgl` | `^5.5.0`, GPU WebGL renderer + fallback DOM, cuộn mượt & resize động |
| **Code & Diff Editor** | `@monaco-editor/react`, `monaco-editor` | `^4.7.0` / `^0.58.0`, lazy-load (`React.lazy`) + Vite `?worker` cục bộ (không CDN) |
| **Kiểm thử (Testing)** | Vitest, Playwright | `vitest ^2.1.8` (44 file, 211 test) + `@playwright/test 1.66.0` (18 ca E2E) |

---

## 2. Cấu trúc thư mục

```text
AICliStudio/
├── shared/src/
│   └── protocol.ts                 # Kiểu dữ liệu & WebSocket/HTTP protocol dùng chung
├── server/src/
│   ├── index.ts                    # Khởi động HTTP + WS server, auth token, PID runtime file
│   ├── config/config.ts            # Cấu hình mặc định (~/.aiclistudio/config.json) & env whitelist
│   ├── security/
│   │   ├── auth.ts                 # Bearer token, Origin check, WS one-time ticket (TTL 30s)
│   │   └── workspaceGuard.ts       # Chặn path traversal, kiểm tra realpath trong workspace
│   ├── pty/
│   │   ├── PtySessionManager.ts    # Vòng đời session PTY, attach/detach, takeover, kill
│   │   ├── HeadlessScreenBuffer.ts # Buffer terminal headless & serialize snapshot khi reconnect
│   │   ├── processRegistry.ts      # Theo dõi & dọn dẹp tiến trình con khi tắt server
│   │   └── windowsSpawn.ts         # Spawn tiến trình an toàn trên Windows (không shell injection)
│   ├── adapters/
│   │   ├── PtyCliAdapter.ts        # Base adapter chạy CLI qua PTY
│   │   ├── CodexAdapter.ts         # Adapter cho OpenAI Codex CLI (codex)
│   │   ├── ClaudeAdapter.ts        # Adapter cho Anthropic Claude Code CLI (claude)
│   │   ├── AgyAdapter.ts           # Adapter cho Antigravity CLI (agy)
│   │   └── envBuilder.ts           # Lọc biến môi trường theo BASE_ENV_WHITELIST + passthrough
│   ├── services/
│   │   ├── cliSettingsService.ts   # Đọc/ghi cấu hình Claude, Codex, tài khoản/model Agy & test kết nối
│   │   ├── cliAuthService.ts       # Đăng nhập/đăng xuất Claude và Codex qua lệnh của CLI
│   │   ├── cliAccountHistory.ts    # Tài khoản Claude và Codex đã dùng, hạn mức đọc lần cuối
│   │   ├── conversationPortabilityService.ts # Export/Import conversation (.aicli-conv.gz) chuyển máy
│   │   ├── ideService.ts           # Cây thư mục, đọc/ghi file & Git diff (qua WorkspaceGuard)
│   │   ├── shadowGitService.ts     # Shadow Git repo ngoài workspace phục vụ /undo
│   │   ├── fileSearchService.ts    # Tìm nhanh file trong workspace cho @mention
│   │   ├── attachmentService.ts    # Lưu ảnh dán/kéo thả vào thư mục tạm của session
│   │   ├── snippetService.ts       # Quản lý thư viện prompt snippets
│   │   ├── sharedContextService.ts # Quản lý Shared Rules & Handoff giữa các CLI
│   │   └── persistentContextService.ts # Lưu Project Memory, lịch sử lệnh & preferences
│   ├── http/
│   │   ├── routes.ts               # Toàn bộ REST API (/api/*)
│   │   └── static.ts               # Phục vụ client build & thiết lập Content-Security-Policy
│   └── ws/WsGateway.ts             # Cổng WebSocket realtime (stdin, stdout, replay, resize)
├── client/src/
│   ├── App.tsx                     # Shell chính, Topbar, Workspace/CLI/Model controls, Split view
│   ├── api.ts                      # Typed HTTP client tự gắn Bearer token
│   ├── terminal/
│   │   ├── TerminalView.tsx        # Component xterm.js kết nối WS & xử lý replay/takeover
│   │   └── terminalSettings.ts     # Tùy chỉnh font, cỡ chữ, cursor, scrollback
│   └── components/
│       ├── SmartPromptComposer.tsx # Ô nhập lệnh thông minh (@file, /slash, dán ảnh, snippets)
│       ├── StructuredLogPanel.tsx  # Chế độ thẻ sự kiện có cấu trúc (Command, File, Error, Success)
│       ├── CommandPaletteModal.tsx # Bảng lệnh nhanh Ctrl+K tìm kiếm & kích hoạt tính năng
│       ├── CodeWorkspaceDrawer.tsx # Drawer Code & Git Diff (lazy-load Monaco Editor + local workers)
│       ├── CliSettingsModal.tsx    # Cài đặt API Key, Model, Tài khoản Agy, Hạn mức & Test kết nối
│       ├── SharedContextModal.tsx  # Quản lý Rules dùng chung & Handoff ngữ cảnh
│       ├── TerminalSettingsModal.tsx
│       ├── WorkspacePickerModal.tsx
│       ├── PillSelect.tsx / ConfirmModal.tsx / Icons.tsx
│   └── types/
│       └── workspaceTabs.ts        # Quản lý state Multi-Tab, Split View & Session Resume
│   └── utils/
│       ├── structuredOutput.ts     # Xử lý ANSI và vị trí con trỏ giữa các đợt output
│       └── structuredLogParser.ts  # Tách ANSI & phân loại dòng stdout thành Structured Cards
└── tests/
    ├── unit/                       # auth, cliSettings, conversationPortability,
    │                               # conversationWorkspaceFilter, handoffErrorClassification,
    │                               # headlessReplay, ideService, milestone2, persistentContext,
    │                               # protocol, shadowGit, sharedContext, structuredLogParser,
    │                               # workspaceGuard
    └── integration/                # ws-lifecycle.test.ts (attach, replay, takeover, auth reject)
```

---

## 3. Tính năng chính

### 3.1. Điều phối đa CLI AI (Multi-CLI Studio)
- Khi mở menu **Model** của Codex ở màn hình khởi chạy hoặc Composer, ứng dụng đọc lại danh sách từ `$CODEX_HOME/models_cache.json` (mặc định `~/.codex/models_cache.json`). Mục **Mặc định** dùng cấu hình CLI. Nếu cache chưa có, bạn vẫn có thể dùng model trong `config.toml` hoặc lựa chọn đã lưu. Danh sách thay đổi khi Codex cập nhật cache.
- Model Claude hiện kèm phiên bản, ví dụ **Opus 5.6**, ở menu chọn và thanh trạng thái. Phiên bản lấy từ danh sách model Claude Code lưu trong `~/.claude.json`. Rê chuột vào một model Claude để chọn mức **Effort**. Nếu phiên đang chạy, đổi model hoặc effort ở đây sẽ khởi động lại phiên.
- Hỗ trợ chuyển đổi mượt mà giữa **Codex CLI (`codex`)**, **Claude Code CLI (`claude`)** và **Antigravity CLI (`agy`)**.
- Chọn **Permission Mode** (`default`, `auto-edit`, `full-auto` / bypass) và **Reasoning Effort** (`default`, `low`, `medium`, `high`) trực tiếp trên giao diện.
- Tự động phát hiện trạng thái cài đặt và phiên bản của từng CLI trên máy (`GET /api/cli/status`).

### 3.2. Terminal thực, Multi-Tab, Split View & Khôi phục phiên (PTY + Replay)
- Nhấp liên kết HTTP hoặc HTTPS trong terminal để mở ngay ở tab mới. Với liên kết có nhãn, rê chuột lên nhãn để xem URL đích trước khi mở.
- Khi tải lại hoặc kết nối lại, các tab nền giữ kích thước của phiên trên server để tránh ngắt dòng sớm. Khi mở tab, terminal tự điều chỉnh theo vùng hiển thị.
- Khi quay lại tab có thêm nội dung, thanh cuộn cập nhật theo lịch sử mới. Trên thanh công cụ mỗi TUI, nhấn **↑ Đầu** để xem dòng đầu tiên còn lưu hoặc **↓ Cuối** để về dòng mới nhất.
- Phiên Agy mới dùng [chế độ inline](https://antigravity.google/docs/settings/?tab=cli) để cuộn lịch sử bằng chuột trong terminal. Nút **Cuối** đưa về dòng mới nhất. Khi Agy đang dùng màn hình riêng, **Đầu** gửi Ctrl+Home và **Cuối** gửi [Ctrl+End](https://antigravity.google/docs/cli/using/?app=antigravity-ide). Tùy chọn chỉ áp dụng cho phiên do AICliStudio khởi chạy.
- Thanh nhanh và Chat hiển thị lựa chọn theo menu đang mở. Kiểm tra kỹ mục cấp quyền lâu dài. Nếu chưa nhận diện được lựa chọn, mở Terminal để thao tác trực tiếp. Nút trả lời thông thường của Codex và Claude tách Enter khoảng 200 ms. Chuỗi phím tùy chỉnh gửi nguyên bản.
- Telegram chỉ duyệt một lần hoặc từ chối bằng nút trong thông báo tương ứng. Để nhắn `y/n`, hãy trả lời đúng tin xin quyền. Bot bỏ qua nút cũ, menu đã đổi và yêu cầu đã xử lý. Bot cũng báo khi AI làm xong một lượt dài, xem hạn mức ba CLI (`/quota`), dừng lượt chạy (`/stop`), lưu checkpoint trước mỗi prompt và bỏ qua tin gửi lúc máy tắt. Xem [hướng dẫn Telegram](docs/TELEGRAM_BRIDGE_GUIDE.md).
- Chạy CLI trong PTY thực sự (`node-pty` / ConPTY, không giới hạn số phiên song song, tùy RAM và CPU của máy), giữ nguyên màu sắc ANSI, spinner, tương tác TUI và phím tắt.
- **Multi-Tab & Split View**: Thanh **Tab Bar** cho phép mở nhiều tab (`+ Tab`), chuyển qua lại không mất kết nối nền, và bật **Split View** để làm việc song song 2 khung cạnh nhau.
- **Session Resume**: Tự động lưu bố cục tab, Split View và `sessionId` vào `localStorage`, đối soát với server khi tải lại trang để kết nối lại đúng buffer đang chạy.
- **Restart 1-click**: Nút `Restart` trên Topbar tự động `Kill` phiên PTY cũ và `Start` phiên mới để nạp lại biến môi trường và cấu hình; nếu bước Handoff lỗi, phiên PTY đang chạy vẫn được bảo toàn.
- Khi kết nối lại, server tạm dừng PTY nếu output chờ phát lại đạt 256 KiB. Nếu lượng chờ vượt 1 MiB, trình duyệt kết nối lại để nhận ảnh chụp màn hình mới.
- **Headless Screen Buffer**: Server duy trì bản sao màn hình terminal bằng `@xterm/headless` và **replay** tức thì về trình duyệt khi F5 hoặc Reconnect.
- Mỗi phiên có một cửa sổ điều khiển. Khi cửa sổ khác tiếp quản, chọn **Chiếm lại quyền** ngay trong tab để kết nối lại. Chờ terminal sẵn sàng trước khi gửi.
- Phiên tạo qua HTTP chờ tối đa 60 giây để trình duyệt kết nối lần đầu. Sau khi đã kết nối, server giữ phiên 10 phút nếu mất mạng.
- Khi tải lại trang, mỗi tab dùng đường hầm thực tế của phiên đang chạy hoặc lựa chọn đã lưu của tab trống. Nếu đường hầm đã bị xóa, hãy chọn lại hoặc chọn **Mặc định** để dùng IP máy.

### 3.3. Smart Prompt Composer (Soạn thảo thông minh)
- Nhấn **Enter** để gửi, **Shift+Enter** để xuống dòng. Claude nhận Enter gần như ngay. Codex cần đọc xong bản dán, nên Composer chờ khoảng 0,3 giây với prompt ngắn và lâu hơn với prompt dài (khoảng 3 giây cho 9.000 ký tự). Không cần nhấn Enter lần hai.
- Composer giữ nháp, tệp và mục chờ trong tab cho đến khi gửi được cả nội dung và Enter qua cùng WebSocket. Nếu kết nối gián đoạn giữa chừng, **Tự chạy** sẽ tắt. Kiểm tra terminal trước khi gửi lại để tránh lặp lệnh.
- **Tự chạy** chỉ gửi tiếp sau khi nhận diện CLI đang chạy rồi quay lại ô nhập trống. Nếu tab báo **Chưa rõ**, hãy kiểm tra terminal trước khi bấm **Chạy ngay**. Khi có menu xác nhận, hãy chọn trong menu trước khi gửi prompt.
- Nháp được lưu theo phiên trong `sessionStorage` của tab trình duyệt. F5 khôi phục nội dung và đường dẫn tệp đính kèm. Hàng đợi và dữ liệu ảnh không được lưu ở đây. Đóng tab CLI sẽ xóa nháp của phiên đó.
- Mỗi tab hiển thị thời gian của lượt CLI, không theo dõi tiến độ triển khai web. **Chưa rõ** ẩn đồng hồ. Khi CLI trở về ô nhập trống, tab hiện **Đã xong** nếu đã nhận diện được lượt chạy, hoặc **Sẵn sàng** nếu thiếu tín hiệu đó. Khi đọc lịch sử, nút **Cuối** hiện số dòng mới và đưa bạn về cuối terminal.
- **`@` File Mention**: Gõ `@` để tìm và chèn đường dẫn file trong workspace (`fileSearchService`, tự bỏ qua `node_modules`, `.git`, `dist`...).
- **Dán / Đính kèm ảnh**: Dán trực tiếp ảnh (`Ctrl+V`) hoặc chọn file để lưu tạm vào session và chèn đường dẫn cho CLI đọc.
- **Slash Commands tích hợp**:
  - `/undo`: Hoàn tác thay đổi mã nguồn về checkpoint gần nhất thông qua **Shadow Git**.
  - `/compact`, `/clear`, `/reset`: Gửi lệnh tối ưu hoặc làm mới ngữ cảnh.
  - `/snippet`: Chèn nhanh mẫu prompt tái sử dụng (`snippetService`).
- **Lệnh Shell & Git** (nút **Mẫu**, 0 token AI): lệnh tạo sẵn để khởi tạo repo, pull, push, làm việc nhóm, gộp nhánh vào `main` và xử lý conflict. Khi lệnh lỗi hoặc còn conflict, bảng kết quả gợi ý lệnh cần chạy tiếp. Lệnh bỏ thay đổi như `git restore .` hay `git merge --abort` được sao lưu trước, lấy lại trong `/timeline`.

### 3.4. Shadow Git Checkpoints (`/undo` an toàn)
- Các tab cùng workspace dùng chung kho Shadow Git tại `~/.aiclistudio/checkpoints/<hash>/.git`. Server xử lý lần lượt các thao tác checkpoint, Undo và khôi phục trong từng workspace.
- Với Codex, Claude và Agy, Enter không chờ checkpoint: Composer gửi prompt và lưu checkpoint song song. CLI tùy chỉnh có thể chạy lệnh ngay khi nhận Enter, nên vẫn chờ lưu xong (tối đa 20 giây). Nếu terminal chưa bật chế độ dán nguyên khối, prompt nhiều dòng sẽ đợi lưu xong mới dán. Các lệnh bắt đầu bằng `/` được xử lý riêng.
- Nếu checkpoint chưa xong sau 3 giây, server bỏ mốc đó để không lưu nhầm file AI vừa sửa, và Composer báo prompt đã gửi nhưng chưa có mốc. `/undo` không quay lại được trước prompt đó. Với dự án rất lớn, hãy mở thư mục con nhỏ hơn hoặc bấm `Tắt lưu mốc` để không quét nữa.
- Khi bạn bắt đầu gõ, Composer nhờ server quét trước thay đổi trong dự án (tối đa 20 giây một lần) để checkpoint lúc nhấn Enter xong nhanh. Bước này không tạo checkpoint.
- Nếu lưu lỗi, Composer giữ nháp hoặc mục chờ và tắt **Tự chạy**. Khi vẫn điều khiển cùng phiên và chưa sửa nội dung, bạn có thể gửi lại để thử lưu mà không dán trùng. Nếu mất kết nối hay đã sửa trực tiếp trong TUI, kiểm tra dòng nhập trước khi gửi lại.
- Trước mỗi lần Undo/khôi phục, bản hiện tại được tự động sao lưu (giữ 20 bản gần nhất) và có thể lấy lại trong `/timeline`.

### 3.5. Shared Context, Persistent Memory & Agy Handoff
- **Project Memory & Command History**: Lưu ghi chú dự án, preferences và lịch sử lệnh theo workspace/session (`persistentContextService`).
- **Shared Rules & Handoff**: Chia sẻ quy tắc chung và tạo gói **Handoff** (kể cả trích xuất ngữ cảnh từ hội thoại Antigravity `agy`) để chuyển tiếp việc giữa Codex, Claude và Agy mà không phải giải thích lại từ đầu.

### 3.6. Cài đặt API, Tài khoản Agy, Hạn mức & Test kết nối
- Giao diện **CLI & API Settings** (`CliSettingsModal.tsx`):
  - Cấu hình trực tiếp **Claude** (`~/.claude/settings.json`: Base URL, Auth Token, Model) và **Codex** (`~/.codex/auth.json`, `~/.codex/config.toml`: API Key, Model, Base URL).
  - Hiển thị **Tài khoản Agy (Google)** đang đăng nhập, chọn **Model Agy**, theo dõi **Hạn mức tuần/giờ & thời gian reset**.
  - Chọn **Codex CLI** hoặc **Claude CLI** để xem **Mức sử dụng tài khoản**. Bấm nhãn Usage trên thanh trạng thái để mở đúng tab. Mỗi kỳ 5 giờ và 7 ngày hiển thị phần trăm đã dùng, còn lại, thời gian đặt lại và cảnh báo từ 85%. Bảng tự làm mới mỗi phút khi trang hiển thị. Bấm **Làm mới** để kiểm tra ngay.
  - Tab **Claude CLI** và **Codex CLI** có nút **Đăng nhập**, **Đổi tài khoản** và **Đăng xuất**. Việc đăng nhập diễn ra trong trình duyệt mặc định. Nếu trình duyệt không mở, bấm liên kết trong bảng. Với Claude, trang mở từ liên kết này hiện một mã để dán lại vào ô bên dưới. Khi đổi tài khoản, tài khoản cũ được giữ đến khi đăng nhập xong. Đăng xuất áp dụng cho CLI trên cả máy, không chỉ trong AICliStudio. API key đã nhập trong cấu hình không bị xóa.
  - Mục **Tài khoản đã dùng** liệt kê tối đa 20 tài khoản từng đăng nhập ở mỗi CLI, kèm phần trăm còn lại và thời gian đặt lại của hai kỳ. Khi qua giờ đặt lại, dòng đó hiện **Đã hồi**. Đây là số liệu đọc lần cuối khi tài khoản còn đăng nhập trên máy này. Danh sách chỉ lưu email, gói và hạn mức trong `~/.aiclistudio/cli_accounts.json`, không lưu token, nên muốn dùng lại tài khoản cũ cần đăng nhập lại.
  - Codex đọc tài khoản và hạn mức ChatGPT qua [Codex App Server](https://developers.openai.com/codex/app-server/). Claude lấy hạn mức từ [status line](https://code.claude.com/docs/en/statusline) khi CLI cung cấp sau phản hồi trong phiên mở từ AICliStudio. Dự án có status line riêng được giữ nguyên. Khi hết kỳ hoặc thiếu dữ liệu, ứng dụng chờ số liệu mới.
  - Token theo model tính từ lịch sử trên máy của từng CLI, gồm các tài khoản từng dùng. Với Codex, Input đã bao gồm token đọc từ cache. Ứng dụng không gửi prompt để kiểm tra Usage.
  - Nút **Test kết nối** (`POST /api/cli/test`) kiểm tra trực tiếp CLI/API với `stdin` đóng (`stdio: ['ignore', 'pipe', 'pipe']`) để tránh treo CLI.
  - **Tự động Passthrough `env_key`**: `envBuilder.ts` tự đọc các `env_key` khai báo trong `~/.codex/config.toml` (như `HHTECH_API_KEY`), lấy từ `process.env` hoặc dự phòng từ `~/.codex/.env` mà không làm rò rỉ biến ngoài whitelist.
  - **Chọn & Di chuyển Conversation Antigravity (`agy` / `claude` / `codex`)**:
    - Menu **Chat** đồng bộ danh sách conversation từ `agy` CLI + `conversation_summaries.db` + trạng thái ghim (`agyhub_summaries_proto.pb`), phân nhóm **Pinned Conversations** / **Conversations**, hỗ trợ tìm kiếm nhanh và lọc chính xác theo đường dẫn workspace chuẩn hóa (`normalizeWorkspacePath`).
    - Ở tab **Claude**, menu này hiện các phiên Claude Code đã lưu của workspace đang mở (`~/.claude/projects`). Chọn một phiên để mở lại bằng `claude --resume <id>`. Chưa hỗ trợ đổi tên hoặc xóa phiên Claude tại đây.
    - Ở tab **Codex**, menu này hiện các phiên Codex của workspace, mở lại bằng `codex resume <id>`.
    - Tab **Claude** và **Codex** tự ghi nhớ phiên đang chạy. Restart, đổi model, đổi quyền, hoặc Start lại sau khi server dừng đều mở tiếp phiên đó. Muốn bắt đầu trống, chọn `Phiên mới` hoặc mở tab mới.
    - Phiên **Agy** mở lại bằng `--conversation <id>`. Nếu gặp `AGY_CONVERSATION_NOT_FOUND`, tự làm mới danh sách và hỏi người dùng chọn phiên mới hoặc hủy an toàn.
    - **Export / Import Conversation (Đơn lẻ & Batch Pinned)**: Trong **Cài đặt -> Tab Agy**, cho phép xuất từng conversation hoặc **`Export Pinned`** toàn bộ hội thoại đã ghim thành file `.aicli-conv.gz` để import sang máy tính khác an toàn.

#### Thống kê phiên chat và tiết kiệm token
- Bấm **Thống kê** trên thanh trạng thái, hoặc tìm trong `Ctrl+K`. Bảng đọc log Claude, Codex và Agy của workspace đang mở, không gọi AI nên không tốn token.
- **Tổng quan** gộp 10 phiên mới nhất. Chọn một phiên để xem biểu đồ ngữ cảnh theo lượt gọi, chỗ tốn token kèm cách sửa, yêu cầu tốn nhiều nhất và kết quả công cụ dài nhất.
- **Quy tắc tiết kiệm token** và **Tóm tắt để mở phiên mới** là văn bản thường, dùng được với mọi AI. Bấm **Sao chép** hoặc **Chèn vào ô nhập**. Hãy xem lại bản tóm tắt trước khi gửi, vì chỉ các dạng khóa và token thường gặp được che.
- Khi phiên đang chạy có log đọc được, thanh trạng thái hiện `Ngữ cảnh` kèm số token mỗi lượt đang đọc. Trên 100 nghìn token, nhãn đổi màu và có `Tạo tóm tắt` để lấy nội dung mở phiên mới. Hai tab Codex hoặc Agy cùng workspace thì không hiện, vì không biết chắc log nào của tab nào.
- Số token lấy từ log của CLI. Riêng kích thước kết quả công cụ là ước tính. CLI tùy chỉnh không có log chung nên chưa thống kê được.

### 3.7. Code Explorer & Git Diff Viewer (Monaco Editor cục bộ)
- Bấm nút **Code** trên Topbar để mở **CodeWorkspaceDrawer** chia đôi màn hình cùng Terminal:
  - **Tab Files**: Duyệt cây thư mục workspace, mở file với syntax highlighting, chỉnh sửa và lưu nhanh bằng `Ctrl+S`.
  - **Tab Git Diff**: Liệt kê các file đã thay đổi (`git status`) và xem so sánh trực quan bằng Monaco `DiffEditor` (bản gốc vs bản sửa).
- Terminal và cây thư mục chưa tải Monaco. Khi mở file hoặc xem Git Diff lần đầu, trình duyệt tải editor, CSS và worker cần thiết từ `dist/assets/`.

### 3.8. Structured Mode & Command Palette (`Ctrl+K`)
- Khi CLI vẽ lại tiến độ, Structured cập nhật dòng cũ trong phạm vi 80 dòng gần nhất. Các dòng giống nhau được in riêng vẫn giữ nguyên. Mỗi prompt mới bắt đầu một vùng riêng.
- **Structured Mode**: Bấm nút **`Structured`** trên Topbar để chuyển sang chế độ thẻ sự kiện có cấu trúc (`Command`, `File`, `Error`, `Success`, `Output`) kèm bộ lọc, tìm kiếm log và `Auto-scroll`; `TerminalView` vẫn giữ kết nối nền nên không làm ngắt phiên PTY.
- **Command Palette (`Ctrl+K` / `Cmd+K`)**: Hoạt động toàn cục (kể cả khi đang focus trong `xterm.js`), hỗ trợ tìm nhanh và thực thi bằng bàn phím (`↑`/`↓`/`Enter`/`Esc`) cho mọi thao tác View, Session, CLI, Settings và Slash commands.

---

## 4. Luồng xử lý cốt lõi (Processing Flows)

### 4.1. Luồng khởi động & Xác thực kết nối (Auth & WebSocket Ticket)
Server chỉ lắng nghe tại `127.0.0.1:3456` và tạo Bearer Token ngẫu nhiên theo từng phiên chạy.

```mermaid
sequenceDiagram
    participant C as Client (React)
    participant H as HTTP Server (Express)
    participant A as Auth Guard
    participant W as WsGateway

    C->>H: GET / (kèm token trong session/bootstrap)
    C->>H: POST /api/ws-ticket (Header: Authorization Bearer + Origin)
    H->>A: Kiểm tra Bearer Token & Origin allowlist
    A-->>H: Cấp one-time ticket (TTL 30s)
    H-->>C: { ticket }
    C->>W: WS Upgrade /ws?ticket=...&sessionId=...
    W->>A: Tiêu thụ one-time ticket & kiểm tra Origin
    A-->>W: Hợp lệ (ticket bị hủy ngay sau 1 lần dùng)
    W-->>C: Gửi snapshot replay từ HeadlessScreenBuffer
```

### 4.2. Luồng chạy CLI & Tương tác Terminal (PTY Lifecycle)

```mermaid
flowchart LR
    UI["TerminalView / SmartPromptComposer"] -->|WS stdin / resize| WS["WsGateway"]
    WS --> PM["PtySessionManager"]
    PM -->|Spawn an toàn| AD["CliAdapter (Codex / Claude / Agy)"]
    AD -->|envBuilder + windowsSpawn| PTY["node-pty (ConPTY)"]
    PTY -->|stdout / ANSI stream| HSB["HeadlessScreenBuffer (@xterm/headless)"]
    PTY -->|stdout realtime| WS
    HSB -->|Serialize snapshot khi reconnect| WS
    WS -->|Render| UI
```

### 4.3. Luồng bảo vệ Workspace & IDE / Shadow Git (`/api/ide/*` & `/undo`)

```mermaid
flowchart TD
    REQ["Request: /api/ide/file, /api/ide/tree, /api/ide/git/*"] --> WG["WorkspaceGuard"]
    WG -->|realpathSync + kiểm tra nằm trong workspaceRoot| CHECK{"Hợp lệ?"}
    CHECK -- "Không (../, symlink thoát ngoài)" --> DENY["403 Forbidden / Reject"]
    CHECK -- "Có" --> SVC["ideService / shadowGitService"]
    SVC -->|Đọc/Ghi <= 512 KiB, chặn binary| FS["Workspace Files / Git / Shadow Repo"]
```

---

## 5. Mô hình bảo mật (Security Model)

1. **Localhost Binding & Bearer Auth**: Server chỉ bind `127.0.0.1`, mọi API đều yêu cầu `Authorization: Bearer <token>` (lưu tại `~/.aiclistudio/run/<pid>.json`).
2. **Strict Origin & One-Time WS Ticket**: Chặn CSRF/Cross-Site WebSocket Hijacking bằng kiểm tra `Origin` header và vé WebSocket dùng 1 lần (hết hạn sau 30 giây).
3. **Content Security Policy (CSP)**: Thiết lập tại `server/src/http/static.ts`:
   `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; object-src 'none'; frame-ancestors 'none'`
4. **WorkspaceGuard**: Chuẩn hóa `realpath` (tương thích đường dẫn ngắn 8.3 trên Windows) để chặn mọi hành vi path traversal (`../`) hoặc symlink vượt ra ngoài thư mục dự án.
5. **Env Whitelist**: `envBuilder.ts` chỉ truyền các biến hệ thống thiết yếu (`BASE_ENV_WHITELIST`) và các key API được khai báo trong `envPassthrough` (`OPENAI_API_KEY`, `CODEX_HOME`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) xuống tiến trình CLI con.

---

## 6. Danh sách REST API (`/api`)

| Nhóm | Method & Endpoint | Chức năng |
| :--- | :--- | :--- |
| **Config** | `GET /api/config`, `PUT /api/config/preferences` | Lấy cấu hình & cập nhật tùy chọn mặc định |
| **CLI & Settings** | `GET /api/cli/status`, `GET /api/cli/settings` | Kiểm tra CLI có sẵn và đọc cấu hình, bao gồm danh sách ID trong `codex.models` |
| | `PUT /api/cli/settings/claude`, `PUT /api/cli/settings/codex` | Lưu cài đặt Claude / Codex |
| | `GET /api/cli/{codex,claude}/quota` | Hạn mức tài khoản 5 giờ và 7 ngày |
| | `GET /api/cli/{codex,claude}/usage` | Thông tin đăng nhập, hạn mức, tài khoản đã dùng (`accounts`) và token theo model hôm nay, 7 ngày qua. Dùng `?refresh=1` để đọc lại thông tin tài khoản |
| | `GET/POST/DELETE /api/cli/{codex,claude}/login` | Xem trạng thái, bắt đầu, hủy đăng nhập |
| | `POST /api/cli/claude/login/code` | Gửi mã từ trang đăng nhập Claude (`code`) |
| | `POST /api/cli/{codex,claude}/logout` | Đăng xuất CLI, trả về tài khoản CLI còn nhận |
| | `DELETE /api/cli/{codex,claude}/accounts/:id` | Xóa một tài khoản khỏi danh sách đã dùng |
| | `GET /api/cli/claude/conversations?workspace=`, `GET /api/cli/codex/conversations?workspace=` | Danh sách phiên Claude Code, Codex đã lưu của workspace |
| | `GET /api/cli/agy/account`, `/models`, `/conversations` | Lấy tài khoản, model/hạn mức & hội thoại Agy (lọc theo `?workspace=`) |
| | `POST /api/cli/agy/conversations/:id/prepare-handoff` | Trích xuất Handoff (`.agents/context_handoff.md`) cho Claude/Codex |
| | `GET /api/cli/agy/conversations/:id/export`, `/export-pinned`, `POST /.../import` | Đóng gói xuất đơn lẻ/batch Pinned (`.aicli-conv.gz`) & import sang máy khác |
| | `POST /api/cli/test` | Kiểm tra kết nối tới CLI / nhà cung cấp |
| **Thống kê phiên** | `GET /api/insights/sessions?workspace=`, `/overview?workspace=` | Danh sách phiên có log và tổng quan 10 phiên mới nhất |
| **Ngữ cảnh đang chạy** | `GET /api/sessions/:id/context` | Phiên chat của terminal và số token lượt gọi cuối đã đọc |
| | `GET /api/insights/sessions/:cli/:id?workspace=` | Phân tích một phiên `claude`, `codex` hoặc `agy` |
| **Filesystem** | `GET /api/fs/git-branch`, `GET /api/fs/dirs` | Lấy nhánh Git hiện tại & duyệt thư mục chọn workspace |
| **Sessions & PTY** | `GET /api/sessions`, `POST /api/sessions`, `DELETE /api/sessions/:id` | Liệt kê, khởi tạo & tắt phiên CLI |
| | `GET /api/sessions/:id/files`, `POST /api/sessions/:id/attachments` | Tìm file `@mention` & tải ảnh/file đính kèm (tối đa 10 MB) |
| **Shadow Git** | `GET /api/sessions/:id/checkpoints`, `POST /.../checkpoints`, `POST /.../checkpoints/prepare`, `POST /.../undo` | Quản lý checkpoint & hoàn tác `/undo` |
| **Shared Context** | `GET /api/sessions/:id/shared-context`, `POST /.../rules`, `POST /.../handoff`, `POST /.../handoff-from-agy` | Quản lý Shared Rules & tạo Handoff giữa các CLI |
| **Snippets** | `GET /api/snippets`, `POST /api/snippets`, `DELETE /api/snippets/:id` | Quản lý thư viện prompt snippets |
| **Memory** | `GET /api/context`, `PUT /api/context/memory`, `PUT /api/context/settings`, `GET/DELETE /api/context/history/:sessionId` | Quản lý bộ nhớ dự án & lịch sử lệnh |
| **IDE & Git Diff** | `GET /api/ide/tree`, `GET /api/ide/file`, `PUT /api/ide/file` | Duyệt cây thư mục, đọc & lưu file trong workspace |
| | `GET /api/ide/git/changes`, `GET /api/ide/git/diff` | Lấy danh sách file thay đổi & nội dung so sánh Diff |
| **Git Sync & PR** | `GET /api/git/sync-status`, `POST /api/git/sync-action` | Kiểm tra `↑ Ahead / ↓ Behind` & `fetch` / `pull` / `push` nhanh 1-click |
| | `GET /api/git/prs`, `POST /api/git/prs/{summary,create,checkout,merge}` | Tạo PR (tự điền từ commits), xem/checkout/merge PR qua `gh` CLI |
| | `GET /api/git/working-tree`, `POST /api/git/{stage,suggest-commit,commit}` | Stage chọn lọc từng file, gợi ý Commit Message, Commit & Push |
| | `POST /api/git/conflict/{action,snippet}` | Đọc đoạn conflict gửi AI sửa & chạy Continue / Abort Merge/Rebase |
| **Per-Tab Tunnel** | `GET/POST /api/tunnels`, `DELETE /api/tunnels/:id`, `POST /api/tunnels/:id/test` | Quản lý SSH Dynamic Tunnel (`ssh -D` + HTTP→SOCKS5 bridge) & Proxy riêng theo từng Tab, Test Geo-IP (`CN`) |
| **Agy Conversations** | `POST /api/cli/agy/conversations/batch-delete`, `GET/DELETE /.../trash`, `POST /.../trash/:id/restore` | Xóa chọn lọc/hàng loạt phiên chat vào Thùng rác 30 ngày, tự động dọn quá hạn, khôi phục hoặc dọn sạch |
| **System** | `POST /api/ws-ticket`, `POST /api/shutdown` | Cấp vé kết nối WebSocket & tắt server an toàn |

---

## 7. Hướng dẫn cài đặt & chạy dự án

### Yêu cầu hệ thống
- **Node.js** `>= 22.0.0` (khuyến nghị Node 22/24 LTS).
- Đã cài đặt ít nhất một trong các CLI: `codex`, `claude`, hoặc `agy` trong `PATH`.
- Trên Windows: cần công cụ build C++ cho `node-pty` nếu cài mới từ source.

### Cài đặt & Build
```bash
# 1. Cài đặt toàn bộ dependencies cho các workspaces
npm install

# 2. Build shared -> server -> client
npm run build
```

### Chạy ứng dụng

#### 1. Chế độ Production (khuyên dùng khi sử dụng hằng ngày)
Phục vụ bản đã biên dịch (`client/dist` + `server/dist`) tại một cổng duy nhất **`http://127.0.0.1:3456`**:
```bash
# Build lại toàn bộ (cần chạy lại mỗi khi pull code mới hoặc sửa code)
npm run build

# Khởi chạy server production
npm start
```

#### 2. Chế độ Phát triển / Dev (hot-reload, không cần `npm run build`)
Phù hợp khi sửa code hoặc test nhanh giao diện/API mới:
1. **Tắt server production** đang giữ cổng `3456` nếu có (`Ctrl + C`).
2. *(Chỉ khi `shared/src` vừa có thay đổi mới sau khi `git pull`)* Build nhanh gói dùng chung:
   ```bash
   npm run build --workspace=shared
   ```
3. Mở **2 terminal** chạy song song:
   ```bash
   # Terminal 1: Backend (tsx watch src/index.ts — chạy cổng 3456)
   npm run dev:server

   # Terminal 2: Frontend Vite (HMR — chạy cổng 5173, tự proxy /api & /ws sang 127.0.0.1:3456)
   npm run dev:client
   ```
4. Mở nguyên liên kết `Open URL` do `dev:server` in ra, dạng `http://127.0.0.1:5173/#token=<token>`. Nếu backend khởi động lại và đổi token, dùng liên kết mới. Giữ riêng token này.

> **Chuyển qua lại nhanh:**
> - **Production → Dev:** Dừng `npm start` (`Ctrl + C`) → chạy `npm run dev:server` + `npm run dev:client` → mở liên kết `Open URL` của backend dev.
> - **Dev → Production:** Dừng 2 terminal dev (`Ctrl + C`) → chạy `npm run build && npm start` → mở `http://127.0.0.1:3456`.

### Chạy kiểm thử (Tests)
```bash
npm test
```
Bộ test sử dụng **Vitest** (`tests/unit/*` và `tests/integration/ws-lifecycle.test.ts`), kiểm tra từ bảo mật `auth`, `WorkspaceGuard`, `HeadlessScreenBuffer` replay, `ShadowGitService` (`/undo`), `cliSettings`, `ideService`, đến vòng đời WebSocket PTY thực tế.

Kiểm thử trình duyệt (E2E) dùng **Playwright** trên Chrome đã cài sẵn trong máy:
```bash
npm run build      # E2E chạy bản build trong server/dist và client/dist
npm run test:e2e
```
- Mỗi ca chạy một server riêng ở cổng ngẫu nhiên, thư mục người dùng tạm và một CLI Node giả (`tests/e2e/fixtures/fake-cli.mjs`), nên không cần tài khoản Codex, Claude hay Agy.
- Bộ test gồm `session`, `composer`, `editor` và `smoke`: 10 tab chạy cùng lúc, Split View, F5, đóng tab, hàng đợi, menu quyền, file đính kèm, bản nháp, chiếm quyền hai cửa sổ, mất kết nối, Monaco và diff.
- Dùng trình duyệt khác bằng biến `E2E_BROWSER_CHANNEL`, ví dụ `msedge`. Khi lỗi, ảnh chụp, trace và log CLI giả nằm trong `test-results/e2e/`.

Đo độ bền (sau `npm run build`, dùng cùng server tách biệt và CLI giả):
```bash
npx tsx tests/stability/soak.ts soak 15 out.json    # 4 PTY in liên tục, đo Ctrl+C, RSS, CPU, WS, replay từng phút
npx tsx tests/stability/soak.ts cycle 50 out.json   # 50 lượt mở/gửi/đóng phiên, đối chiếu tài nguyên sau 60 giây giữ phiên
```
`FAKE_CLI_STREAM_LPS` đổi tốc độ in mỗi PTY (mặc định 20 dòng/giây). Kết quả gần nhất ở `docs/STABILITY_REPORT.md`. Mỗi tab đầy scrollback 20.000 dòng chiếm khoảng 90 MB RAM trong server (khoảng 450 MB khi 4 tab, 900 MB khi 10 tab), chưa tính RAM của từng CLI.

---

## 8. Checklist thiết lập máy mới (Môi trường, Tài khoản, Key, Skills & MCP)

Khi chuyển sang máy tính khác (ví dụ máy ở nhà), thực hiện theo đúng thứ tự sau để `AICliStudio` hoạt động đầy đủ mọi tính năng:

### Bước 1: Cài đặt phần mềm & công cụ nền
- [ ] **Node.js `>= 22.0.0`** (khuyến nghị Node 22/24 LTS).
- [ ] **Git** (bắt buộc cho Git Manager và Shadow Git `/undo`).
- [ ] **GitHub CLI (`gh`)** *(nếu dùng tạo/xóa repo trong Git Manager)* — đăng nhập bằng `gh auth login` (xem thêm `docs/GITHUB_SETUP_GUIDE.md`).
- [ ] **Visual Studio Build Tools (C++)** *(trên Windows, chỉ cần nếu `npm install` phải biên dịch lại `node-pty`)*.

### Bước 2: Cài đặt các AI CLI
- [ ] **Codex CLI:** `npm i -g @openai/codex` (kiểm tra `codex --version`).
- [ ] **Claude Code CLI:** `npm i -g @anthropic-ai/claude-code` (kiểm tra `claude --version`).
- [ ] **Antigravity CLI (`agy`):** Cài đặt Antigravity IDE / `agy.exe` (đảm bảo có tại `%LOCALAPPDATA%\agy\bin\agy.exe` hoặc trong `PATH`).

### Bước 3: Clone / Kéo code & Build
```bash
git clone https://github.com/itlethanhson/AICliStudio.git
cd AICliStudio
npm install
npm run build
npm start
```
*(Những lần sau chỉ cần `git pull --rebase --autostash origin main && npm install && npm run build && npm start`).*

### Bước 4: Kết nối Tài khoản & API Key (không nằm trong Git repo)
Mở trình duyệt tại `http://127.0.0.1:3456` → vào **Setting API & Tài khoản CLI** (hoặc cấu hình trực tiếp các file bên dưới):

| Dịch vụ / CLI | Cách kết nối / Nơi nhập | File lưu trữ cục bộ trên máy |
| :--- | :--- | :--- |
| **Agy (Google Account)** | Đăng nhập/đăng xuất qua tab **Agy** (hoặc Antigravity IDE / `agy login`); lịch sử tài khoản hiển thị gọn quota **Gemini (Tuần & 5h)**, mục **Claude/GPT** thu gọn (click để xổ ra) | `~/.gemini/antigravity-cli/` & cache hạn mức `~/.aiclistudio/agy_accounts_cache.json` |
| **Claude CLI** | Tab **Claude CLI**: bấm **Đăng nhập Claude**, hoặc nhập `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY`, `Model` | `~/.claude/settings.json` |
| **Codex CLI** | Tab **Codex CLI**: bấm **Đăng nhập Codex**, hoặc nhập `OPENAI_API_KEY` / `env_key`, `base_url`, `Model` | `~/.codex/auth.json`, `~/.codex/config.toml`, `~/.codex/.env` |
| **Custom CLI & Profiles** | Tab **+ Custom CLI & Models**: thêm endpoint/provider riêng nếu dùng | `~/.aiclistudio/custom_clis.json`, `~/.aiclistudio/model_profiles.json` |
| **Telegram Bridge** *(tùy chọn)* | Nút **Telegram** trên Topbar: nhập `Bot Token` (`@BotFather`) & `Chat ID` | `~/.aiclistudio/telegram.json` |

### Bước 5: Đồng bộ Skills, MCP & Hội thoại (tùy chọn khi đổi máy)
Các cấu hình dưới đây lưu trong thư mục user (`%USERPROFILE%`) nên **không tự đẩy lên Git repo mã nguồn**:
- **Cloud Sync (GitHub Private Repo) — Khuyên dùng:** Vào **Setting API & Tài khoản CLI → Cloud Sync**, dán URL một **GitHub Private Repo** riêng (ví dụ `aicli-sync-vault.git`), cấu hình lưu tại `~/.aiclistudio/sync_config.json` & vault `~/.aiclistudio/sync-vault/`:
  - **Đẩy lên GitHub (Push):** Gom toàn bộ **Skills** (`~/.agents/skills`, `~/.gemini/config/skills`, `~/.claude/skills`, `~/.codex/skills`) và **MCP Servers** (`Agy`, `Claude`, `Codex`) lên repo private. Mặc định bật chế độ **ẩn secret (`${KEY}`)** để không lộ API Key/Token (hoặc chọn `include` nếu muốn đồng bộ cả key trên repo private).
  - **Kéo về máy (Pull):** Kéo từ repo về máy mới/máy nhà, tự động sao lưu `.bak` trước khi ghi đè MCP và giữ nguyên key thật đang có trên máy nếu vault dùng `${KEY}`.
- **Quản lý cục bộ:** Xem/bật/tắt chéo trong tab **Skills** và quản lý từng server tại tab **MCP** (`~/.gemini/config/mcp_config.json`, `~/.claude.json`, `~/.codex/config.toml`).
- **Hội thoại Agy đã ghim:** Dùng nút **Export Pinned** trong tab **Agy** ở máy cũ (xuất file `.aicli-conv.gz`) rồi **Import** ở máy mới.

### Biến môi trường tùy chọn của `AICliStudio`
- `AICLI_PORT`: Đổi cổng chạy server (mặc định `3456`). Trường `port` trong `~/.aiclistudio/config.json` không còn được dùng.
- `AICLI_DATA_DIR`: Đổi thư mục lưu dữ liệu nội bộ (mặc định `~/.aiclistudio`).
- `AICLI_NO_BROWSER=1`: Không tự mở trình duyệt khi khởi động server (hữu ích khi chạy qua tool nền như `LocalServerControl`).

---

## 9. Tài liệu hướng dẫn (Docs)

- [Hướng dẫn Cài đặt Kết nối & Phân quyền GitHub (`docs/GITHUB_SETUP_GUIDE.md`)](./docs/GITHUB_SETUP_GUIDE.md) — Cài đặt Git & GitHub CLI (`gh`), đăng nhập `gh auth login`, cấp đủ scopes (`repo`, `delete_repo`, `read:org`, `workflow`), cấu hình `origin`/danh tính Git và xử lý lỗi (`HTTP_404`, `MISSING_DELETE_REPO_SCOPE`).
- [Hướng dẫn Tạo Bot & Kết nối Telegram Bridge (`docs/TELEGRAM_BRIDGE_GUIDE.md`)](./docs/TELEGRAM_BRIDGE_GUIDE.md) — Tạo bot qua `@BotFather`, lấy `Chat ID` từ `@userinfobot`, kết nối Remote Mode và điều khiển duyệt quyền `y/n` từ xa.
- [Nguyên tắc cốt lõi khi xây dựng TUI cho AI CLI (`docs/dieucanthiet.md`)](./docs/dieucanthiet.md) — Luồng dữ liệu, PTY và cơ chế điều phối khi bọc Claude Code, Codex CLI và Antigravity.
- [Kế hoạch & ghi chú sửa lỗi (`docs/kehoach/`)](./docs/kehoach/) — Các bản kế hoạch tính năng và kế hoạch sửa lỗi đã thực hiện, lưu lại để tra cứu.
- [Quy chuẩn Thiết kế Giao diện (`UI_DESIGN_SYSTEM.md`)](./UI_DESIGN_SYSTEM.md) — Bảng màu Dark Slate + Emerald, typography và chuẩn SVG/scrollbar.
- [Lịch sử thay đổi (`docs/HISTORY.md`)](./docs/HISTORY.md) — Các đợt thay đổi và ghi chú kỹ thuật, chỉ tra cứu khi cần.
- [Ngữ cảnh & Quy tắc cho AI CLI (`AGENTS.md`)](./AGENTS.md) — Tổng hợp kiến trúc, gotchas và tiến độ dùng chung cho Codex, Claude Code và Antigravity.
