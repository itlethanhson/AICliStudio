# Biên Bản Bàn Giao — AICliStudio

> **Cập nhật:** 2026-12-28

### Enter gửi ngay, prompt dài vào Codex · 28/12/2026
- File: `shared/src/enterDelay.ts` (mới), `terminalSend.ts`, `TerminalView.tsx`, `SmartPromptComposer.tsx`, `shadowGitService.ts` (`sentWaitMs`), `routes.ts`, `telegramBridgeService.ts`, `gitScheduleService.ts` (`dueOnly`), `App.tsx`, `CliUsagePanel.tsx`.
- Đã chạy `terminalSend.ts` với Codex 0.180.0 và Claude thật, API giả cục bộ: 40/40 prompt từ 60 tới 9.000 ký tự được gửi. Từ Enter tới request: Claude khoảng 0,08 giây, Codex 0,3 giây (prompt ngắn) tới 3 giây (9.000 ký tự). Chưa thử trong app với tài khoản thật, chưa thử Agy thật và Telegram với Codex thật.
- Khi nâng Codex, đo lại `enterDelay.ts`. Khi thử Codex với `CODEX_HOME` tạm, nó để lại tiến trình nền `app-server` phải tự dừng.

### Mở tiếp phiên chat Claude và Codex · 28/12/2026
- File: `App.tsx` (`rememberChat`, `renderSavedChatSelect`, `refreshSavedChats`), `workspaceTabs.ts` (`chatIdOf`, `withChatId`), `CodexAdapter.ts`, `sessionInsightsService.ts` (`locateChat`, `listCodexConversations`), `sessionTranscripts.ts` (`startedAt`), `routes.ts`.
- Test: `codexAdapter.test.ts`, `sessionInsights.test.ts`, `workspaceTabs.test.ts`, `session.spec.ts` (Codex giả). Đã đối chiếu phần nhận diện với phiên Claude và Codex thật. Chưa bấm Restart với Codex, Claude thật trong app.

### Checkpoint kẹt `index.lock` ở dự án lớn · 28/12/2026
- File: `shadowGitService.ts` (`resolveGit`, `removeLock`, `stageAll`, `createCheckpoint`, `checkpointLimits`), `routes.ts` (503 kèm `CHECKPOINT_PENDING`/`CHECKPOINT_TOO_LARGE`), `SmartPromptComposer.tsx` (`skipCheckpoint`).
- Test: `shadowGit.test.ts` nhóm `slow scans and leftover locks`. Chưa thử nút `Tắt lưu mốc` trên trình duyệt với Codex thật.

### Gửi prompt nhanh hơn · 28/12/2026
- File: `shadowGitService.ts` (`readShadowHead`, `createCheckpointUnlocked`, `prepareCheckpoint`), `routes.ts` (`/checkpoints/prepare`), `api.ts`, `SmartPromptComposer.tsx`. Telegram dùng chung nên cũng nhanh hơn.
- Test: `shadowGit.test.ts` (quét trước không tạo mốc, sửa sau khi quét vẫn được lưu, undo vẫn đúng). Không chạy hai nửa `npm test` cùng lúc: test Git dễ quá 5 giây.

### Báo ngữ cảnh phiên đang chạy · 28/12/2026
- File: `client/src/components/LiveContextPill.tsx` (mới), `SessionInsightsModal.tsx` (`initialSession`, `reveal`), `App.tsx`, `api.ts`, `routes.ts` (`/api/sessions/:id/context`), `PtySessionManager.ts` (`origin()`), `sessionInsightsService.ts` (`getLiveContext`), `sessionTranscripts.ts` (`readLastContext`, `written`), `sessionAdvice.ts`.
- Test: `sessionInsights.test.ts`, `insights.spec.ts` (API ngữ cảnh được giả lập vì CLI giả không ghi log). Đã đối chiếu với log và PID thật của Claude, log thật của Agy. Chưa mở Claude, Codex hay Agy thật từ trong app để xem nhãn.

