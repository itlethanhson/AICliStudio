import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeWorkspacePath } from '@aiclistudio/shared';
import { AgyAdapter } from '../../server/src/adapters/AgyAdapter.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';
import { listAgyConversations } from '../../server/src/services/cliSettingsService.js';

const requireFromHere = createRequire(import.meta.url);

function encodeVarint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function makeLengthField(fieldNum: number, payload: Buffer): Buffer {
  const tag = Buffer.from(encodeVarint((fieldNum << 3) | 2));
  const len = Buffer.from(encodeVarint(payload.length));
  return Buffer.concat([tag, len, payload]);
}

function makePinnedProtoRecord(id: string): Buffer {
  // f1: id, f2 -> f17 -> f25 = 1
  const f25 = Buffer.from([0xc8, 0x01, 0x01]);
  const f17 = makeLengthField(17, f25);
  const f2 = makeLengthField(2, f17);
  const f1 = makeLengthField(1, Buffer.from(id, 'utf8'));
  return makeLengthField(1, Buffer.concat([f1, f2]));
}

describe('fix_conversation: normalizeWorkspacePath & workspace filtering', () => {
  const tempDirs: string[] = [];
  const origImported = process.env.AICLI_IMPORTED_CONVS_FILE;

  afterEach(() => {
    if (origImported === undefined) delete process.env.AICLI_IMPORTED_CONVS_FILE;
    else process.env.AICLI_IMPORTED_CONVS_FILE = origImported;
    for (const d of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('normalizes Windows URIs (%3A, plain :, case, slash/backslash, trailing slash) identically', () => {
    const expected = 'd:/rbwstack/www/tool/aiclistudio';
    expect(normalizeWorkspacePath('D:\\RBWStack\\www\\tool\\AICliStudio')).toBe(expected);
    expect(normalizeWorkspacePath('D:/RBWStack/www/tool/AICliStudio/')).toBe(expected);
    expect(normalizeWorkspacePath('file:///D:/RBWStack/www/tool/AICliStudio')).toBe(expected);
    expect(normalizeWorkspacePath('file:///d%3A/RBWStack/www/tool/AICliStudio/')).toBe(expected);
    expect(normalizeWorkspacePath('file:///d:/rbwstack/www/tool/My App')).toBe('d:/rbwstack/www/tool/my app');
  });

  it('handles all DB, .pb, empty-title, multi-URI, same-basename, and pinned cases', async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-conv-fix-'));
    tempDirs.push(baseDir);
    process.env.AICLI_IMPORTED_CONVS_FILE = path.join(baseDir, 'imported-empty.json');

    const convDir = path.join(baseDir, 'conversations');
    const brainDir = path.join(baseDir, 'brain');
    fs.mkdirSync(convDir, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });

    const idA1 = '11111111-1111-1111-1111-111111111111'; // DB only, encoded %3A, empty title+preview, pinned!
    const idA2 = '22222222-2222-2222-2222-222222222222'; // Multi-URI (workA + workC), explicit title
    const idB1 = '33333333-3333-3333-3333-333333333333'; // Same basename ConnectHost in workB
    const idPbOnly = '44444444-4444-4444-4444-444444444444'; // .pb only, not in DB

    fs.mkdirSync(path.join(brainDir, idA1), { recursive: true });
    fs.writeFileSync(path.join(brainDir, idA1, 'task.md'), '# Brain Heading Title\n', 'utf8');
    fs.writeFileSync(path.join(convDir, `${idPbOnly}.pb`), Buffer.from('pb-only'));
    fs.writeFileSync(path.join(baseDir, 'agyhub_summaries_proto.pb'), makePinnedProtoRecord(idA1));

    const sqlite = requireFromHere('node:sqlite') as {
      DatabaseSync: new (p: string) => { exec: (s: string) => void; prepare: (s: string) => { run: (...a: unknown[]) => void }; close: () => void };
    };
    const db = new sqlite.DatabaseSync(path.join(baseDir, 'conversation_summaries.db'));
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT "",
        preview TEXT NOT NULL DEFAULT "",
        step_count INTEGER NOT NULL DEFAULT 0,
        last_modified_time DATETIME NOT NULL,
        workspace_uris TEXT NOT NULL
      );
    `);
    const ins = db.prepare(
      'INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris) VALUES (?, ?, ?, ?, ?, ?)'
    );
    ins.run(idA1, '', '', 12, '2026-12-03 08:00:00+00:00', JSON.stringify(['file:///d%3A/workA/ConnectHost']));
    ins.run(
      idA2,
      'Multi Workspace Task',
      'fallback preview',
      5,
      '2026-12-03 07:00:00+00:00',
      JSON.stringify(['file:///D:/workA/ConnectHost/', 'file:///D:/workC/Other'])
    );
    ins.run(idB1, 'Other ConnectHost', '', 3, '2026-12-03 09:00:00+00:00', JSON.stringify(['file:///D:/workB/ConnectHost']));
    db.close();

    // 1. Filter by workA/ConnectHost -> includes idA1 (empty title/preview, DB-only, pinned) and idA2, excludes idB1 (same basename!)
    const listA = await listAgyConversations({ baseDir, skipCli: true, workspace: 'D:\\workA\\ConnectHost\\' });
    expect(listA.map((c) => c.id)).toEqual([idA1, idA2]);
    expect(listA[0].pinned).toBe(true);
    expect(listA[0].title).toContain('Brain Heading Title');
    expect(listA[1].workspacePaths).toContain('d:/workc/other');

    // 2. Switch to workB/ConnectHost -> excludes A's conversations, only idB1
    const listB = await listAgyConversations({ baseDir, skipCli: true, workspace: 'D:/workB/ConnectHost' });
    expect(listB.map((c) => c.id)).toEqual([idB1]);

    // 3. Empty workspace -> returns []
    const listEmpty = await listAgyConversations({ baseDir, skipCli: true, workspace: 'D:/workZ/NoConvs' });
    expect(listEmpty).toEqual([]);

    // 4. includeAll -> includes .pb-only + all workspaces
    const listAll = await listAgyConversations({ baseDir, skipCli: true, includeAll: true });
    expect(listAll.map((c) => c.id)).toContain(idPbOnly);
    expect(listAll).toHaveLength(4);
  });

  it('builds agy --conversation <id> on restart for selected conversation', () => {
    const agy = new AgyAdapter(DEFAULT_CONFIG);
    const launch = agy.buildPtyLaunchConfig({
      cwd: os.tmpdir(),
      resume: { kind: 'id', id: '11111111-1111-1111-1111-111111111111' },
    });
    expect(launch.args).toContain('--conversation');
    expect(launch.args).toContain('11111111-1111-1111-1111-111111111111');
  });
});
