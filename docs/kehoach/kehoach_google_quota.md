# Kế hoạch Quản lý Trạng thái Tài khoản Google (Agy), Usage & Thời gian hồi Quota

> **Nguyên tắc tối thượng:** Tuân thủ tuyệt đối **Chính sách sử dụng & Điều khoản dịch vụ của Google (Google Terms of Service / Acceptable Use Policy)** và quy chuẩn giao diện [UI_DESIGN_SYSTEM.md](../../UI_DESIGN_SYSTEM.md).

---

## 1. Xác minh Thực tế `agy` CLI (`v1.5.25`) & Rào chắn Chính sách Google

### 1.1. Đầu ra thực tế đã xác minh trên máy
- `agy --version` → `1.5.25`
- `agy usage` → trả về 4 dòng phân tách bằng `\t`:
  ```text
  Gemini Models	Weekly Limit Remaining	86%	2026-12-13T13:31:10Z
  Gemini Models	Five Hour Limit Remaining	93%	2026-12-08T04:11:16Z
  Claude and GPT models	Weekly Limit Remaining	61%	2026-12-09T10:02:02Z
  Claude and GPT models	Five Hour Limit Remaining	100%	1970-01-01T00:00:00Z
  ```
- `agy models` → `Fetching available models...` + `<modelId>\t<label>`.
- `agy --model <id> --print "Reply with just OK"` → trả về `OK` (`EXIT=0`, bắt buộc đặt `--model` trước `--print`).
- **Lệnh TUI chính thức** (theo `antigravity.google/docs/cli/reference.md`): `/logout` (ngắt kết nối & xóa token khỏi OS Secure Keyring), `/credits` (xem AI Credits), và key `useG1Credits` trong `~/.gemini/antigravity-cli/settings.json`. Không có subcommand CLI `agy login` / `agy logout` chạy ngoài TUI.

### 1.2. 5 Rào chắn Tuân thủ Chính sách Google (Bắt buộc)
1. **100% qua giao diện chính thức của `agy.exe`:** Không gọi internal/undocumented API của Google, không đọc/giải mã OAuth token, cookie hay OS Keyring.
2. **Không xoay vòng tài khoản né Quota (No Account Pooling / Quota Evasion):** Mọi thao tác đăng nhập / `/logout` do người dùng tự thực hiện qua luồng xác thực chính chủ của `agy`.
3. **Thống nhất Chính sách Cache, Cooldown & In-Flight Lock:**
   - **Auto/passive reads (`refresh=0`, mở modal, Status Bar):** dùng **TTL Cache `60s`** (`AUTO_TTL_MS = 60_000`).
   - **Manual user click (`refresh=1`, nút Làm mới):** được phép bỏ qua TTL 60s, nhưng bị chặn bởi **Hard Cooldown `15s`** (`MANUAL_COOLDOWN_MS = 15_000`). Nếu bấm trong vòng `< 15s`, trả về cache kèm `fromCache: true` và `cooldownRemainingSec`.
   - **Auto-refresh sau khi phiên PTY `agy` thoát:** chỉ chạy nếu cache cũ `>= 120s` (`POST_EXIT_TTL_MS = 120_000`).
   - **In-flight Lock (Single-Flight Deduplication):** Dùng `inflightAccountPromise` để nhiều request gọi `getAgyAccountStatus()` đồng thời chỉ spawn **đúng 1 tiến trình `agy usage`**.
4. **Đếm ngược 100% cục bộ (0 Network Request):** Tính toán trên client từ `resetAt` đã nhận.
5. **Chỉ lưu số liệu `%` phi nhạy cảm tại Localhost (`127.0.0.1`):** File `~/.aiclistudio/agy_usage_history.json` không chứa token hay thông tin cá nhân nhạy cảm.

---

## 2. Thiết kế Dữ liệu, Trạng thái & Lưu trữ An toàn

### 2.1. Chuẩn hóa `quotaKey`, `deltaPoints` & `resetState`
- **`quotaKey` cố định** (không phụ thuộc thay đổi văn bản hiển thị):
  - `'gemini_weekly'`, `'gemini_5h'`, `'claude_gpt_weekly'`, `'claude_gpt_5h'` (fallback slugify an toàn nếu có bể mới).
