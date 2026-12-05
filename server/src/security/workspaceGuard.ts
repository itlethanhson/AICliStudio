import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function normalizeWinPath(p: string): string {
  let clean = p.replace(/^\\\\\?\\/, '');
  clean = path.resolve(clean);
  return clean;
}

function getDefaultDenylist(): string[] {
  const dirs = [
    process.env.SystemRoot,
    process.env.windir,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramData,
    path.join(os.homedir(), '.ssh'),
    path.join(os.homedir(), '.gnupg'),
    path.join(os.homedir(), '.aws'),
    path.join(os.homedir(), '.codex'),
    path.join(os.homedir(), '.claude'),
    path.join(os.homedir(), '.gemini'),
  ].filter((d): d is string => Boolean(d));
  return dirs.map((d) => normalizeWinPath(d).toLowerCase());
}

export function hasUnsafeWindowsSyntax(rawPath: string): string | null {
  if (!rawPath || typeof rawPath !== 'string') return 'EMPTY_PATH';
  if (rawPath.includes('\0')) return 'NULL_BYTE';
  if (rawPath.startsWith('\\\\') && !rawPath.startsWith('\\\\?\\')) return 'UNC_PATH_BLOCKED';

  // Check Alternate Data Streams (ignore drive letter colon like C:\)
  const withoutDrive = rawPath.replace(/^[a-zA-Z]:/, '');
  if (withoutDrive.includes(':')) return 'ALTERNATE_DATA_STREAM_BLOCKED';

  const segments = withoutDrive.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (RESERVED_WIN_NAMES.test(seg)) return 'RESERVED_DEVICE_NAME';
    if (seg !== '.' && seg !== '..' && (seg.endsWith(' ') || seg.endsWith('.'))) {
      return 'TRAILING_DOT_OR_SPACE';
    }
  }
  return null;
}

export function isPathContained(rootReal: string, targetReal: string): boolean {
  const normRoot = normalizeWinPath(rootReal).toLowerCase();
  const normTarget = normalizeWinPath(targetReal).toLowerCase();
  const rel = path.relative(normRoot, normTarget);
  if (rel === '') return true;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

export class WorkspaceGuard {
  private readonly allowedRoots: string[];
  private readonly denylist: string[];

  constructor(allowedRoots: string[] = []) {
    this.allowedRoots = allowedRoots.map((r) => normalizeWinPath(fs.realpathSync.native(r)));
    this.denylist = getDefaultDenylist();
  }

  validateWorkspaceRoot(candidatePath: string): { ok: true; realPath: string } | { ok: false; reason: string } {
    const syntaxErr = hasUnsafeWindowsSyntax(candidatePath);
    if (syntaxErr) return { ok: false, reason: syntaxErr };

    let resolved: string;
    try {
      resolved = normalizeWinPath(candidatePath);
    } catch {
      return { ok: false, reason: 'INVALID_PATH' };
    }

    if (!fs.existsSync(resolved)) return { ok: false, reason: 'PATH_NOT_FOUND' };

    let realPath: string;
    try {
      realPath = normalizeWinPath(fs.realpathSync.native(resolved));
    } catch {
      return { ok: false, reason: 'REALPATH_FAILED' };
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(realPath);
    } catch {
      return { ok: false, reason: 'STAT_FAILED' };
    }
    if (!stat.isDirectory()) return { ok: false, reason: 'NOT_A_DIRECTORY' };

    // Reject drive root (e.g. C:\ or D:\)
    const parsed = path.parse(realPath);
    if (realPath.toLowerCase() === parsed.root.toLowerCase()) {
      return { ok: false, reason: 'DRIVE_ROOT_DENIED' };
    }

    const lower = realPath.toLowerCase();
    for (const denied of this.denylist) {
      if (lower === denied || isPathContained(denied, realPath)) {
        return { ok: false, reason: 'DENYLISTED_DIRECTORY' };
      }
    }

    if (this.allowedRoots.length > 0) {
      const inAllowed = this.allowedRoots.some((root) => isPathContained(root, realPath));
      if (!inAllowed) return { ok: false, reason: 'OUTSIDE_ALLOWED_ROOTS' };
    }

    return { ok: true, realPath };
  }

  resolveInsideWorkspace(workspaceRealRoot: string, targetPath: string): { ok: true; realPath: string } | { ok: false; reason: string } {
    const syntaxErr = hasUnsafeWindowsSyntax(targetPath);
    if (syntaxErr) return { ok: false, reason: syntaxErr };

    const joined = path.isAbsolute(targetPath)
      ? normalizeWinPath(targetPath)
      : normalizeWinPath(path.join(workspaceRealRoot, targetPath));

    let realTarget: string;
    try {
      realTarget = normalizeWinPath(fs.realpathSync.native(joined));
    } catch {
      return { ok: false, reason: 'PATH_NOT_FOUND' };
    }

    if (!isPathContained(workspaceRealRoot, realTarget)) {
      return { ok: false, reason: 'PATH_OUTSIDE_WORKSPACE' };
    }
    return { ok: true, realPath: realTarget };
  }
}
