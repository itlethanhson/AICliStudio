import { expect, it } from 'vitest';
import type { SessionInfo } from '../../client/src/api.js';
import { applyWorkspaceLayout, captureWorkspaceLayout, createEmptyTab } from '../../client/src/types/workspaceTabs.js';

it('keeps live sessions and restores a closed session as a configured tab', () => {
  const session = { sessionId: 'running', cli: 'claude', workspaceRoot: 'D:/p', state: 'running' } as SessionInfo;
  const live = createEmptyTab('claude', 'D:/p', { session, sessionState: 'running', viewMode: 'structured' });
  const other = createEmptyTab('codex', 'D:/q', { codexConversationId: 'chat', tunnelId: 'tunnel' });
  const extra = createEmptyTab('agy', 'D:/r');
  const layout = captureWorkspaceLayout('Work', [live, other], other.id, live.id,
    { side: 'left', visible: true, width: 42, treeOnly: false, treeWidth: 250 });
  const result = applyWorkspaceLayout(layout, [extra, live]);
  expect(result.tabs.map(tab => tab.workspacePath)).toEqual(['D:/p', 'D:/q', 'D:/r']);
  expect(result.tabs[0].session).toBe(session);
  expect(result.tabs[0].activity).toBe(live.activity);
  expect(result.tabs[0].viewMode).toBe('structured');
  expect(result.tabs[1]).toMatchObject({ session: null, codexConversationId: 'chat', tunnelId: 'tunnel' });
  expect(result.activeTabId).toBe(result.tabs[1].id);
  expect(result.splitTabId).toBe(live.id);
  expect(applyWorkspaceLayout(layout, result.tabs).tabs).toHaveLength(3);
});
