import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_DATA_DIR } from '../config/config.js';

export interface PromptSnippet {
  id: string;
  title: string;
  content: string;
  builtin?: boolean;
}

export interface CustomSlashCommand {
  id: string;
  cli: 'codex' | 'claude' | 'agy' | 'all';
  cmd: string;
  desc: string;
}

const SNIPPETS_FILE = path.join(APP_DATA_DIR, 'snippets.json');
const SNIPPETS_ORDER_FILE = path.join(APP_DATA_DIR, 'snippets_order.json');
const SLASH_COMMANDS_FILE = path.join(APP_DATA_DIR, 'slash_commands.json');
const SLASH_ORDER_FILE = path.join(APP_DATA_DIR, 'slash_order.json');

export const BUILTIN_SNIPPETS: PromptSnippet[] = [
  {
    id: 'builtin-review',
    title: 'Review bảo mật & bug',
    content: 'Hãy rà soát các file liên quan để tìm lỗ hổng bảo mật, edge-case và bug tiềm ẩn. Chỉ rõ file, dòng và đề xuất cách sửa gọn nhất.',
    builtin: true,
  },
  {
    id: 'builtin-explain',
    title: 'Giải thích luồng chạy',
    content: 'Hãy giải thích ngắn gọn luồng chạy từ đầu vào đến đầu ra của chức năng này, nêu rõ các file và hàm chính.',
    builtin: true,
  },
  {
    id: 'builtin-fix',
    title: 'Tìm nguyên nhân & Sửa lỗi',
    content: 'Phân tích nguyên nhân gốc rễ của lỗi sau và sửa trực tiếp vào code, sau đó chạy test để xác nhận:\n',
    builtin: true,
  },
  {
    id: 'builtin-test',
    title: 'Viết Unit Test',
    content: 'Hãy viết unit test đầy đủ cho module/hàm này (bao gồm cả happy path và edge cases) rồi chạy test kiểm chứng.',
    builtin: true,
  },
  {
    id: 'builtin-perf',
    title: 'Tối ưu hiệu năng',
    content: 'Kiểm tra điểm nghẽn hiệu năng và memory trong đoạn code này, đề xuất và áp dụng cải tiến cụ thể.',
    builtin: true,
  },
  {
    id: 'builtin-plan',
    title: 'Lên kế hoạch trước khi sửa',
    content: 'Chưa sửa code vội. Hãy đọc các file liên quan, chỉ rõ nguyên nhân/kiến trúc và lên kế hoạch các bước sửa gọn nhất để tôi duyệt trước.',
    builtin: true,
  },
  {
    id: 'builtin-commit',
    title: 'Tạo Commit chuẩn & kiểm tra diff',
    content: 'Kiểm tra `git status` và `git diff`, tóm tắt thay đổi và đề xuất commit message chuẩn Conventional Commits (feat/fix/chore) trước khi commit.',
    builtin: true,
  },
  {
    id: 'builtin-handoff',
    title: 'Bàn giao ngữ cảnh (Handoff + AGENTS.md)',
    content: 'Tổng hợp việc đã xong, file đã sửa, quyết định kỹ thuật và việc còn lại vào `.agents/context_handoff.md` rồi cập nhật ngắn gọn `AGENTS.md`.',
    builtin: true,
  },
  {
    id: 'builtin-verify',
    title: 'Kiểm chứng Build & Test',
    content: 'Chạy build và toàn bộ test hiện có; nếu có lỗi hãy sửa triệt để rồi báo cáo chính xác kết quả sau lần sửa cuối.',
    builtin: true,
  },
  {
    id: 'builtin-refactor',
    title: 'Tái cấu trúc gọn code',
    content: 'Rà soát module/đoạn code này để bỏ logic trùng lặp, giảm lồng ghép điều kiện nhưng giữ nguyên hành vi cũ, sau đó chạy test xác nhận.',
    builtin: true,
  },
];

