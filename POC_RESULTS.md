# Kết Quả Chạy POC 1 & POC 2 (Bước 0)

> **Ngày kiểm chứng:** `2026-12-02`
> **Môi trường thực tế:** Windows 10 (`Windows_NT 10.0.19045`), Node.js `v24.22.3`, npm `11.19.1`, `node-pty@1.1.0`, `ws@8.18.0`, `codex-cli 0.172.0`.

---

## 1. Kết quả POC 1 (`node-pty` trên Windows + `codex.ps1`)
Script kiểm chứng: [poc1-pty-spawn.mjs](file:///d:/RBWStack/www/tool/AICliStudio/server/poc/poc1-pty-spawn.mjs) (`npm run poc:1`)

| Hạng mục kiểm tra | Kết quả thực tế | Ghi chú kỹ thuật |
| :--- | :--- | :--- |
| **Cài đặt `node-pty@1.1.0` trên Node 24** | **ĐẠT** (có sẵn prebuild, import & `pty.spawn()` chạy ngay) | npm 11 hiển thị cảnh báo `allowScripts` với install-scripts, nhưng thư viện đã hoạt động trực tiếp trên Node `v24.22.3`. |
| **UTF-8 tiếng Việt & `resize()` trên ConPTY** | **ĐẠT** (`exitCode: 0`, `1291 ms`) | Hiển thị chuẩn: `Tiếng Việt có dấu: Đặng Thị Ngọc Ánh — OK` khi thiết lập `LANG=en_US.UTF-8` và `[Console]::OutputEncoding`. |
| **Phương án A:** `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File codex.ps1 --version` | **ĐẠT** (`exitCode: 0`, `1417 ms`) | Hoạt động tốt, không phụ thuộc ExecutionPolicy hệ thống, nhưng thêm 1 tầng process `powershell.exe` (~250 ms chậm hơn). |
| **Phương án B:** `cmd.exe /d /c codex.cmd --version` | **ĐẠT** (`exitCode: 0`, `1211 ms`) | Hoạt động, nhanh hơn PowerShell nhưng dính shell `cmd.exe` (rủi ro quoting ký tự đặc biệt của `cmd`). |
| **Phương án C (Khuyên dùng):** `node.exe <npm_modules>/@openai/codex/bin/codex.js` | **ĐẠT** (`exitCode: 0`, `1168 ms`) | **Nhanh nhất, ít lớp trung gian nhất**, truyền tham số có dấu cách + dấu ngoặc kép + tiếng Việt nguyên vẹn (`Test 3A: exitCode 0`). |
| **Quoting dấu cách & Unicode (`Test 3A`)** | **ĐẠT** (`exitCode: 0`, `1127 ms`) | Truyền nguyên vẹn `Xin chào "thế giới" & folder có dấu cách`. |
| **`Ctrl+C` (`\x03`) dưới tải (`Test 4`)** | **ĐẠT** (`exitCode: -1073741510` = `0xC000013A` STATUS_CONTROL_C_EXIT) | ConPTY nhận `\x03` và ngắt tiến trình con đang xả output liên tục; thời gian thoát ~`1154–1156 ms` (gồm cả startup + interval). |
| **Đọc `childStartTime` cho `processRegistry` (`Test 5`)** | **ĐẠT** (`2026-12-02T13:44:15.1512753+07:00`) | `(Get-Process -Id <pid>).StartTime.ToString('o')` lấy được timestamp chính xác đến 100ns. |

**Quyết định rút ra cho `windowsSpawn.ts`:**
* Với `codex` và `claude` (đều là npm global packages): **ưu tiên Phương án C** (resolve entry `.js` trong `%APPDATA%\npm\node_modules\...` và spawn trực tiếp bằng `node.exe`), **fallback về Phương án A** (`powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File ...`) nếu cấu trúc cài đặt khác.
* Với `agy.exe`: spawn trực tiếp binary native.

---

## 2. Kết quả POC 2 (Frame Benchmark & End-to-End Flow Control)
Script kiểm chứng: [poc2-flow-replay.mjs](file:///d:/RBWStack/www/tool/AICliStudio/server/poc/poc2-flow-replay.mjs) (`npm run poc:2`)

| Bài đo | Kết quả thực tế | Kết luận |
| :--- | :--- | :--- |
| **Benchmark 5.000 × 1 KB frames (5.12 MB)** | **Binary:** `70.04–107.83 ms`<br>**JSON String:** `100.66–117.54 ms` | **Chốt dùng Binary Frame (`Uint8Array`)** cho dữ liệu PTY vì nhanh hơn ~10–30% và tránh hoàn toàn chi phí encode/decode UTF-8 & JSON lặp lại. |
| **Ring Buffer (1 MiB) + `Ctrl+C` dưới tải** | `ringSizeBytes: 1047881` (~1 MiB giữ trần ổn định)<br>`exitCode: -1073741510` (`STATUS_CONTROL_C_EXIT`)<br>`ctrlCDelayMs: 1026.51 ms` | Ring buffer giữ trần 1 MiB không phình bộ nhớ; `Ctrl+C` xuyên qua luồng output lớn và ngắt tiến trình thành công. |
| **Ngưỡng Watermark đề xuất cho Milestone 1** | Server `ws.bufferedAmount`: `HIGH_WATER = 256 KB`, `LOW_WATER = 64 KB`<br>Client `pendingBytes`: `HIGH_WATER = 128 KB`, `LOW_WATER = 32 KB` | Giữ nguyên cấu hình hợp nhất `ptyShouldBePaused = clientPaused || socketPaused`, không bật `handleFlowControl` của `node-pty`. |
