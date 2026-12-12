<!-- save-agent:start -->
# Project Context & Agent Guidelines — AICliStudio

> **Last updated:** 2026-12-12 11:59 (via `/save-agent`)

## 1. Overview & Tech Stack (TUI / Web Terminal & Server)
- **Project:** AICliStudio — Local Web Terminal & AI CLI Studio wrapping Codex CLI, Claude Code CLI, and Antigravity CLI (`agy`).
- **Language & Runtime:** TypeScript (`^5.7.2`, ESM `"type": "module"`), Node.js `>=22.0.0` (v24.22.3), npm workspaces (`shared`, `server`, `client`), Vitest (`^2.1.8`).
- **Frontend & Terminal Emulator (TUI Display):** React `^19.0.0` (`react-dom`), Vite `^6.0.3`, pure CSS (`client/src/index.css`), `@xterm/xterm` `^5.5.0` (`@xterm/addon-fit`, `search`, `web-links`, `webgl`), `@monaco-editor/react` `^4.7.0` + `monaco-editor` `^0.58.0`.
- **Backend PTY & Server:** Express `^4.21.2`, `ws` `^8.18.0`, `node-pty` `^1.0.0` (Windows ConPTY, max 4 concurrent PTYs, max 8 WS), `@xterm/headless` `^6.0.0` + `@xterm/addon-serialize` (`scrollback: 20000`), `tsx` `^4.19.2`, `node:sqlite`, `node:zlib`, `node:string_decoder`.
- **Commands:** Build: `npm run build` | Test: `npm test` (`vitest run`) | Dev: `npm run dev:server` & `npm run dev:client` | Start: `npm start`

## 2. Rules & Gotchas (Bắt buộc tuân thủ)
- **Security & Binding:** Bind mặc định `127.0.0.1:3456`; kiểm tra `Host` + `Origin` + `X-AICli-Token` + one-time WS ticket (<= 30s); `loadConfig()` ép sàn `maxConcurrentWs >= 8` để mở đủ 4 tab CLI song song không bị `detached`.
- **Project Memory & Handoff:** `AGENTS.md` là nguồn chuẩn chung cho Project Memory (fallback `.aiclistudio/context.md`); file handoff chuẩn là `.agents/context_handoff.md`. Trong `saveProjectContext()`, chỉ gọi `guard.resolveInsideWorkspace(root, 'AGENTS.md')` khi file đã tồn tại. Luôn chuẩn hóa đường dẫn bằng `normalizeWorkspacePath()` trong `@aiclistudio/shared`.
- **No Auto-Handoff on Launch:** Khi chọn phiên chat bất kỳ để khởi chạy CLI khác trong `App.tsx`, **không** tự động chạy `prepareAgyHandoff()` — người dùng chủ động đồng bộ tay qua `SharedContextModal`.
- **Vietnamese IME / Claude CLI Gotcha:** Gõ Telex/VNI vào `.xterm-helper-textarea` trên Windows ConPTY dễ nhân đôi/mất dấu ở `claude.exe`; dùng `SmartPromptComposer` (`Alt+I` / `Ctrl+.`, `Enter` gửi, `Shift+Enter` xuống dòng). Server dùng `ptyInputWriter.ts` (`StringDecoder('utf8')` + tách nhịp `15ms`).
- **Antigravity DB Safety:** Tuyệt đối không sửa/xóa `~/.gemini/antigravity/conversation_summaries.db`. Pinned state đọc từ `agyhub_summaries_proto.pb`. MCP config thật nằm ở `~/.gemini/config/mcp_config.json` (Agy), `~/.claude.json` (Claude, lưu tạm mục tắt ở `~/.agents/mcp_disabled_claude.json`), `~/.codex/config.toml` (Codex) — luôn backup `.bak` + atomic write + bảo toàn secret khi edit/sync.
- **Node/Vite/CLI Gotchas:**
  - **Windows No-CMD Flash (Bắt buộc):** Mọi lệnh chạy ngầm (`execFile`, `execFileSync`, `spawn`, `spawnSync`) trên Windows **bắt buộc** truyền `windowsHide: true`; tuyệt đối không dùng `exec()` hay `shell: true`; khi gọi ngầm `powershell.exe` kèm `['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', ...]`; `CustomCliAdapter` bọc `.cmd`/`.bat` qua `cmd.exe /d /c` + `windowsHide: true`; mở trình duyệt dùng `rundll32.exe` + `windowsHide: true`.
  - Load `node:sqlite` qua `createRequire(import.meta.url)('node:sqlite')`; `monaco-editor` 0.58 import worker bằng `monaco-editor/editor/editor.worker.js?worker`.
  - `testCliConnection` phải đóng stdin (`stdio: ['ignore', 'pipe', 'pipe']`); `agy conversations list` truyền `--limit 0 --sort age`.
  - `git rev-parse --abbrev-ref HEAD` lỗi trên repo chưa có commit đầu tiên — luôn fallback `git symbolic-ref --short HEAD` (như trong `gitScheduleService.ts`).
