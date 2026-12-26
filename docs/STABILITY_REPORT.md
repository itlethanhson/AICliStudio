# Báo cáo độ bền · PLAN §12.12 (Gói F)

> Đo ngày **26–27/12/2026** · commit `62d5068` cộng các thay đổi công cụ đo trong cùng commit với báo cáo này.
> Số liệu gốc: [`docs/stability/2026-12-27/`](stability/2026-12-27/).

## 1. Môi trường

| Mục | Giá trị |
|---|---|
| Hệ điều hành | Windows 10 Pro build 19045 (ConPTY, chưa có reflow) |
| Máy | Intel Core i5-13400F · 31,8 GB RAM |
| Node.js | v24.22.3 |
| Thư viện chính | node-pty 1.1.0 · @xterm/headless 6.0.0 · ws 8.23.1 · @playwright/test 1.66.0 |
| Bản chạy | Bản build production (`server/dist`, `client/dist`), hồ sơ tạm, cổng ngẫu nhiên |
| CLI | CLI giả `tests/e2e/fixtures/fake-cli.mjs`, không gọi mạng hay tài khoản AI |

## 2. Build và kiểm thử trên cùng bản mã

| Lệnh | Kết quả |
|---|---|
| `npm run build` (gồm `typecheck:tests`) | Đạt, mã thoát 0 |
| `npm test` | Đạt, 41/41 file, 192/192 ca |
| `npm run test:e2e` | Đạt, 14/14 ca trong 1,7 phút |

Không còn log lỗi tồn đọng. Lỗi timeout cũ ở `tests/unit/shadowGit.test.ts` không xuất hiện lại trong lượt này.

## 3. Cách đo

Công cụ: `tests/stability/soak.ts`, chạy bằng `tsx` với server tách biệt giống bộ E2E.

```bash
npm run build
npx tsx tests/stability/soak.ts soak 15 out.json                      # 4 PTY, 20 dòng/giây mỗi PTY
FAKE_CLI_STREAM_LPS=60 npx tsx tests/stability/soak.ts soak 12 out.json  # đổ đầy scrollback nhanh hơn
npx tsx tests/stability/soak.ts cycle 50 out.json                     # 50 lượt mở/gửi/đóng phiên
```

- **Soak**: 4 PTY trên hai workspace liên tục in dòng tiếng Việt (`/stream`). Cứ 10 giây mỗi PTY nhận Ctrl+C, đo thời gian tới khi chuỗi `^C [stopped]` quay về qua WebSocket rồi chạy lại stream. Mỗi phút gắn lại một PTY (xoay vòng) để đọc dung lượng replay, ghi RSS và CPU của server, RSS và số CLI giả còn sống, số kết nối TCP và số phiên đang chạy.
- **Cycle**: mỗi lượt tạo phiên, kết nối WS, chờ dấu nhắc, gõ `vòng i`, chờ CLI xác nhận rồi xóa phiên. Chụp tài nguyên sau mỗi 10 lượt, sau 5 giây và sau khi qua 60 giây giữ phiên đã thoát.
- CLI giả được xác nhận theo dòng lệnh chứa `fake-cli.mjs`, vì Windows dùng lại PID.
- Tốc độ stream thực tế thấp hơn tham số vì bộ hẹn giờ Windows có độ phân giải khoảng 15,6 ms: khoảng 1.000 dòng/phút ở mức 20 và 2.000 dòng/phút ở mức 60, mỗi dòng khoảng 104 byte.

## 4. Kết quả

### 4.1. Soak 4 PTY · 15 phút · 20 dòng/giây

| Phút | RSS server (MB) | CPU server (%) | Replay 1 PTY (KB) |
|---:|---:|---:|---:|
| 1 | 138,5 | 3,2 | 100,9 |
| 2 | 156,3 | 4,1 | 200,7 |
| 5 | 223,2 | 2,1 | 503,9 |
| 8 | 320,2 | 1,5 | 804,9 |
| 10 | 337,7 | 2,9 | 1.006,1 |
| 12 | 347,2 | 1,9 | 1.208,6 |
| 15 | 388,7 | 0,9 | 1.514,7 |

- Ctrl+C: 359 lần, p50 5,9 ms, **p95 16 ms**, max 17,2 ms. Không lỗi, không mất phản hồi.
- Suốt 15 phút: 4/4 phiên `running`, 4/4 CLI giả sống (RSS ổn định khoảng 223–225 MB cho cả 4), 5 kết nối TCP (4 WS cùng 1 HTTP keep-alive).
- RSS phút 15 / phút 2 = **2,49**.

### 4.2. Soak 4 PTY · 12 phút · 60 dòng/giây (kiểm tra trần bộ nhớ)

| Phút | RSS server (MB) | CPU server (%) | Replay 1 PTY (KB) |
|---:|---:|---:|---:|
| 2 | 190,3 | 2,3 | 405,4 |
| 4 | 255,5 | 1,4 | 809,0 |
| 6 | 362,0 | 2,2 | 1.217,5 |
| 8 | 392,6 | 1,9 | 1.624,8 |
| 10 | 442,5 | 3,3 | 2.034,1 |
| 11 | 447,6 | 3,4 | 2.067,3 |
| 12 | 448,7 | 3,4 | 2.069,3 |

