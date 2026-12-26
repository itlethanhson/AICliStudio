# Kiến trúc & Nguyên tắc Cốt lõi khi Xây dựng Giao diện TUI cho AI CLI

Tài liệu này tổng hợp các tiêu chuẩn kỹ thuật, luồng dữ liệu và cơ chế điều phối cần thiết khi xây dựng giao diện dòng lệnh tương tác (Terminal User Interface - TUI) hoặc ứng dụng bọc ngoài (Wrapper) cho các công cụ như **Claude Code**, **Codex CLI**, và **Antigravity IDE**.

---

## 1. Quản lý Luồng Dữ liệu Bất đồng bộ & Chống Giật Lag (PTY & Streaming)

Các AI CLI hiện đại yêu cầu môi trường terminal thực thụ (`isatty() == true`) để kích hoạt màu sắc và giao diện tương tác, đồng thời stream lượng lớn token liên tục.

* **Cấp phát Pseudo-Terminal (PTY):** Sử dụng `node-pty` (Node.js/TypeScript) hoặc `creack/pty` (Go) thay vì `child_process.spawn` thông thường. Luôn khai báo biến môi trường `TERM=xterm-256color`, `FORCE_COLOR=3`, và `CI=false`.
* **Đồng bộ kích thước cửa sổ (`SIGWINCH`):** Lắng nghe sự kiện `resize` của terminal bên ngoài và gọi `ptyProcess.resize(cols, rows)` ngay lập tức để CLI con tính toán lại việc ngắt dòng và vẽ bảng/diff chính xác.
* **Gom gói theo khung hình (Frame-based Buffering ~60fps):** Tuyệt đối không cập nhật UI state mỗi khi nhận được vài byte từ PTY. Hãy gom dữ liệu vào bộ đệm (Ring Buffer) và xả ra giao diện theo chu kỳ cố định **16ms – 33ms**.
* **Hỗ trợ Synchronized Output (DEC Mode 2026):** Tạm hoãn render khi nhận chuỗi `\x1b[?2026h` cho đến khi gặp chuỗi đóng `\x1b[?2026l` (kèm timeout an toàn 50ms) để loại bỏ hiện tượng nhấp nháy/xé hình.
* **Xử lý mã ANSI & Giả lập màn hình:**
  * *Chế độ Log sạch:* Giữ lại mã màu SGR (`\x1b\[[0-9;]*m`), loại bỏ mã điều khiển con trỏ/xóa màn hình và xử lý ký tự `\r` (ghi đè dòng spinner).
  * *Chế độ TUI phức tạp:* Nhúng `@xterm/headless` chạy ngầm để tính toán lưới ký tự ảo (Virtual Buffer) trong RAM, sau đó render vùng nhìn thấy (Windowed Rendering) ra UI.

---

## 2. Trải nghiệm Bàn phím Tối thượng (Keyboard-First UX)

Lập trình viên sử dụng CLI vì tốc độ thao tác không cần rời tay khỏi bàn phím.

* **Non-blocking UI:** Luồng nhập liệu của người dùng phải tách biệt hoàn toàn với luồng stream output. Người dùng luôn có thể cuộn trang, gõ lệnh tiếp theo, hoặc bấm `Ctrl+C` / `Esc` để ngắt (Abort) ngay lập tức.
* **Phím tắt tiêu chuẩn & Định tuyến phím (Input Router):** Phân tách rõ tổ hợp phím của Wrapper (ví dụ `Ctrl+O` mở menu quản lý agent, `Shift+Tab` đổi mode) với các phím chuyển tiếp thẳng vào PTY (`Ctrl+C`, `Ctrl+D`, `Ctrl+R`, phím mũi tên, điều hướng Vim/Emacs).
* **Nhập liệu đa dòng (Multi-line Input):** Hỗ trợ `Shift+Enter` hoặc `Alt+Enter` để xuống dòng khi dán đoạn code/log dài mà không bị gửi nhầm lệnh, kèm tùy chọn mở nhanh trình soạn thảo hệ thống qua `$EDITOR`.
* **Gợi ý thông minh (Autocomplete):** Hỗ trợ menu thả xuống lọc theo từ khóa ngay tại con trỏ khi gõ `@` (tìm file trong project) hoặc `/` (gọi slash commands như `/clear`, `/compact`, `/handoff`, `/undo`).

---

## 3. Hiển thị Trực quan & Quản lý Ngữ cảnh (Rendering & Context Awareness)

Tránh biến màn hình terminal hẹp thành một "bức tường chữ" (wall of text) gây quá tải thông tin.

* **Tách bạch trạng thái thực thi:** Hiển thị rõ ràng 3 pha của Agent: *Đang suy nghĩ (Thinking)* $\rightarrow$ *Đang gọi công cụ (Tool Calls: đọc file, chạy bash)* $\rightarrow$ *Đang sinh phản hồi*.
* **Hiển thị Diff trực quan:** Dùng định dạng Unified Diff với màu xanh/đỏ rõ ràng và số dòng chính xác thay vì in toàn bộ nội dung file.
* **Thu gọn khối dữ liệu nhiễu (Collapsible Blocks):** Tự động thu gọn quá trình suy luận dài hoặc log chạy test khổng lồ (chỉ hiện 3–5 dòng cuối) kèm phím tắt mở rộng khi cần.
* **Thanh trạng thái (Status Bar) tinh gọn:** Luôn hiển thị ở cạnh dưới màn hình các chỉ số: Model đang dùng, nhánh Git hiện tại, lượng token đã tiêu thụ / giới hạn tối đa (`%`), và chi phí ước tính. Cung cấp lệnh `/compact` để nén ngữ cảnh khi bộ nhớ gần đầy.

