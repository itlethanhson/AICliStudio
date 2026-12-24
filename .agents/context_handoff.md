# Biên Bản Bàn Giao — AICliStudio

> **Cập nhật:** 2026-12-24

## 0. Đợt mới nhất (2026-12-24): độ bền phiên, Undo an toàn, giảm render
- Chi tiết thay đổi và việc tiếp theo: xem `AGENTS.md` mục 3 và 4.
- Kiểm chứng: build PASS, 30/30 file và 105/105 test PASS; Edge headless: 0 lần React commit trong 4 giây output ở chế độ Terminal, tự nối lại sau khoảng 0,65 giây.
- Bổ sung cùng ngày: sửa cuộn terminal cho Claude (`ClaudeAdapter.ts`) và tính năng Claude Usage (`claudeUsageService.ts`, `server/scripts/claude-statusline.mjs`, `ClaudeUsagePanel.tsx`); build PASS, 32/32 file và 113/113 test PASS.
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
- `npm test` (`vitest run`): **28/28 file test, 93/93 tests PASS (100%)**.

## 5. Việc còn lại
- [ ] Khởi động lại server `AICliStudio` để nạp bản build mới nhất (Prompt Predict v2 + Terminal ConPTY sync).
- [ ] Commit & push 8 file đang thay đổi (`client/src/App.tsx`, `client/src/api.ts`, `client/src/components/SmartPromptComposer.tsx`, `server/src/http/routes.ts`, `server/src/services/promptPredictService.ts`, `tests/unit/cliSettings.test.ts`, `tests/unit/gitExecService.test.ts`, `tests/unit/promptPredictService.test.ts`) cùng `AGENTS.md` / `.agents/context_handoff.md` lên `origin/main`.
- [ ] *(Tùy chọn giai đoạn tiếp)* Chọn triển khai các tính năng mới còn lại từ kế hoạch: **Multi-Tab Broadcast**, **Send-to-AI từ Monaco Editor (`file:line-line`) & Stage/Revert theo Hunk**, **Workspace Presets & Đổi tên Tab**, **Dev Server / Script Runner**, hoặc **GitHub Actions (`gh run`)**.
