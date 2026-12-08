<!-- save-agent:start -->
# Project Context & Agent Guidelines — AICliStudio

> **Last updated:** 2026-12-08 13:15 (via `/save-agent`)

## 1. Overview & Tech Stack (TUI / Web Terminal & Server)
- **Project:** AICliStudio — Local Web Terminal & AI CLI Studio wrapping Codex CLI, Claude Code CLI, and Antigravity CLI (`agy`).
- **Language & Runtime:** TypeScript (`^5.7.2`, ESM `"type": "module"`), Node.js `>=22.0.0` (v24.22.3), npm workspaces (`shared`, `server`, `client`), Vitest (`^2.1.8`).
- **Frontend & Terminal Emulator (TUI Display):** React `^19.0.0` (`react-dom`), Vite `^6.0.3`, pure CSS (`client/src/index.css`), `@xterm/xterm` `^5.5.0` (`@xterm/addon-fit` `^0.10.0`, `@xterm/addon-search` `^0.15.0`, `@xterm/addon-web-links` `^0.11.0`, `@xterm/addon-webgl` `^0.19.0`), `@monaco-editor/react` `^4.7.0` + `monaco-editor` `^0.58.0`.
- **Backend PTY & Server:** Express `^4.21.2`, `ws` `^8.18.0`, `node-pty` `^1.0.0` (Windows ConPTY, max 4 concurrent PTYs, max 8 WS), `@xterm/headless` `^6.0.0` + `@xterm/addon-serialize` `^0.14.0` (`scrollback: 20000`), `tsx` `^4.19.2`, `node:sqlite`, `node:zlib`, `node:string_decoder`.
- **Commands:** Build: `npm run build` | Test: `npm test` (`vitest run`) | Dev: `npm run dev:server` & `npm run dev:client` | Start: `npm start`

## 2. Rules & Gotchas (Bắt buộc tuân thủ)
- **Security & Binding:** Bind mặc định `127.0.0.1:3456`; kiểm tra `Host` + `Origin` + `X-AICli-Token` + one-time WS ticket (<= 30s); `loadConfig()` ép sàn `maxConcurrentWs >= 8` để mở đủ 4 tab CLI song song không bị `detached`.
- **Project Memory & Handoff:** `AGENTS.md` là nguồn chuẩn chung cho Project Memory (fallback `.aiclistudio/context.md`); file handoff chuẩn là `.agents/context_handoff.md`. Trong `saveProjectContext()`, chỉ gọi `guard.resolveInsideWorkspace(root, 'AGENTS.md')` khi file đã tồn tại. Luôn chuẩn hóa đường dẫn bằng `normalizeWorkspacePath()` trong `@aiclistudio/shared`.
- **Restart Flow:** Luôn gọi `prepareAgyHandoff()` trước `killSession()` để bảo toàn phiên PTY cũ nếu handoff lỗi; phân loại `AGY_CONVERSATION_NOT_FOUND`.
- **Vietnamese IME / Claude CLI Gotcha:** Gõ Telex/VNI (Unikey/EVKey) trực tiếp vào `.xterm-helper-textarea` của `xterm.js` trên Windows ConPTY dễ gây nhân đôi/mất dấu ở Claude CLI (`claude.exe`); dùng `SmartPromptComposer` (`Alt+I` hoặc `Ctrl+.` nhảy nhanh vào, `Enter` gửi, `Shift+Enter` xuống dòng). Server dùng `ptyInputWriter.ts` (`StringDecoder('utf8')` + tách nhịp `15ms` `Backspace + Unicode` cho `claude`) và `env.LANG` + `env.LC_ALL = 'en_US.UTF-8'`.
- **Antigravity DB Safety:** Tuyệt đối không sửa, xóa hoặc ghi đè `~/.gemini/antigravity/conversation_summaries.db`. Pinned state đọc từ `agyhub_summaries_proto.pb` (`f2 -> f17 -> f25 == 1`). SQLite `last_modified_time` lưu UTC (`+00:00`), cần quy đổi sang giờ local `YYYY-MM-DD HH:mm` để sort khớp CLI.
- **Node/Vite/CLI Gotchas:**
  - Load `node:sqlite` qua `createRequire(import.meta.url)('node:sqlite')` để tương thích cả Node 24 lẫn Vitest/Vite.
  - `monaco-editor` 0.58 dùng `exports` map: import worker bằng `monaco-editor/editor/editor.worker.js?worker` (không dùng `esm/vs/...`).
  - `testCliConnection` phải đóng stdin (`stdio: ['ignore', 'pipe', 'pipe']`) để `codex exec` không treo 25s.
  - `agy conversations list` mặc định giới hạn 20 và sort theo size; cần truyền `--limit 0 --sort age`.
