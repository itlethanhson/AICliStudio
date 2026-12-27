import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProcessRegistry } from '../../server/src/pty/processRegistry.js';
import { PtySessionManager } from '../../server/src/pty/PtySessionManager.js';
import {
  DEFAULT_TELEGRAM_SHORTCUTS,
  TelegramBridgeService,
  detectPermissionPrompt,
  detectPromptKind,
  maskBotToken,
  sanitizeShortcuts,
} from '../../server/src/services/telegramBridgeService.js';
import { createCheckpoint } from '../../server/src/services/shadowGitService.js';

const recents = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock('../../server/src/config/config.js', async (original) => {
  const real = await original<typeof import('../../server/src/config/config.js')>();
  return { ...real, loadConfig: () => ({ ...real.DEFAULT_CONFIG, recentWorkspaces: recents.list }) };
});
// Never write checkpoints into the real data folder, and never ask the real CLIs for their accounts.
vi.mock('../../server/src/services/shadowGitService.js', () => ({ createCheckpoint: vi.fn(), undoCheckpoint: vi.fn() }));
vi.mock('../../server/src/adapters/ClaudeAdapter.js', async (original) => ({
  ...(await original<object>()), resolveClaudeEntry: () => ({ mode: 'exe', targetPath: 'claude.exe' }),
}));
vi.mock('../../server/src/services/claudeUsageService.js', () => ({
  getClaudeAccount: vi.fn(async () => ({
    plan: { loggedIn: true, email: 'a@example.com', subscriptionType: 'max' },
    quota: [{ key: 'five_hour', usedPercentage: 40, resetsAt: '2999-01-01T00:00:00Z', capturedAt: '2026-12-27T00:00:00Z' }],
    accounts: [{ email: 'old@example.com', quota: [] }],
  })),
}));
vi.mock('../../server/src/services/codexUsageService.js', () => ({
  getCodexAccount: vi.fn(async () => { throw new Error('codex missing'); }),
}));
vi.mock('../../server/src/services/cliSettingsService.js', async (original) => ({
  ...(await original<object>()), getAgyAccountStatus: vi.fn(async () => ({ accountState: 'logged_out', quotas: [] })),
}));

const codexMenu = '› 1. Yes, proceed (y)\n  2. Yes, and don’t ask again (p)\n  3. No, and tell Codex what to do differently (esc)\n Press enter to confirm or esc to cancel';
const claudeMenu = '❯ 1. Yes\n  2. Yes, allow always\n  3. No\n tab to amend · esc to cancel';

