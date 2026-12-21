# Kế Hoạch Triển Khai: Chat ↔ Terminal & Design Mode (Browser Inspector)

> **Dự án:** AICliStudio (`d:\RBWStack\www\tool\AICliStudio`)  
> **Mục tiêu:** Bổ sung 2 tính năng tham khảo từ Orca (`stablyai/orca`) phù hợp với kiến trúc React + Vite + Express/WS + node-pty hiện có.

---

## Tính Năng 1: Chat ↔ Terminal Chuyển Đổi Qua Lại (`Chat or Terminal`)

### Hiện trạng codebase
- Đã có `viewMode: 'terminal' | 'structured'` trong `client/src/App.tsx`, `TerminalView.tsx` (giữ mounted trong DOM bằng CSS `terminal-slot-hidden` / `terminal-slot-visible`), `StructuredLogPanel.tsx` và `structuredLogParser.ts`.
- Hạn chế hiện tại: `StructuredLogPanel` mới chỉ hiển thị từng card log thô từ output PTY (`command`, `file`, `error`, `success`, `info`), chưa phân tách hội thoại `User` / `Assistant`, chưa render Markdown/Code block, chưa hiển thị thao tác `Ask/Confirm` gọn gàng.

### Kiến trúc & Các bước triển khai

#### Phase 1.1 — Nâng cấp Parser & State Hội Thoại (`shared` + `client`)
1. **Ghi nhận tin nhắn User gửi đi:**
   - Khi người dùng gửi prompt từ `SmartPromptComposer.tsx` (hoặc quick action), đẩy ngay một `ChatTurn` (`role: 'user'`, `content`, `timestamp`) vào state của tab (`tab.chatTurns` hoặc mở rộng `StructuredLogCard` trong `workspaceTabs.ts`).
2. **Nâng cấp `client/src/utils/structuredLogParser.ts`:**
   - Thêm parser nhóm output PTY theo ngữ cảnh hội thoại:
     - Phân biệt khối **Assistant reply** (Markdown text, code fences) vs **Tool / Command activity** (thu gọn dạng collapsible pill: `Read file...`, `Run command...`, `Edit...`).
     - Lọc bỏ các khung TUI spinner/box-drawing lặp lại (`⠋`, `⠙`, `───`, thanh status line của Claude Code / Codex / Agy) để Chat UI sạch, không bị rác ký tự vẽ khung.
     - Phát hiện prompt chờ xác nhận/câu hỏi tương tác (`[y/N]`, `Allow?`, `Enter: take over`) để hiện nút bấm nhanh ngay trong Chat UI (`Đồng ý / Enter`, `Từ chối / Esc`).

#### Phase 1.2 — Giao Diện Chat UI & Chuyển Đổi Không Mất Context (`client`)
1. **Tạo `client/src/components/ChatViewPanel.tsx`** (thay thế hoặc mở rộng `StructuredLogPanel.tsx`):
   - Render bong bóng/khối **User** và **Assistant** (hỗ trợ Markdown + code block có nút **Copy** / **Mở file trong Code Drawer**).
   - Nhóm các bước tool calls liên tiếp thành thẻ gập gọn (*"Đã chạy 3 lệnh · Đọc 2 file"*).
   - Giữ nguyên `TerminalView` mounted ở nền (`terminal-slot-hidden`) để PTY & ConPTY không bao giờ bị ngắt/mất trạng thái khi chuyển đổi.
2. **Nâng cấp nút chuyển đổi trên Topbar (`client/src/App.tsx`):**
   - Đổi nút `Structured` → segmented toggle **`Terminal | Chat`** (kèm phím tắt nhanh, vd `Ctrl+Shift+M` hoặc `Alt+C`).
   - Bấm chuyển qua lại bất kỳ lúc nào:
     - **Chat → Terminal:** thấy toàn bộ màn hình TUI thật của CLI đang chạy (vẫn giữ nguyên lịch sử scrollback).
     - **Terminal → Chat:** thấy lại toàn bộ cuộc trò chuyện đã parser sạch sẽ, tiếp tục gõ ở `SmartPromptComposer` bình thường.

#### Phase 1.3 — Kiểm thử
- Unit test cho `structuredLogParser.ts`: test lọc box-drawing/spinner của Claude Code, Codex, Freebuff, tách User/Assistant/ToolCard.
- Test chuyển đổi qua lại `Terminal ↔ Chat` không làm mất session WS hay dims của `TerminalView`.

---

## Tính Năng 2: Design Mode (`Inspect Ngay Trên Browser`)

### Bài toán kỹ thuật trên Web App
- Khác với app Electron (Orca Desktop), AICliStudio chạy trên trình duyệt, nên khi nhúng website vào `<iframe>`:
  - Các site có header `X-Frame-Options: DENY/SAMEORIGIN` hoặc `Content-Security-Policy: frame-ancestors` sẽ bị trình duyệt chặn.
  - Cross-origin `iframe` không cho phép JS ngoài đọc DOM/computedStyle bên trong.