- **UI & Verification:** Tuân thủ `UI_DESIGN_SYSTEM.md` (Dark Slate `#090d12`/`#10151c`/`#18202a`, `--accent: #10b981`, Warn `#f59e0b`, 100% inline SVG, `outline: none` trên input/textarea/select, dark scrollbars). Tất cả `input[type="checkbox"]` & `input[type="radio"]` dùng `appearance: none` màu xanh lá đậm (`#047857` checked / `#059669` border / tick `#ffffff`); mọi modal dùng `.modal-backdrop` + `.modal-card` (không dùng `.modal-panel`). Giữ `TerminalView` mounted trong DOM (dùng CSS `flex-direction: row-reverse` khi đổi vị trí Trái/Phải) để không ngắt WS. Mọi thay đổi cần chạy `npm run build` và `npm test`.

## 3. Current Status & Recent Work
- **Status:** Hoàn thành Milestones 1–5 + UX/Git/Timeline/Handoff/Telegram Bridge/`@File` Upgrades (`npm run build` PASS, `npm test` **20/20 test files / 61/61 tests PASS**).
- **Recently completed:**
  - **`@File & Thư mục` (`fileSearchService.ts`, `FilePickerPopover.tsx`, `SmartPromptComposer.tsx`, `routes.ts`):** Đổi sang lập chỉ mục BFS (tối đa `20.000` mục, cache 3s) trả về cả `dir` (`/` cuối) & `file` bao gồm `.agents/`, `.github/`, `.vscode/`; thêm `GET /api/ide/search`; inline `@` highlight từ khóa & `Tab` drill-down vào `@thư_mục/`; nút `@File` mở Popover duyệt cây thư mục đầy đủ, lọc `Tất cả/File/Thư mục` và chọn nhiều mục bằng checkbox `#047857`, kèm `fileSearchService.test.ts`.
  - **Codex Scrollback & Agy Fix (`CodexAdapter.ts`, `cliSettingsService.ts`, `config.ts`, `index.css`):** Thêm `--no-alt-screen` cho Codex CLI + `overflow-y: auto !important` cho `.xterm .xterm-viewport` để cuộn phiên chat dài; sửa thứ tự `--model <id> --print` khi test Agy CLI; nâng sàn `maxConcurrentWs >= 8` sửa lỗi tab 3 bị `detached`.
  - **Telegram Menu 2 hàng & Lệnh tắt (`telegramBridgeService.ts`, `TelegramBridgeModal.tsx`, `routes.ts`, `kehoach/kehoach_menu_tele.md`):** Bàn phím nhanh 2 hàng, `≡ Menu` (`/tabs`, `/tail`, `/git`, `/shortcuts`, `/undo`, `/menu`, `/hide`, `/help`), `editMessageText` tại chỗ, gộp thông minh `Đồng ý`/`Từ chối`, `Ctrl+C`, `Git` 0-token (`execGitCommandInWorkspace`), mở/tắt tab từ xa, giao diện Web 2 Tab chuẩn `UI_DESIGN_SYSTEM.md` (0 emoji, 100% Inline SVG) + `POST /api/telegram/sync-menu`.
  - **Git Manager (`gitManagerService.ts`, `GitManagerModal.tsx`, `docs/GITHUB_SETUP_GUIDE.md`, `README.md`):** Cấu hình `user.name`/`user.email` (Global & Local), Remote `origin` + test `ls-remote`, khởi tạo Git + `.gitignore` mẫu (`Node/TS`, `PHP`, `Python`), quản lý nhánh (tạo/chuyển/merge/push/xóa), Multi-Repo, Clone từ URL, tạo Repo mới trên GitHub (`gh repo create` với `resolveGhBinary()` tự tìm `E:\REPO_GITHUB\GithubCli\gh.exe`), xóa Repo trên GitHub (`POST /api/git/github-delete`, `deleteGitHubRepo()`, cần scope `delete_repo`), tìm nhanh Repository dạng Autocomplete (`gh repo list --limit 100`, lọc real-time cả GitHub & Workspace local, highlight `<mark className="repo-match-highlight">`, điều hướng `↑`/`↓`/`Enter`/`Esc`), hộp **Hướng dẫn & Phân quyền** trong modal kèm nút **Copy lệnh** `gh auth refresh`, tài liệu `docs/GITHUB_SETUP_GUIDE.md` + mục Docs trong `README.md`, và nâng timeout `gitManagerService.test.ts` lên `15_000ms`.
  - **Handoff Brain Fallback & No-CMD Startup (`cliSettingsService.ts`, `index.ts`):** `buildBrainHandoffFallback()` đọc `USER_INPUT`/`PLANNER_RESPONSE` trong `transcript.jsonl` + `*.md` + `.pb` khi `agy` CLI báo `trajectory not found`; mở trình duyệt bằng `rundll32.exe` + `windowsHide: true` trên mọi lệnh ngầm (`cliSettingsService`, `routes`, `ideService`, `shadowGitService`, adapters) không nháy CMD.
  - **Context & Rules (`SharedContextModal.tsx`, `.agents/rules.md`):** Thêm nút **Chọn phiên `0.0 KB`** trong tab Lịch sử Phiên; tạo file quy tắc chung `.agents/rules.md`; 3 chế độ **Xem trước · Sửa · Chia đôi** + đồng bộ 2 chiều theo dòng.
  - **Checkpoint Timeline (`/timeline`):** `shadowGitService.ts` (`listCheckpointTimeline`, `getCheckpointCommitDiff`, `restoreCheckpointByHash` dùng `git read-tree --reset -u` + `git clean -fd`), API routes & `CheckpointTimelineModal.tsx`.
  - **Composer, Git Shell, Slash Macros & Side Inspector (`SmartPromptComposer.tsx`, `gitExecService.ts`, `snippetService.ts`, `index.css`):** Tab **Lệnh Git** 2 quy trình + **Chạy Shell** trực tiếp (0 token AI; `stderr` thành công hiển thị khung xanh lá `.git-side-panel-ok`, dòng chứa `warning:` tô vàng `.git-warn-text` `#fbbf24`), panel kết quả Git tùy chỉnh chiều rộng, lệnh 0-token `/checkpoint [nhãn]` & `/git`, macro chất lượng/tối ưu token (`/caveman`, `/handoff`, `/recap`, `/verify`, `/debug`, `/audit`, `/simplify`) và lệnh gốc theo từng CLI (`/approvals`, `/fork`, `/mcp`, `/context`, `/permissions`, `/resume`, `/teamwork`, `/browser`, `/plugin`).
  - **Vietnamese Input & Context Modal (`ptyInputWriter.ts`, `TerminalView.tsx`, `SharedContextModal.tsx`, `MarkdownPreview.tsx`, `App.tsx`):** `StringDecoder('utf8')` + `Backspace + Unicode` pacing cho `claude`; `Enter` gửi (`Alt+I`/`Ctrl+.` nhảy vào Composer); Đổi nóng CLI/Model; `Ctrl+Shift+G` Git Diff, `Alt+1..9` chuyển Tab; 3 chế độ **Xem trước · Sửa · Chia đôi** + đồng bộ 2 chiều theo dòng.