describe('telegramBridgeService', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    recents.list = [];
    vi.mocked(createCheckpoint).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('detects CLI permission prompts accurately', () => {
    const clean = 'Run command? Do you want to proceed? (y/n)';
    expect(detectPermissionPrompt(clean)).toBe(true);
    expect(detectPromptKind(clean)).toBe('yn');
    expect(detectPromptKind('Allow once for this tool [Y/n]')).toBe('yn');
    expect(detectPromptKind('❯ 1. Yes\n  2. No')).toBe('numbered');
    expect(detectPromptKind('1. Yes, allow\n2. No, skip')).toBe('numbered');
    expect(detectPromptKind('Building project... 42 modules transformed.')).toBeNull();
  });

  it('recognizes only current, complete choices including wrapped and reordered labels', () => {
    expect(detectPromptKind(codexMenu)).toBe('numbered');
    expect(detectPromptKind(claudeMenu)).toBe('numbered');
    expect(detectPromptKind(codexMenu.replace('what to', 'what\nto'))).toBe('numbered');
    expect(detectPromptKind('❯ 1. Từ chối\n2. Đồng ý một lần')).toBe('numbered');
    expect(detectPromptKind('❯ 1. Yes\n2. Yes, always')).toBeNull();
    expect(detectPromptKind('Allow once? [y/')).toBeNull();
    expect(detectPromptKind('Proceed?')).toBeNull();
    expect(detectPromptKind(codexMenu + '\n› New prompt')).toBeNull();
    expect(detectPromptKind('Allow? [y/n]\nfinished')).toBeNull();
  });

  function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-menu-'));
    tempDirs.push(dir);
    const sessions = new PtySessionManager(new ProcessRegistry(path.join(dir, 'run')));
    let onData: (info: any, raw: string) => void = () => {};
    sessions.onSessionData = ((cb: typeof onData) => { onData = cb; return () => {}; }) as any;
    const bridge = new TelegramBridgeService(sessions, path.join(dir, 'test.json'));
    const calls: any[] = [];
    const writes: string[] = [];
    const tabs = ['same1234-a', 'same1234-b'].map((sessionId, i) => ({
      sessionId, state: 'running', cli: i ? 'codex' : 'claude', workspaceRoot: dir,
      screen: i ? codexMenu : claudeMenu, inputRevision: 0,
      visibleScreen() { return this.screen; },
      recentText() { return Promise.resolve(this.screen); },
      bracketedPaste: false,
      writeInput(bytes: Buffer) { this.inputRevision++; writes.push(sessionId + ':' + bytes.toString()); return true; },
    }));
    for (const tab of tabs) Object.assign(tab, { info: () => tab });
    Object.assign(sessions, { listSessions: () => tabs, getSession: (id: string) => tabs.find(t => t.sessionId === id) });
    const svc = bridge as any;
    svc.config.chatId = '1';
    svc.running = true;
    svc.callTelegram = async (method: string, body: any) => {
      if (method === 'sendMessage') calls.push(body);
      return { message_id: calls.length };
    };
    const click = (data: string, message_id = 1) => svc.handleUpdate({
      callback_query: { id: 'mock', data, message: { chat: { id: 1 }, message_id } },
    });
    const key = (text: string, reply?: number) => svc.handleUpdate({
      message: { chat: { id: 1 }, text, message_id: 90, reply_to_message: reply && { message_id: reply } },
    });
    const refresh = (i = 0) => svc.refreshPermission(tabs[i]);
    const message = (body: object) => svc.handleUpdate({ message: { chat: { id: 1 }, message_id: 91, ...body } });
    const output = (i = 0) => onData(tabs[i], '');
    return { tabs, calls, writes, click, key, refresh, bridge, message, output, svc, dir, sessions };
  }

  it('binds each inline action to one live session and menu and rejects legacy or repeated buttons', async () => {
    const { refresh, click, calls, writes, tabs, bridge } = fixture();
    try {
      await refresh(); await refresh(1);
      const deny = calls[0].reply_markup.inline_keyboard[0][1].callback_data;
      const yes = calls[1].reply_markup.inline_keyboard[0][0].callback_data;
      await click('d2:same1234'); await click(yes, 1);
      expect(writes).toEqual([]);
      await Promise.all([click(deny), click(deny)]);
      await refresh();
      await click(deny);
      await click(yes, 2);
      expect(writes).toEqual(['same1234-a:\x1b', 'same1234-b:y']);
      tabs[0].screen = 'another file\n' + claudeMenu;
      await click(deny);
      expect(writes).toHaveLength(2);
    } finally { bridge.dispose(); }
  });

  it('requires an explicit keyboard reply and revalidates the screen, local input and session', async () => {
    const { refresh, key, writes, tabs, bridge } = fixture();
    try {
      tabs[0].screen = '❯ 1. Yes\n2. Yes, always\n3. No';
      await refresh(); await refresh(1);
      await key('❌ Từ chối');
      await key('❌ Từ chối', 1);
      await key('✅ Đồng ý', 1);
      expect(writes).toEqual(['same1234-a:3']);
      tabs[1].screen = 'other\n' + codexMenu;
      await key('✅ Đồng ý', 2);
      tabs[1].screen = codexMenu;
      tabs[1].inputRevision++;
      await key('✅ Đồng ý', 2);
      tabs[1].state = 'exited';
      await key('✅ Đồng ý', 2);
      expect(writes).toHaveLength(1);
    } finally { bridge.dispose(); }
  });

  it('uses explicit y/n and never assumes option one means yes', async () => {
    const { refresh, key, writes, tabs, bridge } = fixture();
    try {
      tabs[0].screen = '❯ 1. Yes, always\n 2. No\n 3. Yes, allow once';
      tabs[1].screen = 'Continue? [Y/n]';
      await refresh(); await refresh(1);
      await key('✅ Đồng ý', 1);
      await key('❌ Từ chối', 2);
      expect(writes).toEqual(['same1234-a:3', 'same1234-b:n\r']);
    } finally { bridge.dispose(); }
  });

  it('sends no action buttons for a partial prompt and expires a replaced message', async () => {
    const { refresh, click, calls, tabs, writes, bridge } = fixture();
    try {
      await refresh();
      const old = calls[0].reply_markup.inline_keyboard[0][0].callback_data;
      tabs[0].screen = '❯ 1. Yes\n2. Yes, always';
      await refresh();
      expect(calls[1].reply_markup).toBeUndefined();
      tabs[0].screen = claudeMenu;
      await refresh();
      await click(old);
      await click(old, 3);
      expect(writes).toEqual([]);
      await click(calls[2].reply_markup.inline_keyboard[0][0].callback_data, 3);
      expect(writes).toEqual(['same1234-a:1']);
    } finally { bridge.dispose(); }
  });

  it('requires an explicit tab even after a permission alert and never switches away from an invalid selection', async () => {
    const { tabs, key, writes, refresh, bridge, calls } = fixture();
    try {
      await refresh();
      tabs[0].screen = 'idle'; tabs[1].screen = 'idle';
      await refresh();
      await key('plain'); await key('/send example');
      expect(writes).toEqual([]);
      expect(calls.at(-1).text).toContain('/tabs');
      await key('/use same1234-b');
      await key('correct');
      expect(writes).toEqual(['same1234-b:correct', 'same1234-b:\r']);
      tabs[1].state = 'exited';
      await key('/send wrong');
      expect(writes).toHaveLength(2);
    } finally { bridge.dispose(); }
  });

  it('blocks Telegram text before the permission alert is published', async () => {
    const { tabs, key, writes, bridge } = fixture();
    try {
      tabs[1].state = 'exited';
      await key('hello');
      expect(writes).toEqual([]);
    } finally { bridge.dispose(); }
  });

  it('never redirects stale log buttons to the last live tab', async () => {
    const { tabs, bridge, click } = fixture();
    const edit = vi.fn().mockResolvedValue(true);
    Object.assign(bridge, { editOrSendMessage: edit });
    try {
      tabs.pop();
      await click('rf:gone1234');
      await click('t:gone1234');
      expect(edit).not.toHaveBeenCalled();
      await click('rf:same1234');
      expect(edit).toHaveBeenCalledTimes(1);
    } finally { bridge.dispose(); }
  });

  it('keeps the tabs menu within Telegram limits when many sessions run', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-tg-'));
    tempDirs.push(dir);
    const sessions = new PtySessionManager(new ProcessRegistry(path.join(dir, 'run')));
    const bridge = new TelegramBridgeService(sessions, path.join(dir, 'telegram.json'));
    const many = Array.from({ length: 50 }, (_, i) => ({
      sessionId: `${String(i).padStart(8, '0')}-x`, state: 'running', cli: 'codex', workspaceRoot: dir,
    }));
    Object.assign(sessions, { listSessions: () => many });
    const calls: any[] = [];
    const svc = bridge as any;
    svc.callTelegram = async (_method: string, body: any) => { calls.push(body); return {}; };
    try {
      await svc.sendTabsMenu();
      const buttons = calls[0].reply_markup.inline_keyboard.flat();
      expect(buttons.length).toBeLessThanOrEqual(100);
      expect(buttons.at(-1).callback_data).toBe('nw:menu');
      expect(calls[0].text).toContain('(50)');
      expect(calls[0].text).toContain('20 phiên khác');
      expect(calls[0].text.length).toBeLessThanOrEqual(4096);
    } finally {
      bridge.dispose();
    }
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** A Telegram server that answers getUpdates with each batch in turn, then holds the poll. */
  function telegramServer(batches: unknown[][], failures = 0) {
    const sent: any[] = [];
    const polls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      if (failures-- > 0) throw new Error('fetch failed');
      const method = url.split('/').pop();
      const body = JSON.parse(init.body);
      let result: unknown = { message_id: 1 };
      if (method === 'sendMessage') sent.push(body);
      if (method === 'getUpdates') {
        polls.push(body);
        const next = batches.shift();
        if (!next) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
        result = next;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    }));
    return { sent, polls };
  }
  const update = (update_id: number, text: string) => ({ update_id, message: { message_id: update_id, chat: { id: 1 }, text } });

  function startPolling(f: ReturnType<typeof fixture>) {
    delete f.svc.callTelegram;
    f.svc.running = false;
    f.svc.config.botToken = '1:fake';
    f.bridge.start();
  }

  it('skips messages that waited while the server was off and runs only newer ones', async () => {
    const f = fixture();
    f.tabs.pop();
    f.tabs[0].screen = 'idle';
    const { sent, polls } = telegramServer([[update(5, 'old one')], [update(6, 'old two')], [], [update(7, 'new')]]);
    try {
      startPolling(f);
      await vi.waitFor(() => expect(f.writes).toEqual(['same1234-a:new', 'same1234-a:\r']), 3000);
      expect(sent.filter((m) => m.text.includes('Đã bỏ qua 1 tin'))).toHaveLength(2);
      expect(polls.slice(0, 4).map((p) => [p.offset, p.timeout])).toEqual([[0, 0], [6, 0], [7, 0], [7, 20]]);
    } finally { f.bridge.dispose(); }
  });

  it('keeps trying when the network is down at start and reports it', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const { polls } = telegramServer([], 2);
    try {
      startPolling(f);
      await vi.advanceTimersByTimeAsync(100);
      expect(f.bridge.getStatus()).toMatchObject({ running: true, lastError: 'fetch failed' });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(polls).toHaveLength(1);
      expect(f.bridge.getStatus()).toMatchObject({ running: true, lastError: null });
    } finally { f.bridge.dispose(); }
  });

  it('stops instead of retrying when Telegram rejects the token', async () => {
    const f = fixture();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ ok: false, description: 'Unauthorized' }) })));
    try {
      startPolling(f);
      await vi.waitFor(() => expect(f.bridge.getStatus()).toMatchObject({ running: false, lastError: 'Unauthorized' }));
    } finally { f.bridge.dispose(); }
  });

  it('opens the project named on the button after the recent list is reordered', async () => {
    const f = fixture();
    const created: string[] = [];
    f.sessions.createSession = ((_cli: string, root: string) => { created.push(root); return f.tabs[0]; }) as any;
    try {
      recents.list = ['D:/projA', 'D:/projB'];
      await f.click('nw:menu', 0);
      const button = f.calls.at(-1).reply_markup.inline_keyboard[0][0];
      expect(button.text).toContain('projA');
      recents.list = ['D:/projB', 'D:/projA'];
      await f.click(button.callback_data + ':codex');
      await f.click('nw:0:codex');
      expect(created).toEqual(['D:/projA']);
    } finally { f.bridge.dispose(); }
  });

  it('keeps shortcut, stop and undo buttons on the tab shown in their message', async () => {
    const f = fixture();
    f.tabs[0].sessionId = 'aaaaaaaa-1'; f.tabs[1].sessionId = 'bbbbbbbb-2';
    f.tabs[0].screen = f.tabs[1].screen = 'idle';
    f.tabs[1].workspaceRoot = path.join(f.dir, 'other');
    f.svc.config.shortcuts = [
      { id: 'p1', label: 'Test', kind: 'prompt', command: 'run tests', enabled: true },
      { id: 'g1', label: 'Git', kind: 'git', command: 'git status', enabled: true },
    ];
    const git = vi.fn().mockResolvedValue(true);
    f.svc.sendGitResult = git;
    try {
      await f.key('/use aaaaaaaa');
      await f.key('/shortcuts');
      const [[prompt, gitButton], [stop, undo]] = f.calls.at(-1).reply_markup.inline_keyboard;
      await f.key('/use bbbbbbbb');
      await f.click(prompt.callback_data);
      await f.click(stop.callback_data);
      await f.click(gitButton.callback_data);
      f.svc.editOrSendMessage = vi.fn();
      await f.click(undo.callback_data);
      const id = 'same1234-a';
      expect(f.writes).toEqual([`${id}:run tests`, `${id}:\r`, `${id}:\x1b`]);
      expect(git.mock.calls[0][2]).toBe(f.dir);
      expect(f.svc.editOrSendMessage.mock.calls[0][2][0][0].callback_data).toBe('un:ok:aaaaaaaa-1');
      // Buttons from before this version name no tab.
      await f.click('sig:int'); await f.click('sc:p1'); await f.click('g:st');
      expect(f.writes).toHaveLength(3);
      expect(git).toHaveBeenCalledTimes(1);
      for (const b of [prompt, gitButton, stop, undo]) expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
    } finally { f.bridge.dispose(); }
  });

  it('saves a checkpoint, pastes, waits and only then presses Enter once', async () => {
    const f = fixture();
    f.tabs[1].screen = 'idle';
    f.tabs[1].bracketedPaste = true;
    const at: number[] = [];
    const write = f.tabs[1].writeInput;
    f.tabs[1].writeInput = function (b: Buffer) { at.push(Date.now()); return write.call(this, b); };
    vi.mocked(createCheckpoint).mockImplementation(async () => { expect(f.writes).toEqual([]); return {} as any; });
    try {
      await f.key('/use same1234-b');
      await f.key('line 1\nline 2\x1b[201~');
      expect(f.writes).toEqual(['same1234-b:\x1b[200~line 1\rline 2[201~\x1b[201~', 'same1234-b:\r']);
      expect(at[1] - at[0]).toBeGreaterThanOrEqual(340);
      expect(vi.mocked(createCheckpoint).mock.calls[0][2]).toContain('Telegram: line 1');
      await f.key('/compact@my_bot');
      expect(f.writes.slice(2)).toEqual(['same1234-b:\x1b[200~/compact\x1b[201~', 'same1234-b:\r']);
      expect(createCheckpoint).toHaveBeenCalledTimes(1);
      vi.mocked(createCheckpoint).mockRejectedValue(new Error('disk full'));
      await f.key('again');
      expect(f.calls.at(-1).text).toContain('Chưa lưu được checkpoint');
    } finally { f.bridge.dispose(); }
  });

  it('does not press Enter when a menu or other typing appears after the paste', async () => {
    const f = fixture();
    f.tabs[1].screen = 'idle';
    try {
      await f.key('/use same1234-b');
      for (const change of [() => { f.tabs[1].inputRevision++; }, () => { f.tabs[1].screen = codexMenu; }]) {
        const sending = f.key('hello');
        await wait(100);
        change();
        await sending;
        expect(f.calls.at(-1).text).toContain('chưa nhấn Enter');
      }
      expect(f.writes).toEqual(['same1234-b:hello', 'same1234-b:hello']);
      await f.key('/send more');
      expect(f.calls.at(-1).text).toContain('menu');
      expect(f.writes).toHaveLength(2);
    } finally { f.bridge.dispose(); }
  });

  it('alerts once for a menu whose timer keeps changing and still accepts its button', async () => {
    const f = fixture();
    try {
      for (let i = 1; i <= 5; i++) {
        f.tabs[0].screen = `✻ Working… (${i}s)\n${claudeMenu}`;
        await f.refresh();
      }
      expect(f.calls).toHaveLength(1);
      await f.click(f.calls[0].reply_markup.inline_keyboard[0][0].callback_data);
      expect(f.writes).toEqual(['same1234-a:1']);
    } finally { f.bridge.dispose(); }
  });

  it('stops a turn even while a menu is open', async () => {
    const f = fixture();
    try {
      await f.key('/use same1234-a');
      await f.key('/stop');
      await f.key('⛔ Dừng');
      expect(f.writes).toEqual(['same1234-a:\x1b', 'same1234-a:\x1b']);
      Object.assign(f.tabs[0], { cli: 'agy' });
      await f.key('/stop');
      expect(f.writes.at(-1)).toBe('same1234-a:\x03');
    } finally { f.bridge.dispose(); }
  });

  it('answers media it cannot read and sends a plain digit when nothing asks for permission', async () => {
    const f = fixture();
    f.tabs.pop();
    f.tabs[0].screen = 'idle';
    try {
      await f.message({ photo: [{}], caption: 'fix this' });
      await f.message({ voice: {} });
      expect(f.calls.map((c) => c.text)).toEqual([expect.stringContaining('chỉ nhận tin chữ'), expect.stringContaining('chỉ nhận tin chữ')]);
      expect(f.writes).toEqual([]);
      await f.key('2');
      expect(f.writes).toEqual(['same1234-a:2', 'same1234-a:\r']);
    } finally { f.bridge.dispose(); }
  });

  const ready = '❯ do it\n● All fixed\n❯ \n ? for shortcuts';
  const running = '❯ do it\n✻ Working… (5s · esc to interrupt)';

  it('reports a long turn started from the web once, and stays quiet for short ones', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const show = async (screen: string, ms: number) => { f.tabs[0].screen = screen; f.output(); await vi.advanceTimersByTimeAsync(ms); };
    try {
      await show(running, 5_000); await show(ready, 5_000);
      expect(f.calls).toHaveLength(0);
      await show(running, 25_000); await show(ready, 5_000); await show(ready, 5_000);
      expect(f.calls).toHaveLength(1);
      expect(f.calls[0].text).toContain('đã xong sau 25 giây');
      expect(f.calls[0].text).toContain('<pre>● All fixed</pre>');
      f.svc.config.notifyOnTurnDone = false;
      await show(running, 25_000); await show(ready, 5_000);
      expect(f.calls).toHaveLength(1);
    } finally { f.bridge.dispose(); }
  });

  it('waits for the end of a silent turn before returning the answer to a Telegram prompt', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.tabs.pop();
    f.tabs[0].screen = 'idle';
    try {
      const sending = f.key('do it');
      await vi.advanceTimersByTimeAsync(1_000);
      await sending;
      f.calls.length = 0;
      f.tabs[0].screen = running; f.output();
      await vi.advanceTimersByTimeAsync(8_000);
      expect(f.calls).toHaveLength(0);
      f.tabs[0].screen = ready; f.output();
      await vi.advanceTimersByTimeAsync(8_000);
      expect(f.calls).toHaveLength(1);
      expect(f.calls[0].text).toContain('All fixed');
      expect(f.calls[0].text).not.toContain('do it');
      // A CLI without known markers still answers once its output rests.
      const again = f.key('more');
      await vi.advanceTimersByTimeAsync(1_000);
      await again;
      f.calls.length = 0;
      f.tabs[0].screen = 'plain answer'; f.output();
      await vi.advanceTimersByTimeAsync(8_000);
      expect(f.calls.map((c) => c.text)).toEqual([expect.stringContaining('plain answer')]);
    } finally { f.bridge.dispose(); }
  });

  it('shows the quota of every CLI even when one cannot be read', async () => {
    const f = fixture();
    try {
      await f.key('📊 Hạn mức');
      await vi.waitFor(() => expect(f.calls).toHaveLength(1));
      const { text } = f.calls[0];
      expect(text).toContain('<b>Claude</b> · max · a@example.com');
      expect(text).toContain('5 giờ: đã dùng <code>40%</code>');
      expect(text).toContain('old@example.com');
      expect(text).toContain('<b>Codex</b>: không đọc được lúc này');
      expect(text).toContain('<b>Agy</b>: chưa đăng nhập');
    } finally { f.bridge.dispose(); }
  });

  it('masks bot tokens and persists config safely without exposing raw token', () => {
    expect(maskBotToken('123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ')).toBe('123456...WXYZ');
    expect(maskBotToken('')).toBe('');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-tg-'));
    tempDirs.push(tmpDir);
    const cfgPath = path.join(tmpDir, 'telegram.json');
    const registry = new ProcessRegistry(path.join(tmpDir, 'run'));
    const sessions = new PtySessionManager(registry);
    const bridge = new TelegramBridgeService(sessions, cfgPath);

    try {
      expect(() => bridge.updateConfig({ enabled: true })).toThrow(/TELEGRAM_CONFIG_INCOMPLETE/);

      const saved = bridge.updateConfig({
        enabled: false,
        botToken: '123456789:SECRET_BOT_TOKEN_XYZ',
        chatId: '987654321',
        notifyOnPermission: true,
        notifyOnComplete: false,
      });

      expect(saved.botTokenConfigured).toBe(true);
      expect(saved.botTokenMasked).toBe('123456..._XYZ');
      expect(saved.chatId).toBe('987654321');
      expect(saved.notifyOnComplete).toBe(false);

      // Updating chatId without botToken preserves the existing token
      const updated = bridge.updateConfig({
        chatId: '111222333',
        autoReplyOnIdle: false,
        showReplyKeyboard: false,
        shortcuts: [
          { id: 's1', label: 'Build Check', kind: 'prompt', command: 'npm run build', enabled: true },
          { id: 's2', label: 'Git Status', kind: 'git', command: 'git status -s', enabled: true },
        ],
      });
      expect(updated.botTokenConfigured).toBe(true);
      expect(updated.botTokenMasked).toBe('123456..._XYZ');
      expect(updated.chatId).toBe('111222333');
      expect(updated.autoReplyOnIdle).toBe(false);
      expect(updated.showReplyKeyboard).toBe(false);
      expect(updated.shortcuts).toHaveLength(2);
      expect(updated.shortcuts[1].kind).toBe('git');

      // Sanitize shortcuts enforces <=12 char id and valid callback_data <= 64 bytes
      const sanitized = sanitizeShortcuts([
        { id: 'very_long_shortcut_id_12345', label: 'Test', kind: 'git', command: 'git status', enabled: true },
      ]);
      expect(sanitized[0].id.length).toBeLessThanOrEqual(12);
      expect(Buffer.byteLength(`sc:${sanitized[0].id}`, 'utf8')).toBeLessThanOrEqual(64);
      expect(DEFAULT_TELEGRAM_SHORTCUTS.length).toBeGreaterThan(0);
    } finally {
      bridge.dispose();
    }
  });
});