- **UI & Verification:** Tuân thủ `UI_DESIGN_SYSTEM.md` (Dark Slate `#090d12`/`#10151c`/`#18202a`, `--accent: #10b981`, Danger `#ef4444`, 100% inline SVG, `outline: none`, `appearance: none` checkbox xanh lá `#047857`, `.modal-backdrop` + `.modal-card` sticky header). Giữ `TerminalView` mounted trong DOM. Mọi thay đổi cần chạy `npm run build` và `npm test`.

## 3. Current Status & Recent Work
- **Status:** Hoàn thành toàn bộ Milestones 1–5 + UX/Git Schedule/MCP/Skills/Voice/Prompt Queue/Google Login (`npm run build` PASS, `npm test` **24/24 test files / 75/75 tests PASS**).
- **Recently completed:**
  - **Git Auto-Schedule & Quick Clear (`gitScheduleService.ts`, `routes.ts`, `GitManagerModal.tsx`, `App.tsx`, `SmartPromptComposer.tsx`):** Lịch Pull/Push theo tuần (T2–T6 `08:15` Pull / `16:30` Push, T7 `11:30` Push) cho workspace đã kết nối remote `origin`, chế độ Hỏi xác nhận (modal chi tiết `git status -s` + Hoãn 15p/Bỏ qua) hoặc Tự động, kèm `gitScheduleService.test.ts`; thêm nút xóa nhanh `[Trash] Prompt` (`\x15` Ctrl+U xóa ô chat AI + xóa ô prompt dưới) & ẩn/hiện mọi mục trên thanh nhanh.
  - **TUI & Composer Interaction Upgrade (`SmartPromptComposer.tsx`, `TerminalView.tsx`, `MonacoCodeEditor.tsx`, `CodeWorkspaceDrawer.tsx`, `index.css`):** Thanh trả lời nhanh 1-click (`y`, `n`, `1`, `2`, `3`, `Enter`, `Lấy lỗi TUI`), nút Dừng icon vuông (`\x03`), trạng thái AI chạy + icon Chuông âm báo, `Hỏi AI đoạn này` từ Monaco Editor, Lịch sử Prompt (`↑`/`↓` + menu `+`), chip mẫu ghim, Voice (`VI`/`EN` trong menu `+`), Chuẩn hóa prompt, Hàng đợi Prompt (`+ Hàng đợi`), `.composer-dock` rộng `820px`.
  - **Google Login, Auto-Detect & Quota UI (`cliSettingsService.ts`, `routes.ts`, `CliSettingsModal.tsx`, `TerminalSettingsModal.tsx`):** Thêm `POST /api/cli/agy/login`, `logout`, `redetect` (`agy login` / `agy logout` / `agy login --status`); thanh usage progress cho Gemini Tuần/5h trong danh sách tài khoản Google; bỏ màu vàng gắt sang xanh trời/ngọc; Live Preview Terminal trong `TerminalSettingsModal`.
  - **MCP Management (`mcpService.ts`, `routes.ts`, `CliSettingsModal.tsx`, `mcpService.test.ts`):** Quản lý tập trung MCP cho `Agy`, `Claude`, `Codex` (Form & dán JSON, bật/tắt từng CLI, `Sync All`, `Test`, `.bak` + giữ nguyên secret).
  - **Pre-Launch Card, Draggable Tabs & Model Picker (`App.tsx`, `PillSelect.tsx`, `Icons.tsx`, `cliSettingsService.ts`, `README.md`):** Đưa 4 bộ chọn (Phiên chat + sửa tên/xem chi tiết/xóa, CLI, Model, Quyền) vào khung `Sẵn sàng khởi chạy` (ẩn trên Topbar khi chưa chạy, dời CLI/Model/Quyền vào 1 nút gọn cạnh ô prompt khi đang chạy), kéo thả sắp xếp tab CLI, khóa `.banner-stack`, icon Google 4 màu + hover submenu Effort kiểu Antigravity IDE, bổ sung mục 8 `Checklist thiết lập máy mới` trong `README.md`.
- **Key files:** `server/src/services/{gitScheduleService,mcpService,skillsService,cliSettingsService,customCliService,gitManagerService,shadowGitService}.ts`, `server/src/http/routes.ts`, `client/src/components/{SmartPromptComposer,CliSettingsModal,GitManagerModal,TerminalSettingsModal,PillSelect}.tsx`, `client/src/App.tsx`, `README.md`.

## 4. Next Steps
- [ ] Khởi động lại server `AICliStudio` (tắt rồi bật lại trong `LocalServerControl` hoặc `npm start`) để nạp đầy đủ các route mới (`/api/git/schedule*`, `/api/mcp*`, `/api/cli/agy/login`, `/api/cli/agy/logout`, `/api/cli/agy/redetect`).
- [ ] Commit & push toàn bộ thay đổi lên `main` (`https://github.com/itlethanhson/AICliStudio`).

## 5. Deep Context (Đọc thêm nếu cần chi tiết)
- `.agents/context_handoff.md` (chi tiết kỹ thuật & danh sách file vừa sửa)
- `.brain/brain.json`, `.brain/session.json`, `.brain/handover.md`
- `README.md`, `UI_DESIGN_SYSTEM.md`, `docs/{GITHUB_SETUP_GUIDE,TELEGRAM_BRIDGE_GUIDE}.md`
<!-- save-agent:end -->
