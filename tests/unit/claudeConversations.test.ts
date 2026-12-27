import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listClaudeConversations } from '../../server/src/services/claudeConversationService.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const user = (content: unknown, extra = {}) => ({ type: 'user', entrypoint: 'cli', message: { content }, ...extra });

describe('listClaudeConversations', () => {
  let tmp: string;
  const workspace = 'D:\\code\\my.app';

  const save = (id: string, rows: unknown[], ageSec = 0, dir = 'D--code-my-app') => {
    const folder = path.join(tmp, 'projects', dir);
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${id}.jsonl`);
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n'));
    const at = Date.now() / 1000 - ageSec;
    fs.utimesSync(file, at, at);
  };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-claude-conv-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', tmp);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('returns nothing when Claude never ran in the workspace', async () => {
    expect(await listClaudeConversations(workspace)).toEqual([]);
  });

  it('lists only this workspace, newest first, with the best title available', async () => {
    save(uuid(1), [user('câu hỏi'), { type: 'ai-title', aiTitle: 'Tên cũ' }, { type: 'ai-title', aiTitle: 'Tên AI' }], 30);
    save(uuid(2), [{ type: 'custom-title', customTitle: 'Tự đặt' }, { type: 'ai-title', aiTitle: 'Tên AI' }], 20);
    save(uuid(3), [user('<command-name>/model</command-name>'), user('ẩn', { isMeta: true }), user([{ type: 'text', text: 'sửa\nlỗi' }])], 10);
    save(uuid(4), [user('dự án khác')], 0, 'D--code-other');
    const items = await listClaudeConversations(workspace);
    expect(items.map((i) => [i.id, i.title])).toEqual([
      [uuid(3), 'sửa lỗi'],
      [uuid(2), 'Tự đặt'],
      [uuid(1), 'Tên AI'],
    ]);
  });

  it('skips empty chats, claude -p runs and files that are not chats', async () => {
    save(uuid(1), [{ type: 'mode', mode: 'normal' }]);
    save(uuid(2), [user('chạy ngầm', { entrypoint: 'sdk-cli' })]);
    save('agent-123', [user('subagent')]);
    expect(await listClaudeConversations(workspace)).toEqual([]);
  });

  it('finds the latest title at the end of a long chat and notices later changes', async () => {
    const filler = Array.from({ length: 400 }, () => ({ type: 'assistant', text: 'ă'.repeat(1000) }));
    save(uuid(1), [user('đầu'), ...filler, { type: 'ai-title', aiTitle: 'Cuối' }], 60);
    expect((await listClaudeConversations(workspace))[0].title).toBe('Cuối');
    save(uuid(1), [user('đầu'), ...filler, { type: 'ai-title', aiTitle: 'Mới hơn' }]);
    expect((await listClaudeConversations(workspace))[0].title).toBe('Mới hơn');
  });
});
