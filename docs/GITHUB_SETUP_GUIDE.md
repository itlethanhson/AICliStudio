# Hướng dẫn Cài đặt Kết nối & Phân quyền GitHub cho AICliStudio

Tài liệu này hướng dẫn chi tiết cách cài đặt **Git**, **GitHub CLI (`gh`)**, đăng nhập tài khoản, cấp đủ **phân quyền (scopes)** và xử lý các lỗi thường gặp khi quản lý repository GitHub trực tiếp trong **AICliStudio**.

---

## 1. Yêu cầu & Cài đặt công cụ

### 1.1. Git
- Cài đặt [Git for Windows](https://git-scm.com/download/win).
- Kiểm tra trong terminal:
  ```powershell
  git --version
  ```

### 1.2. GitHub CLI (`gh`)
- Tải và cài đặt từ [cli.github.com](https://cli.github.com/) hoặc giải nén bản portable.
- **AICliStudio** tự động tìm `gh.exe` theo thứ tự ưu tiên sau (trong [gitManagerService.ts](../server/src/services/gitManagerService.ts)):
  1. Biến môi trường `AICLI_GH_PATH` hoặc `GH_PATH` (đường dẫn đầy đủ tới `gh.exe`)
  2. Thư mục nằm trong `PATH` của Windows
  3. `E:\REPO_GITHUB\GithubCli\gh.exe` hoặc `E:\REPO_GITHUB\GithubCli\bin\gh.exe`
  4. `C:\Program Files\GitHub CLI\gh.exe`
  5. `C:\Program Files (x86)\GitHub CLI\gh.exe`
  6. `%LOCALAPPDATA%\Programs\GitHub CLI\gh.exe`

- Kiểm tra nhận diện:
  ```powershell
  gh --version
  ```
  *(Nếu cài ở thư mục tùy chỉnh khác, hãy thêm thư mục chứa `gh.exe` vào `PATH` hoặc đặt biến môi trường `AICLI_GH_PATH` trước khi khởi động server).*

---

## 2. Đăng nhập & Kết nối GitHub CLI

Mở PowerShell / Terminal và chạy:

```powershell
gh auth login
```

Chọn lần lượt các tùy chọn khuyến nghị:
1. **What account do you want to log into?** → `GitHub.com`
2. **What is your preferred protocol for Git operations on this host?** → `HTTPS` *(khuyên dùng trên Windows)*
3. **Authenticate Git with your GitHub credentials?** → `Yes`
4. **How would you like to authenticate GitHub CLI?** → `Login with a web browser` (hoặc `Paste an authentication token` nếu dùng PAT).

Sau khi đăng nhập xong, kiểm tra trạng thái kết nối:

```powershell
gh auth status
```

Kết quả hợp lệ sẽ hiển thị dạng:
```text
github.com
  ✓ Logged in to github.com account <username> (keyring)
  - Token scopes: 'gist', 'read:org', 'repo', 'delete_repo'
```

Đồng bộ credential Git để `git push` / `git pull` không hỏi lại mật khẩu:

```powershell
gh auth setup-git
```

---

## 3. Phân quyền (Scopes & Permissions) cần thiết

Để toàn bộ tính năng trong modal **Quản lý Git** của AICliStudio hoạt động đầy đủ, token GitHub cần có các quyền sau:

| Tính năng trong AICliStudio | Quyền / Scope cần có | Ghi chú |
| :--- | :--- | :--- |
| Xem danh sách repo (`gh repo list`), Clone repo private/public | `repo` | Bắt buộc cho cả repo cá nhân và private |
| Tạo repository mới & Push code lên GitHub (`gh repo create`) | `repo` | Tạo repo mới và gắn `origin` |
| Xóa repository trên GitHub (`gh repo delete`) | `delete_repo` | **Mặc định `gh auth login` KHÔNG có quyền này**, phải cấp thêm |
| Truy cập repo thuộc Organization (nhóm/công ty) | `read:org` | Cần nếu repo nằm trong Organization |
| Push file cấu hình GitHub Actions (`.github/workflows/*`) | `workflow` | Chỉ cần nếu repo có workflow CI/CD |

### 3.1. Cấp bổ sung quyền bằng 1 lệnh (Khuyên dùng)

Nếu bạn đã đăng nhập `gh` nhưng thiếu quyền xóa repo (`delete_repo`) hoặc quyền `repo` / `read:org`, chạy:

```powershell
gh auth refresh -h github.com -s repo,read:org,delete_repo
```

Làm theo hướng dẫn mở trình duyệt và xác nhận mã để cập nhật token mới.

### 3.2. Trường hợp dùng Personal Access Token (PAT) thủ công

- **Classic Token (Tokens classic)**:
  - Tick `repo` (full control of private repositories)
  - Tick `read:org`
  - Tick `delete_repo` (nếu muốn xóa repo từ AICliStudio)
  - Tick `workflow` (nếu có push file trong `.github/workflows/`)
- **Fine-grained Token** (nếu áp dụng cho từng repo/org):
  - **Contents**: `Read and write` (để clone, push, pull)
  - **Administration**: `Read and write` (bắt buộc để tạo/xóa repository)
  - **Metadata**: `Read-only` (mặc định)

---

## 4. Cấu hình trong AICliStudio (Modal Quản lý Git)

1. Mở **Quản lý Git** trên thanh công cụ của workspace.
2. Vào tab **Danh tính & Remote**:
   - Kiểm tra mục **GitHub CLI**: phải hiển thị tên tài khoản đã đăng nhập (`ghUser`).
   - Cấu hình **User Name** và **User Email** (chọn **Global** cho toàn máy hoặc **Local** riêng cho dự án hiện tại) để mỗi commit được ghi nhận đúng tác giả.
   - Kiểm tra **Remote `origin`**: địa chỉ repo GitHub liên kết với thư mục hiện tại.
3. Vào tab **Dự án Git**:
   - **Tạo Repository mới trên GitHub**:
     - Chọn `Private` hoặc `Public`.
     - Tick **Gắn `origin` & Push thư mục hiện tại lên luôn** nếu muốn tự động liên kết `origin` mới và đẩy toàn bộ commit hiện tại lên GitHub ngay sau khi tạo. *(Lưu ý: nếu dự án đã có `origin` cũ, thao tác này sẽ đổi `origin` sang repo mới).*
   - **Tìm nhanh Repository (Autocomplete)**: gõ từ khóa để lọc nhanh danh sách GitHub Repos và Workspace local; dùng `↑` / `↓` và `Enter` để điền URL Clone hoặc mở dự án.
   - **Xóa Repository trên GitHub**: bấm biểu tượng thùng rác → bấm **Xác nhận xóa** (yêu cầu scope `delete_repo`).

---

## 5. Khắc phục lỗi thường gặp

| Lỗi hiển thị | Nguyên nhân | Cách xử lý |
| :--- | :--- | :--- |
| **`Lỗi: HTTP_404`** khi bấm Xóa repo | Tiến trình backend `AICliStudio` đang chạy bản build cũ chưa có route `/api/git/github-delete` | Chạy `npm run build` rồi **khởi động lại server AICliStudio**, sau đó `F5` tải lại trình duyệt |
| **`MISSING_DELETE_REPO_SCOPE`** hoặc **HTTP 403** khi xóa repo | Token `gh` chưa được cấp quyền `delete_repo` | Chạy `gh auth refresh -h github.com -s delete_repo` và xác nhận trên trình duyệt |
| **GitHub CLI: Chưa đăng nhập** | Chưa chạy `gh auth login` hoặc server không tìm thấy `gh.exe` | Chạy `gh auth login`, kiểm tra `gh auth status`, hoặc đặt biến môi trường `AICLI_GH_PATH` trỏ tới `gh.exe` |
| **Push thất bại (`Author identity unknown`)** | Chưa cấu hình `user.name` và `user.email` | Mở tab **Danh tính & Remote** → nhập tên & email → bấm **Lưu cấu hình** |
| **Remote `origin` đã tồn tại** | Thư mục đã từng trỏ tới một repo GitHub khác | Đổi URL tại mục **Remote `origin`** trong tab **Danh tính & Remote** hoặc tick tùy chọn đổi `origin` khi tạo repo mới |
