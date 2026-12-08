# Kế hoạch Tối ưu Hiệu năng Load Model, Custom CLI & Provider Profiles (`AICliStudio`)

> **Mục tiêu:** Làm Settings mở nhanh, không bị phụ thuộc vào các lệnh Agy/CLI chậm; bổ sung Custom CLI và Provider Profiles theo kiến trúc registry, an toàn, có thể hot-reload; không làm hỏng PTY đang chạy, Agy handoff, Telegram Bridge hoặc các luồng CLI built-in.
>
> **Nguyên tắc triển khai:** Chia nhỏ theo phase, đo trước/sau, ưu tiên backward-compatible, không hứa latency cố định với endpoint Internet, mọi thay đổi phải chạy `npm run build` và `npm test`.

---

## 1. Hiện trạng và các điểm nghẽn đã xác nhận

1. `CliSettingsModal.tsx` đang dùng `Promise.all` cho Settings local cùng dữ liệu Agy chậm. Vì vậy JSON/TOML local phải chờ `agy usage`, `agy models` và conversations.
2. `/api/cli/status` gọi `detectAvailability()` của ba adapter mỗi lần, chưa có TTL hoặc deduplicate request đang chạy.
3. `listAgyModels()` trả `[]` khi lỗi; `getAgyAccountStatus()` trả object có trường `error`. Cache phải phân biệt kết quả thành công với cả hai dạng lỗi này.
4. `CliId` hiện là union ba giá trị. Không chỉ type mà nhiều luồng runtime còn hard-code: `VALID_CLIS`, dropdown của `App.tsx`, test CLI và kiểu response status.
5. `testCliConnection()` hiện coi mọi CLI không phải `claude`/`codex` là Agy. Chỉ đổi `CliId` thành `string` sẽ làm Custom CLI chạy nhầm nhánh Agy.
6. `PtySessionManager` đã có registry adapter nhưng API/UI chưa dùng registry làm nguồn dữ liệu động.
7. Probe URL do người dùng nhập sẽ tạo rủi ro SSRF; API key có thể lộ qua file, log, lỗi hoặc response nếu chỉ “che” ở GET.
8. `POST /api/cli/profiles` chưa đủ để diễn tả thao tác Apply Profile vào config của Codex/Claude hoặc chỉ áp dụng theo session.

---

## 2. Kiến trúc mục tiêu

### 2.1. Tách rõ ba lớp

- **CLI Adapter:** chương trình chạy PTY, version, availability, launch args, model flag, capabilities.
- **Provider Profile:** endpoint, protocol, model, secret reference và mapping vào một CLI.
- **Connection Test:**
  - `fast`: kiểm tra executable hoặc HTTP `/models`.
  - `deep`: chạy prompt thực tế qua adapter tương ứng.

Không dùng một API test chung rồi đoán CLI bằng `if/else`. Mỗi adapter phải tự khai báo capabilities và cách test.

### 2.2. Registry là nguồn dữ liệu duy nhất

- Giữ `BuiltinCliId = 'codex' | 'claude' | 'agy'` cho các hành vi đặc thù.
- Đổi `CliId` public thành branded/string đã validate runtime.
- Thêm `CliRegistry`/các hàm:
  - `listAdapters()`
  - `getAdapter(id)`
  - `isRegistered(id)`
  - `listCliMetadata()`
- `CliMetadata` gồm `id`, `name`, `kind`, `capabilities`, `defaultModel`, `enabled`.
- Preferences, tạo session, test, Telegram và UI đều validate bằng registry; chỉ các luồng Agy handoff mới kiểm tra `id === 'agy'`.

### 2.3. Vòng đời hot-reload

- Thêm/sửa CLI: validate rồi register/replace adapter.
- Tắt/xóa CLI: không mở PTY mới; PTY đang chạy vẫn giữ adapter/config cũ và chạy đến khi kết thúc.
- Không kill hoặc migrate session hiện tại khi đổi cấu hình.
- Không cho xóa built-in CLI; chỉ cho chỉnh phần cấu hình được phép.
- Nếu ID đang được dùng làm default, khi disable/delete phải chọn fallback built-in hợp lệ.

---

## 3. Phase 0 — Baseline, contract và đo hiệu năng

### 3.1. Đo trước khi sửa

Ghi các mốc riêng trong UI/server:

- Thời gian nhận `cli/settings`.
- Thời gian hiển thị modal usable.
- Thời gian từng request `cli/status`, `agy/account`, `agy/models`, conversations.
- Cache hit/miss, số request đồng thời và thời gian probe.
- Số session đang chạy khi hot-reload adapter.

Không dùng một con số tổng hợp để kết luận. Mục tiêu baseline phải ghi trong test hoặc log debug, không commit log nhạy cảm.

