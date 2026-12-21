# Danh Sách Tính Năng Tham Khảo Từ Orca (`stablyai/orca`)

> **Ngày lưu:** 2026-12-21  
> **Nguồn:** `https://github.com/stablyai/orca/blob/main/README.md` (MIT License, TypeScript)

---

## 1. Tính Năng Nổi Bật Cho Lập Trình & Sửa Web

- **Chat ↔ Terminal chuyển đổi qua lại:**
  - Chạy agent ở giao diện Chat UI hoặc Terminal thô (raw CLI) và chuyển qua lại trên cùng một phiên mà không mất ngữ cảnh.
  - *Gợi ý cho AICliStudio:* Nâng cấp chuyển đổi mượt giữa chế độ `Terminal` và `Structured` kèm giữ nguyên lịch sử hội thoại.
- **Review AI Output (Annotate AI Diff):**
  - Xem diff code AI vừa sửa, ghi chú/comment trực tiếp vào từng dòng thay đổi rồi gửi phản hồi tập trung lại cho agent sửa tiếp.
  - *Gợi ý cho AICliStudio:* Bổ sung tính năng comment từng dòng trên `Monaco Diff` trong `CodeWorkspaceDrawer` và nút gửi thẳng comment vào `SmartPromptComposer`.
- **Design Mode (Inspect phần tử từ Browser):**
  - Click trực tiếp vào bất kỳ phần tử nào trên trình duyệt tích hợp để copy HTML, CSS styles và selector rồi dán thẳng vào prompt của agent.
  - *Gợi ý cho AICliStudio:* Rất phù hợp với luồng sửa giao diện (`fix_web`) khi kết hợp với Browser MCP / DevTools.
- **Parallel Git Worktrees:**
  - Tách nhanh từng task sang một Git worktree độc lập để nhiều agent chạy song song trên cùng repo mà không xung đột file.
  - *Gợi ý cho AICliStudio:* Thêm tùy chọn tạo/chọn Git worktree khi mở tab mới hoặc trong `GitManagerModal`.
- **Split Anything:**
  - Chia màn hình linh hoạt đặt **Agent + Terminal + Browser + Diff** cạnh nhau theo từng tác vụ.

---

## 2. Tự Động Hóa, Orchestration & Điều Khiển Từ Xa

- **Orchestrate Agents:**
  - Một coordinator agent tự chia task lớn cho nhiều worker agent chạy ở workspace riêng rồi tổng hợp kết quả trả về.
- **Orca Bots & Schedules/Triggers:**
  - Giao việc từ Slack / Linear / GitHub; chạy bot theo lịch (vd: mỗi sáng ngày làm việc) hoặc trigger khi PR mở / CI fail / webhook.
  - **Bot Memory in Markdown:** Lưu trạng thái và trí nhớ bot bằng file Markdown (`SOUL.md`, `MEMORY.md`) để con người dễ đọc và chỉnh sửa.
- **Run Anywhere (SSH / Remote Server / Cloud VM) + Mobile App (iOS/Android):**
  - Agent chạy liên tục trên remote server / SSH / cloud VM kể cả khi laptop sleep.
  - App điện thoại nhận thông báo push khi agent cần hỏi ý kiến và trả lời trực tiếp từ điện thoại.
- **Các tiện ích đi kèm đáng chú ý:**
  - **GitHub & Linear Native:** Xem issue/task ngay trong app và tạo workspace cho từng task.
  - **Usage & Accounts:** Theo dõi hạn mức sử dụng của từng agent/tài khoản, thời gian reset, và chuyển tài khoản nhanh không cần logout.
  - **Mobile Emulator:** Mở iOS Simulator / Android Emulator cạnh agent để agent tự chạm, nhập liệu và kiểm tra kết quả.
  - **Dictation:** Nhập liệu bằng giọng nói bằng phím tắt thẳng vào ô prompt hoặc terminal.
  - **Computer Use:** Điều khiển giao diện desktop khi không có CLI hoặc API.
  - **Plugins:** Cài theme, editor, ngôn ngữ, panel từ catalog chỉ với 1 click.
