import fs from 'node:fs/promises';
import path from 'node:path';
import { formatBytesShort, formatDateMinute } from './cliSettingsService.js';
import { claudeConfigDir } from './claudeUsageService.js';

export interface ClaudeConversationItem {
  id: string;
  title: string;
  size: string;
  modified: string;
}

const CHUNK_BYTES = 128 * 1024;
const MAX_DIR_NAME = 200;
const SESSION_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i;

const cache = new Map<string, { mtimeMs: number; size: number; title: string | null }>();

/** Claude Code names a project folder after its path, and adds a hash when the name is too long. */
export async function findProjectDir(workspace: string): Promise<string | null> {
  const root = path.join(claudeConfigDir(), 'projects');
  const name = workspace.replace(/[^a-zA-Z0-9]/g, '-');
  if (name.length <= MAX_DIR_NAME) return path.join(root, name);
  const prefix = `${name.slice(0, MAX_DIR_NAME)}-`.toLowerCase();
  const match = (await readdirOrEmpty(root)).find((dir) => dir.toLowerCase().startsWith(prefix));
  return match ? path.join(root, match) : null;
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

function parseRows(text: string): any[] {
  const rows: any[] = [];
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') rows.push(row);
    } catch {
      // Lines cut at a chunk edge, or half written while Claude is running.
    }
  }
  return rows;
}

function promptText(row: any): string {
  if (row.type !== 'user' || row.isMeta || row.isSidechain) return '';
  const content = row.message?.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.find((part) => part?.type === 'text' && !String(part.text).startsWith('<'))?.text ?? ''
        : '';
  // Slash commands and injected context are stored as XML-like tags, not as something the user wrote.
  return text.startsWith('<') ? '' : text.replace(/\s+/g, ' ').trim();
}

/** Returns null for files Claude's own /resume list would not offer: empty chats and `claude -p` runs. */
async function readTitle(file: string, size: number): Promise<string | null> {
  const handle = await fs.open(file, 'r');
  try {
    const read = async (start: number) => {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(CHUNK_BYTES), 0, CHUNK_BYTES, start);
      return parseRows(buffer.toString('utf8', 0, bytesRead));
    };
    const head = await read(0);
    if (head.some((row) => String(row.entrypoint ?? '').startsWith('sdk'))) return null;
    // Claude keeps writing the title again near the end, so the middle of a long chat can be skipped.
    const rows = size > CHUNK_BYTES ? [...head, ...(await read(Math.max(CHUNK_BYTES, size - CHUNK_BYTES)))] : head;
    const last = (type: string, key: string) =>
      rows.filter((row) => row.type === type && typeof row[key] === 'string' && row[key].trim()).pop()?.[key].trim();
    const title = last('custom-title', 'customTitle') || last('ai-title', 'aiTitle');
    if (title) return title;
    const prompt = rows.map(promptText).find(Boolean);
    if (prompt) return prompt.length > 80 ? `${prompt.slice(0, 80)}…` : prompt;
    // A first message bigger than one chunk (a pasted image) cannot be parsed, but the chat is real.
    return size > CHUNK_BYTES ? '' : null;
  } finally {
    await handle.close();
  }
}

/** Saved Claude Code chats of one workspace, newest first. `claude --resume` only finds chats of its own folder. */
export async function listClaudeConversations(workspace: string): Promise<ClaudeConversationItem[]> {
  const dir = await findProjectDir(workspace);
  if (!dir) return [];
  const found: Array<ClaudeConversationItem & { mtimeMs: number }> = [];
  for (const name of await readdirOrEmpty(dir)) {
    const id = name.match(SESSION_FILE)?.[1];
    if (!id) continue;
    const file = path.join(dir, name);
    try {
      const { mtimeMs, mtime, size } = await fs.stat(file);
      let entry = cache.get(file);
      if (!entry || entry.mtimeMs !== mtimeMs || entry.size !== size) {
        entry = { mtimeMs, size, title: await readTitle(file, size) };
        cache.set(file, entry);
      }
      if (entry.title === null) continue;
      found.push({
        id,
        title: entry.title || id.slice(0, 8),
        size: formatBytesShort(size),
        modified: formatDateMinute(mtime),
        mtimeMs,
      });
    } catch {
      // Deleted or locked meanwhile; the other chats are still worth listing.
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).map(({ mtimeMs: _mtimeMs, ...item }) => item);
}
