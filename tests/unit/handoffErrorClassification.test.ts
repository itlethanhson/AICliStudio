import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import {
  AgyHandoffError,
  classifyAgyHandoffError,
  exportAgyConversationToHandoff,
} from '../../server/src/services/cliSettingsService.js';

describe('fix_khoitao: Agy handoff error classification & context_handoff.md path', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('classifies trajectory not found as AGY_CONVERSATION_NOT_FOUND (404) without raw command leak', () => {
    const err = classifyAgyHandoffError({
      message: 'Command failed: C:\\Users\\foo\\agy.exe --conversation 123 --print ...',
      stderr: 'Error: trajectory not found for id 123',
    });
    expect(err).toBeInstanceOf(AgyHandoffError);
    expect(err.code).toBe('AGY_CONVERSATION_NOT_FOUND');
    expect(err.statusCode).toBe(404);
    expect(err.message).not.toContain('agy.exe');
    expect(err.message).not.toContain('C:\\Users');
  });

  it('classifies timeouts as AGY_HANDOFF_TIMEOUT (504) and other errors as AGY_HANDOFF_FAILED (400)', () => {
    const timeoutErr = classifyAgyHandoffError({ code: 'ETIMEDOUT', killed: true, message: 'timed out' });
    expect(timeoutErr.code).toBe('AGY_HANDOFF_TIMEOUT');
    expect(timeoutErr.statusCode).toBe(504);

    const genericErr = classifyAgyHandoffError(new Error('network connection reset'));
    expect(genericErr.code).toBe('AGY_HANDOFF_FAILED');
    expect(genericErr.statusCode).toBe(400);
  });

  it('writes exported summary to .agents/context_handoff.md and throws AGY_CONVERSATION_NOT_FOUND on stale ID', async () => {
    const raw = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-handoff-'));
    const wsRoot = fs.realpathSync.native(raw);
    tempDirs.push(wsRoot);
    const guard = new WorkspaceGuard([wsRoot]);
    const validId = '11111111-2222-3333-4444-555555555555';

    const okRes = await exportAgyConversationToHandoff(validId, wsRoot, guard, async () => ({
      stdout: '## Summary\n- Ready to continue',
    }));
    expect(okRes.exported).toBe(true);
    const handoffFile = path.join(wsRoot, '.agents', 'context_handoff.md');
    expect(fs.existsSync(handoffFile)).toBe(true);
    expect(fs.readFileSync(handoffFile, 'utf8')).toContain('Ready to continue');

    await expect(
      exportAgyConversationToHandoff(validId, wsRoot, guard, async () => {
        throw Object.assign(new Error('Command failed'), { stderr: 'trajectory not found' });
      })
    ).rejects.toMatchObject({
      code: 'AGY_CONVERSATION_NOT_FOUND',
      statusCode: 404,
    });
  });
});