- **Key files:** `server/src/index.ts`, `server/src/services/{telegramBridgeService,fileSearchService,gitManagerService,cliSettingsService,shadowGitService}.ts`, `client/src/components/{FilePickerPopover,TelegramBridgeModal,GitManagerModal,SmartPromptComposer}.tsx`, `client/src/App.tsx`.

## 4. Next Steps (Backlog trong `PLAN.md` Mục 11.2)
- [ ] Khởi động lại server `AICliStudio` (`npm start`) để nạp toàn bộ backend routes mới (`/api/ide/search`, `/api/telegram/*`, `--no-alt-screen` Codex, `maxConcurrentWs = 8`, Agy CLI Test).
- [ ] Commit & push các thay đổi mới nhất lên GitHub (`https://github.com/itlethanhson/AICliStudio`).

## 5. Deep Context (Đọc thêm nếu cần chi tiết)
- `.agents/context_handoff.md` (chi tiết kỹ thuật & danh sách file vừa sửa)
- `.brain/brain.json`, `.brain/session.json`, `.brain/handover.md`
- `README.md`, `UI_DESIGN_SYSTEM.md`, `kehoach/{kehoach_menu_tele,kehoach_scroll_codex}.md`, `docs/{GITHUB_SETUP_GUIDE,TELEGRAM_BRIDGE_GUIDE}.md`
<!-- save-agent:end -->
