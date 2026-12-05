<!-- save-agent:start -->
# Project Context & Agent Guidelines — AICliStudio

> **Last updated:** 2026-12-04 12:00 (via `/save-agent`)

## 1. Overview & Tech Stack
- **Project:** AICliStudio — Local Web Terminal & AI CLI Studio for Codex CLI, Claude Code CLI, and Antigravity CLI (`agy`).
- **Runtime & Workspaces:** Node.js `>=22.0.0` (v24.22.3), npm workspaces (`shared`, `server`, `client`), TypeScript.
- **Backend:** Express 4, `ws` 8, `node-pty` 1.1.0 (Windows ConPTY, max 4 concurrent PTYs, max 8 WS), `@xterm/headless` (`scrollback: 20000`), `node:sqlite` (read-only), `node:zlib` (`.aicli-conv.gz`).
- **Frontend:** React 19, Vite 6 (`manualChunks`: `react-vendor`, `xterm-vendor`, `monaco-vendor`), `@xterm/xterm` 5.5 (`WebglAddon` + DOM fallback), `@monaco-editor/react` 4.7 / `monaco-editor` 0.58 (5 local `?worker` bundles).
- **Commands:** Build: `npm run build` | Test: `npm test` (`vitest run`) | Dev: `npm run dev:server` & `npm run dev:client` | Start: `npm start`

## 2. Rules & Gotchas (Bắt buộc tuân thủ)
- **Security & Binding:** Bind mặc định `127.0.0.1:3456`; kiểm tra `Host` + `Origin` + `X-AICli-Token` + one-time WS ticket (<= 30s).
- **Project Memory & Handoff:** `AGENTS.md` là nguồn chuẩn chung cho Project Memory (fallback `.aiclistudio/context.md`); file handoff chuẩn là `.agents/context_handoff.md`. Trong `saveProjectContext()`, chỉ gọi `guard.resolveInsideWorkspace(root, 'AGENTS.md')` khi file đã tồn tại. Luôn chuẩn hóa đường dẫn bằng `normalizeWorkspacePath()` trong `@aiclistudio/shared`.
- **Restart Flow:** Luôn gọi `prepareAgyHandoff()` trước `killSession()` để bảo toàn phiên PTY cũ nếu handoff lỗi; phân loại `AGY_CONVERSATION_NOT_FOUND`.
- **Antigravity DB Safety:** Tuyệt đối không sửa, xóa hoặc ghi đè `~/.gemini/antigravity/conversation_summaries.db`. Pinned state đọc từ `agyhub_summaries_proto.pb` (`f2 -> f17 -> f25 == 1`). SQLite `last_modified_time` lưu UTC (`+00:00`), cần quy đổi sang giờ local `YYYY-MM-DD HH:mm` để sort khớp CLI.
- **Node/Vite/CLI Gotchas:**
  - Load `node:sqlite` qua `createRequire(import.meta.url)('node:sqlite')` để tương thích cả Node 24 lẫn Vitest/Vite.
  - `monaco-editor` 0.58 dùng `exports` map: import worker bằng `monaco-editor/editor/editor.worker.js?worker` (không dùng `esm/vs/...`).
  - `testCliConnection` phải đóng stdin (`stdio: ['ignore', 'pipe', 'pipe']`) để `codex exec` không treo 25s.
  - `agy conversations list` mặc định giới hạn 20 và sort theo size; cần truyền `--limit 0 --sort age`.
- **UI & Verification:** Tuân thủ `UI_DESIGN_SYSTEM.md` (Dark Slate `#090d12`/`#10151c`/`#18202a`, Emerald `#10b981`, Warn `#d97706`, 100% inline SVG, `outline: none` trên input/textarea/select, dark scrollbars). Giữ `TerminalView` mounted trong DOM (dùng CSS `flex-direction: row-reverse` khi đổi vị trí Trái/Phải) để không ngắt WS. Mọi thay đổi cần chạy `npm run build` và `npm test`.

## 3. Current Status & Recent Work
- **Status:** Hoàn thành Milestones 1–5 + UX/Context Upgrades (`npm run build --workspace=client` PASS, `npm test` 15/15 test files / 46/46 tests PASS).
- **Recently completed:**
  - **SharedContextModal & MarkdownPreview (`SharedContextModal.tsx`, `MarkdownPreview.tsx`):** Đồng bộ bộ 3 chế độ (**Xem trước · Sửa · Chia đôi**) cho cả 3 tab **Project Memory (`AGENTS.md`)**, **Rules (`.agents/rules.md`)**, và **Handoff**; tô màu đề mục/code/bảng Markdown; chỉnh chiều cao (`220px/320px/480px` hoặc kéo thả, lưu `localStorage`); đồng bộ cuộn & click 2 chiều theo dòng (`data-line`); thêm nút **Tải lại** `AGENTS.md` từ ổ đĩa và hiển thị `workspacePath`.
  - **Terminal & IDE Drawer UX:** `SplitResizer` kéo giãn Terminal ↔ Code Drawer & Cây thư mục ↔ Editor, nút đổi vị trí Trái/Phải, 6 mẫu con trỏ + `Alt + Click` trên dòng nhập, nâng `scrollback: 20000`, `maxCards = 1000`.
  - **Composer & History:** CRUD + kéo thả sắp xếp Mẫu prompt & Custom Slash Commands; chọn nhiều / xóa tất cả Lịch sử Phiên; lọc Bridge Agy theo `workspacePath`.
- **Key files:** `README.md`, `UI_DESIGN_SYSTEM.md`, `server/src/services/persistentContextService.ts`, `server/src/services/sharedContextService.ts`, `client/src/components/SharedContextModal.tsx`, `client/src/components/MarkdownPreview.tsx`, `client/src/components/CodeWorkspaceDrawer.tsx`, `client/src/App.tsx`.

## 4. Next Steps (Backlog trong `PLAN.md` Mục 11.2)
- [ ] Khởi động lại server `AICliStudio` để nạp bản build mới nhất và kiểm tra thực tế trên trình duyệt.
- [ ] **Đổi nóng Model/CLI trong Terminal:** Hiện `PillSelect` Model/CLI trên topbar cả khi `isSessionActive`.
- [ ] **Phím tắt điều hướng:** `Ctrl+Shift+G` bật/tắt tab Git Diff; `Ctrl+1..4` / `Alt+1..9` chuyển Tab nhanh.
- [ ] **Checkpoint Timeline (`/timeline`)** & **Telegram Bridge Toggle**.

## 5. Deep Context (Đọc thêm nếu cần chi tiết)
- `.agents/context_handoff.md` (chi tiết kỹ thuật & danh sách file vừa sửa)
- `.brain/brain.json`, `.brain/session.json`, `.brain/handover.md`
- `README.md` & `UI_DESIGN_SYSTEM.md`
<!-- save-agent:end -->
