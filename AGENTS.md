<!-- save-agent:start -->
# Project Context & Agent Guidelines — AICliStudio

> **Last updated:** 2026-12-27

## 1. Overview & Tech Stack (TUI / Web Terminal & Server)
- **Project:** AICliStudio — Local Web Terminal & AI CLI Studio wrapping Codex CLI, Claude Code CLI, and Antigravity CLI (`agy`).
- **Language & Runtime:** TypeScript (`^5.7.2`, ESM `"type": "module"`), Node.js `>=22.0.0` (v24.22.3), npm workspaces (`shared`, `server`, `client`), Vitest (`^2.1.8`).
- **Frontend & Terminal Emulator (TUI Display):** React `^19.0.0` (`react-dom`), Vite `^6.0.3`, pure CSS (`client/src/index.css`), `@xterm/xterm` `^5.5.0` (`@xterm/addon-fit`, `search`, `web-links`, `webgl`, `canvas`, `unicode11`), `@monaco-editor/react` `^4.7.0` + `monaco-editor` `^0.58.0`.
- **Backend PTY & Server:** Express `^4.21.2`, `ws` `^8.18.0`, `node-pty` `^1.0.0` (Windows ConPTY, không giới hạn số PTY/WS), `@xterm/headless` `^6.0.0` + `@xterm/addon-serialize` + `@xterm/addon-unicode11` (`scrollback: 20000`), `tsx` `^4.19.2`, `node:sqlite`, `node:zlib`, `node:string_decoder`.
- **Commands:** Build: `npm run build` (gồm `typecheck:tests`) | Test: `npm test` (`vitest run`) | E2E: `npm run test:e2e` (Playwright, Chrome hệ thống, chạy sau build) | Dev: `npm run dev:server` & `npm run dev:client` | Start: `npm start`

## 2. Rules & Gotchas (Bắt buộc tuân thủ)
- **Security & Binding:** Bind mặc định `127.0.0.1:3456`; kiểm tra `Host` + `Origin` + `X-AICli-Token` + one-time WS ticket (<= 30s). Không giới hạn số phiên hay WS; mỗi phiên chỉ giữ một WS điều khiển. `TerminalView` dùng WebGL cho tối đa 12 terminal, còn lại dùng canvas vì Chrome chỉ giữ khoảng 16 WebGL context.
- **Project Memory & Handoff:** `AGENTS.md` là nguồn chuẩn chung cho Project Memory (fallback `.aiclistudio/context.md`); file handoff chuẩn là `.agents/context_handoff.md`. Trong `saveProjectContext()`, chỉ gọi `guard.resolveInsideWorkspace(root, 'AGENTS.md')` khi file đã tồn tại. Luôn chuẩn hóa đường dẫn bằng `normalizeWorkspacePath()` trong `@aiclistudio/shared`.
- **No Auto-Handoff on Launch:** Khi chọn phiên chat bất kỳ để khởi chạy CLI khác trong `App.tsx`, **không** tự động chạy `prepareAgyHandoff()` — người dùng chủ động đồng bộ tay qua `SharedContextModal`.
- **Quick replies** — Dùng `shared/src/permissionMenu.ts` cho Terminal, Structured và Telegram. Đọc màn hình hiện tại sau khi xterm xử lý xong. Không suy đoán mục 2 là từ chối. Với Telegram, kiểm tra tin gốc, mã yêu cầu, phiên, revision đầu vào và màn hình trước khi trả lời. Tôn trọng chuỗi phím tùy chỉnh. Khi đổi tab hoặc Split View, chỉ đo lại qua `syncSizeRef` và `sendResize`.
- **Vietnamese IME / Claude CLI Gotcha:** Gõ Telex/VNI vào `.xterm-helper-textarea` trên Windows ConPTY dễ nhân đôi/mất dấu ở `claude.exe`; dùng `SmartPromptComposer` (`Alt+I` / `Ctrl+.`, `Enter` gửi, `Shift+Enter` xuống dòng). Server dùng `ptyInputWriter.ts` (`StringDecoder('utf8')` + tách nhịp `15ms`).
- **Cuộn khi đổi tab** — xterm 5.5 có thể trừ nhầm một màn hình khi tab ẩn nhận output. Giữ `syncVisibleScrollArea()` sau khi đo lại tab hiện kể cả khi kích thước không đổi. Hàm dùng API nội bộ có kiểm tra tồn tại, cần thử lại khi nâng xterm với zoom phân số và người dùng đang đọc lịch sử.
- **Cuộn Agy** — `AgyAdapter` truyền `--settings` với `altScreenMode: 'never'` riêng cho từng phiên. Không sửa cấu hình Agy toàn cục. `terminalScroll.ts` phân biệt buffer thường và alternate để xử lý bánh xe và hai nút Đầu, Cuối. Chỉ gửi Ctrl+Home/End cho Agy ở màn hình riêng.
- **Claude Scrollback Gotcha:** `ClaudeAdapter` phải đặt `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1`; chế độ fullscreen của Claude Code không tạo scrollback và ConPTY Windows 10 nuốt chuỗi `1049h`/mouse tracking nên terminal web mất thanh cuộn.
- **Claude Usage:** Hạn mức 5h/7d lấy từ `rate_limits` của status line: `ClaudeAdapter` truyền `--settings` trỏ tới `server/scripts/claude-statusline.mjs`, script lưu số liệu rồi chạy tiếp status line của người dùng. Không sửa `~/.claude/settings.json`/`statusline.ps1`, không đọc token OAuth; project có `statusLine` riêng thì không can thiệp.
- **Antigravity DB Safety:** Tuyệt đối không sửa/xóa `~/.gemini/antigravity/conversation_summaries.db`. Pinned state đọc từ `agyhub_summaries_proto.pb`. MCP config thật nằm ở `~/.gemini/config/mcp_config.json` (Agy), `~/.claude.json` (Claude, lưu tạm mục tắt ở `~/.agents/mcp_disabled_claude.json`), `~/.codex/config.toml` (Codex) — luôn backup `.bak` + atomic write + bảo toàn secret khi edit/sync.
- **Node/Vite/CLI Gotchas:**
  - **Windows No-CMD Flash (Bắt buộc):** Mọi lệnh chạy ngầm (`execFile`, `execFileSync`, `spawn`, `spawnSync`) trên Windows **bắt buộc** truyền `windowsHide: true`; tuyệt đối không dùng `exec()` hay `shell: true`; khi gọi ngầm `powershell.exe` kèm `['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', ...]`; `CustomCliAdapter` bọc `.cmd`/`.bat` qua `cmd.exe /d /c` + `windowsHide: true`; mở trình duyệt dùng `rundll32.exe` + `windowsHide: true`.
  - Load `node:sqlite` qua `createRequire(import.meta.url)('node:sqlite')`; `monaco-editor` 0.58 import worker bằng `monaco-editor/editor/editor.worker.js?worker`.
  - `testCliConnection` phải đóng stdin (`stdio: ['ignore', 'pipe', 'pipe']`); `agy conversations list` truyền `--limit 0 --sort age`.
  - `git rev-parse --abbrev-ref HEAD` lỗi trên repo chưa có commit đầu tiên — luôn fallback `git symbolic-ref --short HEAD` (như trong `gitScheduleService.ts`).
