import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';

const execFileAsync = promisify(execFile);
const MAX_FILE_BYTES = 512 * 1024; // 512 KiB
const HIDDEN_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);

export interface WorkspaceTreeEntry {
  name: string;
  relativePath: string;
  kind: 'dir' | 'file';
}

export interface GitChangedFile {
  status: string;
  relativePath: string;
}

export function detectLanguageFromPath(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.json': 'json',
    '.css': 'css',
    '.scss': 'scss',
    '.html': 'html',
    '.md': 'markdown',
    '.php': 'php',
    '.py': 'python',
    '.rs': 'rust',
    '.go': 'go',
    '.sql': 'sql',
    '.toml': 'ini',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.sh': 'shell',
    '.ps1': 'powershell',
  };
  return map[ext] || 'plaintext';
}

export function listWorkspaceTree(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  relDir = ''
): WorkspaceTreeEntry[] {
  const wsCheck = guard.validateWorkspaceRoot(workspaceRoot);
  if (!wsCheck.ok) throw new Error(wsCheck.reason);
  const root = wsCheck.realPath;

  const targetDir = relDir.trim()
    ? (() => {
        const res = guard.resolveInsideWorkspace(root, relDir.trim());
        if (!res.ok) throw new Error(res.reason);
        return res.realPath;
      })()
    : root;

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const list: WorkspaceTreeEntry[] = [];

  for (const e of entries) {
    if (e.isDirectory() && HIDDEN_DIRS.has(e.name)) continue;
    if (!e.isDirectory() && !e.isFile()) continue;
    const full = path.join(targetDir, e.name);
    const rel = path.relative(root, full).replace(/\\/g, '/');
    list.push({
      name: e.name,
      relativePath: rel,
      kind: e.isDirectory() ? 'dir' : 'file',
    });
  }

  return list.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function readWorkspaceFile(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  relPath: string
): { relativePath: string; content: string; language: string } {
  const wsCheck = guard.validateWorkspaceRoot(workspaceRoot);
  if (!wsCheck.ok) throw new Error(wsCheck.reason);
  const root = wsCheck.realPath;

  const fileCheck = guard.resolveInsideWorkspace(root, relPath);
  if (!fileCheck.ok) throw new Error(fileCheck.reason);

  const stat = fs.statSync(fileCheck.realPath);
  if (!stat.isFile()) throw new Error('NOT_A_FILE');
  if (stat.size > MAX_FILE_BYTES) throw new Error('FILE_TOO_LARGE');

  const buf = fs.readFileSync(fileCheck.realPath);
  if (buf.includes(0)) throw new Error('BINARY_FILE_NOT_SUPPORTED');

  const normalizedRel = path.relative(root, fileCheck.realPath).replace(/\\/g, '/');
  return {
    relativePath: normalizedRel,
    content: buf.toString('utf8'),
    language: detectLanguageFromPath(normalizedRel),
  };
}

export function writeWorkspaceFile(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  relPath: string,
  content: string
): { ok: true; relativePath: string } {
  const wsCheck = guard.validateWorkspaceRoot(workspaceRoot);
  if (!wsCheck.ok) throw new Error(wsCheck.reason);
  const root = wsCheck.realPath;

  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new Error('FILE_TOO_LARGE');
  }

  const fileCheck = guard.resolveInsideWorkspace(root, relPath);
  if (!fileCheck.ok) throw new Error(fileCheck.reason);

  fs.writeFileSync(fileCheck.realPath, content, 'utf8');
  return {
    ok: true,
    relativePath: path.relative(root, fileCheck.realPath).replace(/\\/g, '/'),
  };
}

export async function getGitChangedFiles(
  workspaceRoot: string,
  guard: WorkspaceGuard
): Promise<{ isGitRepo: boolean; files: GitChangedFile[] }> {
  const wsCheck = guard.validateWorkspaceRoot(workspaceRoot);
  if (!wsCheck.ok) throw new Error(wsCheck.reason);
  const root = wsCheck.realPath;

  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], {
      cwd: root,
      timeout: 4000,
      windowsHide: true,
    });
    const files: GitChangedFile[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const status = line.slice(0, 2).trim() || 'M';
      let rel = line.slice(3).trim();
      if (rel.includes(' -> ')) rel = rel.split(' -> ').pop()!.trim();
      rel = rel.replace(/^"|"$/g, '').replace(/\\/g, '/');
      files.push({ status, relativePath: rel });
    }
    return { isGitRepo: true, files };
  } catch {
    return { isGitRepo: false, files: [] };
  }
}

export async function getGitFileDiffContent(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  relPath: string
): Promise<{ relativePath: string; original: string; modified: string; language: string }> {
  const wsCheck = guard.validateWorkspaceRoot(workspaceRoot);
  if (!wsCheck.ok) throw new Error(wsCheck.reason);
  const root = wsCheck.realPath;

  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  let original = '';
  try {
    const { stdout } = await execFileAsync('git', ['show', `HEAD:${cleanRel}`], {
      cwd: root,
      timeout: 4000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    original = stdout;
  } catch {
    original = ''; // Newly added / untracked file
  }

  let modified = '';
  try {
    const current = readWorkspaceFile(root, guard, cleanRel);
    modified = current.content;
  } catch {
    modified = ''; // Deleted file
  }

  return {
    relativePath: cleanRel,
    original,
    modified,
    language: detectLanguageFromPath(cleanRel),
  };
}
