# Biên Bản Bàn Giao — AICliStudio

> **Cập nhật:** 2026-12-15 10:46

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

## 2. Kết quả kiểm chứng gần nhất
- `npm run build` (`shared`, `server`, `client`): **PASS** (exit code `0`).
- Git unit tests (`gitExecService.test.ts`, `gitScheduleService.test.ts`, `gitManagerService.test.ts`): **3/3 files, 8/8 tests PASS**.
- Lưu ý: khi chạy full `npm test`, `tests/unit/syncService.test.ts` (từ `origin/main`) có thể chạm timeout mặc định `5000ms` nếu chạy song song trên Windows.

## 3. Việc tiếp theo
- [ ] Khởi động lại server `AICliStudio` để nạp bản build mới nhất.
- [ ] Commit & push toàn bộ thay đổi lên `origin/main` khi sẵn sàng.
- [ ] (Tùy chọn) Triển khai thêm **AI Commit Composer** (tick chọn từng file + sinh commit message) hoặc **GitHub Issues / CI Actions**.
