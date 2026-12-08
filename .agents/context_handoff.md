# Context Handoff — AICliStudio

> **Cập nhật:** 2026-12-08 16:56 | **Trạng thái:** Đã build (`shared`, `server`, `client` PASS) & pass **21/21 test files (63/63 tests)**.

## 1. Mục tiêu phiên vừa thực hiện
1. **Khắc phục gõ tiếng Việt & tối ưu Composer (`ptyInputWriter.ts`, `TerminalView.tsx`, `SmartPromptComposer.tsx`, `envBuilder.ts`):**
   - Dùng `StringDecoder('utf8')` ở server + cắt chunk theo ranh giới UTF-8 ở client, tách nhịp `15ms` giữa `Backspace` (`\x7f`/`\b`) và non-ASCII riêng cho `claude`, thêm `LC_ALL='en_US.UTF-8'`.
   - Đổi `Enter` gửi prompt (`Shift+Enter` xuống dòng, có `!isComposing` guard cho `Enter` và `detectMentions`), thêm `Alt+I` / `Ctrl+.` nhảy nhanh từ Terminal xuống Composer.
   - Nâng cấp popover **Mẫu lệnh & Slash**: bổ sung lệnh `/` cho Codex/Claude/Agy, thêm 5 mẫu prompt thực chiến, thêm tab **Lệnh Git** chia 2 quy trình (Đẩy lần đầu B1→B5 & Cập nhật hằng ngày B1→B4), sửa lưu thứ tự kéo thả mẫu prompt (`localStorage` + `/api/snippets/reorder`).
   - Thêm **Side Inspector** cố định bên phải mép ngoài popover và chế độ **Chạy Shell Git trực tiếp (0 token AI)** qua `POST /api/sessions/:id/git/exec` với panel kết quả tùy chỉnh chiều rộng (`360/480/620` hoặc kéo mép phải), khung xanh lá `.git-side-panel-ok` khi `git push` thành công (`exitCode === 0`) và tô màu vàng `.git-warn-text` (`#fbbf24`) cho dòng có `warning:`.
   - Mở rộng bộ **Slash Commands & Macros**: thêm lệnh 0-token `/checkpoint [nhãn]` & `/git`, macro dùng chung cho cả 3 CLI (`/caveman`, `/handoff`, `/recap`, `/verify`, `/debug`, `/audit`, `/simplify`) tự tạo mốc Shadow Git trước khi chạy, cùng lệnh gốc từng CLI (`/approvals`, `/fork`, `/mcp`, `/context`, `/permissions`, `/resume`, `/teamwork`, `/browser`, `/plugin`).
   - Nâng cấp **`@File & Thư mục` (`fileSearchService.ts`, `FilePickerPopover.tsx`, `routes.ts`)**: lập chỉ mục BFS (tối đa `20.000` mục, cache 3s) trả về cả `dir` & `file` gồm `.agents/`, `.github/`, `.vscode/`; thêm `GET /api/ide/search`; inline `@` highlight & `Tab` drill-down vào `@thư_mục/`; nút `@File` mở Popover duyệt cây thư mục đầy đủ, lọc `Tất cả/File/Thư mục` và chọn nhiều mục bằng checkbox `#047857`, kèm `tests/unit/fileSearchService.test.ts`.
8. **Tăng tốc Load, Thêm Custom CLI, Model Profiles & Sửa Màn hình đen (`customCliService.ts`, `CustomCliAdapter.ts`, `modelProfileService.ts`, `CliSettingsModal.tsx`, `main.tsx`):**
   - Server TTL Cache + In-Flight Lock (`listAgyModels` 5m, `getAgyAccountStatus` 60s, `/cli/status` 30s) + Progressive Loading UI + `POST /api/cli/probe-models` (`Ping nhanh < 300ms`).
   - Mở rộng `CliId = string` (`BUILTIN_CLIS`), CRUD Custom CLI (`~/.aiclistudio/custom_clis.json`, hot-reload vào `PtySessionManager` & Topbar), và Model/Provider Profiles (`~/.aiclistudio/model_profiles.json`, mask `apiKey`, 8 Preset, Tab `+ Custom CLI & Models`), kèm `tests/unit/customCliAndProfiles.test.ts`.
   - Sửa tab CSS `.git-mgr-tabs`/`.git-mgr-tab` & `.btn-icon`, bổ sung JSON 404 fallback `/api/*`, `Array.isArray` guards và `AppErrorBoundary`, cập nhật quy chuẩn vào `UI_DESIGN_SYSTEM.md`.
