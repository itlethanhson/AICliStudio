# Kế hoạch sửa lỗi khởi tạo phiên Agy với conversation không còn tồn tại

## Mục tiêu

Xử lý lỗi khi ứng dụng gọi Agy để lấy nội dung conversation làm handoff nhưng Agy trả về `trajectory not found`. Người dùng cần nhận được thông báo đúng nguyên nhân, có cách tiếp tục an toàn, và không mất phiên đang chạy khi bước handoff thất bại.

## Chẩn đoán từ code hiện tại

- Lệnh lỗi có `--print` được tạo trong `exportAgyConversationToHandoff()` tại `server/src/services/cliSettingsService.ts`; lệnh này được gọi qua endpoint `prepare-handoff` trước khi tạo phiên CLI đích.
- Vì vậy, nhiều khả năng banner “Không thể khởi tạo phiên” đang gộp lỗi **trích xuất handoff** vào lỗi **khởi chạy PTY**. Đây chưa phải bằng chứng Agy CLI không cài hoặc bản thân Codex/Claude không khởi động được.
- Khi đã chọn conversation Agy nhưng chuyển CLI đích sang Codex/Claude, `client/src/App.tsx` gọi bước handoff với ID đã chọn. Agy báo không tìm thấy trajectory tương ứng. ID có thể đã bị xóa/hết khả dụng hoặc danh sách cục bộ còn metadata cũ; cần xác minh thay vì kết luận ngay nguyên nhân cụ thể.
- Danh sách conversation hiện được hợp nhất từ CLI, dữ liệu IDE, file `.pb` và metadata import; sự hiện diện trong danh sách không đảm bảo CLI còn mở được trajectory đó.
- Có thêm lệch đường dẫn: UI yêu cầu CLI đích đọc `.aiclistudio/handoff.md`, nhưng `saveHandoffFile()` hiện ghi `.agents/context_handoff.md`. Cần đồng bộ để handoff hoạt động sau khi xử lý lỗi ID.
- Trong luồng restart, phiên PTY cũ bị kill trước khi xuất handoff. Nếu export lỗi, người dùng có thể mất phiên hiện tại.

## Kế hoạch thực hiện

### 1. Tách rõ lỗi từng giai đoạn

- Đánh dấu riêng trạng thái/lỗi `prepare-handoff` và lỗi `createSession` trong UI; không gắn mọi lỗi trước khi PTY tạo xong thành lỗi khởi tạo phiên chung.
- Chuẩn hóa lỗi Agy dạng “trajectory not found” thành mã lỗi ổn định, ví dụ `AGY_CONVERSATION_NOT_FOUND`; giữ thông tin chẩn đoán cần thiết trong log server nhưng tránh đưa command/path đầy đủ lên banner người dùng.
- Các lỗi khác (Agy chưa cài, timeout, lỗi xác thực, lỗi CLI) vẫn cần được phân biệt, không quy tất cả thành conversation đã mất.

### 2. Xử lý conversation stale có kiểm soát

- Khi handoff gặp `AGY_CONVERSATION_NOT_FOUND`, tải lại danh sách conversation để loại lựa chọn không còn hợp lệ.
- Hiển thị hướng xử lý rõ ràng: chọn conversation khác, bắt đầu phiên mới không handoff, hoặc hủy thao tác. Không âm thầm bỏ qua handoff vì có thể làm mất ngữ cảnh người dùng mong muốn.
- Kiểm tra riêng trường hợp khởi chạy trực tiếp Agy bằng `--conversation <id>`; nếu lỗi tương tự, cung cấp cách bỏ chọn ID và chạy phiên mới.
- Nếu sau này hỗ trợ phục hồi từ transcript/file lưu trữ cục bộ, chỉ thêm như fallback có kiểm tra nguồn và chất lượng nội dung; không giả định file `.pb` hiện đủ để tạo bản tóm tắt.

### 3. Thống nhất vị trí file handoff

- Dùng `.agents/context_handoff.md` làm đường dẫn chuẩn vì đây là nơi `saveHandoffFile()` và shared-context API đang lưu handoff.
- Cập nhật nội dung thông báo tiến trình và prompt gửi cho Claude/Codex để cùng trỏ tới `.agents/context_handoff.md`.
- Bổ sung test để bảo đảm file được ghi đúng vị trí và prompt đọc đúng cùng một đường dẫn.

### 4. Bảo toàn phiên khi restart thất bại

- Chuyển bước export/chuẩn bị handoff lên trước thao tác kill phiên cũ.
- Chỉ tiếp tục restart sau khi handoff thành công hoặc người dùng xác nhận tiếp tục không handoff.
- Đảm bảo trạng thái `restarting`, banner và prompt chờ được dọn đúng trong cả nhánh thành công lẫn thất bại.

### 5. Kiểm thử hồi quy

- Unit test service: export thành công ghi đúng file; lỗi `trajectory not found` được chuyển thành lỗi ổn định; lỗi timeout/lỗi khác không bị phân loại nhầm.
- UI/API test: ID stale dẫn tới refresh danh sách và lựa chọn fallback rõ ràng; không tự tạo phiên thiếu ngữ cảnh.
- Test restart: export lỗi thì PTY hiện tại vẫn còn chạy.
- Test đường đi bình thường: conversation hợp lệ vẫn handoff sang Codex/Claude; phiên Agy mới không có conversation ID vẫn khởi chạy như trước.
- Chạy `npm test` và `npm run build` sau khi triển khai.

## File dự kiến thay đổi

- `server/src/services/cliSettingsService.ts` — phân loại lỗi xuất handoff; kiểm soát command và ghi handoff.
- `server/src/http/routes.ts` — trả lỗi handoff có cấu trúc/ổn định nếu cần.
- `client/src/App.tsx` — thông báo theo giai đoạn, refresh/fallback, thống nhất đường dẫn, sửa thứ tự restart.
- `tests/unit/` — test service, API/UI phù hợp với cấu trúc test hiện có.
- Có thể bổ sung test cho `server/src/services/sharedContextService.ts` nếu cần xác nhận đường dẫn lưu.

## Tiêu chí hoàn thành

1. Lỗi trajectory không còn bị trình bày chung chung như lỗi khởi tạo PTY.
2. Người dùng biết conversation đã chọn không truy cập được và có lựa chọn tiếp tục rõ ràng.
3. Restart thất bại ở bước handoff không làm mất PTY đang hoạt động.
4. Nơi ghi handoff trùng với nơi CLI đích được yêu cầu đọc.
5. Test và build đều chạy thành công.

## Trạng thái

Đây là kế hoạch điều tra/sửa lỗi; chưa thay đổi mã nguồn trong tài liệu này.
