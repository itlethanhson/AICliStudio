# Context Handoff — AICliStudio

> **Cập nhật:** 2026-12-04 13:21 | **Trạng thái:** Đã build (`client` PASS) & pass 15/15 test files (46/46 tests); đã phân tích xong lỗi gõ tiếng Việt trên Claude CLI (chưa sửa code phần tiếng Việt).

## 1. Mục tiêu phiên vừa thực hiện
1. **Nâng cấp cửa sổ Ngữ cảnh (`SharedContextModal.tsx` & `MarkdownPreview.tsx`):**
   - Khắc phục & làm rõ luồng tải `AGENTS.md` (tách `try/catch` riêng cho `getProjectContext` và `getSharedContext`, hiển thị `workspacePath` + trạng thái `loading`, thêm nút **Tải lại**).
   - Triển khai **Phương án 3 (Xem trước · Sửa · Chia đôi)** cho cả **3 tab**: **Project Memory (`AGENTS.md`)**, **Rules (`.agents/rules.md`)**, và **Handoff**.
   - Tạo `MarkdownPreview.tsx` tô màu đề mục (`#`–`####`), inline code, code block, blockquote, bảng, checkbox, ẩn comment HTML.
   - Cho phép chỉnh chiều cao (`220px` / `320px` / `480px` hoặc kéo thả góc dưới `180px`–`70vh`, lưu `localStorage`), mở rộng modal lên `1040px` khi ở chế độ **Chia đôi**.
   - Triển khai **đồng bộ cuộn & highlight 2 chiều theo dòng (`data-line`)**:
     - Trái (`<textarea>`) → Phải (`MarkdownPreview`): click/gõ/di chuyển con trỏ tự cuộn & highlight `.md-line-active`.
     - Phải → Trái: click vào khối bên Xem trước nhảy con trỏ về đúng dòng bên `<textarea>`, đo chính xác `offsetTop` qua mirror `div` (hỗ trợ word-wrap) + `focus({ preventScroll: true })` + `scrollTo` mượt.
2. **Đổi nóng CLI/Model & Phím tắt điều hướng (`App.tsx` & `CodeWorkspaceDrawer.tsx`):**
   - Hiển thị `PillSelect` **CLI** và **Model** (Agy) trên Topbar ngay cả khi phiên Terminal đang chạy (`isSessionActive`), tự động lưu & khởi động lại PTY sang CLI/Model mới (giữ Auto-Handoff khi đổi từ Agy sang Codex/Claude).
   - Phím tắt `Ctrl+Shift+G` (bật/tắt nhanh Code Drawer vào tab Git Diff) và `Alt+1..9` (chuyển Tab nhanh).
3. **Đồng bộ `/save-agent`:** Cập nhật `AGENTS.md` (giữ nguyên `CLAUDE.md` pointer `@AGENTS.md`).
4. **Điều tra lỗi gõ dấu tiếng Việt trên Claude CLI (đã lên kế hoạch, chưa sửa code):**
   - Phát hiện 3 điểm:
     1. Unikey/EVKey gửi chuỗi `Backspace` (`\x7f`) + ký tự Unicode tốc độ cao trực tiếp qua `TerminalView.tsx` → ConPTY → `claude.exe` (Ink TUI) gây lệch/nuốt dấu.
     2. `sendBinaryInput` (`TerminalView.tsx:132-139`) cắt `bytes.slice(...)` theo `PASTE_CHUNK_BYTES` có thể cắt đôi ký tự UTF-8 3-byte khi `PtySessionManager.writeInput` gọi `buf.toString('utf8')` từng frame; `onRegisterSender` chờ cố định `40ms` trước `\r`.
     3. `envBuilder.ts` mới đặt `LANG='en_US.UTF-8'`, chưa đặt `LC_ALL='en_US.UTF-8'`.

## 2. Các file đã tạo / chỉnh sửa trong phiên
- `client/src/components/MarkdownPreview.tsx` (mới) — Markdown preview có màu sắc, `data-line` trên từng block/list/table/code line, click-to-jump `onLineClick`.
- `client/src/components/SharedContextModal.tsx` — 3 chế độ `Xem trước · Sửa · Chia đôi` cho cả 3 tab (`memory`, `rules`, `handoff`), chỉnh chiều cao, nút `Tải lại`, đồng bộ 2 chiều theo dòng (`jumpToLineInTextarea` dùng mirror div).
- `client/src/components/CodeWorkspaceDrawer.tsx` — nhận `requestedSidebarTab` & `requestedSidebarTick` để mở thẳng tab `git` bằng phím tắt.
- `client/src/App.tsx` — Đổi nóng CLI/Model qua `handleCliChange`, `handleAgyModelChange`, `handleRestart(..., overrideCli)` + phím tắt `Ctrl+Shift+G`, `Alt+1..9`.
- `client/src/index.css` — CSS cho `.context-editor-*`, `.context-split-grid`, `.md-preview`, `.md-h1..h4`, `.md-line-active`, `.md-preview-clickable`.
- `AGENTS.md` — cập nhật qua `/save-agent`.

## 3. Việc cần làm tiếp theo (Next Steps)
- [ ] **Thực hiện sửa lỗi gõ dấu tiếng Việt trên Claude CLI:**
  1. Giai đoạn 1: Dùng `StringDecoder('utf8')` ở `PtySessionManager.writeInput` + chunk theo ranh giới UTF-8 ở `TerminalView.tsx`, điều chỉnh delay `\r` theo độ dài paste, thêm `LC_ALL='en_US.UTF-8'` trong `envBuilder.ts`.
  2. Giai đoạn 2: Làm mượt nhịp `Backspace` (`\x7f`) + Unicode (~12–15ms) cho Claude CLI trong `TerminalView.tsx` (và/hoặc phím tắt chuyển nhanh sang `SmartPromptComposer`).
  3. Giai đoạn 3: Thêm unit test UTF-8 chunking + chạy `npm run build` & `npm test`.
- [ ] **Khởi động lại server `AICliStudio`** (`npm start`) để nạp bản build mới nhất và kiểm tra trên trình duyệt.
- [ ] **Backlog còn lại trong `PLAN.md` Mục 11.2:** Checkpoint Timeline (`/timeline`) & Telegram Bridge Toggle.