---

## 4. Cơ chế An toàn & Khả năng Hoàn tác (Permission Gate & Shadow Git)

Đảm bảo AI có thể tự động hóa cao nhưng không gây hỏng mã nguồn hoặc thực thi lệnh nguy hiểm.

### Phân tầng rủi ro lệnh (3-Tier Permission System)
1. **Tầng 1 — Auto-Approve:** Thao tác chỉ đọc (`read_file`, `grep`, `git status`, `git diff`) $\rightarrow$ Chạy ngầm không cần hỏi.
2. **Tầng 2 — Session-Scoped Prompt:** Thao tác sửa code hoặc chạy test cục bộ (`write_file`, `edit_file`, `npm test`) $\rightarrow$ Hỏi xác nhận với tùy chọn `[y]` Đồng ý 1 lần, `[a]` Luôn cho phép trong phiên, `[n]` Từ chối, `[e]` Từ chối kèm lời nhắc sửa hướng cho AI.
3. **Tầng 3 — Strict Gate / Deny:** Lệnh phá hủy hoặc đụng chạm hệ thống/bảo mật (`rm -rf`, `git push --force`, `curl | bash`, sửa `.env`, SSH keys) $\rightarrow$ Chặn cứng hoặc bắt buộc xác nhận từng lần.
* *Lưu ý:* Luôn phân tách chuỗi lệnh bash bằng AST/Tokenizer (`shell-quote` / `shlex`) để kiểm tra từng lệnh con nối qua `&&`, `|`, `;` và chuẩn hóa đường dẫn (`path.resolve`) nhằm ngăn chặn thoát khỏi thư mục dự án.

### Kiến trúc Shadow Git Checkpoint (`/undo`)
* Không dùng `git stash` hay `git commit` trực tiếp lên repo thật của người dùng.
* Tạo một kho Git ẩn độc lập tại `~/.my-cli/checkpoints/<project-hash>/.git` và trỏ biến môi trường `GIT_WORK_TREE` về thư mục dự án.
* **Pre-Turn Hook:** Trước mỗi lượt AI sửa file, tự động chạy `git add -A && git commit` vào Shadow Repo.
* **Khôi phục (`/undo`):** Chạy `git checkout HEAD~1 -- . && git clean -fd && git reset --hard HEAD~1` trên Shadow Repo để đưa mã nguồn về nguyên trạng trong 1 giây, đồng thời chèn thông báo hệ thống vào lịch sử chat để AI biết code vừa bị hoàn tác.

---

## 5. Đồng bộ Ngữ cảnh & Điều phối Đa Agent (Shared Context & Orchestration)

Giúp Antigravity IDE, Claude CLI và Codex CLI hiểu chung một bộ quy tắc và kế thừa tiến độ của nhau.

* **Single Source of Truth & Symlink:**
  * Lưu quy tắc chung vào `.agents/rules.md` và tạo symlink trỏ từ `CLAUDE.md` (Claude CLI) và `AGENTS.md` (Codex CLI) về file này.
  * Lưu các slash commands dùng chung (như `/handoff` và `/resume`) tại `.agents/commands/` và symlink sang `.claude/commands/` cùng `.codex/prompts/`.
* **Giao thức Bàn giao Ngữ cảnh (Context Handoff):** Sử dụng file `.agents/context_handoff.md` để ép Agent hiện tại xuất biên bản (mục tiêu, file đã sửa, quyết định kỹ thuật, bước tiếp theo) trước khi chuyển giao sang CLI khác.
* **Điều phối Sub-agent tập trung (Master Supervisor):**
  * Giao tiếp với sub-agent qua định dạng có cấu trúc (`--output-format stream-json`) để giám sát từng tool call và quản lý vòng đời qua **Agent Registry** (`agent_id`, `PID`, trạng thái, token).
  * **Cô lập song song bằng `git worktree`:** Khi cho nhiều sub-agent (ví dụ 1 Claude + 1 Codex) cùng sửa code một lúc, cấp cho mỗi worker một `git worktree` riêng biệt để tránh xung đột ghi đè file, chỉ `git merge` sau khi kiểm thử thành công.

---

## 6. Gợi ý Stack Công nghệ Triển khai

| Hệ sinh thái | Thư viện TUI lõi | Quản lý PTY & Terminal | Phù hợp với |
| :--- | :--- | :--- | :--- |
| **TypeScript / Node.js** | **Ink** (React for CLI) | `node-pty` + `@xterm/headless` | Dự án cần hệ sinh thái JS/TS phong phú, dễ tái sử dụng logic với web/MCP. |
| **Go** | **Bubble Tea** + **Lip Gloss** | `creack/pty` | Dự án ưu tiên hiệu năng cực cao, đóng gói 1 file binary duy nhất, không phụ thuộc runtime. |
| **Python** | **Textual** | `ptyprocess` / `pyte` | Dự án tích hợp sâu trực tiếp với các thư viện AI/LLM Python. |