<!-- save-agent:start -->
# Project Context & Agent Guidelines — AICliStudio

> **Last updated:** 2026-12-15 10:46 (via auto-doc update)

## 1. Overview & Tech Stack (TUI / Web Terminal & Server)
- **Project:** AICliStudio — Local Web Terminal & AI CLI Studio wrapping Codex CLI, Claude Code CLI, and Antigravity CLI (`agy`).
- **Language & Runtime:** TypeScript (`^5.7.2`, ESM `"type": "module"`), Node.js `>=22.0.0` (v24.22.3), npm workspaces (`shared`, `server`, `client`), Vitest (`^2.1.8`).
- **Frontend & Terminal Emulator (TUI Display):** React `^19.0.0` (`react-dom`), Vite `^6.0.3`, pure CSS (`client/src/index.css`), `@xterm/xterm` `^5.5.0` (`@xterm/addon-fit`, `search`, `web-links`, `webgl`, `canvas`, `unicode11`), `@monaco-editor/react` `^4.7.0` + `monaco-editor` `^0.58.0`.
- **Backend PTY & Server:** Express `^4.21.2`, `ws` `^8.18.0`, `node-pty` `^1.0.0` (Windows ConPTY, max 4 concurrent PTYs, max 8 WS), `@xterm/headless` `^6.0.0` + `@xterm/addon-serialize` + `@xterm/addon-unicode11` (`scrollback: 20000`), `tsx` `^4.19.2`, `node:sqlite`, `node:zlib`, `node:string_decoder`.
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
- **Auto-Update Docs After Features:** Sau khi hoàn tất một tính năng mới (và chạy build/test xong), luôn tự động rà soát và cập nhật `README.md`, `AGENTS.md` và `.agents/context_handoff.md` nếu có thay đổi về tính năng, API, cấu trúc hoặc hướng dẫn sử dụng.

## 3. Current Status & Recent Work
- **Status:** Hoàn thành toàn bộ Milestones 1–5 + UX/Git Schedule/MCP/Skills/Voice/Prompt Queue/Google Login + TUI Unicode11/Canvas Upgrade + Security/Perf Audit (`npm run build` PASS, `npm test` **24/24 test files / 75/75 tests PASS**).
- **Recently completed:**
  - **GitHub Sync Status (`↑/↓`) & Tab Pull Requests (`gitManagerService.ts`, `routes.ts`, `api.ts`, `App.tsx`, `GitManagerModal.tsx`):** Thêm `GET /api/git/sync-status` & `POST /api/git/sync-action` hiển thị pill `git:<branch> ↑ahead ↓behind •dirty` kèm menu `Fetch`/`Pull an toàn`/`Push` 1-click trên Status Bar; thêm tab **Pull Requests** trong `GitManagerModal` (`GET /api/git/prs`, `POST /api/git/prs/{summary,create,checkout,merge}`) dùng `gh` CLI + tự tóm tắt commit/diff.
  - **Team Git Presets UI & Quick Bar Polish (`SmartPromptComposer.tsx`, `index.css`, `gitExecService.ts`):** Thiết kế lại tab `Lệnh Shell & Git` (Quick Bar 3 nút, Category Pills, ô lọc, badge mức độ, highlight & tự bôi đen `<...>`, Copy nhanh); bổ sung `merge`/`revert`/`cherry-pick` vào `ALLOWED_GIT_SUBCOMMANDS`; đổi `AI đang chạy` → `AI running`, thêm nút **Gom 1 dòng** (`FoldVertical`) & dời **Chuẩn hóa** lên thanh nhanh (bỏ Trash/Chuẩn hóa trong ô prompt), thêm toggle bật/tắt nút **Voice** (`showVoiceButton`) trong `Tùy chỉnh thanh nhanh`.
  - **TUI Render & Unicode 11 Upgrade (`TerminalView.tsx`, `HeadlessScreenBuffer.ts`, `terminalSettings.ts`):** Cài `@xterm/addon-unicode11` (client + server) và `@xterm/addon-canvas` (fallback khi WebGL `contextloss`); bật `rescaleOverlappingGlyphs: true`, sync `document.fonts.ready` (`clearTextureAtlas()` + `sendResize()`), gọi `sendResize()` tại `ws.onopen`, đổi font mặc định sang `Cascadia Mono`.
  - **Security, Logic & Perf Audit Fixes (`telegramBridgeService.ts`, `modelProfileService.ts`, `cliSettingsService.ts`, `CustomCliAdapter.ts`, `routes.ts`, `CliSettingsModal.tsx`, `PLAN.md`):** Chặn Telegram bridge fallback nhầm sang session khác (`resolveSessionByPrefix` chặt, yêu cầu chọn tab nếu đa phiên); `applyModelProfile` hỗ trợ `scope: 'session' | 'persistent'`, truyền Codex `providerApiKey` & Custom CLI `baseUrl` không cần key; chặn SSRF metadata + giới hạn 2 MB trong `probeModelsEndpoint()`; `CustomCliAdapter` thêm `/d` cho `.cmd`/`.bat` & bỏ auto-spawn `testArgs` trong `detectAvailability()`; thêm `GET /api/cli/metadata`, rút `CLI_STATUS_TTL_MS` xuống `30_000`, fallback `git symbolic-ref --short HEAD` ở `/api/fs/git-branch`, tick `[x]` `PLAN.md` §11.2.
- **Key files:** `client/src/terminal/{TerminalView,terminalSettings}.ts*`, `server/src/pty/HeadlessScreenBuffer.ts`, `server/src/adapters/CustomCliAdapter.ts`, `server/src/services/{telegramBridgeService,modelProfileService,cliSettingsService,gitScheduleService,mcpService}.ts`, `server/src/http/routes.ts`, `client/src/components/{SmartPromptComposer,CliSettingsModal,GitManagerModal}.tsx`, `PLAN.md`.

## 4. Next Steps
- [ ] Khởi động lại server `AICliStudio` để nạp bản build mới nhất (TUI Unicode11/Canvas, `/api/cli/metadata`, và các bản vá bảo mật/logic).
- [ ] Commit & push các thay đổi mới nhất lên `origin/main` (`https://github.com/itlethanhson/AICliStudio.git`).

## 5. Deep Context (Đọc thêm nếu cần chi tiết)
- `.agents/context_handoff.md` (chi tiết kỹ thuật & danh sách file vừa sửa)
- `.brain/brain.json`, `.brain/session.json`, `.brain/handover.md`
- `README.md`, `UI_DESIGN_SYSTEM.md`, `docs/{GITHUB_SETUP_GUIDE,TELEGRAM_BRIDGE_GUIDE}.md`
<!-- save-agent:end -->