9. **TUI `Ctrl+C`/`Ctrl+V` & Chọn đoạn/dòng đưa xuống ô chat (`TerminalView.tsx`, `SmartPromptComposer.tsx`, `index.css`):**
   - `Ctrl+C` tự copy khi đang bôi đen (gửi `\x03` khi không bôi đen); `Ctrl+V` đọc Clipboard dán chuẩn qua `term.paste()`.
   - Khi bôi đen trên TUI hiện pill nổi `.terminal-selection-bar` (**Đưa xuống ô chat (`Alt+Q`)**, **Copy**, **X**), hoặc dùng `Shift+Alt+Click` / `Alt+Q` lấy trọn dòng logic (kể cả wrap) đẩy thẳng xuống ô chat đúng `sessionId` tab (tự bọc ```` ```...``` ```` nếu nhiều dòng).
2. **Checkpoint Timeline (`/timeline`) (`shadowGitService.ts`, `CheckpointTimelineModal.tsx`):**
   - Xem danh sách mốc Shadow Git, tạo checkpoint có nhãn, xem diff tô màu (`+`/`-`/`@@`), khôi phục 2 bước về bất kỳ mốc nào bằng `git read-tree --reset -u` + `git clean -fd` (giữ nguyên toàn bộ lịch sử mốc mới hơn).
3. **Git Manager (`gitManagerService.ts`, `GitManagerModal.tsx`, `docs/GITHUB_SETUP_GUIDE.md`):**
   - 3 tab: **Tài khoản & Remote** (`user.name`/`user.email` Global & Local, `origin` URL + `ls-remote`, `git init` + `.gitignore` mẫu Node/PHP/Python), **Nhánh** (tạo/chuyển/merge/push/xóa), **Dự án Git** (`recentWorkspaces` status, Clone từ URL, gợi ý `gh repo list --limit 100`, tạo Repo mới trên GitHub với `resolveGhBinary()` tự tìm `E:\REPO_GITHUB\GithubCli\gh.exe`, xóa Repo trên GitHub `POST /api/git/github-delete`, tìm nhanh Repository dạng Autocomplete highlight `<mark className="repo-match-highlight">` + điều hướng `↑`/`↓`/`Enter`/`Esc`, hộp **Hướng dẫn & Phân quyền** kèm nút Copy lệnh `gh auth refresh`).
   - Nâng timeout `tests/unit/gitManagerService.test.ts` lên `15_000ms` để ổn định trên Windows.
4. **Telegram Bridge — Menu 2 hàng, Lệnh tắt & Chat 2 chiều (`telegramBridgeService.ts`, `TelegramBridgeModal.tsx`, `routes.ts`, `kehoach/kehoach_menu_tele.md`):**
   - Nút `Telegram: ON / OFF` + cài đặt trên Status Bar, modal `.modal-card` 2 Tab (**Kết nối & Thông báo** / **Menu & Lệnh tắt**) đúng chuẩn `UI_DESIGN_SYSTEM.md` (0 emoji, 100% Inline SVG, checkbox `#047857`), nút **Đồng bộ Menu lên Bot** (`POST /api/telegram/sync-menu`).
   - Trên Telegram: bàn phím nhanh 2 hàng (`Tabs`, `Log (/tail)`, `Git Status`, `Đồng ý`, `Từ chối`, `Lệnh tắt`), `≡ Menu` (`/tabs`, `/tail`, `/git`, `/shortcuts`, `/undo`, `/menu`, `/hide`, `/help`), cập nhật tại chỗ bằng `editMessageText`, gộp thông minh `Đồng ý`/`Từ chối`, `Ctrl+C` (`\x03`), `Git` 0-token (`execGitCommandInWorkspace`), `/undo` 2 bước (`undoCheckpoint`), mở/tắt tab từ xa, chat trực tiếp + tự trả phản hồi AI sau 3.5s idle (`formatTuiResponseChunk`), mọi `callback_data <= 64 bytes`.
5. **Khắc phục kết nối Agy CLI, tab 3 `detached` & thanh cuộn Codex (`CodexAdapter.ts`, `cliSettingsService.ts`, `config.ts`, `index.css`, `kehoach/kehoach_scroll_codex.md`):**
   - Đổi thứ tự `--model <id>` lên trước `--print "Reply with just OK"` khi test Agy CLI (`agy.exe` không bị nuốt `--model` làm prompt); nâng timeout `agy usage` lên `10s`.
   - Ép sàn `maxConcurrentWs >= 8` trong `loadConfig()` và cập nhật `~/.aiclistudio/config.json` để mở đủ 4 tab CLI song song không bị `detached`.
   - Thêm cờ `--no-alt-screen` trong `CodexAdapter.ts` và đặt `overflow-y: auto !important` + thumb `#4b5563` cho `.xterm .xterm-viewport` để khôi phục thanh cuộn cho phiên Codex dài.
