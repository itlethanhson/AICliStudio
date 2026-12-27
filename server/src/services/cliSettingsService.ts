import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const requireFromHere = createRequire(import.meta.url);
import { promisify } from 'node:util';
import { normalizeWorkspacePath, type CliId } from '@aiclistudio/shared';
import { resolveAgyEntry } from '../adapters/AgyAdapter.js';
import { resolveClaudeEntry } from '../adapters/ClaudeAdapter.js';
import { resolveCodexEntry } from '../adapters/CodexAdapter.js';
import { resolveCustomExecutable } from '../adapters/CustomCliAdapter.js';
import { buildWhitelistedPtyEnv } from '../adapters/envBuilder.js';
import { APP_DATA_DIR, CONFIG_FILE, loadConfig } from '../config/config.js';
import { logger } from '../logger/logger.js';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';
import { redactTranscriptSecrets } from './persistentContextService.js';
import { readImportedConversationMeta, getAntigravityBaseDir, getImportedMetaPath } from './conversationPortabilityService.js';
import { saveHandoffFile } from './sharedContextService.js';

const execFileAsync = promisify(execFile);

export function maskSecret(raw: string | undefined): string {
  if (!raw || !raw.trim()) return '';
  const s = raw.trim();
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export interface ClaudeSettingsView {
  path: string;
  exists: boolean;
  baseUrl: string;
  authTokenMasked: string;
  apiKeyMasked: string;
  model: string;
}

export interface CodexSettingsView {
  path: string;
  exists: boolean;
  model: string;
  modelProvider: string;
  providerBaseUrl: string;
  providerEnvKey: string;
  envPassthrough: string[];
}

export type AgyResetState = 'full' | 'countdown' | 'ready' | 'unknown';
export type AgyAccountState = 'authenticated' | 'logged_out' | 'not_installed' | 'unavailable';

export interface AgyQuotaItem {
  quotaKey: string;
  label: string;
  remainingPct: number;
  resetAt: string | null;
  resetState: AgyResetState;
  deltaPoints: number | null;
}

export interface AgyAccountStatus {
  accountState: AgyAccountState;
  accountEmail?: string | null;
  installed: boolean;
  loggedIn: boolean;
  checkedAt: string;
  fromCache: boolean;
  cooldownRemainingSec: number;
  useG1Credits: boolean;
  usageLines: string[];
  quotas: AgyQuotaItem[];
  error?: string;
}

export interface AgyUsageHistoryEntry {
  ts: string;
  quotas: Array<{
    quotaKey: string;
    label: string;
    remainingPct: number;
    resetAt: string | null;
  }>;
}

export interface AgyCachedAccountEntry {
  accountId: string;
  displayName: string;
  lastCheckedAt: string;
  lastLoggedInAt: string;
  isActive: boolean;
  quotas: Array<{
    quotaKey: string;
    label: string;
    remainingPct: number;
    resetAt: string | null;
    resetState: AgyResetState;
  }>;
  fullRecoveryAt: string | null;
}

export interface AgyAccountsCacheStore {
  version: 1;
  activeAccountId: string | null;
  accounts: AgyCachedAccountEntry[];
}

export interface AgyModelItem {
  id: string;
  label: string;
}

export interface AgyConversationItem {
  id: string;
  size: string;
  modified: string;
  status: string;
  title: string;
  pinned?: boolean;
  workspace?: string;
  workspacePaths?: string[];
}

function getClaudeSettingsPath(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
}

function getCodexConfigPath(): string {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
}

// Codex refreshes this cache itself. Only expose selectable IDs, never model instructions.
export async function listCodexModels(home = path.dirname(getCodexConfigPath())): Promise<string[]> {
  try {
    const raw = await fs.promises.readFile(path.join(home, 'models_cache.json'), 'utf8');
    const catalog = JSON.parse(raw);
    if (!Array.isArray(catalog?.models)) return [];
    const ids = new Set<string>();
    for (const item of catalog.models) {
      if (item?.visibility != null && item.visibility !== 'list') continue;
      if (typeof item?.slug !== 'string') continue;
      const slug = item.slug.trim();
      if (slug) ids.add(slug);
    }
    return [...ids];
  } catch {
    // First run, or the CLI is replacing the file. The configured model still works.
    return [];
  }
}

export function getCliSettingsView(): { claude: ClaudeSettingsView; codex: CodexSettingsView } {
  const claudePath = getClaudeSettingsPath();
  let claudeJson: Record<string, unknown> = {};
  const claudeExists = fs.existsSync(claudePath);
  if (claudeExists) {
    try {
      claudeJson = JSON.parse(fs.readFileSync(claudePath, 'utf8')) as Record<string, unknown>;
    } catch {
      claudeJson = {};
    }
  }
  const claudeEnv = (claudeJson.env && typeof claudeJson.env === 'object' ? claudeJson.env : {}) as Record<string, string>;

  const codexPath = getCodexConfigPath();
  const codexExists = fs.existsSync(codexPath);
  let codexModel = '';
  let codexProvider = '';
  let providerBaseUrl = '';
  let providerEnvKey = '';

  if (codexExists) {
    const raw = fs.readFileSync(codexPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let currentSection = '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        currentSection = trimmed.slice(1, -1).trim();
        continue;
      }
      const m = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*["']([^"']*)["']/);
      if (!m) continue;
      const [, k, v] = m;
      if (currentSection === '') {
        if (k === 'model') codexModel = v;
        if (k === 'model_provider') codexProvider = v;
      } else if (codexProvider && currentSection === `model_providers.${codexProvider}`) {
        if (k === 'base_url') providerBaseUrl = v;
        if (k === 'env_key') providerEnvKey = v;
      }
    }
  }

  const appCfg = loadConfig();

  return {
    claude: {
      path: claudePath,
      exists: claudeExists,
      baseUrl: claudeEnv.ANTHROPIC_BASE_URL || '',
      authTokenMasked: maskSecret(claudeEnv.ANTHROPIC_AUTH_TOKEN),
      apiKeyMasked: maskSecret(claudeEnv.ANTHROPIC_API_KEY),
      model: typeof claudeJson.model === 'string' ? claudeJson.model : '',
    },
    codex: {
      path: codexPath,
      exists: codexExists,
      model: codexModel,
      modelProvider: codexProvider,
      providerBaseUrl,
      providerEnvKey,
      envPassthrough: appCfg.envPassthrough,
    },
  };
}

export function saveClaudeSettings(patch: {
  baseUrl?: string;
  authToken?: string;
  apiKey?: string;
  model?: string;
}): ClaudeSettingsView {
  const claudePath = getClaudeSettingsPath();
  fs.mkdirSync(path.dirname(claudePath), { recursive: true });
  let json: Record<string, unknown> = {};
  if (fs.existsSync(claudePath)) {
    try {
      json = JSON.parse(fs.readFileSync(claudePath, 'utf8')) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }

  const env = (json.env && typeof json.env === 'object' ? { ...(json.env as Record<string, string>) } : {}) as Record<string, string>;

  if (patch.baseUrl !== undefined) {
    if (patch.baseUrl.trim()) env.ANTHROPIC_BASE_URL = patch.baseUrl.trim();
    else delete env.ANTHROPIC_BASE_URL;
  }
  if (patch.authToken !== undefined && patch.authToken.trim() && !patch.authToken.includes('••••')) {
    env.ANTHROPIC_AUTH_TOKEN = patch.authToken.trim();
  }
  if (patch.apiKey !== undefined && patch.apiKey.trim() && !patch.apiKey.includes('••••')) {
    env.ANTHROPIC_API_KEY = patch.apiKey.trim();
  }
  json.env = env;

  if (patch.model !== undefined) {
    if (patch.model.trim()) json.model = patch.model.trim();
    else delete json.model;
  }

  fs.writeFileSync(claudePath, JSON.stringify(json, null, 2), 'utf8');
  return getCliSettingsView().claude;
}

function upsertTomlKeyInSection(lines: string[], targetSection: string, key: string, value: string): string[] {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const newLine = `${key} = "${escaped}"`;
  let currentSection = '';
  let targetSectionStart = -1;
  let targetSectionEnd = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      if (currentSection === targetSection && targetSectionStart !== -1) {
        targetSectionEnd = i;
        break;
      }
      currentSection = trimmed.slice(1, -1).trim();
      if (currentSection === targetSection) {
        targetSectionStart = i;
      }
      continue;
    }
    if (currentSection === targetSection && new RegExp(`^${key}\\s*=`).test(trimmed)) {
      const next = [...lines];
      next[i] = newLine;
      return next;
    }
  }

  if (targetSection === '') {
    const firstSec = lines.findIndex((l) => l.trim().startsWith('['));
    const insertAt = firstSec === -1 ? lines.length : firstSec;
    const next = [...lines];
    next.splice(insertAt, 0, newLine);
    return next;
  }

  if (targetSectionStart !== -1) {
    const next = [...lines];
    next.splice(targetSectionEnd, 0, newLine);
    return next;
  }

  return [...lines, '', `[${targetSection}]`, newLine];
}

export function saveCodexSettings(patch: {
  model?: string;
  modelProvider?: string;
  providerBaseUrl?: string;
  providerApiKey?: string;
  envPassthrough?: string[];
}): CodexSettingsView {
  const codexPath = getCodexConfigPath();
  fs.mkdirSync(path.dirname(codexPath), { recursive: true });
  let lines = fs.existsSync(codexPath) ? fs.readFileSync(codexPath, 'utf8').split(/\r?\n/) : [];

  if (patch.model !== undefined && patch.model.trim()) {
    lines = upsertTomlKeyInSection(lines, '', 'model', patch.model.trim());
  }
  if (patch.modelProvider !== undefined && patch.modelProvider.trim()) {
    lines = upsertTomlKeyInSection(lines, '', 'model_provider', patch.modelProvider.trim());
  }
  const ensureProviderName = (prov: string) => {
    const sectionHeader = `[model_providers.${prov}]`;
    let inSection = false;
    let hasName = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        inSection = trimmed === sectionHeader;
        continue;
      }
      if (inSection && /^name\s*=/.test(trimmed)) {
        hasName = true;
        break;
      }
    }
    if (!hasName) {
      lines = upsertTomlKeyInSection(lines, `model_providers.${prov}`, 'name', prov);
    }
  };
  if (patch.providerBaseUrl !== undefined && patch.providerBaseUrl.trim()) {
    const view = getCliSettingsView().codex;
    const prov = patch.modelProvider?.trim() || view.modelProvider;
    if (prov) {
      ensureProviderName(prov);
      lines = upsertTomlKeyInSection(lines, `model_providers.${prov}`, 'base_url', patch.providerBaseUrl.trim());
    }
  }
  if (patch.providerApiKey !== undefined && patch.providerApiKey.trim()) {
    const view = getCliSettingsView().codex;
    const prov = patch.modelProvider?.trim() || view.modelProvider;
    if (prov) {
      ensureProviderName(prov);
      lines = upsertTomlKeyInSection(lines, `model_providers.${prov}`, 'experimental_bearer_token', patch.providerApiKey.trim());
    }
  }

  if (
    patch.model !== undefined ||
    patch.modelProvider !== undefined ||
    patch.providerBaseUrl !== undefined ||
    patch.providerApiKey !== undefined
  ) {
    fs.writeFileSync(codexPath, lines.join('\n'), 'utf8');
  }

  if (Array.isArray(patch.envPassthrough)) {
    const cfg = loadConfig();
    cfg.envPassthrough = patch.envPassthrough.map((s) => s.trim()).filter(Boolean);
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  }

  return getCliSettingsView().codex;
}