### Thống kê phiên chat và tiết kiệm token · 27/12/2026
- File mới: `shared/src/sessionInsights.ts`, `server/src/services/{sessionTranscripts,sessionInsightsService,sessionAdvice}.ts`, `client/src/components/SessionInsightsModal.tsx`. Sửa: `routes.ts` (`/api/insights/*`), `persistentContextService.ts` (che thêm token GitHub, Figma, GitLab, Slack, npm và header), `App.tsx`, `api.ts`, `index.css`.
- Đã sửa kèm: nội dung chèn vào ô nhập bị lặp sang tab khác khi đổi tab (`SmartPromptComposer.tsx`).
- Test: `sessionInsights.test.ts`, `insights.spec.ts`. Đã đọc log thật của ba CLI. Giới hạn: file sửa bằng lệnh shell không nằm trong danh sách file đã sửa, CLI tùy chỉnh chưa có log để đọc.

### Lệnh Git tạo sẵn · 27/12/2026
- File: `gitExecService.ts` (`runCommands`, `describeConflict`, `discardsChanges`, `hint`), `shadowGitService.ts` (`backupBeforeOverwrite`), `gitManagerService.ts`, `telegramBridgeService.ts`, `api.ts`, `SmartPromptComposer.tsx`, `index.css` (`.git-side-panel-hint`).
- Đã sửa: `git rebase --continue` treo 45 giây, pull báo thành công khi còn conflict, `git restore .` và các lệnh hủy không sao lưu.
- Đã thêm: tab `Gộp nhánh`, gợi ý bước tiếp theo khi push bị từ chối, nhánh chưa có trên remote, còn conflict hoặc quên điền `<...>`.
- Test: `gitPresets.test.ts` chạy trên repo và remote tạm. Chưa thử với GitHub thật.

### Telegram Remote · 27/12/2026
- File: `telegramBridgeService.ts`, `telegramFormat.ts` (mới), `HeadlessScreenBuffer.ts` (`recentText`, `bracketedPaste`), `claudeUsageService.ts` (`getClaudeAccount`), `shared/src/terminalActivity.ts` (chuyển từ client), `routes.ts`, `api.ts`, `TelegramBridgeModal.tsx` (`notifyOnTurnDone`).
- Đã sửa: tin cũ chạy khi bật lại, nút mở nhầm dự án, nút tác động nhầm tab, bot dừng hẳn khi mất mạng lúc khởi động, log và câu trả lời bị vỡ chữ, text và Enter gửi liền nhau, thiếu checkpoint, báo xin quyền lặp lại.
- Đã thêm: `/quota` cho ba CLI, báo khi xong lượt, `/stop`, gửi thẳng lệnh của CLI.
- Test: `telegramBridgeService.test.ts`, `telegramFormat.test.ts`. Đã chạy server thật với Telegram giả và CLI giả. Chưa thử bot thật, menu Codex và Claude thật.
- Cần khởi động lại server để nạp bản mới. Chưa làm: `/new` với model và effort, `/resume`, nhận ảnh và file.

### Tài khoản Claude và Codex đã dùng · 27/12/2026
- File: `server/src/services/cliAccountHistory.ts`, `claudeUsageService.ts` (`storedQuota`), `codexUsageService.ts`, `server/scripts/claude-statusline.mjs` (`others`), `CliUsagePanel.tsx` (`SavedAccounts`). API: `accounts` trong `/usage`, `DELETE /api/cli/{claude,codex}/accounts/:id`.
- Test: `cliAccountHistory.test.ts`, `claudeUsage.test.ts`, `account.spec.ts`. Đã đọc tài khoản thật của cả hai CLI vào thư mục tạm. Chưa thử đổi giữa hai tài khoản thật.

### Khôi phục tab lúc mở trang · 27/12/2026
- Trước đây tab, CLI hoặc workspace chọn khi `GET /api/cli/status` chưa trả về bị `setTabs(restored.tabs)` ghi đè. Đã sửa trong `App.tsx` (`tabsRestored`).
- Test: ca E2E `choices made while the CLI check is still running are kept`. Bỏ `untilRestored()` khỏi `fixtures/test.ts` vì không cần nữa.

