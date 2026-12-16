# Biên Bản Bàn Giao — AICliStudio

> **Cập nhật:** 2026-12-16 13:37

## 1. Mục tiêu
1. **Chỉnh chiều cao danh sách Model ở màn hình khởi động CLI:** Giảm `max-height` của dropdown chọn Model tại màn hình chờ khởi chạy (`.empty-state`) để không bị khuất các model dưới cùng và cuộn xem được đầy đủ, không ảnh hưởng các màn hình/dropdown khác.
2. **Triển khai tính năng Phỏng đoán & Đề xuất Prompt (Tab Autocomplete):**
   - Cho phép bật/tắt trong **Tùy chỉnh thanh nhanh** (mặc định `false`).
   - Khi bật và người dùng đang gõ chữ (`>= 25` ký tự), hiển thị icon suy đoán chớp chớp ngay trước nút chuông thông báo, gọi AI đề xuất 1–3 dòng tiếp theo để nhấn `Tab` điền nhanh (`Esc` để ẩn).
   - Ưu tiên dùng model **Agy Gemini** nhẹ/nhanh (`flash` / `hydrogen`).

## 2. Các file đã sửa / tạo mới
- **Startup Model List Height:**
  - `client/src/components/PillSelect.tsx`: Thêm prop tùy chọn `menuMaxHeight?: number | string` cho `.popover-menu`.
  - `client/src/App.tsx`: Truyền `menuMaxHeight="min(230px, 36vh)"` cho `PillSelect` **Model** bên trong `.launch-config-grid` của `.empty-state`.
- **Prompt Predict & Tab Autocomplete (chưa commit):**
  - `server/src/services/promptPredictService.ts` *(tạo mới)*: `selectPreferredAgyGeminiModel()`, `cleanPredictedContinuation()`, `predictPromptContinuation()` gọi `agy.exe --print`.
  - `server/src/http/routes.ts`: Thêm endpoint `POST /api/prompt/predict` (kiểm tra `deps.guard.validateWorkspaceRoot()`, truyền `AbortSignal` khi request bị đóng).
  - `client/src/api.ts`: Thêm `api.predictPrompt(payload, signal)`.
  - `client/src/components/SmartPromptComposer.tsx`: Thêm `enablePromptPredict` (mặc định `false`) vào `QuickBarConfig` + checkbox trong `Tùy chỉnh thanh nhanh`, debounce `500ms` + `AbortController`, icon trạng thái (`thinking` / `ready` / `active-blink`) trước nút chuông, khung ghost text `.composer-predict-ghost`, và xử lý phím `Tab` / `Esc`.
  - `client/src/index.css`: Style cho `.composer-predict-state`, `.composer-predict-blink`, `.composer-predict-pulse`, `.composer-textarea-wrap`, `.composer-predict-ghost`.
  - `tests/unit/promptPredictService.test.ts` *(tạo mới)*: 3 unit test kiểm tra chọn model Agy Gemini, làm sạch output/cắt prefix trùng, và luồng `predictPromptContinuation`.
- **Agent Memory:**
  - `AGENTS.md`: Cập nhật ngữ cảnh mới nhất qua `/save-agent`.

## 3. Quyết định kỹ thuật
- **Ưu tiên Agy Gemini qua CLI non-interactive:** Gọi `agy.exe --print --model <gemini-model> --disable-slash-commands --output-format text --print-timeout 6s` với `windowsHide: true`, `stdio: ['ignore', 'pipe', 'pipe']`, timeout `7500ms` và hủy tiến trình con ngay khi client abort.
- **Thứ tự ưu tiên phím `Tab` trong `SmartPromptComposer`:** Giữ nguyên ưu tiên cho popover `/slash` và `@file` khi đang mở; chỉ nhận đề xuất prompt khi không mở popover và đang có `predictSuggestion`.
- **Mặc định an toàn:** `enablePromptPredict` mặc định `false` để tránh tự động gọi `agy` khi người dùng chưa chủ động bật.

## 4. Kết quả kiểm chứng gần nhất
- `npm run build` (`shared`, `server`, `client`): **PASS** (và `npm run build --workspace=client` sau lần chỉnh CSS hiệu ứng chớp chớp: **PASS**).
- `npx vitest run tests/unit/promptPredictService.test.ts`: **3/3 PASS**.
- `npm test` (`vitest run`): **26/28 file test (89/91 tests) PASS**; 2 fail không liên quan tới tính năng mới (`tests/unit/gitExecService.test.ts` do đầu ra `node` có mã màu ANSI `\u001b[33m123\u001b[39m`, và 1 case ở `tests/unit/cliSettings.test.ts` timeout 5000ms khi chạy song song).

## 5. Việc còn lại
- [ ] Khởi động lại server `AICliStudio` để nạp bản build mới nhất (bao gồm Prompt Predict Agy Gemini và hiệu ứng chớp chớp).
- [ ] Kiểm tra thủ công nhanh trên trình duyệt với tính năng **Bật phỏng đoán & đề xuất prompt (Tab)** (gõ >= 25 ký tự -> thấy icon chớp chớp trước nút chuông -> nhấn `Tab`).
- [ ] Commit & push 6 file đang thay đổi (`client/src/api.ts`, `client/src/components/SmartPromptComposer.tsx`, `client/src/index.css`, `server/src/http/routes.ts`, `server/src/services/promptPredictService.ts`, `tests/unit/promptPredictService.test.ts`) cùng `AGENTS.md` / `.agents/context_handoff.md` lên `origin/main`.
