import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BASE_ENV_WHITELIST, type AppConfig } from '../config/config.js';

function getCodexHomeDir(): string {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function readCodexConfigEnvKeys(): string[] {
  const configToml = path.join(getCodexHomeDir(), 'config.toml');
  try {
    if (!fs.existsSync(configToml)) return [];
    const content = fs.readFileSync(configToml, 'utf8');
    const keys: string[] = [];
    const re = /\benv_key\s*=\s*["']([A-Za-z0-9_]+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      keys.push(m[1]);
    }
    return keys;
  } catch {
    return [];
  }
}

function readCodexDotEnv(): Record<string, string> {
  const envFile = path.join(getCodexHomeDir(), '.env');
  const parsed: Record<string, string> = {};
  try {
    if (!fs.existsSync(envFile)) return parsed;
    const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      parsed[key] = val;
    }
    return parsed;
  } catch {
    return parsed;
  }
}

export function buildWhitelistedPtyEnv(config: AppConfig, extraKeys: string[] = []): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of BASE_ENV_WHITELIST) {
    const val = process.env[key];
    if (val !== undefined) env[key] = val;
  }
  const passthroughKeys = new Set([
    ...config.envPassthrough,
    ...readCodexConfigEnvKeys(),
    ...extraKeys,
  ]);
  const codexDotEnv = readCodexDotEnv();
  for (const key of passthroughKeys) {
    const val = process.env[key] ?? codexDotEnv[key];
    if (val !== undefined) env[key] = val;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.FORCE_COLOR = '3';
  env.CI = 'false';
  env.LANG = 'en_US.UTF-8';
  env.LC_ALL = 'en_US.UTF-8';
  return env;
}