### Nút trả lời menu quyền · 27/12/2026
- File: `server/src/pty/ptyInputWriter.ts` (`ESC_PACE_MS`), `client/src/terminal/{TerminalView.tsx,terminalSend.ts}` (`onResize`, `moveAnswer`).
- Test: `ptyInputWriter.test.ts`, `terminalSend.test.ts`, ca E2E `menu buttons keep working once the terminal is full` (lỗi trên bản cũ, đạt trên bản mới). Chưa thử với Codex và Claude thật.

### Đăng nhập, đăng xuất Claude và Codex · 27/12/2026
- API: `GET/POST/DELETE /api/cli/{claude,codex}/login`, `POST /api/cli/claude/login/code`, `POST /api/cli/{claude,codex}/logout`. Client hỏi trạng thái mỗi 1,5 giây; lượt đăng nhập vẫn chạy khi đóng bảng, tự hủy sau 10 phút.
- Test: `tests/unit/cliAuth.test.ts` (CLI giả; `claude.exe` giả là chính Node chạy file `auth` trong HOME tạm), `tests/e2e/account.spec.ts` (chặn API).
- Đã thử với CLI thật trên cấu hình tạm: Claude 2.1.358 (lấy URL, mã sai, đăng xuất), Codex 0.180.0 (lấy URL, hủy, đăng xuất, trả cổng 1455). Chưa thử trọn lượt đăng nhập thành công bằng tài khoản thật.
- Chưa có: đăng nhập Claude Console, SSO, Codex device code.

### Mở lại phiên Claude · 27/12/2026
- Trước đây ô chọn phiên chỉ đọc Agy và server bỏ qua `conversationId` của Claude. Đã thêm `claudeConversationService.ts`, `GET /api/cli/claude/conversations`, `--resume` trong `ClaudeAdapter`, `renderClaudeConversationSelect()` trong `App.tsx`.
- Danh sách bỏ phiên trống và phiên `claude -p` (`entrypoint` bắt đầu bằng `sdk`). Tên lấy theo thứ tự: tự đặt, AI đặt, câu hỏi đầu tiên.
- Test: `claudeConversations.test.ts`, `claudeAdapter.test.ts`, `workspaceTabs.test.ts` và một ca E2E chặn `POST /api/sessions` để không chạy Claude thật.
- Chưa làm: Codex (`CodexAdapter` khai báo `supportsResume` nhưng không truyền tham số resume), đổi tên và xóa phiên Claude.

### Tên model Claude · 27/12/2026
- Menu Model và thanh dưới hiện tên kèm phiên bản. Nới bề rộng ô Model trong Composer (trước đây cắt ở 100 px). Test ở `tests/unit/claudeModels.test.ts`.
- Menu model Claude có thêm menu con Effort. Đổi effort trong menu model giờ áp dụng ngay cho phiên đang chạy (Claude, Codex, Agy).

### Bỏ giới hạn 4 tab · 27/12/2026
- Gỡ trần 4 PTY (`PtySessionManager`, `index.ts`), trần 8 WS (`WsGateway`, `config.ts`) và nhánh 409 trong `routes.ts`. Khóa `maxConcurrentWs` cũ trong `config.json` không còn tác dụng.
- `TerminalView.tsx`: tối đa 12 terminal WebGL, phần còn lại dùng canvas. `App.tsx`/`index.css`: cuộn tới tab đang chọn, `+ Tab` dính bên phải. `telegramBridgeService.ts`: `/tabs` hiện tối đa 30 phiên.
- Ca E2E mở 10 tab chạy cùng lúc thay cho ca từ chối tab thứ 5.

