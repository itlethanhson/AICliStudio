import fs from 'node:fs';
import path from 'node:path';

export interface WorkspaceSearchEntry {
  path: string;
  kind: 'file' | 'dir';
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'vendor',
  '.aiclistudio',
  '.next',
  '.nuxt',
  'coverage',
]);

const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);

const CACHE_TTL_MS = 3000;
const MAX_SCAN_ENTRIES = 20_000;
const workspaceIndexCache = new Map<string, {
  expires: number;
  scan: Promise<WorkspaceSearchEntry[]>;
}>();

function buildWorkspaceIndex(root: string): Promise<WorkspaceSearchEntry[]> {
  const cached = workspaceIndexCache.get(root);
  if (cached && cached.expires > Date.now()) return cached.scan;
  if (workspaceIndexCache.size >= 10) {
    const oldest = workspaceIndexCache.keys().next().value;
    if (oldest) workspaceIndexCache.delete(oldest);
  }
  const entry = { expires: Infinity, scan: scanWorkspace(root) };
  workspaceIndexCache.set(root, entry);
  entry.scan.then(
    () => { entry.expires = Date.now() + CACHE_TTL_MS; },
    () => { if (workspaceIndexCache.get(root) === entry) workspaceIndexCache.delete(root); }
  );
  return entry.scan;
}

async function scanWorkspace(workspaceRoot: string): Promise<WorkspaceSearchEntry[]> {
  const entries: WorkspaceSearchEntry[] = [];
  const queue: string[] = [workspaceRoot];
  let qIdx = 0;

  while (qIdx < queue.length && entries.length < MAX_SCAN_ENTRIES) {
    // Consume batches in queue order so the entry cap remains deterministic.
    const batch = queue.slice(qIdx, qIdx + 8);
    qIdx += batch.length;
    const results = await Promise.all(batch.map(async dir => ({
      dir,
      dirents: await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []),
    })));
    for (const { dir, dirents } of results) {
      appendDirectory(dir, dirents);
    }
  }
  return entries;

  function appendDirectory(dir: string, dirents: fs.Dirent[]) {
    // Sort directories first, then files alphabetically at each level
    dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const entry of dirents) {
      if (entries.length >= MAX_SCAN_ENTRIES) break;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const rel = `${path.relative(workspaceRoot, full).replace(/\\/g, '/')}/`;
        entries.push({ path: rel, kind: 'dir' });
        queue.push(full);
      } else if (entry.isFile()) {
        if (IGNORED_FILES.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
        entries.push({ path: rel, kind: 'file' });
      }
    }
  }
}

export function clearWorkspaceSearchCache(workspaceRoot?: string): void {
  if (workspaceRoot) {
    workspaceIndexCache.delete(workspaceRoot);
  } else {
    workspaceIndexCache.clear();
  }
}

export async function searchWorkspaceEntries(
  workspaceRoot: string,
  query: string,
  options?: { limit?: number; kind?: 'all' | 'file' | 'dir' }
): Promise<WorkspaceSearchEntry[]> {
  const limit = Math.min(200, Math.max(1, options?.limit ?? 80));
  const kindFilter = options?.kind ?? 'all';
  const q = query.trim().toLowerCase().replace(/\\/g, '/');
  const index = await buildWorkspaceIndex(workspaceRoot);

  const matched = index.filter((item) => {
    if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
    if (!q) return true;
    return item.path.toLowerCase().includes(q);
  });

  if (!q) {
    return matched.slice(0, limit);
  }

  return matched
    .sort((a, b) => {
      const aClean = a.path.endsWith('/') ? a.path.slice(0, -1) : a.path;
      const bClean = b.path.endsWith('/') ? b.path.slice(0, -1) : b.path;
      const aBase = path.basename(aClean).toLowerCase();
      const bBase = path.basename(bClean).toLowerCase();

      const aBaseStarts = aBase.startsWith(q) ? 0 : aBase.includes(q) ? 1 : 2;
      const bBaseStarts = bBase.startsWith(q) ? 0 : bBase.includes(q) ? 1 : 2;
      if (aBaseStarts !== bBaseStarts) return aBaseStarts - bBaseStarts;

      const aPathStarts = a.path.toLowerCase().startsWith(q) ? 0 : 1;
      const bPathStarts = b.path.toLowerCase().startsWith(q) ? 0 : 1;
      if (aPathStarts !== bPathStarts) return aPathStarts - bPathStarts;

      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      return a.path.length - b.path.length;
    })
    .slice(0, limit);
}

export async function searchWorkspaceFiles(workspaceRoot: string, query: string, limit = 25): Promise<string[]> {
  return (await searchWorkspaceEntries(workspaceRoot, query, { limit, kind: 'all' })).map((e) => e.path);
}
