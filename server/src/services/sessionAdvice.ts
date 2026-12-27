import { LONG_CONTEXT, type InsightFinding, type InsightFindingId, type SessionInsight } from '@aiclistudio/shared';
import { contextOf, type Transcript } from './sessionTranscripts.js';

type Analysed = Omit<SessionInsight, 'findings' | 'planText' | 'handoffText'>;

const HEAVY_START = 20_000;
const IDLE_MS = 5 * 60_000;
const MANY_COMPACTIONS = 5;
const MUCH_OUTPUT = 100_000;
const VERY_MUCH_OUTPUT = 250_000;

export const LEVEL_ORDER: Record<InsightFinding['level'], number> = { high: 0, medium: 1, info: 2 };

export function shortTokens(value: number): string {
  const short = (n: number) => n.toFixed(n < 10 ? 1 : 0).replace(/\.0$/, '').replace('.', ',');
  if (value >= 999_500) return `${short(value / 1_000_000)} triệu`;
  return value >= 1_000 ? `${short(value / 1_000)} nghìn` : String(Math.round(value));
}

/** Local rules only: checking a chat must not cost tokens itself. */
export function buildFindings(data: Analysed, transcript: Transcript): InsightFinding[] {
  const { calls } = transcript;
  if (!calls.length) return [];
  const contexts = calls.map(contextOf);
  const read = Math.max(1, contexts.reduce((sum, value) => sum + value, 0));
  const percent = (tokens: number) => Math.round((tokens / read) * 100);
  const found: InsightFinding[] = [];
  const add = (id: InsightFindingId, tokens: number, title: string, detail: string, action: string, level?: InsightFinding['level']) => {
    const share = tokens / read;
    found.push({
      id, tokens: Math.round(tokens), title, detail, action,
      level: level ?? (share >= 0.25 ? 'high' : share >= 0.05 ? 'medium' : 'info'),
    });
  };

  const long = contexts.filter((value) => value > LONG_CONTEXT);
  if (long.length >= 5) {
    const extra = long.reduce((sum, value) => sum + value - LONG_CONTEXT, 0);
    add(
      'long-context',
      extra,
      'Phiên kéo quá dài',
      `${long.length}/${calls.length} lượt gọi model phải đọc trên ${shortTokens(LONG_CONTEXT)} token, cao nhất ${shortTokens(data.peakContext)}.`,
      'Xong một việc thì mở phiên mới kèm bản tóm tắt. Nếu còn làm tiếp việc đó, nén ngữ cảnh (/compact) ở điểm nghỉ.'
    );
  }

  const overhead = Math.max(0, data.firstContext - (transcript.prompts[0]?.tokens ?? 0));
  if (overhead >= HEAVY_START) {
    add(
      'start-overhead',
      overhead * calls.length,
      'Phần nạp sẵn đầu phiên lớn',
      `Lượt đầu đã đọc khoảng ${shortTokens(overhead)} token trước khi làm gì (hướng dẫn dự án, skill, công cụ, MCP). Phần này được đọc lại ở mọi lượt.`,
      'Rút gọn AGENTS.md/CLAUDE.md, chuyển lịch sử cũ sang file riêng chỉ đọc khi cần, tắt MCP và skill không dùng.'
    );
  }

  const carried = data.bigOutputs.reduce((sum, output) => sum + output.tokens * output.rereadBy, 0);
  if (carried / read >= 0.03) {
    add(
      'big-outputs',
      carried,
      'Kết quả công cụ quá dài',
      `${data.bigOutputs.length} kết quả dài từ 3 nghìn token (ước tính) nằm lại trong phiên và được đọc lại nhiều lần, chiếm khoảng ${percent(carried)}% lượng đọc.`,
      'Chỉ in phần cần: lọc bằng grep, đọc theo khoảng dòng, giới hạn số dòng, ghi log dài ra file rồi xem phần lỗi.'
    );
  }

  if (data.repeatReads.length) {
    const top = data.repeatReads[0];
    add(
      'repeat-reads',
      data.repeatReads.reduce((sum, entry) => sum + (entry.tokens * (entry.times - 1)) / entry.times, 0),
      'Đọc lại cùng một nội dung',
      `${data.repeatReads.length} nội dung được đọc từ 3 lần trở lên, ví dụ ${top.target} (${top.times} lần).`,
      'Không đọc lại file khi chưa đổi. Sau khi sửa, chỉ xem đoạn vừa sửa.'
    );
  }

  let missed = 0;
  let misses = 0;
  let idle = 0;
  let switched = 0;
  for (let i = 1; i < calls.length; i += 1) {
    const previous = contexts[i - 1];
    if (previous < HEAVY_START || contexts[i] < previous * 0.8 || transcript.compactions.includes(i)) continue;
    const lost = previous - calls[i].cacheRead;
    if (lost < previous * 0.5) continue;
    misses += 1;
    missed += lost;
    if (calls[i].model !== calls[i - 1].model) switched += 1;
    else if (calls[i].at - calls[i - 1].at >= IDLE_MS) idle += 1;
  }
  if (misses >= 2 || missed >= LONG_CONTEXT) {
    const causes = [idle && `${idle} lần sau khi nghỉ từ 5 phút`, switched && `${switched} lần do đổi model`].filter(Boolean);
    add(
      'cache-miss',
      missed,
      'Mất cache giữa phiên',
      `${misses} lần phải nạp lại phần lớn ngữ cảnh, khoảng ${shortTokens(missed)} token không dùng được cache${causes.length ? ` (${causes.join(', ')})` : ''}.`,
      'Chọn model và công cụ ngay từ đầu, không đổi giữa phiên. Nghỉ lâu thì mở phiên mới kèm tóm tắt thay vì quay lại phiên dài.'
    );
  }

  const images = data.tools.reduce((sum, tool) => sum + tool.images, 0);
  if (images >= 5) {
    add(
      'images',
      0,
      'Nhiều ảnh trong phiên',
      `Công cụ trả về ${images} ảnh. Ảnh ở lại trong ngữ cảnh như văn bản, nhưng log không ghi riêng số token.`,
      'Chỉ chụp khi cần kiểm tra giao diện, cắt đúng vùng, kiểm tra bằng chữ hoặc test khi được.'
    );
  }

  const withTools = calls.filter((call) => call.toolCalls > 0);
  const single = withTools.filter((call) => call.toolCalls === 1);
  if (withTools.length >= 30 && single.length / withTools.length >= 0.7) {
    add(
      'single-tool-calls',
      0,
      'Mỗi lượt chỉ chạy một công cụ',
      `${single.length}/${withTools.length} lượt có dùng công cụ chỉ gọi một công cụ. Mỗi lượt thêm là một lần đọc lại toàn bộ ngữ cảnh (trung bình ${shortTokens(data.averageContext)}).`,
      'Gộp các lệnh độc lập vào một lượt, sửa nhiều chỗ trong một lần rồi mới chạy kiểm tra.'
    );
  }

  if (data.compactions >= 2) {
    // Claude logs this as cache writes, the other CLIs as plain input.
    const rewritten = transcript.compactions.reduce((sum, index) => sum + (calls[index] ? calls[index].cacheWrite + calls[index].input : 0), 0);
    add(
      'compactions',
      rewritten,
      'Phiên bị nén nhiều lần',
      `Ngữ cảnh đã bị nén ${data.compactions} lần${rewritten ? `, các lượt ngay sau đó phải nạp lại khoảng ${shortTokens(rewritten)} token không qua cache` : ''}. Mỗi lần nén mất chi tiết nên AI thường phải đọc lại file.`,
      'Tách việc lớn thành nhiều phiên, mỗi phiên một mục tiêu, và lưu quyết định quan trọng vào file handoff.',
      data.compactions >= MANY_COMPACTIONS ? 'high' : 'medium'
    );
  }

  const { input, cacheWrite, output } = data.totals;
  if (output >= MUCH_OUTPUT || (output >= 50_000 && output / (input + cacheWrite + output) >= 0.4)) {
    const { tools: code, answers } = data.written;
    const codeShare = Math.round((code / Math.max(1, code + answers)) * 100);
    const hidden = output - code - answers;
    const parts = [
      code + answers > 0 && `Phần thấy được khoảng ${shortTokens(code + answers)} (ước tính): ${codeShare}% là code và lệnh gửi cho công cụ, ${100 - codeShare}% là câu trả lời.`,
      hidden >= output * 0.3 && `Khoảng ${shortTokens(hidden)} còn lại không có trong log, thường là phần suy nghĩ.`,
    ].filter(Boolean);
    const actions = [
      hidden >= output * 0.3 && 'Giảm mức suy nghĩ (effort) cho việc đơn giản.',
      codeShare >= 60
        ? 'Yêu cầu chỉ sửa đoạn cần đổi thay vì viết lại cả file, dùng lại script có sẵn. Trả lời ngắn hơn chỉ giảm được ít.'
        : 'Yêu cầu trả lời ngắn, không in lại code đã có trong file.',
    ].filter(Boolean);
    add(
      'long-output',
      0,
      'AI viết ra nhiều',
      [`Model tạo ${shortTokens(output)} token, loại thường đắt hơn token đầu vào.`, ...parts].join(' '),
      actions.join(' '),
      output >= VERY_MUCH_OUTPUT ? 'high' : 'medium'
    );
  }

  return found.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || b.tokens - a.tokens);
}

