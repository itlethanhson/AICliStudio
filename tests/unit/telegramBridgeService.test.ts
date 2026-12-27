import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProcessRegistry } from '../../server/src/pty/processRegistry.js';
import { PtySessionManager } from '../../server/src/pty/PtySessionManager.js';
import {
  DEFAULT_TELEGRAM_SHORTCUTS,
  TelegramBridgeService,
  detectPermissionPrompt,
  detectPromptKind,
  formatTuiResponseChunk,
  maskBotToken,
  sanitizeShortcuts,
  stripAnsiForTelegram,
} from '../../server/src/services/telegramBridgeService.js';

const codexMenu = '› 1. Yes, proceed (y)\n  2. Yes, and don’t ask again (p)\n  3. No, and tell Codex what to do differently (esc)\n Press enter to confirm or esc to cancel';
const claudeMenu = '❯ 1. Yes\n  2. Yes, allow always\n  3. No\n tab to amend · esc to cancel';

describe('telegramBridgeService', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('strips ANSI sequences and detects CLI permission prompts accurately', () => {
    const raw = '\x1b[32mRun command?\x1b[0m Do you want to proceed? (y/n)';
    const clean = stripAnsiForTelegram(raw);
    expect(clean).toBe('Run command? Do you want to proceed? (y/n)');
    expect(detectPermissionPrompt(clean)).toBe(true);
    expect(detectPromptKind(clean)).toBe('yn');
    expect(detectPromptKind('Allow once for this tool [Y/n]')).toBe('yn');
    expect(detectPromptKind('❯ 1. Yes\n  2. No')).toBe('numbered');
    expect(detectPromptKind('1. Yes, allow\n2. No, skip')).toBe('numbered');
    expect(detectPromptKind('Building project... 42 modules transformed.')).toBeNull();
    expect(
      formatTuiResponseChunk('\x1b[32m⠋\nWorking...\rDone!\x1b[0m\n\n\nResult: OK')
    ).toBe('Done!\n\nResult: OK');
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
    const bridge = new TelegramBridgeService(sessions, path.join(dir, 'test.json'));
    const calls: any[] = [];
    const writes: string[] = [];
    const tabs = ['same1234-a', 'same1234-b'].map((sessionId, i) => ({
      sessionId, state: 'running', cli: i ? 'codex' : 'claude', workspaceRoot: dir,
      screen: i ? codexMenu : claudeMenu, inputRevision: 0,
      visibleScreen() { return this.screen; },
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
    return { tabs, calls, writes, click, key, refresh, bridge };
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
      expect(writes).toEqual(['same1234-b:correct\r']);
      tabs[1].state = 'exited';
      await key('/send wrong');
      expect(writes).toHaveLength(1);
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
