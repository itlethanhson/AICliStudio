import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import { getSharedContext, saveAndSyncRules, saveHandoffFile } from '../../server/src/services/sharedContextService.js';

describe('SharedContextService (Rules Sync & Handoff)', () => {
  let tmpDir: string;
  let realWs: string;
  let guard: WorkspaceGuard;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-ctx-'));
    realWs = fs.realpathSync.native(tmpDir);
    guard = new WorkspaceGuard([realWs]);
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('saves .agents/rules.md and syncs AGENTS.md & CLAUDE.md', () => {
    const res = saveAndSyncRules(realWs, guard, '# Rule 1\nUse strict TypeScript.\n', false);
    expect(res.rulesExists).toBe(true);
    expect(['symlink', 'synced']).toContain(res.agentsMd);
    expect(['symlink', 'synced']).toContain(res.claudeMd);
  });

  it('respects custom AGENTS.md unless forceOverwrite is true', () => {
    const ws2 = path.join(realWs, 'sub-custom');
    fs.mkdirSync(ws2, { recursive: true });
    fs.writeFileSync(path.join(ws2, 'AGENTS.md'), '# Custom Agents Rules\n', 'utf8');

    const res1 = saveAndSyncRules(ws2, guard, '# Shared Rules\n', false);
    expect(res1.agentsMd).toBe('custom');
    expect(fs.readFileSync(path.join(ws2, 'AGENTS.md'), 'utf8')).toContain('Custom Agents Rules');

    const res2 = saveAndSyncRules(ws2, guard, '# Shared Rules\n', true);
    expect(res2.agentsMd).toBe('synced');
    expect(fs.readFileSync(path.join(ws2, 'AGENTS.md'), 'utf8')).toContain('Shared Rules');
  });

  it('saves and reads .agents/context_handoff.md', () => {
    const res = saveHandoffFile(realWs, guard, '## Handoff\n- Done step 1\n');
    expect(res.handoffExists).toBe(true);
    expect(res.handoffContent).toContain('Done step 1');
    const fetched = getSharedContext(realWs, guard);
    expect(fetched.handoffExists).toBe(true);
  });
});