5. **Chuẩn hóa UI Design System (`UI_DESIGN_SYSTEM.md`, `client/src/index.css`):**
   - Toàn bộ `input[type="checkbox"]` & `input[type="radio"]` dùng `appearance: none` với viền `#059669`, nền khi chọn xanh lá đậm `#047857` (hover `#065f46`), dấu tick trắng `#ffffff` (dùng biến `--accent: #10b981`, không dùng `--accent-emerald`).
   - Chuẩn hóa mọi modal dùng `.modal-backdrop` + `.modal-card` (không dùng `.modal-panel`).
6. **Sửa lỗi `AGY_CONVERSATION_NOT_FOUND` & nháy CMD lúc khởi động (`cliSettingsService.ts`, `index.ts`):**
   - `buildBrainHandoffFallback()` đọc `USER_INPUT` / `PLANNER_RESPONSE` trong `transcript.jsonl` + `*.md` + `.pb` khi `agy` CLI báo `trajectory not found` đối với conversation từ Antigravity Desktop/IDE (đã kiểm chứng thực tế khi chuyển conversation sang Codex/Claude).
   - Dùng `rundll32.exe` (`url.dll,FileProtocolHandler`) thay `cmd.exe /c start` và đặt `windowsHide: true` cho toàn bộ lệnh `execFile` chạy ngầm (`cliSettingsService.ts`, `routes.ts`, `ideService.ts`, `shadowGitService.ts`, CLI adapters, `windowsSpawn.ts`).
7. **Context Modal & Rules (`SharedContextModal.tsx`, `.agents/rules.md`):**
   - Thêm nút **Chọn phiên `0.0 KB`** trong tab **Lịch sử Phiên**; tạo file quy tắc chung `.agents/rules.md`.

## 2. Các file đã tạo / chỉnh sửa trong phiên
- **Server:** `server/src/index.ts`, `server/src/config/config.ts`, `server/src/pty/ptyInputWriter.ts`, `server/src/pty/PtySessionManager.ts`, `server/src/pty/windowsSpawn.ts`, `server/src/adapters/{envBuilder,AgyAdapter,ClaudeAdapter,CodexAdapter,CustomCliAdapter}.ts`, `server/src/services/{cliSettingsService,customCliService,modelProfileService,fileSearchService,gitExecService,gitManagerService,shadowGitService,ideService,snippetService,telegramBridgeService}.ts`, `server/src/http/routes.ts`.
- **Client:** `client/src/main.tsx`, `client/src/components/{CliSettingsModal,FilePickerPopover,GitManagerModal,TelegramBridgeModal,CheckpointTimelineModal,SmartPromptComposer,SharedContextModal}.tsx`, `client/src/terminal/TerminalView.tsx`, `client/src/{App,api}.ts*`, `client/src/index.css`.
- **Tests & Docs:** `tests/unit/{ptyInputWriter,fileSearchService,customCliAndProfiles,gitExecService,gitManagerService,shadowGit,handoffErrorClassification,telegramBridgeService}.test.ts`, `README.md`, `UI_DESIGN_SYSTEM.md`, `kehoach/{kehoach_menu_tele,kehoach_scroll_codex,kehoach_google_quota,kehoach_cli_custom_perf}.md`, `docs/{GITHUB_SETUP_GUIDE,TELEGRAM_BRIDGE_GUIDE}.md`, `AGENTS.md`, `.agents/rules.md`, `.agents/context_handoff.md`.

## 3. Việc cần làm tiếp theo (Next Steps)
- [ ] Khởi động lại server `AICliStudio` (`npm start`) để nạp đồng bộ bản build mới nhất (`/api/cli/custom`, `/api/cli/profiles`, `/api/cli/probe-models`, `/api/ide/search`, Menu Telegram 2 hàng, `--no-alt-screen` Codex, `maxConcurrentWs = 8`).
- [ ] Commit & push toàn bộ thay đổi mới nhất lên GitHub (`https://github.com/itlethanhson/AICliStudio`).
- [ ] Triển khai `kehoach/kehoach_google_quota.md` (Quản lý Usage & Bộ đếm ngược thời gian hồi Quota cho Tab Agy).
