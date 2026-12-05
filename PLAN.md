# Kế Hoạch Triển Khai AICliStudio (v4 — Giao Thức WS, Vòng Đời Phiên, Bảo Mật & Dọn Tiến Trình)

> **Ngày lập & kiểm chứng môi trường:** `2026-12-02`
> **Tài liệu tham chiếu:** `E:\REPO_GITHUB\thuvien_kienthuc.txt`, đặc tả `node-pty` (Windows ConPTY & flow control), tài liệu `xterm.js` flow control, và kiểm tra trực tiếp CLI trên máy cục bộ.

### Thay đổi so với v3
| # | Nội dung bổ sung / sửa |
| :-- | :--- |
| 1 | Thêm cơ chế **chọn workspace** (ô nhập đường dẫn + API duyệt thư mục phía server) và làm rõ `workspaceGuard` **không phải sandbox** cho CLI. |
| 2 | Thêm **Mục 6: Giao thức WebSocket & Vòng đời phiên** (message types, state machine, ring buffer replay, takeover, heartbeat, giới hạn). |
| 3 | Chốt flow control: **chỉ dùng Watermark pause/resume** (bỏ phương án ACK), với `paused = clientPaused \|\| socketPaused`. |
| 4 | Bảo mật: thêm kiểm tra `Host` (chống DNS rebinding), cơ chế **ticket** một lần cho WS, token qua URL hash, bảo vệ HTTP API (CSRF), CSP. |
| 5 | Tách rõ chính sách **env**: whitelist khi truyền vào PTY; che secret chỉ áp dụng cho **log/API**; output PTY không bao giờ ghi log. |
| 6 | Thêm **pid registry + quét mồ côi** khi khởi động lại; nút **Shutdown server** trong UI thay cho "modal tắt server" không khả thi. |
| 7 | Sửa kiểu dữ liệu adapter (`ProcessLaunchConfig`, `ResumeTarget`, `StructuredEvent`), bổ sung `shared/`, `ws/`, `logger/`, `tests/`, npm workspaces. |
| 8 | Tách Milestone 2 thành 2 (Multi-CLI + Composer / Multi-tab + Split + Resume); đánh số lại thành 5 Milestone. |
| 9 | Bổ sung test `workspaceGuard` đặc thù Windows, giới hạn payload, takeover, replay, orphan sweep. |
| 10 | POC 1 bổ sung ExecutionPolicy cho `.ps1` và phương án dự phòng khi `node-pty` không có prebuilt cho Node 24. |

---

## 1. Mục tiêu & Phạm vi (Goals & Non-Goals)

### Mục tiêu
Xây dựng ứng dụng web chạy cục bộ (`localhost`) giúp kết nối và điều khiển các AI Coding CLI đã cài sẵn trên máy (**Codex CLI**, **Claude Code CLI**, **Antigravity `agy` CLI**) với trải nghiệm terminal chuẩn + không gian hỗ trợ viết prompt và xem code hiện đại.

### Ngoài phạm vi của MVP (Non-Goals trong Milestone 1)
Để tránh dàn trải và đảm bảo độ ổn định của lõi PTY trên Windows, **MVP KHÔNG bao gồm**:
* ❌ Hỗ trợ đồng thời cả 3 CLI ngay từ đầu (MVP chỉ chạy **1 CLI đầu tiên: Codex**).
* ❌ Multi-tab, Split view nhiều cửa sổ terminal song song.
* ❌ File Explorer, Monaco Editor, Git Diff Viewer.
* ❌ Structured Chat Card (`--output-format stream-json`).
* ❌ Truy cập từ xa qua mạng LAN / Internet / PWA mobile.
* ❌ Chế độ tự động bỏ qua quyền (`--dangerously-skip-permissions` / bypass) — MVP giữ nguyên prompt xác nhận quyền gốc của CLI trong terminal.
* ❌ Sandbox cho tiến trình CLI. **Lưu ý quan trọng:** CLI chạy cùng quyền OS của người dùng; `workspaceGuard` chỉ bảo vệ các thao tác file/lệnh do **chính ứng dụng** thực hiện, **không** giới hạn được những gì CLI tự làm.

---

## 2. Định nghĩa MVP & Các Giả Định (Milestone 1)

### Phạm vi MVP
1. Khởi chạy server Node.js cục bộ (`127.0.0.1`), in URL kèm token ra console và tự mở giao diện Web UI.
2. Cho phép chọn **1 thư mục workspace** hợp lệ trên máy (xem cơ chế ở Mục 5.3).
3. Mở **1 phiên PTY duy nhất** chạy **Codex CLI** trong workspace đó.
4. Gửi phím/lệnh, paste nhiều dòng, hiển thị đầy đủ output ANSI/Unicode (tiếng Việt), đồng bộ kích thước (`resize`), và đóng phiên sạch sẽ.
5. Có hộp thoại xác nhận cho các thao tác hủy tiến trình ở cấp ứng dụng: **Kill phiên** đang chạy và **Shutdown server** (nút trong UI) khi còn phiên sống. Nếu người dùng tắt server bằng `Ctrl+C` ở console, server xác nhận ngay tại console (y/N) khi còn phiên sống. Các quyền thao tác file/lệnh của AI vẫn do prompt gốc của CLI trong terminal quyết định.

### Giả định kỹ thuật
* Ứng dụng chạy đơn người dùng trên máy Windows 10/11 (hỗ trợ Windows ConPTY).
* Người dùng đã cài đặt và đăng nhập sẵn các CLI mục tiêu (`codex`, `claude`, `agy`) ở cấp hệ thống.

---

## 3. Tech Stack & Vận Hành Dự Án

### Lựa chọn công nghệ chính thức
* **Backend:** Node.js (`v24.22.3` ghi nhận ngày lập — xác nhận lại bằng `node -v`; khai báo `engines` trong `package.json`), TypeScript, `Express` (HTTP API & static serving), `ws` (WebSocket), `node-pty` (Windows ConPTY). Đủ nhẹ cho mô hình 1 người dùng / vài phiên local, không dùng message broker phức tạp.
* **Frontend:** **React + TypeScript + Vite + Tailwind CSS** kết hợp **`@xterm/xterm`** (`FitAddon`, `WebLinksAddon`, `SearchAddon`).
  * Giữ dữ liệu PTY ở dạng binary (`Uint8Array`) truyền thẳng vào `term.write(uint8Array)` (xterm.js hỗ trợ nhận `Uint8Array` và decode UTF-8 trực tiếp, tránh chuyển đổi string lặp lại). WebSocket phía trình duyệt đặt `binaryType = 'arraybuffer'`.
  * **Monaco Editor** chỉ đưa vào từ Milestone 4 và **lazy-load** khi người dùng mở khung xem/sửa code để giữ bundle MVP gọn nhẹ.