### Gói F · Đo độ bền · 27/12/2026
- `tests/stability/soak.ts`: chế độ `soak` (4 PTY in liên tục, Ctrl+C mỗi 10 giây, mỗi phút ghi RSS/CPU server, CLI giả, TCP, replay của 1 PTY xoay vòng) và `cycle` (50 lượt mở/gửi/đóng, chụp sau mỗi 10 lượt, +5 giây và +70 giây). `tests/stability/package.json` đặt `type: module` cho `tsx`.
- `fake-cli.mjs` thêm `/stream` (`FAKE_CLI_STREAM_LPS`). `studio.ts` thêm `pid` và tham số `fakeCliEnv` (env PTY đi qua `buildWhitelistedPtyEnv`, phải truyền qua `custom_clis.json`).
- Kết quả: build/192 unit/14 e2e đạt; p95 Ctrl+C 16 ms; 50 lượt về 0 process, 0 phiên, 0 WS (phiên thoát giữ 60 giây rồi dọn); RSS 2,49× phút 2, dừng ở khoảng 448 MB khi đầy scrollback. Chi tiết `docs/STABILITY_REPORT.md`.
- Bẫy khi đo: Windows dùng lại PID nên phải đối chiếu `CommandLine`; bộ hẹn giờ 15,6 ms làm tốc độ stream thực thấp hơn tham số.
- Alt+Q (điều tra, chưa sửa): hoạt động với Agy thật khi terminal có focus. Không chạy khi bộ gõ báo `key = 'Process'`, khi focus ở ô chat, và thanh xanh không hiện lại nếu chọn đúng vùng cũ (xterm chỉ báo khi vùng chọn đổi). Đề xuất dùng `ev.code === 'KeyQ'`, bắt Alt+Q ở cấp trang cho tab đang hiện và đọc lại vùng chọn khi nhả chuột.

### Gói E · Playwright · 26/12/2026
- Thêm `@playwright/test`, `playwright.config.ts`, script `test:e2e`. Fixture `tests/e2e/fixtures/studio.ts` dựng server từ bản build với HOME tạm, cổng ngẫu nhiên và CLI tùy chỉnh `fake-cli.mjs`; `test.ts` ghi log CLI giả khi test lỗi.
- Ca test: 4 tab giữ workspace và tunnel, tab thứ 5 bị từ chối, Split View, F5 giữ PID và kích thước, đóng tab; prompt dài có dấu, hàng đợi, menu quyền, đính kèm, bản nháp sau F5, đổi tab khi gửi, chiếm quyền hai cửa sổ, mất kết nối; Monaco tải theo nhu cầu, lưu file, diff.
- Phát hiện UX: tab thứ 5 bị từ chối không hiện thông báo vì banner-stack trong `App.tsx` đang bị khóa.

### Gói D bổ sung · 26/12/2026
- Sửa đồng hồ kẹt ở Chưa rõ. Browser MCP mô phỏng Agy đã xác nhận cả hai nhánh Sẵn sàng và Đã xong. Build đạt, 192/192 test với 3 worker.
- Thanh công cụ mỗi TUI có Đầu và Cuối. Dùng lịch sử xterm của từng khung. Riêng màn hình alternate của Agy dùng Ctrl+Home và Ctrl+End.
- Trạng thái, thời gian từng tab và hàng đợi dùng chung `TerminalActivity`. Khi chưa nhận diện được màn hình sẵn sàng, hàng đợi giữ nguyên. Composer chặn prompt khi có menu xác nhận. F5 phục hồi nháp và đường dẫn tệp theo phiên, không phục hồi hàng đợi.
- Browser MCP với PTY mô phỏng xác nhận nút Cuối báo đúng 13 dòng, Split View, zoom CSS 125%, F5, chặn Enter khi cần xác nhận và tự gửi một lần sau khi CLI sẵn sàng. Đã đóng môi trường thử. Server người dùng chưa khởi động lại.
- Telegram chặn chuyển nhầm phiên khi mã cũ hết hiệu lực. Còn kiểm tra menu trên Agy đăng nhập thật và bot thật. Build đạt. Hai ca Shadow Git vượt 5 giây khi chạy đồng thời. Chạy lại toàn bộ với 3 worker đạt 191/191, giữ timeout gốc.

### Khắc phục cuộn sau chuyển tab · 25/12/2026
- `terminalScroll.ts` đồng bộ chiều cao vùng cuộn xterm sau khi tab hiện lại và xử lý lần cuộn đầu ở zoom phân số. Bản giao diện mới đã được tải trên Chrome qua Browser MCP, 4 phiên CLI kết nối lại, 2 tab Agy cuộn lên và về đúng cuối. Không khởi động lại server. Build và 183/183 kiểm thử đạt.