### 3.2. Chốt contract dùng chung

Bổ sung kiểu shared:

```ts
interface CliMetadata {
  id: string;
  name: string;
  kind: 'builtin' | 'custom';
  enabled: boolean;
  capabilities: {
    modelSelection: boolean;
    resume: boolean;
    fastTest: boolean;
    deepTest: boolean;
  };
}

interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  models: Array<{ id: string; label?: string }>;
  errorCode?: 'TIMEOUT' | 'UNAUTHORIZED' | 'INVALID_ENDPOINT' | 'NETWORK_ERROR';
  error?: string;
}
```

Không trả secret trong bất kỳ response hoặc error message nào.

---

## 4. Phase 1 — Tối ưu Settings và cache

### 4.1. Progressive UI

Trong `CliSettingsModal.tsx`:

1. Hiển thị khung modal ngay; bật phần chỉnh sửa local khi `getCliSettings()` xong. CLI metadata chỉ bổ sung từ Release 2 và không chặn phần Settings local.
2. Tải các block độc lập sau đó: status, Agy account, Agy models, conversations.
3. Mỗi block có trạng thái `loading`, `ready`, `error`, nút retry riêng.
4. Chỉ gọi dữ liệu Agy khi tab Agy được mở hoặc người dùng bấm refresh.
5. Khi đóng modal, hủy/ignore response cũ bằng `AbortController` hoặc request generation để tránh setState lên modal đã đóng.
6. Không dùng `Promise.all` cho các dữ liệu không bắt buộc để render ban đầu.

### 4.2. TTL cache phía server

Tạo cache dùng chung có:

- TTL theo key.
- `inFlight` promise để deduplicate request đồng thời.
- `refresh=1` chỉ dành cho quyền refresh hợp lệ và không phá cache của request khác ngoài ý muốn.
- Timestamp, hit/miss và lỗi không chứa secret.
- Không cache kết quả lỗi dưới dạng dữ liệu thành công.

TTL khởi đầu:

- Agy models: 5 phút.
- Agy account/usage: 60 giây.
- CLI availability/status: 30 giây.
- Conversations: cache ngắn hoặc phân trang; không cache vô thời hạn.

Khi save/delete custom CLI hoặc thay đổi executable: invalidate `cli/status`. Khi logout/login Agy: invalidate account và models.

### 4.3. API status động (Release 2)

Đổi `/api/cli/status` từ ba key cố định sang response dạng:

```ts
{ items: Record<string, CliAvailability> }
```

Có thể giữ tạm `codex`, `claude`, `agy` trong một release để backward compatibility, nhưng client mới phải dùng `items` và có test migration.

---

## 5. Phase 2 — Custom CLI MVP an toàn

### 5.1. Cấu hình

Lưu tại `~/.aiclistudio/custom_clis.json`, validate bằng schema runtime:

```ts
interface CustomCliDefinition {
  id: string;
  name: string;
  command: string;
  args: string[];
  modelFlag?: string;
  defaultModel?: string;
  models?: string[];
  envVars?: Record<string, string>;
  testArgs?: string[];
  enabled: boolean;
}
```

`baseUrl` không đặt trong Custom CLI nếu chưa có cơ chế provider profile rõ ràng; tránh trộn hai khái niệm.

Validation bắt buộc:

- ID slug, độ dài giới hạn, không trùng built-in.
- `command` và từng arg là dữ liệu argv, **không chạy qua shell**.
- MVP chỉ cho `.exe` trực tiếp. Nếu nhập tên trong PATH, resolve thành đường dẫn tuyệt đối và hiển thị để người dùng xác nhận trước khi lưu; không tự resolve lại sang binary khác lúc chạy. `.cmd`, `.bat`, `.ps1` phải có adapter/launcher riêng và policy rõ ràng ở phase sau.
- Custom CLI là quyền chạy chương trình cục bộ, không phải sandbox. Chỉ tạo/sửa và chạy test tùy chỉnh từ UI quản trị đã xác thực; không cho Telegram tạo/sửa định nghĩa hay truyền command/argv tùy ý. Kiểm tra trạng thái tự động chỉ resolve executable, không tự chạy `testArgs`.
- `envVars` chỉ cho allowlist key; không ghi API key thô vào log.
- Giới hạn độ dài command/args/model và số lượng model.

### 5.2. `CustomCliAdapter`

Tạo `server/src/adapters/CustomCliAdapter.ts`:

