# Context Handoff — AICliStudio

> **Cập nhật:** 2026-12-07 14:20 | **Trạng thái:** Đã build (`shared`, `server`, `client` PASS) & pass **18/18 test files (58/58 tests)**.

## 1. Mục tiêu phiên vừa thực hiện
1. **Khắc phục gõ tiếng Việt & tối ưu Composer (`ptyInputWriter.ts`, `TerminalView.tsx`, `SmartPromptComposer.tsx`, `envBuilder.ts`):**
   - Dùng `StringDecoder('utf8')` ở server + cắt chunk theo ranh giới UTF-8 ở client, tách nhịp `15ms` giữa `Backspace` (`\x7f`/`\b`) và non-ASCII riêng cho `claude`, thêm `LC_ALL='en_US.UTF-8'`.
   - Đổi `Enter` gửi prompt (`Shift+Enter` xuống dòng, có `!isComposing` guard cho `Enter` và `detectMentions`), thêm `Alt+I` / `Ctrl+.` nhảy nhanh từ Terminal xuống Composer.
   - Nâng cấp popover **Mẫu lệnh & Slash**: bổ sung lệnh `/` cho Codex/Claude/Agy, thêm 5 mẫu prompt thực chiến, thêm tab **Lệnh Git** chia 2 quy trình (Đẩy lần đầu B1→B5 & Cập nhật hằng ngày B1→B4), sửa lưu thứ tự kéo thả mẫu prompt (`localStorage` + `/api/snippets/reorder`).
   - Thêm **Side Inspector** cố định bên phải mép ngoài popover và chế độ **Chạy Shell Git trực tiếp (0 token AI)** qua `POST /api/sessions/:id/git/exec` với panel kết quả tùy chỉnh chiều rộng (`360/480/620` hoặc kéo mép phải).
2. **Checkpoint Timeline (`/timeline`) (`shadowGitService.ts`, `CheckpointTimelineModal.tsx`):**
   - Xem danh sách mốc Shadow Git, tạo checkpoint có nhãn, xem diff tô màu (`+`/`-`/`@@`), khôi phục 2 bước về bất kỳ mốc nào bằng `git read-tree --reset -u` + `git clean -fd` (giữ nguyên toàn bộ lịch sử mốc mới hơn).
3. **Git Manager (`gitManagerService.ts`, `GitManagerModal.tsx`):**
   - 3 tab: **Tài khoản & Remote** (`user.name`/`user.email` Global & Local, `origin` URL + `ls-remote`, `git init` + `.gitignore` mẫu Node/PHP/Python), **Nhánh** (tạo/chuyển/merge/push/xóa), **Dự án Git** (`recentWorkspaces` status, Clone từ URL, gợi ý `gh repo list`, và **Tạo Repo mới trên GitHub** qua `gh repo create` với `resolveGhBinary()` tự tìm `E:\REPO_GITHUB\GithubCli\gh.exe`).
4. **Sửa lỗi `AGY_CONVERSATION_NOT_FOUND` & nháy CMD lúc khởi động (`cliSettingsService.ts`, `index.ts`):**
   - `buildBrainHandoffFallback()` đọc `USER_INPUT` / `PLANNER_RESPONSE` trong `transcript.jsonl` + `*.md` + `.pb` khi `agy` CLI báo `trajectory not found` đối với conversation từ Antigravity Desktop/IDE (đã kiểm chứng thực tế khi chuyển conversation sang Codex/Claude).
   - Dùng `rundll32.exe` (`url.dll,FileProtocolHandler`) thay `cmd.exe /c start` và đặt `windowsHide: true` cho toàn bộ lệnh `execFile` chạy ngầm (`cliSettingsService.ts`, `routes.ts`, `ideService.ts`, `shadowGitService.ts`, CLI adapters, `windowsSpawn.ts`).
5. **Context Modal & Rules (`SharedContextModal.tsx`, `.agents/rules.md`):**
   - Thêm nút **Chọn phiên `0.0 KB`** trong tab **Lịch sử Phiên**; tạo file quy tắc chung `.agents/rules.md`.

## 2. Các file đã tạo / chỉnh sửa trong phiên
- **Server:** `server/src/index.ts`, `server/src/pty/ptyInputWriter.ts` (mới), `server/src/pty/PtySessionManager.ts`, `server/src/pty/windowsSpawn.ts`, `server/src/adapters/{envBuilder,AgyAdapter,ClaudeAdapter,CodexAdapter}.ts`, `server/src/services/{cliSettingsService,gitExecService,gitManagerService,shadowGitService,ideService,snippetService}.ts`, `server/src/http/routes.ts`.
- **Client:** `client/src/components/{GitManagerModal,CheckpointTimelineModal,SmartPromptComposer,SharedContextModal}.tsx`, `client/src/terminal/TerminalView.tsx`, `client/src/{App,api}.ts*`, `client/src/index.css`.
- **Tests & Docs:** `tests/unit/{ptyInputWriter,gitExecService,gitManagerService,shadowGit,handoffErrorClassification}.test.ts`, `AGENTS.md`, `.agents/rules.md`, `.agents/context_handoff.md`.

## 3. Việc cần làm tiếp theo (Next Steps)
- [ ] Commit & push toàn bộ thay đổi mới nhất lên GitHub (`https://github.com/itlethanhson/AICliStudio`).
- [ ] **Telegram Bridge Toggle** trên Status Bar (mục cuối còn lại trong `PLAN.md` Mục 11.2).
