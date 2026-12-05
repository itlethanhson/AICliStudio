import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_DATA_DIR } from '../../server/src/config/config.js';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import { createCheckpoint, getCheckpointStatus, undoCheckpoint } from '../../server/src/services/shadowGitService.js';

describe('ShadowGitService (/undo)', () => {
  let tmpDir: string;
  let realWs: string;
  let guard: WorkspaceGuard;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-shadow-'));
    realWs = fs.realpathSync.native(tmpDir);
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 1;\n', 'utf8');
    guard = new WorkspaceGuard([realWs]);
  });

  afterAll(() => {
    const hash = crypto.createHash('sha256').update(realWs.toLowerCase()).digest('hex').slice(0, 16);
    fs.rmSync(path.join(APP_DATA_DIR, 'checkpoints', hash), { recursive: true, force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates shadow checkpoints outside workspace and restores working tree on undo', async () => {
    const c1 = await createCheckpoint(realWs, guard, 'Before turn 1');
    expect(c1.created).toBe(true);
    expect(c1.status.count).toBe(1);
    expect(fs.existsSync(path.join(realWs, '.git'))).toBe(false);

    // Simulate AI editing app.ts and creating temp.ts
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(realWs, 'temp.ts'), 'export const x = 1;\n', 'utf8');

    const stDirty = await getCheckpointStatus(realWs, guard);
    expect(stDirty.dirty).toBe(true);

    const undo1 = await undoCheckpoint(realWs, guard);
    expect(undo1.restored).toBe(true);
    expect(undo1.mode).toBe('working-tree');
    expect(fs.readFileSync(path.join(realWs, 'app.ts'), 'utf8')).toBe('const v = 1;\n');
    expect(fs.existsSync(path.join(realWs, 'temp.ts'))).toBe(false);
  });

  it('steps back to previous commit when working tree is clean and >= 2 checkpoints exist', async () => {
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 3;\n', 'utf8');
    const c2 = await createCheckpoint(realWs, guard, 'Turn 2');
    expect(c2.created).toBe(true);
    expect(c2.status.count).toBe(2);

    const undo2 = await undoCheckpoint(realWs, guard);
    expect(undo2.restored).toBe(true);
    expect(undo2.mode).toBe('previous-commit');
    expect(fs.readFileSync(path.join(realWs, 'app.ts'), 'utf8')).toBe('const v = 1;\n');
  });
});