* **Kiểm thử tự động:** `Vitest` (unit/integration test cho Adapter, `workspaceGuard`, WebSocket auth/lifecycle, protocol) + `Playwright` (E2E kiểm tra render terminal & resize; dùng DOM renderer hoặc hook đọc `term.buffer` ở chế độ test vì khó assert trên canvas).

### Cấu trúc thư mục dự kiến (npm workspaces)
```text
AICliStudio/
├── PLAN.md
├── package.json                 # npm workspaces: shared, server, client
├── tsconfig.base.json
├── shared/
│   └── protocol.ts              # Kiểu message WS, close codes, giới hạn — dùng chung server & client
├── server/
│   ├── package.json             # chứa node-pty (native) — chỉ server phụ thuộc
│   ├── tsconfig.json
│   ├── index.ts                 # Entrypoint, bind 127.0.0.1, sinh session token, in URL, xử lý shutdown
│   ├── config/                  # Cấu hình port, timeout, allowedRoots/denylist, env whitelist, CLI version registry
│   ├── logger/
│   │   └── logger.ts            # Log có cấu trúc, rotation, redaction secret (KHÔNG ghi output PTY)
│   ├── security/
│   │   ├── auth.ts              # Session token, ticket WS một lần, kiểm tra Host/Origin cho HTTP & WS
│   │   └── workspaceGuard.ts    # Path containment, chặn traversal & symlink/junction escape, denylist
│   ├── http/
│   │   ├── routes.ts            # /api/sessions, /api/fs/dirs, /api/cli/status, /api/ws-ticket, /api/shutdown
│   │   └── static.ts            # Serve client build + security headers (CSP, Referrer-Policy)
│   ├── ws/
│   │   └── WsGateway.ts         # Upgrade, auth, heartbeat, takeover, giới hạn payload, định tuyến frame
│   ├── pty/
│   │   ├── PtySessionManager.ts # Vòng đời + state machine, ring buffer, flow control, process-tree cleanup
│   │   ├── windowsSpawn.ts      # Wrapper xử lý .ps1 vs .exe, quoting, ExecutionPolicy, UTF-8 trên Windows
│   │   └── processRegistry.ts   # pid registry (~/.aiclistudio/run) + quét tiến trình mồ côi khi khởi động
│   ├── adapters/
│   │   ├── types.ts             # CliId, ProcessLaunchConfig, ResumeTarget, CliAvailability
│   │   ├── PtyCliAdapter.ts     # Interface riêng cho Interactive PTY Mode
│   │   ├── StructuredCliAdapter.ts # (Milestone 5) Interface riêng cho Headless/JSON Mode
│   │   ├── CodexAdapter.ts
│   │   ├── ClaudeAdapter.ts
│   │   └── AgyAdapter.ts
│   └── services/                # (Milestone 4) FileService, GitService
├── client/                      # React + Vite + Tailwind + xterm.js
│   ├── package.json
│   └── src/
│       ├── terminal/            # TerminalView, wsClient, flow control phía browser
│       └── ...
└── tests/
    ├── unit/                    # workspaceGuard, auth, protocol, adapters
    ├── integration/             # WS lifecycle, takeover, reconnect, flow control
    └── e2e/                     # Playwright
```

### Vận hành, Cấu hình & Log
* **Chạy local:** `npm run dev` (dev mode) hoặc `npm start` (build Vite + serve qua Express tại `http://127.0.0.1:3456`). Nếu port đã bị chiếm: báo lỗi rõ ràng (hoặc thử port kế tiếp nếu bật `autoPort`), không âm thầm bind chỗ khác. Chỉ cho phép **1 instance server** tại một thời điểm (lock file trong `~/.aiclistudio/run/`).
* **Cấu hình:** Lưu tại `~/.aiclistudio/config.json` (danh sách workspace gần đây, CLI paths, timeout, `allowedRoots`, danh sách env pass-through). Không lưu API key/secret của CLI.
* **Log:** Ghi tại `~/.aiclistudio/logs/server.log` với log rotation, định dạng có cấu trúc. **Tự động che** mọi biến môi trường/giá trị nhạy cảm (`*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`) trước khi ghi. **Dữ liệu vào/ra của PTY tuyệt đối không được ghi log.**

---

## 4. Kiến Trúc Phân Lớp & Tách Biệt Giao Thức Phiên

### Nguyên tắc tách chế độ (Không trộn lẫn PTY và Stream-JSON)
Hai chế độ chạy CLI được thiết kế thành **2 kiểu phiên, 2 giao thức và 2 interface adapter hoàn toàn độc lập**:

| Tiêu chí | Chế độ 1: Interactive PTY Mode (`PtyCliAdapter`) | Chế độ 2: Headless / Structured Mode (`StructuredCliAdapter` — Milestone 5) |
| :--- | :--- | :--- |
| **Bản chất** | Terminal tương tác nguyên bản (`node-pty` + ConPTY) | Chạy tiến trình không tương tác (`child_process.spawn`) |
| **Dữ liệu trao đổi** | **Binary frames** hai chiều (output ANSI/VT: server→client; phím/paste: client→server) + **JSON text frames** cho control | Sự kiện JSON có cấu trúc (`stdout` NDJSON + `stderr`) |
| **Input** | Phím bấm thô, paste, signal (`Ctrl+C`), resize (`cols`, `rows`) | Prompt text / JSON message theo lượt |
| **UI hiển thị** | `xterm.js` Terminal Canvas | Chat Cards (Thinking / Tool Call / Diff / Code Block) |
| **Ví dụ cờ CLI** | `codex`, `claude`, `agy` | `claude -p --output-format stream-json`, `codex exec`, `agy -p` |

### Hợp đồng Adapter tách biệt (`PtyCliAdapter` vs `StructuredCliAdapter`)