- **`deltaPoints: number | null`**: Chênh lệch **điểm phần trăm** so với mốc snapshot trước đó có cùng `quotaKey` (ví dụ `93` → `86` là `-7`, không gọi là `deltaPct`).
- **Trạng thái `resetState` của từng Quota:**
  - `'full'`: Khi `remainingPct === 100` hoặc `resetAt === '1970-01-01T00:00:00Z'`.
  - `'countdown'`: Khi `resetAt` hợp lệ và `Date.parse(resetAt) > Date.now()`.
  - `'ready'`: Khi `resetAt` hợp lệ và `Date.parse(resetAt) <= Date.now()`.
  - `'unknown'`: Khi `resetAt === null` hoặc `Date.parse(resetAt)` trả về `NaN` (lỗi định dạng / thiếu mốc thời gian).
- **Trạng thái cấp tài khoản (`accountState`):**
  - `'authenticated'` | `'logged_out'` | `'not_installed'` | `'unavailable'` (khi `agy usage` timeout, exit code != 0, hoặc malformed output — phân biệt rạch ròi với `'logged_out'`).

### 2.2. Lưu trữ Lịch sử Usage (`~/.aiclistudio/agy_usage_history.json`)
- **Schema có version:**
  ```json
  {
    "version": 1,
    "entries": [
      {
        "ts": "2026-12-08T07:15:00.000Z",
        "quotas": [
          { "quotaKey": "gemini_5h", "remainingPct": 93, "resetAt": "2026-12-08T04:11:16Z" }
        ]
      }
    ]
  }
  ```
- **Atomic Write:** Luôn ghi ra file tạm `agy_usage_history.json.tmp.<pid>` rồi `fs.renameSync()` sang `agy_usage_history.json`, giữ tối đa `50` entries.
- **Xử lý file JSON hỏng:** Nếu file bị corrupt (`SyntaxError`, sai schema hoặc `version !== 1`), không crash server — đổi tên file hỏng sang `.corrupt.<timestamp>` và khởi tạo lại `{ version: 1, entries: [] }` sạch.

---

## 3. Security Contract & HTTP Error Contract

### 3.1. Security Contract
- Mọi endpoint `/api/cli/agy/*` đều bind `127.0.0.1`, đi qua `AuthService.requireHttpAuth` (`X-AICli-Token`), kiểm tra `Origin`.
- Mọi chuỗi lỗi/stderr từ `agy.exe` trước khi trả về UI hoặc ghi log đều đi qua `redactTranscriptSecrets()`.
- Tuyệt đối không đọc/trả nội dung keyring hay token.

### 3.2. HTTP Error Contract
- `GET /api/cli/agy/account?refresh=0|1`:
  - `200 OK`: Trả `AgyAccountStatus` (`accountState`, `installed`, `loggedIn`, `cliVersion`, `checkedAt`, `fromCache`, `cooldownRemainingSec`, `quotas[]`, `error?`). Kể cả khi `accountState` là `'unavailable'` hoặc `'logged_out'`, vẫn trả `200` kèm trạng thái rõ để UI hiển thị cảnh báo đúng ngữ cảnh.
  - `401 Unauthorized`: Thiếu hoặc sai `X-AICli-Token`.
- `GET /api/cli/agy/usage-history` & `DELETE /api/cli/agy/usage-history`:
  - `200 OK`: `{ version: 1, entries }` / `{ ok: true }`.
  - `401 Unauthorized`: Sai token.
  - `500 Internal Server Error` (`{ error, code }`): Lỗi I/O hệ thống không mong muốn.
- `POST /api/cli/agy/settings/credits` (tùy chọn Phase 3):
  - `200 OK`: Cập nhật `useG1Credits` trong `~/.gemini/antigravity-cli/settings.json` (atomic write, giữ nguyên các key khác).
  - `400 Bad Request`: Tham số không phải boolean.

---

## 4. Giao diện Web UI (Chuẩn `UI_DESIGN_SYSTEM.md`)

Áp dụng trong Tab **Agy** (`CliSettingsModal.tsx`) và **Status Bar** (`App.tsx`):
- **Màu sắc & Typography:**
  - `.modal-card` (`#10151c`), `.quota-card` (`#18202a`), control cao `32px`, `outline: none`, checkbox `#047857` / `#059669`, dark scrollbar `#374151`, **0% emoji**, **100% Inline SVG**.
  - Thanh mức Quota chuẩn token: `> 40%` **`#10b981`** (Emerald), `16–40%` **`#f59e0b`** (Warn), `<= 15%` **`#ef4444`** (Danger).
  - Mọi số `%`, `deltaPoints` (`-7 điểm %`) và đồng hồ đếm ngược (`02g 14p`) dùng `font-variant-numeric: tabular-nums`.