/** Orders for the AI itself, one per problem. What only the user can do stays in the finding's `action`. */
const RULES: Record<InsightFindingId, string> = {
  'long-context': 'Khi xong một việc hoặc phiên đã dài, dừng lại và viết tóm tắt ngắn để tôi mở phiên mới.',
  'start-overhead': 'Không đọc hết tài liệu dự án ngay từ đầu. Chỉ mở file liên quan trực tiếp tới việc đang làm.',
  'big-outputs': 'Giới hạn kết quả lệnh dưới khoảng 100 dòng: lọc trước khi in, ghi log dài ra file rồi chỉ xem phần lỗi.',
  'repeat-reads': 'Không đọc lại file đã đọc nếu nó chưa đổi. Sau khi sửa, chỉ xem lại đoạn vừa sửa.',
  'cache-miss': 'Làm liền mạch tới điểm dừng rõ ràng. Nếu phải chờ tôi lâu, ghi lại trạng thái để tiếp tục ở phiên mới.',
  images: 'Chỉ chụp ảnh màn hình khi không kiểm tra được bằng chữ hoặc test.',
  'single-tool-calls': 'Gộp các lệnh và lượt đọc file độc lập vào cùng một lượt. Sửa xong một nhóm thay đổi rồi mới chạy kiểm tra.',
  compactions: 'Chia việc lớn thành các bước nhỏ và ghi quyết định quan trọng vào file handoff.',
  'long-output': 'Chỉ sửa đoạn cần đổi, không viết lại hay in lại cả file. Dùng lại script có sẵn thay vì viết mới. Trả lời ngắn.',
};

