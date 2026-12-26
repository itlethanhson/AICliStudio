# Danh Sách Model AI Miễn Phí & Hướng Dẫn Kết Nối Custom CLI

> **Cập nhật:** 2026-12-18  
> **Nguồn kiểm tra:** `https://openrouter.ai/models?max_price=0&output_modalities=text` & `https://raon-console.krafton.ai/`

---

## 1. OpenRouter Free Models (`$0/M` input & output tokens)

### Nhóm 1: Mạnh nhất cho Coding, Reasoning & Agent
| Trạng thái | Tên Model | Model ID | Context | Điểm nổi bật |
| :--- | :--- | :--- | :--- | :--- |
| ✅ **Dùng bình thường** | **NVIDIA: Nemotron 3 Ultra** | `nvidia/nemotron-3-ultra-550b-a55b:free` | — | 550B MoE (55B active), Top Programming (#37), rất mạnh cho lập trình & suy luận |
| ⚠️ **429 (Rate limit)** | **Z.ai: GLM 5.3** | `z-ai/glm-5.3:free` | 1M | Reasoning model chuyên cho software engineering & agent dài hạn |
| ✅ **Dùng bình thường** | **NVIDIA: Nemotron 3.5 Super VL** | `nvidia/nemotron-3.5-super-vl:free` | — | 120B MoE (12B active), Top Programming (#38), hỗ trợ text + ảnh/screenshot |

### Nhóm 2: Nhanh, Hỗ trợ Tool Calling & Tiếng Việt Tốt
| Trạng thái | Tên Model | Model ID | Context | Điểm nổi bật |
| :--- | :--- | :--- | :--- | :--- |
| ⚠️ **429 (Rate limit)** | **Google: Gemma 4 31B** | `google/gemma-4-31b-it:free` | 256K | 30.7B dense, native function calling, hỗ trợ 140+ ngôn ngữ |
| ⚠️ **429 (Rate limit)** | **Google: Gemma 4 26B A4B** | `google/gemma-4-26b-a4b-it:free` | — | 25.2B MoE (3.8B active), phản hồi rất nhanh |
| ✅ **Dùng bình thường** | **Recursive: Flint 1.1** | `recursive/flint-v1.1:free` | 262K | 39.8B MoE (2.5B active), tối ưu riêng cho coding agents |
| ✅ **Dùng bình thường** | **NVIDIA: Nemotron 3.5 Lightning** | `nvidia/nemotron-3.5-lightning:free` | — | 30B MoE (3B active), tốc độ cao cho workload agent |

### Nhóm không phù hợp cho chat/coding CLI
- `scaledown/toolcall:free`, `scaledown/toolcall-fast:free`: chỉ xuất JSON tool call, không sinh text trả lời.
- `liquid/lfm-3-1.7b:free`: quá nhỏ (1.7B) cho tác vụ lập trình phức tạp.

---

## 2. Raon Claude (`raon-1-mini`) — ✅ Dùng bình thường
- **Base URL (Anthropic):** `https://raon-api.krafton.ai`
- **Base URL (OpenAI):** `https://raon-api.krafton.ai/v1`
- **Model ID:** `raon-1-mini` (context 262K)
- **Chi phí hiện tại:** `$0.000000 / 1M tokens` (input, output, cache)
- **Rate Limits:** `100 RPM` · `2,000,000 ITPM` · `512,000 OTPM`

---

## 3. Lưu Ý Khi Cấu Hình Custom CLI Trong AICliStudio

1. **Với OpenRouter:**
   - **Codex CLI / OpenAI-compatible:** Base URL `https://openrouter.ai/api/v1`, chọn đúng Model ID có đuôi `:free`.
   - **Claude Code (`claude.cmd`):** OpenRouter hỗ trợ endpoint Anthropic tại `https://openrouter.ai/api` (không có `/v1` ở cuối).
2. **Tách `CLAUDE_CONFIG_DIR` khi dùng `claude.cmd` cho Custom CLI:**
   - Để tránh bị ghi đè bởi cấu hình mặc định trong `~/.claude/settings.json`, luôn đặt `CLAUDE_CONFIG_DIR` trỏ tới thư mục riêng (ví dụ `C:\Users\nina2020-cus\.aiclistudio\raon-claude-config`) cùng:
     - `ANTHROPIC_BASE_URL`
     - `ANTHROPIC_AUTH_TOKEN`
     - `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`
     - `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`

---

## 4. 3 Nguồn API Free `$0` Khác (Không Cần Thẻ)

### 1) NVIDIA NIM (`https://build.nvidia.com`)
- **Base URL (OpenAI-compatible):** `https://integrate.api.nvidia.com/v1`
- **Model nổi bật:** `nvidia/nemotron-3-ultra-550b-a55b`, `nvidia/nemotron-3.5-super-vl`, `deepseek-ai/...`
- **Hạn mức & Lưu ý:** Miễn phí không cần thẻ (~40 RPM tùy model), dùng cho **prototyping / non-commercial**; không bị chia sẻ hàng chờ như `:free` trên OpenRouter.

### 2) Google AI Studio (`https://aistudio.google.com`)
- **Base URL (OpenAI-compatible):** `https://generativelanguage.googleapis.com/v1beta/openai`
- **Đăng nhập:** Chỉ cần **Gmail cá nhân bình thường** (`@gmail.com`), không cần Gmail Pro hay gắn thẻ.
- **Hạn mức Free Tier (tính theo Project, xem trực tiếp tại `aistudio.google.com/rate-limit`):**
  - **Dòng Flash:** ~5 – 15 RPM, tối đa ~1,500 RPD, tới ~1M TPM.
  - **Dòng Pro / Reasoning:** ~2 – 5 RPM, ~50 – 100 RPD.
  - **Reset RPD:** 00:00 PT (~14:00 – 15:00 giờ Việt Nam).
- **Lưu ý bảo mật:** Dữ liệu Free Tier có thể được Google dùng để cải thiện sản phẩm — tránh gửi secret hoặc code nội bộ nhạy cảm.

### 3) Groq (`https://console.groq.com`)
- **Base URL (OpenAI-compatible):** `https://api.groq.com/openai/v1`
- **Điểm mạnh:** Tốc độ phản hồi cực nhanh (LPU), tương thích OpenAI 100% (Llama & open-weight reasoning models).
- **Hạn mức & Lưu ý:** Không cần thẻ; có giới hạn TPM và RPD theo từng model, phù hợp cho tác vụ hỏi đáp nhanh hoặc sửa lỗi ngắn.