export const AGY_USAGE_HISTORY_FILE = path.join(APP_DATA_DIR, 'agy_usage_history.json');
export const AGY_ACCOUNTS_CACHE_FILE = path.join(APP_DATA_DIR, 'agy_accounts_cache.json');
export const AGY_MODELS_CACHE_FILE = path.join(APP_DATA_DIR, 'agy_models_cache.json');
export const AGY_CONV_ALIASES_FILE = path.join(APP_DATA_DIR, 'agy_conversation_aliases.json');

function loadConversationAliases(filePath = AGY_CONV_ALIASES_FILE): Record<string, string> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        out[k.toLowerCase()] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveConversationAliases(aliases: Record<string, string>, filePath = AGY_CONV_ALIASES_FILE): void {
  atomicWriteJsonFile(filePath, aliases);
}

export function detectCurrentAgyAccountIdentity(cliDirPath?: string): { email: string } | null {
  const baseDir = cliDirPath || path.join(os.homedir(), '.gemini', 'antigravity-cli');
  if (!fs.existsSync(baseDir)) return null;

  const candidates: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
  const rootLog = path.join(baseDir, 'cli.log');
  try {
    if (fs.existsSync(rootLog)) {
      const st = fs.statSync(rootLog);
      if (st.isFile() && st.size > 0) {
        candidates.push({ filePath: rootLog, mtimeMs: st.mtimeMs, size: st.size });
      }
    }
  } catch {
    // Ignore stat errors
  }

  const logDir = path.join(baseDir, 'log');
  try {
    if (fs.existsSync(logDir)) {
      const entries = fs.readdirSync(logDir);
      const subLogs: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
      for (const name of entries) {
        if (!name.startsWith('cli-') || !name.endsWith('.log')) continue;
        const fp = path.join(logDir, name);
        try {
          const st = fs.statSync(fp);
          if (st.isFile() && st.size > 0) {
            subLogs.push({ filePath: fp, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // Ignore individual file stat errors
        }
      }
      subLogs.sort((a, b) => b.mtimeMs - a.mtimeMs);
      candidates.push(...subLogs.slice(0, 6));
    }
  } catch {
    // Ignore readdir errors
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const oauthRe =
    /(?:OAuth:\s+authenticated\s+successfully\s+as\s+|applyAuthResult:\s+email=)([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i;

  for (const cand of candidates) {
    try {
      let text = '';
      if (cand.size <= 512 * 1024) {
        text = fs.readFileSync(cand.filePath, 'utf8');
      } else {
        const fd = fs.openSync(cand.filePath, 'r');
        try {
          const headBuf = Buffer.alloc(64 * 1024);
          const headBytes = fs.readSync(fd, headBuf, 0, headBuf.length, 0);
          const tailLen = 192 * 1024;
          const tailBuf = Buffer.alloc(tailLen);
          const tailBytes = fs.readSync(fd, tailBuf, 0, tailLen, Math.max(0, cand.size - tailLen));
          text = headBuf.subarray(0, headBytes).toString('utf8') + '\n' + tailBuf.subarray(0, tailBytes).toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      }
      const lines = text.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = oauthRe.exec(lines[i]);
        if (m && m[1]) {
          return { email: m[1].trim().toLowerCase() };
        }
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function computeFullRecoveryAt(
  quotas: Array<{ remainingPct: number; resetAt: string | null }>
): string | null {
  let maxMs = -1;
  let maxIso: string | null = null;
  for (const q of quotas) {
    if (q.remainingPct >= 100 || !q.resetAt) continue;
    const ms = Date.parse(q.resetAt);
    if (!Number.isFinite(ms) || ms <= 86_400_000) continue;
    if (ms > maxMs) {
      maxMs = ms;
      maxIso = new Date(ms).toISOString();
    }
  }
  return maxIso;
}

export function loadAgyAccountsCache(filePath = AGY_ACCOUNTS_CACHE_FILE): AgyAccountsCacheStore {
  try {
    if (!fs.existsSync(filePath)) {
      return { version: 1, activeAccountId: null, accounts: [] };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<AgyAccountsCacheStore>;
    if (!raw || raw.version !== 1 || !Array.isArray(raw.accounts)) {
      throw new Error('INVALID_ACCOUNTS_CACHE_SCHEMA');
    }
    return {
      version: 1,
      activeAccountId: typeof raw.activeAccountId === 'string' ? raw.activeAccountId : null,
      accounts: raw.accounts,
    };
  } catch {
    try {
      if (fs.existsSync(filePath)) {
        fs.renameSync(filePath, `${filePath}.corrupt.${Date.now()}`);
      }
    } catch {
      // Ignore rename failure
    }
    return { version: 1, activeAccountId: null, accounts: [] };
  }
}

export function upsertAgyAccountCache(params: {
  displayName?: string;
  quotas: AgyQuotaItem[];
  checkedAt?: string;
  setActive?: boolean;
  filePath?: string;
}): AgyAccountsCacheStore {
  const filePath = params.filePath || AGY_ACCOUNTS_CACHE_FILE;
  const store = loadAgyAccountsCache(filePath);
  const nowIso = params.checkedAt || new Date().toISOString();
  const cleanName = params.displayName?.trim();
  const targetId = cleanName
    ? cleanName.toLowerCase()
    : store.activeAccountId || 'default';
  const displayName =
    cleanName ||
    store.accounts.find((a) => a.accountId === targetId)?.displayName ||
    (targetId === 'default' ? 'Tài khoản mặc định' : targetId);
  const setActive = params.setActive !== false;

  const compactQuotas = params.quotas.map((q) => ({
    quotaKey: q.quotaKey,
    label: q.label,
    remainingPct: q.remainingPct,
    resetAt: q.resetAt,
    resetState: q.resetState,
  }));
  const fullRecoveryAt = computeFullRecoveryAt(compactQuotas);

  const nextAccounts = store.accounts
    .filter((acc) => {
      if (targetId.includes('@') && (acc.accountId === 'default' || acc.accountId === 'tài khoản mặc định')) {
        return false;
      }
      return true;
    })
    .map((acc) => (setActive ? { ...acc, isActive: false } : { ...acc }));
  const idx = nextAccounts.findIndex((a) => a.accountId === targetId);
  const updatedEntry: AgyCachedAccountEntry = {
    accountId: targetId,
    displayName,
    lastCheckedAt: nowIso,
    lastLoggedInAt: nowIso,
    isActive: setActive,
    quotas: compactQuotas,
    fullRecoveryAt,
  };
  if (idx >= 0) {
    nextAccounts[idx] = updatedEntry;
  } else {
    nextAccounts.unshift(updatedEntry);
  }
  const trimmed = nextAccounts.slice(0, 20);
  const nextStore: AgyAccountsCacheStore = {
    version: 1,
    activeAccountId: setActive ? targetId : store.activeAccountId,
    accounts: trimmed,
  };
  atomicWriteJsonFile(filePath, nextStore);
  return nextStore;
}

export function markAgyAccountsLoggedOut(filePath = AGY_ACCOUNTS_CACHE_FILE): void {
  if (!fs.existsSync(filePath)) return;
  const store = loadAgyAccountsCache(filePath);
  const nextStore: AgyAccountsCacheStore = {
    version: 1,
    activeAccountId: store.activeAccountId,
    accounts: store.accounts.map((a) => ({ ...a, isActive: false })),
  };
  atomicWriteJsonFile(filePath, nextStore);
}

export function selectAgyCachedAccount(
  displayName: string,
  filePath = AGY_ACCOUNTS_CACHE_FILE,
  activeQuotas?: AgyQuotaItem[],
  checkedAt?: string
): AgyAccountsCacheStore {
  const clean = displayName.trim();
  if (!clean) {
    throw new Error('Tên/Email tài khoản không được để trống.');
  }
  const targetId = clean.toLowerCase();
  const store = loadAgyAccountsCache(filePath);
  const nowIso = checkedAt || new Date().toISOString();
  const existing = store.accounts.find((a) => a.accountId === targetId);
  const quotasToUse: AgyCachedAccountEntry['quotas'] =
    activeQuotas && activeQuotas.length > 0
      ? activeQuotas.map((q) => ({
          quotaKey: q.quotaKey,
          label: q.label,
          remainingPct: q.remainingPct,
          resetAt: q.resetAt,
          resetState: q.resetState,
        }))
      : existing?.quotas ?? [];
  const nextAccounts = store.accounts.map((a) => ({ ...a, isActive: a.accountId === targetId }));
  const entry: AgyCachedAccountEntry = {
    accountId: targetId,
    displayName: clean,
    lastCheckedAt: activeQuotas && activeQuotas.length > 0 ? nowIso : existing?.lastCheckedAt || nowIso,
    lastLoggedInAt: nowIso,
    isActive: true,
    quotas: quotasToUse,
    fullRecoveryAt: computeFullRecoveryAt(quotasToUse),
  };
  const idx = nextAccounts.findIndex((a) => a.accountId === targetId);
  if (idx >= 0) {
    nextAccounts[idx] = entry;
  } else {
    nextAccounts.unshift(entry);
  }
  const nextStore: AgyAccountsCacheStore = {
    version: 1,
    activeAccountId: targetId,
    accounts: nextAccounts.slice(0, 20),
  };
  atomicWriteJsonFile(filePath, nextStore);
  return nextStore;
}

export function deleteAgyCachedAccount(
  accountId: string,
  filePath = AGY_ACCOUNTS_CACHE_FILE
): AgyAccountsCacheStore {
  const norm = accountId.trim().toLowerCase();
  const store = loadAgyAccountsCache(filePath);
  const nextAccounts = store.accounts.filter((a) => a.accountId !== norm);
  const nextActive =
    store.activeAccountId === norm ? nextAccounts[0]?.accountId ?? null : store.activeAccountId;
  const nextStore: AgyAccountsCacheStore = {
    version: 1,
    activeAccountId: nextActive,
    accounts: nextAccounts,
  };
  atomicWriteJsonFile(filePath, nextStore);
  return nextStore;
}

function atomicWriteJsonFile(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function normalizeQuotaKey(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes('gemini') && lower.includes('weekly')) return 'gemini_weekly';
  if (lower.includes('gemini') && (lower.includes('five') || lower.includes('5'))) return 'gemini_5h';
  if ((lower.includes('claude') || lower.includes('gpt')) && lower.includes('weekly')) return 'claude_gpt_weekly';
  if ((lower.includes('claude') || lower.includes('gpt')) && (lower.includes('five') || lower.includes('5'))) {
    return 'claude_gpt_5h';
  }
  return lower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'unknown_quota';
}

export function classifyResetState(remainingPct: number, resetAt: string | null, nowMs = Date.now()): AgyResetState {
  if (remainingPct >= 100 || resetAt === '1970-01-01T00:00:00Z') return 'full';
  if (!resetAt) return 'unknown';
  const parsed = Date.parse(resetAt);
  if (Number.isNaN(parsed)) return 'unknown';
  if (parsed <= 0) return 'full';
  return parsed > nowMs ? 'countdown' : 'ready';
}

export function parseAgyUsageLines(lines: string[], nowMs = Date.now()): AgyQuotaItem[] {
  const quotas: AgyQuotaItem[] = [];
  for (const line of lines) {
    const m = line.match(/^(.+?)\t(\d+)%\s*(?:\t(\S+))?$/);
    if (m) {
      const label = m[1].replace(/\t+/g, ' · ').trim();
      const remainingPct = Math.min(100, Math.max(0, Number.parseInt(m[2], 10)));
      const resetAt = m[3] || null;
      quotas.push({
        quotaKey: normalizeQuotaKey(label),
        label,
        remainingPct,
        resetAt,
        resetState: classifyResetState(remainingPct, resetAt, nowMs),
        deltaPoints: null,
      });
    } else {
      const pctMatch = line.match(/^(.*?)\s+(\d+)%\s*(\S*)$/);
      if (pctMatch) {
        const label = pctMatch[1].trim();
        const remainingPct = Math.min(100, Math.max(0, Number.parseInt(pctMatch[2], 10)));
        const resetAt = pctMatch[3] || null;
        quotas.push({
          quotaKey: normalizeQuotaKey(label),
          label,
          remainingPct,
          resetAt,
          resetState: classifyResetState(remainingPct, resetAt, nowMs),
          deltaPoints: null,
        });
      }
    }
  }
  return quotas;
}

export function loadAgyUsageHistory(filePath = AGY_USAGE_HISTORY_FILE): {
  version: 1;
  entries: AgyUsageHistoryEntry[];
} {
  try {
    if (!fs.existsSync(filePath)) return { version: 1, entries: [] };
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      version?: number;
      entries?: AgyUsageHistoryEntry[];
    };
    if (!raw || raw.version !== 1 || !Array.isArray(raw.entries)) {
      throw new Error('INVALID_USAGE_HISTORY_SCHEMA');
    }
    return { version: 1, entries: raw.entries.slice(-50) };
  } catch {
    try {
      if (fs.existsSync(filePath)) {
        fs.renameSync(filePath, `${filePath}.corrupt.${Date.now()}`);
      }
    } catch {
      // Ignore rename failure
    }
    return { version: 1, entries: [] };
  }
}

export function appendAgyUsageHistory(
  quotas: AgyQuotaItem[],
  filePath = AGY_USAGE_HISTORY_FILE,
  nowIso = new Date().toISOString()
): AgyUsageHistoryEntry[] {
  if (quotas.length === 0) return loadAgyUsageHistory(filePath).entries;
  const store = loadAgyUsageHistory(filePath);
  const latest = store.entries[store.entries.length - 1];
  const changed =
    !latest ||
    quotas.some((q) => {
      const prev = latest.quotas.find((p) => p.quotaKey === q.quotaKey);
      return !prev || prev.remainingPct !== q.remainingPct;
    });

  if (!changed) return store.entries;

  const entry: AgyUsageHistoryEntry = {
    ts: nowIso,
    quotas: quotas.map((q) => ({
      quotaKey: q.quotaKey,
      label: q.label,
      remainingPct: q.remainingPct,
      resetAt: q.resetAt,
    })),
  };
  const nextEntries = [...store.entries, entry].slice(-50);
  atomicWriteJsonFile(filePath, { version: 1, entries: nextEntries });
  return nextEntries;
}

export function clearAgyUsageHistory(filePath = AGY_USAGE_HISTORY_FILE): void {
  atomicWriteJsonFile(filePath, { version: 1, entries: [] });
}

export function attachDeltaPoints(quotas: AgyQuotaItem[], entries: AgyUsageHistoryEntry[]): AgyQuotaItem[] {
  if (entries.length < 2) return quotas;
  const previous = entries[entries.length - 2];
  return quotas.map((q) => {
    const prev = previous.quotas.find((p) => p.quotaKey === q.quotaKey);
    return {
      ...q,
      deltaPoints: prev ? q.remainingPct - prev.remainingPct : null,
    };
  });
}

function getAgyCliSettingsPath(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
}

export function getAgyCreditsSetting(settingsPath = getAgyCliSettingsPath()): boolean {
  try {
    if (!fs.existsSync(settingsPath)) return false;
    const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { useG1Credits?: boolean };
    return Boolean(raw.useG1Credits);
  } catch {
    return false;
  }
}

export function saveAgyCreditsSetting(useG1Credits: boolean, settingsPath = getAgyCliSettingsPath()): boolean {
  let obj: Record<string, unknown> = {};
  try {
    if (fs.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    }
  } catch {
    obj = {};
  }
  obj.useG1Credits = Boolean(useG1Credits);
  atomicWriteJsonFile(settingsPath, obj);
  return Boolean(obj.useG1Credits);
}

const AGY_ACCOUNT_TTL_MS = 60_000;
const AGY_MANUAL_COOLDOWN_MS = 15_000;
const AGY_MODELS_TTL_MS = 5 * 60_000;
const AGY_CONVS_TTL_MS = 60_000;
let agyAccountCache: { at: number; value: AgyAccountStatus } | null = null;
let agyAccountInflight: Promise<AgyAccountStatus> | null = null;
let agyModelsCache: { at: number; value: AgyModelItem[] } | null = null;
let agyModelsInflight: Promise<AgyModelItem[]> | null = null;
let agyConvsCliCache: { at: number; lines: string[] } | null = null;
let agyConvsCliInflight: Promise<string[]> | null = null;

export function clearAgyCliCaches(): void {
  agyAccountCache = null;
  agyModelsCache = null;
  agyConvsCliCache = null;
}

export async function getAgyAccountStatus(
  forceRefresh = false,
  options?: {
    runner?: () => Promise<string>;
    nowMs?: number;
    historyPath?: string;
    creditsSettingsPath?: string;
    accountsCachePath?: string;
    cliDirPath?: string;
  }
): Promise<AgyAccountStatus> {
  const now = options?.nowMs ?? Date.now();
  const useG1Credits = getAgyCreditsSetting(options?.creditsSettingsPath);

  if (agyAccountCache) {
    const elapsed = now - agyAccountCache.at;
    const cooldownRemainingSec = Math.max(0, Math.ceil((AGY_MANUAL_COOLDOWN_MS - elapsed) / 1000));
    if (!forceRefresh && elapsed < AGY_ACCOUNT_TTL_MS) {
      return {
        ...agyAccountCache.value,
        fromCache: true,
        cooldownRemainingSec,
        useG1Credits,
      };
    }
    if (forceRefresh && elapsed < AGY_MANUAL_COOLDOWN_MS) {
      return {
        ...agyAccountCache.value,
        fromCache: true,
        cooldownRemainingSec,
        useG1Credits,
      };
    }
  }

  if (!forceRefresh && !agyAccountCache && !options?.runner && !agyAccountInflight) {
    const exe = resolveAgyEntry();
    if (exe) {
      const store = loadAgyAccountsCache(options?.accountsCachePath);
      const activeEntry =
        store.accounts.find((a) => a.isActive) ||
        (store.activeAccountId ? store.accounts.find((a) => a.accountId === store.activeAccountId) : undefined);
      const currentIdentity = detectCurrentAgyAccountIdentity(options?.cliDirPath);
      const emailMatches =
        !currentIdentity?.email ||
        activeEntry?.accountId === currentIdentity.email.toLowerCase();
      if (activeEntry && activeEntry.quotas.length > 0 && emailMatches) {
        const hist = loadAgyUsageHistory(options?.historyPath).entries;
        const staleQuotas = attachDeltaPoints(
          activeEntry.quotas.map((q) => ({
            quotaKey: q.quotaKey,
            label: q.label,
            remainingPct: q.remainingPct,
            resetAt: q.resetAt,
            resetState: classifyResetState(q.remainingPct, q.resetAt, now),
            deltaPoints: null,
          })),
          hist
        );
        const staleStatus: AgyAccountStatus = {
          accountState: 'authenticated',
          accountEmail: activeEntry.accountId.includes('@') ? activeEntry.displayName : null,
          installed: true,
          loggedIn: true,
          checkedAt: activeEntry.lastCheckedAt || new Date(now).toISOString(),
          fromCache: true,
          cooldownRemainingSec: 0,
          useG1Credits,
          usageLines: [],
          quotas: staleQuotas,
        };
        agyAccountCache = { at: 0, value: staleStatus };
        void getAgyAccountStatus(true, options).catch(() => {});
        return staleStatus;
      }
    }
  }

  if (agyAccountInflight) return agyAccountInflight;

  agyAccountInflight = (async (): Promise<AgyAccountStatus> => {
    const exe = options?.runner ? 'agy' : resolveAgyEntry();
    const checkedAt = new Date(now).toISOString();
    if (!exe) {
      return {
        accountState: 'not_installed',
        installed: false,
        loggedIn: false,
        checkedAt,
        fromCache: false,
        cooldownRemainingSec: 0,
        useG1Credits,
        usageLines: [],
        quotas: [],
        error: 'agy.exe not found',
      };
    }
    try {
      const t0 = Date.now();
      const stdout = options?.runner
        ? await options.runner()
        : (await execFileAsync(exe, ['usage'], { timeout: 10_000, windowsHide: true })).stdout;
      if (!options?.runner) {
        logger.perf('agy.usage', Date.now() - t0);
      }
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const isLoggedOut =
        lines.length > 0 && lines.some((l) => /not logged in|please log in|authenticate/i.test(l));
      if (isLoggedOut) {
        if (!options?.runner || options?.accountsCachePath) {
          markAgyAccountsLoggedOut(options?.accountsCachePath);
        }
        return {
          accountState: 'logged_out',
          installed: true,
          loggedIn: false,
          checkedAt,
          fromCache: false,
          cooldownRemainingSec: 0,
          useG1Credits,
          usageLines: lines,
          quotas: [],
        };
      }
      const parsedQuotas = parseAgyUsageLines(lines, now);
      if (parsedQuotas.length === 0) {
        return {
          accountState: 'unavailable',
          installed: true,
          loggedIn: false,
          checkedAt,
          fromCache: false,
          cooldownRemainingSec: 0,
          useG1Credits,
          usageLines: lines,
          quotas: [],
          error: 'Không đọc được dữ liệu quota từ agy usage (malformed output).',
        };
      }
      const entries = appendAgyUsageHistory(parsedQuotas, options?.historyPath, checkedAt);
      const quotasWithDelta = attachDeltaPoints(parsedQuotas, entries);
      const identity =
        !options?.runner || options?.cliDirPath
          ? detectCurrentAgyAccountIdentity(options?.cliDirPath)
          : null;
      if (!options?.runner || options?.accountsCachePath) {
        upsertAgyAccountCache({
          displayName: identity?.email,
          quotas: quotasWithDelta,
          checkedAt,
          filePath: options?.accountsCachePath,
        });
      }
      const res: AgyAccountStatus = {
        accountState: 'authenticated',
        accountEmail: identity?.email ?? null,
        installed: true,
        loggedIn: true,
        checkedAt,
        fromCache: false,
        cooldownRemainingSec: 15,
        useG1Credits,
        usageLines: lines,
        quotas: quotasWithDelta,
      };
      agyAccountCache = { at: now, value: res };
      return res;
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : String(err);
      return {
        accountState: 'unavailable',
        installed: true,
        loggedIn: false,
        checkedAt,
        fromCache: false,
        cooldownRemainingSec: 0,
        useG1Credits,
        usageLines: [],
        quotas: [],
        error: redactTranscriptSecrets(rawErr).slice(0, 300),
      };
    } finally {
      agyAccountInflight = null;
    }
  })();

  return agyAccountInflight;
}

export async function logoutAgyAccount(): Promise<{
  ok: boolean;
  status: AgyAccountStatus;
  accountsCache: AgyAccountsCacheStore;
  message?: string;
}> {
  const exe = resolveAgyEntry();
  if (!exe) {
    throw new Error('Agy CLI chưa được cài đặt');
  }
  const { stdout, stderr } = await execFileAsync(exe, ['logout'], {
    timeout: 10_000,
    windowsHide: true,
  });
  agyAccountCache = null;
  agyModelsCache = null;
  markAgyAccountsLoggedOut();
  const accountsCache = loadAgyAccountsCache();
  const status = await getAgyAccountStatus(true);
  const message = (stdout || stderr || 'Đã đăng xuất tài khoản Google của Agy.').trim();
  return { ok: true, status, accountsCache, message };
}

export async function loginAgyAccount(options?: { switchAccount?: boolean }): Promise<{
  ok: boolean;
  status: AgyAccountStatus;
  accountsCache: AgyAccountsCacheStore;
  message?: string;
}> {
  const exe = resolveAgyEntry();
  if (!exe) {
    throw new Error('Agy CLI chưa được cài đặt');
  }
  if (options?.switchAccount) {
    await execFileAsync(exe, ['logout'], { timeout: 10_000, windowsHide: true }).catch(() => {});
    markAgyAccountsLoggedOut();
  }
  const { stdout, stderr } = await execFileAsync(exe, ['login'], {
    timeout: 120_000,
    windowsHide: true,
  });
  agyAccountCache = null;
  agyModelsCache = null;
  const status = await getAgyAccountStatus(true);
  const accountsCache = loadAgyAccountsCache();
  const emailNote = status.accountEmail ? ` (${status.accountEmail})` : '';
  const message = (stdout || stderr || '').trim() || `Đăng nhập Google thành công${emailNote}.`;
  return { ok: true, status, accountsCache, message };
}

export async function redetectAgyAccount(): Promise<{
  ok: boolean;
  status: AgyAccountStatus;
  accountsCache: AgyAccountsCacheStore;
}> {
  const exe = resolveAgyEntry();
  if (!exe) {
    throw new Error('Agy CLI chưa được cài đặt');
  }
  let cliSignedIn = true;
  try {
    await execFileAsync(exe, ['login', '--status'], {
      timeout: 6_000,
      windowsHide: true,
    });
  } catch {
    cliSignedIn = false;
  }

  agyAccountCache = null;
  if (!cliSignedIn) {
    markAgyAccountsLoggedOut();
    const accountsCache = loadAgyAccountsCache();
    const status: AgyAccountStatus = {
      accountState: 'logged_out',
      accountEmail: null,
      installed: true,
      loggedIn: false,
      checkedAt: new Date().toISOString(),
      fromCache: false,
      cooldownRemainingSec: 0,
      useG1Credits: getAgyCreditsSetting(),
      usageLines: [],
      quotas: [],
    };
    return { ok: true, status, accountsCache };
  }

  const status = await getAgyAccountStatus(true);
  const accountsCache = loadAgyAccountsCache();
  return { ok: true, status, accountsCache };
}

export async function listAgyModels(forceRefresh = false): Promise<AgyModelItem[]> {
  const now = Date.now();
  if (!forceRefresh && agyModelsCache && now - agyModelsCache.at < AGY_MODELS_TTL_MS) {
    return agyModelsCache.value;
  }
  if (!forceRefresh && !agyModelsCache) {
    try {
      if (fs.existsSync(AGY_MODELS_CACHE_FILE)) {
        const disk = JSON.parse(fs.readFileSync(AGY_MODELS_CACHE_FILE, 'utf8')) as {
          at?: number;
          models?: AgyModelItem[];
        };
        if (Array.isArray(disk?.models) && disk.models.length > 0) {
          agyModelsCache = { at: Number(disk.at) || 0, value: disk.models };
          if (now - agyModelsCache.at >= AGY_MODELS_TTL_MS && !agyModelsInflight) {
            void listAgyModels(true).catch(() => {});
          }
          return disk.models;
        }
      }
    } catch {
      // Ignore disk cache read errors
    }
  }
  if (agyModelsInflight) return agyModelsInflight;

  agyModelsInflight = (async (): Promise<AgyModelItem[]> => {
    const exe = resolveAgyEntry();
    if (!exe) return [];
    const t0 = Date.now();
    try {
      const { stdout } = await execFileAsync(exe, ['models'], { timeout: 8000, windowsHide: true });
      logger.perf('agy.models', Date.now() - t0);
      const models: AgyModelItem[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || /^fetching/i.test(trimmed)) continue;
        const parts = trimmed.split('\t');
        if (parts.length >= 2) {
          models.push({ id: parts[0].trim(), label: parts.slice(1).join(' ').trim() });
        } else {
          models.push({ id: trimmed, label: trimmed });
        }
      }
      const savedAt = Date.now();
      agyModelsCache = { at: savedAt, value: models };
      try {
        atomicWriteJsonFile(AGY_MODELS_CACHE_FILE, { at: savedAt, models });
      } catch {
        // Ignore disk cache write errors
      }
      return models;
    } catch {
      return agyModelsCache?.value ?? [];
    } finally {
      agyModelsInflight = null;
    }
  })();

  return agyModelsInflight;
}

export function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatDateMinute(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function extractBrainTitle(brainDir: string, id: string): string {
  for (const name of ['task.md', 'implementation_plan.md', 'walkthrough.md']) {
    const filePath = path.join(brainDir, id, name);
    try {
      if (!fs.existsSync(filePath)) continue;
      const head = fs.readFileSync(filePath, 'utf8').slice(0, 512);
      const heading = head.match(/^#\s+(.+)$/m);
      if (heading?.[1]?.trim()) {
        return `IDE · ${heading[1].trim().slice(0, 48)}`;
      }
    } catch {
      // ignore unreadable brain file
    }
  }
  return `IDE · ${id.slice(0, 8)}`;
}

interface IdeSummaryEntry {
  title: string;
  hasExplicitTitle: boolean;
  modified?: string;
  workspace?: string;
  workspacePaths?: string[];
  stepCount?: number;
}

function formatDbTimestamp(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Normalize SQLite datetime like "2026-12-03 06:03:06.865111+00:00" -> ISO
  const isoLike = s.includes('T') ? s : s.replace(' ', 'T');
  const parsed = Date.parse(isoLike);
  if (!Number.isNaN(parsed)) {
    return formatDateMinute(new Date(parsed));
  }
  return s.slice(0, 16).replace('T', ' ');
}

function readIdeSummaryMap(baseDir: string): Map<string, IdeSummaryEntry> {
  const map = new Map<string, IdeSummaryEntry>();
  const dbPath = path.join(baseDir, 'conversation_summaries.db');
  const brainDir = path.join(baseDir, 'brain');
  if (!fs.existsSync(dbPath)) return map;
  let db: { prepare: (sql: string) => { all: () => unknown[] }; close: () => void } | null = null;
  try {
    const sqlite = requireFromHere('node:sqlite') as {
      DatabaseSync: new (
        path: string,
        opts?: { readOnly?: boolean }
      ) => { prepare: (sql: string) => { all: () => unknown[] }; close: () => void };
    };
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris FROM conversation_summaries"
      )
      .all() as Array<{
      conversation_id: string;
      title: string;
      preview: string;
      step_count: number;
      last_modified_time: string;
      workspace_uris: string;
    }>;
    for (const row of rows) {
      const id = String(row.conversation_id || '').toLowerCase();
      if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
      const explicitTitle = (row.title || '').trim();
      const previewTitle = (row.preview || '').trim();
      const rawTitle = explicitTitle || previewTitle || extractBrainTitle(brainDir, id);

      let workspace = '';
      const workspacePaths: string[] = [];
      try {
        const uris = JSON.parse(row.workspace_uris || '[]') as string[];
        for (const uri of uris) {
          if (typeof uri !== 'string' || !uri.trim()) continue;
          const norm = normalizeWorkspacePath(uri);
          if (norm && !workspacePaths.includes(norm)) {
            workspacePaths.push(norm);
          }
        }
        if (workspacePaths[0]) {
          workspace = workspacePaths[0].split('/').filter(Boolean).pop() || '';
        }
      } catch {
        // ignore invalid workspace_uris
      }
      const mod = formatDbTimestamp(row.last_modified_time);
      map.set(id, {
        title: rawTitle,
        hasExplicitTitle: Boolean(explicitTitle),
        modified: mod || undefined,
        workspace,
        workspacePaths: workspacePaths.length > 0 ? workspacePaths : undefined,
        stepCount: typeof row.step_count === 'number' ? row.step_count : undefined,
      });
    }
  } catch {
    // Fallback gracefully if SQLite file is locked or unavailable
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close error
    }
  }
  return map;
}

function readProtoVarint(buf: Buffer, pos: number): [number, number] {
  let val = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = BigInt(buf[pos++]);
    val |= (b & 0x7fn) << shift;
    if (!(b & 0x80n)) break;
    shift += 7n;
  }
  return [Number(val), pos];
}

function walkProtoFields(
  buf: Buffer,
  onField: (field: number, wireType: number, value: number | Buffer) => void
): void {
  let p = 0;
  while (p < buf.length) {
    const [tag, p1] = readProtoVarint(buf, p);
    p = p1;
    const field = tag >> 3;
    const wt = tag & 7;
    if (wt === 0) {
      const [v, p2] = readProtoVarint(buf, p);
      p = p2;
      onField(field, wt, v);
    } else if (wt === 2) {
      const [l, p2] = readProtoVarint(buf, p);
      if (l < 0 || p2 + l > buf.length) break;
      const slice = buf.subarray(p2, p2 + l);
      p = p2 + l;
      onField(field, wt, slice);
    } else if (wt === 1) {
      p += 8;
    } else if (wt === 5) {
      p += 4;
    } else {
      break;
    }
  }
}

function readPinnedConversationIds(baseDir: string): Set<string> {
  const pinned = new Set<string>();
  const hubPath = path.join(baseDir, 'agyhub_summaries_proto.pb');
  if (!fs.existsSync(hubPath)) return pinned;
  try {
    const hub = fs.readFileSync(hubPath);
    let pos = 0;
    while (pos < hub.length) {
      if (hub[pos] !== 0x0a) break;
      const [len, p1] = readProtoVarint(hub, pos + 1);
      if (len < 0 || p1 + len > hub.length) break;
      const rec = hub.subarray(p1, p1 + len);
      pos = p1 + len;

      let id = '';
      let isPinned = false;
      walkProtoFields(rec, (f, wt, val) => {
        if (f === 1 && wt === 2 && Buffer.isBuffer(val)) {
          id = val.toString('utf8');
        } else if (f === 2 && wt === 2 && Buffer.isBuffer(val)) {
          walkProtoFields(val, (sf, swt, sval) => {
            if (sf === 17 && swt === 2 && Buffer.isBuffer(sval)) {
              walkProtoFields(sval, (tf, twt, tval) => {
                if (tf === 25 && twt === 0 && tval === 1) isPinned = true;
              });
            }
          });
        }
      });
      if (isPinned && id) {
        pinned.add(id.toLowerCase());
      }
    }
  } catch {
    // Ignore unreadable proto hub file
  }
  return pinned;
}

function getDirSizeBytes(dirPath: string): number {
  let total = 0;
  try {
    if (!fs.existsSync(dirPath)) return 0;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        total += fs.statSync(full).size;
      } else if (entry.isDirectory()) {
        total += getDirSizeBytes(full);
      }
    }
  } catch {
    // ignore stat errors
  }
  return total;
}

function readIdeConversations(
  baseDir: string,
  summaryMap: Map<string, IdeSummaryEntry>,
  pinnedIds: Set<string>
): AgyConversationItem[] {
  const convDir = path.join(baseDir, 'conversations');
  const brainDir = path.join(baseDir, 'brain');
  const items: AgyConversationItem[] = [];
  const added = new Set<string>();

  // 1. Add all conversations present in conversation_summaries.db
  for (const [idLower, summary] of summaryMap.entries()) {
    if (!/^[0-9a-f-]{36}$/i.test(idLower) || added.has(idLower)) continue;
    added.add(idLower);
    let totalBytes = 0;
    const pbPath = path.join(convDir, `${idLower}.pb`);
    const dbPath = path.join(convDir, `${idLower}.db`);
    try {
      if (fs.existsSync(pbPath)) totalBytes += fs.statSync(pbPath).size;
      if (fs.existsSync(dbPath)) totalBytes += fs.statSync(dbPath).size;
    } catch {
      // ignore stat error
    }
    totalBytes += getDirSizeBytes(path.join(brainDir, idLower));
    const size =
      totalBytes > 0
        ? formatBytesShort(totalBytes)
        : summary.stepCount
          ? `${summary.stepCount} steps`
          : '0 B';
    items.push({
      id: idLower,
      size,
      modified: summary.modified || '',
      status: 'ide',
      title: summary.title,
      pinned: pinnedIds.has(idLower),
      workspace: summary.workspace || undefined,
      workspacePaths: summary.workspacePaths,
    });
  }

  // 2. Include any remaining .pb files not in conversation_summaries.db
  if (fs.existsSync(convDir)) {
    try {
      for (const dirent of fs.readdirSync(convDir, { withFileTypes: true })) {
        if (!dirent.isFile() || !dirent.name.endsWith('.pb')) continue;
        const id = dirent.name.slice(0, -3);
        const idLower = id.toLowerCase();
        if (!/^[0-9a-f-]{36}$/i.test(id) || added.has(idLower)) continue;
        added.add(idLower);
        try {
          const st = fs.statSync(path.join(convDir, dirent.name));
          const totalBytes = st.size + getDirSizeBytes(path.join(brainDir, id));
          items.push({
            id,
            size: formatBytesShort(totalBytes),
            modified: formatDateMinute(st.mtime),
            status: 'ide',
            title: extractBrainTitle(brainDir, id),
            pinned: pinnedIds.has(idLower),
          });
        } catch {
          // ignore stat error
        }
      }
    } catch {
      // ignore readdir error
    }
  }

  return items;
}

// SQLite, protobuf parsing and recursive brain size calculations run together off the HTTP thread.
export function readIdeIndex(base: string) {
  const summaryMap = readIdeSummaryMap(base);
  const pinnedIds = readPinnedConversationIds(base);
  const items = readIdeConversations(base, summaryMap, pinnedIds);
  return { summaryMap, pinnedIds, items };
}

type IdeIndex = ReturnType<typeof readIdeIndex>;
const pendingIndexes = new Map<string, Promise<IdeIndex>>();

function loadIdeIndex(base: string): Promise<IdeIndex> {
  const pending = pendingIndexes.get(base);
  if (pending) return pending;
  const task = new Promise<IdeIndex>((resolve, reject) => {
    const worker = new Worker(new URL('../../scripts/agy-index.mjs', import.meta.url), {
      workerData: { base, moduleUrl: import.meta.url },
      execArgv: [],
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`Agy index worker exited before responding (${code})`)));
  }).finally(() => pendingIndexes.delete(base));
  pendingIndexes.set(base, task);
  return task;
}

export interface ListAgyConversationsOptions {
  workspace?: string;
  includeAll?: boolean;
  baseDir?: string;
  skipCli?: boolean;
  trashDir?: string;
  deletedFile?: string;
}

export async function listAgyConversations(
  options: ListAgyConversationsOptions = {}
): Promise<AgyConversationItem[]> {
  const base = options.baseDir || getAntigravityBaseDir();
  const exe = options.skipCli ? null : resolveAgyEntry();
  const { summaryMap, pinnedIds, items } = await loadIdeIndex(base);
  const byId = new Map<string, AgyConversationItem>();

  if (exe) {
    try {
      let stdoutLines: string[];
      if (agyConvsCliCache && Date.now() - agyConvsCliCache.at < AGY_CONVS_TTL_MS) {
        stdoutLines = agyConvsCliCache.lines;
      } else {
        if (!agyConvsCliInflight) {
          agyConvsCliInflight = execFileAsync(
            exe,
            ['conversations', 'list', '--limit', '0', '--sort', 'age'],
            { timeout: 8000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
          )
            .then(({ stdout }) => {
              const lines = stdout.split(/\r?\n/);
              agyConvsCliCache = { at: Date.now(), lines };
              return lines;
            })
            .finally(() => {
              agyConvsCliInflight = null;
            });
        }
        stdoutLines = await agyConvsCliInflight;
      }
      for (const line of stdoutLines) {
        const m = line.match(/^([0-9a-f-]{36})\s+(\S+\s+\S+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s+(.*)$/i);
        if (m) {
          const idLower = m[1].toLowerCase();
          const summary = summaryMap.get(idLower);
          const cliModified = m[3];
          const sumModified = summary?.modified || '';
          const modified = sumModified && sumModified > cliModified ? sumModified : cliModified;
          byId.set(idLower, {
            id: idLower,
            size: m[2],
            modified,
            status: m[4],
            title: (summary?.hasExplicitTitle ? summary.title : '') || m[5].trim() || summary?.title || idLower.slice(0, 8),
            pinned: pinnedIds.has(idLower),
            workspace: summary?.workspace || undefined,
            workspacePaths: summary?.workspacePaths,
          });
        }
      }
    } catch {
      // Fallback to IDE directory scan below
    }
  }

  for (const ideItem of items) {
    const key = ideItem.id.toLowerCase();
    if (!byId.has(key)) byId.set(key, ideItem);
  }

  const importedMap = readImportedConversationMeta();
  for (const [rawId, imp] of Object.entries(importedMap)) {
    const idLower = rawId.toLowerCase();
    const existing = byId.get(idLower);
    if (existing) {
      byId.set(idLower, {
        ...existing,
        title: existing.title || imp.title,
        workspace: existing.workspace || imp.workspace,
        workspacePaths: existing.workspacePaths ?? imp.workspacePaths,
        pinned: Boolean(existing.pinned || imp.pinned),
      });
    } else {
      byId.set(idLower, { ...imp, id: idLower });
    }
  }

  const aliases = loadConversationAliases();
  for (const [idLower, item] of byId.entries()) {
    const customTitle = aliases[idLower];
    if (customTitle) {
      byId.set(idLower, { ...item, title: customTitle });
    }
  }

  const trashedIds = readTrashedConversationIds(options.trashDir || CONVERSATION_TRASH_DIR);
  const deletedIds = loadDeletedConversationIds(options.deletedFile || DELETED_CONVERSATIONS_FILE);

  let merged = Array.from(byId.values()).filter((item) => {
    const idLower = item.id.toLowerCase();
    return !trashedIds.has(idLower) && !deletedIds.has(idLower);
  });

  if (options.workspace && !options.includeAll) {
    const normTarget = normalizeWorkspacePath(options.workspace);
    const targetBase = normTarget.split('/').filter(Boolean).pop() || '';
    if (normTarget) {
      merged = merged.filter((item) => {
        if (item.workspacePaths && item.workspacePaths.length > 0) {
          return item.workspacePaths.includes(normTarget);
        }
        return Boolean(targetBase && (item.workspace || '').toLowerCase() === targetBase.toLowerCase());
      });
    }
  }

  merged.sort((a, b) => {
    const pDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pDiff !== 0) return pDiff;
    return (b.modified || '').localeCompare(a.modified || '');
  });
  return merged;
}

export function renameAgyConversation(rawId: string, rawTitle: string): { id: string; title: string } {
  const id = rawId.trim().toLowerCase();
  if (!/^[0-9a-f-]{8,64}$/.test(id)) {
    throw new Error('INVALID_CONVERSATION_ID');
  }
  const title = rawTitle.trim().slice(0, 120);
  const aliases = loadConversationAliases();
  if (title) {
    aliases[id] = title;
  } else {
    delete aliases[id];
  }
  saveConversationAliases(aliases);
  return { id, title };
}

export async function getAgyConversationDetail(rawId: string): Promise<{
  id: string;
  title: string;
  workspace?: string;
  workspacePaths?: string[];
  modified?: string;
  status?: string;
  size?: string;
  pinned?: boolean;
  preview?: string;
}> {
  const id = rawId.trim().toLowerCase();
  if (!/^[0-9a-f-]{8,64}$/.test(id)) {
    throw new Error('INVALID_CONVERSATION_ID');
  }
  const all = await listAgyConversations({ includeAll: true, skipCli: true });
  const item = all.find((c) => c.id.toLowerCase() === id);
  const base = getAntigravityBaseDir();
  const brainDir = path.join(base, 'brain', id);
  let preview = '';
  if (fs.existsSync(brainDir)) {
    const candidates = [
      path.join(brainDir, 'task.md'),
      path.join(brainDir, 'walkthrough.md'),
      path.join(brainDir, 'implementation_plan.md'),
      path.join(brainDir, '.system_generated', 'logs', 'overview.txt'),
    ];
    for (const f of candidates) {
      try {
        if (fs.existsSync(f)) {
          const text = fs.readFileSync(f, 'utf8').trim();
          if (text) {
            preview = text.slice(0, 1500);
            break;
          }
        }
      } catch {
        // ignore
      }
    }
  }
  return {
    id,
    title: item?.title || id.slice(0, 8),
    workspace: item?.workspace,
    workspacePaths: item?.workspacePaths,
    modified: item?.modified,
    status: item?.status,
    size: item?.size,
    pinned: item?.pinned,
    preview,
  };
}

export const CONVERSATION_TRASH_DIR = path.join(APP_DATA_DIR, 'trash', 'conversations');
export const DELETED_CONVERSATIONS_FILE = path.join(APP_DATA_DIR, 'deleted_agy_conversations.json');
const CONVERSATION_TRASH_RETENTION_MS = 30 * 86_400_000;

function readTrashedConversationIds(trashRoot = CONVERSATION_TRASH_DIR): Set<string> {
  const ids = new Set<string>();
  try {
    if (!fs.existsSync(trashRoot)) return ids;
    for (const dirent of fs.readdirSync(trashRoot, { withFileTypes: true })) {
      if (dirent.isDirectory()) {
        ids.add(dirent.name.toLowerCase());
      }
    }
  } catch {
    // ignore readdir errors
  }
  return ids;
}

function loadDeletedConversationIds(filePath = DELETED_CONVERSATIONS_FILE): Set<string> {
  try {
    if (!fs.existsSync(filePath)) return new Set();
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (Array.isArray(parsed)) {
      return new Set(parsed.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
    }
  } catch {
    // ignore parse error
  }
  return new Set();
}

function saveDeletedConversationIds(ids: Set<string>, filePath = DELETED_CONVERSATIONS_FILE): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(Array.from(ids), null, 2), 'utf8');
  } catch {
    // ignore write error
  }
}

function addDeletedConversationIds(newIds: string[], filePath = DELETED_CONVERSATIONS_FILE): void {
  if (newIds.length === 0) return;
  const current = loadDeletedConversationIds(filePath);
  let changed = false;
  for (const raw of newIds) {
    const id = raw.trim().toLowerCase();
    if (id && !current.has(id)) {
      current.add(id);
      changed = true;
    }
  }
  if (changed) saveDeletedConversationIds(current, filePath);
}

function removeDeletedConversationId(rawId: string, filePath = DELETED_CONVERSATIONS_FILE): void {
  const id = rawId.trim().toLowerCase();
  if (!id) return;
  const current = loadDeletedConversationIds(filePath);
  if (current.delete(id)) {
    saveDeletedConversationIds(current, filePath);
  }
}

export interface TrashedConversationItem {
  id: string;
  title: string;
  size: string;
  deletedAt: string;
  expiresAt: string;
  daysLeft: number;
  workspace?: string;
}

function movePathSafe(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY') {
      fs.cpSync(src, dest, { recursive: true, force: true });
      try {
        fs.rmSync(src, { recursive: true, force: true });
      } catch {
        // Ignore locked file removal error on Windows
      }
    } else {
      throw err;
    }
  }
}

export function purgeExpiredConversationTrash(
  trashRoot = CONVERSATION_TRASH_DIR,
  nowMs = Date.now(),
  deletedFile = DELETED_CONVERSATIONS_FILE
): number {
  let purged = 0;
  const purgedIds: string[] = [];
  try {
    if (!fs.existsSync(trashRoot)) return 0;
    for (const dirent of fs.readdirSync(trashRoot, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const itemDir = path.join(trashRoot, dirent.name);
      const metaPath = path.join(itemDir, 'meta.json');
      let expired = false;
      try {
        if (fs.existsSync(metaPath)) {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { expiresAt?: string; deletedAt?: string };
          const expMs = meta.expiresAt ? Date.parse(meta.expiresAt) : Date.parse(meta.deletedAt || '') + CONVERSATION_TRASH_RETENTION_MS;
          if (Number.isFinite(expMs) && nowMs >= expMs) {
            expired = true;
          }
        } else {
          const st = fs.statSync(itemDir);
          if (nowMs - st.mtimeMs >= CONVERSATION_TRASH_RETENTION_MS) {
            expired = true;
          }
        }
      } catch {
        // ignore stat/parse errors
      }
      if (expired) {
        fs.rmSync(itemDir, { recursive: true, force: true });
        purgedIds.push(dirent.name.toLowerCase());
        purged++;
      }
    }
    if (purgedIds.length > 0) {
      addDeletedConversationIds(purgedIds, deletedFile);
    }
  } catch {
    // ignore readdir errors
  }
  return purged;
}

function getAntigravityCliBaseDir(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli');
}

function moveConversationToTrash(
  id: string,
  base = getAntigravityBaseDir(),
  trashRoot = CONVERSATION_TRASH_DIR,
  aliases = loadConversationAliases(),
  summaryMap?: Map<string, IdeSummaryEntry>,
  importedMap?: Record<string, AgyConversationItem>,
  cliBase?: string
): { moved: boolean; aliasRemoved: boolean; importedRemoved: boolean } {
  const pbFile = path.join(base, 'conversations', `${id}.pb`);
  const dbFile = path.join(base, 'conversations', `${id}.db`);
  const brainDir = path.join(base, 'brain', id);
  const hasPb = fs.existsSync(pbFile);
  const hasDb = fs.existsSync(dbFile);
  const hasBrain = fs.existsSync(brainDir);

  const cliPbFile = cliBase ? path.join(cliBase, 'conversations', `${id}.pb`) : '';
  const cliDbFile = cliBase ? path.join(cliBase, 'conversations', `${id}.db`) : '';
  const cliBrainDir = cliBase ? path.join(cliBase, 'brain', id) : '';
  const hasCliPb = Boolean(cliPbFile && fs.existsSync(cliPbFile));
  const hasCliDb = Boolean(cliDbFile && fs.existsSync(cliDbFile));
  const hasCliBrain = Boolean(cliBrainDir && fs.existsSync(cliBrainDir));

  const aliasTitle = aliases[id];
  const resolvedSummaryMap = summaryMap ?? readIdeSummaryMap(base);
  const summary = resolvedSummaryMap.get(id);
  const importedItem = importedMap?.[id];
  let aliasRemoved = false;
  let importedRemoved = false;

  if (!hasPb && !hasDb && !hasBrain && !hasCliPb && !hasCliDb && !hasCliBrain && !aliasTitle && !summary && !importedItem) {
    return { moved: false, aliasRemoved: false, importedRemoved: false };
  }

  const title =
    aliasTitle ||
    summary?.title ||
    importedItem?.title ||
    extractBrainTitle(path.join(base, 'brain'), id) ||
    (cliBase ? extractBrainTitle(path.join(cliBase, 'brain'), id) : '') ||
    id.slice(0, 8);
  const nowMs = Date.now();
  const deletedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + CONVERSATION_TRASH_RETENTION_MS).toISOString();

  const trashItemDir = path.join(trashRoot, id);
  if (fs.existsSync(trashItemDir)) {
    fs.rmSync(trashItemDir, { recursive: true, force: true });
  }
  fs.mkdirSync(trashItemDir, { recursive: true });

  if (hasPb) movePathSafe(pbFile, path.join(trashItemDir, `${id}.pb`));
  if (hasDb) movePathSafe(dbFile, path.join(trashItemDir, `${id}.db`));
  if (hasBrain) movePathSafe(brainDir, path.join(trashItemDir, 'brain'));
  if (hasCliPb) movePathSafe(cliPbFile, path.join(trashItemDir, `cli_${id}.pb`));
  if (hasCliDb) movePathSafe(cliDbFile, path.join(trashItemDir, `cli_${id}.db`));
  if (hasCliBrain) movePathSafe(cliBrainDir, path.join(trashItemDir, 'cli_brain'));
  if (aliasTitle) {
    delete aliases[id];
    aliasRemoved = true;
  }
  if (importedItem && importedMap) {
    delete importedMap[id];
    importedRemoved = true;
  }

  fs.writeFileSync(
    path.join(trashItemDir, 'meta.json'),
    JSON.stringify(
      {
        id,
        title,
        workspace: summary?.workspace || importedItem?.workspace || '',
        aliasTitle: aliasTitle || '',
        importedItem: importedItem || undefined,
        deletedAt,
        expiresAt,
      },
      null,
      2
    ),
    'utf8'
  );

  return { moved: true, aliasRemoved, importedRemoved };
}

export function deleteAgyConversation(
  rawId: string,
  options?: { baseDir?: string; trashDir?: string; deletedFile?: string }
): { id: string; deleted: boolean } {
  const id = rawId.trim().toLowerCase();
  if (!/^[0-9a-f-]{8,64}$/.test(id)) {
    throw new Error('INVALID_CONVERSATION_ID');
  }
  const base = options?.baseDir || getAntigravityBaseDir();
  const cliBase = options?.baseDir ? undefined : getAntigravityCliBaseDir();
  const trashDir = options?.trashDir || CONVERSATION_TRASH_DIR;
  const deletedFile = options?.deletedFile || DELETED_CONVERSATIONS_FILE;
  purgeExpiredConversationTrash(trashDir, Date.now(), deletedFile);

  const aliases = loadConversationAliases();
  const summaryMap = readIdeSummaryMap(base);
  const importedMap = readImportedConversationMeta();
  const { moved, aliasRemoved, importedRemoved } = moveConversationToTrash(
    id,
    base,
    trashDir,
    aliases,
    summaryMap,
    importedMap,
    cliBase
  );
  if (aliasRemoved) {
    saveConversationAliases(aliases);
  }
  if (importedRemoved) {
    const impPath = getImportedMetaPath();
    fs.mkdirSync(path.dirname(impPath), { recursive: true });
    fs.writeFileSync(impPath, JSON.stringify(importedMap, null, 2), 'utf8');
  }

  agyConvsCliCache = null;
  return { id, deleted: moved };
}

export function deleteAgyConversationsBatch(
  rawIds: string[],
  options?: { baseDir?: string; trashDir?: string; deletedFile?: string }
): { deletedIds: string[]; count: number } {
  const uniqueIds = Array.from(
    new Set(rawIds.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))
  ).slice(0, 500);

  const base = options?.baseDir || getAntigravityBaseDir();
  const cliBase = options?.baseDir ? undefined : getAntigravityCliBaseDir();
  const trashDir = options?.trashDir || CONVERSATION_TRASH_DIR;
  const deletedFile = options?.deletedFile || DELETED_CONVERSATIONS_FILE;
  purgeExpiredConversationTrash(trashDir, Date.now(), deletedFile);

  const aliases = loadConversationAliases();
  const summaryMap = readIdeSummaryMap(base);
  const importedMap = readImportedConversationMeta();
  let aliasesChanged = false;
  let importedChanged = false;
  const deletedIds: string[] = [];

  for (const id of uniqueIds) {
    if (!/^[0-9a-f-]{8,64}$/.test(id)) continue;
    try {
      const { moved, aliasRemoved, importedRemoved } = moveConversationToTrash(
        id,
        base,
        trashDir,
        aliases,
        summaryMap,
        importedMap,
        cliBase
      );
      if (aliasRemoved) aliasesChanged = true;
      if (importedRemoved) importedChanged = true;
      if (moved) deletedIds.push(id);
    } catch {
      // Skip locked item and continue batch
    }
  }

  if (aliasesChanged) {
    saveConversationAliases(aliases);
  }
  if (importedChanged) {
    const impPath = getImportedMetaPath();
    fs.mkdirSync(path.dirname(impPath), { recursive: true });
    fs.writeFileSync(impPath, JSON.stringify(importedMap, null, 2), 'utf8');
  }
  agyConvsCliCache = null;
  return { deletedIds, count: deletedIds.length };
}

export function listTrashedAgyConversations(trashRoot = CONVERSATION_TRASH_DIR): TrashedConversationItem[] {
  purgeExpiredConversationTrash(trashRoot);
  if (!fs.existsSync(trashRoot)) return [];
  const nowMs = Date.now();
  const items: TrashedConversationItem[] = [];
  for (const dirent of fs.readdirSync(trashRoot, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const id = dirent.name.toLowerCase();
    const itemDir = path.join(trashRoot, dirent.name);
    const metaPath = path.join(itemDir, 'meta.json');
    let title = id.slice(0, 8);
    let workspace = '';
    let deletedAt = '';
    let expiresAt = '';
    try {
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
          title?: string;
          workspace?: string;
          deletedAt?: string;
          expiresAt?: string;
        };
        if (meta.title) title = meta.title;
        if (meta.workspace) workspace = meta.workspace;
        if (meta.deletedAt) deletedAt = meta.deletedAt;
        if (meta.expiresAt) expiresAt = meta.expiresAt;
      }
    } catch {
      // ignore
    }
    const expMs = expiresAt ? Date.parse(expiresAt) : nowMs + CONVERSATION_TRASH_RETENTION_MS;
    const daysLeft = Math.max(0, Math.ceil((expMs - nowMs) / 86_400_000));
    const bytes = getDirSizeBytes(itemDir);
    items.push({
      id,
      title,
      size: formatBytesShort(bytes),
      deletedAt,
      expiresAt,
      daysLeft,
      workspace: workspace || undefined,
    });
  }
  items.sort((a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || ''));
  return items;
}

