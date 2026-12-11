<!-- Exported from Agy conversation 5ad595b8-4836-4dc1-93ec-ea0319476a7f -->

# Biên Bản Bàn Giao — Quy Trình Tự Động Up Host Nasani

## 1. Mục tiêu
- Triển khai tự động các hợp đồng up host website Nasani bằng pipeline `nasani-auto-uphost` (`auto_uphost_cli.php` + Chrome Extension `NasaniAutoUphost` + `SKILL.md`).
- Tối ưu tốc độ, độ ổn định và tiết kiệm token trong quy trình 3 bước (`prepare // station_1_only` → `station_3_upload` + `setup-and-restore` → `finalize` → chờ user duyệt rồi mới `cleanup`).
- Xây dựng file báo cáo kiểm tra trực tiếp `baocao_uphost.php` tự động upload lên `public_html` sau restore và tự động xóa khi `cleanup`.

## 2. Các file đã tạo / sửa
- [auto_uphost_cli.php](file:///d:/RBWStack/www/tool/ConnectHost/scripts/auto_uphost_cli.php) *(đã kiểm tra `php -l` PASS)*:
  - Thêm fallback `http://` → `https://` cho DirectAdmin trong `preflight` và `prepare`.
  - Thêm tham số `--payload-file` và `--payload-b64` cho `run-browser-task` để tránh lỗi escape dấu nháy / ký tự `&` trên PowerShell 5.1.
  - Bổ sung fallback `$cfg['suggested_php']` khi thiếu `php_version` ở `setup-host` và `save-report`.
  - Thêm kiểm tra `PHP_VERSION_MISMATCH` (`pre_key_php_mismatch`) ở `Pre-Key Check` và cơ chế retry 3 lần (sleep 6s) khi gặp lỗi tạm thời `502`/`503`/`504` trong `run-restore`.
  - Cập nhật `post-restore` tự upload `baocao_uphost.php` (`report_php_b64`) vào `public_html`; `healthcheck` kiểm tra `report_url` (`report_ready`); `cleanup` thêm `'baocao_uphost.php'` vào `$cleanExact`.
  - Cập nhật luật cấu hình AI trong `post-restore` cho `config/type*.php` và `config/type/*.php`:
    - Không có SSL (`!$enableSsl`) → ép `'ai' => false`.
    - Có SSL + có AI (`$enableSsl && $enableAi`) → tự bỏ comment `// 'ai' => ...` và đặt `'ai' => true`.
- [baocao_uphost.php](file:///d:/RBWStack/www/tool/ConnectHost/baocao_uphost.php) *(tạo mới, `php -l` PASS, đã test live)*:
  - Trang báo cáo độc lập giao diện Dark Slate hiển thị: phiên bản PHP, ionCube Loader, HTTPS/GSC, biến `.env` (`ENVIRONMENT`, `CACHE_CSS`, `APP_PROTOCOL`, `APP_URL`, `RANDOMKEY`, Google/Cloudflare Captcha), kiểm tra kết nối PDO DB + cấu hình Email Server từ `table_setting.options`, và đoạn cấu hình AI trong `config/type*.php`.
  - Không hiển thị link đăng nhập Admin.
- [background.js](file:///D:/RBWStack/www/tool/extension/NasaniAutoUphost/background.js) *(đã kiểm tra `node --check` PASS)*:
  - Thêm cơ chế chờ reload và retry 1 lần trong `station_1_only` khi `chrome.tabs.sendMessage` gặp `message channel closed` lúc trang `projects.nasani.vn` tự tải lại.
- [SKILL.md](file:///C:/Users/nina2020-cus/.gemini/config/plugins/nasani-uphost/skills/nasani-auto-uphost/SKILL.md):
  - Cập nhật hướng dẫn dùng `--payload-b64` / `--payload-file`, chạy song song `prepare // station_1_only`, `finalize --random-key=auto`, luật bật/tắt AI theo SSL (kèm bỏ `//`), và mẫu bàn giao 2 dòng chuẩn.

## 3. Quyết định kỹ thuật & Quy tắc bắt buộc
- **Môi trường chạy CLI:** PHP tại `D:\RBWStack\bin\php\php-8.4.23\php.exe`; luôn truyền payload qua `--payload-b64=<base64>` khi gọi `run-browser-task` từ PowerShell 5.1.
- **Luồng chuẩn mỗi hợp đồng:**
  1. Chạy song song `prepare` và `run-browser-task --task-type=station_1_only` (dừng ngay nếu `DOMAIN_IP_NOT_POINTED` hoặc là HĐ `Nâng cấp` / `has_existing_website == true` cần user duyệt).
  2. Chạy `run-browser-task --task-type=station_3_upload --payload-b64=...`.
  3. Ghi file `d:\RBWStack\www\tool\ConnectHost\storage\auto_uphost_tokens\job_<contract>.json` (`php_version`, `enable_ssl`, `enable_ai`, `upload_verified: true`) rồi chạy `setup-and-restore`.
  4. Chạy `finalize --config=... --random-key=auto` (fallback sang Extension `station_5_key` nếu `KYTHUAT_COOKIE_EXPIRED`; một số source cũ như `solarbp.vn` dùng key v1 tại `https://kythuat.nasanivietnam.vn/`).
- **Quy tắc AI theo SSL:** Web không có SSL bắt buộc `'ai' => false`; web có SSL + gói viết bài AI phải kiểm tra và bỏ `//` trước `'ai' => true` trong `config/type*.php`.
- **Quy tắc bàn giao & dọn dẹp:**
  - Xuất đúng mẫu 2 dòng (không kèm link login admin):
    ```text
    [1]: <domain> <proto>://<domain>/
    [2]: <domain> <proto>://<domain>/baocao_uphost.php
    ```
  - **Tuyệt đối không chạy `cleanup`** trước khi user xác nhận web OK.

## 4. Các hợp đồng đã hoàn tất & cleanup trong phiên
1. `2064426` (`sondauruby.com.vn`) — PHP 8.5, SSL, AI.
2. `2010926` (`poj.vn`) — PHP 8.5, SSL, AI.
3. `2022226` (`ttnsaigontravel.com`) — PHP 8.5, SSL, AI.
4. `2082926` (`haichaumop.com`) — PHP 8.5, không SSL.
5. `2057826` (`xecaungocsangphat.com`) — PHP 8.5, không SSL.
6. `2009626` (`lienphuongprint.com`) — PHP 8.5, SSL, AI *(đã dùng test live `baocao_uphost.php` + cleanup)*.
7. `2040026` (`tuetamduongsinh.com`) — PHP 8.5, không SSL *(đã test rule `'ai' => false` + `baocao_uphost.php` + cleanup)*.
8. `1406126` (`solarbp.vn`) — PHP 8.5, SSL, AI *(đã test bỏ `// 'ai' => true`, key v1, `baocao_uphost.php` + cleanup)*.

## 5. Việc còn lại
- **Không còn tác vụ dang dở** (tất cả hợp đồng, chỉnh sửa code/extension/skill và dọn file dư đều đã hoàn tất).
- Sẵn sàng nhận mã hợp đồng mới để chạy quy trình up host hoặc thực hiện yêu cầu tiếp theo của user.
