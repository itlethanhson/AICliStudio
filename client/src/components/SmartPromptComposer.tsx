import { activityLabel, type TerminalActivity } from '@aiclistudio/shared';
import { PermissionButtons } from './PermissionButtons';
import type { PromptSender, QuickSender, ActiveMenu } from '../terminal/terminalSend';
import { useEffect, useLayoutEffect, useSyncExternalStore, useRef, useState, type ReactNode } from 'react';
import type { CliId } from '@aiclistudio/shared';
import { api, type CheckpointStatus, type CustomSlashCommand, type PromptSnippet, type WorkspaceSearchEntry } from '../api';
import { FilePickerPopover } from './FilePickerPopover';
import { CheckIcon, CpuIcon, FileTextIcon, FolderIcon, ImageIcon, PlayIcon, SearchIcon, SendIcon, SettingsIcon, SparklesIcon, SquareIcon, TrashIcon, UndoIcon, XIcon } from './Icons';

interface AttachedImage {
  relativePath: string;
  previewUrl?: string;
  filename: string;
  isImage: boolean;
}

interface SmartPromptComposerProps {
  sessionId: string;
  workspacePath?: string;
  cli: CliId;
  gitBranch?: string | null;
  activeFile?: string | null;
  disabled?: boolean;
  checkpointRefreshKey?: number;
  onSendToTerminal: PromptSender;
  quickNotice?: string;
  onSendRawToTerminal?: QuickSender;
  onGrabTerminalError?: () => string;
  externalDraftInjection?: { id: number; text: string } | null;
  activity: TerminalActivity;
  menu?: ActiveMenu | null;
  onRequestUndo: (status: CheckpointStatus | null) => void;
  onOpenTimeline?: () => void;
  onOpenGitManager?: () => void;
  onOpenSharedContext: () => void;
  onError: (msg: string) => void;
  sessionConfigLabel?: string;
  sessionConfigContent?: ReactNode;
}

// Text already put in a composer. Switching tabs passes the same object to another composer, which must not add it again.
const usedDraftInjections = new WeakSet<object>();

const SNIPPETS_ORDER_STORAGE_KEY = 'aiclistudio_snippets_order';
const PROMPT_HISTORY_KEY = 'aiclistudio_prompt_history';
const PINNED_PROMPTS_KEY = 'aiclistudio_pinned_prompts';
const VOICE_LANG_KEY = 'aiclistudio_voice_lang';
const NOTIFY_SOUND_KEY = 'aiclistudio_notify_sound';
const QUICK_BAR_CONFIG_KEY = 'aiclistudio_quick_bar_config';
const PREPARE_EVERY_MS = 20_000;

interface QuickReplyItem {
  id: string;
  label: string;
  raw: string;
  enabled: boolean;
}

interface QuickBarConfig {
  showGrabError: boolean;
  showClearChat: boolean;
  showPinnedPrompts: boolean;
  showAiStatus: boolean;
  showBellToggle: boolean;
  showVoiceButton: boolean;
  enablePromptPredict: boolean;
  quickReplies: QuickReplyItem[];
}

const DEFAULT_QUICK_BAR_CONFIG: QuickBarConfig = {
  showGrabError: true,
  showClearChat: true,
  showPinnedPrompts: true,
  showAiStatus: true,
  showBellToggle: true,
  showVoiceButton: true,
  enablePromptPredict: false,
  quickReplies: [
    { id: 'qr-y', label: 'Đồng ý (y)', raw: 'y\r', enabled: true },
    { id: 'qr-n', label: 'Từ chối (n)', raw: 'n\r', enabled: true },
    { id: 'qr-1', label: '1', raw: '1\r', enabled: true },
    { id: 'qr-2', label: '2', raw: '2\r', enabled: true },
    { id: 'qr-3', label: '3', raw: '3\r', enabled: true },
    { id: 'qr-enter', label: 'Enter', raw: '\r', enabled: true },
  ],
};

function formatRawForInput(raw: string): string {
  return raw.replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\x03/g, '\\x03');
}

function parseRawFromInput(text: string): string {
  return text.replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\x03/g, '\x03');
}

interface PinnedPromptChip {
  id: string;
  title: string;
  content: string;
  enabled?: boolean;
}

const DEFAULT_PINNED_PROMPTS: PinnedPromptChip[] = [
  { id: 'pin-fix', title: 'Fix lỗi', content: 'Kiểm tra nguyên nhân gốc rễ và sửa lỗi này giúp tôi.', enabled: true },
  { id: 'pin-review', title: 'Review diff', content: 'Kiểm tra lại toàn bộ thay đổi hiện tại xem có lỗi logic hoặc edge-case nào không.', enabled: true },
  { id: 'pin-short', title: 'Trả lời ngắn', content: 'Trả lời ngắn gọn, đi thẳng vào giải pháp.', enabled: true },
  { id: 'pin-plan', title: 'Lên kế hoạch', content: 'Lên kế hoạch chi tiết từng bước trước khi sửa code.', enabled: true },
];

function playCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.11);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
    window.setTimeout(() => void ctx.close().catch(() => {}), 400);
  } catch {
    // Ignore audio errors
  }
}

function enhancePromptText(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return raw;
  const mentions = clean.match(/@[^\s]+/g) || [];
  const body = clean.replace(/@[^\s]+/g, '').replace(/\s+/g, ' ').trim();
  const lines: string[] = [];
  if (mentions.length > 0) {
    lines.push(`Ngữ cảnh: ${mentions.join(' ')}`);
  }
  lines.push(`Mục tiêu: ${body || clean}`);
  lines.push('Yêu cầu: Phân tích đúng trọng tâm, giữ nguyên logic không liên quan và kiểm tra chạy lại sau khi sửa.');
  return lines.join('\n');
}

type GitPresetCategory = 'daily' | 'team' | 'merge' | 'tools' | 'init';
type GitPresetRisk = 'safe' | 'sync' | 'caution';

interface GitPresetCommand {
  category: GitPresetCategory;
  group: string;
  step?: string;
  risk: GitPresetRisk;
  cmd: string;
  desc: string;
}

const GIT_CATEGORY_TABS: Array<{ id: 'all' | GitPresetCategory; label: string }> = [
  { id: 'daily', label: 'Hằng ngày' },
  { id: 'team', label: 'Làm việc nhóm' },
  { id: 'merge', label: 'Gộp nhánh' },
  { id: 'tools', label: 'Xử lý nhanh' },
  { id: 'init', label: 'Khởi tạo' },
  { id: 'all', label: 'Tất cả' },
];

const GIT_RISK_META: Record<GitPresetRisk, { label: string; className: string }> = {
  safe: { label: 'Đọc', className: 'is-safe' },
  sync: { label: 'Đồng bộ', className: 'is-sync' },
  caution: { label: 'Cẩn trọng', className: 'is-caution' },
};

function renderCmdWithPlaceholders(cmd: string): ReactNode {
  const parts = cmd.split(/(<[^>]+>)/g);
  return parts.map((part, idx) =>
    part.startsWith('<') && part.endsWith('>') ? (
      <span key={idx} className="git-arg-chip">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

const GIT_PRESET_COMMANDS: GitPresetCommand[] = [
  // Nhóm 1: Đẩy dự án lần đầu lên Git (theo đúng thứ tự 1 -> 5)
  {
    category: 'init',
    group: '1. Đẩy dự án lần đầu (Theo thứ tự 1 → 5)',
    step: 'B1',
    risk: 'safe',
    cmd: 'git init',
    desc: 'Bước 1: Khởi tạo Git trong thư mục gốc dự án (nhớ tạo .gitignore trước)',
  },
  {
    category: 'init',
    group: '1. Đẩy dự án lần đầu (Theo thứ tự 1 → 5)',
    step: 'B2',
    risk: 'safe',
    cmd: 'git status -s',
    desc: 'Bước 2: Kiểm tra danh sách file sẽ commit (tránh dính node_modules, .env)',
  },
  {
    category: 'init',
    group: '1. Đẩy dự án lần đầu (Theo thứ tự 1 → 5)',
    step: 'B3',
    risk: 'sync',
    cmd: 'git add . && git commit -m "Initial commit"',
    desc: 'Bước 3: Thêm toàn bộ code sạch và tạo commit đầu tiên',
  },
  {
    category: 'init',
    group: '1. Đẩy dự án lần đầu (Theo thứ tự 1 → 5)',
    step: 'B4',
    risk: 'sync',
    cmd: 'git branch -M main && git remote add origin <URL_REPO>',
    desc: 'Bước 4: Đổi nhánh mặc định thành main và gắn link repo GitHub/GitLab',
  },
  {
    category: 'init',
    group: '1. Đẩy dự án lần đầu (Theo thứ tự 1 → 5)',
    step: 'B5',
    risk: 'sync',
    cmd: 'git push -u origin main',
    desc: 'Bước 5: Đẩy toàn bộ code lên Git lần đầu và lưu tracking nhánh main',
  },

  // Nhóm 2: Đẩy code những lần sau (khi đã push 1 lần rồi)
  {
    category: 'daily',
    group: '2. Cập nhật hằng ngày (Đã đẩy 1 lần rồi)',
    step: 'B1',
    risk: 'safe',
    cmd: 'git status -s',
    desc: 'Bước 1: Xem nhanh các file vừa chỉnh sửa hoặc mới thêm',
  },
  {
    category: 'daily',
    group: '2. Cập nhật hằng ngày (Đã đẩy 1 lần rồi)',
    step: 'B2',
    risk: 'sync',
    cmd: 'git pull --rebase --autostash',
    desc: 'Bước 2 (khi làm nhiều máy): Tự cất tạm file đang sửa, kéo code mới từ GitHub rồi khôi phục lại — tránh lỗi chưa commit',
  },
  {
    category: 'daily',
    group: '2. Cập nhật hằng ngày (Đã đẩy 1 lần rồi)',
    step: 'B3',
    risk: 'sync',
    cmd: 'git add . && git commit -m "chore: update"',
    desc: 'Bước 3: Đóng gói toàn bộ thay đổi mới thành commit (sửa lại mô tả nếu muốn)',
  },
  {
    category: 'daily',
    group: '2. Cập nhật hằng ngày (Đã đẩy 1 lần rồi)',
    step: 'B4',
    risk: 'sync',
    cmd: 'git push',
    desc: 'Bước 4: Đẩy commit mới lên GitHub/GitLab',
  },

  // Nhóm 3: Kiểm tra & Xử lý nhanh
  { category: 'tools', group: '3. Kiểm tra & Xử lý nhanh', risk: 'safe', cmd: 'git diff --stat', desc: 'Thống kê file & số dòng đã thay đổi' },
  { category: 'tools', group: '3. Kiểm tra & Xử lý nhanh', risk: 'safe', cmd: 'git log -10 --oneline --graph', desc: 'Xem 10 commit gần nhất dạng cây' },
  { category: 'tools', group: '3. Kiểm tra & Xử lý nhanh', risk: 'safe', cmd: 'git remote -v', desc: 'Kiểm tra địa chỉ remote GitHub/GitLab đang gắn' },
  { category: 'tools', group: '3. Kiểm tra & Xử lý nhanh', risk: 'sync', cmd: 'git checkout -b feat/<ten-nhanh>', desc: 'Tạo và chuyển sang nhánh tính năng mới' },
  { category: 'tools', group: '3. Kiểm tra & Xử lý nhanh', risk: 'sync', cmd: 'git stash push -m "wip"', desc: 'Cất tạm các thay đổi chưa commit' },
  { category: 'tools', group: '3. Kiểm tra & Xử lý nhanh', risk: 'sync', cmd: 'git stash pop', desc: 'Khôi phục lại thay đổi vừa cất bằng stash' },
  { category: 'tools', group: '3. Kiểm tra & Xử lý nhanh', risk: 'caution', cmd: 'git restore .', desc: 'Hoàn tác các file chưa stage về commit gần nhất (tự sao lưu trước, lấy lại trong /timeline)' },

  // Nhóm 4: Làm việc nhóm (2+ người, Branch & Merge/PR)
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'safe', cmd: 'git fetch --all --prune', desc: 'Cập nhật toàn bộ nhánh mới và dọn nhánh đồng đội đã xóa trên remote' },
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'safe', cmd: 'git branch -a', desc: 'Xem tất cả nhánh local và remote của cả nhóm' },
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'sync', cmd: 'git switch <ten-nhanh>', desc: 'Chuyển sang nhánh của mình hoặc nhánh đồng đội để test/review' },
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'sync', cmd: 'git push -u origin HEAD', desc: 'Đẩy nhánh hiện tại (feat/...) lên GitHub để tạo Pull Request cho nhóm review' },
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'sync', cmd: 'git merge origin/main', desc: 'Gộp code mới nhất từ main vào nhánh hiện tại (an toàn khi làm chung nhánh)' },
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'safe', cmd: 'git log --oneline origin/main..HEAD', desc: 'Xem các commit chỉ có trên nhánh mình mà chưa gộp vào main' },
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'caution', cmd: 'git revert <commit_id>', desc: 'Hoàn tác an toàn một commit đã push lên nhánh chung mà không phá lịch sử nhóm' },
  { category: 'team', group: '4. Làm việc nhóm (Branch & Merge/PR)', risk: 'caution', cmd: 'git branch -d <ten-nhanh>', desc: 'Xóa nhánh tính năng local sau khi đã merge xong vào main' },

  // Nhóm 5: Gộp nhánh vào main và xử lý conflict
  {
    category: 'merge',
    group: '5. Gộp nhánh của mình vào main (Theo thứ tự 1 → 4)',
    step: 'B1',
    risk: 'sync',
    cmd: 'git switch main',
    desc: 'Bước 1: Commit xong trên nhánh của mình rồi chuyển về main',
  },
  {
    category: 'merge',
    group: '5. Gộp nhánh của mình vào main (Theo thứ tự 1 → 4)',
    step: 'B2',
    risk: 'sync',
    cmd: 'git pull --rebase --autostash',
    desc: 'Bước 2: Kéo main mới nhất trước khi gộp',
  },
  {
    category: 'merge',
    group: '5. Gộp nhánh của mình vào main (Theo thứ tự 1 → 4)',
    step: 'B3',
    risk: 'sync',
    cmd: 'git merge <ten-nhanh>',
    desc: 'Bước 3: Gộp nhánh của mình vào main. Nếu báo conflict, xem nhóm 6',
  },
  {
    category: 'merge',
    group: '5. Gộp nhánh của mình vào main (Theo thứ tự 1 → 4)',
    step: 'B4',
    risk: 'sync',
    cmd: 'git push',
    desc: 'Bước 4: Đẩy main đã gộp lên remote. Nếu main bị khóa, hãy tạo Pull Request',
  },
  {
    category: 'merge',
    group: '6. Khi bị conflict',
    risk: 'safe',
    cmd: 'git diff --name-only --diff-filter=U',
    desc: 'Liệt kê các file đang bị conflict',
  },
  {
    category: 'merge',
    group: '6. Khi bị conflict',
    risk: 'safe',
    cmd: 'git diff --check',
    desc: 'Kiểm tra còn sót dấu conflict <<<<<<< trong file hay không, chạy trước khi hoàn tất',
  },
  {
    category: 'merge',
    group: '6. Khi bị conflict',
    risk: 'sync',
    cmd: 'git add . && git commit --no-edit',
    desc: 'Hoàn tất merge sau khi đã sửa hết conflict',
  },
  {
    category: 'merge',
    group: '6. Khi bị conflict',
    risk: 'sync',
    cmd: 'git add . && git rebase --continue',
    desc: 'Đi tiếp pull/rebase sau khi đã sửa hết conflict',
  },
  {
    category: 'merge',
    group: '6. Khi bị conflict',
    risk: 'caution',
    cmd: 'git merge --abort',
    desc: 'Hủy merge, quay lại trước khi gộp (tự sao lưu trước)',
  },
  {
    category: 'merge',
    group: '6. Khi bị conflict',
    risk: 'caution',
    cmd: 'git rebase --abort',
    desc: 'Hủy pull/rebase, quay lại trước khi kéo code (tự sao lưu trước)',
  },
];