export function restoreTrashedAgyConversation(
  rawId: string,
  options?: { baseDir?: string; trashDir?: string; deletedFile?: string }
): { id: string; restored: boolean } {
  const id = rawId.trim().toLowerCase();
  if (!/^[0-9a-f-]{8,64}$/.test(id)) {
    throw new Error('INVALID_CONVERSATION_ID');
  }
  const base = options?.baseDir || getAntigravityBaseDir();
  const cliBase = options?.baseDir ? undefined : getAntigravityCliBaseDir();
  const trashDir = options?.trashDir || CONVERSATION_TRASH_DIR;
  const deletedFile = options?.deletedFile || DELETED_CONVERSATIONS_FILE;
  const itemDir = path.join(trashDir, id);
  if (!fs.existsSync(itemDir)) {
    return { id, restored: false };
  }

  const pbSrc = path.join(itemDir, `${id}.pb`);
  const dbSrc = path.join(itemDir, `${id}.db`);
  const brainSrc = path.join(itemDir, 'brain');
  const cliPbSrc = path.join(itemDir, `cli_${id}.pb`);
  const cliDbSrc = path.join(itemDir, `cli_${id}.db`);
  const cliBrainSrc = path.join(itemDir, 'cli_brain');
  let restored = false;

  if (fs.existsSync(pbSrc)) {
    movePathSafe(pbSrc, path.join(base, 'conversations', `${id}.pb`));
    restored = true;
  }
  if (fs.existsSync(dbSrc)) {
    movePathSafe(dbSrc, path.join(base, 'conversations', `${id}.db`));
    restored = true;
  }
  if (fs.existsSync(brainSrc)) {
    movePathSafe(brainSrc, path.join(base, 'brain', id));
    restored = true;
  }
  if (cliBase && fs.existsSync(cliPbSrc)) {
    movePathSafe(cliPbSrc, path.join(cliBase, 'conversations', `${id}.pb`));
    restored = true;
  }
  if (cliBase && fs.existsSync(cliDbSrc)) {
    movePathSafe(cliDbSrc, path.join(cliBase, 'conversations', `${id}.db`));
    restored = true;
  }
  if (cliBase && fs.existsSync(cliBrainSrc)) {
    movePathSafe(cliBrainSrc, path.join(cliBase, 'brain', id));
    restored = true;
  }

  const metaPath = path.join(itemDir, 'meta.json');
  try {
    if (fs.existsSync(metaPath)) {
      restored = true;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        aliasTitle?: string;
        importedItem?: AgyConversationItem;
      };
      if (meta.aliasTitle) {
        const aliases = loadConversationAliases();
        aliases[id] = meta.aliasTitle;
        saveConversationAliases(aliases);
      }
      if (meta.importedItem) {
        const importedMap = readImportedConversationMeta();
        importedMap[id] = meta.importedItem;
        const impPath = getImportedMetaPath();
        fs.mkdirSync(path.dirname(impPath), { recursive: true });
        fs.writeFileSync(impPath, JSON.stringify(importedMap, null, 2), 'utf8');
      }
    }
  } catch {
    // ignore
  }

  removeDeletedConversationId(id, deletedFile);
  fs.rmSync(itemDir, { recursive: true, force: true });
  agyConvsCliCache = null;
  return { id, restored };
}