- **Thành phần hiển thị:**
  1. Header tài khoản: Badge trạng thái (`authenticated` / `logged_out` / `unavailable`), phiên bản `agy`, đồng hồ đếm ngược cooldown (nếu `< 15s`), nút **Làm mới**, nút **Đăng nhập** / **Đăng xuất (`/logout`)** qua Agy PTY.
  2. Lưới 2 nhóm Quota (**Gemini Models** & **Claude & GPT Models**), cảnh báo chéo nếu model đang chọn thuộc bể `<= 15%` trong khi bể kia còn nhiều quota.
  3. Checkbox **`useG1Credits`** + nút **`/credits`** (Phase 3) + Nhật ký 5–10 mốc tiêu hao gần nhất + nút **Xóa lịch sử**.
  4. **Status Bar:** Badge quota đổi màu `warn`/`danger` khi `<= 20%`, tooltip giờ hồi chi tiết.

---

## 5. Lộ trình Chia Phase & Kế hoạch Kiểm thử

### Phase 1 — Backend Core, Cache/Lock & Lịch sử Usage
- Cập nhật `parseAgyUsageLines()`, `quotaKey`, `resetState` (`full | countdown | ready | unknown`), `accountState` (`authenticated | logged_out | not_installed | unavailable`).
- Thêm TTL 60s, Hard Cooldown 15s, In-flight Lock, `agy_usage_history.json` (schema v1 + atomic write + corrupt recovery) và `deltaPoints`.
- Thêm routes `GET /api/cli/agy/account?refresh=0|1`, `GET/DELETE /api/cli/agy/usage-history`.

### Phase 2 — Giao diện Tab Agy, Live Countdown & Status Bar
- Cập nhật `CliSettingsModal.tsx` + `App.tsx` + `index.css` theo đúng chuẩn `UI_DESIGN_SYSTEM.md` (`#10b981`, `#f59e0b`, `#ef4444`, `tabular-nums`, `32px`, 0 emoji).
- Đồng hồ đếm ngược local mỗi 30 giây, nhật ký usage, cảnh báo bể quota thấp & auto-refresh sau phiên `agy` (`>= 120s`).

### Phase 3 — TUI Login/Logout, `useG1Credits` & `/quota` Telegram
- Nút **Đăng nhập Google** / **Đăng xuất (`/logout`)** qua Agy PTY + modal xác nhận `.modal-card`.
- Checkbox `useG1Credits` + nút `/credits`.
- Lệnh `/quota` trên Telegram Bridge (dùng chung cache 60s, 0 spam).

### Ma trận Kiểm thử Unit Tests (`tests/unit/cliSettings.test.ts`)
1. **Timeout & CLI lỗi:** `agy usage` timeout / exit code != 0 / stderr → trả `accountState: 'unavailable'` + redact secrets, không nhầm thành `logged_out`.
2. **Concurrency (In-flight Lock):** Gọi `getAgyAccountStatus()` 5 lần song song → runner chỉ thực thi **đúng 1 lần**.
3. **Cache & Cooldown:** `refresh=0` trong 60s trả cache; `refresh=1` trong 15s trả cache kèm `cooldownRemainingSec > 0`.
4. **Timezone & Reset States:** Test mốc `Z`, `+07:00`, `1970-01-01T00:00:00Z` (`'full'`), tương lai (`'countdown'`), quá khứ (`'ready'`), `'invalid'` / `null` (`'unknown'`).
5. **Malformed Output & Corrupt JSON:** Output rác trả `unavailable`; file `agy_usage_history.json` hỏng được khôi phục sạch không crash; `deltaPoints` tính đúng dấu âm/dương theo `quotaKey`.

---

### Definition of Done (DoD)
- [ ] Pass toàn bộ unit tests mới cho timeout, CLI error, concurrency, cache/cooldown, timezone, malformed output và corrupt JSON.
- [ ] `npm run build` (`shared`, `server`, `client`) và `npm test` pass 100% (0 lỗi, 0 test skip).
- [ ] Kiểm tra UI Tab Agy & Status Bar tuân thủ `UI_DESIGN_SYSTEM.md` (đúng 3 mã màu `#10b981`/`#f59e0b`/`#ef4444`, `tabular-nums`, control `32px`, 0 emoji).
- [ ] Xác nhận không có polling nền spam Google và không đọc/lưu bất kỳ OAuth token nào.
