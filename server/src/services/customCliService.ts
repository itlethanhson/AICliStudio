import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_CLIS, isShellCli } from '@aiclistudio/shared';
import { APP_DATA_DIR } from '../config/config.js';

export const CUSTOM_CLIS_FILE = path.join(APP_DATA_DIR, 'custom_clis.json');

export interface CustomCliDefinition {
  id: string;
  name: string;
  command: string;
  args: string[];
  modelFlag: string;
  defaultModel: string;
  models: string[];
  baseUrl: string;
  envVars: Record<string, string>;
  testArgs: string[];
  enabled: boolean;
}

const VALID_CUSTOM_CLI_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const UNSAFE_CMD_RE = /[;&|<>\r\n]/;

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function validateCustomCliId(rawId: string): string {
  const clean = rawId.trim().toLowerCase();
  if (!VALID_CUSTOM_CLI_ID_RE.test(clean)) {
    throw new Error('INVALID_CLI_ID: Mã CLI chỉ gồm chữ thường, số, "-" hoặc "_" (2–32 ký tự).');
  }
  if ((BUILTIN_CLIS as readonly string[]).includes(clean) || isShellCli(clean)) {
    throw new Error(`RESERVED_CLI_ID: Không thể ghi đè CLI mặc định "${clean}".`);
  }
  return clean;
}

export function sanitizeCustomCliInput(
  input: Partial<CustomCliDefinition> & { id: string; name: string; command: string }
): CustomCliDefinition {
  const id = validateCustomCliId(input.id);
  const name = (input.name || '').trim().slice(0, 48);
  const command = (input.command || '').trim().slice(0, 320);
  if (!name) throw new Error('MISSING_CLI_NAME: Cần nhập tên hiển thị cho CLI.');
  if (!command || UNSAFE_CMD_RE.test(command)) {
    throw new Error('INVALID_CLI_COMMAND: Lệnh hoặc đường dẫn CLI không hợp lệ.');
  }

  const args = Array.isArray(input.args)
    ? input.args.map((a) => String(a).trim()).filter(Boolean).slice(0, 24)
    : [];
  const modelFlag = typeof input.modelFlag === 'string' ? input.modelFlag.trim().slice(0, 32) : '--model';
  const defaultModel = typeof input.defaultModel === 'string' ? input.defaultModel.trim().slice(0, 120) : '';
  const models = Array.isArray(input.models)
    ? Array.from(new Set(input.models.map((m) => String(m).trim()).filter(Boolean))).slice(0, 100)
    : [];
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim().replace(/\/+$/, '').slice(0, 300) : '';

  const envVars: Record<string, string> = {};
  if (input.envVars && typeof input.envVars === 'object') {
    for (const [k, v] of Object.entries(input.envVars)) {
      const key = k.trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof v === 'string') {
        envVars[key] = v;
      }
    }
  }

  const testArgs = Array.isArray(input.testArgs) && input.testArgs.length > 0
    ? input.testArgs.map((a) => String(a).trim()).filter(Boolean).slice(0, 12)
    : ['--version'];

  return {
    id,
    name,
    command,
    args,
    modelFlag,
    defaultModel,
    models,
    baseUrl,
    envVars,
    testArgs,
    enabled: input.enabled !== false,
  };
}

export function listCustomClis(filePath = CUSTOM_CLIS_FILE): CustomCliDefinition[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { clis?: CustomCliDefinition[] } | CustomCliDefinition[];
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.clis) ? parsed.clis : [];
    const out: CustomCliDefinition[] = [];
    for (const item of arr) {
      try {
        out.push(sanitizeCustomCliInput(item));
      } catch {
        // Skip invalid entry
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomCli(
  input: Partial<CustomCliDefinition> & { id: string; name: string; command: string },
  filePath = CUSTOM_CLIS_FILE
): CustomCliDefinition {
  const clean = sanitizeCustomCliInput(input);
  const existing = listCustomClis(filePath).filter((c) => c.id !== clean.id);
  const next = [...existing, clean];
  atomicWriteJson(filePath, { version: 1, clis: next });
  return clean;
}

export function deleteCustomCli(id: string, filePath = CUSTOM_CLIS_FILE): boolean {
  const cleanId = validateCustomCliId(id);
  const existing = listCustomClis(filePath);
  const next = existing.filter((c) => c.id !== cleanId);
  if (next.length === existing.length) return false;
  atomicWriteJson(filePath, { version: 1, clis: next });
  return true;
}

export function getCustomCli(id: string, filePath = CUSTOM_CLIS_FILE): CustomCliDefinition | null {
  const cleanId = id.trim().toLowerCase();
  return listCustomClis(filePath).find((c) => c.id === cleanId) ?? null;
}