export function emptyAgyConversationTrash(
  rawId?: string,
  trashDir = CONVERSATION_TRASH_DIR,
  deletedFile = DELETED_CONVERSATIONS_FILE
): { removedCount: number } {
  if (!fs.existsSync(trashDir)) return { removedCount: 0 };
  if (rawId) {
    const id = rawId.trim().toLowerCase();
    if (!/^[0-9a-f-]{8,64}$/.test(id)) throw new Error('INVALID_CONVERSATION_ID');
    const itemDir = path.join(trashDir, id);
    if (!fs.existsSync(itemDir)) return { removedCount: 0 };
    fs.rmSync(itemDir, { recursive: true, force: true });
    addDeletedConversationIds([id], deletedFile);
    agyConvsCliCache = null;
    return { removedCount: 1 };
  }
  let removedCount = 0;
  const removedIds: string[] = [];
  for (const dirent of fs.readdirSync(trashDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    fs.rmSync(path.join(trashDir, dirent.name), { recursive: true, force: true });
    removedIds.push(dirent.name.toLowerCase());
    removedCount++;
  }
  if (removedIds.length > 0) {
    addDeletedConversationIds(removedIds, deletedFile);
  }
  agyConvsCliCache = null;
  return { removedCount };
}

export type AgyHandoffErrorCode =
  | 'AGY_NOT_INSTALLED'
  | 'INVALID_CONVERSATION_ID'
  | 'AGY_CONVERSATION_NOT_FOUND'
  | 'AGY_HANDOFF_TIMEOUT'
  | 'AGY_HANDOFF_FAILED'
  | 'EMPTY_AGY_SUMMARY';

export class AgyHandoffError extends Error {
  readonly code: AgyHandoffErrorCode;
  readonly statusCode: number;

  constructor(code: AgyHandoffErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = 'AgyHandoffError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function classifyAgyHandoffError(err: unknown): AgyHandoffError {
  if (err instanceof AgyHandoffError) return err;

  const obj = (err && typeof err === 'object' ? err : {}) as {
    message?: string;
    stderr?: string;
    stdout?: string;
    code?: string | number;
    killed?: boolean;
  };

  const combined = `${obj.stderr || ''}\n${obj.stdout || ''}\n${obj.message || String(err)}`.toLowerCase();

  if (
    combined.includes('trajectory not found') ||
    combined.includes('conversation not found') ||
    combined.includes('no such conversation')
  ) {
    return new AgyHandoffError(
      'AGY_CONVERSATION_NOT_FOUND',
      'Conversation đã chọn không còn tồn tại hoặc chưa được đồng bộ trong Agy CLI.',
      404
    );
  }

  if (obj.code === 'ETIMEDOUT' || obj.killed || combined.includes('timed out')) {
    return new AgyHandoffError(
      'AGY_HANDOFF_TIMEOUT',
      'Trích xuất ngữ cảnh từ Agy bị quá thời gian chờ.',
      504
    );
  }

  if (combined.includes('auth') || combined.includes('login') || combined.includes('unauthorized')) {
    return new AgyHandoffError(
      'AGY_HANDOFF_FAILED',
      'Agy CLI chưa đăng nhập hoặc phiên xác thực đã hết hạn.',
      401
    );
  }

  return new AgyHandoffError(
    'AGY_HANDOFF_FAILED',
    'Không thể trích xuất biên bản Handoff từ Agy CLI.',
    400
  );
}

function cleanUserRequestTag(raw: string): string {
  const userReqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  if (userReqMatch) return userReqMatch[1].trim();
  return raw.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '').trim();
}

function buildBrainHandoffFallback(conversationId: string): string | null {
  const baseDir = process.env.AICLI_AGY_DIR || getAntigravityBaseDir();
  const brainDir = path.join(baseDir, 'brain', conversationId);
  const pbPath = path.join(baseDir, 'conversations', `${conversationId}.pb`);
  const hasBrain = fs.existsSync(brainDir);
  const hasPb = fs.existsSync(pbPath);
  if (!hasBrain && !hasPb) return null;

  const sections: string[] = [];
  if (hasBrain) {
    try {
      const mdFiles = fs
        .readdirSync(brainDir)
        .filter((f) => f.toLowerCase().endsWith('.md'))
        .slice(0, 5);
      for (const docName of mdFiles) {
        const full = path.join(brainDir, docName);
        try {
          const content = fs.readFileSync(full, 'utf8').trim();
          if (content) {
            sections.push(`### ${docName}\n${content.slice(0, 1500)}`);
          }
        } catch {
          // Ignore unreadable brain artifact
        }
      }
    } catch {
      // Ignore unreadable brain dir
    }

    const transcriptPath = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
    if (fs.existsSync(transcriptPath)) {
      try {
        const lines = fs
          .readFileSync(transcriptPath, 'utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const recentTurns: string[] = [];
        for (const line of lines.slice(-120)) {
          try {
            const parsed = JSON.parse(line) as {
              role?: string;
              source?: string;
              type?: string;
              text?: string;
              content?: string;
              response?: string;
              message?: string;
            };
            const typeUpper = (parsed.type || '').toUpperCase();
            const sourceUpper = (parsed.source || '').toUpperCase();
            const roleLower = (parsed.role || '').toLowerCase();

            const isUser =
              roleLower === 'user' || typeUpper === 'USER_INPUT' || sourceUpper === 'USER_EXPLICIT';
            const isAssistant =
              roleLower === 'assistant' ||
              roleLower === 'model' ||
              typeUpper === 'PLANNER_RESPONSE';

            if (!isUser && !isAssistant) continue;
            const rawText = parsed.response || parsed.text || parsed.content || parsed.message || '';
            if (typeof rawText !== 'string') continue;
            const cleanText = isUser ? cleanUserRequestTag(rawText) : rawText.trim();
            if (!cleanText) continue;

            const label = isUser ? 'User' : 'Assistant';
            recentTurns.push(`- **${label}:** ${cleanText.slice(0, 450)}`);
          } catch {
            // Skip malformed JSONL line
          }
        }
        if (recentTurns.length > 0) {
          sections.push(`### Lịch sử trao đổi gần nhất\n${recentTurns.slice(-10).join('\n')}`);
        }
      } catch {
        // Ignore unreadable transcript
      }
    }
  }

  if (sections.length === 0 && !hasPb) return null;
  if (sections.length === 0 && hasPb) {
    sections.push(
      `Conversation \`${conversationId}\` tồn tại ở dạng Antigravity Desktop/IDE (\`.pb\`) nhưng chưa có file tóm tắt Markdown.`
    );
  }
  const combined = `# Handoff Context (Trích xuất từ Antigravity Brain)\n\n${sections.join('\n\n')}`;
  return redactTranscriptSecrets(combined).slice(0, 6000);
}

export async function exportAgyConversationToHandoff(
  conversationId: string,
  workspaceRoot: string,
  guard: WorkspaceGuard,
  runner?: (exe: string, args: string[], cwd: string) => Promise<{ stdout: string; stderr?: string }>
): Promise<{ exported: boolean; content: string }> {
  const exe = runner ? 'agy' : resolveAgyEntry();
  if (!exe) {
    throw new AgyHandoffError('AGY_NOT_INSTALLED', 'Agy CLI chưa được cài đặt trên máy.', 400);
  }
  if (!/^[0-9a-f-]{36}$/i.test(conversationId)) {
    throw new AgyHandoffError('INVALID_CONVERSATION_ID', 'ID conversation không hợp lệ.', 400);
  }

  const prompt =
    'Hãy tổng hợp ngắn gọn biên bản bàn giao từ cuộc hội thoại này (mục tiêu, các file đã sửa, quyết định kỹ thuật, việc còn lại) bằng Markdown để Claude/Codex đọc tiếp.';
  let stdout = '';
  try {
    const res = runner
      ? await runner(exe, ['--conversation', conversationId, '--print', prompt], workspaceRoot)
      : await execFileAsync(exe, ['--conversation', conversationId, '--print', prompt], {
          cwd: workspaceRoot,
          timeout: 60_000,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
        });
    stdout = res.stdout;
  } catch (err) {
    const classified = classifyAgyHandoffError(err);
    if (classified.code === 'AGY_CONVERSATION_NOT_FOUND') {
      const fallback = buildBrainHandoffFallback(conversationId);
      if (fallback) {
        saveHandoffFile(
          workspaceRoot,
          guard,
          `<!-- Exported from Antigravity Brain ${conversationId} -->\n\n${fallback}\n`
        );
        return { exported: true, content: fallback };
      }
    }
    logger.warn('Failed to export Agy conversation for handoff', {
      conversationId,
      code: classified.code,
      detail: redactTranscriptSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300),
    });
    throw classified;
  }

  const clean = stdout.trim();
  if (!clean) {
    throw new AgyHandoffError('EMPTY_AGY_SUMMARY', 'Agy trả về nội dung tóm tắt rỗng.', 400);
  }
  saveHandoffFile(workspaceRoot, guard, `<!-- Exported from Agy conversation ${conversationId} -->\n\n${clean}\n`);
  return { exported: true, content: clean };
}

export interface CliTestResult {
  ok: boolean;
  latencyMs: number;
  output?: string;
  error?: string;
}

function runCommandWithClosedStdin(
  cmd: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const maxBytes = 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${cmd} ${args.join(' ')}`));
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < maxBytes) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < maxBytes) stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error((stderr || stdout || `Command exited with code ${code}`).trim()));
      }
    });
  });
}

export interface ProbeModelsResult {
  ok: boolean;
  latencyMs: number;
  models: string[];
  endpointUsed?: string;
  error?: string;
}

const MAX_PROBE_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB

function validateProbeBaseUrl(rawUrl: string): { ok: true; cleanBase: string } | { ok: false; error: string } {
  const cleanBase = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) {
    return { ok: false, error: 'Base URL không hợp lệ (cần http:// hoặc https://)' };
  }
  let parsed: URL;
  try {
    parsed = new URL(cleanBase);
  } catch {
    return { ok: false, error: 'Base URL không hợp lệ (cần http:// hoặc https://)' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Base URL không hợp lệ (cần http:// hoặc https://)' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host === '169.254.169.254' ||
    host === '100.100.100.200' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:')
  ) {
    return { ok: false, error: 'URL bị chặn vì lý do bảo mật (link-local/metadata endpoint)' };
  }
  return { ok: true, cleanBase };
}

export async function probeModelsEndpoint(options: {
  baseUrl: string;
  apiKey?: string;
  authHeader?: 'bearer' | 'x-api-key' | 'none';
}): Promise<ProbeModelsResult> {
  const check = validateProbeBaseUrl(options.baseUrl);
  if (!check.ok) {
    return { ok: false, latencyMs: 0, models: [], error: check.error };
  }
  const cleanBase = check.cleanBase;

  const headers: Record<string, string> = { Accept: 'application/json' };
  const key = options.apiKey?.trim();
  if (key && options.authHeader !== 'none') {
    if (options.authHeader === 'x-api-key') {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers['Authorization'] = `Bearer ${key}`;
    }
  }

  const candidates = cleanBase.endsWith('/v1')
    ? [`${cleanBase}/models`]
    : [`${cleanBase}/models`, `${cleanBase}/v1/models`, `${cleanBase}/api/tags`];

  const t0 = performance.now();
  let lastError = 'Không thể kết nối tới endpoint';

  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      const latencyMs = Math.round(performance.now() - t0);
      if (!res.ok) {
        lastError = `HTTP ${res.status} (${url})`;
        if (res.status === 401 || res.status === 403) {
          return { ok: false, latencyMs, models: [], endpointUsed: url, error: `Xác thực thất bại: ${lastError}` };
        }
        continue;
      }
      const contentLen = Number(res.headers.get('content-length') || 0);
      if (Number.isFinite(contentLen) && contentLen > MAX_PROBE_RESPONSE_BYTES) {
        return { ok: false, latencyMs, models: [], endpointUsed: url, error: 'Phản hồi endpoint vượt quá giới hạn 2 MB' };
      }
      const rawText = await res.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_PROBE_RESPONSE_BYTES) {
        return { ok: false, latencyMs, models: [], endpointUsed: url, error: 'Phản hồi endpoint vượt quá giới hạn 2 MB' };
      }
      const json = JSON.parse(rawText) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
      const models = Array.from(
        new Set(rawList.map((m) => (m?.id || m?.name || '').trim()).filter(Boolean))
      );
      return { ok: true, latencyMs, models, endpointUsed: url };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    latencyMs: Math.round(performance.now() - t0),
    models: [],
    error: redactTranscriptSecrets(lastError).slice(0, 240),
  };
}

export async function testCliConnection(
  cli: CliId,
  model?: string,
  options?: {
    mode?: 'fast' | 'deep';
    baseUrl?: string;
    apiKey?: string;
    authHeader?: 'bearer' | 'x-api-key' | 'none';
    customCommand?: string;
    customTestArgs?: string[];
    customEnvVars?: Record<string, string>;
  }
): Promise<CliTestResult> {
  if (options?.mode === 'fast') {
    const view = getCliSettingsView();
    const targetUrl =
      options.baseUrl?.trim() ||
      (cli === 'claude'
        ? view.claude.baseUrl || 'https://api.anthropic.com'
        : cli === 'codex'
          ? view.codex.providerBaseUrl || 'https://api.openai.com/v1'
          : '');
    if (targetUrl) {
      const probe = await probeModelsEndpoint({
        baseUrl: targetUrl,
        apiKey: options.apiKey,
        authHeader: options.authHeader ?? (cli === 'claude' ? 'x-api-key' : 'bearer'),
      });
      return {
        ok: probe.ok,
        latencyMs: probe.latencyMs,
        output: probe.ok
          ? `Ping OK (${probe.models.length} models): ${probe.models.slice(0, 6).join(', ')}`
          : undefined,
        error: probe.error,
      };
    }
  }

  const cfg = loadConfig();
  const codexEnvKey = getCliSettingsView().codex.providerEnvKey;
  const extraKeys = ['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];
  if (codexEnvKey && /^[A-Za-z_][A-Za-z0-9_]*$/.test(codexEnvKey)) {
    extraKeys.push(codexEnvKey);
  }
  const env = buildWhitelistedPtyEnv(cfg, extraKeys);
  const t0 = performance.now();

  let cmd = '';
  let args: string[] = [];

  if (cli === 'claude') {
    const resolved = resolveClaudeEntry();
    if (!resolved) return { ok: false, latencyMs: 0, error: 'Claude CLI chưa được cài đặt' };
    const baseArgs = ['-p', 'Reply with just OK', '--output-format', 'text', '--no-session-persistence'];
    if (model?.trim()) baseArgs.push('--model', model.trim());
    if (resolved.mode === 'exe') {
      cmd = resolved.targetPath;
      args = baseArgs;
    } else {
      cmd = 'powershell.exe';
      args = ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', resolved.targetPath, ...baseArgs];
    }
  } else if (cli === 'codex') {
    const resolved = resolveCodexEntry();
    if (!resolved) return { ok: false, latencyMs: 0, error: 'Codex CLI chưa được cài đặt' };
    const baseArgs = ['exec', '--skip-git-repo-check'];
    if (model?.trim()) baseArgs.push('--model', model.trim());
    baseArgs.push('Reply with just OK');
    if (resolved.mode === 'node-js') {
      cmd = process.execPath;
      args = [resolved.targetPath, ...baseArgs];
    } else {
      cmd = 'powershell.exe';
      args = ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', resolved.targetPath, ...baseArgs];
    }
  } else if (cli === 'agy') {
    const exe = resolveAgyEntry();
    if (!exe) return { ok: false, latencyMs: 0, error: 'Agy CLI chưa được cài đặt' };
    cmd = exe;
    args = [];
    if (model?.trim()) args.push('--model', model.trim());
    args.push('--print', 'Reply with just OK');
  } else if (options?.customCommand) {
    const resolved = resolveCustomExecutable(options.customCommand);
    if (!resolved) {
      return { ok: false, latencyMs: 0, error: `Không tìm thấy lệnh "${options.customCommand}"` };
    }
    if (options.customEnvVars) {
      for (const [k, v] of Object.entries(options.customEnvVars)) {
        if (k && typeof v === 'string') env[k] = v;
      }
    }
    const customArgs =
      options.customTestArgs && options.customTestArgs.length > 0 ? options.customTestArgs : ['--version'];
    const lower = resolved.toLowerCase();
    if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
      cmd = process.env.ComSpec || 'cmd.exe';
      args = ['/d', '/c', resolved, ...customArgs];
    } else if (process.platform === 'win32' && lower.endsWith('.ps1')) {
      cmd = 'powershell.exe';
      args = ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', resolved, ...customArgs];
    } else {
      cmd = resolved;
      args = customArgs;
    }
  } else {
    return { ok: false, latencyMs: 0, error: `CLI "${cli}" không hỗ trợ test trực tiếp` };
  }

  try {
    const { stdout, stderr } = await runCommandWithClosedStdin(cmd, args, env, 25_000);
    const latencyMs = Math.round(performance.now() - t0);
    const out = redactTranscriptSecrets((stdout || stderr || 'OK').trim()).slice(0, 240);
    return { ok: true, latencyMs, output: out };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      latencyMs,
      error: redactTranscriptSecrets(rawMsg).slice(0, 300),
    };
  }
}