### Cuộn Agy · 25/12/2026
- Agy 1.6.4 chạy trong hồ sơ tạm dùng buffer thường ở màn hình đăng nhập sau khi nhận tùy chọn inline. Chưa thử hội thoại Agy đăng nhập thật. Edge với 220 dòng mô phỏng cuộn về 3.120/3.120 px kể cả khi có mouse tracking. Đã kiểm tra Page Up, Page Down và Ctrl+End trong buffer alternate. Khi cửa sổ quá thấp, cột cuộn được để giữ đủ 5 hàng.
- Build đạt, 181/181 test đạt trong 40 tệp. Tải lại trang cho nút Cuối. Khởi động lại server sau khi lưu công việc rồi mở phiên Agy mới để áp dụng chế độ inline.

### Gói D · 25/12/2026
- Terminal, Structured và Telegram dùng chung `shared/src/permissionMenu.ts`. Nút bot cũ hết hiệu lực. Trả lời đúng tin xin quyền để dùng bàn phím Telegram. Lựa chọn chưa rõ cần kiểm tra trong TUI.
- Đã sửa khung hình hẹp khi chuyển tab và thoát Split View. Xem `PLAN.md` §12.10 để biết số đo và thư mục ảnh thử. Build và 178/178 test đạt. Telegram dùng dữ liệu mô phỏng. Còn thử Agy đăng nhập thật, sau đó tiếp tục gói E (§12.11).
- Chưa dừng phiên người dùng. Khởi động lại server sau khi lưu công việc để nạp backend Telegram mới, rồi tải lại giao diện.

### Thanh nhanh TUI
- Đã tái hiện lỗi gửi liền `y\r` trên Codex 0.180.0. Trong chat Codex/Claude, các nút mặc định tách Enter 350 ms. Menu đánh số nhận một phím theo màn hình hiện tại. Kiểm tra menu thật với API cục bộ trên Codex và Claude 2.1.358. Edge đã kiểm tra dữ liệu WebSocket và nút chỉnh bản nháp cho cả ba CLI với phiên mô phỏng. Chưa xác minh menu Agy đăng nhập thật.
- Build đạt. 39 tệp và 167 kiểm thử đạt khi chạy riêng với 3 worker và timeout 20 giây sau khi các test Git bị lỗi khi chạy song song với build.

## Khôi phục chiều rộng tab TUI — 25/12/2026

- Khi vùng xterm bị ẩn hoặc chưa đo được font, `TerminalView.tsx` và `terminalDimensions.ts` dùng kích thước trong `ready` trước khi nhận nội dung cũ. Không gửi resize ngược từ tab ẩn.
- Edge với hai PTY Node tạm, dòng 173 ký tự từng bị chia 80 + 80 + 13, sau sửa giữ nguyên một hàng khi F5 và chuyển qua lại 10 lượt. Split View 109 cột mỗi bên, mở lại từng tab đạt 225 cột. Build đạt và Vitest 160/160 trong 39 file. Tải lại trang để nhận client mới.

## Dán prompt ngay khi nhấn Enter — 25/12/2026

- `terminalSend.ts` dán ngay và lưu checkpoint trong khoảng chờ Enter. Prompt nhiều dòng chưa có bracketed paste vẫn chờ checkpoint trước. Hủy Enter khi đổi controller hoặc ngắt bằng Ctrl+C. Sau lỗi lưu, thử lại cùng nội dung trên cùng kết nối chưa sửa sẽ không dán lần nữa.
- Build đạt, Vitest 158/158 trong 39 file. Edge với CLI thật và API tạm, prompt hai dòng được gửi qua WebSocket sau 13 ms (Codex) và 16 ms (Claude), phản hồi hiển thị đầu tiên sau 80 ms và 190 ms. Thời gian chạy lệnh vẫn phụ thuộc vào Git. Khi giả lập lỗi checkpoint trên Edge, bản nháp còn nguyên và sau thử lại chỉ có một lần dán, một Enter.
- Client đã build, tải lại trang để nhận thay đổi.

## Enter trong Composer — 25/12/2026

- Trên ConPTY, Codex 0.180.0 nhận Enter sau 21 ms thành dòng trống. Chưa tái hiện riêng lỗi này với Claude. `terminalSend.ts` chờ 350–1.000 ms sau khi dán cho Codex và Claude rồi gửi duy nhất một Enter. Agy và CLI tùy chỉnh giữ nhịp cũ.
- Build đạt, Vitest 154/154 trong 39 file. Edge → WebSocket → ConPTY → Codex và Claude thật trong thư mục tạm. Endpoint cục bộ nhận đúng nội dung tiếng Việt hai dòng, không thêm dòng ở cuối. Không cần khởi động lại server cho riêng thay đổi client này.

