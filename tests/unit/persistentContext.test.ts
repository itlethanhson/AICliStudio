import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_DATA_DIR } from '../../server/src/config/config.js';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import {
  deleteHistorySession,
  getHistoryTranscript,
  getProjectContext,
  redactTranscriptSecrets,
  saveProjectContext,
  saveSessionTranscript,
  setHistoryEnabled,
  stripAnsiAndControl,
} from '../../server/src/services/persistentContextService.js';

describe('PersistentContextService (context.md & history/)', () => {
  let tmpDir: string;
  let realWs: string;
  let guard: WorkspaceGuard;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-pctx-'));
    realWs = fs.realpathSync.native(tmpDir);
    guard = new WorkspaceGuard([realWs]);
  });

  afterAll(() => {
    setHistoryEnabled(realWs, guard, true);
    const hash = crypto.createHash('sha256').update(realWs.toLowerCase()).digest('hex').slice(0, 16);
    fs.rmSync(path.join(APP_DATA_DIR, 'history', hash), { recursive: true, force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('strips ANSI codes and redacts secrets from transcripts', () => {
    const clean = stripAnsiAndControl('\x1b[32mHello\x1b[0m\r\nSpin 1\rSpin Done!');
    expect(clean).toBe('Hello\nSpin Done!');

    const redacted = redactTranscriptSecrets('OPENAI_API_KEY=my-secret-value and sk-proj-abcdef1234567890');
    expect(redacted).not.toContain('my-secret-value');
    expect(redacted).not.toContain('abcdef1234567890');
    expect(redacted).toContain('[REDACTED]');
    expect(redacted).toContain('[REDACTED_KEY]');
  });

  it('saves and reads AGENTS.md as project memory', () => {
    const saved = saveProjectContext(realWs, guard, '# Memory\n- Done M1 & M2\n');
    expect(saved.exists).toBe(true);
    expect(saved.content).toContain('Done M1 & M2');
    expect(fs.existsSync(path.join(realWs, 'AGENTS.md'))).toBe(true);
  });

  it('saves clean history transcript, lists it, and deletes it', () => {
    const sid = '11111111-2222-3333-4444-555555555555';
    saveSessionTranscript({
      sessionId: sid,
      cli: 'claude',
      workspaceRoot: realWs,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      exitCode: 0,
      rawText: '\x1b[36mClaude output\x1b[0m\nBearer super_secret_bearer_token_12345',
    });

    const ctx = getProjectContext(realWs, guard);
    expect(ctx.history.length).toBe(1);
    expect(ctx.history[0].cli).toBe('claude');

    const transcript = getHistoryTranscript(realWs, guard, sid);
    expect(transcript).toContain('Claude output');
    expect(transcript).not.toContain('super_secret_bearer_token_12345');

    expect(deleteHistorySession(realWs, guard, sid)).toBe(true);
    expect(getHistoryTranscript(realWs, guard, sid)).toBeNull();
  });

  it('respects per-workspace historyEnabled=false opt-out', () => {
    const sid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    setHistoryEnabled(realWs, guard, false);
    saveSessionTranscript({
      sessionId: sid,
      cli: 'codex',
      workspaceRoot: realWs,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      exitCode: 0,
      rawText: 'Should not be saved',
    });
    expect(getHistoryTranscript(realWs, guard, sid)).toBeNull();
  });
});