- `detectAvailability()` chỉ kiểm tra executable đã cấu hình. `testArgs` hoặc `--version` chỉ chạy khi người dùng bấm Test, với timeout và `windowsHide: true`.
- `buildPtyLaunchConfig()` dùng argv trực tiếp, `buildWhitelistedPtyEnv()` và environment được sanitize.
- `testConnection(mode)` không fallback sang Agy.
- Model flag chỉ thêm khi adapter khai báo `modelFlag` và model đã qua validation.
- Không hỗ trợ resume/handoff nếu custom adapter chưa khai báo capability.

### 5.3. API và UI

- `GET/POST/PUT/DELETE /api/cli/custom`.
- `GET /api/cli/metadata` hoặc dùng response registry trong `/api/cli/status`.
- UI dropdown lấy từ metadata động, không còn mảng `['codex', 'claude', 'agy']` hard-code.
- Sửa/xóa có confirm; lỗi validation hiển thị theo field.
- Không cho đổi ID khi CLI đang được dùng làm default nếu chưa có migration rõ ràng.

---

## 6. Phase 3 — Provider Profiles và probe model

### 6.1. Profile data model

Lưu profile tại `~/.aiclistudio/model_profiles.json`, nhưng secret phải tách khỏi profile:

```ts
interface ModelProfile {
  id: string;
  name: string;
  protocol: 'openai-compatible' | 'anthropic-compatible' | 'ollama' | 'custom';
  baseUrl: string;
  model?: string;
  auth: {
    type: 'none' | 'env';
    envKey?: string;
  };
  targetCli: string;
  enabled: boolean;
}
```

- Không lưu API key plaintext trong profile nếu có thể dùng environment/secret store.
- Nếu bắt buộc lưu local secret, mã hóa/khóa quyền file và tuyệt đối không trả lại secret.
- Không log request headers, URL có query secret, body hoặc error chứa key.

### 6.2. Probe an toàn

`POST /api/cli/probe-models`:

- Timeout 5 giây, giới hạn response body và số model.
- Chỉ cho `https` từ xa; cho `http://127.0.0.1`/`localhost` có chủ đích cho Ollama/LM Studio.
- Parse URL và validate scheme/host/port.
- Chặn địa chỉ private/link-local/metadata mặc định. Kiểm tra IP thực tế dùng để kết nối để tránh DNS đổi đích giữa lúc kiểm tra và lúc gọi; không follow redirect. Ngoại lệ loopback chỉ dành cho endpoint local đã xác nhận.
- Không cho client tùy ý truyền header name; server tự chọn `Authorization` hoặc `x-api-key` theo preset.
- Hỗ trợ `/models` và `/v1/models` theo protocol, nhưng không thử hàng loạt URL không kiểm soát.
- Trả mã lỗi chuẩn: timeout, 401/403, invalid endpoint, network error, response invalid.
- “`< 300ms`” chỉ là mục tiêu cho localhost/cache hit; endpoint Internet nghiệm thu theo timeout và UX không block.

### 6.3. Apply Profile

Bổ sung rõ API:

- `POST /api/cli/profiles/:id/apply` với target CLI và scope `session | persistent`.
- `session`: truyền `profileId` khi tạo PTY mới; server kiểm tra profile còn bật và tương thích với adapter. Không thay đổi cấu hình global hay tạo trạng thái “áp dụng cho lần mở tiếp theo” dùng chung giữa các tab.
- `persistent`: backup trước, ghi file nguyên tử, giữ quyền file, validate lại sau khi ghi.
- Không tự sửa config Codex/Claude nếu chưa xác định format/provider mapping tương thích.
- Apply profile không làm gián đoạn PTY đang chạy.

---

## 7. Cập nhật test kết nối

`POST /api/cli/test` nhận:

```ts
{ cli: string; model?: string; mode: 'fast' | 'deep'; profileId?: string }
```

- `fast`:
  - built-in: kiểm tra executable/config phù hợp.
  - provider profile: probe model endpoint.
  - custom CLI: chạy `testArgs` hoặc `--version`, không gửi prompt.
- `deep`: gọi adapter tương ứng với timeout, stdin đóng đúng cách, redact output.
- Không chạy prompt LLM mặc định nếu người dùng chưa chọn deep test.
- Trả `latencyMs`, `mode`, `cli`, `model`, mã lỗi ổn định; không trả secret.

---

## 8. UI theo `UI_DESIGN_SYSTEM.md`

- Giữ `.modal-backdrop` + `.modal-card`, không dùng `.modal-panel`.
- Dark Slate `#090d12/#10151c/#18202a`, accent `#10b981`, warning `#f59e0b`.
- 100% inline SVG, 0 emoji, input/select/button cao 32px, `outline: none` theo design system.
- Checkbox/radio dùng style chuẩn `#047857/#059669`.
- Tab Custom CLI và Provider Profiles có loading/error/empty state riêng.
- Khi chọn CLI không hỗ trợ model/resume, ẩn hoặc disable control tương ứng thay vì để thao tác lỗi.
- Không unmount `TerminalView`; thay đổi dropdown chỉ áp dụng cho session mới.