function readCustomSnippets(): PromptSnippet[] {
  try {
    if (!fs.existsSync(SNIPPETS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(SNIPPETS_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCustomSnippets(items: PromptSnippet[]): void {
  fs.mkdirSync(APP_DATA_DIR, { recursive: true });
  fs.writeFileSync(SNIPPETS_FILE, JSON.stringify(items, null, 2), 'utf8');
}

function readOrderFile(filePath: string): string[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  fs.mkdirSync(APP_DATA_DIR, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export function listSnippets(): PromptSnippet[] {
  const all = [...BUILTIN_SNIPPETS, ...readCustomSnippets()];
  const order = readOrderFile(SNIPPETS_ORDER_FILE);
  if (order.length === 0) return all;
  const indexMap = new Map(order.map((id, idx) => [id, idx]));
  return [...all].sort((a, b) => {
    const ia = indexMap.get(a.id);
    const ib = indexMap.get(b.id);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return 0;
  });
}

export function reorderSnippets(ids: string[]): void {
  const clean = ids.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 200);
  writeJsonFile(SNIPPETS_ORDER_FILE, clean);
}

export function addCustomSnippet(title: string, content: string): PromptSnippet {
  const cleanTitle = title.trim().slice(0, 80);
  const cleanContent = content.trim().slice(0, 4000);
  if (!cleanTitle || !cleanContent) {
    throw new Error('INVALID_SNIPPET');
  }
  const item: PromptSnippet = {
    id: `custom-${crypto.randomUUID().slice(0, 8)}`,
    title: cleanTitle,
    content: cleanContent,
    builtin: false,
  };
  const custom = readCustomSnippets();
  custom.unshift(item);
  writeCustomSnippets(custom.slice(0, 50));
  return item;
}

export function deleteCustomSnippet(id: string): boolean {
  const custom = readCustomSnippets();
  const next = custom.filter((s) => s.id !== id);
  if (next.length === custom.length) return false;
  writeCustomSnippets(next);
  return true;
}

const VALID_SLASH_CLIS = new Set(['codex', 'claude', 'agy', 'all']);

function readCustomSlashCommands(): CustomSlashCommand[] {
  try {
    if (!fs.existsSync(SLASH_COMMANDS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(SLASH_COMMANDS_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCustomSlashCommands(items: CustomSlashCommand[]): void {
  fs.mkdirSync(APP_DATA_DIR, { recursive: true });
  fs.writeFileSync(SLASH_COMMANDS_FILE, JSON.stringify(items, null, 2), 'utf8');
}

export function listCustomSlashCommands(): CustomSlashCommand[] {
  return readCustomSlashCommands();
}

export function getSlashOrderByCli(): Record<string, string[]> {
  try {
    if (!fs.existsSync(SLASH_ORDER_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(SLASH_ORDER_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string[]>)
      : {};
  } catch {
    return {};
  }
}

export function reorderSlashCommands(cli: string, keys: string[]): void {
  const cleanCli = VALID_SLASH_CLIS.has(cli) ? cli : 'all';
  const current = getSlashOrderByCli();
  current[cleanCli] = keys.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 200);
  writeJsonFile(SLASH_ORDER_FILE, current);
}

export function addCustomSlashCommand(
  cli: string,
  cmd: string,
  desc: string
): CustomSlashCommand {
  const cleanCli = VALID_SLASH_CLIS.has(cli) ? (cli as CustomSlashCommand['cli']) : 'all';
  let cleanCmd = cmd.trim().replace(/\s+/g, '');
  if (cleanCmd && !cleanCmd.startsWith('/')) {
    cleanCmd = `/${cleanCmd}`;
  }
  cleanCmd = cleanCmd.slice(0, 64);
  if (!cleanCmd || cleanCmd === '/') {
    throw new Error('INVALID_SLASH_COMMAND');
  }
  const cleanDesc = desc.trim().slice(0, 160) || 'Slash command tùy chỉnh';
  const item: CustomSlashCommand = {
    id: `slash-${crypto.randomUUID().slice(0, 8)}`,
    cli: cleanCli,
    cmd: cleanCmd,
    desc: cleanDesc,
  };
  const custom = readCustomSlashCommands();
  custom.unshift(item);
  writeCustomSlashCommands(custom.slice(0, 80));
  return item;
}

export function deleteCustomSlashCommand(id: string): boolean {
  const custom = readCustomSlashCommands();
  const next = custom.filter((s) => s.id !== id);
  if (next.length === custom.length) return false;
  writeCustomSlashCommands(next);
  return true;
}
