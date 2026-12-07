<!-- save-agent:start -->
# Project Context & Agent Guidelines — AICliStudio

> **Last updated:** 2026-12-07 12:25 (via `/save-agent`)

## 1. Overview & Tech Stack (TUI / Web Terminal & Server)
- **Project:** AICliStudio — Local Web Terminal & AI CLI Studio wrapping Codex CLI, Claude Code CLI, and Antigravity CLI (`agy`).
- **Language & Runtime:** TypeScript (`^5.7.2`, ESM `"type": "module"`), Node.js `>=22.0.0` (v24.22.3), npm workspaces (`shared`, `server`, `client`), Vitest (`^2.1.8`).
- **Frontend & Terminal Emulator (TUI Display):** React `^19.0.0` (`react-dom`), Vite `^6.0.3`, pure CSS (`client/src/index.css`), `@xterm/xterm` `^5.5.0` (`@xterm/addon-fit` `^0.10.0`, `@xterm/addon-search` `^0.15.0`, `@xterm/addon-web-links` `^0.11.0`, `@xterm/addon-webgl` `^0.19.0`), `@monaco-editor/react` `^4.7.0` + `monaco-editor` `^0.58.0`.
- **Backend PTY & Server:** Express `^4.21.2`, `ws` `^8.18.0`, `node-pty` `^1.0.0` (Windows ConPTY, max 4 concurrent PTYs, max 8 WS), `@xterm/headless` `^6.0.0` + `@xterm/addon-serialize` `^0.14.0` (`scrollback: 20000`), `tsx` `^4.19.2`, `node:sqlite`, `node:zlib`, `node:string_decoder`.
- **Commands:** Build: `npm run build` | Test: `npm test` (`vitest run`) | Dev: `npm run dev:server` & `npm run dev:client` | Start: `npm start`

## 2. Rules & Gotchas (Bắt buộc tuân thủ)
- **Security & Binding:** Bind mặc định `127.0.0.1:3456`; kiểm tra `Host` + `Origin` + `X-AICli-Token` + one-time WS ticket (<= 30s).
- **Project Memory & Handoff:** `AGENTS.md` là nguồn chuẩn chung cho Project Memory (fallback `.aiclistudio/context.md`); file handoff chuẩn là `.agents/context_handoff.md`. Trong `saveProjectContext()`, chỉ gọi `guard.resolveInsideWorkspace(root, 'AGENTS.md')` khi file đã tồn tại. Luôn chuẩn hóa đường dẫn bằng `normalizeWorkspacePath()` trong `@aiclistudio/shared`.
- **Restart Flow:** Luôn gọi `prepareAgyHandoff()` trước `killSession()` để bảo toàn phiên PTY cũ nếu handoff lỗi; phân loại `AGY_CONVERSATION_NOT_FOUND`.
- **Vietnamese IME / Claude CLI Gotcha:** Gõ Telex/VNI (Unikey/EVKey) trực tiếp vào `.xterm-helper-textarea` của `xterm.js` trên Windows ConPTY dễ gây nhân đôi/mất dấu ở Claude CLI (`claude.exe`); dùng `SmartPromptComposer` (`Alt+I` hoặc `Ctrl+.` nhảy nhanh vào, `Enter` gửi, `Shift+Enter` xuống dòng). Server dùng `ptyInputWriter.ts` (`StringDecoder('utf8')` + tách nhịp `15ms` `Backspace + Unicode` cho `claude`) và `env.LANG` + `env.LC_ALL = 'en_US.UTF-8'`.
- **Antigravity DB Safety:** Tuyệt đối không sửa, xóa hoặc ghi đè `~/.gemini/antigravity/conversation_summaries.db`. Pinned state đọc từ `agyhub_summaries_proto.pb` (`f2 -> f17 -> f25 == 1`). SQLite `last_modified_time` lưu UTC (`+00:00`), cần quy đổi sang giờ local `YYYY-MM-DD HH:mm` để sort khớp CLI.
- **Node/Vite/CLI Gotchas:**
  - Load `node:sqlite` qua `createRequire(import.meta.url)('node:sqlite')` để tương thích cả Node 24 lẫn Vitest/Vite.
  - `monaco-editor` 0.58 dùng `exports` map: import worker bằng `monaco-editor/editor/editor.worker.js?worker` (không dùng `esm/vs/...`).
  - `testCliConnection` phải đóng stdin (`stdio: ['ignore', 'pipe', 'pipe']`) để `codex exec` không treo 25s.
  - `agy conversations list` mặc định giới hạn 20 và sort theo size; cần truyền `--limit 0 --sort age`.