const DEFAULT_RULES: InsightFindingId[] = ['big-outputs', 'repeat-reads', 'single-tool-calls', 'long-output'];

export function buildPlanText(findings: InsightFinding[]): string {
  const ids = [...new Set([...findings.map((finding) => finding.id), ...DEFAULT_RULES])];
  return [
    'Quy tắc tiết kiệm token cho phiên này:',
    ...ids.map((id) => `- ${RULES[id]}`),
    '- Tìm bằng từ khóa để xác định đúng chỗ trước khi mở file.',
    '- Vẫn chạy đủ kiểm tra cần thiết. Không bỏ bước kiểm tra để tiết kiệm token.',
  ].join('\n');
}

const HANDOFF_PROMPTS = 8;
const HANDOFF_FILES = 25;

export function buildHandoffText(data: Analysed, lastAnswer: string): string {
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);
  const oneLine = (text: string, max: number) => clip(text.replace(/\s+/g, ' ').trim(), max);
  // Very short messages ("ok", "y") say nothing without the chat around them.
  const useful = data.prompts.filter((prompt) => prompt.text.length >= 12);
  const prompts = useful.slice(-HANDOFF_PROMPTS);
  const files = data.editedFiles.slice(-HANDOFF_FILES);
  return [
    `Tóm tắt phiên trước "${oneLine(data.session.title, 80)}" (trích tự động từ log, hãy kiểm tra lại với code hiện tại):`,
    ...(prompts.length ? ['', 'Các yêu cầu gần nhất, cũ trước mới sau:', ...prompts.map((p) => `- ${oneLine(p.text, 300)}`)] : []),
    ...(files.length ? ['', 'File đã sửa:', ...files.map((file) => `- ${file}`)] : []),
    ...(data.editedFiles.length > files.length ? [`- và ${data.editedFiles.length - files.length} file khác`] : []),
    ...(lastAnswer ? ['', 'Câu trả lời cuối của AI:', clip(lastAnswer, 1500)] : []),
    '',
    'Xem thay đổi chưa commit bằng git status và git diff --stat, vì danh sách file sửa bằng lệnh có thể thiếu.',
    'Chỉ đọc những file cần cho việc tiếp theo. Việc tiếp theo: ',
  ].join('\n');
}
