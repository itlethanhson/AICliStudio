import fs from 'node:fs';
import path from 'node:path';
import type { CliTokenTotals, CliModelUsage, CliUsageView } from '@aiclistudio/shared';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UsageEntry extends Omit<CliTokenTotals, 'messages'> {
  id: string;
  ts: number;
  model: string;
}

const fileCache = new Map<string, { mtimeMs: number; size: number; entries: UsageEntry[] }>();

function sumByModel(entries: Iterable<UsageEntry>, since: number): CliModelUsage[] {
  const totals = new Map<string, CliModelUsage>();
  for (const e of entries) {
    if (e.ts < since) continue;
    let t = totals.get(e.model);
    if (!t) {
      t = { model: e.model, messages: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
      totals.set(e.model, t);
    }
    t.messages += 1;
    t.input += e.input;
    t.output += e.output;
    t.cacheWrite += e.cacheWrite;
    t.cacheRead += e.cacheRead;
  }
  return [...totals.values()].sort((a, b) => b.output - a.output);
}

export async function getTokenUsage(
  roots: string[],
  readEntries: (file: string) => Promise<UsageEntry[]>,
  now: number
): Promise<Pick<CliUsageView, 'today' | 'last7Days'>> {
  const weekAgo = now - 7 * DAY_MS;
  const files = (await Promise.all(roots.map(async root => {
    const names = await fs.promises.readdir(root, { recursive: true }).catch(() => [] as string[]);
    return names.filter(name => name.endsWith('.jsonl')).map(name => path.join(root, name));
  }))).flat();
  const merged = new Map<string, UsageEntry>();
  const seen = new Set<string>();

  for (const file of files) {
    try {
      const stat = await fs.promises.stat(file);
      if (stat.mtimeMs < weekAgo) continue;
      seen.add(file);
      let cached = fileCache.get(file);
      if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
        cached = { mtimeMs: stat.mtimeMs, size: stat.size, entries: await readEntries(file) };
        fileCache.set(file, cached);
      }
      // Forked and resumed sessions copy earlier messages, so the same id can appear in several files.
      for (const entry of cached.entries) {
        const other = merged.get(entry.id);
        if (!other || entry.output > other.output) merged.set(entry.id, entry);
      }
    } catch {
      // A session file can disappear while we scan.
    }
  }
  for (const file of fileCache.keys()) {
    if (roots.some(root => file.startsWith(root + path.sep)) && !seen.has(file)) fileCache.delete(file);
  }

  return {
    today: sumByModel(merged.values(), new Date(now).setHours(0, 0, 0, 0)),
    last7Days: sumByModel(merged.values(), weekAgo),
  };
}