```ts
// server/adapters/types.ts
export type CliId = 'codex' | 'claude' | 'agy';

export type ResumeTarget =
  | { kind: 'latest' }
  | { kind: 'id'; id: string };

export interface CliAvailability {
  available: boolean;
  version?: string;
  path?: string;
  versionWarning?: string;
  error?: string;
}

// Dùng chung cho cả PTY và Structured (không đặt tên theo Pty để tránh nhầm lẫn)
export interface ProcessLaunchConfig {
  command: string;               // Đường dẫn tuyệt đối tới .exe, powershell.exe hoặc cmd.exe
  args: string[];                // Tham số đã escape an toàn
  cwd: string;                   // Đã qua workspaceGuard
  env: Record<string, string>;   // Base whitelist + pass-through cấu hình được (xem Mục 5.5), UTF-8
}
export type PtyLaunchConfig = ProcessLaunchConfig;

// Dùng từ Milestone 1–4
export interface PtyCliAdapter {
  readonly id: CliId;
  readonly supportsModelFlag: boolean;
  readonly supportsResume: boolean;
  detectAvailability(): Promise<CliAvailability>;
  buildPtyLaunchConfig(options: {
    cwd: string;
    model?: string;
    resume?: ResumeTarget;
  }): PtyLaunchConfig;
}

// Sơ bộ — chốt schema cuối ở Milestone 5 sau khi khảo sát output thật của từng CLI
export type StructuredEvent =
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id?: string; name: string; input: unknown }
  | { type: 'tool_result'; id?: string; output: unknown; isError?: boolean }
  | { type: 'result'; summary?: string; costUsd?: number }
  | { type: 'error'; message: string }
  | { type: 'raw'; line: string };       // Dòng không parse được — giữ nguyên để debug

// Dùng từ Milestone 5 (tách hẳn, không ép adapter nào cũng phải cài đặt cả 2)
export interface StructuredCliAdapter {
  readonly id: CliId;
  detectAvailability(): Promise<CliAvailability>;
  buildStructuredLaunchConfig(options: {
    cwd: string;
    prompt: string;
    model?: string;
    resume?: ResumeTarget;
  }): ProcessLaunchConfig;
  parseStructuredEvent(rawLine: string): StructuredEvent | null;
}
```

### Theo dõi phiên bản CLI (Version Tracking)
* Phiên bản ghi nhận khi lập kế hoạch ngày `2026-12-02` (**chạy lại `--version` trước khi bắt đầu POC để xác nhận**):
  * `codex-cli 0.172.0` (`codex.ps1`)
  * `Claude Code 2.1.139` (`claude.ps1`)
  * `agy.exe 1.0.10` (`agy.exe`)
* `detectAvailability()` chạy `<cli> --version`, so sánh với `testedVersionRange` trong registry để cảnh báo sớm trên UI nếu CLI vừa cập nhật làm thay đổi flag.

---

## 5. Mô Hình Bảo Mật (Security Model)

Vì `node-pty` chạy tiến trình con với **cùng quyền OS của người dùng hiện tại**, mọi bề mặt tiếp xúc (HTTP, WebSocket, Workspace, Process) phải được khóa chặt.

### 5.1. Network Binding & Header Validation
* Server mặc định **chỉ bind `127.0.0.1`**. Không bind `0.0.0.0` trừ khi người dùng bật cờ cấu hình tường minh và chấp nhận cảnh báo.
* **Kiểm tra `Host`** cho mọi request HTTP/WS: chỉ chấp nhận `127.0.0.1:<port>` hoặc `localhost:<port>` (chống **DNS rebinding**; Origin check đơn lẻ là không đủ).
* **Kiểm tra `Origin`** cho WebSocket: bắt buộc có và chỉ chấp nhận `http://127.0.0.1:<port>` hoặc `http://localhost:<port>`; thiếu Origin → từ chối (trình duyệt luôn gửi Origin khi mở WS).
* Không bật CORS (không trả `Access-Control-Allow-*`).

### 5.2. Xác thực: Session Token & WS Ticket
* Mỗi lần server khởi động, sinh **Session Token ngẫu nhiên 256-bit** (CSPRNG). Token **không** lưu ra đĩa.
* **Chuyển token vào trình duyệt:** server mở `http://127.0.0.1:<port>/#token=<token>` (và in URL này ra console). Client đọc token từ **URL hash** (hash không gửi lên server, không lộ qua `Referer`), lưu vào `sessionStorage` (sống qua F5, mất khi đóng tab), rồi `history.replaceState` để xóa token khỏi thanh địa chỉ.
* **Mọi HTTP API** yêu cầu header tùy chỉnh `X-AICli-Token` (+ `Content-Type: application/json` cho request ghi) → request cross-site không thể giả mạo do bị preflight chặn (chống CSRF từ trang web lạ gọi vào localhost).
* **WebSocket dùng ticket một lần:** client gọi `POST /api/ws-ticket` (kèm token) → nhận **ticket** ngẫu nhiên, sống ≤ 30 giây, dùng đúng 1 lần → mở `ws://127.0.0.1:<port>/ws?ticket=...`. Cách này tránh để token dài hạn nằm trong URL WS/log và vẫn xác thực được **trước** khi nâng cấp (`upgrade`).
* Nếu server khởi động lại (token mới), F5 nhận `401` → UI hiển thị hướng dẫn mở lại bằng URL mới trong console.
* Giới hạn số lượng kết nối WebSocket đồng thời (mặc định 2 trong MVP: 1 đang điều khiển + 1 đang takeover).
* **Security headers** cho trang UI: `Content-Security-Policy: default-src 'self'; connect-src 'self' ws://127.0.0.1:<port> ws://localhost:<port>; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`. Liên kết do `WebLinksAddon` mở bằng `noopener,noreferrer`.

### 5.3. Chọn Workspace & `workspaceGuard`
* **Cách chọn workspace** (trình duyệt không cung cấp đường dẫn tuyệt đối từ hộp thoại chọn thư mục):
  * Ô nhập đường dẫn + danh sách "workspace gần đây".
  * API `GET /api/fs/dirs?path=...` do server cung cấp, **chỉ liệt kê thư mục con** (không liệt kê file), cho phép UI duyệt từng cấp.
  * Điều kiện hợp lệ để **chọn** workspace: tồn tại, là thư mục, thuộc ổ đĩa cục bộ cố định, **không** nằm trong `denylist` (mặc định: `%SystemRoot%`, `Program Files*`, `ProgramData`, thư mục gốc của ổ đĩa, `%USERPROFILE%\.ssh`, `%APPDATA%` của các CLI chứa credential, hồ sơ của user khác…) và — nếu người dùng cấu hình — nằm trong `allowedRoots`.
  * Sau khi chọn, server giữ `workspaceRoot` (đã `realpath`) trong bộ nhớ gắn với phiên; client không được tự gửi lại đường dẫn tùy ý cho các thao tác sau.
