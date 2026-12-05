# Kế hoạch sửa lỗi danh sách Antigravity Conversations theo Workspace

## Mục tiêu

Đảm bảo danh sách conversation trong AICliStudio khớp với danh sách trong Antigravity IDE theo workspace đang được chọn:

- Không hiển thị conversation của workspace khác.
- Không bỏ sót conversation hợp lệ của workspace hiện tại.
- Giữ đúng title, preview, thời gian sửa đổi, trạng thái và pinned.
- Vẫn hỗ trợ chọn conversation để khởi động hoặc restart Agy đúng conversation.
- Không sửa, di chuyển hoặc ghi đè dữ liệu gốc của Antigravity IDE.

## Phạm vi file cần kiểm tra

- `server/src/services/cliSettingsService.ts`
- `server/src/http/routes.ts`
- `client/src/api.ts`
- `client/src/App.tsx`
- `client/src/components/PillSelect.tsx`
- `tests/unit/cliSettings.test.ts`
- Có thể bổ sung test mới nếu cần.

## Hiện trạng cần xử lý

1. API `GET /api/cli/agy/conversations` đang trả về danh sách toàn cục.
2. Client mới lọc danh sách theo workspace ở `App.tsx`.
3. Server ghép nhiều nguồn dữ liệu:
   - `agy conversations list`
   - `conversation_summaries.db`
   - thư mục `~/.gemini/antigravity/conversations`
   - `agyhub_summaries_proto.pb`
   - metadata conversation đã import
4. Việc chuẩn hóa workspace URI và đường dẫn Windows cần được kiểm tra kỹ.
5. Không được dùng riêng tên thư mục cuối làm tiêu chí chính vì nhiều project có thể trùng tên.
6. Các conversation không có `title` hoặc `preview` có nguy cơ bị bỏ qua dù Antigravity IDE vẫn hiển thị chúng.

## Kế hoạch thực hiện

### 1. Xác minh dữ liệu gốc của Antigravity

- Mở `conversation_summaries.db` ở chế độ read-only.
- Kiểm tra schema và các trường:
  - `conversation_id`
  - `title`
  - `preview`
  - `last_modified_time`
  - `workspace_uris`
  - `status`
  - `killed`
  - `project_id`
- Đối chiếu dữ liệu trong DB với kết quả `agy conversations list`.
- Xác định conversation nào chỉ có trong DB, chỉ có trong CLI hoặc chỉ có file `.pb`.
- Không thay đổi database của Antigravity.

### 2. Chuẩn hóa workspace path thống nhất

Tạo hoặc dùng chung một hàm chuẩn hóa workspace cho toàn bộ server/client, với các yêu cầu:

- Chuyển `\\` thành `/`.
- Chuẩn hóa chữ hoa/thường trên Windows.
- Xử lý URI dạng `file:///D:/project`.
- Decode URI dạng `file:///d%3A/project`.
- Loại bỏ đúng tiền tố `file:///`.
- Loại bỏ slash ở cuối.
- Xử lý đường dẫn tuyệt đối và UNC nếu Antigravity hỗ trợ.
- Không làm thay đổi ý nghĩa của tên thư mục có dấu cách hoặc Unicode.

Ví dụ các đường dẫn sau phải được xem là tương đương trên Windows:

```text
D:\RBWStack\www\tool\AICliStudio
D:/RBWStack/www/tool/AICliStudio/
file:///D:/RBWStack/www/tool/AICliStudio
file:///d%3A/RBWStack/www/tool/AICliStudio
```

### 3. Sửa việc đọc summary từ SQLite

Trong `readIdeSummaryMap()`:

- Không bỏ qua row chỉ vì `title` và `preview` đều rỗng.
- Dùng title dự phòng theo thứ tự:
  1. `title`
  2. `preview`
  3. title lấy từ dữ liệu brain/chapter nếu có
  4. `IDE · <8 ký tự đầu của conversation ID>`
- Parse toàn bộ `workspace_uris`, không chỉ URI đầu tiên.
- Lưu đầy đủ danh sách workspace chuẩn hóa vào `workspacePaths`.
- Chỉ dùng basename để hiển thị, không dùng basename để khớp workspace nếu đã có full path.
- Kiểm tra timestamp và quy đổi nhất quán với cách hiển thị của Antigravity IDE.

### 4. Sửa việc merge các nguồn conversation

Trong `listAgyConversations()` và `readIdeConversations()`:

- Dùng conversation ID dạng lowercase làm key duy nhất.
- Khi cùng một ID xuất hiện ở nhiều nguồn, merge theo nguyên tắc:
  - workspace từ summary DB được ưu tiên.
  - title rõ ràng từ summary DB được ưu tiên.
  - title CLI chỉ dùng khi summary không có title rõ ràng.
  - pinned lấy từ proto nếu có.
  - modified lấy giá trị mới và hợp lệ nhất.
  - không làm mất `workspacePaths` khi merge.
