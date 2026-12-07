# Shared Project Rules — AICliStudio

## 1. Kiến trúc & Ngôn ngữ
- **Stack:** TypeScript (`^5.7.2`, ESM `"type": "module"`), Node.js `>=22.0.0`, npm workspaces (`shared`, `server`, `client`), React `^19.0.0`, Vite `^6.0.3`, Vitest `^2.1.8`.
- **Web Terminal & PTY:** `@xterm/xterm` `^5.5.0` (frontend) + `node-pty` `^1.0.0` & `@xterm/headless` `^6.0.0` (backend Windows ConPTY).
- Giữ `TerminalView` luôn mounted trong DOM (chỉ ẩn bằng CSS hoặc đổi chiều bằng `flex-direction: row-reverse`) để không làm rớt kết nối WebSocket khi đổi tab hoặc đổi bố cục.

## 2. Bảo mật & Hệ thống (Bắt buộc)
- Mọi API và thao tác file/Git trong workspace phải đi qua `WorkspaceGuard` (`validateWorkspaceRoot` / `resolveInsideWorkspace`) và `normalizeWorkspacePath()` từ `@aiclistudio/shared`.
- Không dùng `shell: true` với dữ liệu từ người dùng; dùng `execFile` / `spawn` truyền mảng `args` và đặt `windowsHide: true` cho các tiến trình chạy ngầm trên Windows để tránh nháy cửa sổ CMD.
- Tuyệt đối không sửa, xóa hoặc ghi đè `~/.gemini/antigravity/conversation_summaries.db`.
- Không đưa API key, token, mật khẩu hay secrets vào `AGENTS.md`, `.agents/rules.md`, `.agents/context_handoff.md` hoặc Git.

## 3. UI/UX & Quy chuẩn Frontend
- Tuân thủ `UI_DESIGN_SYSTEM.md`: nền Dark Slate (`#090d12` / `#10151c` / `#18202a`), màu nhấn Emerald (`#10b981`), cảnh báo (`#d97706`), 100% inline SVG icon (`Icons.tsx`), `outline: none` trên input/textarea/select, scrollbar tối.
- Mọi modal phải hỗ trợ `Escape` để đóng, tránh `title="..."` mặc định gây che khuất nếu đã có Side Inspector/Tooltip tùy chỉnh.
- Hỗ trợ gõ tiếng Việt ổn định: giữ `!isComposing` guard trong `SmartPromptComposer.tsx` và giữ `StringDecoder('utf8')` + `Backspace` pacing cho `claude` trong `ptyInputWriter.ts`.

## 4. Quy trình & Kiểm chứng trước khi hoàn tất
- Luôn giữ đồng bộ `AGENTS.md` (Project Memory), `CLAUDE.md` (`@AGENTS.md`), `.agents/rules.md` và `.agents/context_handoff.md`.
- Sau khi sửa code backend (`server/` / `shared/`) hoặc frontend (`client/`), bắt buộc chạy:
  - `npm run build`
  - `npm test` (tất cả test files phải pass)
- Giao tiếp với người dùng bằng tiếng Việt ngắn gọn, rõ ràng, trung thực với kết quả lệnh thực tế.