---

## 9. Kiểm thử bắt buộc

### Unit/integration

1. Cache TTL: hit, miss, expired, force refresh, deduplicate in-flight, không cache lỗi sai dạng.
2. Progressive API: modal usable trước Agy; retry độc lập; abort stale request.
3. Registry: register/replace/disable/delete; không ảnh hưởng PTY hiện tại; không xóa built-in.
4. `CustomCliAdapter`: argv không qua shell, timeout, executable không tồn tại, model flag, env allowlist, command injection/path traversal.
5. API validation: slug, duplicate ID, giới hạn input, default CLI fallback.
6. `probeModelsEndpoint`: `/models`, `/v1/models`, 401, timeout, malformed JSON, redirect, SSRF/private IP, response quá lớn.
7. Secret hygiene: key không xuất hiện trong response, log, thrown error, cache hoặc snapshot.
8. `testCliConnection`: fast/deep cho từng adapter; custom không rơi vào nhánh Agy; stdin đóng.
9. Regression: Agy handoff, Telegram chọn CLI, CLI switch, session restore, max concurrent WS.

### Build và acceptance

- `npm run build` pass.
- `npm test` pass 100%.
- Mở Settings hiển thị phần local không phụ thuộc Agy.
- Cache hit không spawn lại CLI trong TTL.
- Nhiều request status đồng thời chỉ thực hiện một detect cho mỗi key.
- Thêm Custom CLI xong xuất hiện ở dropdown mà không restart server.
- Xóa/disable Custom CLI không làm PTY đang chạy bị kill.
- Fast test không tiêu tốn token; deep test mới gọi model.
- Profile key không lộ trong UI/API/log.

---

## 10. Thứ tự triển khai và phạm vi release

### Release 1 — Tối ưu an toàn, không đổi kiến trúc CLI

- Baseline metrics.
- Progressive Settings UI.
- TTL + in-flight dedup + invalidation.
- Dynamic status response với compatibility layer.
- Fast/deep test cho built-in CLI.

### Release 2 — Custom CLI MVP

- Registry metadata và status động với lớp tương thích.
- `CustomCliDefinition` + schema validation.
- `CustomCliAdapter` executable trực tiếp.
- API/UI CRUD + hot-reload không ảnh hưởng PTY đang chạy.
- Test và regression Telegram/session.

### Release 3 — Provider Profiles

- Profile không lưu secret plaintext.
- Probe an toàn có SSRF policy.
- Auto-fetch models.
- Apply theo session trước; persistent apply chỉ sau khi xác nhận mapping Codex/Claude.
- Fast/deep test theo adapter; trong giai đoạn chuyển tiếp, giữ hành vi cũ cho client chưa truyền `mode`, UI mới luôn gửi `mode` rõ ràng.

### Chưa làm trong kế hoạch MVP

- Không cam kết hỗ trợ mọi CLI/format/provider ngay lập tức.
- Không chạy `.cmd`/`.ps1` tùy ý qua shell.
- Không sửa trực tiếp database Antigravity.
- Không migrate hoặc kill PTY đang chạy khi đổi profile/adapter.
- Không tự động ghi đè config người dùng nếu chưa backup và có xác nhận.

---

## 11. Files dự kiến thay đổi

- `shared/src/protocol.ts`: `BuiltinCliId`, `CliId`, metadata/capabilities.
- `server/src/adapters/types.ts`, `PtyCliAdapter.ts`, `CustomCliAdapter.ts`, `envBuilder.ts`.
- `server/src/pty/PtySessionManager.ts`: registry động và lifecycle.
- `server/src/services/cliSettingsService.ts`: cache, fast/deep test, secret redaction.
- `server/src/services/customCliService.ts`, `modelProfileService.ts`, `probeModelsService.ts`.
- `server/src/http/routes.ts`: metadata, custom CLI, profile, probe, test mode.
- `server/src/index.ts`: load/register custom adapters lúc startup.
- `client/src/api.ts`, `App.tsx`, `CliSettingsModal.tsx`, `index.css`.
- Tests tương ứng trong `server/src/**/*.test.ts`, `client/src/**/*.test.ts` nếu có.

**Điều kiện bắt đầu:** Release 1 chỉ cần baseline và contract cache/UI; không phải chờ thiết kế Custom CLI hoặc Provider. Chốt policy thực thi trước Release 2, policy secret/SSRF và bảng tương thích adapter/provider trước Release 3. Không gộp ba release vào một PR.