* **`workspaceGuard`** áp dụng cho mọi thao tác file/git của ứng dụng (cwd khi spawn từ M1; đọc/ghi file, git từ M4):
  * Chuẩn hóa bằng `path.resolve()`, giải liên kết thật bằng `fs.realpathSync.native()` (xử lý symlink, **junction**, tên rút gọn 8.3).
  * Chuẩn hóa chữ hoa/thường (Windows không phân biệt), loại tiền tố `\\?\`.
  * So khớp bao hàm bằng `path.relative()`: từ chối nếu kết quả bắt đầu bằng `..` hoặc là đường dẫn tuyệt đối. **Không** dùng `startsWith`.
  * Từ chối: UNC (`\\server\share`) trừ khi cấu hình cho phép, tên thiết bị đặc biệt (`CON`, `NUL`, `COM1`…), Alternate Data Stream (`file.txt:stream`), đường dẫn có dấu chấm/space ở cuối.
  * Kiểm tra lại tại thời điểm sử dụng (giảm rủi ro TOCTOU), không tin kết quả kiểm tra cũ.
* **Giới hạn đã nêu:** `workspaceGuard` không ngăn được CLI tự đọc/ghi ngoài workspace — việc đó do prompt quyền của chính CLI quyết định (xem Non-Goals).

### 5.4. Chính sách Multi-Client trên 1 Phiên (Single-Controller + Takeover)
* Mỗi phiên PTY chỉ có **1 WebSocket điều khiển** tại một thời điểm.
* Kết nối mới **hợp lệ** (ticket đúng) vào cùng `sessionId` sẽ **thay thế (takeover)** kết nối cũ: server đóng socket cũ với mã `4409 TAKEN_OVER` và gửi trạng thái cho UI cũ (hiển thị "Phiên đã được mở ở nơi khác"). Điều này giải quyết trường hợp F5/mất mạng khi server chưa kịp phát hiện socket cũ đã chết.
* Phát hiện socket chết bằng **heartbeat**: server ping mỗi 10 giây, không có pong sau 25 giây → đóng `4408` và chuyển phiên sang `detached`.
* Chế độ chỉ xem (view-only) cho tab thứ 2: không thuộc MVP.

### 5.5. Bảo vệ Secrets & Biến môi trường
* **Env truyền vào PTY** (không dùng nguyên `process.env`):
  * **Base whitelist** cần thiết để CLI chạy trên Windows: `PATH`, `PATHEXT`, `SystemRoot`, `SystemDrive`, `windir`, `ComSpec`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `ProgramFiles`, `ProgramFiles(x86)`, `ProgramData`, `USERNAME`, `COMPUTERNAME`, cộng `TERM=xterm-256color`, `COLORTERM=truecolor`, `LANG=en_US.UTF-8`.
  * **Pass-through theo cấu hình** (`config.json` → `env.passthrough`): các biến mà từng CLI cần để xác thực/hoạt động (ví dụ biến API key hoặc thư mục home riêng của CLI nếu người dùng đăng nhập bằng biến môi trường). Mặc định rỗng; adapter có thể đề xuất danh sách mặc định nhưng người dùng quyết định.
* **Che secret chỉ áp dụng cho log và API trả về frontend:** tuyệt đối không gửi giá trị `API_KEY`, `TOKEN`, `SECRET`, `PASSWORD` lên Frontend hoặc ghi vào file log. Việc này **không** được làm hỏng môi trường mà CLI cần.
* Output/input của PTY không bao giờ được ghi vào log (có thể chứa secret do người dùng gõ hoặc CLI in ra).

### 5.6. Vòng đời phiên, Mất kết nối & Dọn Tiến Trình
* Khi trình duyệt mất kết nối WebSocket đột ngột: **giữ phiên sống trong Grace Period (mặc định 30 giây)** để cho phép F5/reconnect (chi tiết ở Mục 6.3).
* Nếu quá Grace Period hoặc người dùng bấm **Đóng phiên**: dọn dẹp triệt để cây tiến trình con trên Windows (`ptyProcess.kill()` kết hợp `taskkill /PID <pid> /T /F` nếu còn tiến trình cháu).
* **Shutdown êm:** xử lý `SIGINT`, `SIGTERM`, `SIGBREAK`, `beforeExit` và `POST /api/shutdown`: kill toàn bộ phiên rồi thoát.
* **Shutdown cứng / crash (không có handler nào chạy được):** dùng **pid registry** (`~/.aiclistudio/run/sessions.json`) lưu `{ serverPid, childPid, childStartTime }` cho từng phiên đang sống. Khi server khởi động:
  1. Đọc registry, với mỗi mục có `serverPid` không còn sống.
  2. Xác minh `childPid` vẫn tồn tại **và** thời điểm tạo tiến trình khớp `childStartTime` (tránh kill nhầm do Windows tái sử dụng PID).
  3. Chạy `taskkill /PID <childPid> /T /F`, ghi log, rồi xóa mục khỏi registry.

---

## 6. Giao Thức WebSocket & Vòng Đời Phiên

Định nghĩa trong `shared/protocol.ts` để server và client dùng chung kiểu dữ liệu.

### 6.1. Kết nối & API khởi tạo
| Bước | Mô tả |
| :-- | :--- |
| 1 | `POST /api/sessions` `{ cli, workspacePath, cols, rows }` → server chạy `workspaceGuard`, kiểm tra CLI khả dụng, spawn PTY → trả `{ sessionId }`. |
| 2 | `POST /api/ws-ticket` `{ sessionId }` → trả `{ ticket }` (dùng 1 lần, ≤ 30 giây). |
| 3 | Mở `ws://127.0.0.1:<port>/ws?sessionId=...&ticket=...` (kèm kiểm tra Host/Origin). |
| 4 | Server gửi `ready` (kèm trạng thái phiên), sau đó phát **replay** buffer, rồi chuyển sang luồng live. |
| 5 | `DELETE /api/sessions/:id` hoặc message `kill` để đóng phiên (UI luôn hiện modal xác nhận trước). |

### 6.2. Các loại frame
**Binary frame (không có header, truyền thẳng):**
* Server → Client: output PTY (`Buffer`/`Uint8Array`).
* Client → Server: input thô (phím, paste, `\x03` cho Ctrl+C). Input **không** bị chặn bởi pause/flow control.