- Các record chỉ xuất hiện trong DB hoặc file `.pb` vẫn phải được giữ lại nếu có ID hợp lệ.
- Kiểm tra record đã import để không ghi đè sai workspace thật.

### 5. Thiết kế lọc theo workspace

Ưu tiên thay đổi API để hỗ trợ workspace trực tiếp:

```text
GET /api/cli/agy/conversations?workspace=<workspace-path>
```

Server sẽ:

- Validate workspace bằng `WorkspaceGuard` nếu cần.
- Lọc dựa trên full normalized path.
- Chỉ fallback theo basename đối với conversation không có `workspace_uris`.
- Có thể hỗ trợ tham số `includeAll=true` cho màn hình quản trị hoặc debug.

Nếu vẫn giữ lọc ở client:

- Client và server phải dùng cùng quy tắc normalize.
- Không tự lọc bằng `c.workspacePaths.includes()` nếu hai bên có khả năng tạo format khác nhau.
- Khi đổi workspace phải tải lại danh sách hoặc lọc lại từ dữ liệu chuẩn.
- Khi workspace không có conversation, hiển thị trạng thái rõ ràng thay vì dùng danh sách cũ.

### 6. Cập nhật client

Trong `client/src/App.tsx` và `client/src/api.ts`:

- Cập nhật API để truyền workspace đang chọn.
- Reload conversations khi `workspacePath` thay đổi.
- Reset `agyConversationId` nếu conversation đang chọn không thuộc workspace mới.
- Không hiển thị conversation cũ trong lúc đang chờ kết quả workspace mới.
- Giữ tùy chọn xem toàn bộ conversation nếu UI cần.
- Đảm bảo các nhóm `Pinned Conversations` và `Conversations` vẫn hoạt động.
- Không để việc lọc workspace làm mất chức năng search.

### 7. Kiểm tra hành vi chọn và restart conversation

- Chọn conversation trong workspace hiện tại.
- Kiểm tra request tạo session vẫn gửi đúng `conversationId`.
- Kiểm tra restart Agy vẫn dùng:

```text
agy --conversation <conversation-id>
```

- Chuyển sang conversation khác phải không làm thay đổi workspace hiện tại.
- Conversation không thuộc workspace hiện tại không được phép được chọn khi filter workspace đang bật.

## Test bắt buộc

Bổ sung test cho các trường hợp sau:

1. URI Windows có dấu `:` không encode.
2. URI Windows có `%3A` encode.
3. URI có chữ hoa/thường khác nhau.
4. Đường dẫn dùng slash và backslash.
5. Đường dẫn có slash cuối.
6. Hai workspace khác nhau nhưng có cùng basename.
7. Một conversation có nhiều `workspace_uris`.
8. Conversation không có `title` và `preview`.
9. Conversation có trong DB nhưng không có file `.pb`.
10. Conversation có file `.pb` nhưng không có trong DB.
11. Conversation xuất hiện đồng thời trong CLI và DB.
12. Conversation pinned nhưng không có title.
13. Đổi workspace phải loại bỏ conversation của workspace cũ.
14. Workspace không có conversation phải trả về danh sách rỗng.
15. Chọn conversation vẫn restart đúng ID.

## Kiểm tra sau khi chỉnh sửa

Chạy lần lượt:

```bash
npm test
npm run build
```

Sau đó kiểm tra thủ công:

1. Mở workspace A.
2. Xác nhận danh sách chỉ chứa conversation của workspace A.
3. Chuyển sang workspace B.
4. Xác nhận danh sách được tải lại và không còn conversation của A.
5. Tắt filter workspace và xác nhận danh sách global hoạt động nếu tính năng này được giữ lại.
6. Chọn một conversation và restart Agy.
7. Xác nhận Agy mở đúng conversation tương ứng.

## Tiêu chí hoàn thành

- Test hiện tại và test mới đều pass.
- Build thành công.
- Không còn dùng basename làm tiêu chí khớp chính khi đã có full workspace path.
- Không bỏ sót conversation chỉ vì title/preview rỗng.
- Danh sách theo workspace khớp với `workspace_uris` trong Antigravity IDE.
- Chức năng pinned, search, chọn conversation và restart vẫn hoạt động.
- Không sửa dữ liệu gốc trong `~/.gemini/antigravity`.

## Lưu ý an toàn

- Không xóa hoặc ghi lại `conversation_summaries.db`.
- Không chỉnh sửa file `.pb` của Antigravity.
- Không thêm package mới nếu chưa được yêu cầu.
- Không commit credential, token hoặc dữ liệu conversation cá nhân.