## Liên kết TUI — 25/12/2026

- URL thường và liên kết OSC 8 mở trực tiếp trong tab mới khi nhấp. Rê chuột để xem đích của liên kết có nhãn. Thay đổi này chỉ ở client, tải lại trang để áp dụng.

## Usage Codex và Claude — 25/12/2026

- Mở từ Status Bar hoặc **Setting API & Tài khoản CLI**. `CliUsagePanel.tsx` thay cho `ClaudeUsagePanel.tsx`. Mức đã dùng và còn lại, đếm ngược, cảnh báo từ 85% và bảng token theo model. Bảng làm mới mỗi phút khi hiển thị.
- `GET /api/cli/{codex,claude}/quota` trả hạn mức. `/usage?refresh=1` đọc lại thông tin tài khoản và tổng hợp token. Codex gọi app-server bằng stdio, không gửi prompt. Claude giữ cơ chế status line. Token tổng hợp trên máy gồm nhiều tài khoản, tách biệt với hạn mức.
- Build đạt và Vitest 151/151 trong 39 file. Đã kiểm tra trên Edge bằng dữ liệu tạm, gồm làm mới, cảnh báo, hết kỳ, đổi tab. API thử với tài khoản thật trả hai kỳ của Codex Team. Claude Pro có token 7 ngày, chưa có số liệu hạn mức thực.
- Giữ nguyên server chính vì có phiên Agy và Codex. Sau khi lưu công việc, khởi động lại qua LocalServerControl và tải lại trang để nhận API mới. Đây là mốc trước khi triển khai gói D.

## Danh sách model Codex — 25/12/2026

- Đã thay danh sách cố định ở màn hình khởi chạy và Composer bằng `codex.models` từ `GET /api/cli/settings`. Đọc lại cache mỗi lần mở menu. Config của máy đặt `gpt-6.3-astra` mặc định. Cache có 9 model hiển thị khi kiểm tra.
- Build đạt, Vitest 147/147 trong 38 file. Edge trên server thử xác nhận chọn GPT-6.3 Astra và cập nhật khi cache thay đổi. Chưa gửi prompt thật.
- Server chính có phiên Agy đang chạy khi kiểm tra. Sau khi lưu công việc và đóng phiên, khởi động lại AICliStudio qua LocalServerControl rồi tải lại trang để nạp API mới.

## Tiếp tục sau gói C — 25/12/2026

- Đã hoàn tất gói A–C. Gói D (§12.10) ưu tiên sửa xác nhận quyền Telegram, sau đó kiểm tra thanh nhanh và chuyển tab TUI. Xem gói E tại `PLAN.md` §12.11 để thiết lập Playwright, kiểm tra phiên, Composer và editor, rồi chạy hai lượt liên tiếp trước khi tách mã.
- Bản build thử trả HTTP 200 cho trang chủ và API danh sách phiên. Đã dừng server tạm. Khi kiểm tra, cổng 3456 và 5173 đều trống. Dùng `npm start` để mở bản đã build.
- Vitest đạt 145/145 khi chạy lại sau một lần timeout ở ca khôi phục Git Timeline. Theo dõi tại §12.12 cùng các ca thử CLI thật và chạy tải dài.

## Gói C — 25/12/2026

- Mở liên kết có token do `npm run dev:server` in ra sau khi chạy thêm `npm run dev:client`. Proxy chuyển Host sang backend và giữ Origin. Production vẫn từ chối Origin 5173. Đã kiểm tra tạo phiên, nhập và kết nối lại bằng ticket mới qua Vite.
- Tách preload helper trong `client/vite.config.ts`. Edge tải 1.228.076 byte JS và CSS ban đầu sau giải nén, trước đó 6.155.894 byte. Monaco vẫn có cảnh báo kích thước khi build. Editor, worker và CSS chỉ tải khi cần. Đã kiểm tra Git Diff, đóng rồi mở lại editor, Timeline và tiến độ Structured bằng CLI Node giả trong workspace tạm.
- `structuredOutput.ts` xử lý ANSI, CR và con trỏ qua nhiều đợt dữ liệu. `structuredLogParser.ts` giữ 80 dòng có thể sửa theo từng danh sách thẻ, bắt đầu lại khi có prompt mới. Đây là bộ lọc log, độ rộng khi sửa cột tính theo đơn vị UTF-16.
- Build đạt, Vitest đạt 145/145 trong 38 file. Mục 12.11 còn cần đưa các luồng trình duyệt vào bộ kiểm thử thường xuyên. Chưa khởi động lại server người dùng.