- **UI & Verification:** Tuân thủ `UI_DESIGN_SYSTEM.md` (Dark Slate `#090d12`/`#10151c`/`#18202a`, Emerald `#10b981`, Warn `#d97706`, 100% inline SVG, `outline: none` trên input/textarea/select, dark scrollbars). Giữ `TerminalView` mounted trong DOM (dùng CSS `flex-direction: row-reverse` khi đổi vị trí Trái/Phải) để không ngắt WS. Mọi thay đổi cần chạy `npm run build` và `npm test`.

## 3. Current Status & Recent Work
- **Status:** Hoàn thành Milestones 1–5 + UX/Git/Timeline Upgrades (`npm run build` PASS, `npm test` **17/17 test files / 55/55 tests PASS**).
- **Recently completed:**
  - **Checkpoint Timeline (`/timeline`):** `shadowGitService.ts` (`listCheckpointTimeline`, `getCheckpointCommitDiff`, `restoreCheckpointByHash` dùng `git read-tree --reset -u` + `git clean -fd`), API routes `/checkpoints/timeline`, `/:hash/diff`, `/:hash/restore`, và `CheckpointTimelineModal.tsx` (tạo mốc có nhãn, xem diff tô màu, khôi phục 2 bước).
  - **Composer, Git Shell & Side Inspector (`SmartPromptComposer.tsx`, `gitExecService.ts`, `snippetService.ts`):** Tab **Lệnh Git** chia 2 quy trình (Đẩy lần đầu B1→B5 & Cập nhật hằng ngày B1→B4) + **Chạy Shell trực tiếp** (0 token AI qua `POST /api/sessions/:id/git/exec` dùng `execFile('git', ...)` an toàn); bổ sung lệnh `/` cho Codex/Claude/Agy + 5 mẫu prompt mới (`BUILTIN_SNIPPETS`); Side Inspector cố định bên phải mép ngoài popover; sửa lưu thứ tự kéo thả mẫu prompt (`localStorage` + `/api/snippets/reorder`).
  - **Vietnamese Input & Composer UX (`ptyInputWriter.ts`, `TerminalView.tsx`, `envBuilder.ts`):** `StringDecoder('utf8')` + UTF-8 boundary chunking + `Backspace + Unicode` pacing cho `claude`; `LC_ALL='en_US.UTF-8'`; `Enter` gửi (`Shift+Enter` xuống dòng, `isComposing` guard); `Alt+I` / `Ctrl+.` nhảy vào Composer.
  - **Hot-Switch & Context Modal (`App.tsx`, `SharedContextModal.tsx`, `MarkdownPreview.tsx`):** Đổi nóng CLI/Model Agy; `Ctrl+Shift+G` Git Diff, `Alt+1..9` chuyển Tab; 3 chế độ **Xem trước · Sửa · Chia đôi** + đồng bộ 2 chiều theo dòng (`data-line`).
- **Key files:** `server/src/services/shadowGitService.ts`, `server/src/services/gitExecService.ts`, `server/src/pty/ptyInputWriter.ts`, `client/src/components/CheckpointTimelineModal.tsx`, `client/src/components/SmartPromptComposer.tsx`, `client/src/components/SharedContextModal.tsx`, `client/src/App.tsx`.

## 4. Next Steps (Backlog trong `PLAN.md` Mục 11.2)
- [ ] Commit & push các thay đổi mới nhất lên GitHub (`https://github.com/itlethanhson/AICliStudio`).
- [ ] Khởi động lại server `AICliStudio` (`npm start`) để nạp backend routes mới (`/git/exec`, `/checkpoints/timeline`).
- [ ] **Telegram Bridge Toggle:** Nút Remote Mode trên Status Bar.

## 5. Deep Context (Đọc thêm nếu cần chi tiết)
- `.agents/context_handoff.md` (chi tiết kỹ thuật & danh sách file vừa sửa)
- `.brain/brain.json`, `.brain/session.json`, `.brain/handover.md`
- `README.md` & `UI_DESIGN_SYSTEM.md`
<!-- save-agent:end -->