- **Shadow Git Safety:** Mọi thao tác ghi đè working tree phải gọi `backupWorkingTree()` trước (ref `refs/aicli-backup/*`, giữ 20 bản, hiện trong `/timeline`); tuyệt đối không dùng `git clean` vì có thể xóa file đang được ignore như `.env`.
- **Terminal Resize & ConPTY Build:** Chỉ đổi kích thước qua `sendResize()`/`fitSafeDimensions()` trong `TerminalView.tsx`; không gọi `fitAddon.fit()` (gây resize hai lần). `windowsPty.buildNumber` lấy từ server (`WINDOWS_BUILD`, gửi trong tin `ready`); Windows 10 (< 21376) phải tắt reflow, nếu không dòng cũ bị lặp khi thu hẹp.
- **Render Performance:** Output terminal không được cập nhật React state khi tab không hiển thị Structured (chỉ đệm trong `pendingStructuredByTabRef`); `updateTab()` phải giữ nguyên reference khi không đổi.
- **UI & Verification:** Tuân thủ `UI_DESIGN_SYSTEM.md` (Dark Slate `#090d12`/`#10151c`/`#18202a`, `--accent: #10b981`, Danger `#ef4444`, 100% inline SVG, `outline: none`, `appearance: none` checkbox xanh lá `#047857`, `.modal-backdrop` + `.modal-card` sticky header). Giữ `TerminalView` mounted trong DOM. Mọi thay đổi cần chạy `npm run build` và `npm test`.
- **Ràng buộc theo khu vực** (lý do và chi tiết: tìm tên file trong `docs/HISTORY.md`):
  - **Gửi prompt:** `terminalSend.ts` và Telegram `submitPrompt()` paste, chờ theo `enterDelayMs()` rồi gửi đúng một `\r`; trên web, Enter không chờ checkpoint trừ CLI tùy chỉnh; kiểm tra lại controller, menu và `inputRevision` trước khi gửi. `ptyInputWriter.ts` giữ 60 ms sau một `\x1b` đơn lẻ. Không dùng thời gian im lặng để kết luận AI đã xong; dùng `TerminalActivity`. `externalDraftInjection` chỉ chèn một lần.
  - **Phiên & PTY:** Chỉ WS điều khiển hiện tại được input/resize/kill. Đóng PTY đang chạy bằng `proc.kill()`; `taskkill` chỉ cho PID mồ côi đã khớp thời điểm tạo. Khi nâng node-pty, kiểm tra lại `_conoutSocketWorker`. Khi tab ẩn nhận `ready`, dùng `cols/rows` của server và không gửi resize ngược.
  - **Khởi động `App.tsx`:** Chỉ hiện giao diện sau `tabsRestored`; không đưa `getCliStatus` vào `Promise.all` khôi phục tab.
  - **Telegram:** Mọi nút mang `sid8` hoặc `workspaceKey`, không dùng vị trí hay tab đang ghim; `callback_data` tối đa 64 byte; không chạy tin tồn. So sánh menu bằng `menuIdentity()`.
  - **Git:** `gitExecService.ts` chạy với `GIT_EDITOR=':'`. Sau `pull`/`merge`/`rebase` phải gọi `describeConflict()` vì mã thoát 0 vẫn có thể còn conflict. Lệnh bỏ thay đổi phải qua `backupBeforeOverwrite()`. Bên trong hàng đợi Shadow Git dùng `getCheckpointStatusUnlocked`.
  - **Tài khoản & hạn mức:** Không đọc hay lưu token OAuth, không đăng xuất trước khi đổi tài khoản, không suy ra phần trăm hạn mức từ token cục bộ. Hủy đăng nhập Codex phải gửi `account/login/cancel` rồi đóng stdin.
  - **Phiên chat Claude:** `--resume` chỉ tìm trong thư mục gốc của phiên, nên xóa `claudeConversationId` khi đổi workspace (`codexConversationId` cũng vậy). Mọi chỗ tắt terminal để mở lại phải gọi `rememberChat()` trước, nếu không sẽ mất ngữ cảnh. Đổi cả model và effort thì truyền effort qua `handleModelChange()` để chỉ khởi động lại một lần.
  - **Log phiên:** Văn bản trích từ log phải qua `redactTranscriptSecrets()`; ID phiên chỉ tra trong danh sách của workspace.
  - **Test:** Không chạm cấu hình hay HOME thật: đặt `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `AICLI_DATA_DIR`, `AICLI_AGY_BASE_DIR` tạm và `AICLI_NO_BROWSER=1`; mock `shadowGitService` khi test Telegram.
- **Auto-Update Docs After Features:** Sau khi hoàn tất một tính năng (build/test đã chạy), cập nhật `README.md`, `docs/HISTORY.md` (thêm mục mới ở đầu) và `.agents/context_handoff.md`. Chỉ thêm vào `AGENTS.md` khi có quy tắc mới mà mọi phiên cần biết, viết một dòng ngắn.

## 3. Current Status & Recent Work
- **Status:** Hoàn thành Milestones 1–5 + Prompt Predict v2 + Terminal ConPTY Sync (`npm run build` PASS; `npm test` **50/50 files / 268/268 tests PASS**).
- **Lịch sử & ghi chú kỹ thuật:** `docs/HISTORY.md`. Chỉ tìm phần liên quan tới file sắp sửa, không đọc cả file.
- **Key files:** `client/src/terminal/{TerminalView,terminalSettings}.ts*`, `client/src/App.tsx`, `server/src/services/{promptPredictService,telegramBridgeService,modelProfileService,cliSettingsService,tunnelService}.ts`, `server/src/http/routes.ts`, `client/src/components/{SmartPromptComposer,PillSelect,CliSettingsModal,GitManagerModal}.tsx`, `client/src/index.css`, `PLAN.md`.

## 4. Next Steps
- [ ] Gói D (§12.10) — Kiểm tra bổ sung với Agy đăng nhập thật. Telegram đã thử với Telegram giả và CLI giả trên terminal thật, chưa kết nối bot thật hay Codex/Claude thật.
- [ ] Telegram đợt sau — `/new` chọn model và effort, `/resume`, nhận ảnh và file.
- [ ] Gói F (§12.12) — Quyết định tiêu chí RSS (đổi tiêu chí hay giảm scrollback headless). Còn chưa chạy: ngắt WS/sleep-wake, CLI thật, tải 8 giờ, đo checkpoint và độ trễ gửi khi 4 PTY cùng xuất. Theo dõi timeout Git Timeline.

## 5. Deep Context (Đọc thêm nếu cần chi tiết)
- `.agents/context_handoff.md` (chi tiết kỹ thuật & danh sách file vừa sửa)
- `.brain/brain.json`, `.brain/session.json`, `.brain/handover.md`
- `README.md`, `UI_DESIGN_SYSTEM.md`, `docs/{GITHUB_SETUP_GUIDE,TELEGRAM_BRIDGE_GUIDE,dieucanthiet}.md`, `docs/kehoach/` (kế hoạch tính năng & sửa lỗi cũ)
<!-- save-agent:end -->
