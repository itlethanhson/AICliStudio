import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionInfo } from '../../client/src/api.js';
import { chatIdOf, createEmptyTab, restoreTabsState, saveTabsState } from '../../client/src/types/workspaceTabs.js';

const live = (sessionId: string, tunnelId?: string) =>
  ({ sessionId, cli: 'claude', workspaceRoot: 'D:/p', state: 'running', tunnelId }) as SessionInfo;

describe('workspace tabs tunnel', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    return () => vi.unstubAllGlobals();
  });

  it('restores the tunnel chosen for each tab', () => {
    const a = createEmptyTab('claude', 'D:/p', { tunnelId: 'cn-1' });
    const b = createEmptyTab('codex', 'D:/p');
    saveTabsState([a, b], a.id, null);
    expect(restoreTabsState([], 'codex', '').tabs.map((t) => t.tunnelId)).toEqual(['cn-1', '']);
  });

  it('restores the chat of each tab for the CLI it belongs to', () => {
    const a = createEmptyTab('claude', 'D:/p', { claudeConversationId: 'c1', codexConversationId: 'x1' });
    saveTabsState([a, createEmptyTab('codex', 'D:/p')], a.id, null);
    const { tabs } = restoreTabsState([], 'codex', '');
    expect(tabs.map((t) => [chatIdOf(t, 'claude'), chatIdOf(t, 'codex'), chatIdOf(t, 'custom')])).toEqual([['c1', 'x1', ''], ['', '', '']]);
  });

  it('trusts the tunnel a running session really uses', () => {
    const a = createEmptyTab('claude', 'D:/p', { tunnelId: 'old', session: live('s1'), sessionState: 'running' });
    saveTabsState([a], a.id, null);
    const { tabs } = restoreTabsState([live('s1', 'real'), live('s2', 'other')], 'codex', '');
    expect(tabs.map((t) => t.tunnelId)).toEqual(['real', 'other']);
  });

  it('deduplicates saved sessions and accepts legacy tabs without a tunnel', () => {
    const item = { id: 'a', cli: 'codex', sessionId: 's' };
    localStorage.setItem('aicli_workspace_tabs_v1', JSON.stringify({
      tabs: [item, { ...item, id: 'b' }, { id: 'empty', cli: 'codex' }],
      activeTabId: 'b',
      splitTabId: 'a',
    }));
    const restored = restoreTabsState([live('s')], 'codex', '');
    expect(restored.tabs.map(t => t.id)).toEqual(['a', 'empty']);
    expect(restored.tabs[1].tunnelId).toBe('');
    expect(restored.activeTabId).toBe('a');
    expect(restored.splitTabId).toBeNull();
  });

  it('keeps split tabs stable across repeated reloads while exited sessions are retained', () => {
    const a = createEmptyTab('claude', 'D:/p', { tunnelId: 'cn', session: live('a'), sessionState: 'exited' });
    const b = createEmptyTab('codex', 'D:/p', { session: live('b'), sessionState: 'running' });
    saveTabsState([a, b], a.id, b.id);
    const retained: SessionInfo[] = [{ ...live('a'), state: 'exited' }, { ...live('b'), state: 'closing' }];
    for (const sessions of [retained, retained, []]) {
      const result = restoreTabsState(sessions, 'codex', '');
      expect(result.tabs.map(t => t.session)).toEqual([null, null]);
      expect(result.tabs[0].tunnelId).toBe('cn');
      expect([result.activeTabId, result.splitTabId]).toEqual([a.id, b.id]);
      saveTabsState(result.tabs, result.activeTabId, result.splitTabId);
    }
  });
});
