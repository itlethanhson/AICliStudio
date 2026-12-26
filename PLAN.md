# Kế Hoạch Triển Khai AICliStudio (v4 — Giao Thức WS, Vòng Đời Phiên, Bảo Mật & Dọn Tiến Trình)

> **Cập nhật 26/12/2026** · [Kế hoạch đang thực hiện](#ke-hoach-on-dinh). Đã hoàn thành gói A–C (§12.1–12.9). [Gói D](#goi-d) đã triển khai cả phần mở rộng. Còn nghiệm thu với Agy đăng nhập thật và bot Telegram thật. Tiếp theo là [gói E](#goi-e) về Playwright. Mục 1–11 lưu thiết kế và các mốc trước đây.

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
│   │   ├── PtySessionManager.ts # Vòng đời + state machine, HeadlessScreenBuffer, flow control, process-tree cleanup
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

> **Hiện trạng** — Terminal và Structured dùng chung phiên PTY. `structuredLogParser.ts` phân tích output để dựng thẻ hội thoại. `StructuredCliAdapter` và `stream-json` dưới đây là phương án thiết kế ban đầu.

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
* Khi trình duyệt mất kết nối WebSocket đột ngột: **giữ phiên sống trong Grace Period (mặc định 10 phút)** để cho phép F5/reconnect (chi tiết ở Mục 6.3).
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
    │                       │          (quá Grace 10 phút)
    ▼                       ▼                    ▼
 exited ◀──(PTY thoát)── running            closing ──▶ exited
                         (kill/Đóng phiên) ──▶ closing
```
* `detached`: PTY vẫn chạy, output tiếp tục cập nhật màn hình headless trong thời gian giữ phiên.
* `exited`: giữ metadata (exit code) ~60 giây để UI hiện kết quả; attach vào phiên `exited` chỉ nhận `exit` + replay, không nhận input.

### 6.4. Khôi phục màn hình khi kết nối lại

* Mỗi phiên dùng `HeadlessScreenBuffer` với 20.000 dòng lịch sử cuộn. Khi kết nối lại, `PtySessionManager` lấy ảnh chụp trạng thái bằng `snapshotAsync()`, gửi `ready` kèm kích thước và `replayBytes`, rồi gửi dữ liệu nhị phân nếu có.
* Sau đó server gửi theo thứ tự các phần output phát sinh trong lúc khôi phục rồi tiếp tục truyền trực tiếp. Tab ẩn dùng kích thước server khi chưa đo được vùng hiển thị. Tránh ép vẽ lại bằng cách thu rồi tăng số cột.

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
  * `workspaceGuard` + API chọn workspace + `PtySessionManager` (state machine, replay từ HeadlessScreenBuffer, end-to-end flow control, grace period 10 phút, process-tree cleanup) + `processRegistry` (pid registry, quét mồ côi).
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
  * Hỗ trợ nhiều tab phiên song song + Split View 2 khung (mỗi phiên có state machine, @xterm/headless và flow control riêng; nâng giới hạn kết nối WS tương ứng).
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

### Milestone 5: Structured từ output PTY và tiện ích nâng cao
* **Phụ thuộc:** Milestone 4.
* **Deliverables:**
  * Phân tích output PTY cho Structured, ghép chuỗi ANSI bị chia nhỏ và cập nhật các dòng tiến độ. Phương án stream-json được lưu tại mục 4.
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
| **Reconnect & Replay** | Ngắt WS dưới và trên 10 phút, thử F5 với ticket mới | Khi còn hạn, khôi phục đúng PTY và màn hình. Sau khi dọn phiên, báo hết hạn. Ticket một lần vẫn có hạn tối đa 30 giây. |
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
- [x] **Đổi nóng Model/CLI trong Terminal:** Hiển thị bộ chọn Model/CLI trên topbar ngay cả khi `isSessionActive` (gửi `/model` trong cùng CLI hoặc đồng bộ thủ công qua `SharedContextModal` khi đổi CLI).
- [x] **Phím tắt điều hướng nhanh:** `Ctrl+Shift+G` bật/tắt tab Git Diff trong `CodeWorkspaceDrawer`; `Ctrl+1..4` / `Alt+1..9` chuyển Tab nhanh.
- [x] **Dòng thời gian Checkpoint trực quan (`/timeline`):** Tận dụng Shadow Git liệt kê từng lượt tương tác (`git log` + `diff --stat`), xem trước Diff bằng Monaco và tua ngược / tạo nhánh thử nghiệm từ mốc bất kỳ.
- [x] **Telegram Bridge Toggle (Remote Mode):** Nút bật/tắt trên Status Bar để đẩy hộp thoại xin quyền / thông báo hoàn thành qua Telegram Bot và nhận `y`/`n` từ xa.

---

<a id="ke-hoach-on-dinh"></a>

## 12. Kế hoạch ổn định và bảo trì AICliStudio · 26/12/2026

**Mục tiêu** là giữ đúng phiên, bảo toàn nội dung người dùng và duy trì phản hồi khi chạy 4 CLI trên Windows. Giữ kiến trúc React + Xterm, Express + WebSocket, ConPTY và giao thức chung trong `shared/src/protocol.ts`.

| Thứ tự | Phạm vi | Điều kiện chuyển bước |
| --- | --- | --- |
| 1 · 12.1–12.5 | Vòng đời phiên, gửi prompt, khôi phục tab, môi trường dev và đóng PTY | Các ca lỗi có kiểm thử hồi quy. Xác minh quyền điều khiển bằng hai cửa sổ. |
| 2 · 12.6–12.9 | Resize, PowerShell, tìm file và tải Monaco | Có số đo trước và sau trên cùng máy, cùng tải. |
| 3 · [D · §12.10](#goi-d) | Xác nhận quyền, Telegram, hàng đợi, nháp, trạng thái và cuộn TUI | Đã triển khai. Còn kiểm tra phím Agy và định tuyến Telegram trên phiên thử thật. |
| 4 · [E · §12.11](#goi-e) | Playwright | Đã xong 26/12: hai lượt liên tiếp đạt 14/14. |
| 5 · [F · §12.12](#goi-f) | Độ bền Windows và Shadow Git | Có số đo, báo cáo và bước tái hiện các lỗi còn mở. Một phần 27/12: soak, 50 lượt, báo cáo; còn sleep/wake, CLI thật, 8 giờ, Shadow Git. |
| 6 · [G · §12.13](#goi-g) | Tách mã theo chức năng | Kiểm thử hồi quy đạt sau mỗi nhóm thay đổi. |
| 7 · [H · §12.14](#goi-h) | Tiện ích đề xuất | Chọn từng tiện ích dựa trên nhu cầu và phần đã có. |

**Kết quả sau gói D · 26/12/2026** — Build đạt. Vitest đạt 192/192 trong 41 tệp với 3 worker và timeout mặc định. Trước khi sửa đồng hồ, lần chạy mặc định đạt 190/191. Ca Git Timeline vượt 5 giây được theo dõi ở [gói F](#goi-f). Các mốc trước được giữ để đối chiếu.

**Mốc đối chiếu.** Node 24.22.3, build thành công, Vitest đạt 31 file và 107 test. Đã tái hiện lỗi giữ chỗ phiên, mất lựa chọn tunnel, tab thừa và HTTP 403 qua Vite. Log có `AttachConsole failed` dù 5 test WebSocket đều qua. Nguy cơ mất prompt khi bị chiếm quyền mới được xác định qua mã nguồn. Chưa chạy thử liên tục 8–24 giờ.

**Kiểm tra lại ngày 24/12.** Sau khi workspace có thêm test Claude Usage, bộ test gồm 32 file và 113 test. Lần đầu đạt 112/113 do ca Undo vượt 5 giây. Lần chạy lại đạt 113/113, vẫn ghi nhận 4 lỗi `AttachConsole failed`.

**Quy ước thực hiện**

- Dùng `AGENTS.md` và `UI_DESIGN_SYSTEM.md` khi triển khai. Giữ 4 PTY, tối thiểu 8 kết nối WS, thời gian chờ kết nối lại 10 phút, replay từ `HeadlessScreenBuffer` và scrollback 20.000 dòng.
- Dùng workspace, thư mục dữ liệu và tiến trình thử riêng. Không ghi token, nội dung prompt hay thông tin đăng nhập tunnel vào báo cáo. Giữ `windowsHide: true` cho tiến trình nền và các cờ ẩn cửa sổ PowerShell theo `AGENTS.md`.
- Với mỗi lỗi, viết test trước, chạy `npm test -- <đường-dẫn-test>` để ghi nhận lỗi, sửa rồi chạy lại cùng lệnh. Với thay đổi cấu trúc, ghi nhận hành vi trước khi tách và giữ nguyên kết quả sau khi tách.
- Sau từng hạng mục, chạy `npm run build` và `npm test`. Chỉ đánh dấu hoàn thành khi kiểm tra riêng cũng đạt. Ghi kết quả, phiên bản và cảnh báo còn lại. Rà lại `README.md`, `AGENTS.md` và `.agents/context_handoff.md` nếu thay đổi cách dùng, API hoặc cấu trúc.

**Gói A · 25/12/2026.** Build đạt, chạy riêng Vitest đạt 35 file và 127 test trên Node 24.22.3. Lần chạy đồng thời với build có 2 test lỗi. Còn 4 lỗi `AttachConsole failed` trong lần chạy Vitest đạt, theo dõi tại §12.5.

Đã kiểm tra bằng Edge và CLI Node thử trên server riêng. Sau 4 lần tạo phiên lỗi, server cho phép mở 4 PTY rồi trả HTTP 409 cho lần thứ 5. Lỗi ghi cấu hình sau spawn vẫn trả HTTP 201. Phiên HTTP chờ kết nối đầu tiên 60 giây, sau đó áp dụng thời gian giữ phiên 10 phút khi mất kết nối. Phiên do Telegram tạo trực tiếp được miễn thời hạn kết nối đầu.

Hai cửa sổ chuyển quyền, giữ nháp tiếng Việt, tệp và hai mục chờ. CLI nhận mỗi prompt một lần. Ngắt giữa paste và Enter giữ lại nháp. F5 hai lần sau khi thoát và tải lại sau thời hạn lưu 60 giây đều đúng số tab. Split View khôi phục đúng hai ID proxy thử.

### 12.1. P0 · Trả lại chỗ khi CLI khởi động thất bại

- [x] Tạo `tests/unit/ptySessionManager.test.ts`. Cho adapter giả ném lỗi ở `buildPtyLaunchConfig()` và mô phỏng lỗi `spawnWindowsPty()`. Sau mỗi lần thất bại, kiểm tra `activeSessionCount() === 0` và `listSessions()` rỗng.
- [x] Tái hiện 4 lần lỗi liên tiếp rồi mở một phiên hợp lệ. Ghi nhận lỗi hiện tại ở lần thứ 5 là `MAX_SESSIONS_REACHED`.
- [x] Sửa `createSession()` trong `server/src/pty/PtySessionManager.ts`. Khi `start()` lỗi, xóa đúng session, giải phóng screen, input writer, timer và dọn PTY nếu đã tạo. Trả lại lỗi gốc cho bên gọi.
- [x] Đối chiếu `POST /sessions` trong `server/src/http/routes.ts`. Đảm bảo tunnel được dọn đúng một lần. Thử riêng trường hợp lưu tùy chọn thất bại sau khi PTY đã chạy để tránh để lại phiên người dùng không thấy.
- [x] Chạy test mới và `tests/integration/ws-lifecycle.test.ts`. Sau 4 lần lỗi vẫn mở được 4 phiên hợp lệ. Chỉ lần mở thứ 5 khi cả 4 đang hoạt động mới trả HTTP 409.

### 12.2. P0 · Bảo toàn prompt khi mất quyền hoặc mất kết nối

- [x] Trong `tests/integration/ws-lifecycle.test.ts`, mở hai kết nối cùng phiên. Xác nhận cửa sổ cũ nhận 4409, cửa sổ mới điều khiển được và cửa sổ cũ không tự kết nối lại.
- [x] Tạo `tests/unit/terminalSend.test.ts` cho các ca WS chưa mở, chưa nhận `ready`, đã bị chiếm quyền, đóng giữa lúc paste và gửi thành công. Dùng đồng hồ giả để kiểm tra Enter gửi trễ.
- [x] Trong `client/src/terminal/TerminalView.tsx`, cho hàm gửi trả `Promise<'sent' | 'blocked' | 'uncertain' | 'pending-edit'>`. Chỉ gửi khi đúng socket đã nhận `ready`. Kiểm tra lại socket trước Enter và hủy timer khi tháo component. `sent` chỉ xác nhận client đã gửi cả nội dung lẫn Enter vào socket.
- [x] Trong `client/src/App.tsx`, khóa gửi khi chưa sẵn sàng hoặc `takenOver`. Hiện trạng thái và nút **Chiếm lại quyền** tại tab bị ảnh hưởng. Giữ banner toàn cục đang ẩn. Chỉ mở lại khi kết nối mới nhận `ready`.
- [x] Dán prompt ngay và lưu checkpoint song song với thời gian chờ Enter. Nếu lưu thất bại, giữ nháp và tránh dán lại khi thử đúng prompt trên cùng kết nối. Chờ lưu trước khi dán nhiều dòng nếu thiếu bracketed paste.
- [x] Trong `client/src/components/SmartPromptComposer.tsx`, chờ kết quả trước khi xóa bản nháp, file và phần tử hàng đợi. Chỉ thêm thẻ đã gửi vào Structured khi thành công. Nếu gửi dở, dừng hàng đợi và để người dùng kiểm tra trước khi thử lại.
- [x] Thử hai cửa sổ với prompt tiếng Việt, một file và hai mục chờ. Khi cửa sổ thứ hai chiếm quyền, cửa sổ cũ giữ nguyên dữ liệu. Sau khi lấy lại quyền, mỗi prompt chỉ xuất hiện một lần ở PTY.

### 12.3. P1 · Khôi phục đúng tab và tunnel sau F5

- [x] Tạo `tests/unit/workspaceTabs.test.ts` với bộ nhớ giả cho `localStorage`. Bao phủ tab trống, tab đang chạy, phiên đã thoát còn lưu 60 giây, tab chia đôi và dữ liệu cũ thiếu `tunnelId`.
- [x] Trong `client/src/types/workspaceTabs.ts`, lưu `tunnelId` ở `saveTabsState()`. Khi khôi phục, lấy cấu hình thực tế của phiên còn chạy. Với tab chưa chạy, dùng ID đã lưu hoặc chuỗi rỗng. Không lưu mật khẩu.
- [x] Trong `restoreTabsState()`, loại phiên `exited` và `closing` khỏi tập phiên có thể gắn lại. Giữ tab đã lưu, tránh thêm hai tab cho cùng session và kiểm tra lại `activeTabId`, `splitTabId`.
- [x] Kiểm tra kiểu `SessionInfo` trong `client/src/api.ts` và các đường khởi chạy trong `client/src/App.tsx`. Nếu tunnel đã bị xóa, yêu cầu chọn lại trước khi chạy qua mạng trực tiếp.
- [x] Thử F5 hai lần ngay sau khi CLI thoát và sau 60 giây. Một tab vẫn là một tab. Thử tiếp với hai tab dùng hai tunnel khác nhau và kiểm tra ID gửi trong từng yêu cầu tạo phiên.

### 12.4. P1 · Cho phép Vite dev kết nối đúng backend

- [x] Tạo `tests/integration/devProxy.test.ts` với Vite proxy và backend tạm. Gửi POST có token hợp lệ và Origin `http://127.0.0.1:5173`, sau đó thử WS bằng ticket một lần. Ghi nhận riêng kết quả HTTP và WS.
- [x] Kiểm tra Host và Origin thực nhận ở `client/vite.config.ts` và `server/src/security/auth.ts`. Cấu hình proxy chuyển đúng Host đích. Chỉ cho phép Origin dev cụ thể khi chạy `dev:server`, dùng cùng quy tắc cho HTTP và WS.
- [x] Mở rộng `tests/unit/auth.test.ts`. Production vẫn từ chối Origin 5173. Cả hai chế độ đều từ chối Origin lạ, token thiếu và ticket đã dùng. Giữ giới hạn 30 giây của ticket.
- [x] Cập nhật phần dev trong `README.md` với cách mở `http://127.0.0.1:5173/#token=<token>` từ token của server. Chạy `npm run dev:server` và `npm run dev:client` trong hai terminal. Xác minh tạo phiên, nhập lệnh và reconnect.

**Gói C · 25/12/2026** — Trước sửa, POST qua proxy trả 403. Sau sửa, tạo phiên trả 201, cấp hai ticket trả 200. WS nhận được dữ liệu nhập và kết nối lại bằng ticket mới. Chỉ backend có cờ `--vite-dev` chấp nhận thêm Origin `http://127.0.0.1:5173`.

**Gói B · 25/12/2026** — Windows 10 build 19045, Node 24.22.3, node-pty 1.1.0. Build đạt. Chạy toàn bộ 5 lần liên tiếp, mỗi lần 137/137 test trong 37 file. Từng lượt kiểm tra WS trước sửa ghi 4 lỗi `AttachConsole failed`, sau sửa cả 5 lượt đều 0 lỗi. Trong lần đo riêng, 4 PTY mở xong tại mốc 80, 164, 256, 352 ms. Gọi `killAll` ở 1.258 ms, nhận exit ở 1.327–1.344 ms. Sau 1,5 giây không còn MessagePort của worker.

Đo một lượt trên cùng máy bằng CLI Node thử, một WS đang hoạt động, 20.100 file và 201 hội thoại Agy giả. Ping đo từ lúc gửi đến khi nhận pong trong lúc thực hiện thao tác.

| Tác vụ | Thời gian trước → sau (ms) | Ping WS trước → sau (ms) |
|---|---:|---:|
| Mở thêm 3 PTY | 1.172 → 276 | 1.173 → 278 |
| Quét file lần đầu | 265 → 203 | 267 → 2 |
| Truy vấn có cache | 2 → 1 | 3 → 3 |
| Đọc danh sách Agy | 1.464 → 1.398 | 1.464 → 2 |

Bốn lần tra PID mất tổng cộng 1.394 → 484 ms. Edge đã thử chuyển tab, đổi cỡ chữ và đổi kích thước với 8 frame resize, không lặp liên tiếp. Split View chia đều hai pane. Bài riêng với xterm headless phát lại đủ 35/35 dòng tiếng Việt có emoji sát mép sau thu hẹp rồi mở rộng.

**Shadow Git** — Đã thử CLI sửa file ngay khi nhận prompt và Undo về nội dung trước khi gửi. Hai tab tạo checkpoint đồng thời cùng workspace chỉ tạo một commit khi nội dung giống nhau. Đã sửa lỗi gọi lồng hàng đợi khi đọc lại trạng thái sau restore. Đo trên workspace thử một file, tạo mốc đầu mất 520 ms, Undo 532 ms. Chạy riêng 7/7 test Shadow Git, ca đầu mất 1.201 ms, so với 3.051–3.746 ms trong 5 lần chạy toàn bộ. Giữ timeout 5 giây.

### 12.5. P1 · Xác minh dọn tiến trình ConPTY

- [x] Chạy `npm test -- tests/integration/ws-lifecycle.test.ts` 5 lần trên Windows. Ghi phiên bản Node, node-pty, Windows, thời điểm spawn, exit, kill và số lỗi `AttachConsole failed` hoặc `Get-Process`.
- [x] Thêm ca CLI tự thoát nhanh, đóng tab ngay sau spawn, gọi kill hai lần và tắt server khi còn 4 PTY thử. Kiểm tra PID con, registry và timer sau mỗi ca.
- [x] Lần theo `kill()`, `onExit` và `killAll()` trong `server/src/pty/PtySessionManager.ts`, đối chiếu `windowsSpawn.ts` và `processRegistry.ts`. Xác định lỗi ở ứng dụng hay tiến trình phụ của node-pty trước khi sửa.
- [x] Đảm bảo dọn tài nguyên đúng một lần và không kết thúc PID đã được tái sử dụng. Chạy lại 5 lần, đối chiếu stderr và danh sách PID. Nếu lỗi thư viện còn xuất hiện, ghi ca tái hiện và giữ hạng mục mở.

### 12.6. P2 · Giảm resize và kiểm tra hiển thị ConPTY

- [x] Tạo `tests/unit/terminalDimensions.test.ts` cho container ẩn, kích thước tối thiểu, thay đổi font và hai lần đo giống nhau. Kiểm tra số lần gọi `resize` và số frame WS gửi đi.
- [x] Trong `client/src/terminal/TerminalView.tsx`, dùng `fitAddon.proposeDimensions()`, trừ một cột an toàn, giới hạn theo `PROTOCOL_LIMITS` rồi resize tối đa một lần. Giữ lần đồng bộ bắt buộc khi WS mới mở.
- [x] Đọc build Windows của máy chạy PTY và truyền `windowsPty.buildNumber` nhất quán cho client và `server/src/pty/HeadlessScreenBuffer.ts`. Giữ cách cũ khi không xác định được build.
- [x] Chạy `tests/unit/headlessReplay.test.ts`. Thay đổi kích thước cửa sổ và bật/tắt Split View, đổi font, chuyển tab và reconnect với tiếng Việt, emoji, dòng dài sát mép phải. Kiểm tra không mất ký tự, nhảy dòng hay gửi lặp cùng kích thước.

### 12.7. P2 · Giảm thời gian chặn khi đăng ký PID

- [x] Ghi lại thời gian tra PID và độ trễ WebSocket khi mở 4 phiên. Ba lần đo đồng bộ trong đợt rà soát mất 249, 206 và 207 ms.
- [x] Tạo `tests/unit/processRegistry.test.ts` cho trường hợp truy vấn trả về sau khi phiên đã thoát, PID đổi thời điểm tạo, PowerShell hết hạn và server đang tắt.
- [x] Trong `server/src/pty/windowsSpawn.ts`, đổi `getWindowsProcessStartTime(pid: number)` sang `Promise<string | null>` bằng `execFile`, giữ giới hạn 3 giây. Cập nhật `processRegistry.ts`, `PtySessionManager.ts` và `server/src/index.ts` theo kết quả bất đồng bộ.
- [x] Chỉ ghi registry khi phiên và PID còn khớp. Chờ quét tiến trình cũ xong trước khi nhận phiên mới. Đo lại cùng tải, kiểm tra các tab khác vẫn nhận output trong lúc truy vấn và registry không có mục đã hết hạn.

### 12.8. P2 · Tìm file và liệt kê phiên Agy khi terminal đang chạy

- [x] Dùng workspace thử có hơn 20.000 mục và bộ dữ liệu Agy giả. Ghi thời gian tìm lần đầu, lần có cache và độ trễ terminal trong lúc tìm.
- [x] Mở rộng `tests/unit/fileSearchService.test.ts` cho thư mục không đọc được, hai truy vấn đồng thời và xóa cache khi đang quét. Giữ thứ tự kết quả, bộ lọc và trần 20.000 mục.
- [x] Chuyển duyệt thư mục trong `server/src/services/fileSearchService.ts` sang `fs.promises.readdir` với số tác vụ đồng thời hữu hạn. Đổi hai hàm tìm kiếm sang trả Promise và cập nhật các nơi gọi, kể cả xử lý lỗi trong Express 4.
- [x] Đo riêng khâu liệt kê Agy trong `server/src/services/cliSettingsService.ts`. Chuyển phần I/O đồng bộ gây chậm sang async, giữ lọc workspace, pinned và dung lượng thư mục brain. Dùng dữ liệu giả trong `tests/unit/cliSettings.test.ts`, không sửa cơ sở dữ liệu Agy thật.
- [x] Đối chiếu kết quả trước và sau, gồm truy vấn rỗng, tên tiếng Việt và thao tác gõ nhanh. Kết quả cũ không được ghi đè truy vấn mới.

### 12.9. P2 · Chỉ tải Monaco khi cần trình soạn thảo

- [x] Build và kiểm tra `client/dist/index.html` cùng Network khi tắt cache. Mốc cũ có preload `monaco-vendor` khoảng 4,74 MB trước gzip.
- [x] Tìm import tĩnh trong `client/src/App.tsx`, `components/CodeWorkspaceDrawer.tsx`, `components/MonacoCodeEditor.tsx` và cấu hình chia bundle ở `client/vite.config.ts`. Giữ editor, worker và CSS Monaco sau điểm import động.
- [x] Build lại và mở riêng terminal. Xác nhận chưa tải Monaco. Mở file, Git Diff và Timeline để kiểm tra editor, worker, tô màu và việc mở lại. Ghi số byte tải ban đầu trước và sau.

**Gói C · 25/12/2026** — Edge tải ban đầu 1.228.076 byte JS và CSS sau giải nén, giảm 80,1% từ 6.155.894 byte. Tách helper dùng chung của Vite khỏi Monaco. Đã kiểm tra cây thư mục, editor TypeScript, worker, Git Diff, mở lại editor và Timeline trên workspace tạm.

<a id="goi-d"></a>

### 12.10. Gói D · Xác nhận quyền và tương tác TUI

**P0 · Telegram trước khi sửa.** Khi thử `detectPromptKind()` với menu ba mục có dấu ❯, hàm trả về `numbered`. Nhánh Từ chối mặc định chọn 2, có thể trùng lựa chọn cho phép lâu dài. Với mẫu Codex có dấu › và lựa chọn 3 là No, hàm trả về `null`. Đây là kết quả thử bộ nhận diện, chưa ghi nhận trường hợp cấp quyền nhầm trên tài khoản thật.

- [x] Tạo test trong `tests/unit/telegramBridgeService.test.ts` cho menu Yes/No, Yes/Always/No, Codex có phím y/Esc, câu hỏi y/n, output bị cắt và menu chưa xác định. Kiểm tra cả nút trong tin nhắn và bàn phím Telegram.
- [x] Sửa `telegramBridgeService.ts` để xác định thao tác từ nhãn và phím thực tế. Từ chối không được chọn mục cho phép. Đồng ý chỉ duyệt một lần. Nếu chưa chắc chắn, giữ nguyên trạng thái và yêu cầu chọn trực tiếp trong TUI.
- [x] Gắn yêu cầu xác nhận với đúng phiên và đúng menu còn hiệu lực. Bỏ qua thao tác lặp, tin nhắn cũ, phiên đã đóng hoặc menu đã đổi. Kiểm tra với hai tab cùng chờ xác nhận.

**P1 · Thanh nhanh.** Đã thử Codex 0.180.0 và Claude 2.1.358 với API cục bộ. Trong chat, nút mặc định tách Enter khoảng 350 ms. Với menu đã nhận diện, chỉ gửi phím chọn. Edge đã kiểm tra dữ liệu gửi cho ba CLI bằng phiên mô phỏng. Agy còn cần thử trên phiên đăng nhập thật.

- [x] Dùng chung quy tắc nhận diện và chọn phím cho Terminal, Structured và Telegram. Giữ nguyên phím tự cấu hình. Hiển thị lựa chọn theo menu thực tế, phân biệt duyệt một lần và cho phép lâu dài. Thử menu khác ngôn ngữ, đổi thứ tự, xuống dòng và lịch sử còn chứa menu cũ.
- [x] Trả kết quả gửi từ `terminalSend.ts` lên `App.tsx`. Chỉ xóa trạng thái chờ khi phù hợp, báo rõ khi đang bận, mất quyền hoặc chưa rõ kết quả. Chặn nhấp đúp và không tự gửi lại.
- [ ] Thử Đồng ý, Từ chối, số, Enter, Esc, Tab, Ctrl+C, Ctrl+U và các nút sửa bản nháp trên Codex, Claude và Agy. Đối chiếu phím nhận được và hành động thực tế của CLI. Kiểm tra không gửi dư Enter, xóa nhầm bản nháp hoặc chạy prompt ghim khi chỉ muốn chèn.
- [x] Tái hiện lỗi nội dung dồn trái khi đổi tab, thoát Split View, thay zoom, F5 hoặc mở lại tab ẩn có output dài. So sánh số cột xterm và PTY sau khi bố cục ổn định. Kiểm tra dòng mới, tiếng Việt, emoji và ký tự sát mép phải. Lưu ảnh trước và sau trong workspace thử.

**Kết quả gói D · 25/12/2026**

- Đã thay lựa chọn số cố định bằng `shared/src/permissionMenu.ts`. Bot đối chiếu tin nhắn, mã yêu cầu, phiên, màn hình đã vẽ và thao tác nhập. Bàn phím yêu cầu trả lời tin gốc. Đã thử hai tab và tin cũ với Telegram mô phỏng. Chưa gửi tin qua bot thật.
- Edge kiểm tra các nút với ba phiên mô phỏng. Dùng Codex 0.180.0 và Claude 2.1.358 thật với API cục bộ để thử duyệt một lần, Esc, Enter, Ctrl+U, Tab và Ctrl+C. Agy trong hồ sơ tạm chỉ hiện màn hình đăng nhập, nên mục kiểm tra CLI thật vẫn mở.
- Ở chiều rộng pane 1.626 px, trước sửa xterm còn rộng 760 px ngay khi chuyển tab. Sau sửa, thoát Split View đồng bộ lên 1.576 px, tab vừa hiện ẩn khung hẹp tới khi xterm vẽ lại. Đo được 95 cột khi chia đôi, 197 cột khi mở rộng, 155 cột ở zoom CSS 125%, 197 cột sau F5 và đổi tab. Đã thử thêm 50 dòng dài vào tab ẩn. Dòng mới giữ tiếng Việt, emoji và ký tự cuối. Windows 10 có thể giữ ngắt dòng cũ trong lịch sử.
- Ảnh thử Edge ở `%TEMP%/studioC-8x8pqI` (trước) và `%TEMP%/studioC-bl5x5u` (sau), gồm `back-first.png`, `switched-first.png` và `restored.png`. Để chụp khung đầu, bài thử kéo dài riêng timer 50 ms. Số đo trước sửa cũng đã được kiểm tra với timer mặc định.
- Build đạt, `npm test` đạt 178/178 trong 39 tệp khi chạy riêng, không tăng timeout. Cảnh báo kích thước bundle Monaco vẫn còn.

**Bổ sung cuộn Agy · 25/12/2026.** Đã xử lý bánh xe khi Agy bắt chuột, nút Cuối trong màn hình riêng và lỗi cắt hàng khi cửa sổ thấp. Phiên mới dùng chế độ inline. Edge với PTY thử cuộn hết 220 dòng. Agy 1.6.4 xác nhận buffer thường ở màn hình đăng nhập. Build và 181/181 kiểm thử đạt. Giữ mục kiểm tra hội thoại thật ở trên.

**Kiểm tra Browser MCP · 25/12/2026.** Đã sửa lỗi xterm tính thiếu một màn hình khi tab ẩn nhận output. Trong ca thử 25 hàng, vị trí cuối tăng từ 1.121 lên đúng 1.146. Giữ dòng 173 khi tab ẩn nhận thêm 50 dòng. Sau khi tải lại giao diện, 4 phiên kết nối và hai tab Agy thật cuộn tới 265/265 và 1.025/1.025. Build đạt, Vitest 183/183. Chưa kiểm thử toàn bộ phím xác nhận trên hội thoại thật.

**Bổ sung gói D · 26/12/2026**

- [x] Sửa lỗi Chưa rõ vẫn đếm thời gian khi Agy trả lại ô nhập. Browser MCP đã kiểm tra bằng phiên mô phỏng. Khi thiếu tín hiệu bận, trở về Sẵn sàng và giữ hàng đợi.

- [x] Đặt hai nút Đầu và Cuối cạnh nhau trên thanh công cụ từng TUI, giữ nút Cuối nổi đếm dòng mới.

- [x] Hàng đợi chờ chuyển từ đang chạy sang ô nhập trống đã nhận diện. Kiểm tra lại màn hình trước khi dán và trước Enter. Giữ nháp khi có menu xin quyền.
- [x] Telegram yêu cầu chọn phiên khi có nhiều đích hoặc phiên ghim đã đóng. Không chuyển nút xem log cũ sang phiên khác.
- [x] Lưu nháp theo phiên qua F5, hiển thị trạng thái và thời gian từng tab, đếm dòng mới trên nút Cuối. Dọn timer, bộ đệm và nháp khi đóng tab.
- [x] Browser MCP với hai PTY mô phỏng trên Windows đã thử chuyển tab, Split View, zoom CSS 125%, F5, cuộn và đếm 13 dòng mới. Kiểm tra dữ liệu CLI nhận được gồm một prompt tiếng Việt với đúng một Enter, Esc để từ chối và 1 để đồng ý một lần. Không gửi phím vào phiên người dùng.
- [x] Build đạt. Vitest đạt 191/191 với 3 worker. Lần chạy mặc định cuối đạt 190/191 do Git Timeline vượt 5 giây. Chạy riêng Shadow Git đạt 7/7, ca Timeline mất 2.138 ms. Tiếp tục theo dõi ở §12.12.
- [ ] Đối chiếu các phím ở mục P1 trên Agy đăng nhập thật. Kiểm tra cả khi đang có nháp và sau khi đổi tab.
- [ ] Thử bot Telegram thật với hai phiên thử. Kiểm tra chọn đích, đóng phiên đã ghim và bấm lại nút xem log cũ. Xác minh phiên còn lại không nhận lệnh hoặc trả log thay phiên đã đóng.

<a id="goi-e"></a>

### 12.11. P1 · Gói E · Kiểm thử trình duyệt tự động

**Hoàn thành 26/12/2026.** `npm run test:e2e` gồm 14 ca trong 4 file, đạt hai lượt liên tiếp 14/14, không còn tiến trình hay thư mục tạm sau khi chạy. Không cần tài khoản AI thật.

- [x] Thêm Playwright vào devDependencies, `playwright.config.ts` và script `npm run test:e2e` ở thư mục gốc. Tạo `tests/e2e/fixtures/` chạy server riêng với CLI Node giả, dữ liệu tạm, cổng riêng và dọn tiến trình sau test.
- [x] Viết `tests/e2e/session.spec.ts` cho tạo 4 tab, giới hạn tab thứ 5 đang chạy, chia đôi, F5, đóng phiên và mở lại. Xác minh mỗi tab giữ đúng workspace và tunnel.
- [x] Viết `tests/e2e/composer.spec.ts` cho hai cửa sổ chiếm quyền, mất kết nối khi gửi, hàng đợi, file đính kèm và prompt dài có dấu. So sánh dữ liệu CLI giả nhận được với đầu vào.
- [x] Tự động hóa các ca hồi quy ở §12.10 bằng menu mô phỏng và ghi nhận phím tại CLI giả. Kiểm tra thao tác chỉnh bản nháp, đổi tab khi đang gửi, chuyển Split View và phục hồi kích thước sau F5.
- [x] Viết `tests/e2e/editor.spec.ts` cho tải Monaco theo nhu cầu, mở file và xem diff. Chạy `npm run test:e2e` hai lần liên tiếp, kiểm tra không còn tiến trình thử và không cần tài khoản AI thật.

<a id="goi-f"></a>

### 12.12. P1 · Gói F · Hiệu năng và độ bền trên Windows

**Đo ngày 26–27/12/2026.** Báo cáo ở `docs/STABILITY_REPORT.md`, số liệu gốc ở `docs/stability/2026-12-27/`, công cụ `tests/stability/soak.ts`. Đạt: build/test/e2e, p95 Ctrl+C, 50 lượt mở/đóng. Lỗi theo tiêu chí gốc: tỉ lệ RSS (có trần theo scrollback). Còn lại chưa chạy.

**Kiểm tra sau gói C ngày 25/12/2026.** Bản build khởi động được với hồ sơ tạm. Trang chủ và `GET /api/sessions` có xác thực trả HTTP 200. Server thử đã dừng với mã 0. Chưa kiểm thử toàn diện với tài khoản thật của Codex, Claude và Agy.

Lần kiểm tra đầu đạt 144/145 do ca khôi phục checkpoint theo hash vượt 5 giây. Chạy riêng Shadow Git đạt 7/7, ca này mất 1.734 ms. Chạy lại toàn bộ đạt 145/145 trong 38 file, cùng ca mất 4.560 ms.

- [ ] Đo thời gian tạo checkpoint trên repo lớn, thử hai CLI cùng sửa một workspace, dừng đột ngột server thử và kiểm tra khôi phục. Theo dõi dung lượng checkpoint qua nhiều lượt.
- [ ] Đo độ trễ từ khi bấm gửi tới lúc CLI nhận nội dung và Enter. Ghi riêng thời gian chờ Shadow Git và thử khi 4 PTY cùng xuất dữ liệu.
- [ ] Theo dõi lỗi timeout tái xuất hiện ở `tests/unit/shadowGit.test.ts`. Đo riêng thời gian đọc Timeline, lấy diff và khôi phục khi chạy cùng các test khác trước khi quyết định điều chỉnh timeout.

- [x] Chạy riêng `npm test -- tests/unit/shadowGit.test.ts` và so với 5 lần chạy toàn bộ. Đo thời gian tạo checkpoint và Undo trên repo tạm. Xác định bước gây vượt 5 giây trước khi điều chỉnh timeout, giữ kiểm tra nội dung file sau khôi phục.
- [x] Chạy `npm run build`, `npm test` và `npm run test:e2e` trên cùng bản mã. Ghi phiên bản, kết quả và log lỗi còn tồn tại vào `docs/STABILITY_REPORT.md`. *(27/12: đạt cả ba, 192/192 và 14/14.)*
- [x] Chạy 4 PTY thử trong 15 phút. Ghi RSS, CPU, số WS, PID và dung lượng buffer từng phút. Đo p95 phản hồi Ctrl+C. Đối chiếu mục tiêu ban đầu ở mục 8 là p95 ≤ 200 ms và RSS phút 15 ≤ 1,25 lần phút 2. *(27/12: p95 16 ms đạt. RSS 2,49× không đạt tiêu chí gốc, tăng theo scrollback 20.000 dòng và dừng ở khoảng 448 MB với 4 PTY. Chờ quyết định đổi tiêu chí hoặc giảm scrollback, xem báo cáo mục 6.)*
- [x] Mở và đóng 50 lượt tab trên workspace thử. Sau khi hết thời gian giữ phiên, đối chiếu số process, session, WS và bộ nhớ với mốc đầu. Điều tra nếu tài nguyên tăng qua từng đợt. *(27/12: đạt, về 0 process, 0 phiên, 0 WS; RSS 97,7 MB so với mốc đầu 84,5 MB, không tăng theo lượt.)*
- [ ] Ngắt WS dưới và trên 10 phút, thử sleep/wake Windows riêng. Kiểm tra reconnect đúng phiên khi còn hạn, báo phiên hết hạn khi server đã dọn và không tự gửi lại prompt dở dang.
- [ ] Thử thủ công với Codex, Claude, Agy và một CLI tùy chỉnh nếu có sẵn. Kiểm tra Telex/VNI, paste dài, scrollback, đổi kích thước và chuyển Terminal/Structured. Đánh dấu rõ môi trường thiếu CLI hoặc chưa đăng nhập.
- [ ] Chạy tải 8 giờ bằng CLI giả, mở rộng đến 24 giờ nếu cần kiểm tra xu hướng bộ nhớ. Ghi các lần mất kết nối, độ trễ, tài nguyên sau khi đóng hết tab và khả năng mở phiên mới.
- [x] Tổng kết từng ca theo **Đạt / Lỗi / Chưa chạy**. Đính kèm bước tái hiện cho lỗi còn mở và cập nhật trạng thái mục 12 theo bằng chứng thực tế. *(27/12: `docs/STABILITY_REPORT.md` mục 5–6. Cập nhật lại khi chạy các ca còn lại.)*

<a id="goi-g"></a>
### 12.13. P3 · Gói G · Tách file theo trách nhiệm, mỗi lần một nhóm

Sau mỗi dòng dưới đây, chạy build, Vitest và nhóm Playwright liên quan trước khi chuyển sang dòng kế tiếp. Giữ đường dẫn API, định dạng dữ liệu lưu và hành vi phím tắt.

- [ ] Tách quản lý tab và phiên từ `client/src/App.tsx` sang `client/src/hooks/useWorkspaceTabs.ts` và `useCliSession.ts`. Kiểm tra không remount `TerminalView` khi chuyển tab.
- [ ] Tách bộ đệm Structured và phím tắt sang `useStructuredLogs.ts` và `useKeyboardShortcuts.ts`. Đo số lần render khi tab ẩn nhận output.
- [x] Thêm ca di chuyển con trỏ trong `tests/unit/structuredLogParser.test.ts`. Structured ghép ANSI bị cắt, cập nhật dòng tiến độ, giữ lịch sử ngoài 80 dòng gần nhất và bảo vệ prompt đã gửi.
- [ ] Tách hàng đợi, file đính kèm và dự đoán prompt từ `SmartPromptComposer.tsx` sang `client/src/features/composer/`. Kiểm tra Enter, Shift+Enter, Tab, Esc, chuyển tab và hủy dự đoán cũ.
- [ ] Tách các nhóm cài đặt CLI và Git từ `CliSettingsModal.tsx` và `GitManagerModal.tsx` vào `client/src/features/cli-settings/` và `client/src/features/git/`. Thử đóng, mở lại và hủy thay đổi.
- [ ] Lập danh sách method và path ngay trước khi tách route (144 khai báo ở lần kiểm tra gần nhất). Tách lần lượt sessions, CLI, Git, tunnel và Telegram vào `server/src/http/routes/`. Giữ thứ tự xác thực, giới hạn JSON và xử lý lỗi. Đối chiếu danh sách route sau từng nhóm.
- [ ] Tách nghiệp vụ hội thoại khỏi `server/src/services/cliSettingsService.ts` vào `server/src/services/conversation/`. Chạy lại các test lọc workspace, thùng rác và xuất nhập hội thoại.
- [ ] Tách `client/src/api.ts` thành `client/src/api/httpClient.ts` và các module theo nhóm route. Giữ điểm import cũ trong thời gian chuyển đổi. Kiểm tra token, lỗi 401, 404 và 5xx.
- [ ] Chia `client/src/index.css` thành các file trong `client/src/styles/` theo biến, bố cục, terminal, composer và modal. So sánh ảnh trước và sau ở màn hình hẹp, rộng và split view.
- [ ] Rà tài liệu ở thư mục gốc, gom tài liệu lịch sử vào `docs/` sau khi kiểm tra liên kết. Giữ nguyên vị trí các file hướng dẫn dự án và cập nhật sơ đồ thư mục trong README.

<a id="goi-h"></a>

### 12.14. P3 · Gói H · Tiện ích đề xuất

Chưa chốt phạm vi triển khai. Rà tính năng có sẵn trước khi chọn từng mục.

- [ ] Tổng hợp hạn mức từ các bảng Usage hiện có. Hiển thị nguồn, thời điểm cập nhật và trạng thái thiếu dữ liệu.
- [ ] Cho phép đặt ngưỡng cảnh báo hạn mức và tránh thông báo lặp trong cùng kỳ.
- [x] Hiển thị thời gian chạy theo từng lượt AI trên mỗi tab.
- [x] Phân biệt trạng thái đang chạy, chờ xác nhận, hoàn thành và gặp lỗi trên tab.
- [ ] Cho phép tìm và chèn lại prompt từ lịch sử dùng chung giữa các CLI, có lọc theo workspace và xóa lịch sử.
- [ ] Tìm nội dung trên nhiều tab TUI và mở đúng vị trí kết quả.
- [ ] Sao lưu và khôi phục cấu hình, cho xem trước thay đổi và loại trừ thông tin đăng nhập.
- [ ] Thêm trang chẩn đoán phiên bản CLI, kết nối và lỗi gần nhất. Che dữ liệu nhạy cảm khi xuất báo cáo.