**JSON text frame (có trường `type`):**
```ts
// Client → Server
type ClientMsg =
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'flow'; action: 'pause' | 'resume' }
  | { type: 'ping'; t: number }
  | { type: 'kill' };

// Server → Client
type ServerMsg =
  | { type: 'ready'; sessionId: string; state: SessionState; cols: number; rows: number; replayBytes: number }
  | { type: 'status'; state: SessionState }
  | { type: 'exit'; exitCode: number | null; signal?: string | null }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong'; t: number };

type SessionState = 'starting' | 'running' | 'detached' | 'closing' | 'exited';
```

**WebSocket close codes tùy chỉnh:** `4401` UNAUTHORIZED · `4403` FORBIDDEN_ORIGIN/HOST · `4408` HEARTBEAT_TIMEOUT · `4409` TAKEN_OVER · `4413` PAYLOAD_TOO_LARGE · `4429` TOO_MANY_CONNECTIONS.

### 6.3. State machine của phiên
```text
starting ──(spawn ok)──▶ running ◀──(attach/takeover)── detached
    │                       │  │                            ▲
    │                       │  └──(WS mất/heartbeat chết)───┘
    │                       │                    │
    │                       │          (quá Grace 30s)
    ▼                       ▼                    ▼
 exited ◀──(PTY thoát)── running            closing ──▶ exited
                         (kill/Đóng phiên) ──▶ closing
```
* `detached`: PTY vẫn chạy, output vẫn ghi vào ring buffer; **không** áp dụng pause (buffer có giới hạn nên không phình).
* `exited`: giữ metadata (exit code) ~60 giây để UI hiện kết quả; attach vào phiên `exited` chỉ nhận `exit` + replay, không nhận input.

### 6.4. Replay khi reconnect (Ring Buffer)
* Mỗi phiên giữ **ring buffer output** (mặc định 1 MiB, cấu hình được). Khi attach: gửi `ready` → phát buffer dạng binary → chuyển live.
* Hạn chế đã biết: cắt buffer giữa chừng có thể làm vỡ chuỗi escape; TUI dùng alternate screen có thể replay chưa hoàn hảo. Giảm thiểu bằng cách sau replay **ép CLI vẽ lại** (resize `cols-1` rồi `cols` ngay sau đó) và/hoặc cắt buffer tại ranh giới an toàn. Cách chọn cuối cùng được chốt ở POC 2.
* Phía client luôn `term.reset()` trước khi nhận replay.

### 6.5. Giới hạn & Validate
* `ws` `maxPayload`: **1 MiB**/frame. Client chia nhỏ paste lớn thành chunk ≤ 64 KiB.
* `resize`: `cols ∈ [20, 500]`, `rows ∈ [5, 200]`, nguyên dương; client debounce ~100 ms, server bỏ qua nếu không đổi.
* Message JSON không hợp lệ/không nhận diện được → bỏ qua và ghi log cảnh báo (không crash); vi phạm nghiêm trọng lặp lại → đóng `4413`/`4403`.
* Rate limit control message (ví dụ ≤ 50 message/giây/kết nối), không áp dụng cho binary input.

---

## 7. Flow Control End-to-End & Kỹ Thuật Windows ConPTY

### 7.1. Thiết kế Flow Control (Watermark — đã chốt)
**Quyết định:** dùng **Watermark pause/resume** (bỏ phương án ACK theo cửa sổ byte để giảm số cơ chế phải kiểm thử). **Không** dùng timer 16ms cứng và **không bật** `handleFlowControl` (XON/XOFF experimental của `node-pty`) mặc định để tránh can thiệp vào luồng nhập/xuất của CLI.

```text
[PTY (node-pty)] ──(1)──▶ [Node WS Server] ──(2)──▶ [Browser WS] ──(3)──▶ [xterm.js Parser]
   ▲                                                                             │
   └──────────────(5) pty.pause() / pty.resume() ◀──(4) JSON flow msg ───────────┘
```

1. **PTY → Server:** Server đọc dữ liệu dạng `Buffer` và gửi qua WebSocket dưới dạng **Binary Frame**. Có thể gộp (coalesce) các chunk rất nhỏ trong cùng tick với trần kích thước để giảm số frame — **đo trong POC 2 trước khi bật**.
2. **Kiểm soát nghẽn socket phía Server (`socketPaused`):** sau mỗi lần gửi kiểm tra `ws.bufferedAmount` theo `HIGH_WATER` / `LOW_WATER` (thử nghiệm ban đầu: `256KB` / `64KB`, hiệu chỉnh bằng benchmark POC). Vượt `HIGH_WATER` → `socketPaused = true`. Vì `ws` không có sự kiện `drain`, server **poll mỗi ~50 ms** (hoặc dùng callback của `send()`) đến khi `bufferedAmount ≤ LOW_WATER` rồi đặt `socketPaused = false`. Lưu ý: `bufferedAmount` chỉ phản ánh backlog phía server, **không** phản ánh hàng đợi của `xterm.js`.
3. **Kiểm soát hàng đợi Parser phía Trình duyệt (`clientPaused`):**
   * Frontend đếm byte đang chờ xterm xử lý (`pendingBytes`), ghi bằng `term.write(uint8Array, () => { /* giảm pendingBytes */ })` (có thể chỉ gắn callback mỗi N chunk để giảm overhead).
   * `pendingBytes ≥ CLIENT_HIGH_WATER` → gửi `{ type: 'flow', action: 'pause' }`.
   * `pendingBytes ≤ CLIENT_LOW_WATER` → gửi `{ type: 'flow', action: 'resume' }`.
4. **Hợp nhất trạng thái (tránh race):** server chỉ giữ **một** quyết định cuối cùng:
   `ptyShouldBePaused = clientPaused || socketPaused`.
   * Chuyển `false → true`: gọi `pty.pause()`.
   * Chuyển `true → false`: gọi `pty.resume()`.
   * `pause`/`resume` lặp lại là idempotent; mất kết nối (`detached`) → reset `clientPaused = false` và `socketPaused = false`.
5. **Input luôn ưu tiên:** frame input (kể cả `\x03`) được ghi thẳng vào PTY, không đi qua hàng đợi output và không bị ảnh hưởng bởi pause.

