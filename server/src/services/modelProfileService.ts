import fs from 'node:fs';
import path from 'node:path';
import { APP_DATA_DIR } from '../config/config.js';
import { saveClaudeSettings, saveCodexSettings } from './cliSettingsService.js';
import { getCustomCli, saveCustomCli } from './customCliService.js';

export const MODEL_PROFILES_FILE = path.join(APP_DATA_DIR, 'model_profiles.json');

export interface ModelProfileRecord {
  id: string;
  name: string;
  targetCli: string; // 'codex' | 'claude' | custom cli id
  provider: string;  // 'openai' | 'anthropic' | 'openrouter' | 'deepseek' | 'groq' | 'ollama' | 'lmstudio' | 'custom'
  baseUrl: string;
  apiKey: string;
  model: string;
  authHeader?: 'bearer' | 'x-api-key' | 'none';
}

export interface ModelProfileView {
  id: string;
  name: string;
  targetCli: string;
  provider: string;
  baseUrl: string;
  apiKeyConfigured: boolean;
  apiKeyMasked: string;
  model: string;
  authHeader: 'bearer' | 'x-api-key' | 'none';
}

function maskKey(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadRawProfiles(filePath = MODEL_PROFILES_FILE): ModelProfileRecord[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { profiles?: ModelProfileRecord[] };
    return Array.isArray(parsed?.profiles) ? parsed.profiles : [];
  } catch {
    return [];
  }
}

export function listModelProfilesView(filePath = MODEL_PROFILES_FILE): ModelProfileView[] {
  return loadRawProfiles(filePath).map((p) => ({
    id: p.id,
    name: p.name,
    targetCli: p.targetCli,
    provider: p.provider,
    baseUrl: p.baseUrl,
    apiKeyConfigured: Boolean(p.apiKey),
    apiKeyMasked: maskKey(p.apiKey),
    model: p.model,
    authHeader: p.authHeader ?? 'bearer',
  }));
}

export function getModelProfileSecret(id: string, filePath = MODEL_PROFILES_FILE): ModelProfileRecord | null {
  return loadRawProfiles(filePath).find((p) => p.id === id) ?? null;
}

export function saveModelProfile(
  input: {
    id?: string;
    name: string;
    targetCli: string;
    provider: string;
    baseUrl: string;
    apiKey?: string;
    model: string;
    authHeader?: 'bearer' | 'x-api-key' | 'none';
  },
  filePath = MODEL_PROFILES_FILE
): ModelProfileView {
  const name = (input.name || '').trim().slice(0, 64);
  const targetCli = (input.targetCli || 'codex').trim().toLowerCase();
  const baseUrl = (input.baseUrl || '').trim().replace(/\/+$/, '');
  const model = (input.model || '').trim();
  if (!name) throw new Error('MISSING_PROFILE_NAME');
  if (!baseUrl) throw new Error('MISSING_BASE_URL');

  const existing = loadRawProfiles(filePath);
  const id = (input.id?.trim() || `prof_${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '');
  const prev = existing.find((p) => p.id === id);
  const apiKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : prev?.apiKey ?? '';

  const record: ModelProfileRecord = {
    id,
    name,
    targetCli,
    provider: (input.provider || 'custom').trim(),
    baseUrl,
    apiKey,
    model,
    authHeader: input.authHeader ?? prev?.authHeader ?? 'bearer',
  };

  const next = [...existing.filter((p) => p.id !== id), record];
  atomicWriteJson(filePath, { version: 1, profiles: next });
  return listModelProfilesView(filePath).find((p) => p.id === id)!;
}

export function deleteModelProfile(id: string, filePath = MODEL_PROFILES_FILE): boolean {
  const existing = loadRawProfiles(filePath);
  const next = existing.filter((p) => p.id !== id);
  if (next.length === existing.length) return false;
  atomicWriteJson(filePath, { version: 1, profiles: next });
  return true;
}

export function applyModelProfile(
  id: string,
  filePath = MODEL_PROFILES_FILE,
  customClisFile?: string
): { ok: true; appliedTo: string; model: string } {
  const prof = getModelProfileSecret(id, filePath);
  if (!prof) throw new Error('PROFILE_NOT_FOUND');

  if (prof.targetCli === 'claude') {
    saveClaudeSettings({
      baseUrl: prof.baseUrl,
      authToken: prof.apiKey || undefined,
      model: prof.model,
    });
    return { ok: true, appliedTo: 'claude', model: prof.model };
  }

  if (prof.targetCli === 'codex') {
    saveCodexSettings({
      model: prof.model,
      modelProvider: prof.provider || 'custom',
      providerBaseUrl: prof.baseUrl,
    });
    return { ok: true, appliedTo: 'codex', model: prof.model };
  }

  const custom = getCustomCli(prof.targetCli, customClisFile);
  if (!custom) throw new Error(`CUSTOM_CLI_NOT_FOUND:${prof.targetCli}`);
  const nextEnvVars = { ...custom.envVars };
  if (prof.apiKey) {
    if (prof.authHeader === 'x-api-key') {
      nextEnvVars.ANTHROPIC_API_KEY = prof.apiKey;
      nextEnvVars.ANTHROPIC_BASE_URL = prof.baseUrl;
    } else {
      nextEnvVars.OPENAI_API_KEY = prof.apiKey;
      nextEnvVars.OPENAI_BASE_URL = prof.baseUrl;
    }
  }
  saveCustomCli(
    {
      ...custom,
      baseUrl: prof.baseUrl,
      defaultModel: prof.model || custom.defaultModel,
      envVars: nextEnvVars,
    },
    customClisFile
  );
  return { ok: true, appliedTo: custom.id, model: prof.model };
}