function applyOrderByIds<T extends { id: string }>(items: T[], orderIds: string[]): T[] {
  if (orderIds.length === 0) return items;
  const indexMap = new Map(orderIds.map((id, idx) => [id, idx]));
  return [...items].sort((a, b) => {
    const ia = indexMap.get(a.id);
    const ib = indexMap.get(b.id);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return 0;
  });
}

const UNIVERSAL_QUALITY_SLASH_COMMANDS: { cmd: string; desc: string }[] = [
  { cmd: '/checkpoint', desc: '[0 token] Chụp nhanh mốc Shadow Git có đặt tên (/checkpoint <nhãn>)' },
  { cmd: '/git', desc: '[0 token] Mở nhanh cửa sổ Quản lý Git & GitHub' },
  { cmd: '/caveman', desc: 'Chế độ trả lời siêu cô đọng — giảm ~60–75% output token' },
  { cmd: '/handoff', desc: 'Đọc AGENTS.md + .agents/context_handoff.md để nối tiếp phiên' },
  { cmd: '/recap', desc: 'Tóm tắt nhanh git log, git status & tiến độ gần đây' },
  { cmd: '/verify', desc: 'Bắt buộc chạy thật build + test và dẫn chứng exit code trước khi chốt' },
  { cmd: '/debug', desc: 'Điều tra nguyên nhân gốc (Root-Cause) từ code/log trước khi sửa' },
  { cmd: '/audit', desc: 'Rà soát bảo mật & edge-case trên các file vừa thay đổi' },
  { cmd: '/simplify', desc: 'Tinh gọn code cho sạch & dễ đọc nhưng giữ nguyên 100% hành vi' },
];

const UNIVERSAL_SLASH_MACROS: Record<string, string> = {
  '/caveman':
    'Từ bây giờ hãy trả lời ở chế độ siêu cô đọng (caveman/concise mode): bỏ mọi lời dẫn rườm rà, đi thẳng vào code và kết quả kỹ thuật chính xác để tiết kiệm tối đa token.',
  '/handoff':
    'Hãy đọc AGENTS.md và .agents/context_handoff.md ở thư mục dự án để nắm kiến trúc, quy tắc và công việc đang làm dở, sau đó tóm tắt ngắn gọn và sẵn sàng thực hiện bước tiếp theo.',
  '/recap':
    'Hãy kiểm tra git log gần đây, git status -s và .agents/context_handoff.md để tóm tắt ngắn gọn những gì dự án vừa hoàn thành và các việc còn lại.',
  '/verify':
    'Hãy chạy thật các lệnh build, typecheck/lint và bộ test của dự án để kiểm chứng thay đổi; báo cáo chính xác output và exit code trước khi kết luận hoàn thành.',
  '/debug':
    'Hãy điều tra nguyên nhân gốc rễ (Root-Cause) dựa trên mã nguồn và log thực tế trước khi sửa file; nêu rõ nguyên nhân tìm được rồi mới vá lỗi và chạy test xác nhận.',
  '/audit':
    'Hãy rà soát bảo mật và edge-case trên các file vừa thay đổi (git status/diff): kiểm tra lộ secret/token, validate input, path traversal, phân quyền API và lỗi tiềm ẩn.',
  '/simplify':
    'Hãy tinh gọn và làm sạch phần code vừa viết để dễ đọc, dễ bảo trì hơn nhưng cam kết giữ nguyên 100% hành vi hiện tại, sau đó chạy lại build/test xác nhận.',
};

function expandUniversalSlashMacro(input: string): string | null {
  const match = input.match(/^(\/[a-zA-Z0-9_-]+)(?:\s+([\s\S]+))?$/);
  if (!match) return null;
  const base = UNIVERSAL_SLASH_MACROS[match[1].toLowerCase()];
  if (!base) return null;
  const extra = match[2]?.trim();
  return extra ? `${base}\n\nYêu cầu cụ thể: ${extra}` : base;
}

const CLI_SLASH_COMMANDS: Record<CliId, { cmd: string; desc: string }[]> = {
  codex: [
    { cmd: '/undo', desc: '[0 token] Hoàn tác code về checkpoint Shadow Git trước đó' },
    { cmd: '/timeline', desc: '[0 token] Mở Checkpoint Timeline xem lịch sử & diff Shadow Git' },
    ...UNIVERSAL_QUALITY_SLASH_COMMANDS,
    { cmd: '/model', desc: 'Đổi model hoặc reasoning effort' },
    { cmd: '/approvals', desc: 'Đổi nhanh chế độ duyệt quyền (Read Only / Auto / Full Access)' },
    { cmd: '/fork', desc: 'Tách nhánh hội thoại hiện tại sang hướng thử nghiệm mới' },
    { cmd: '/mcp', desc: 'Kiểm tra danh sách MCP servers & tools đang kết nối' },
    { cmd: '/status', desc: 'Xem trạng thái phiên & token' },
    { cmd: '/diff', desc: 'Xem nhanh toàn bộ diff code đã sửa trong phiên' },
    { cmd: '/review', desc: 'Review thay đổi hiện tại trước khi commit' },
    { cmd: '/compact', desc: 'Nén ngữ cảnh hội thoại' },
    { cmd: '/new', desc: 'Bắt đầu hội thoại mới' },
    { cmd: '/init', desc: 'Tạo khung AGENTS.md chuẩn cho dự án mới' },
  ],
  claude: [
    { cmd: '/undo', desc: '[0 token] Hoàn tác code về checkpoint Shadow Git trước đó' },
    { cmd: '/timeline', desc: '[0 token] Mở Checkpoint Timeline xem lịch sử & diff Shadow Git' },
    ...UNIVERSAL_QUALITY_SLASH_COMMANDS,
    { cmd: '/model', desc: 'Chuyển model Claude (Sonnet/Opus)' },
    { cmd: '/context', desc: 'Xem chi tiết thành phần đang chiếm % context window' },
    { cmd: '/permissions', desc: 'Xem & cấp quyền chạy tool ngay trong phiên' },
    { cmd: '/mcp', desc: 'Kiểm tra trạng thái kết nối các MCP server' },
    { cmd: '/resume', desc: 'Chọn & nối tiếp một phiên Claude trước đó' },
    { cmd: '/review', desc: 'Review code & thay đổi trước khi commit' },
    { cmd: '/compact', desc: 'Tóm tắt ngữ cảnh để tiết kiệm token' },
    { cmd: '/clear', desc: 'Xóa lịch sử hội thoại hiện tại' },
    { cmd: '/cost', desc: 'Xem chi phí & token đã dùng' },
    { cmd: '/memory', desc: 'Mở/quản lý bộ nhớ dự án CLAUDE.md' },
    { cmd: '/init', desc: 'Khởi tạo file CLAUDE.md cho dự án mới' },
    { cmd: '/doctor', desc: 'Kiểm tra cấu hình, môi trường & quyền tool' },
    { cmd: '/help', desc: 'Danh sách lệnh Claude Code' },
  ],
  agy: [
    { cmd: '/undo', desc: '[0 token] Hoàn tác code về checkpoint Shadow Git trước đó' },
    { cmd: '/timeline', desc: '[0 token] Mở Checkpoint Timeline xem lịch sử & diff Shadow Git' },
    ...UNIVERSAL_QUALITY_SLASH_COMMANDS,
    { cmd: '/plan', desc: 'Lập kế hoạch từng bước trước khi sửa nhiều file' },
    { cmd: '/boost', desc: 'Suy luận sâu & kiểm chứng chặt cho bài toán khó' },
    { cmd: '/teamwork', desc: 'Phối hợp nhiều subagent làm song song các phần độc lập' },
    { cmd: '/browser', desc: 'Mở trình duyệt Chrome kiểm thử giao diện trực tiếp' },
    { cmd: '/plugin', desc: 'Quản lý bật/tắt plugin & MCP' },
    { cmd: '/grill-me', desc: 'Hỏi đáp nhanh để chốt quyết định thiết kế' },
    { cmd: '/goal', desc: 'Chạy mục tiêu dài, tự kiểm tra kỹ tới khi xong' },
    { cmd: '/compact', desc: 'Nén ngữ cảnh hiện tại' },
    { cmd: '/save-agent', desc: 'Lưu ngữ cảnh vào AGENTS.md (đồng bộ CLAUDE.md)' },
    { cmd: '/learn', desc: 'Ghi nhớ quy tắc/bài học cho các phiên sau' },
    { cmd: '/model', desc: 'Đổi model Antigravity' },
    { cmd: '/clear', desc: 'Làm mới hội thoại' },
    { cmd: '/help', desc: 'Xem toàn bộ slash commands' },
  ],
};

function renderGitOutputLines(text: string) {
  const lines = text.split('\n');
  return lines.map((line, idx) => {
    const suffix = idx < lines.length - 1 ? '\n' : '';
    if (/\bwarning:/i.test(line)) {
      return (
        <span key={idx} className="git-warn-text">
          {line}
          {suffix}
        </span>
      );
    }
    return (
      <span key={idx}>
        {line}
        {suffix}
      </span>
    );
  });
}

