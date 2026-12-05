import fs from 'node:fs';
import path from 'node:path';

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

export function searchWorkspaceFiles(workspaceRoot: string, query: string, limit = 25): string[] {
  const q = query.trim().toLowerCase();
  const results: string[] = [];
  const stack: string[] = [workspaceRoot];
  let scanned = 0;
  const maxScan = 2500;

  while (stack.length > 0 && scanned < maxScan && results.length < limit * 3) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (scanned >= maxScan) break;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          stack.push(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        scanned++;
        const full = path.join(dir, entry.name);
        const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
        if (!q || rel.toLowerCase().includes(q)) {
          results.push(rel);
        }
      }
    }
  }

  return results
    .sort((a, b) => {
      const aBase = path.basename(a).toLowerCase();
      const bBase = path.basename(b).toLowerCase();
      const aStarts = q && aBase.startsWith(q) ? 0 : 1;
      const bStarts = q && bBase.startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.length - b.length;
    })
    .slice(0, limit);
}