- Ctrl+C: 287 lần, p50 14,6 ms, **p95 16 ms**, max 20,7 ms. Không lỗi.
- Replay dừng ở **khoảng 2,07 MB mỗi PTY** khi đủ 20.000 dòng scrollback của `HeadlessScreenBuffer`. RSS dừng theo ở **khoảng 448 MB**: phút 11 so với phút 10 tăng 1,2%, phút 12 so với phút 11 tăng 0,2%.

### 4.3. Mở và đóng 50 phiên

| Mốc | RSS server (MB) | CLI giả sống | Phiên liệt kê | Phiên hoạt động | TCP |
|---|---:|---:|---:|---:|---:|
| Mốc đầu (sau 1 lượt khởi động) | 84,5 | 0 | 1 | 0 | 2 |
| Sau 10 lượt | 96,7 | 0 | 11 | 0 | 1 |
| Sau 30 lượt | 110,2 | 0 | 31 | 0 | 1 |
| Sau 50 lượt | 120,3 | 0 | 51 | 0 | 1 |
| Sau 5 giây | 97,6 | 0 | 51 | 0 | 0 |
| Sau 60 giây giữ phiên | **97,7** | **0** | **0** | **0** | **0** |

- Không lỗi. Thời gian từ tạo phiên tới dấu nhắc: p50 106,7 ms, p95 162,9 ms, max 183,2 ms.
- Phiên đã thoát được giữ 60 giây (`retentionTimer` trong `PtySession`) rồi giải phóng hết. Không còn process, phiên hay kết nối sót lại.
- RSS cuối cao hơn mốc đầu 13 MB và giống nhau ở hai mốc +5 giây và +70 giây. Phần này là heap V8 chưa trả về hệ điều hành, không tăng theo số lượt. Hai lượt chạy độc lập cho cùng kết quả (97,2 và 97,7 MB).

## 5. Tổng kết theo ca

| Ca (§12.12) | Trạng thái | Ghi chú |
|---|---|---|
| Build, Vitest, Playwright trên cùng bản mã | **Đạt** | 192/192, 14/14 |
| 4 PTY 15 phút · p95 Ctrl+C ≤ 200 ms | **Đạt** | p95 16 ms ở cả hai tốc độ |
| 4 PTY 15 phút · RSS phút 15 ≤ 1,25 × phút 2 | **Lỗi theo tiêu chí gốc** | 2,49×. RSS tăng theo scrollback và có trần, xem mục 6 |
| Mở/đóng 50 phiên, đối chiếu sau thời gian giữ phiên | **Đạt** | Về 0 process, 0 phiên, 0 WS |
| Ngắt WS dưới/trên 10 phút, sleep/wake Windows | Chưa chạy | Cần máy thật ngủ/thức. Bộ E2E đã có ca rớt WS ngắn |
| Thử tay với Codex, Claude, Agy, CLI tùy chỉnh | Chưa chạy | Cần tài khoản thật. Đã thử Agy 1.6.4 tới màn hình chọn giao diện (không đăng nhập) |
| Tải 8 giờ bằng CLI giả | Chưa chạy | Lệnh: `npx tsx tests/stability/soak.ts soak 480 out.json` |
| Checkpoint trên repo lớn, hai CLI cùng workspace, dừng server đột ngột | Chưa chạy | |
| Độ trễ gửi tới CLI và thời gian chờ Shadow Git khi 4 PTY cùng xuất | Chưa chạy | |
| Timeout Timeline ở `shadowGit.test.ts` | Theo dõi | Không tái xuất hiện trong lượt này |

## 6. Lỗi còn mở: RSS tăng theo scrollback

**Hiện tượng:** RSS server tăng tuyến tính trong lúc PTY in dữ liệu, gấp 2,4–2,5 lần sau 12–15 phút.

**Nguyên nhân:** mỗi phiên giữ một terminal `@xterm/headless` với `scrollback: 20000` để replay khi gắn lại. Bộ nhớ tăng tới khi đầy 20.000 dòng rồi dừng. Với 120 cột, mỗi PTY đầy scrollback chiếm khoảng **90 MB** trong server: (448 − 84) / 4. Đây không phải rò rỉ. Tiêu chí 1,25× ở mục 8 chỉ đúng nếu scrollback đã đầy trước phút 2.

**Tái hiện:**

```bash
npm run build
FAKE_CLI_STREAM_LPS=60 npx tsx tests/stability/soak.ts soak 12 out.json
```

Xem `samples[].serverRssMb` và `samples[].replayKb`.

**Hướng xử lý (chờ quyết định):**

1. Đổi tiêu chí thành "RSS không tăng quá 5% trong 3 phút sau khi scrollback đầy" và giữ trần khoảng 90 MB mỗi PTY. Thêm vào README như yêu cầu bộ nhớ (khoảng 450 MB khi 4 tab đầy scrollback).
2. Hoặc giảm scrollback headless (ví dụ 10.000 dòng) hay cho cấu hình được. Đổi lại, lịch sử khi gắn lại sẽ ngắn hơn.

## 7. Ghi chú công cụ

- Lượt 20 dòng/giây chạy với bản `soak.ts` cũ. Cột Ctrl+C trong từng dòng log phút của lượt này thuộc về phút trước. Số tổng (p50/p95/max) vẫn đúng. Bản hiện tại đã sửa.
- Lượt 50 phiên đầu tiên chạy song song một bài thử Playwright khác và ghi nhầm 3 CLI giả còn sống do trùng PID. Đã đo lại sau khi xác nhận theo dòng lệnh: 0.
