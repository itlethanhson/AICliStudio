import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkspaceGuard, hasUnsafeWindowsSyntax, isPathContained } from '../../server/src/security/workspaceGuard.js';

describe('WorkspaceGuard (Windows security)', () => {
  let tmpBase: string;
  let workspaceDir: string;
  let outsideDir: string;
  let guard: WorkspaceGuard;

  beforeAll(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-guard-'));
    workspaceDir = path.join(tmpBase, 'My Workspace Có Dấu');
    outsideDir = path.join(tmpBase, 'OutsideSecret');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, 'sub'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'sub', 'ok.txt'), 'ok', 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8');
    guard = new WorkspaceGuard([tmpBase]);
  });

  afterAll(() => {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  it('accepts valid workspace with spaces and Unicode', () => {
    const res = guard.validateWorkspaceRoot(workspaceDir);
    expect(res.ok).toBe(true);
  });

  it('rejects drive root and Windows system directories', () => {
    expect(guard.validateWorkspaceRoot('C:\\').ok).toBe(false);
    expect(guard.validateWorkspaceRoot(process.env.SystemRoot || 'C:\\Windows').ok).toBe(false);
  });

  it('rejects UNC, ADS, reserved device names, and trailing dot/space', () => {
    expect(hasUnsafeWindowsSyntax('\\\\server\\share\\dir')).toBe('UNC_PATH_BLOCKED');
    expect(hasUnsafeWindowsSyntax('C:\\test\\file.txt:hidden')).toBe('ALTERNATE_DATA_STREAM_BLOCKED');
    expect(hasUnsafeWindowsSyntax('C:\\test\\CON')).toBe('RESERVED_DEVICE_NAME');
    expect(hasUnsafeWindowsSyntax('C:\\test\\NUL.txt')).toBe('RESERVED_DEVICE_NAME');
    expect(hasUnsafeWindowsSyntax('C:\\test\\folder.')).toBe('TRAILING_DOT_OR_SPACE');
    expect(hasUnsafeWindowsSyntax('C:\\test\\folder ')).toBe('TRAILING_DOT_OR_SPACE');
  });

  it('prevents startsWith prefix bypass and traversal outside workspace', () => {
    expect(isPathContained('C:\\proj', 'C:\\proj2\\file.txt')).toBe(false);
    expect(isPathContained('C:\\Proj', 'c:\\proj\\sub')).toBe(true);

    const realWs = fs.realpathSync.native(workspaceDir);
    expect(guard.resolveInsideWorkspace(realWs, 'sub/ok.txt').ok).toBe(true);
    expect(guard.resolveInsideWorkspace(realWs, '../OutsideSecret/secret.txt').ok).toBe(false);
  });

  it('blocks directory junction pointing outside workspace', () => {
    const realWs = fs.realpathSync.native(workspaceDir);
    const junctionPath = path.join(realWs, 'escape-junction');
    try {
      fs.symlinkSync(outsideDir, junctionPath, 'junction');
    } catch {
      return; // Skip if OS policy disallows junction creation
    }
    const res = guard.resolveInsideWorkspace(realWs, 'escape-junction/secret.txt');
    expect(res.ok).toBe(false);
  });
});
