import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { CliId, PermissionMode, ReasoningEffort } from '@aiclistudio/shared';

export interface AppConfig {
  port: number;
  host: string;
  autoOpenBrowser: boolean;
  recentWorkspaces: string[];
  allowedRoots: string[];
  envPassthrough: string[];
  maxConcurrentWs: number;
  defaultCli: CliId;
  defaultPermissionMode: PermissionMode;
  defaultReasoningEffort: ReasoningEffort;
  defaultAgyModel: string;
}

export const APP_DATA_DIR = path.join(os.homedir(), '.aiclistudio');
export const RUN_DIR = path.join(APP_DATA_DIR, 'run');
export const CONFIG_FILE = path.join(APP_DATA_DIR, 'config.json');

export const BASE_ENV_WHITELIST = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramData',
  'USERNAME',
  'COMPUTERNAME',
  'NODE_EXTRA_CA_CERTS',
] as const;

export const DEFAULT_CONFIG: AppConfig = {
  port: Number(process.env.AICLI_PORT) || 3456,
  host: '127.0.0.1',
  autoOpenBrowser: true,
  recentWorkspaces: [],
  allowedRoots: [],
  envPassthrough: ['OPENAI_API_KEY', 'CODEX_HOME', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'],
  maxConcurrentWs: 8,
  defaultCli: 'codex',
  defaultPermissionMode: 'default',
  defaultReasoningEffort: 'default',
  defaultAgyModel: '',
};

export function loadConfig(): AppConfig {
  fs.mkdirSync(APP_DATA_DIR, { recursive: true });
  fs.mkdirSync(RUN_DIR, { recursive: true });
  if (!fs.existsSync(CONFIG_FILE)) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf8');
    return { ...DEFAULT_CONFIG };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as Partial<AppConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      host: '127.0.0.1', // Force localhost binding by default
      recentWorkspaces: Array.isArray(raw.recentWorkspaces) ? raw.recentWorkspaces : [],
      allowedRoots: Array.isArray(raw.allowedRoots) ? raw.allowedRoots : [],
      envPassthrough: Array.isArray(raw.envPassthrough) ? raw.envPassthrough : DEFAULT_CONFIG.envPassthrough,
      maxConcurrentWs: Math.max(8, Number(raw.maxConcurrentWs) || DEFAULT_CONFIG.maxConcurrentWs),
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveRecentWorkspace(workspacePath: string): void {
  const cfg = loadConfig();
  const next = [workspacePath, ...cfg.recentWorkspaces.filter((w) => w.toLowerCase() !== workspacePath.toLowerCase())].slice(0, 10);
  cfg.recentWorkspaces = next;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

export function saveCliPreferences(patch: {
  defaultCli?: CliId;
  defaultPermissionMode?: PermissionMode;
  defaultReasoningEffort?: ReasoningEffort;
  defaultAgyModel?: string;
}): AppConfig {
  const cfg = loadConfig();
  if (patch.defaultCli) cfg.defaultCli = patch.defaultCli;
  if (patch.defaultPermissionMode) cfg.defaultPermissionMode = patch.defaultPermissionMode;
  if (patch.defaultReasoningEffort) cfg.defaultReasoningEffort = patch.defaultReasoningEffort;
  if (patch.defaultAgyModel !== undefined) cfg.defaultAgyModel = patch.defaultAgyModel;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  return cfg;
}