### Giải pháp 2 lớp (Chạy được cả Localhost lẫn Website Public)

#### Phase 2.1 — Local Preview Proxy + Inspector Script (`server`)
1. **Thêm endpoint `GET /api/preview-proxy` trong `server/src/http/routes.ts`** (hoặc `server/src/services/previewProxyService.ts`):
   - Bảo vệ **chặt chẽ theo rule bảo mật của repo**:
     - Yêu cầu `X-AICli-Token` (hoặc one-time preview token/cookie scoped), chỉ cho phép `http:` / `https:`.
     - Chặn SSRF metadata IP (`169.254.169.254`, `100.100.100.200`, v.v.), giới hạn kích thước response (vd `<= 5 MB`).
   - Strip các header chặn iframe (`x-frame-options`, `content-security-policy` phần `frame-ancestors`), rewrite `<base href="...">` để CSS/JS/ảnh tải đúng.
   - Khi response là `text/html`, tự động **inject script `design-inspector.js`** (chỉ kích hoạt khi bật Design Mode).
2. **Endpoint nhận kết quả Inspect từ Chrome ngoài (tùy chọn bổ sung cho trang cần Login/Cookie):**
   - `POST /api/design-inspect/push` + `GET /api/design-inspect/latest` (cho phép Browser MCP hoặc script trên tab Chrome thật đẩy thông tin phần tử vừa chọn về AICliStudio).

#### Phase 2.2 — Inspector Overlay Script (`design-inspector.js`)
- Khi **Design Mode = ON** trong iframe:
  - Chặn hành vi điều hướng/click mặc định của thẻ `<a>`, `<button>` để click không bị nhảy trang.
  - **`mousemove`:** Vẽ khung highlight xanh `#10b981` + tooltip nhỏ hiển thị `<tag>.class · WxH px` quanh phần tử đang trỏ.
  - **`click`:** Khóa chọn phần tử đó và gửi `window.parent.postMessage({ type: 'aicli:design-picked', payload }, '*')` gồm:
    - `selector`: CSS selector ngắn gọn, duy nhất (ưu tiên `#id`, hoặc `parent > tag.class:nth-of-type(...)`).
    - `tagName`, `id`, `classList`, `textPreview` (rút gọn <= 120 ký tự).
    - `outerHTML` (cắt gọn <= 1,500 ký tự, bỏ script).
    - `rect`: `{ width, height, top, left }` + `viewport`: `{ width, height }`.
    - `computedStyles`: các thuộc tính layout/style quan trọng (`display`, `position`, `width`, `height`, `aspectRatio`, `margin`, `padding`, `fontFamily`, `fontSize`, `color`, `backgroundColor`, `borderRadius`, `gap`, `gridTemplateColumns`).

#### Phase 2.3 — Browser & Design Mode Pane trong UI (`client`)
1. **Tạo `client/src/components/DesignBrowserPane.tsx`:**
   - Tích hợp làm 1 tab mới **`Browser`** ngay trong `CodeWorkspaceDrawer.tsx` (cạnh `Files`, `Git`, `Search`) hoặc chế độ Split bên phải Terminal.
   - Thanh công cụ trên cùng:
     - Ô nhập URL (`http://localhost/...` hoặc `https://<domain>`) + nút `Go` / `Reload`.
     - Nút chọn nhanh Viewport: **Desktop (`1440px`)** | **Tablet (`768px`)** | **Mobile (`390px`)** *(khớp chuẩn responsive QA)*.
     - Nút bật/tắt **`Design Mode`** (màu `--accent: #10b981` khi bật).
   - Khung Inspector bên dưới khi đã click chọn phần tử:
     - Hiển thị preview Selector, kích thước `WxH`, các CSS styles chính, và nút **1-Click `Gửi vào Prompt`**.
2. **Kết nối vào `SmartPromptComposer.tsx`:**
   - Bấm **`Gửi vào Prompt`** sẽ chèn sẵn block ngữ cảnh chuẩn vào ô nhập prompt của tab hiện tại:
     ```markdown
     [Design Inspect @ 390px | http://localhost/...]
     - Selector: `.product-card .btn-buy`
     - Size: 164x38px | Font: 14px | Color: #ffffff | Bg: #10b981
     - HTML: `<button class="btn-buy">Mua ngay</button>`
     Yêu cầu: ...
     ```

#### Phase 2.4 — Kiểm thử & Nghiệm thu
- Unit test cho `previewProxyService.ts`: chặn SSRF, strip `X-Frame-Options`, inject `<base>` & inspector script an toàn.
- Test thực tế trên 1 trang trong `D:\RBWStack\www\website\fix_web` qua 3 viewport (`1440px`, `768px`, `390px`), bấm chọn phần tử và gửi vào `SmartPromptComposer`.
- Chạy `npm run build` và `npm test` đảm bảo 100% PASS.
