# Biên Bản Bàn Giao — AICliStudio

> **Cập nhật:** 2026-12-15 14:39

## 1. Việc vừa hoàn thành
1. **GitHub Sync Status (`↑/↓`) trên Status Bar (`App.tsx`, `gitManagerService.ts`, `routes.ts`, `api.ts`):**
   - Bổ sung `GET /api/git/sync-status` và `POST /api/git/sync-action` (`fetch` / `pull` / `push`).
   - Status Bar hiển thị `git:<branch> ↑ahead ↓behind •dirty`, bấm vào mở menu Sync 1-click (`Fetch`, `Pull an toàn`, `Push`, `Git Manager`).
2. **Tab Pull Requests trong Git Manager (`GitManagerModal.tsx`, `gitManagerService.ts`, `routes.ts`):**
   - Bổ sung `GET /api/git/prs`, `POST /api/git/prs/{summary,create,checkout,merge}` dùng `gh` CLI.
   - Hỗ trợ tự điền tiêu đề & mô tả PR từ commit/diff, tạo Draft PR, checkout PR về test, và merge PR (`squash`).
3. **Nâng cấp UI `Lệnh Shell & Git`, Bộ lệnh nhóm & Thanh nhanh (`SmartPromptComposer.tsx`, `index.css`, `gitExecService.ts`):**
   - Thêm Nhóm 4 (`Làm việc nhóm (Branch & Merge/PR)`), mở whitelist `merge`, `revert`, `cherry-pick` trong `gitExecService.ts`.
   - Thiết kế lại UI với Quick Bar 3 nút, Category Pills, ô lọc tức thì, badge mức độ (`Đọc`/`Đồng bộ`/`Cẩn trọng`), highlight & tự bôi đen tham số `<...>`, nút Copy nhanh.
   - Đổi trạng thái `AI đang chạy` → `AI running`; thêm nút **Gom 1 dòng** (`FoldVertical`) và dời **Chuẩn hóa** lên thanh nhanh (xóa Trash/Chuẩn hóa trong ô prompt); thêm toggle bật/tắt **Voice** (`showVoiceButton`) trong `Tùy chỉnh thanh nhanh`.
4. **Nâng cấp TUI Render (`TerminalView.tsx`, `HeadlessScreenBuffer.ts`, `terminalSettings.ts`):**
   - Cài `@xterm/addon-unicode11` (client + server) và `@xterm/addon-canvas` (fallback WebGL), bật `rescaleOverlappingGlyphs: true`, sync `document.fonts.ready`, font mặc định `Cascadia Mono`.
5. **Commit Composer & Conflict Helper (`GitManagerModal.tsx`, `gitManagerService.ts`, `routes.ts`, `api.ts`, `App.tsx`):**
   - Bổ sung `GET /api/git/working-tree`, `POST /api/git/{stage,suggest-commit,commit}`, `POST /api/git/conflict/{action,snippet}`.
   - Cho phép tick chọn từng file thay đổi, gợi ý commit message (`feat:`/`fix:`/`docs:`/`chore:`), Commit hoặc Commit & Push, và xử lý conflict (`Gửi AI sửa`, `Tiếp tục` / `Hủy bỏ` Merge/Rebase).
6. **Per-Tab Network Tunnel (`tunnelService.ts`, `PtySessionManager.ts`, `routes.ts`, `TunnelModal.tsx`, `App.tsx`, `tunnelService.test.ts`):**
   - Cho phép gắn đường hầm SSH (`ssh -N -D` + cầu nối HTTP→SOCKS5 thuần Node.js + `SSH_ASKPASS`) hoặc HTTP/SOCKS5 Proxy riêng cho từng Tab (ví dụ DevEco Trung Quốc), không ảnh hưởng Windows và các Tab AI khác.
   - Bổ sung `GET/POST /api/tunnels`, `DELETE /api/tunnels/:id`, `POST /api/tunnels/:id/test` (check Geo-IP `CN`) và tự dọn tunnel khi Tab đóng.
   - Hỗ trợ đếm ngược hạn dùng `renewDays` (mặc định 7 ngày cho SSH free), cảnh báo nhắc gia hạn ngay trong khung khởi chạy (`Mở web tạo lại`, `Cập nhật`, `Copy Prompt`, `Hoãn 1 ngày`), và nút **Dán nhanh từ web (Smart Paste)** tự tách `Host/Port/Username/Password`.
7. **Quản lý, Thùng rác 30 ngày & Xóa phiên chat (`cliSettingsService.ts`, `routes.ts`, `api.ts`, `App.tsx`, `cliSettings.test.ts`):**
   - Mọi thao tác xóa phiên chat (`deleteAgyConversation`, `deleteAgyConversationsBatch`) chuyển dữ liệu (`.pb` + `brain/<id>`) vào `~/.aiclistudio/trash/conversations/` giữ **30 ngày** rồi tự xóa hẳn (`purgeExpiredConversationTrash`).
   - Thêm tab **`Thùng rác 30 ngày`** trong modal `Quản lý & Xóa phiên chat` để **Khôi phục**, **Xóa hẳn** từng phiên hoặc **Dọn sạch thùng rác** (`GET/DELETE /api/cli/agy/conversations/trash`, `POST .../restore`), và tính đầy đủ dung lượng `.pb + brain/` cho từng phiên.

## 2. Kết quả kiểm chứng gần nhất
- `npm test` (`vitest run`): **27/27 test files, 86/86 tests PASS**.
- `npm run build` (`shared`, `server`, `client`): **PASS** (exit code `0`).

## 3. Việc tiếp theo
- [ ] Khởi động lại server `AICliStudio` để nạp bản build mới nhất.
- [ ] Commit & push toàn bộ thay đổi lên `origin/main` khi sẵn sàng.
- [ ] (Tùy chọn) Triển khai thêm **AI Commit Composer** (tick chọn từng file + sinh commit message) hoặc **GitHub Issues / CI Actions**.