export function SmartPromptComposer({
  sessionId,
  workspacePath,
  cli,
  gitBranch,
  activeFile,
  disabled: disconnected,
  checkpointRefreshKey = 0,
  onSendToTerminal,
  quickNotice,
  onSendRawToTerminal,
  onGrabTerminalError,
  externalDraftInjection,
  activity,
  menu,
  onRequestUndo,
  onOpenTimeline,
  onOpenGitManager,
  onOpenSharedContext,
  onError,
  sessionConfigLabel,
  sessionConfigContent,
}: SmartPromptComposerProps) {
  const turn = useSyncExternalStore(activity.subscribe, activity.get);
  const isAiStreaming = turn.phase === 'running' || turn.phase === 'unknown';
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const disabled = disconnected || sending;
  const [sendNotice, setSendNotice] = useState<string | { text: string; detail: string }>('');
  const [checkpointFailed, setCheckpointFailed] = useState(false);
  // Chosen by the user after a failed checkpoint; lasts until they turn it back on or reload.
  const [skipCheckpoint, setSkipCheckpoint] = useState(false);

  const [showSessionConfig, setShowSessionConfig] = useState(false);
  const configMenuRef = useRef<HTMLDivElement | null>(null);
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const voiceBaseTextRef = useRef('');
  const [voiceLang, setVoiceLang] = useState<'vi' | 'en'>(() =>
    localStorage.getItem(VOICE_LANG_KEY) === 'en' ? 'en' : 'vi'
  );
  const [notifySound, setNotifySound] = useState<boolean>(() =>
    localStorage.getItem(NOTIFY_SOUND_KEY) !== '0'
  );
  const [promptHistory, setPromptHistory] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(PROMPT_HISTORY_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const historyDraftRef = useRef('');
  const [showHistoryPopover, setShowHistoryPopover] = useState(false);
  const historyMenuRef = useRef<HTMLDivElement | null>(null);
  const [pinnedPrompts, setPinnedPrompts] = useState<PinnedPromptChip[]>(() => {
    try {
      const raw = localStorage.getItem(PINNED_PROMPTS_KEY);
      if (!raw) return DEFAULT_PINNED_PROMPTS;
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) && parsed.length > 0
        ? (parsed as PinnedPromptChip[])
        : DEFAULT_PINNED_PROMPTS;
    } catch {
      return DEFAULT_PINNED_PROMPTS;
    }
  });
  const streamStartedAtRef = useRef<number | null>(null);
  const prevStreamingRef = useRef<boolean>(false);
  const [quickBarConfig, setQuickBarConfig] = useState<QuickBarConfig>(() => {
    try {
      const raw = localStorage.getItem(QUICK_BAR_CONFIG_KEY);
      if (!raw) return DEFAULT_QUICK_BAR_CONFIG;
      const parsed = JSON.parse(raw) as Partial<QuickBarConfig>;
      return {
        showGrabError: parsed.showGrabError !== false,
        showClearChat: parsed.showClearChat !== false,
        showPinnedPrompts: parsed.showPinnedPrompts !== false,
        showAiStatus: parsed.showAiStatus !== false,
        showBellToggle: parsed.showBellToggle !== false,
        showVoiceButton: parsed.showVoiceButton !== false,
        enablePromptPredict: Boolean(parsed.enablePromptPredict),
        quickReplies: Array.isArray(parsed.quickReplies)
          ? parsed.quickReplies
          : DEFAULT_QUICK_BAR_CONFIG.quickReplies,
      };
    } catch {
      return DEFAULT_QUICK_BAR_CONFIG;
    }
  });
  const [showQuickBarConfig, setShowQuickBarConfig] = useState(false);
  const quickBarConfigRef = useRef<HTMLDivElement | null>(null);
  const [predictSuggestion, setPredictSuggestion] = useState('');
  const [isPredicting, setIsPredicting] = useState(false);
  const predictAbortRef = useRef<AbortController | null>(null);
  const predictTimerRef = useRef<number | null>(null);
  const ghostMirrorRef = useRef<HTMLDivElement | null>(null);

  const computeGhostTail = (current: string, suggestion: string): string => {
    const cleanSug = suggestion.trim();
    if (!cleanSug) return '';
    if (!current) return cleanSug;
    if (/\s$/.test(current)) return cleanSug;
    if (/^[,.;:!?\)\]]/.test(cleanSug)) return cleanSug;
    if (/^([-*•]|\d+\.)\s/.test(cleanSug)) return `\n${cleanSug}`;
    return ` ${cleanSug}`;
  };

  const mergePredictedText = (current: string, suggestion: string): string => {
    const tail = computeGhostTail(current, suggestion);
    return tail ? `${current}${tail}` : current;
  };

  const saveQuickBarConfig = (updater: (prev: QuickBarConfig) => QuickBarConfig) => {
    setQuickBarConfig((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(QUICK_BAR_CONFIG_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const savePinnedPrompts = (updater: (prev: PinnedPromptChip[]) => PinnedPromptChip[]) => {
    setPinnedPrompts((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(PINNED_PROMPTS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    if (!showQuickBarConfig) return;
    const onDocDown = (e: MouseEvent) => {
      if (quickBarConfigRef.current && !quickBarConfigRef.current.contains(e.target as Node)) {
        setShowQuickBarConfig(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [showQuickBarConfig]);
  const [promptQueue, setPromptQueue] = useState<Array<{ id: string; text: string }>>([]);
  const [autoRunQueue, setAutoRunQueue] = useState(true);
  useEffect(() => {
    if (disconnected && promptQueue.length) setAutoRunQueue(false);
  }, [disconnected, promptQueue.length]);
  const queueDispatchTimerRef = useRef<number | null>(null);

  const deliver = async (prompt: string, label = prompt, automatic = false) => {
    if (menu || activity.get().phase === 'permission') {
      setSendNotice('Hãy xử lý lựa chọn trong TUI trước khi gửi prompt.');
      return false;
    }
    if (automatic && activity.get().phase !== 'done') return false;
    if (disconnected || sendingRef.current) return false;
    sendingRef.current = true;
    setSending(true);
    setSendNotice('');
    setCheckpointFailed(false);
    try {
      let sent = false;
      let missed: string | null = null;
      const reportMissed = () => {
        setSendNotice({ text: 'Đã gửi prompt · Chưa có mốc hoàn tác', detail: missed ?? '' });
        setCheckpointFailed(true);
      };
      const saveCheckpoint = async () => {
        if (skipCheckpoint) return;
        try {
          const checkpoint = await api.createCheckpoint(sessionId, label.slice(0, 60));
          setCheckpointStatus(checkpoint.status);
        } catch (error) {
          missed = error instanceof Error ? error.message : String(error);
          if (sent) reportMissed();
          throw error;
        }
      };
      const result = await onSendToTerminal(prompt, label.startsWith('/') ? undefined : saveCheckpoint,
        automatic ? () => activity.get().phase === 'done' : undefined);
      if (result === 'sent') {
        sent = true;
        if (missed !== null) reportMissed();
        return true;
      }
      setAutoRunQueue(false);
      setSendNotice(result === 'pending-edit'
        ? 'Còn bản dán trước. Hãy xóa nội dung trong TUI trước khi gửi prompt khác.'
        : result === 'uncertain'
          ? 'Có thể đã gửi một phần. Kiểm tra terminal trước khi gửi lại.'
          : 'Chưa gửi được. Hãy kiểm tra kết nối terminal.');
      return false;
    } catch (error) {
      setAutoRunQueue(false);
      setSendNotice(`Chưa gửi Enter. Lỗi checkpoint: ${error instanceof Error ? error.message : String(error)}`);
      setCheckpointFailed(true);
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const dispatchQueuedPrompt = async (item: { id: string; text: string }, automatic = false) => {
    if (!(await deliver(item.text, item.text, automatic))) return;
    setPromptQueue((prev) => prev.filter((q) => q.id !== item.id));
  };

  useEffect(() => {
    if (queueDispatchTimerRef.current !== null) {
      window.clearTimeout(queueDispatchTimerRef.current);
      queueDispatchTimerRef.current = null;
    }
    if (turn.phase === 'done' && !menu && !disabled && autoRunQueue && promptQueue.length > 0) {
      const nextItem = promptQueue[0];
      queueDispatchTimerRef.current = window.setTimeout(() => {
        queueDispatchTimerRef.current = null;
        void dispatchQueuedPrompt(nextItem, true);
      }, 380);
    }
    return () => {
      if (queueDispatchTimerRef.current !== null) {
        window.clearTimeout(queueDispatchTimerRef.current);
        queueDispatchTimerRef.current = null;
      }
    };
  }, [turn, menu, disabled, autoRunQueue, promptQueue]);

  useEffect(() => {
    if (isAiStreaming && !prevStreamingRef.current) {
      streamStartedAtRef.current = Date.now();
    } else if (!isAiStreaming && prevStreamingRef.current) {
      const startedAt = streamStartedAtRef.current;
      streamStartedAtRef.current = null;
      if (turn.phase === 'done' && notifySound && startedAt && Date.now() - startedAt >= 1500) {
        playCompletionChime();
      }
    }
    prevStreamingRef.current = isAiStreaming;
  }, [isAiStreaming, notifySound]);

  useEffect(() => {
    if (!externalDraftInjection?.text || usedDraftInjections.has(externalDraftInjection)) return;
    usedDraftInjections.add(externalDraftInjection);
    setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${externalDraftInjection.text}` : externalDraftInjection.text));
    textareaRef.current?.focus();
  }, [externalDraftInjection]);

  useEffect(() => {
    if (!showHistoryPopover) return;
    const onDocDown = (e: MouseEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node)) {
        setShowHistoryPopover(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [showHistoryPopover]);

  useEffect(() => {
    if (!showSessionConfig) return;
    const onDocDown = (e: MouseEvent) => {
      if (configMenuRef.current && !configMenuRef.current.contains(e.target as Node)) {
        setShowSessionConfig(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [showSessionConfig]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort();
      } catch {
        // ignore
      }
    };
  }, []);

  const toggleVoiceRecognition = () => {
    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
        abort: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
        abort: () => void;
      };
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      onError('Trình duyệt hiện tại chưa hỗ trợ nhận diện giọng nói (Web Speech API).');
      return;
    }

    const rec = new SpeechRec();
    rec.lang = voiceLang === 'en' ? 'en-US' : 'vi-VN';
    rec.continuous = true;
    rec.interimResults = true;
    voiceBaseTextRef.current = text.trimEnd();
    let finalChunk = '';

    rec.onresult = (ev) => {
      let interim = '';
      let nextFinal = '';
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        const t = res?.[0]?.transcript || '';
        if (res?.isFinal) {
          nextFinal += t;
        } else {
          interim += t;
        }
      }
      finalChunk = nextFinal;
      const spoken = `${finalChunk}${interim}`.trim();
      const base = voiceBaseTextRef.current;
      const combined = base && spoken ? `${base} ${spoken}` : spoken || base;
      setText(combined);
      textareaRef.current?.focus();
    };

    rec.onerror = (ev) => {
      setIsListening(false);
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        onError('Chưa được cấp quyền Micro để nhận diện giọng nói.');
      } else if (ev.error && ev.error !== 'aborted' && ev.error !== 'no-speech') {
        onError(`Lỗi nhận diện giọng nói: ${ev.error}`);
      }
    };

    rec.onend = () => {
      setIsListening(false);
      recognitionRef.current = null;
    };

    try {
      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
    } catch (err) {
      setIsListening(false);
      onError(`Không thể bật Micro: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const draftKey = 'aicli.draft.' + sessionId;
  const [draft] = useState(() => {
    try {
      const item = JSON.parse(sessionStorage.getItem(draftKey) || 'null');
      if (typeof item?.text === 'string' && Array.isArray(item.images)) {
        return { text: item.text as string, images: item.images.filter((file: AttachedImage) =>
          typeof file?.relativePath === 'string' && typeof file.filename === 'string') as AttachedImage[] };
      }
    } catch { /* storage unavailable or malformed */ }
    return { text: '', images: [] as AttachedImage[] };
  });
  const [text, setText] = useState(draft.text);
  const [snippets, setSnippets] = useState<PromptSnippet[]>([]);
  const [customSlashCommands, setCustomSlashCommands] = useState<CustomSlashCommand[]>([]);
  const [slashOrderByCli, setSlashOrderByCli] = useState<Record<string, string[]>>({});
  const [dragSnippetId, setDragSnippetId] = useState<string | null>(null);
  const [dropSnippetId, setDropSnippetId] = useState<string | null>(null);
  const [dragSlashKey, setDragSlashKey] = useState<string | null>(null);
  const [dropSlashKey, setDropSlashKey] = useState<string | null>(null);
  const [showSnippets, setShowSnippets] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const [wideMode, setWideMode] = useState<'auto' | 'wide' | 'compact'>('auto');

  useEffect(() => {
    if (!showToolsMenu) return;
    const onDocDown = (e: MouseEvent) => {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setShowToolsMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [showToolsMenu]);

  const [popoverTab, setPopoverTab] = useState<'prompts' | 'git'>('prompts');
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [gitShellCmd, setGitShellCmd] = useState('git status -s');
  const [gitShellRunning, setGitShellRunning] = useState(false);
  const [gitShellResult, setGitShellResult] = useState<{
    cmd: string;
    ok: boolean;
    exitCode: number;
    stdout: string;
    stderr: string;
    durationMs: number;
    hint?: string;
  } | null>(null);
  const [gitCopied, setGitCopied] = useState(false);
  const [gitCategory, setGitCategory] = useState<'all' | GitPresetCategory>('daily');
  const [gitFilterQuery, setGitFilterQuery] = useState('');
  const [copiedGitCmd, setCopiedGitCmd] = useState<string | null>(null);
  const [gitPanelWidth, setGitPanelWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('aiclistudio_git_panel_width'));
      return Number.isFinite(saved) && saved >= 320 && saved <= 760 ? saved : 410;
    } catch {
      return 410;
    }
  });
  const [popoverRect, setPopoverRect] = useState<{ left: number; top: number; height: number; maxWidth: number } | null>(
    null
  );
  const gitShellInputRef = useRef<HTMLInputElement | null>(null);

  const updateGitPanelWidth = (next: number) => {
    const clamped = Math.max(320, Math.min(760, Math.round(next)));
    setGitPanelWidth(clamped);
    try {
      localStorage.setItem('aiclistudio_git_panel_width', String(clamped));
    } catch {
      // Ignore storage errors
    }
  };
  const [hoveredTip, setHoveredTip] = useState<{
    title: string;
    desc: string;
    hint?: string;
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);

  const syncPopoverRect = () => {
    const el = popoverRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxWidth = Math.max(320, window.innerWidth - rect.right - 22);
    const desiredW = Math.min(gitPanelWidth, maxWidth);
    const left = Math.max(12, Math.min(window.innerWidth - desiredW - 12, rect.right + 10));
    const top = Math.max(12, rect.top);
    const height = Math.max(240, rect.height || 320);
    setPopoverRect({ left, top, height, maxWidth });
  };

  useEffect(() => {
    if (!showSnippets) {
      setPopoverRect(null);
      return;
    }
    const id = window.requestAnimationFrame(syncPopoverRect);
    window.addEventListener('resize', syncPopoverRect);
    return () => {
      window.cancelAnimationFrame(id);
      window.removeEventListener('resize', syncPopoverRect);
    };
  }, [showSnippets, popoverTab, gitShellResult, gitPanelWidth]);

  const showHoverTip = (el: HTMLElement, title: string, desc: string, hint?: string) => {
    const popRect = popoverRef.current?.getBoundingClientRect() ?? el.getBoundingClientRect();
    const panelW = 310;
    const left = Math.max(12, Math.min(window.innerWidth - panelW - 12, popRect.right + 10));
    const top = Math.max(12, popRect.top);
    const maxHeight = Math.max(160, Math.min(340, popRect.height || 320));
    setHoveredTip({ title, desc, hint, left, top, maxHeight });
  };
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [addingSnippet, setAddingSnippet] = useState(false);
  const [addingSlash, setAddingSlash] = useState(false);
  const [newSlashCmd, setNewSlashCmd] = useState('');
  const [newSlashDesc, setNewSlashDesc] = useState('');
  const [newSlashScope, setNewSlashScope] = useState<'current' | 'all'>('current');

  const [fileQuery, setFileQuery] = useState<string | null>(null);
  const [fileResults, setFileResults] = useState<WorkspaceSearchEntry[]>([]);
  const [fileIndex, setFileIndex] = useState(0);
  const [showFilePicker, setShowFilePicker] = useState(false);

  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  useEffect(() => {
    if (predictTimerRef.current !== null) {
      window.clearTimeout(predictTimerRef.current);
      predictTimerRef.current = null;
    }
    predictAbortRef.current?.abort();
    predictAbortRef.current = null;

    if (
      !quickBarConfig.enablePromptPredict ||
      disabled ||
      Boolean(fileQuery) ||
      Boolean(slashQuery) ||
      text.trim().length < 15
    ) {
      setIsPredicting(false);
      setPredictSuggestion('');
      return;
    }

    setPredictSuggestion('');
    predictTimerRef.current = window.setTimeout(() => {
      const controller = new AbortController();
      predictAbortRef.current = controller;
      setIsPredicting(true);
      void api
        .predictPrompt(
          {
            prefixText: text,
            workspacePath,
            cli,
            branch: gitBranch || undefined,
            activeFile: activeFile || undefined,
          },
          controller.signal
        )
        .then((res) => {
          if (controller.signal.aborted) return;
          setPredictSuggestion(res?.suggestion?.trim() || '');
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setPredictSuggestion('');
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setIsPredicting(false);
          }
        });
    }, 500);

    return () => {
      if (predictTimerRef.current !== null) {
        window.clearTimeout(predictTimerRef.current);
        predictTimerRef.current = null;
      }
      predictAbortRef.current?.abort();
      predictAbortRef.current = null;
    };
  }, [text, quickBarConfig.enablePromptPredict, disabled, fileQuery, slashQuery, workspacePath, cli, gitBranch, activeFile]);

  const [images, setImages] = useState<AttachedImage[]>(draft.images);
  useLayoutEffect(() => {
    try {
      if (!text && !images.length) sessionStorage.removeItem(draftKey);
      else sessionStorage.setItem(draftKey, JSON.stringify({
        text, images: images.map(({ relativePath, filename, isImage }) => ({ relativePath, filename, isImage })),
      }));
    } catch {
      if (text || images.length) setSendNotice('Không thể lưu nháp trên trình duyệt.');
    }
  }, [draftKey, text, images]);
  const [isDragOverFile, setIsDragOverFile] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [checkpointStatus, setCheckpointStatus] = useState<CheckpointStatus | null>(null);

  const lineCount = text.split('\n').length;
  const autoWide = lineCount >= 4;
  const isWide = wideMode === 'wide' ? true : wideMode === 'compact' ? false : autoWide;
  const isStacked = isWide || lineCount >= 2 || text.length > 68 || images.length > 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const mirrorH = quickBarConfig.enablePromptPredict && predictSuggestion ? (ghostMirrorRef.current?.scrollHeight ?? 0) : 0;
    if (!isStacked) {
      el.style.height = mirrorH > 32 ? `${Math.min(220, mirrorH)}px` : '30px';
      if (ghostMirrorRef.current) ghostMirrorRef.current.scrollTop = el.scrollTop;
      return;
    }
    el.style.height = 'auto';
    const minH = isWide ? 112 : 52;
    const maxH = isWide ? 360 : 220;
    el.style.height = `${Math.min(maxH, Math.max(minH, el.scrollHeight, mirrorH))}px`;
    if (ghostMirrorRef.current) ghostMirrorRef.current.scrollTop = el.scrollTop;
  }, [text, isStacked, isWide, quickBarConfig.enablePromptPredict, predictSuggestion]);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onFocusComposer = () => {
      const el = textareaRef.current;
      if (!el || el.disabled || el.offsetParent === null) return;
      el.focus();
    };
    const onInsertToComposer = (ev: Event) => {
      const detail = (ev as CustomEvent<{ sessionId?: string; text?: string }>).detail;
      if (!detail || detail.sessionId !== sessionId || !detail.text) return;
      const snippet = detail.text;
      setText((prev) => {
        const el = textareaRef.current;
        const pos = el?.selectionStart ?? prev.length;
        const before = prev.slice(0, pos);
        const after = prev.slice(pos);
        const sepBefore = before && !before.endsWith('\n') ? '\n' : '';
        const sepAfter = after && !after.startsWith('\n') ? '\n' : '';
        const next = `${before}${sepBefore}${snippet}${sepAfter}${after}`;
        const caretPos = before.length + sepBefore.length + snippet.length + 1;
        window.setTimeout(() => {
          const target = textareaRef.current;
          if (!target) return;
          target.focus();
          const finalPos = Math.min(next.length, caretPos);
          target.setSelectionRange(finalPos, finalPos);
        }, 0);
        return next;
      });
    };
    window.addEventListener('aicli:focus-composer', onFocusComposer);
    window.addEventListener('aicli:insert-to-composer', onInsertToComposer);
    return () => {
      window.removeEventListener('aicli:focus-composer', onFocusComposer);
      window.removeEventListener('aicli:insert-to-composer', onInsertToComposer);
    };
  }, [sessionId]);

  useEffect(() => {
    api
      .listSnippets()
      .then((res) => {
        try {
          const savedRaw = localStorage.getItem(SNIPPETS_ORDER_STORAGE_KEY);
          if (savedRaw) {
            const savedIds = JSON.parse(savedRaw);
            if (Array.isArray(savedIds) && savedIds.length > 0) {
              setSnippets(applyOrderByIds(res.snippets, savedIds));
              return;
            }
          }
        } catch {
          // Ignore storage errors
        }
        setSnippets(res.snippets);
      })
      .catch(() => {});
    api
      .listSlashCommands()
      .then((res) => {
        setCustomSlashCommands(res.commands);
        if (res.orderByCli) setSlashOrderByCli(res.orderByCli);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    api.getCheckpoints(sessionId).then((st) => setCheckpointStatus(st)).catch(() => {});
  }, [sessionId, checkpointRefreshKey]);

  // The first scan of a project can take seconds. Do it while the prompt is being typed, not after Enter.
  const preparedAtRef = useRef(-Infinity);
  const isTyping = !disabled && !skipCheckpoint && text.trim() !== '' && !text.startsWith('/');
  useEffect(() => {
    if (!isTyping || Date.now() - preparedAtRef.current < PREPARE_EVERY_MS) return;
    preparedAtRef.current = Date.now();
    api.prepareCheckpoint(sessionId).catch(() => {});
  }, [isTyping, sessionId]);

  useEffect(() => {
    if (fileQuery === null) {
      setFileResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .searchSessionFiles(sessionId, fileQuery)
        .then((res) => {
          if (!cancelled) {
            const entries = Array.isArray(res?.entries)
              ? res.entries
              : Array.isArray(res?.files)
                ? res.files.map((p) => ({
                    path: p,
                    kind: (p.endsWith('/') ? 'dir' : 'file') as 'dir' | 'file',
                  }))
                : [];
            setFileResults(entries);
            setFileIndex(0);
          }
        })
        .catch(() => {});
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sessionId, fileQuery]);

  const rawSlashCommands: Array<{ key: string; id?: string; cmd: string; desc: string; custom?: boolean }> = [
    ...(CLI_SLASH_COMMANDS[cli] ?? UNIVERSAL_QUALITY_SLASH_COMMANDS).map((item) => ({ ...item, key: item.cmd })),
    ...customSlashCommands
      .filter((c) => c.cli === 'all' || c.cli === cli)
      .map((c) => ({ key: c.id, id: c.id, cmd: c.cmd, desc: c.desc, custom: true })),
  ];

  const savedSlashOrder = slashOrderByCli[cli];
  const mergedSlashCommands =
    savedSlashOrder && savedSlashOrder.length > 0
      ? [...rawSlashCommands].sort((a, b) => {
          const ia = savedSlashOrder.indexOf(a.key);
          const ib = savedSlashOrder.indexOf(b.key);
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return 0;
        })
      : rawSlashCommands;

  const slashResults =
    slashQuery !== null
      ? mergedSlashCommands.filter((item) =>
          item.cmd.toLowerCase().includes(`/${slashQuery.toLowerCase()}`) ||
          item.desc.toLowerCase().includes(slashQuery.toLowerCase())
        )
      : [];

  const detectMentions = (val: string, cursorPos: number) => {
    const before = val.slice(0, cursorPos);
    const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (atMatch) {
      setFileQuery(atMatch[1]);
      setSlashQuery(null);
      return;
    }
    setFileQuery(null);

    const slashMatch = before.match(/^\/([^\s/]*)$/);
    if (slashMatch) {
      setSlashQuery(slashMatch[1]);
      setSlashIndex(0);
    } else {
      setSlashQuery(null);
    }
  };

  const insertSlashCommand = (cmd: string) => {
    const next = `${cmd} `;
    setText(next);
    setSlashQuery(null);
    window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.length, next.length);
    }, 0);
  };

  const insertFileMention = (relPath: string, keepOpenForDir = false) => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const suffix = keepOpenForDir ? '' : ' ';
    const replacedBefore = before.replace(/@([^\s@]*)$/, `@${relPath}${suffix}`);
    const next = replacedBefore + after;
    setText(next);
    if (keepOpenForDir) {
      setFileQuery(relPath);
    } else {
      setFileQuery(null);
    }
    window.setTimeout(() => {
      el?.focus();
      const nextPos = replacedBefore.length;
      el?.setSelectionRange(nextPos, nextPos);
    }, 0);
  };

  const appendMultipleMentions = (paths: string[]) => {
    if (paths.length === 0) return;
    const additions = paths.map((p) => `@${p}`).join(' ');
    const sep = text && !/\s$/.test(text) ? ' ' : '';
    const next = `${text}${sep}${additions} `;
    setText(next);
    window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.length, next.length);
    }, 0);
  };

  const handleAttachmentFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setUploading(true);
    try {
      const failures: string[] = [];
      for (const file of files) {
        if (file.size > 10 * 1024 * 1024) {
          failures.push(`"${file.name}" vượt quá giới hạn 10 MB`);
          continue;
        }
        try {
          const isImage = file.type.startsWith('image/');
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error(`Không đọc được file "${file.name}"`));
            reader.readAsDataURL(file);
          });
          const saved = await api.uploadAttachment(
            sessionId,
            file.type || 'application/octet-stream',
            dataUrl,
            // The server stores image types it does not whitelist (SVG, BMP...) as regular files, which needs a name
            file.name || 'file'
          );
          setImages((prev) => [
            ...prev,
            {
              relativePath: saved.relativePath,
              previewUrl: isImage ? dataUrl : undefined,
              filename: isImage ? saved.filename : (file.name || saved.filename),
              isImage,
            },
          ]);
        } catch (err) {
          failures.push(`"${file.name}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (failures.length > 0) onError(`Đính kèm file thất bại: ${failures.join('; ')}`);
    } finally {
      setUploading(false);
    }
  };

  const handleImageFile = async (file: File) => {
    await handleAttachmentFiles([file]);
  };

  const handleSend = async () => {
    if (disabled) return;
    const trimmed = text.trim();

    if (trimmed === '/undo' && images.length === 0) {
      setText('');
      setSlashQuery(null);
      const latest = await api.getCheckpoints(sessionId).catch(() => checkpointStatus);
      setCheckpointStatus(latest);
      onRequestUndo(latest);
      return;
    }

    if (trimmed === '/timeline' && images.length === 0) {
      setText('');
      setSlashQuery(null);
      onOpenTimeline?.();
      return;
    }

    if (trimmed === '/git' && images.length === 0) {
      setText('');
      setSlashQuery(null);
      onOpenGitManager?.();
      return;
    }

    if ((trimmed === '/checkpoint' || trimmed.startsWith('/checkpoint ')) && images.length === 0) {
      const label = trimmed.slice('/checkpoint'.length).trim() || `Manual checkpoint ${new Date().toLocaleTimeString()}`;
      setText('');
      setSlashQuery(null);
      try {
        const res = await api.createCheckpoint(sessionId, label.slice(0, 80));
        setCheckpointStatus(res.status);
        setLocalNotice(
          res.created
            ? `Đã lưu mốc Shadow Git (#${res.status.count}): ${label}`
            : 'Code chưa có thay đổi mới so với mốc gần nhất.'
        );
        window.setTimeout(() => setLocalNotice(null), 4000);
      } catch (err) {
        onError(`Tạo checkpoint thất bại: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    const expandedMacro = expandUniversalSlashMacro(trimmed);
    const effectiveText = expandedMacro ?? trimmed;

    const parts: string[] = [];
    for (const img of images) {
      parts.push(`@${img.relativePath}`);
    }
    if (effectiveText) {
      parts.push(effectiveText);
    }
    if (parts.length === 0) return;

    if (!(await deliver(parts.join(' '), effectiveText))) return;
    if (trimmed) {
      setPromptHistory((prev) => {
        const next = [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 50);
        try {
          localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      setHistoryIdx(-1);
    }
    setText(current => current === text ? '' : current);
    setImages(current => current.filter(image => !images.includes(image)));
    setFileQuery(null);
    setSlashQuery(null);
  };

  const handleQueueCurrent = () => {
    if (disabled) return;
    const trimmed = text.trim();
    const expandedMacro = expandUniversalSlashMacro(trimmed);
    const effectiveText = expandedMacro ?? trimmed;
    const parts: string[] = [];
    for (const img of images) {
      parts.push(`@${img.relativePath}`);
    }
    if (effectiveText) {
      parts.push(effectiveText);
    }
    if (parts.length === 0) return;

    const fullText = parts.join(' ');
    setPromptQueue((prev) => [...prev, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text: fullText }]);
    if (trimmed) {
      setPromptHistory((prev) => {
        const next = [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 50);
        try {
          localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      setHistoryIdx(-1);
    }
    setText('');
    setImages([]);
    setFileQuery(null);
    setSlashQuery(null);
  };

  const handleSaveCustomSnippet = async () => {
    const contentToSave = newContent.trim() || text.trim();
    if (!newTitle.trim() || !contentToSave) return;
    try {
      const res = await api.addSnippet(newTitle.trim(), contentToSave);
      setSnippets((prev) => [res.snippet, ...prev]);
      setNewTitle('');
      setNewContent('');
      setAddingSnippet(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveCustomSlash = async () => {
    if (!newSlashCmd.trim()) return;
    try {
      const targetCli = newSlashScope === 'all' ? 'all' : cli;
      const res = await api.addSlashCommand(targetCli, newSlashCmd.trim(), newSlashDesc.trim());
      setCustomSlashCommands((prev) => [res.command, ...prev]);
      setNewSlashCmd('');
      setNewSlashDesc('');
      setAddingSlash(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteSlash = async (id: string) => {
    try {
      await api.deleteSlashCommand(id);
      setCustomSlashCommands((prev) => prev.filter((c) => c.id !== id));
    } catch {
      // Ignore
    }
  };

  const runGitShellCommand = async (rawCmd: string) => {
    const trimmed = rawCmd.trim();
    if (!trimmed || gitShellRunning) return;
    setGitShellCmd(trimmed);
    if (trimmed.includes('<URL_REPO>') || trimmed.endsWith('feat/')) {
      setGitShellResult({
        cmd: trimmed,
        ok: false,
        exitCode: 0,
        stdout: '',
        stderr: 'Hãy sửa <URL_REPO> hoặc tên nhánh trong ô lệnh phía trên rồi nhấn Enter / Chạy.',
        durationMs: 0,
      });
      window.setTimeout(() => gitShellInputRef.current?.focus(), 0);
      return;
    }
    setGitShellRunning(true);
    try {
      const res = await api.execSessionShell(sessionId, trimmed);
      setGitShellResult({ cmd: trimmed, ...res });
    } catch (err) {
      setGitShellResult({
        cmd: trimmed,
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        durationMs: 0,
      });
    } finally {
      setGitShellRunning(false);
    }
  };

  const handleDropSlash = (targetKey: string, sourceKeyOverride?: string) => {
    const sourceKey = sourceKeyOverride || dragSlashKey;
    if (!sourceKey || sourceKey === targetKey) return;
    const keys = mergedSlashCommands.map((item) => item.key);
    const fromIdx = keys.indexOf(sourceKey);
    const toIdx = keys.indexOf(targetKey);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...keys];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setSlashOrderByCli((prev) => ({ ...prev, [cli]: next }));
    api.reorderSlashCommands(cli, next).catch((err) => {
      onError(err instanceof Error ? err.message : 'Không thể lưu thứ tự slash command');
    });
  };

  const handleDropSnippet = (targetId: string, sourceIdOverride?: string) => {
    const sourceId = sourceIdOverride || dragSnippetId;
    if (!sourceId || sourceId === targetId) return;
    const fromIdx = snippets.findIndex((s) => s.id === sourceId);
    const toIdx = snippets.findIndex((s) => s.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...snippets];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    const orderedIds = next.map((s) => s.id);
    setSnippets(next);
    try {
      localStorage.setItem(SNIPPETS_ORDER_STORAGE_KEY, JSON.stringify(orderedIds));
    } catch {
      // Ignore storage errors
    }
    api.reorderSnippets(orderedIds).catch((err) => {
      onError(err instanceof Error ? err.message : 'Không thể lưu thứ tự mẫu prompt');
    });
  };

  const handleDeleteSnippet = async (id: string) => {
    try {
      await api.deleteSnippet(id);
      setSnippets((prev) => prev.filter((s) => s.id !== id));
    } catch {
      // Ignore
    }
  };

  return (
    <div
      className={`composer-dock ${isWide ? 'is-wide' : ''} ${isDragOverFile ? 'is-file-drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (Array.from(e.dataTransfer.types || []).includes('Files')) {
          setIsDragOverFile(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDragOverFile(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOverFile(false);
        const droppedFiles = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        if (droppedFiles.length > 0) {
          void handleAttachmentFiles(droppedFiles);
        }
      }}
    >
      {slashResults.length > 0 && (
        <div className="composer-autocomplete" role="listbox" aria-label="Gợi ý Slash Command">
          {slashResults.map((item, idx) => (
            <button
              key={item.cmd}
              type="button"
              className={`composer-ac-item ${idx === slashIndex ? 'active' : ''}`}
              onMouseEnter={() => setSlashIndex(idx)}
              onClick={() => insertSlashCommand(item.cmd)}
            >
              <SparklesIcon size={12} />
              <span style={{ fontWeight: 600 }}>{item.cmd}</span>
              <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-sans)', fontSize: 11 }}>
                — {item.desc}
              </span>
            </button>
          ))}
        </div>
      )}

      {fileResults.length > 0 && (
        <div className="composer-autocomplete" role="listbox" aria-label="Gợi ý file & thư mục trong workspace">
          {fileResults.map((item, idx) => {
            const q = (fileQuery ?? '').trim();
            const lower = item.path.toLowerCase();
            const qIdx = q ? lower.indexOf(q.toLowerCase()) : -1;
            return (
              <button
                key={item.path}
                type="button"
                className={`composer-ac-item ${idx === fileIndex ? 'active' : ''}`}
                style={{ justifyContent: 'space-between' }}
                onMouseEnter={() => setFileIndex(idx)}
                onClick={() => insertFileMention(item.path, false)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.kind === 'dir' ? <FolderIcon size={12} /> : <FileTextIcon size={12} />}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    @
                    {qIdx >= 0 ? (
                      <>
                        {item.path.slice(0, qIdx)}
                        <mark className="repo-match-highlight">{item.path.slice(qIdx, qIdx + q.length)}</mark>
                        {item.path.slice(qIdx + q.length)}
                      </>
                    ) : (
                      item.path
                    )}
                  </span>
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-dim)', flexShrink: 0 }}>
                  {item.kind === 'dir' ? 'Thư mục (Tab mở)' : 'File'}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {showFilePicker && (
        <FilePickerPopover
          sessionId={sessionId}
          workspacePath={workspacePath}
          onInsertPaths={appendMultipleMentions}
          onClose={() => setShowFilePicker(false)}
        />
      )}

      {showSnippets && (
        <div ref={popoverRef} className="composer-snippets-popover" role="dialog" aria-label="Bộ mẫu lệnh & Slash Commands">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className={`btn btn-icon-mini ${popoverTab === 'prompts' ? 'btn-primary' : ''}`}
                onClick={() => {
                  setHoveredTip(null);
                  setPopoverTab('prompts');
                }}
              >
                Mẫu & Slash ({cli})
              </button>
              <button
                type="button"
                className={`btn btn-icon-mini ${popoverTab === 'git' ? 'btn-primary' : ''}`}
                onClick={() => {
                  setHoveredTip(null);
                  setPopoverTab('git');
                }}
              >
                Lệnh Shell &amp; Git ({GIT_PRESET_COMMANDS.length})
              </button>
              {onOpenGitManager && (
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  onClick={() => {
                    setHoveredTip(null);
                    setShowSnippets(false);
                    onOpenGitManager();
                  }}
                  title="Mở Git Manager (Cấu hình Email, Nhánh, Clone & Multi-Repo)"
                >
                  Git Manager
                </button>
              )}
            </div>
            <button
              type="button"
              className="btn btn-icon-mini"
              onClick={() => {
                setHoveredTip(null);
                setShowSnippets(false);
              }}
            >
              <XIcon size={12} />
            </button>
          </div>

          {popoverTab === 'git' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="git-quick-bar">
                <button
                  type="button"
                  className="git-quick-btn"
                  disabled={gitShellRunning}
                  onClick={() => void runGitShellCommand('git status -s')}
                  title="Kiểm tra nhanh trạng thái file (0 token)"
                >
                  <PlayIcon size={10} />
                  <span>Status</span>
                </button>
                <button
                  type="button"
                  className="git-quick-btn"
                  disabled={gitShellRunning}
                  onClick={() => void runGitShellCommand('git pull --rebase --autostash')}
                  title="Kéo code mới an toàn (tự stash file đang sửa)"
                >
                  <PlayIcon size={10} />
                  <span>Pull an toàn</span>
                </button>
                <button
                  type="button"
                  className="git-quick-btn"
                  disabled={gitShellRunning}
                  onClick={() => void runGitShellCommand('git fetch --all --prune')}
                  title="Cập nhật danh sách nhánh của cả nhóm"
                >
                  <PlayIcon size={10} />
                  <span>Fetch nhóm</span>
                </button>
              </div>

              <div className="git-shell-bar">
                <input
                  ref={gitShellInputRef}
                  className="input"
                  style={{ height: 28, fontSize: 11.5, fontFamily: 'var(--font-mono)', flex: 1 }}
                  value={gitShellCmd}
                  onChange={(e) => setGitShellCmd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void runGitShellCommand(gitShellCmd);
                    }
                  }}
                  placeholder="git status -s, npm test, php -l, dir (0 token AI)"
                />
                <button
                  type="button"
                  className="btn btn-primary btn-icon-mini"
                  disabled={gitShellRunning || !gitShellCmd.trim()}
                  onClick={() => void runGitShellCommand(gitShellCmd)}
                >
                  <PlayIcon size={11} />
                  <span>{gitShellRunning ? 'Đang chạy...' : 'Chạy Shell'}</span>
                </button>
              </div>

              <div className="git-filter-toolbar">
                <div className="git-category-pills">
                  {GIT_CATEGORY_TABS.map((cat) => {
                    const count =
                      cat.id === 'all'
                        ? GIT_PRESET_COMMANDS.length
                        : GIT_PRESET_COMMANDS.filter((g) => g.category === cat.id).length;
                    const active = !gitFilterQuery.trim() && gitCategory === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        className={`git-cat-pill ${active ? 'active' : ''}`}
                        onClick={() => {
                          setGitCategory(cat.id);
                          setGitFilterQuery('');
                        }}
                      >
                        <span>{cat.label}</span>
                        <span className="git-cat-count">{count}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="git-search-wrap">
                  <SearchIcon size={11} />
                  <input
                    className="git-search-input"
                    value={gitFilterQuery}
                    onChange={(e) => setGitFilterQuery(e.target.value)}
                    placeholder="Lọc lệnh..."
                  />
                  {gitFilterQuery && (
                    <button
                      type="button"
                      className="git-search-clear"
                      onClick={() => setGitFilterQuery('')}
                      title="Xóa bộ lọc"
                    >
                      <XIcon size={10} />
                    </button>
                  )}
                </div>
              </div>

              {(() => {
                const q = gitFilterQuery.trim().toLowerCase();
                const visibleCmds = GIT_PRESET_COMMANDS.filter((g) => {
                  if (q) {
                    return g.cmd.toLowerCase().includes(q) || g.desc.toLowerCase().includes(q) || g.group.toLowerCase().includes(q);
                  }
                  return gitCategory === 'all' || g.category === gitCategory;
                });

                const loadCommand = (cmd: string, notifyPlaceholder = false) => {
                  setHoveredTip(null);
                  setGitShellCmd(cmd);
                  setText(cmd);
                  const phMatch = /<[^>]+>/.exec(cmd);
                  window.setTimeout(() => {
                    const inputEl = gitShellInputRef.current;
                    if (!inputEl) return;
                    inputEl.focus();
                    if (phMatch) {
                      inputEl.setSelectionRange(phMatch.index, phMatch.index + phMatch[0].length);
                    }
                  }, 0);
                  if (notifyPlaceholder && phMatch) {
                    setLocalNotice(`Hãy nhập giá trị thay cho ${phMatch[0]} rồi bấm Chạy Shell`);
                    window.setTimeout(() => setLocalNotice(null), 3200);
                  }
                };

                if (visibleCmds.length === 0) {
                  return (
                    <div style={{ fontSize: 11.5, color: 'var(--text-dim)', padding: '10px 4px', textAlign: 'center' }}>
                      Không tìm thấy lệnh Git nào khớp "{gitFilterQuery}".
                    </div>
                  );
                }

                const groups = Array.from(new Set(visibleCmds.map((g) => g.group)));
                return groups.map((group) => (
                  <div key={group}>
                    <div className="snippet-section-title">{group}</div>
                    <div className="git-cmd-list">
                      {visibleCmds
                        .filter((g) => g.group === group)
                        .map((g) => {
                          const riskMeta = GIT_RISK_META[g.risk];
                          const hasPlaceholder = /<[^>]+>/.test(g.cmd);
                          const isCopied = copiedGitCmd === g.cmd;
                          return (
                            <div key={`${group}-${g.cmd}`} className="git-cmd-card">
                              <button
                                type="button"
                                className="git-cmd-main"
                                onMouseEnter={(e) =>
                                  showHoverTip(
                                    e.currentTarget,
                                    g.cmd,
                                    g.desc,
                                    hasPlaceholder
                                      ? 'Click: nạp lệnh & bôi đen sẵn <tham số> để bạn gõ đè'
                                      : 'Click: nạp vào ô Shell & Composer · Nút Shell: chạy ngay (0 token)'
                                  )
                                }
                                onMouseLeave={() => setHoveredTip(null)}
                                onClick={() => loadCommand(g.cmd)}
                              >
                                <div className="git-cmd-top">
                                  <span className={`git-risk-badge ${riskMeta.className}`}>{riskMeta.label}</span>
                                  {g.step && <span className="git-step-badge">{g.step}</span>}
                                  <span className="git-cmd-code">{renderCmdWithPlaceholders(g.cmd)}</span>
                                </div>
                                <div className="git-cmd-desc">{g.desc}</div>
                              </button>
                              <div className="git-cmd-actions">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-icon-mini"
                                  disabled={gitShellRunning}
                                  onMouseEnter={(e) =>
                                    showHoverTip(
                                      e.currentTarget,
                                      g.cmd,
                                      hasPlaceholder
                                        ? `Lệnh có tham số: click để nạp và điền ${/<[^>]+>/.exec(g.cmd)?.[0] ?? '<...>'}`
                                        : `Chạy trực tiếp trên Shell (0 token AI): ${g.cmd}`
                                    )
                                  }
                                  onMouseLeave={() => setHoveredTip(null)}
                                  onClick={() => {
                                    if (hasPlaceholder) {
                                      loadCommand(g.cmd, true);
                                    } else {
                                      void runGitShellCommand(g.cmd);
                                    }
                                  }}
                                  title={hasPlaceholder ? 'Nạp để điền tham số trước khi chạy' : 'Chạy Shell trực tiếp'}
                                >
                                  <PlayIcon size={10} />
                                  <span>{hasPlaceholder ? 'Điền' : 'Chạy'}</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-icon-mini"
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(g.cmd).catch(() => {});
                                    setCopiedGitCmd(g.cmd);
                                    window.setTimeout(() => setCopiedGitCmd((prev) => (prev === g.cmd ? null : prev)), 1400);
                                  }}
                                  title="Copy lệnh"
                                >
                                  {isCopied ? (
                                    <CheckIcon size={11} />
                                  ) : (
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                    </svg>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-icon-mini"
                                  disabled={disabled}
                                  onMouseEnter={(e) =>
                                    showHoverTip(e.currentTarget, g.cmd, `Gửi lệnh này vào Terminal AI CLI: ${g.cmd}`)
                                  }
                                  onMouseLeave={() => setHoveredTip(null)}
                                  onClick={() => {
                                    setHoveredTip(null);
                                    void deliver(g.cmd).then(sent => {
                                      if (sent) setShowSnippets(false);
                                    });
                                  }}
                                  title="Gửi cho AI CLI"
                                >
                                  <SendIcon size={11} />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                ));
              })()}
            </div>
          ) : (
            <>
              <div className="snippet-section-title">Slash commands (kéo thả để sắp xếp)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            {mergedSlashCommands.map((item) => (
              <div
                key={item.key}
                draggable
                onDragStart={(e) => {
                  setHoveredTip(null);
                  setDragSlashKey(item.key);
                  e.dataTransfer.setData('text/plain', item.key);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragSlashKey && dragSlashKey !== item.key) setDropSlashKey(item.key);
                }}
                onDragLeave={() => {
                  if (dropSlashKey === item.key) setDropSlashKey(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const sourceKey = e.dataTransfer.getData('text/plain');
                  handleDropSlash(item.key, sourceKey);
                  setDragSlashKey(null);
                  setDropSlashKey(null);
                }}
                onDragEnd={() => {
                  setDragSlashKey(null);
                  setDropSlashKey(null);
                }}
                className={`slash-drag-item ${dragSlashKey === item.key ? 'is-dragging' : ''} ${
                  dropSlashKey === item.key ? 'is-drag-over' : ''
                }`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
              >
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  onMouseEnter={(e) =>
                    showHoverTip(e.currentTarget, item.cmd, item.desc, 'Click để chèn · Kéo để sắp xếp')
                  }
                  onMouseLeave={() => setHoveredTip(null)}
                  onClick={() => {
                    setHoveredTip(null);
                    setText(item.cmd);
                    setShowSnippets(false);
                    textareaRef.current?.focus();
                  }}
                >
                  {item.cmd}
                </button>
                {item.custom && item.id && (
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    style={{ padding: '0 4px', minWidth: 20 }}
                    title="Xóa slash command"
                    onClick={() => handleDeleteSlash(item.id!)}
                    aria-label={`Xóa ${item.cmd}`}
                  >
                    <XIcon size={10} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div style={{ marginBottom: 10 }}>
            {!addingSlash ? (
              <button type="button" className="btn btn-icon-mini" onClick={() => setAddingSlash(true)}>
                + Thêm slash command
              </button>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 8px', border: '1px solid var(--border-subtle)', borderRadius: 6, background: 'var(--bg-canvas)' }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    style={{ height: 28, fontSize: 12, fontFamily: 'var(--font-mono)', width: 120 }}
                    value={newSlashCmd}
                    onChange={(e) => setNewSlashCmd(e.target.value)}
                    placeholder="/ten-lenh"
                  />
                  <select
                    className="input"
                    style={{ height: 28, fontSize: 11, fontFamily: 'inherit', flex: 1 }}
                    value={newSlashScope}
                    onChange={(e) => setNewSlashScope(e.target.value as 'current' | 'all')}
                  >
                    <option value="current">Chỉ {cli}</option>
                    <option value="all">Tất cả CLI</option>
                  </select>
                </div>
                <input
                  className="input"
                  style={{ height: 28, fontSize: 12, fontFamily: 'inherit' }}
                  value={newSlashDesc}
                  onChange={(e) => setNewSlashDesc(e.target.value)}
                  placeholder="Mô tả ngắn (tùy chọn)..."
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    onClick={() => {
                      setAddingSlash(false);
                      setNewSlashCmd('');
                      setNewSlashDesc('');
                    }}
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-icon-mini"
                    disabled={!newSlashCmd.trim()}
                    onClick={handleSaveCustomSlash}
                  >
                    Lưu lệnh
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="snippet-section-title">Mẫu prompt (kéo thả để sắp xếp)</div>
          <div className="snippet-list">
            {snippets.map((s) => (
              <div
                key={s.id}
                draggable
                onDragStart={(e) => {
                  setHoveredTip(null);
                  setDragSnippetId(s.id);
                  e.dataTransfer.setData('text/plain', s.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragSnippetId && dragSnippetId !== s.id) setDropSnippetId(s.id);
                }}
                onDragLeave={() => {
                  if (dropSnippetId === s.id) setDropSnippetId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const sourceId = e.dataTransfer.getData('text/plain');
                  handleDropSnippet(s.id, sourceId);
                  setDragSnippetId(null);
                  setDropSnippetId(null);
                }}
                onDragEnd={() => {
                  setDragSnippetId(null);
                  setDropSnippetId(null);
                }}
                className={`snippet-row ${dragSnippetId === s.id ? 'is-dragging' : ''} ${
                  dropSnippetId === s.id ? 'is-drag-over' : ''
                }`}
              >
                <span className="drag-grip" title="Kéo để sắp xếp">⋮⋮</span>
                <button
                  type="button"
                  className="snippet-pick"
                  onMouseEnter={(e) =>
                    showHoverTip(e.currentTarget, s.title, s.content, 'Click để chèn · Kéo ⋮⋮ để sắp xếp')
                  }
                  onMouseLeave={() => setHoveredTip(null)}
                  onClick={() => {
                    setHoveredTip(null);
                    setText((prev) => (prev ? `${prev}\n${s.content}` : s.content));
                    setShowSnippets(false);
                    textareaRef.current?.focus();
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{s.title}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{s.content.slice(0, 70)}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-icon-mini ${pinnedPrompts.some((p) => p.id === s.id) ? 'btn-primary' : ''}`}
                  title={pinnedPrompts.some((p) => p.id === s.id) ? 'Bỏ ghim khỏi thanh nhanh' : 'Ghim lên thanh nhanh'}
                  onClick={() => {
                    setPinnedPrompts((prev) => {
                      const exists = prev.some((p) => p.id === s.id);
                      const next = exists
                        ? prev.filter((p) => p.id !== s.id)
                        : [...prev, { id: s.id, title: s.title, content: s.content }].slice(-6);
                      try {
                        localStorage.setItem(PINNED_PROMPTS_KEY, JSON.stringify(next));
                      } catch {
                        // ignore
                      }
                      return next;
                    });
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 17v5" />
                    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                  </svg>
                </button>
                {!s.builtin && (
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    title="Xóa mẫu"
                    onClick={() => handleDeleteSnippet(s.id)}
                  >
                    <TrashIcon size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}>
            {!addingSnippet ? (
              <button
                type="button"
                className="btn btn-icon-mini"
                onClick={() => {
                  if (!newContent && text.trim()) {
                    setNewContent(text.trim());
                  }
                  setAddingSnippet(true);
                }}
              >
                + Thêm mẫu prompt
              </button>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <input
                  className="input"
                  style={{ height: 28, fontSize: 12, fontFamily: 'inherit' }}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Tên mẫu prompt..."
                />
                <textarea
                  className="input"
                  rows={3}
                  style={{ fontSize: 12, fontFamily: 'inherit', padding: '6px 8px', minHeight: 64, resize: 'vertical' }}
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="Nội dung mẫu prompt..."
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    onClick={() => {
                      setAddingSnippet(false);
                      setNewTitle('');
                      setNewContent('');
                    }}
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-icon-mini"
                    disabled={!newTitle.trim() || !newContent.trim()}
                    onClick={handleSaveCustomSnippet}
                  >
                    Lưu mẫu
                  </button>
                </div>
              </div>
            )}
          </div>
            </>
          )}
          {popoverTab === 'git' && gitShellResult && popoverRect ? (
            <div
              className={`git-side-panel ${gitShellResult.ok ? 'is-ok' : 'is-err'}`}
              style={{
                left: popoverRect.left,
                top: popoverRect.top,
                height: popoverRect.height,
                width: Math.min(gitPanelWidth, popoverRect.maxWidth),
              }}
            >
              <div
                className="git-side-panel-resizer"
                title="Kéo mép phải để chỉnh chiều rộng"
                onMouseDown={(e) => {
                  e.preventDefault();
                  const startX = e.clientX;
                  const startW = Math.min(gitPanelWidth, popoverRect.maxWidth);
                  const onMove = (ev: MouseEvent) => {
                    updateGitPanelWidth(startW + (ev.clientX - startX));
                  };
                  const onUp = () => {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                  };
                  window.addEventListener('mousemove', onMove);
                  window.addEventListener('mouseup', onUp);
                }}
              />
              <div className="git-side-panel-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className={`badge ${gitShellResult.ok ? 'muted' : 'err'}`} style={{ fontSize: 11 }}>
                    {gitShellResult.ok ? '✓ Thành công' : `✕ Lỗi (${gitShellResult.exitCode})`}
                  </span>
                  {gitShellResult.durationMs > 0 && (
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{gitShellResult.durationMs}ms</span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  {[360, 480, 620].map((w) => (
                    <button
                      key={w}
                      type="button"
                      className={`btn btn-icon-mini ${gitPanelWidth === w ? 'btn-primary' : ''}`}
                      style={{ padding: '0 5px', fontSize: 10.5 }}
                      onClick={() => updateGitPanelWidth(w)}
                      title={`Đặt chiều rộng ${w}px`}
                    >
                      {w}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    onClick={() => {
                      const full = [gitShellResult.stdout, gitShellResult.stderr].filter(Boolean).join('\n');
                      void navigator.clipboard?.writeText(full || gitShellResult.cmd);
                      setGitCopied(true);
                      window.setTimeout(() => setGitCopied(false), 1500);
                    }}
                  >
                    {gitCopied ? 'Đã copy' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    onClick={() => setGitShellResult(null)}
                    aria-label="Đóng kết quả Git"
                  >
                    <XIcon size={11} />
                  </button>
                </div>
              </div>
              <div className="git-side-panel-cmd">$ {gitShellResult.cmd}</div>
              <div className="git-side-panel-body">
                {gitShellResult.hint && <div className="git-side-panel-hint">{gitShellResult.hint}</div>}
                {gitShellResult.stdout && (
                  <pre className="git-side-panel-pre">{renderGitOutputLines(gitShellResult.stdout)}</pre>
                )}
                {gitShellResult.stderr && (
                  <pre className={gitShellResult.ok ? 'git-side-panel-ok' : 'git-side-panel-err'}>
                    {renderGitOutputLines(gitShellResult.stderr)}
                  </pre>
                )}
                {!gitShellResult.stdout && !gitShellResult.stderr && (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', fontStyle: 'italic' }}>
                    (Lệnh đã chạy xong, không có output)
                  </div>
                )}
              </div>
              {hoveredTip && (
                <div className="git-side-panel-hoverbar">
                  <strong style={{ color: '#34d399', fontFamily: 'var(--font-mono)' }}>{hoveredTip.title}</strong>
                  {' — '}
                  <span>{hoveredTip.desc}</span>
                </div>
              )}
            </div>
          ) : (
            hoveredTip && (
              <div
                className="cmd-hover-tooltip"
                style={{ left: hoveredTip.left, top: hoveredTip.top, maxHeight: hoveredTip.maxHeight }}
              >
                <div className="cmd-hover-tooltip-title">{hoveredTip.title}</div>
                <div className="cmd-hover-tooltip-desc">{hoveredTip.desc}</div>
                {hoveredTip.hint && <div className="cmd-hover-tooltip-hint">{hoveredTip.hint}</div>}
              </div>
            )
          )}
        </div>
      )}

      {images.length > 0 && (
        <div className="composer-attachments">
          {images.map((img) => (
            <div key={img.relativePath} className="attachment-chip" title={`@${img.relativePath}`}>
              {img.isImage && img.previewUrl ? (
                <img src={img.previewUrl} alt={img.filename} />
              ) : (
                <span className="attachment-file-icon" aria-hidden="true">
                  <FileTextIcon size={13} />
                </span>
              )}
              <span className="attachment-chip-name">{img.filename}</span>
              <button
                type="button"
                aria-label="Xóa tệp đính kèm"
                onClick={() => setImages((prev) => prev.filter((x) => x.relativePath !== img.relativePath))}
              >
                <XIcon size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {promptQueue.length > 0 && (
        <div className="composer-queue-bar" aria-label="Hàng đợi Prompt">
          <div className="composer-queue-head">
            <span className="composer-queue-title">Hàng đợi ({promptQueue.length})</span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className={`composer-chip ${autoRunQueue ? 'active' : ''}`}
                onClick={() => {
                  setAutoRunQueue(v => !v);
                }}
                title="Tự động gửi prompt tiếp theo khi AI chạy xong"
              >
                {!autoRunQueue ? 'Tự chạy: Tắt' : menu ? 'Chờ xác nhận' : turn.phase === 'done' ? 'Tự chạy: Bật' : 'Chờ CLI hoàn tất'}
              </button>
              <button
                type="button"
                className="composer-chip"
                onClick={() => setPromptQueue([])}
              >
                Xóa hết
              </button>
            </div>
          </div>
          <div className="composer-queue-list">
            {promptQueue.map((item, idx) => (
              <div key={item.id} className="composer-queue-item">
                <span className="composer-queue-idx">#{idx + 1}</span>
                <span className="composer-queue-text" title={item.text}>{item.text}</span>
                <button
                  type="button"
                  className="composer-chip"
                  disabled={disabled || !!menu}
                  title="Gửi ngay lập tức"
                  onClick={() => dispatchQueuedPrompt(item)}
                >
                  Chạy ngay
                </button>
                {idx > 0 && (
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    title="Đưa lên trước"
                    onClick={() =>
                      setPromptQueue((prev) => {
                        const next = [...prev];
                        const [moved] = next.splice(idx, 1);
                        next.splice(idx - 1, 0, moved);
                        return next;
                      })
                    }
                  >
                    ↑
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  title="Xóa khỏi hàng đợi"
                  onClick={() => setPromptQueue((prev) => prev.filter((q) => q.id !== item.id))}
                >
                  <XIcon size={11} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="composer-quick-bar">
        <div className="composer-quick-group">
          {menu && onSendRawToTerminal &&
            <PermissionButtons menu={menu} send={onSendRawToTerminal} disabled={disabled} />}
          {onSendRawToTerminal &&
            quickBarConfig.quickReplies
              .filter(qr => !menu || !DEFAULT_QUICK_BAR_CONFIG.quickReplies.some(item => item.id === qr.id && item.raw === qr.raw))
              .filter((qr) => qr.enabled && qr.label.trim())
              .map((qr) => (
                <button
                  key={qr.id}
                  type="button"
                  className="composer-chip"
                  disabled={disabled}
                  title={`Gửi "${formatRawForInput(qr.raw)}" xuống CLI`}
                  onClick={() => onSendRawToTerminal(qr.raw, qr.id)}
                >
                  {qr.label}
                </button>
              ))}
          {onGrabTerminalError && quickBarConfig.showGrabError && (
            <button
              type="button"
              className="composer-chip"
              disabled={disabled}
              title="Lấy 20 dòng output/lỗi gần nhất trên TUI đưa vào ô prompt"
              onClick={() => {
                const snippet = onGrabTerminalError().trim();
                if (!snippet) {
                  setLocalNotice('Chưa có nội dung lỗi/output mới trên terminal.');
                  window.setTimeout(() => setLocalNotice(null), 2500);
                  return;
                }
                const block = `Kiểm tra và sửa lỗi sau trên TUI:\n\`\`\`\n${snippet}\n\`\`\``;
                setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${block}` : block));
                textareaRef.current?.focus();
              }}
            >
              Lấy lỗi TUI
            </button>
          )}
          {quickBarConfig.showClearChat && (
            <button
              type="button"
              className="composer-chip"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
              disabled={disabled}
              title="Xóa nhanh toàn bộ nội dung đang nhập trong ô chat AI (Ctrl+U) và ô prompt ở dưới"
              onClick={async () => {
                if (onSendRawToTerminal && await onSendRawToTerminal('\x15') !== 'sent') return;
                setText('');
                setImages([]);
                setFileQuery(null);
                setSlashQuery(null);
                textareaRef.current?.focus();
              }}
            >
              <TrashIcon size={11} />
              <span>Prompt</span>
            </button>
          )}
          <button
            type="button"
            className="composer-chip composer-chip-icon"
            disabled={disabled || !text.trim()}
            title="Xóa xuống dòng & khoảng trắng thừa — gom thành 1 dòng"
            aria-label="Gom 1 dòng"
            onClick={() => {
              setText((prev) => prev.replace(/\s+/g, ' ').trim());
              textareaRef.current?.focus();
            }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22v-6" />
              <path d="M12 8V2" />
              <path d="M4 12H2" />
              <path d="M10 12H8" />
              <path d="M16 12h-2" />
              <path d="M22 12h-2" />
              <path d="m15 19-3-3-3 3" />
              <path d="m15 5-3 3-3-3" />
            </svg>
          </button>
          <button
            type="button"
            className="composer-chip composer-chip-icon"
            disabled={disabled || !text.trim()}
            title="Chuẩn hóa / làm gọn prompt rõ ràng hơn"
            aria-label="Chuẩn hóa prompt"
            onClick={() => {
              setText((prev) => enhancePromptText(prev));
              textareaRef.current?.focus();
            }}
          >
            <SparklesIcon size={11} />
          </button>
          {quickBarConfig.showPinnedPrompts &&
            pinnedPrompts
              .filter((pin) => pin.enabled !== false)
              .map((pin) => (
                <button
                  key={pin.id}
                  type="button"
                  className="composer-chip is-pin"
                  disabled={disabled}
                  title={pin.content}
                  onClick={() => {
                    setText((prev) => (prev.trim() ? `${prev.trimEnd()} ${pin.content}` : pin.content));
                    textareaRef.current?.focus();
                  }}
                >
                  {pin.title}
                </button>
              ))}
        </div>

        <div className="composer-quick-status" ref={quickBarConfigRef} style={{ position: 'relative' }}>
          {quickBarConfig.showAiStatus && (
            <span className={`composer-ai-state ${isAiStreaming ? 'streaming' : ''}`}>
              <span className={`status-dot ${isAiStreaming ? 'pulse green' : ''}`} />
              {disconnected ? 'Chưa kết nối' : activityLabel[turn.phase]}
            </span>
          )}
          {quickBarConfig.enablePromptPredict &&
            (text.trim().length > 0 || isPredicting || Boolean(predictSuggestion)) && (
              <span
                className={`composer-predict-state ${isPredicting ? 'thinking' : predictSuggestion ? 'ready' : 'active-blink'}`}
                title={
                  isPredicting
                    ? 'AI (Agy Gemini) đang suy nghĩ đề xuất dòng tiếp theo...'
                    : predictSuggestion
                      ? 'Đã có đề xuất (nhấn Tab để điền tiếp)'
                      : 'Phỏng đoán prompt (Agy Gemini) đang bật — gõ thêm để nhận đề xuất'
                }
                aria-label="Trạng thái phỏng đoán AI"
              >
                <svg
                  className={isPredicting ? 'composer-predict-spin' : ''}
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 3a6 6 0 0 0-6 6c0 2.2 1.2 4.1 3 5.2V17a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-2.8c1.8-1.1 3-3 3-5.2a6 6 0 0 0-6-6Z" />
                  <path d="M10 21h4" />
                </svg>
                <span className="composer-predict-count" title="Số ký tự đang gõ">
                  {text.length}
                </span>
                {predictSuggestion && !isPredicting && <span className="composer-predict-kbd">Tab</span>}
              </span>
            )}
          {quickBarConfig.showBellToggle && (
            <button
              type="button"
              className={`composer-chip composer-chip-icon ${notifySound ? 'active' : ''}`}
              title={notifySound ? 'Âm báo khi AI chạy xong: ĐANG BẬT' : 'Âm báo khi AI chạy xong: ĐANG TẮT'}
              aria-label={notifySound ? 'Tắt âm báo' : 'Bật âm báo'}
              onClick={() => {
                const next = !notifySound;
                setNotifySound(next);
                try {
                  localStorage.setItem(NOTIFY_SOUND_KEY, next ? '1' : '0');
                } catch {
                  // ignore
                }
              }}
            >
              {notifySound ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
                  <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                  <path d="m2 2 20 20" />
                </svg>
              )}
            </button>
          )}
          <button
            type="button"
            className={`composer-chip composer-chip-icon ${showQuickBarConfig ? 'active' : ''}`}
            title="Tùy chỉnh các nút trên thanh nhanh (Đồng ý, Từ chối, Fix lỗi...)"
            aria-label="Tùy chỉnh thanh nhanh"
            onClick={() => setShowQuickBarConfig((v) => !v)}
          >
            <SettingsIcon size={11} />
          </button>

          {showQuickBarConfig && (
            <div className="composer-quick-config-popover" onClick={(e) => e.stopPropagation()}>
              <div className="composer-quick-config-head">
                <span>Tùy chỉnh thanh nhanh</span>
                <button type="button" className="btn btn-icon-mini" onClick={() => setShowQuickBarConfig(false)}>
                  <XIcon size={12} />
                </button>
              </div>

              <div className="composer-quick-config-sec">
                <div className="composer-quick-config-sec-title">
                  <span>Nút trả lời nhanh CLI</span>
                  <button
                    type="button"
                    className="composer-chip"
                    onClick={() =>
                      saveQuickBarConfig((prev) => ({
                        ...prev,
                        quickReplies: [
                          ...prev.quickReplies,
                          { id: `qr-${Date.now()}`, label: 'Mới', raw: '\r', enabled: true },
                        ],
                      }))
                    }
                  >
                    + Thêm nút
                  </button>
                </div>
                <label className="composer-quick-config-check">
                  <input
                    type="checkbox"
                    checked={quickBarConfig.showGrabError}
                    onChange={(e) =>
                      saveQuickBarConfig((prev) => ({ ...prev, showGrabError: e.target.checked }))
                    }
                  />
                  <span>Hiện nút "Lấy lỗi TUI"</span>
                </label>
                <label className="composer-quick-config-check">
                  <input
                    type="checkbox"
                    checked={quickBarConfig.showClearChat}
                    onChange={(e) =>
                      saveQuickBarConfig((prev) => ({ ...prev, showClearChat: e.target.checked }))
                    }
                  />
                  <span>Hiện nút xóa nhanh "Prompt"</span>
                </label>
                <label className="composer-quick-config-check">
                  <input
                    type="checkbox"
                    checked={quickBarConfig.showPinnedPrompts}
                    onChange={(e) =>
                      saveQuickBarConfig((prev) => ({ ...prev, showPinnedPrompts: e.target.checked }))
                    }
                  />
                  <span>Hiện nhóm chip mẫu Prompt</span>
                </label>
                <label className="composer-quick-config-check">
                  <input
                    type="checkbox"
                    checked={quickBarConfig.showAiStatus}
                    onChange={(e) =>
                      saveQuickBarConfig((prev) => ({ ...prev, showAiStatus: e.target.checked }))
                    }
                  />
                  <span>Hiện chữ trạng thái (AI running / Sẵn sàng)</span>
                </label>
                <label className="composer-quick-config-check">
                  <input
                    type="checkbox"
                    checked={quickBarConfig.showBellToggle}
                    onChange={(e) =>
                      saveQuickBarConfig((prev) => ({ ...prev, showBellToggle: e.target.checked }))
                    }
                  />
                  <span>Hiện nút chuông thông báo</span>
                </label>
                <label className="composer-quick-config-check">
                  <input
                    type="checkbox"
                    checked={quickBarConfig.showVoiceButton !== false}
                    onChange={(e) =>
                      saveQuickBarConfig((prev) => ({ ...prev, showVoiceButton: e.target.checked }))
                    }
                  />
                  <span>Hiện nút giọng nói (Voice)</span>
                </label>
                <label className="composer-quick-config-check">
                  <input
                    type="checkbox"
                    checked={Boolean(quickBarConfig.enablePromptPredict)}
                    onChange={(e) =>
                      saveQuickBarConfig((prev) => ({ ...prev, enablePromptPredict: e.target.checked }))
                    }
                  />
                  <span>Bật phỏng đoán &amp; đề xuất prompt (Tab)</span>
                </label>
                {quickBarConfig.quickReplies.map((qr) => (
                  <div key={qr.id} className="composer-quick-config-row">
                    <input
                      type="checkbox"
                      checked={qr.enabled}
                      onChange={(e) =>
                        saveQuickBarConfig((prev) => ({
                          ...prev,
                          quickReplies: prev.quickReplies.map((item) =>
                            item.id === qr.id ? { ...item, enabled: e.target.checked } : item
                          ),
                        }))
                      }
                    />
                    <input
                      className="input"
                      style={{ height: 24, fontSize: 11, flex: 1, minWidth: 0 }}
                      value={qr.label}
                      placeholder="Tên nút"
                      onChange={(e) =>
                        saveQuickBarConfig((prev) => ({
                          ...prev,
                          quickReplies: prev.quickReplies.map((item) =>
                            item.id === qr.id ? { ...item, label: e.target.value } : item
                          ),
                        }))
                      }
                    />
                    <input
                      className="input"
                      style={{ height: 24, fontSize: 11, width: 64, fontFamily: 'var(--font-mono)' }}
                      value={formatRawForInput(qr.raw)}
                      placeholder="y\\r"
                      title="Chuỗi gửi (\r là Enter)"
                      onChange={(e) =>
                        saveQuickBarConfig((prev) => ({
                          ...prev,
                          quickReplies: prev.quickReplies.map((item) =>
                            item.id === qr.id ? { ...item, raw: parseRawFromInput(e.target.value) } : item
                          ),
                        }))
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      style={{ height: 24, width: 24, padding: 0 }}
                      title="Xóa nút"
                      onClick={() =>
                        saveQuickBarConfig((prev) => ({
                          ...prev,
                          quickReplies: prev.quickReplies.filter((item) => item.id !== qr.id),
                        }))
                      }
                    >
                      <TrashIcon size={11} />
                    </button>
                  </div>
                ))}
              </div>

              <div className="composer-quick-config-sec">
                <div className="composer-quick-config-sec-title">
                  <span>Chip mẫu Prompt ghim</span>
                  <button
                    type="button"
                    className="composer-chip"
                    onClick={() =>
                      savePinnedPrompts((prev) => [
                        ...prev,
                        { id: `pin-${Date.now()}`, title: 'Mẫu mới', content: 'Nội dung prompt...' },
                      ])
                    }
                  >
                    + Thêm chip
                  </button>
                </div>
                {pinnedPrompts.map((pin) => (
                  <div key={pin.id} className="composer-quick-config-row">
                    <input
                      type="checkbox"
                      checked={pin.enabled !== false}
                      onChange={(e) =>
                        savePinnedPrompts((prev) =>
                          prev.map((p) => (p.id === pin.id ? { ...p, enabled: e.target.checked } : p))
                        )
                      }
                    />
                    <input
                      className="input"
                      style={{ height: 24, fontSize: 11, width: 86 }}
                      value={pin.title}
                      placeholder="Tên chip"
                      onChange={(e) =>
                        savePinnedPrompts((prev) =>
                          prev.map((p) => (p.id === pin.id ? { ...p, title: e.target.value } : p))
                        )
                      }
                    />
                    <input
                      className="input"
                      style={{ height: 24, fontSize: 11, flex: 1, minWidth: 0 }}
                      value={pin.content}
                      placeholder="Nội dung chèn vào prompt"
                      onChange={(e) =>
                        savePinnedPrompts((prev) =>
                          prev.map((p) => (p.id === pin.id ? { ...p, content: e.target.value } : p))
                        )
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      style={{ height: 24, width: 24, padding: 0 }}
                      title="Xóa chip"
                      onClick={() =>
                        savePinnedPrompts((prev) => prev.filter((p) => p.id !== pin.id))
                      }
                    >
                      <TrashIcon size={11} />
                    </button>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  onClick={() => {
                    saveQuickBarConfig(() => DEFAULT_QUICK_BAR_CONFIG);
                    savePinnedPrompts(() => DEFAULT_PINNED_PROMPTS);
                  }}
                >
                  Khôi phục mặc định
                </button>
                <button type="button" className="btn btn-primary btn-icon-mini" onClick={() => setShowQuickBarConfig(false)}>
                  Xong
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className={`composer-shell ${isStacked ? 'is-stacked' : ''} ${isAiStreaming ? 'is-streaming' : ''}`}>
        <div className="composer-left-group" ref={toolsMenuRef}>
          <button
            type="button"
            className={`composer-plus-btn ${showToolsMenu ? 'active' : ''}`}
            title="Thêm công cụ (@File, Chọn ảnh, Hoàn tác, Timeline, Handoff)"
            onClick={() => {
              setShowSnippets(false);
              setShowToolsMenu((v) => !v);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 5v14" />
              <path d="M5 12h14" />
            </svg>
          </button>

          {showToolsMenu && (
            <div className="composer-tools-menu">
              <button
                type="button"
                className="composer-tools-item"
                onClick={() => {
                  setShowToolsMenu(false);
                  setShowSnippets(false);
                  setFileQuery(null);
                  setShowFilePicker((v) => !v);
                }}
              >
                <span className="composer-tools-item-left">
                  <FileTextIcon size={13} />
                  <span>@File &amp; Thư mục</span>
                </span>
              </button>
              <button
                type="button"
                className="composer-tools-item"
                disabled={uploading}
                onClick={() => {
                  setShowToolsMenu(false);
                  fileInputRef.current?.click();
                }}
              >
                <span className="composer-tools-item-left">
                  <ImageIcon size={13} />
                  <span>{uploading ? 'Đang tải tệp...' : 'Đính kèm file / ảnh'}</span>
                </span>
              </button>
              <button
                type="button"
                className="composer-tools-item"
                disabled={disabled}
                onClick={async () => {
                  setShowToolsMenu(false);
                  const latest = await api.getCheckpoints(sessionId).catch(() => checkpointStatus);
                  setCheckpointStatus(latest);
                  onRequestUndo(latest);
                }}
              >
                <span className="composer-tools-item-left">
                  <UndoIcon size={13} />
                  <span>Hoàn tác</span>
                </span>
                {checkpointStatus && checkpointStatus.count > 0 && (
                  <span className="badge" style={{ fontSize: 10.5, padding: '1px 6px' }}>{checkpointStatus.count}</span>
                )}
              </button>
              <button
                type="button"
                className="composer-tools-item"
                disabled={disabled || promptHistory.length === 0}
                onClick={() => {
                  setShowToolsMenu(false);
                  setShowHistoryPopover((v) => !v);
                }}
              >
                <span className="composer-tools-item-left">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                    <path d="M12 7v5l4 2" />
                  </svg>
                  <span>Lịch sử Prompt</span>
                </span>
                {promptHistory.length > 0 && (
                  <span className="badge" style={{ fontSize: 10.5, padding: '1px 6px' }}>{promptHistory.length}</span>
                )}
              </button>
              <div
                className="composer-tools-item"
                style={{ cursor: 'default', justifyContent: 'space-between' }}
                onClick={(e) => e.stopPropagation()}
              >
                <span className="composer-tools-item-left">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                    <line x1="12" x2="12" y1="19" y2="22" />
                  </svg>
                  <span>Voice (VI / EN)</span>
                </span>
                <div style={{ display: 'inline-flex', gap: 3 }}>
                  {(['vi', 'en'] as const).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      className={`composer-chip ${voiceLang === lang ? 'active' : ''}`}
                      style={{ height: 20, padding: '0 6px', fontSize: 10 }}
                      onClick={() => {
                        setVoiceLang(lang);
                        try {
                          localStorage.setItem(VOICE_LANG_KEY, lang);
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      {lang.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              {onOpenTimeline && (
                <button
                  type="button"
                  className="composer-tools-item"
                  disabled={disabled}
                  onClick={() => {
                    setShowToolsMenu(false);
                    onOpenTimeline();
                  }}
                >
                  <span className="composer-tools-item-left">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <polyline points="12 6 12 12 16 14" />
                    </svg>
                    <span>Timeline</span>
                  </span>
                </button>
              )}
              <button
                type="button"
                className="composer-tools-item"
                disabled={disabled}
                onClick={() => {
                  setShowToolsMenu(false);
                  setShowFilePicker(false);
                  setPopoverTab('git');
                  setShowSnippets(true);
                  window.setTimeout(() => {
                    gitShellInputRef.current?.focus();
                    gitShellInputRef.current?.select();
                  }, 40);
                }}
              >
                <span className="composer-tools-item-left">
                  <PlayIcon size={13} />
                  <span>Terminal nhanh (0 token)</span>
                </span>
              </button>
              <button
                type="button"
                className="composer-tools-item"
                disabled={disabled}
                onClick={() => {
                  setShowToolsMenu(false);
                  onOpenSharedContext();
                }}
              >
                <span className="composer-tools-item-left">
                  <FolderIcon size={13} />
                  <span>Handoff &amp; Rules</span>
                </span>
              </button>
            </div>
          )}

          <button
            type="button"
            className="btn btn-icon-mini"
            style={{ borderRadius: 9999, height: 30, padding: '0 10px' }}
            title="Chọn mẫu lệnh hoặc Slash command"
            onClick={() => {
              setShowToolsMenu(false);
              setShowFilePicker(false);
              setShowSnippets((v) => !v);
            }}
          >
            <SparklesIcon size={12} />
            <span>Mẫu</span>
          </button>

          {sending && <span className="badge muted" role="status">Đang chờ gửi Enter…</span>}
          {quickNotice && <span className="badge warn" role="alert">{quickNotice}</span>}
          {localNotice && (
            <span className="badge ok" style={{ fontSize: 11 }}>
              {localNotice}
            </span>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              const selected = e.target.files ? Array.from(e.target.files) : [];
              if (selected.length > 0) void handleAttachmentFiles(selected);
              e.target.value = '';
            }}
          />
          {showHistoryPopover && promptHistory.length > 0 && (
            <div
              ref={historyMenuRef}
              className="composer-config-popover"
              style={{ left: 0, right: 'auto', minWidth: 320, maxHeight: 240, overflowY: 'auto' }}
            >
              <div className="popover-group-label" style={{ padding: '2px 4px 4px' }}>Lịch sử Prompt</div>
              {promptHistory.slice(0, 15).map((item, i) => (
                <button
                  key={`${i}-${item.slice(0, 16)}`}
                  type="button"
                  className="popover-item"
                  onClick={() => {
                    setText(item);
                    setShowHistoryPopover(false);
                    textareaRef.current?.focus();
                  }}
                >
                  <span style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%', display: 'block' }}>
                    {item}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="composer-textarea-wrap">
          {quickBarConfig.enablePromptPredict && predictSuggestion && (
            <div ref={ghostMirrorRef} className="composer-predict-mirror" aria-hidden="true">
              <span className="composer-predict-mirror-prefix">{text}</span>
              <span className="composer-predict-mirror-ghost">{computeGhostTail(text, predictSuggestion)}</span>
              <span className="composer-predict-ghost-hint">Tab</span>
            </div>
          )}
          <textarea
            ref={textareaRef}
            className="composer-textarea"
            rows={1}
            disabled={disconnected}
            readOnly={sending}
            value={text}
            placeholder="Nhập prompt (Enter gửi · Shift+Enter xuống dòng)..."
            onScroll={(e) => {
              if (ghostMirrorRef.current) {
                ghostMirrorRef.current.scrollTop = e.currentTarget.scrollTop;
              }
            }}
            onChange={(e) => {
              setText(e.target.value);
              if (!(e.nativeEvent as InputEvent).isComposing) {
                detectMentions(e.target.value, e.target.selectionStart);
              }
            }}
            onCompositionEnd={(e) => {
              detectMentions(e.currentTarget.value, e.currentTarget.selectionStart);
            }}
            onPaste={(e) => {
              const items = e.clipboardData?.items;
              if (!items) return;
              for (const item of items) {
                if (item.type.startsWith('image/')) {
                  e.preventDefault();
                  const file = item.getAsFile();
                  if (file) handleImageFile(file);
                  return;
                }
              }
            }}
            onKeyDown={(e) => {
              if (slashResults.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex((prev) => (prev < slashResults.length - 1 ? prev + 1 : 0));
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex((prev) => (prev > 0 ? prev - 1 : slashResults.length - 1));
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey)) {
                  e.preventDefault();
                  insertSlashCommand(slashResults[slashIndex].cmd);
                  return;
                }
                if (e.key === 'Escape') {
                  setSlashQuery(null);
                  return;
                }
              }
              if (fileResults.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setFileIndex((prev) => (prev < fileResults.length - 1 ? prev + 1 : 0));
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setFileIndex((prev) => (prev > 0 ? prev - 1 : fileResults.length - 1));
                  return;
                }
                if (e.key === 'Tab') {
                  e.preventDefault();
                  const picked = fileResults[fileIndex];
                  if (picked) {
                    insertFileMention(picked.path, picked.kind === 'dir');
                  }
                  return;
                }
                if (e.key === 'Enter' && !e.ctrlKey) {
                  e.preventDefault();
                  const picked = fileResults[fileIndex];
                  if (picked) {
                    insertFileMention(picked.path, false);
                  }
                  return;
                }
                if (e.key === 'Escape') {
                  setFileQuery(null);
                  return;
                }
              }
              if (quickBarConfig.enablePromptPredict && predictSuggestion && !(e.nativeEvent as KeyboardEvent).isComposing) {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  const merged = mergePredictedText(text, predictSuggestion);
                  setText(merged);
                  setPredictSuggestion('');
                  window.requestAnimationFrame(() => {
                    const el = textareaRef.current;
                    if (el) {
                      el.selectionStart = merged.length;
                      el.selectionEnd = merged.length;
                    }
                  });
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setPredictSuggestion('');
                  return;
                }
              }
              if (e.key === 'ArrowUp' && !fileQuery && !slashQuery && promptHistory.length > 0) {
                const atStart = e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0;
                if (!text.trim() || historyIdx >= 0 || atStart) {
                  e.preventDefault();
                  if (historyIdx === -1) historyDraftRef.current = text;
                  const nextIdx = Math.min(promptHistory.length - 1, historyIdx + 1);
                  setHistoryIdx(nextIdx);
                  setText(promptHistory[nextIdx] ?? '');
                  return;
                }
              }
              if (e.key === 'ArrowDown' && !fileQuery && !slashQuery && historyIdx >= 0) {
                e.preventDefault();
                const nextIdx = historyIdx - 1;
                if (nextIdx < 0) {
                  setHistoryIdx(-1);
                  setText(historyDraftRef.current);
                } else {
                  setHistoryIdx(nextIdx);
                  setText(promptHistory[nextIdx] ?? '');
                }
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSend();
              }
            }}
          />
        </div>

        <div className="composer-right-group">
          {isAiStreaming && onSendRawToTerminal && (
            <button
              type="button"
              className="composer-stop-btn"
              title="Dừng lệnh đang chạy (Ctrl+C)"
              aria-label="Dừng lệnh đang chạy"
              onClick={() => onSendRawToTerminal('\x03')}
            >
              <SquareIcon size={11} />
            </button>
          )}

          {sessionConfigContent && (
            <div className="composer-config-wrap" ref={configMenuRef}>
              <button
                type="button"
                className={`composer-config-btn ${showSessionConfig ? 'active' : ''}`}
                title="Chọn CLI, Model & Quyền cho phiên đang chạy"
                onClick={() => setShowSessionConfig((v) => !v)}
              >
                <CpuIcon size={12} />
                <span>{sessionConfigLabel || cli}</span>
              </button>
              {showSessionConfig && (
                <div className="composer-config-popover" onClick={(e) => e.stopPropagation()}>
                  {sessionConfigContent}
                </div>
              )}
            </div>
          )}

          {quickBarConfig.showVoiceButton !== false && (
            <button
              type="button"
              className={`composer-icon-pill ${isListening ? 'voice-active' : ''}`}
              disabled={disabled}
              title={isListening ? 'Đang nghe giọng nói... (Bấm để dừng)' : 'Nhập prompt bằng giọng nói (Voice)'}
              aria-label={isListening ? 'Dừng nhận diện giọng nói' : 'Bật nhận diện giọng nói'}
              onClick={toggleVoiceRecognition}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" x2="12" y1="19" y2="22" />
              </svg>
            </button>
          )}

          <button
            type="button"
            className={`composer-icon-pill ${isWide ? 'active' : ''}`}
            title={isWide ? 'Thu gọn ô chat về giữa màn hình (820px)' : 'Bung rộng toàn màn hình (hoặc tự bung khi >= 4 dòng)'}
            aria-label={isWide ? 'Thu gọn ô chat' : 'Bung rộng ô chat'}
            onClick={() => setWideMode((cur) => (isWide ? 'compact' : cur === 'compact' ? 'wide' : 'wide'))}
          >
            {isWide ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>

          {(text.trim().length > 0 || images.length > 0) && (
            <>
              {isAiStreaming && (
                <button
                  type="button"
                  className="composer-queue-add-btn"
                  disabled={disabled}
                  onClick={handleQueueCurrent}
                  title="Thêm vào hàng đợi — tự động gửi khi AI chạy xong"
                >
                  + Hàng đợi
                </button>
              )}
              <button
                type="button"
                className="composer-send-circle"
                disabled={disabled}
                onClick={() => {
                  handleSend();
                  setWideMode('auto');
                }}
                title="Gửi vào terminal (Enter hoặc Ctrl+Enter)"
                aria-label="Gửi tin nhắn"
              >
                <SendIcon size={15} />
              </button>
            </>
          )}
        </div>
      </div>
      {(sendNotice || checkpointFailed || skipCheckpoint) && (
        <div className="composer-send-feedback">
          {sendNotice && (
            <span
              className="badge warn"
              role="status"
              title={typeof sendNotice === 'string' ? undefined : sendNotice.detail}
              tabIndex={typeof sendNotice === 'string' ? undefined : 0}
            >
              {typeof sendNotice === 'string' ? sendNotice : sendNotice.text}
            </span>
          )}
          {checkpointFailed && !skipCheckpoint && (
            <button
              type="button"
              className="btn btn-icon-mini"
              title="Các prompt sau không tạo mốc nữa, nên /undo không quay lại được trước những prompt đó"
              onClick={() => {
                setSkipCheckpoint(true);
                setCheckpointFailed(false);
                setSendNotice('Đã tắt lưu mốc.');
              }}
            >
              Tắt lưu mốc
            </button>
          )}
          {skipCheckpoint && (
            <button
              type="button"
              className="btn btn-icon-mini"
              title="Prompt đang gửi mà không lưu checkpoint. Bấm để bật lại"
              onClick={() => {
                setSkipCheckpoint(false);
                setSendNotice('');
              }}
            >
              Không lưu mốc · Bật lại
            </button>
          )}
        </div>
      )}
    </div>
  );
}
