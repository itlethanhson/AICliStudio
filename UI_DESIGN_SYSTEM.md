# Quy Chuẩn Màu Sắc & Thiết Kế Giao Diện — AICliStudio (UI/UX Pro Max)

> Tài liệu chuẩn hóa Design System cho **AICliStudio**, áp dụng nguyên tắc *Developer Tools / Dark Mode / Developer Mono* và tuân thủ **WCAG AA (độ tương phản ≥ 4.5:1)**, không dùng icon emoji, và tuân thủ CSP `default-src 'self'`.

---

## 1. Bảng Màu Cốt Lõi (Color Tokens — 3 Tầng Độ Sâu)

| Token CSS | Giá trị Hex | Vai trò sử dụng |
| :--- | :--- | :--- |
| `--bg-canvas` | `#090d12` | Nền chính toàn ứng dụng, bao quanh khung terminal |
| `--bg-surface` | `#10151c` | Topbar, Status Bar, Modal, Floating Drawer |
| `--bg-elevated` | `#18202a` | Card, nút bấm, pill, input, menu popover |
| `--bg-hover` | `#202b38` | Trạng thái hover của nút bấm & danh sách thư mục |
| `--border-subtle` | `rgba(255, 255, 255, 0.08)` | Viền phân tách Topbar, Status Bar, danh sách |
| `--border-strong` | `rgba(255, 255, 255, 0.16)` | Viền nút bấm, input, modal, popover |
| `--text-main` | `#edf2f7` | Chữ chính (độ tương phản > 13:1 trên nền tối) |
| `--text-muted` | `#94a3b8` | Nhãn phụ, metadata, placeholder (tương phản > 5.8:1) |
| `--text-dim` | `#64748b` | Đường dẫn rút gọn, separator breadcrumb |

---

## 2. Màu Ngữ Nghĩa (Semantic & Accent Colors)

| Nhóm | Token / Giá trị | Mục đích |
| :--- | :--- | :--- |
| **Primary / Running** | `#10b981` (hover `#059669`) · Soft: `rgba(16, 185, 129, 0.14)` · Text on pill: `#34d399` | Hành động chính (`Start Codex`), trạng thái `running`, CLI sẵn sàng |
| **Warning / Full Permission** | `#f59e0b` · Soft: `rgba(245, 158, 11, 0.14)` · Text on pill: `#fbbf24` | Cảnh báo `Full Access (Full Permission)`, trạng thái `detached` |
| **Danger / Destructive** | `#ef4444` (hover `#dc2626`) · Soft: `rgba(239, 68, 68, 0.14)` · Text on pill: `#fca5a5` | `Kill Phiên`, `Shutdown`, thông báo lỗi, modal xác nhận nguy hiểm |
| **Focus Ring (A11y)** | `#38bdf8` (`outline: 2px solid #38bdf8; outline-offset: 2px`) | Vòng focus bàn phím (`:focus-visible`) chỉ áp dụng cho `button`; **tất cả `input`, `textarea`, `select` phải bỏ `outline` (`outline: none`)** |

---

## 3. Typography & Kích Thước Chuẩn

* **UI Sans Stack (local):** `'IBM Plex Sans', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`
* **Code / Mono Stack (local):** `'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace` (kèm `font-variant-numeric: tabular-nums` cho kích thước `cols × rows` và bộ đếm).
* **Spacing Scale:** `4px` · `8px` · `12px` · `16px` · `20px` · `24px`.
* **Border Radius:** `6px` (nút, input, pill) · `8px` (khung terminal, danh sách) · `10px` (modal, drawer, card).
* **Chiều cao chuẩn:**
  * Topbar: `52px`
  * Nút bấm / Input / Pill điều khiển: `32px` (nút mini trong toolbar/drawer: `26px`–`28px`)
  * Status Bar: `26px`

---

## 4. Quy Chuẩn Icon, Tương Tác & Accessibility

* **100% Inline Stroke SVG** (`strokeWidth="2"`, `aria-hidden="true"`): Tuyệt đối không dùng emoji (`📁`, `🚀`, `⚙️`) làm icon giao diện.
* **Transitions:** `150ms ease` cho màu nền/viền/opacity; tôn trọng `@media (prefers-reduced-motion: reduce)`.
* **Modals & Popovers:** Bắt buộc có `role="dialog"` / `role="menu"`, đóng nhanh bằng phím `Escape` hoặc click ra ngoài popover.
* **Input & Form Controls (Bắt buộc):** Tất cả `input`, `textarea`, `select` khi click hoặc focus (`:focus`, `:focus-visible`) phải bỏ hoàn toàn `outline` (`outline: none;`), chỉ dùng thay đổi màu viền (`border-color`) nếu cần nhấn mạnh trạng thái.
* **Thanh cuộn tối (Dark Scrollbars):** Toàn bộ vùng cuộn (ô câu lệnh mẫu/snippets, modal, danh sách, textarea, Command Palette, Structured Cards, terminal) phải dùng thanh cuộn tối (`scrollbar-width: thin; scrollbar-color: #374151 transparent;` và `::-webkit-scrollbar` track `transparent`, thumb `#374151`), tuyệt đối không để thanh cuộn trắng mặc định của trình duyệt.
