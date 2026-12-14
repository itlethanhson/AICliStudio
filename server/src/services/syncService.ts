import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getDefaultMcpPaths, type McpPaths } from './mcpService.js';
import { getDefaultSkillRoots, type SkillRootsMap, type SkillScope } from './skillsService.js';

const execFileAsync = promisify(execFile);

export type SyncSecretMode = 'mask' | 'include';

export interface SyncConfig {
  repoUrl: string;
  branch: string;
  secretMode: SyncSecretMode;
  includeSkills: boolean;
  includeMcp: boolean;
  lastPushAt?: string;
  lastPullAt?: string;
  lastHost?: string;
}

export interface SyncPaths {
  dataDir: string;
  configPath: string;
  vaultDir: string;
  skillRoots: SkillRootsMap;
  mcpPaths: McpPaths;
}

export interface SyncStatusView {
  config: SyncConfig;
  vaultInitialized: boolean;
  localSkillsCount: number;
  localMcpFilesCount: number;
  vaultSkillsCount: number;
  pendingChangesCount: number;
}

export interface SyncActionResult {
  ok: boolean;
  message: string;
  skillsSynced: number;
  mcpFilesSynced: number;
  status: SyncStatusView;
}

const SECRET_KEY_RE = /(key|token|secret|pass|auth|bearer|cookie|credential)/i;
const VALID_REPO_URL_RE = /^(https:\/\/[^\s;|&`]+|git@[^\s;|&`]+|file:\/\/[^\s;|&`]+|\/[^\s;|&`]+|[a-zA-Z]:[\\/][^\s;|&`]+)$/;
const VALID_BRANCH_RE = /^[a-zA-Z0-9._/-]{1,80}$/;

export function getDefaultSyncPaths(
  dataDir = path.join(os.homedir(), '.aiclistudio'),
  homeDir = os.homedir()
): SyncPaths {
  return {
    dataDir,
    configPath: path.join(dataDir, 'sync_config.json'),
    vaultDir: path.join(dataDir, 'sync-vault'),
    skillRoots: getDefaultSkillRoots(homeDir),
    mcpPaths: getDefaultMcpPaths(homeDir),
  };
}

function defaultSyncConfig(): SyncConfig {
  return {
    repoUrl: '',
    branch: 'main',
    secretMode: 'mask',
    includeSkills: true,
    includeMcp: true,
  };
}

function atomicWriteUtf8(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function backupFileIfExists(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  try {
    fs.copyFileSync(filePath, `${filePath}.bak`);
  } catch {
    // Best-effort backup
  }
}

export function loadSyncConfig(paths: SyncPaths = getDefaultSyncPaths()): SyncConfig {
  try {
    if (!fs.existsSync(paths.configPath)) return defaultSyncConfig();
    const raw = JSON.parse(fs.readFileSync(paths.configPath, 'utf8')) as Partial<SyncConfig>;
    return {
      repoUrl: typeof raw.repoUrl === 'string' ? raw.repoUrl.trim() : '',
      branch: typeof raw.branch === 'string' && VALID_BRANCH_RE.test(raw.branch.trim()) ? raw.branch.trim() : 'main',
      secretMode: raw.secretMode === 'include' ? 'include' : 'mask',
      includeSkills: raw.includeSkills !== false,
      includeMcp: raw.includeMcp !== false,
      lastPushAt: typeof raw.lastPushAt === 'string' ? raw.lastPushAt : undefined,
      lastPullAt: typeof raw.lastPullAt === 'string' ? raw.lastPullAt : undefined,
      lastHost: typeof raw.lastHost === 'string' ? raw.lastHost : undefined,
    };
  } catch {
    return defaultSyncConfig();
  }
}

export function saveSyncConfig(
  patch: Partial<SyncConfig>,
  paths: SyncPaths = getDefaultSyncPaths()
): SyncConfig {
  const prev = loadSyncConfig(paths);
  const nextRepo = patch.repoUrl !== undefined ? patch.repoUrl.trim() : prev.repoUrl;
  if (nextRepo && !VALID_REPO_URL_RE.test(nextRepo)) {
    throw new Error('URL repository không hợp lệ (chỉ hỗ trợ https://, git@... hoặc đường dẫn Git hợp lệ).');
  }
  const nextBranch = patch.branch !== undefined ? patch.branch.trim() : prev.branch;
  if (!nextBranch || !VALID_BRANCH_RE.test(nextBranch)) {
    throw new Error('Tên nhánh Git không hợp lệ.');
  }
  const next: SyncConfig = {
    ...prev,
    ...patch,
    repoUrl: nextRepo,
    branch: nextBranch,
    secretMode: patch.secretMode === 'include' ? 'include' : patch.secretMode === 'mask' ? 'mask' : prev.secretMode,
  };
  atomicWriteUtf8(paths.configPath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function readJsonSafe(filePath: string): Record<string, unknown> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function maskMcpServerEntry(
  entry: Record<string, unknown>,
  mode: SyncSecretMode
): Record<string, unknown> {
  if (mode === 'include') return entry;
  const copy: Record<string, unknown> = { ...entry };
  for (const field of ['env', 'headers'] as const) {
    const rec = copy[field];
    if (rec && typeof rec === 'object' && !Array.isArray(rec)) {
      const nextRec: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec as Record<string, unknown>)) {
        if (typeof v === 'string' && SECRET_KEY_RE.test(k) && v.trim() && !/^\$\{.+\}$/.test(v.trim())) {
          nextRec[k] = `\${${k}}`;
        } else {
          nextRec[k] = v;
        }
      }
      copy[field] = nextRec;
    }
  }
  return copy;
}

function preserveExistingSecretsInMap(
  incomingServers: Record<string, unknown>,
  existingServers: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [name, val] of Object.entries(incomingServers)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      merged[name] = val;
      continue;
    }
    const nextEntry = { ...(val as Record<string, unknown>) };
    const oldEntry = existingServers[name];
    if (oldEntry && typeof oldEntry === 'object' && !Array.isArray(oldEntry)) {
      for (const field of ['env', 'headers'] as const) {
        const nextRec = nextEntry[field];
        const oldRec = (oldEntry as Record<string, unknown>)[field];
        if (
          nextRec &&
          typeof nextRec === 'object' &&
          !Array.isArray(nextRec) &&
          oldRec &&
          typeof oldRec === 'object' &&
          !Array.isArray(oldRec)
        ) {
          const restored: Record<string, unknown> = { ...(nextRec as Record<string, unknown>) };
          for (const [k, v] of Object.entries(restored)) {
            if (typeof v === 'string' && /^\$\{.+\}$/.test(v.trim())) {
              const oldVal = (oldRec as Record<string, unknown>)[k];
              if (typeof oldVal === 'string' && oldVal.trim()) {
                restored[k] = oldVal;
              }
            }
          }
          nextEntry[field] = restored;
        }
      }
    }
    merged[name] = nextEntry;
  }
  return merged;
}

function sanitizeMcpServersObject(
  servers: unknown,
  mode: SyncSecretMode
): Record<string, unknown> {
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return {};
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      out[name] = maskMcpServerEntry(entry as Record<string, unknown>, mode);
    }
  }
  return out;
}

function extractCodexMcpSections(tomlContent: string, mode: SyncSecretMode): string {
  const lines = tomlContent.split(/\r?\n/);
  const kept: string[] = [];
  let inMcpSection = false;
  for (const line of lines) {
    const secMatch = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (secMatch) {
      inMcpSection = secMatch[1].trim().startsWith('mcp_servers.');
      if (inMcpSection) kept.push(line);
      continue;
    }
    if (!inMcpSection) continue;
    if (mode === 'mask') {
      const kvMatch = /^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)(["'])(.+)\4(\s*)$/.exec(line);
      if (kvMatch && SECRET_KEY_RE.test(kvMatch[2]) && !/^\$\{.+\}$/.test(kvMatch[5].trim())) {
        kept.push(`${kvMatch[1]}${kvMatch[2]}${kvMatch[3]}"\${${kvMatch[2]}}"${kvMatch[6]}`);
        continue;
      }
    }
    kept.push(line);
  }
  return kept.join('\n').trim();
}

function stripCodexMcpSections(tomlContent: string): string {
  const lines = tomlContent.split(/\r?\n/);
  const kept: string[] = [];
  let inMcpSection = false;
  for (const line of lines) {
    const secMatch = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (secMatch) {
      inMcpSection = secMatch[1].trim().startsWith('mcp_servers.');
      if (!inMcpSection) kept.push(line);
      continue;
    }
    if (!inMcpSection) kept.push(line);
  }
  return kept.join('\n').trim();
}

function copyDirClean(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const st = fs.statSync(srcPath);
    if (st.isDirectory()) {
      copyDirClean(srcPath, destPath);
    } else if (st.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function countSkillFolders(rootDir: string): number {
  if (!fs.existsSync(rootDir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(rootDir)) {
    if (entry.startsWith('.')) continue;
    const p = path.join(rootDir, entry);
    try {
      if (fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'SKILL.md'))) {
        count++;
      }
    } catch {
      // ignore
    }
  }
  return count;
}

function countVaultSkills(vaultDir: string): number {
  const skillsBase = path.join(vaultDir, 'skills');
  if (!fs.existsSync(skillsBase)) return 0;
  let total = 0;
  for (const scope of ['shared', 'agy', 'claude', 'codex'] as const) {
    total += countSkillFolders(path.join(skillsBase, scope));
  }
  return total;
}

function exportLocalToVault(paths: SyncPaths, cfg: SyncConfig): { skillsSynced: number; mcpFilesSynced: number } {
  let skillsSynced = 0;
  let mcpFilesSynced = 0;

  if (cfg.includeSkills) {
    const vaultSkillsDir = path.join(paths.vaultDir, 'skills');
    fs.rmSync(vaultSkillsDir, { recursive: true, force: true });
    fs.mkdirSync(vaultSkillsDir, { recursive: true });

    for (const scope of ['shared', 'agy', 'claude', 'codex'] as SkillScope[]) {
      const srcRoot = paths.skillRoots[scope];
      if (!srcRoot || !fs.existsSync(srcRoot)) continue;
      for (const id of fs.readdirSync(srcRoot)) {
        if (id.startsWith('.')) continue;
        const srcSkill = path.join(srcRoot, id);
        try {
          if (!fs.statSync(srcSkill).isDirectory()) continue;
          if (!fs.existsSync(path.join(srcSkill, 'SKILL.md'))) continue;
          copyDirClean(srcSkill, path.join(vaultSkillsDir, scope, id));
          skillsSynced++;
        } catch {
          // skip unreadable skill
        }
      }
    }
  }

  if (cfg.includeMcp) {
    const vaultMcpDir = path.join(paths.vaultDir, 'mcp');
    fs.mkdirSync(vaultMcpDir, { recursive: true });

    // 1. Agy mcp_config.json
    if (fs.existsSync(paths.mcpPaths.agy)) {
      const raw = readJsonSafe(paths.mcpPaths.agy);
      const out = { mcpServers: sanitizeMcpServersObject(raw.mcpServers, cfg.secretMode) };
      atomicWriteUtf8(path.join(vaultMcpDir, 'agy.json'), `${JSON.stringify(out, null, 2)}\n`);
      mcpFilesSynced++;
    }

    // 2. Claude ~/.claude.json (extract mcpServers only to avoid syncing private session tokens)
    if (fs.existsSync(paths.mcpPaths.claude)) {
      const raw = readJsonSafe(paths.mcpPaths.claude);
      const out = { mcpServers: sanitizeMcpServersObject(raw.mcpServers, cfg.secretMode) };
      atomicWriteUtf8(path.join(vaultMcpDir, 'claude-mcp.json'), `${JSON.stringify(out, null, 2)}\n`);
      mcpFilesSynced++;
    }

    // 3. Claude disabled MCP
    if (fs.existsSync(paths.mcpPaths.claudeDisabled)) {
      const raw = readJsonSafe(paths.mcpPaths.claudeDisabled);
      const out = { mcpServers: sanitizeMcpServersObject(raw.mcpServers, cfg.secretMode) };
      atomicWriteUtf8(path.join(vaultMcpDir, 'claude-disabled.json'), `${JSON.stringify(out, null, 2)}\n`);
      mcpFilesSynced++;
    }

    // 4. Codex config.toml ([mcp_servers.*] sections only)
    if (fs.existsSync(paths.mcpPaths.codex)) {
      const toml = fs.readFileSync(paths.mcpPaths.codex, 'utf8');
      const extracted = extractCodexMcpSections(toml, cfg.secretMode);
      atomicWriteUtf8(path.join(vaultMcpDir, 'codex-mcp.toml'), extracted ? `${extracted}\n` : '');
      mcpFilesSynced++;
    }
  }

  const manifest = {
    updatedAt: new Date().toISOString(),
    host: os.hostname(),
    secretMode: cfg.secretMode,
    skillsSynced,
    mcpFilesSynced,
  };
  atomicWriteUtf8(path.join(paths.vaultDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { skillsSynced, mcpFilesSynced };
}

function importVaultToLocal(paths: SyncPaths, cfg: SyncConfig): { skillsSynced: number; mcpFilesSynced: number } {
  let skillsSynced = 0;
  let mcpFilesSynced = 0;

  if (cfg.includeSkills) {
    const vaultSkillsDir = path.join(paths.vaultDir, 'skills');
    if (fs.existsSync(vaultSkillsDir)) {
      for (const scope of ['shared', 'agy', 'claude', 'codex'] as SkillScope[]) {
        const srcScopeDir = path.join(vaultSkillsDir, scope);
        if (!fs.existsSync(srcScopeDir)) continue;
        const destScopeDir = paths.skillRoots[scope];
        fs.mkdirSync(destScopeDir, { recursive: true });
        for (const id of fs.readdirSync(srcScopeDir)) {
          if (id.startsWith('.')) continue;
          const srcSkill = path.join(srcScopeDir, id);
          if (!fs.statSync(srcSkill).isDirectory()) continue;
          copyDirClean(srcSkill, path.join(destScopeDir, id));
          skillsSynced++;
        }
      }
    }
  }

  if (cfg.includeMcp) {
    const vaultMcpDir = path.join(paths.vaultDir, 'mcp');

    // 1. Agy mcp_config.json
    const agyVaultPath = path.join(vaultMcpDir, 'agy.json');
    if (fs.existsSync(agyVaultPath)) {
      backupFileIfExists(paths.mcpPaths.agy);
      const incoming = readJsonSafe(agyVaultPath);
      const existing = readJsonSafe(paths.mcpPaths.agy);
      const mergedServers = preserveExistingSecretsInMap(
        (incoming.mcpServers as Record<string, unknown>) || {},
        (existing.mcpServers as Record<string, unknown>) || {}
      );
      atomicWriteUtf8(
        paths.mcpPaths.agy,
        `${JSON.stringify({ ...existing, mcpServers: mergedServers }, null, 2)}\n`
      );
      mcpFilesSynced++;
    }

    // 2. Claude ~/.claude.json (merge only mcpServers, keep rest intact)
    const claudeVaultPath = path.join(vaultMcpDir, 'claude-mcp.json');
    if (fs.existsSync(claudeVaultPath)) {
      backupFileIfExists(paths.mcpPaths.claude);
      const incoming = readJsonSafe(claudeVaultPath);
      const existing = readJsonSafe(paths.mcpPaths.claude);
      const mergedServers = preserveExistingSecretsInMap(
        (incoming.mcpServers as Record<string, unknown>) || {},
        (existing.mcpServers as Record<string, unknown>) || {}
      );
      atomicWriteUtf8(
        paths.mcpPaths.claude,
        `${JSON.stringify({ ...existing, mcpServers: mergedServers }, null, 2)}\n`
      );
      mcpFilesSynced++;
    }

    // 3. Claude disabled
    const claudeDisVaultPath = path.join(vaultMcpDir, 'claude-disabled.json');
    if (fs.existsSync(claudeDisVaultPath)) {
      backupFileIfExists(paths.mcpPaths.claudeDisabled);
      const incoming = readJsonSafe(claudeDisVaultPath);
      const existing = readJsonSafe(paths.mcpPaths.claudeDisabled);
      const mergedServers = preserveExistingSecretsInMap(
        (incoming.mcpServers as Record<string, unknown>) || {},
        (existing.mcpServers as Record<string, unknown>) || {}
      );
      atomicWriteUtf8(
        paths.mcpPaths.claudeDisabled,
        `${JSON.stringify({ mcpServers: mergedServers }, null, 2)}\n`
      );
      mcpFilesSynced++;
    }

    // 4. Codex config.toml (replace only [mcp_servers.*] sections)
    const codexVaultPath = path.join(vaultMcpDir, 'codex-mcp.toml');
    if (fs.existsSync(codexVaultPath)) {
      const incomingMcp = fs.readFileSync(codexVaultPath, 'utf8').trim();
      backupFileIfExists(paths.mcpPaths.codex);
      const existingToml = fs.existsSync(paths.mcpPaths.codex)
        ? fs.readFileSync(paths.mcpPaths.codex, 'utf8')
        : '';
      const baseToml = stripCodexMcpSections(existingToml);
      const combined = [baseToml, incomingMcp].filter(Boolean).join('\n\n');
      atomicWriteUtf8(paths.mcpPaths.codex, combined ? `${combined}\n` : '');
      mcpFilesSynced++;
    }
  }

  return { skillsSynced, mcpFilesSynced };
}

async function runVaultGit(vaultDir: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd: vaultDir,
    windowsHide: true,
    timeout: 25_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

async function ensureVaultGitReady(paths: SyncPaths, cfg: SyncConfig): Promise<void> {
  if (!cfg.repoUrl) {
    throw new Error('Chưa cấu hình URL GitHub Private Repo để đồng bộ.');
  }
  fs.mkdirSync(paths.vaultDir, { recursive: true });
  const isGit = fs.existsSync(path.join(paths.vaultDir, '.git'));
  if (!isGit) {
    await runVaultGit(paths.vaultDir, ['init', '-b', cfg.branch]);
  }
  // Ensure local git user identity exists inside vault repo so commit never fails on fresh machine
  const nameRes = await runVaultGit(paths.vaultDir, ['config', '--get', 'user.name']).catch(() => ({ stdout: '' }));
  if (!nameRes.stdout.trim()) {
    await runVaultGit(paths.vaultDir, ['config', 'user.name', 'AICliStudio Sync']);
  }
  const emailRes = await runVaultGit(paths.vaultDir, ['config', '--get', 'user.email']).catch(() => ({ stdout: '' }));
  if (!emailRes.stdout.trim()) {
    await runVaultGit(paths.vaultDir, ['config', 'user.email', 'sync@aiclistudio.local']);
  }

  const remotes = await runVaultGit(paths.vaultDir, ['remote']).catch(() => ({ stdout: '' }));
  if (remotes.stdout.split(/\r?\n/).map((s) => s.trim()).includes('origin')) {
    await runVaultGit(paths.vaultDir, ['remote', 'set-url', 'origin', cfg.repoUrl]);
  } else {
    await runVaultGit(paths.vaultDir, ['remote', 'add', 'origin', cfg.repoUrl]);
  }
}

export async function getSyncStatus(paths: SyncPaths = getDefaultSyncPaths()): Promise<SyncStatusView> {
  const config = loadSyncConfig(paths);
  let localSkillsCount = 0;
  for (const scope of ['shared', 'agy', 'claude', 'codex'] as SkillScope[]) {
    localSkillsCount += countSkillFolders(paths.skillRoots[scope]);
  }
  const localMcpFilesCount = [
    paths.mcpPaths.agy,
    paths.mcpPaths.claude,
    paths.mcpPaths.claudeDisabled,
    paths.mcpPaths.codex,
  ].filter((p) => fs.existsSync(p)).length;

  const vaultInitialized = fs.existsSync(path.join(paths.vaultDir, '.git'));
  const vaultSkillsCount = countVaultSkills(paths.vaultDir);
  let pendingChangesCount = 0;
  if (vaultInitialized) {
    try {
      const { stdout } = await runVaultGit(paths.vaultDir, ['status', '--porcelain']);
      pendingChangesCount = stdout.split(/\r?\n/).filter((l) => l.trim()).length;
    } catch {
      pendingChangesCount = 0;
    }
  }

  return {
    config,
    vaultInitialized,
    localSkillsCount,
    localMcpFilesCount,
    vaultSkillsCount,
    pendingChangesCount,
  };
}

export async function pushSyncVault(paths: SyncPaths = getDefaultSyncPaths()): Promise<SyncActionResult> {
  const cfg = loadSyncConfig(paths);
  await ensureVaultGitReady(paths, cfg);

  const { skillsSynced, mcpFilesSynced } = exportLocalToVault(paths, cfg);
  await runVaultGit(paths.vaultDir, ['add', '-A']);

  const st = await runVaultGit(paths.vaultDir, ['status', '--porcelain']);
  if (st.stdout.trim()) {
    await runVaultGit(paths.vaultDir, ['commit', '-m', `sync(${os.hostname()}): update skills & mcp`]);
  }

  // Pull rebase if remote branch already exists, then push
  const remoteHeads = await runVaultGit(paths.vaultDir, ['ls-remote', '--heads', 'origin', cfg.branch]).catch(
    () => ({ stdout: '' })
  );
  if (remoteHeads.stdout.trim()) {
    await runVaultGit(paths.vaultDir, ['pull', '--rebase', '--autostash', 'origin', cfg.branch]);
  }
  await runVaultGit(paths.vaultDir, ['push', '-u', 'origin', cfg.branch]);

  saveSyncConfig({ lastPushAt: new Date().toISOString(), lastHost: os.hostname() }, paths);
  const status = await getSyncStatus(paths);
  return {
    ok: true,
    message: `Đã đẩy ${skillsSynced} skill(s) và ${mcpFilesSynced} file MCP lên GitHub (${cfg.branch}).`,
    skillsSynced,
    mcpFilesSynced,
    status,
  };
}

export async function pullSyncVault(paths: SyncPaths = getDefaultSyncPaths()): Promise<SyncActionResult> {
  const cfg = loadSyncConfig(paths);
  await ensureVaultGitReady(paths, cfg);

  await runVaultGit(paths.vaultDir, ['fetch', 'origin', cfg.branch]);
  const hasHead = await runVaultGit(paths.vaultDir, ['rev-parse', '--verify', 'HEAD'])
    .then(() => true)
    .catch(() => false);
  if (hasHead) {
    await runVaultGit(paths.vaultDir, ['pull', '--rebase', '--autostash', 'origin', cfg.branch]);
  } else {
    await runVaultGit(paths.vaultDir, ['checkout', '-B', cfg.branch, `origin/${cfg.branch}`]);
  }

  const { skillsSynced, mcpFilesSynced } = importVaultToLocal(paths, cfg);
  saveSyncConfig({ lastPullAt: new Date().toISOString(), lastHost: os.hostname() }, paths);
  const status = await getSyncStatus(paths);
  return {
    ok: true,
    message: `Đã kéo về và áp dụng ${skillsSynced} skill(s), ${mcpFilesSynced} file MCP từ GitHub (đã tạo backup .bak).`,
    skillsSynced,
    mcpFilesSynced,
    status,
  };
}
