import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProcessRegistry } from '../../server/src/pty/processRegistry.js';
import { PtySessionManager } from '../../server/src/pty/PtySessionManager.js';
import {
  TelegramBridgeService,
  detectPermissionPrompt,
  detectPromptKind,
  formatTuiResponseChunk,
  maskBotToken,
  stripAnsiForTelegram,
} from '../../server/src/services/telegramBridgeService.js';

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

  it('masks bot tokens and persists config safely without exposing raw token', () => {
    expect(maskBotToken('123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ')).toBe('123456...WXYZ');
    expect(maskBotToken('')).toBe('');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-tg-'));
    tempDirs.push(tmpDir);
    const cfgPath = path.join(tmpDir, 'telegram.json');
    const registry = new ProcessRegistry(path.join(tmpDir, 'run'));
    const sessions = new PtySessionManager(registry, 2);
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
      const updated = bridge.updateConfig({ chatId: '111222333' });
      expect(updated.botTokenConfigured).toBe(true);
      expect(updated.botTokenMasked).toBe('123456..._XYZ');
      expect(updated.chatId).toBe('111222333');
    } finally {
      bridge.dispose();
    }
  });
});