### 7.2. Spawn `.ps1` vs `.exe` & UTF-8 trên Windows ConPTY
* `agy.exe` là native binary -> spawn trực tiếp.
* `codex.ps1` và `claude.ps1` là PowerShell scripts -> cần kiểm chứng trong POC ba phương án và chọn một:
  * **A:** `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File <script>.ps1 ...` (lưu ý: ExecutionPolicy mặc định có thể chặn `.ps1`; cân nhắc phạm vi `Bypass` chỉ cho tiến trình này).
  * **B:** gọi wrapper `.cmd` trong `%APPDATA%\npm\` qua `cmd.exe /d /c`.
  * **C:** spawn trực tiếp `node` với entry JS mà wrapper trỏ tới (ít lớp trung gian nhất, nhưng phụ thuộc cấu trúc cài đặt của CLI).
  * Tiêu chí chọn: truyền đúng tham số có dấu cách/tiếng Việt, nhận đúng exit code, `Ctrl+C` (`\x03`) xuống được tiến trình con, không phụ thuộc ExecutionPolicy của máy.
* Thiết lập `LANG=en_US.UTF-8` và codepage UTF-8 (`chcp 65001` / `[Console]::OutputEncoding`) khi khởi tạo shell; kiểm chứng trực tiếp với tiếng Việt có dấu. (Đã bỏ `PYTHONIOENCODING` vì các CLI mục tiêu là Node/native, không dùng Python.)
* **Cài đặt `node-pty` trên Node 24:** kiểm tra có prebuilt hay không. Nếu không: yêu cầu **Visual Studio Build Tools + Python** để build, hoặc dùng bản fork có prebuilt cho Windows. Ghim phiên bản (`package-lock.json`) và ghi rõ thao tác `npm rebuild` trong hướng dẫn cài đặt.

---

## 8. Milestones, Performance Budgets & Tiêu Chí Nghiệm Thu

### Milestone 1 (MVP): Core PTY + 1 Workspace + 1 CLI (`Codex`)
* **Phụ thuộc:** POC 1 & POC 2 hoàn thành (Mục 10).
* **Deliverables:**
  * Server Express + WebSocket: Token + Ticket Auth, kiểm tra Host/Origin, bind `127.0.0.1`, security headers.
  * `shared/protocol.ts`, `WsGateway` (heartbeat, takeover, giới hạn payload).
  * `workspaceGuard` + API chọn workspace + `PtySessionManager` (state machine, ring buffer replay, end-to-end flow control, grace period 30s, process-tree cleanup) + `processRegistry` (pid registry, quét mồ côi).
  * `CodexAdapter` (`PtyCliAdapter`) + `windowsSpawn`.
  * `logger` có redaction.
  * UI tối giản: Chọn workspace, 1 cửa sổ `xterm.js` full-height, nút Start / Stop / Reconnect / Shutdown, modal xác nhận khi kill phiên hoặc shutdown server.
* **Performance Budgets & Đo lường (Bắt buộc nghiệm thu sau POC):**
  * [ ] Không có độ trễ tăng vô hạn khi output lớn (hàng đợi có giới hạn ở cả `ws.bufferedAmount` và `xterm.js` `pendingBytes`).
  * [ ] Phím `Ctrl+C` vẫn phản hồi nhanh trong lúc CLI/shell đang xả output liên tục (mục tiêu ban đầu: p95 ≤ 200 ms từ lúc nhấn phím đến lúc có phản hồi; hiệu chỉnh theo số đo POC).
  * [ ] So sánh benchmark **Binary Frame** vs **JSON String Frame** trong POC để chốt định dạng truyền tải (mặc định hiện tại: Binary).
  * [ ] Vượt qua bài **Soak Test 10–15 phút**: RAM (RSS) không tăng đơn điệu qua các mốc đo (đề xuất ban đầu: RSS ở phút 15 ≤ 1.25× RSS ở phút 2 sau khởi động; CPU ổn định; buffer không tăng vượt trần). Ngưỡng cuối cùng chốt sau POC.
* **Tiêu chí nghiệm thu chức năng:**
  * [ ] Mở, nhập lệnh, resize cửa sổ trình duyệt và đóng phiên hoạt động ổn định trên Windows 10/11.
  * [ ] Hiển thị đúng tiếng Việt có dấu, màu ANSI, phím mũi tên/Tab/Ctrl+C và paste nhiều dòng.
  * [ ] Đường dẫn workspace có dấu cách và ký tự Unicode chạy không lỗi.
  * [ ] Đóng tab hoặc tắt server (êm) không để lại tiến trình con mồ côi sau Grace Period (`Get-Process`).
  * [ ] Kill cứng server (`taskkill /F`) rồi khởi động lại: tiến trình mồ côi được dọn bởi pid registry, không kill nhầm tiến trình khác.
  * [ ] Mất kết nối WebSocket tạm thời không làm treo UI; F5 reconnect lại đúng phiên trong Grace Period, **màn hình được khôi phục (replay)** và kết nối mới takeover được kết nối cũ.
  * [ ] Unit test pass 100% cho `workspaceGuard`, Auth (Host/Origin/token/ticket) và protocol validation.

### Milestone 2: Multi-CLI (`Claude`, `Agy`) + Smart Prompt Composer
* **Phụ thuộc:** Hoàn thành & pass nghiệm thu Milestone 1.
* **Deliverables:**
  * Bổ sung `ClaudeAdapter` và `AgyAdapter` (cùng implement `PtyCliAdapter`), cập nhật registry phiên bản và cảnh báo `versionWarning`.
  * **Smart Prompt Composer:** Ô soạn thảo nhiều dòng (Enter xuống dòng, `Ctrl+Enter` gửi qua `term.paste()` dùng bracketed paste), tích hợp 3 tiện ích:
    1. **Bộ mẫu lệnh nhanh (Prompt Templates & Slash Snippets):** Mẫu có sẵn (Review bảo mật, Sửa bug, Giải thích luồng, Viết test...), gợi ý slash commands theo từng CLI (`/model`, `/compact`, `/status`...), và mẫu cá nhân lưu tại `~/.aiclistudio/snippets.json`.
    2. **Đính kèm file (`@file` Autocomplete):** API tìm nhanh file trong workspace (đi qua `workspaceGuard`, bỏ qua `node_modules`, `.git`, `dist`, `vendor`) để chèn `@relative/path/to/file`.
    3. **Nhập / Dán hình ảnh (`Ctrl+V` / Kéo-thả / Upload):** API `POST /api/sessions/:id/attachments` kiểm tra định dạng ảnh & giới hạn dung lượng (≤ 10 MB), lưu tại `<workspace>/.aiclistudio/attachments/` (kèm thumbnail xem trước, tự dọn ảnh cũ và hỗ trợ cờ `-i` của Codex hoặc chèn đường dẫn ảnh vào prompt).

### Milestone 3: Multi-Tab + Split View + Session Resume & Persistent Context
* **Phụ thuộc:** Milestone 2.
* **Deliverables:**
  * Hỗ trợ nhiều tab phiên song song + Split View 2 khung (mỗi phiên có state machine, ring buffer/@xterm/headless và flow control riêng; nâng giới hạn kết nối WS tương ứng).
  * **Hướng 1 — Resume Session gốc của từng CLI:** Nút Resume Session (`codex resume --last`, `claude --continue`, `agy --continue` / `--conversation <id>`) qua `ResumeTarget`.
  * **Hướng 2 — Ngữ cảnh xuyên suốt & Transcript sạch:**
    * **Project Memory (`<workspace>/AGENTS.md`):** Đọc/sửa trực tiếp `AGENTS.md` ở root dự án (fallback đọc `.aiclistudio/context.md` cũ nếu chưa có `AGENTS.md`) — dùng chung trực tiếp cho Codex, Claude (`CLAUDE.md`) và Agy mà không phải bảo trì nhiều file song song.
    * **Bridge Agy Conversations:** Đọc danh sách `agy conversations list` và hỗ trợ xuất tóm tắt sang `.agents/context_handoff.md` để Claude/Codex kế thừa ngữ cảnh.
    * **Metadata & Transcript sạch (`~/.aiclistudio/history/`):** Lưu thông tin phiên và log hội thoại đã lọc bỏ mã ANSI (tùy chọn bật/tắt theo workspace).
    * **Cơ chế chống phình & Bảo mật:** Giới hạn giữ tối đa `50` phiên/workspace hoặc tự động dọn bản ghi cũ hơn `30–60 ngày`; cắt bỏ đoạn dump/build lặp lớn; bắt buộc chạy qua bộ lọc redaction che secret trước khi ghi xuống đĩa.
  * **Quản lý API Setting & Tài khoản CLI (Nút Setting sau nút Giao diện):**
    * Tab **Claude CLI** (`~/.claude/settings.json` `env`: `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`/`AUTH_TOKEN`, `Model`) và **Codex CLI** (`~/.codex/config.toml` & `auth.json`/passthrough). Che mask mọi secret (`••••`) khi hiển thị trên UI.
    * Hỗ trợ **Agy Google Login, Model Picker, Quota & Effort**: kiểm tra trạng thái đăng nhập + parse hạn mức tuần / 5 giờ kèm giờ reset địa phương từ `agy usage` (hiển thị progress bar & Status Bar), chọn model từ `agy models` (`--model <id>`), nút mở phiên TUI để đăng nhập OAuth Google, và bật cờ `--effort` cho `AgyAdapter`.
  * **Phím tắt Git thao tác nhanh (`Ctrl+Shift+G`):** Mở Git Quick Panel từ phím tắt hoặc pill `git:<branch>` ở Status Bar (`git status`, `Quick Commit`, `Pull`, `Push` có xác nhận).

### Milestone 4: IDE Features (File Explorer, Monaco Editor, Git Diff)
* **Phụ thuộc:** Milestone 3.
* **Deliverables:**
  * `FileService` / `GitService` (chỉ đọc/ghi trong `workspaceGuard`).
  * File Explorer.
  * **Monaco Editor (lazy-loaded)** + Diff Viewer xem thay đổi do CLI tạo ra (`git diff`).

### Milestone 5: Structured Mode (`stream-json`) & Tiện ích nâng cao
* **Phụ thuộc:** Milestone 4.
* **Deliverables:**
  * `StructuredCliAdapter` cho Claude (`-p --output-format stream-json`) tách biệt khỏi PTY mode; chốt schema `StructuredEvent` sau khi khảo sát output thật.
  * Giao diện Chat Card (Thinking / Tool Call / Code Block) + Command Palette (`Ctrl+K`).

---

## 9. Test Matrix Windows (Kiểm Thử Bắt Buộc)

| Hạng mục | Kịch bản kiểm thử | Kết quả kỳ vọng |
| :--- | :--- | :--- |
| **OS & ConPTY** | Windows 10/11 (Node v24.x + `node-pty`) | Spawn không lỗi `ConPTY`, `resize(cols, rows)` cập nhật đúng line-wrap |
| **Shell & `.ps1`** | Gọi `codex.ps1`, `claude.ps1`, `agy.exe` với tham số có dấu cách; thử cả máy có ExecutionPolicy `Restricted` | Không vỡ quoting, nhận đúng exit code, `Ctrl+C` ngắt được lệnh, không phụ thuộc ExecutionPolicy |
| **Unicode & Paste** | Gõ & paste đoạn code/comment tiếng Việt nhiều dòng khi output đang tải | Không lỗi font, không mất ký tự xuống dòng |
| **Ctrl+C dưới tải** | Đang xả output liên tục (nhiều đoạn ngắn + ANSI) thì bấm `Ctrl+C` | Tín hiệu ngắt phản hồi nhanh, không bị nghẽn sau hàng đợi output |
| **Resize liên tục** | Kéo thay đổi kích thước cửa sổ trình duyệt liên tục; gửi `resize` ngoài khoảng cho phép | Không crash PTY/UI, layout khớp lại sạch sẽ; giá trị sai bị bỏ qua |
| **Backpressure & Soak** | Chạy tải liên tục 10–15 phút, theo dõi RAM/CPU/buffer | Watermark kích hoạt `pty.pause/resume` nhịp nhàng, không rò rỉ RAM |
| **Hợp nhất pause** | Mô phỏng đồng thời `clientPaused` và `socketPaused` đổi trạng thái xen kẽ | PTY chỉ resume khi cả hai cùng `false`; không treo vĩnh viễn |
| **Reconnect & Replay** | Đóng/mở lại tab hoặc F5 khi phiên còn sống (<30s) | Khôi phục đúng phiên PTY cũ, màn hình hiển thị lại nội dung (replay); quá 30s tiến trình bị kill sạch |
| **Takeover** | Mở tab thứ 2 vào cùng phiên khi tab 1 còn kết nối; và khi tab 1 bị ngắt mạng "treo" | Tab 2 điều khiển được, tab 1 nhận `4409` và hiện thông báo; không bị khóa bởi socket chết |
| **Heartbeat** | Chặn pong của client | Sau ~25s server đóng `4408`, phiên chuyển `detached` |
| **Orphan sweep** | `taskkill /F` server khi có phiên sống, khởi động lại | Tiến trình mồ côi bị dọn; PID tái sử dụng (start time khác) không bị kill |
| **Giới hạn payload** | Gửi frame > 1 MiB; paste rất lớn | Bị từ chối `4413` (frame lớn) / client tự chia chunk (paste), server không treo |
| **Security – truy cập** | Nối WS không ticket, ticket dùng lại lần 2, ticket quá hạn, sai `Origin`, sai `Host` (giả lập DNS rebinding), gọi API thiếu `X-AICli-Token` | Bị từ chối (`401`/`403`/`4401`/`4403`) và ghi nhận sự kiện an toàn trong log |
| **Security – workspaceGuard** | `..\..\Windows\System32`, junction trỏ ra ngoài, tên 8.3, `\\?\C:\...`, UNC, `CON`/`NUL`, ADS (`a.txt:s`), khác hoa/thường, dấu chấm cuối | Bị từ chối đúng cách; đường dẫn hợp lệ có dấu cách/Unicode được chấp nhận |
| **Log & Secret** | Đặt biến `FAKE_API_KEY` và gõ chuỗi giống secret vào terminal | Giá trị không xuất hiện trong log hay response API; output PTY không có trong log |

---

## 10. Rủi Ro & Quyết Định Cần Kiểm Chứng Sớm (Technical Spikes)

Trước khi code đại trà Milestone 1, cần chạy **2 bài POC nhỏ**:
1. **POC 1 (`node-pty` trên Node v24 Windows):**
   * Cài `node-pty` với Node 24: có prebuilt không; nếu không thì thử phương án build (VS Build Tools + Python) hoặc fork có prebuilt; chốt phương án và ghim phiên bản.
   * Test spawn `codex.ps1` theo 3 phương án A/B/C (Mục 7.2), gồm ExecutionPolicy, quoting tham số có dấu cách/tiếng Việt, exit code.
   * Test `Ctrl+C` dưới tải và `taskkill /PID <pid> /T /F`.
   * Test đọc thời điểm tạo tiến trình để dùng cho pid registry (so khớp `childStartTime`).
2. **POC 2 (End-to-End Flow Control, Replay & Frame Benchmark):**
   * Đo thực tế **Binary Frame** vs **JSON String Frame**, và hiệu quả của coalescing chunk nhỏ.
   * Kiểm chứng `term.write(uint8Array, cb)` + Watermark + `pty.pause/resume` + hợp nhất `clientPaused || socketPaused` để chốt `HIGH_WATER` / `LOW_WATER` (cả server và client) trên máy mục tiêu.
   * Thử nghiệm replay bằng ring buffer: chất lượng khôi phục màn hình với TUI của Codex (alternate screen), so sánh "ép redraw bằng resize" với "cắt ở ranh giới an toàn".
   * Chốt các ngưỡng Soak Test và mục tiêu Ctrl+C dựa trên số đo thật.

---

## 11. Cập Nhật & Mở Rộng Sau Milestone 5 (`2026-12-04`)

### 11.1. Đã triển khai & nghiệm thu (`npm run build` + `15/15` test files / `46/46` tests PASS)
| Hạng mục | Chi tiết triển khai |
| :--- | :--- |
| **Scrollback & Structured Buffer** | Nâng `scrollback` lên `20.000` dòng ở cả `HeadlessScreenBuffer` và `TerminalView`; giảm debounce `ResizeObserver` còn `50ms`; nâng `maxCards` Structured Mode lên `1.000` (queue nền `2.000` chunks). |
| **Kéo giãn 2 vùng & Đảo vị trí** | Thêm `SplitResizer` (`col-resize`, nháy đúp reset, lưu `localStorage`) cho **Terminal ↔ Code/Explorer** (`22%–75%`) và **Cây thư mục ↔ Monaco Editor** (`150px–460px`); thêm nút **Đổi vị trí Trái/Phải** (`flex-direction: row-reverse`, không ngắt WebSocket). |
| **Con trỏ Terminal & UI** | Thêm **6 mẫu con trỏ** (`block`/`bar`/`underline` × `nháy`/`tĩnh`) cập nhật trực tiếp không restart PTY; làm mỏng viền `input[type="color"]`; đổi `input[type="checkbox"]` sang màu Emerald (`#10b981`). |
| **`Alt + Click` di chuyển con trỏ** | Giữ `Alt + Click` trên dòng đang nhập (kể cả dòng wrap) để gửi chuỗi `←`/`→` (`\x1b[D`/`\x1b[C`) nhảy nhanh tới vị trí chuột trong Terminal. |
| **Mẫu prompt & Custom Slash** | Luôn hiện nút `+ Thêm mẫu prompt` và `+ Thêm slash command` (`slash_commands.json`); hỗ trợ **kéo thả sắp xếp thứ tự** cho cả Slash commands và Mẫu prompt (`PUT /api/snippets/reorder`, `PUT /api/slash-commands/reorder`). |
| **Lịch sử Phiên & `AGENTS.md`** | Thêm checkbox từng dòng + **Chọn tất cả** + **Xóa đã chọn** + **Xóa tất cả** (`DELETE /api/context/history`); gộp **Project Memory** sang đọc/ghi trực tiếp `AGENTS.md`; lọc Bridge Agy trong tab Handoff theo workspace (hiển thị `Tên thư mục · Tiêu đề`). |

### 11.2. Kế hoạch mở rộng tiếp theo (Backlog)
- [ ] **Đổi nóng Model/CLI trong Terminal:** Hiển thị bộ chọn Model/CLI trên topbar ngay cả khi `isSessionActive` (gửi `/model` trong cùng CLI hoặc Auto-Handoff sang `.agents/context_handoff.md` khi đổi chéo CLI).
- [ ] **Phím tắt điều hướng nhanh:** `Ctrl+Shift+G` bật/tắt tab Git Diff trong `CodeWorkspaceDrawer`; `Ctrl+1..4` / `Alt+1..9` chuyển Tab nhanh.
- [ ] **Dòng thời gian Checkpoint trực quan (`/timeline`):** Tận dụng Shadow Git liệt kê từng lượt tương tác (`git log` + `diff --stat`), xem trước Diff bằng Monaco và tua ngược / tạo nhánh thử nghiệm từ mốc bất kỳ.
- [ ] **Telegram Bridge Toggle (Remote Mode):** Nút bật/tắt trên Status Bar để đẩy hộp thoại xin quyền / thông báo hoàn thành qua Telegram Bot và nhận `y`/`n` từ xa.