## Gói B — 25/12/2026

- Composer chờ lưu checkpoint trước khi gửi Enter và kiểm tra lại quyền điều khiển sau khi chờ. Shadow Git tuần tự theo workspace, kể cả lần khởi tạo đầu và đọc trạng thái. Bên trong hàng đợi dùng `getCheckpointStatusUnlocked`.
- PID dùng PowerShell bất đồng bộ, bỏ kết quả đến sau khi phiên thoát. Tìm file quét theo nhóm 8 thư mục và chia sẻ Promise. Worker `server/scripts/agy-index.mjs` dùng TS qua tsx khi dev và JS đã build khi chạy production.
- ConPTY DLL của node-pty 1.1.0 cần trả lời truy vấn device attributes lúc mở và dọn worker conout khi thoát. Kiểm tra lại khi nâng thư viện. Server chờ các PTY thoát và ghi transcript khi shutdown, giới hạn 5 giây.
- Build đạt. 5 lần chạy riêng WS sau sửa và 5 lần chạy toàn bộ 137/137 test đều không gặp `AttachConsole failed`. Edge đã xác minh Undo với CLI sửa file tức thì. Số đo ở PLAN §12.5. Còn §12.4, §12.9 và Structured trong gói C.
- Đã dùng server riêng để thử. Cần khởi động lại server đang dùng để áp dụng bản build.

## Gói A — 25/12/2026

- Đã xử lý PLAN §12.1–12.3. Nếu tạo phiên thất bại, dọn PTY và tunnel. Lỗi ghi tùy chọn sau spawn được ghi log và client vẫn nhận phiên. Thời gian chờ kết nối đầu tiên 60 giây áp dụng cho HTTP. Phiên từng kết nối vẫn có 10 phút để nối lại.
- `TerminalView` chỉ cho gửi sau `ready`. `terminalSend.ts` hủy Enter khi đổi socket, giữ nội dung gửi dở và dừng tự chạy. `sent` xác nhận client đã gửi cả hai phần qua socket. Tab bị tiếp quản có nút **Chiếm lại quyền** riêng.
- Khôi phục tab loại phiên đang đóng hoặc đã thoát, khử trùng ID và giữ tunnel. Agy Login dùng tunnel của tab.
- Build đạt. Khi chạy cùng build, 2 test lỗi. Chạy riêng `npm test` đạt 35 file, 127 test. Còn 4 lỗi `AttachConsole failed` trong stderr của node-pty. Đã kiểm tra Edge hai cửa sổ bằng CLI Node thử, có tiếng Việt, tệp và hai mục chờ. Server thử dùng cổng và thư mục riêng.
- Tiếp theo xem PLAN §12.4 và §12.5. Cần khởi động lại server đang dùng để nạp bản mới.

## 0. Đợt trước (2026-12-24): độ bền phiên, Undo an toàn, giảm render
- Chi tiết thay đổi và việc tiếp theo: xem `AGENTS.md` mục 3 và 4.
- Kiểm chứng: build PASS, 30/30 file và 105/105 test PASS; Edge headless: 0 lần React commit trong 4 giây output ở chế độ Terminal, tự nối lại sau khoảng 0,65 giây.
- Bổ sung cùng ngày: sửa cuộn terminal cho Claude (`ClaudeAdapter.ts`) và tính năng Claude Usage (`claudeUsageService.ts`, `server/scripts/claude-statusline.mjs`, `ClaudeUsagePanel.tsx`); build PASS, 32/32 file và 113/113 test PASS.
- Sửa resize hai lần, khai báo build Windows cho xterm và lưu `tunnelId` theo tab; build PASS, 33/33 file và 116/116 test PASS.
- Cần khởi động lại server để áp dụng. Chưa commit.

