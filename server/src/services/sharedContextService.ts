import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';

export type RuleTargetState = 'missing' | 'symlink' | 'synced' | 'custom';

export interface SharedContextData {
  rulesExists: boolean;
  rulesContent: string;
  agentsMd: RuleTargetState;
  claudeMd: RuleTargetState;
  handoffExists: boolean;
  handoffContent: string;
  handoffUpdatedAt: string | null;
}

const SYNC_MARKER = '<!-- AICliStudio: Synced from .agents/rules.md -->';

const DEFAULT_RULES_TEMPLATE = `# Shared Project Rules (.agents/rules.md)

- Luôn kiểm tra kỹ các file liên quan trước khi sửa code.
- Giữ code gọn, rõ ràng, không phá vỡ chức năng đang chạy.
- Chạy build / test sau khi hoàn tất thay đổi.
`;

function inspectTargetFile(workspaceRealRoot: string, filename: string, rulesBody: string): RuleTargetState {
  const full = path.join(workspaceRealRoot, filename);
  if (!fs.existsSync(full)) return 'missing';
  try {
    const lstat = fs.lstatSync(full);
    if (lstat.isSymbolicLink()) return 'symlink';
    const content = fs.readFileSync(full, 'utf8');
    if (content.startsWith(SYNC_MARKER) || content.trim() === rulesBody.trim()) {
      return 'synced';
    }
    return 'custom';
  } catch {
    return 'custom';
  }
}

export function getSharedContext(workspaceRoot: string, guard: WorkspaceGuard): SharedContextData {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const rulesPath = path.join(root, '.agents', 'rules.md');
  const rulesExists = fs.existsSync(rulesPath);
  const rulesContent = rulesExists ? fs.readFileSync(rulesPath, 'utf8') : DEFAULT_RULES_TEMPLATE;

  const handoffPath = path.join(root, '.agents', 'context_handoff.md');
  const handoffExists = fs.existsSync(handoffPath);
  const handoffContent = handoffExists ? fs.readFileSync(handoffPath, 'utf8') : '';
  const handoffUpdatedAt = handoffExists ? fs.statSync(handoffPath).mtime.toISOString() : null;

  return {
    rulesExists,
    rulesContent,
    agentsMd: inspectTargetFile(root, 'AGENTS.md', rulesContent),
    claudeMd: inspectTargetFile(root, 'CLAUDE.md', rulesContent),
    handoffExists,
    handoffContent,
    handoffUpdatedAt,
  };
}

function syncSingleTarget(root: string, filename: string, rulesContent: string, forceOverwrite: boolean): RuleTargetState {
  const targetPath = path.join(root, filename);
  const currentState = inspectTargetFile(root, filename, rulesContent);

  if (currentState === 'symlink') {
    return 'symlink';
  }
  if (currentState === 'custom' && !forceOverwrite) {
    return 'custom';
  }

  // Try symlink first when file does not exist; fallback to synced copy on Windows EPERM
  if (!fs.existsSync(targetPath)) {
    try {
      fs.symlinkSync(path.join('.agents', 'rules.md'), targetPath, 'file');
      return 'symlink';
    } catch {
      // Fallback below
    }
  }

  const syncedText = `${SYNC_MARKER}\n${rulesContent}`;
  fs.writeFileSync(targetPath, syncedText, 'utf8');
  return 'synced';
}

export function saveAndSyncRules(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  content: string,
  forceOverwrite = false
): SharedContextData {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const agentsDir = path.join(root, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const dirCheck = guard.resolveInsideWorkspace(root, '.agents');
  if (!dirCheck.ok) throw new Error(dirCheck.reason);

  const rulesPath = path.join(dirCheck.realPath, 'rules.md');
  fs.writeFileSync(rulesPath, content, 'utf8');

  syncSingleTarget(root, 'AGENTS.md', content, forceOverwrite);
  syncSingleTarget(root, 'CLAUDE.md', content, forceOverwrite);

  return getSharedContext(root, guard);
}

export function saveHandoffFile(workspaceRoot: string, guard: WorkspaceGuard, content: string): SharedContextData {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const agentsDir = path.join(root, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const dirCheck = guard.resolveInsideWorkspace(root, '.agents');
  if (!dirCheck.ok) throw new Error(dirCheck.reason);

  const handoffPath = path.join(dirCheck.realPath, 'context_handoff.md');
  fs.writeFileSync(handoffPath, content, 'utf8');

  return getSharedContext(root, guard);
}