## 1. Mục tiêu
1. **Nâng cấp Prompt Predict v2 (`Mục #6`):** Tăng tốc độ phản hồi bằng prefix cache trong bộ nhớ, bổ sung ngữ cảnh Git branch / file đang mở, và thêm cơ chế fallback sang Model Profile API (OpenAI-compatible / Anthropic) khi Agy Gemini không khả dụng hoặc lỗi/timeout.
2. **Ổn định 100% bộ unit test (`Mục #7`):** Xử lý dứt điểm 2 test dễ fail theo môi trường (`gitExecService.test.ts` do mã màu ANSI của `node`, và `cliSettings.test.ts` do timeout `5000ms` khi chạy song song).

## 2. Các file đã sửa
- **Prompt Predict v2:**
  - `server/src/services/promptPredictService.ts`: Thêm `predictCache` (`50` mục, TTL `3 phút`, hỗ trợ exact match & nối tiếp phần đầu gợi ý), `buildPredictionPrompt()` chèn `Workspace` / `Git branch` / `Active file`, và `callFallbackProfileApi()` fallback sang `modelProfileService` (`source: 'api-fallback'`, timeout `4.5s`).
  - `server/src/http/routes.ts`: Mở rộng `POST /api/prompt/predict` nhận thêm `branch` và `activeFile`.
  - `client/src/api.ts`: Cập nhật `api.predictPrompt()` hỗ trợ `branch`, `activeFile` và kiểu `source: 'agy-gemini' | 'api-fallback' | 'cache' | 'none'`.
  - `client/src/components/SmartPromptComposer.tsx`: Thêm props `gitBranch`, `activeFile` truyền vào `api.predictPrompt()`.
  - `client/src/App.tsx`: Truyền `gitBranch` của tab đang active xuống `SmartPromptComposer`.
  - `tests/unit/promptPredictService.test.ts`: Bổ sung unit test cho cache hit/extension, chèn ngữ cảnh `branch`/`activeFile`, và API fallback.
- **Ổn định Unit Tests:**
  - `tests/unit/gitExecService.test.ts`: Strip mã màu ANSI (`\x1b[...m`) trước khi so sánh `'123'`.
  - `tests/unit/cliSettings.test.ts`: Tăng timeout case `batch-deletes multiple conversations...` lên `15_000` ms.
- **Agent Memory:**
  - `AGENTS.md`: Cập nhật qua `/save-agent`.

## 3. Quyết định kỹ thuật
- **Thứ tự ưu tiên Prompt Predict:** Cache in-memory (`< 5ms`) → **Agy Gemini** (`agy --print=${prompt}`, timeout `18s`) → **Model Profile API** (OpenAI-compatible / Anthropic, timeout `4.5s`) → trả rỗng êm ái (`source: 'none'`).
- **Tôn trọng `AbortSignal` xuyên suốt:** Cả tiến trình con `agy` và `fetch` fallback đều gắn `AbortSignal` để hủy ngay khi người dùng gõ tiếp hoặc đóng request.

## 4. Kết quả kiểm chứng gần nhất
- `npm run build` (`shared`, `server`, `client`): **PASS** (exit code `0`).
- `npm test` (`vitest run`): **41/41 file test, 192/192 tests PASS** (kiểm lại 26/12/2026).
- `npm run test:e2e` (Playwright): **14/14 PASS hai lượt liên tiếp** (26/12/2026), không còn tiến trình thử.

## 5. Việc còn lại
- [ ] Khởi động lại server `AICliStudio` để nạp bản build mới nhất (Prompt Predict v2 + Terminal ConPTY sync).
- [ ] *(Tùy chọn giai đoạn tiếp)* Chọn triển khai các tính năng mới còn lại từ kế hoạch: **Multi-Tab Broadcast**, **Send-to-AI từ Monaco Editor (`file:line-line`) & Stage/Revert theo Hunk**, **Workspace Presets & Đổi tên Tab**, **Dev Server / Script Runner**, hoặc **GitHub Actions (`gh run`)**.
