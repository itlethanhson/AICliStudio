import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { maskSecret } from './cliSettingsService.js';

const execFileAsync = promisify(execFile);

export type McpScope = 'agy' | 'claude' | 'codex';
export type McpTransport = 'stdio' | 'http' | 'sse';

export interface McpPaths {
  agy: string;
  claude: string;
  claudeDisabled: string;
  codex: string;
}

export interface McpServerConfig {
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled: boolean;
}

export interface McpScopeStatus {
  installed: boolean;
  enabled: boolean;
}

export interface McpServerView {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envMasked: Record<string, string>;
  headersMasked: Record<string, string>;
  scopes: Record<McpScope, McpScopeStatus>;
  primaryScope: McpScope;
}

export interface UpsertMcpPayload {
  name?: string;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled?: boolean;
  scopes: McpScope[];
  jsonSnippet?: string;
}

export interface McpTestResult {
  ok: boolean;
  latencyMs: number;
  detail: string;
}

const ALL_SCOPES: McpScope[] = ['agy', 'claude', 'codex'];
const SECRET_KEY_RE = /(key|token|secret|pass|auth|bearer|cookie|credential)/i;
const VALID_NAME_RE = /^[a-zA-Z0-9._-]{1,80}$/;

export function getDefaultMcpPaths(homeDir = os.homedir()): McpPaths {
  return {
    agy: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    claude: path.join(homeDir, '.claude.json'),
    claudeDisabled: path.join(homeDir, '.agents', 'mcp_disabled_claude.json'),
    codex: path.join(homeDir, '.codex', 'config.toml'),
  };
}

function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

function maskRecord(rec?: Record<string, string>): Record<string, string> {
  if (!rec) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) {
    out[k] = isSecretKey(k) ? maskSecret(v) : v;
  }
  return out;
}

function mergePreservingSecrets(
  incoming: Record<string, string> | undefined,
  existing: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!incoming) return existing ? { ...existing } : undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(incoming)) {
    const cleanKey = k.trim();
    if (!cleanKey) continue;
    if (v.includes('••••') && existing && existing[cleanKey] !== undefined) {
      out[cleanKey] = existing[cleanKey];
    } else {
      out[cleanKey] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function backupOnce(filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const bakPath = `${filePath}.bak`;
    if (!fs.existsSync(bakPath)) {
      fs.copyFileSync(filePath, bakPath);
    }
  } catch {
    // Ignore backup errors
  }
}

function atomicWriteText(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  backupOnce(filePath);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonObject(filePath: string): Record<string, unknown> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function toStringRecord(val: unknown): Record<string, string> | undefined {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeJsonEntry(raw: unknown): McpServerConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const url =
    typeof obj.url === 'string' && obj.url.trim()
      ? obj.url.trim()
      : typeof obj.serverUrl === 'string' && obj.serverUrl.trim()
        ? obj.serverUrl.trim()
        : undefined;
  const command = typeof obj.command === 'string' && obj.command.trim() ? obj.command.trim() : undefined;
  const args = Array.isArray(obj.args) ? obj.args.map((x) => String(x)) : undefined;
  const env = toStringRecord(obj.env);
  const headers = toStringRecord(obj.headers);
  const rawType = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';
  const transport: McpTransport =
    rawType === 'sse'
      ? 'sse'
      : rawType === 'http' || rawType === 'streamable-http'
        ? 'http'
        : url && !command
          ? 'http'
          : 'stdio';
  const enabled = obj.disabled === true ? false : obj.enabled === false ? false : true;
  if (!command && !url) return null;
  return { transport, command, args, url, env, headers, enabled };
}

function readAgyServers(filePath: string): Record<string, McpServerConfig> {
  const root = readJsonObject(filePath);
  const map = root.mcpServers;
  const out: Record<string, McpServerConfig> = {};
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    for (const [name, raw] of Object.entries(map as Record<string, unknown>)) {
      const norm = normalizeJsonEntry(raw);
      if (norm) out[name] = norm;
    }
  }
  return out;
}

function writeAgyServer(filePath: string, name: string, cfg: McpServerConfig | null): void {
  const root = readJsonObject(filePath);
  const mcpServers =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};
  if (!cfg) {
    delete mcpServers[name];
  } else {
    const entry: Record<string, unknown> = {};
    if (cfg.transport === 'stdio') {
      if (cfg.command) entry.command = cfg.command;
      if (cfg.args && cfg.args.length > 0) entry.args = cfg.args;
      if (cfg.env && Object.keys(cfg.env).length > 0) entry.env = cfg.env;
    } else {
      if (cfg.url) entry.serverUrl = cfg.url;
      if (cfg.headers && Object.keys(cfg.headers).length > 0) entry.headers = cfg.headers;
    }
    if (!cfg.enabled) entry.disabled = true;
    mcpServers[name] = entry;
  }
  root.mcpServers = mcpServers;
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
}

function readClaudeServers(
  claudePath: string,
  disabledPath: string
): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {};
  const disabledRoot = readJsonObject(disabledPath);
  const disabledMap = disabledRoot.mcpServers;
  if (disabledMap && typeof disabledMap === 'object' && !Array.isArray(disabledMap)) {
    for (const [name, raw] of Object.entries(disabledMap as Record<string, unknown>)) {
      const norm = normalizeJsonEntry(raw);
      if (norm) out[name] = { ...norm, enabled: false };
    }
  }

  const root = readJsonObject(claudePath);
  const activeMap = root.mcpServers;
  if (activeMap && typeof activeMap === 'object' && !Array.isArray(activeMap)) {
    for (const [name, raw] of Object.entries(activeMap as Record<string, unknown>)) {
      const norm = normalizeJsonEntry(raw);
      if (norm) out[name] = { ...norm, enabled: true };
    }
  }
  return out;
}

function buildClaudeEntry(cfg: McpServerConfig): Record<string, unknown> {
  const entry: Record<string, unknown> = { type: cfg.transport };
  if (cfg.transport === 'stdio') {
    if (cfg.command) entry.command = cfg.command;
    if (cfg.args && cfg.args.length > 0) entry.args = cfg.args;
    if (cfg.env && Object.keys(cfg.env).length > 0) entry.env = cfg.env;
  } else {
    if (cfg.url) entry.url = cfg.url;
    if (cfg.headers && Object.keys(cfg.headers).length > 0) entry.headers = cfg.headers;
  }
  return entry;
}

function writeClaudeServer(
  claudePath: string,
  disabledPath: string,
  name: string,
  cfg: McpServerConfig | null
): void {
  const root = readJsonObject(claudePath);
  const activeMap =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};
  const disabledRoot = readJsonObject(disabledPath);
  const disabledMap =
    disabledRoot.mcpServers && typeof disabledRoot.mcpServers === 'object' && !Array.isArray(disabledRoot.mcpServers)
      ? { ...(disabledRoot.mcpServers as Record<string, unknown>) }
      : {};

  if (!cfg) {
    delete activeMap[name];
    delete disabledMap[name];
  } else if (cfg.enabled) {
    activeMap[name] = buildClaudeEntry(cfg);
    delete disabledMap[name];
  } else {
    delete activeMap[name];
    disabledMap[name] = buildClaudeEntry(cfg);
  }

  root.mcpServers = activeMap;
  atomicWriteText(claudePath, `${JSON.stringify(root, null, 2)}\n`);

  if (Object.keys(disabledMap).length > 0 || fs.existsSync(disabledPath)) {
    disabledRoot.mcpServers = disabledMap;
    atomicWriteText(disabledPath, `${JSON.stringify(disabledRoot, null, 2)}\n`);
  }
}

// --- Codex TOML helpers (surgical section editing) ---

function parseTomlString(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      : inner;
  }
  return s;
}

function parseTomlStringArray(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  if (!inner) return [];
  const items: string[] = [];
  const re = /"(?:[^"\\]|\\.)*"|'(?:[^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    items.push(parseTomlString(m[0]));
  }
  return items;
}

function escapeTomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : escapeTomlString(key);
}

function readCodexServers(filePath: string): Record<string, McpServerConfig> {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const out: Record<string, McpServerConfig> = {};

  let currentName: string | null = null;
  let inEnv = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      const sec = secMatch[1].trim();
      const envMatch = /^mcp_servers\.([^\s.]+|"[^"]+"|'[^']+')\.env$/.exec(sec);
      const baseMatch = /^mcp_servers\.([^\s.]+|"[^"]+"|'[^']+')$/.exec(sec);
      if (envMatch) {
        currentName = parseTomlString(envMatch[1]);
        inEnv = true;
        if (!out[currentName]) out[currentName] = { transport: 'stdio', enabled: true };
        if (!out[currentName].env) out[currentName].env = {};
      } else if (baseMatch) {
        currentName = parseTomlString(baseMatch[1]);
        inEnv = false;
        if (!out[currentName]) out[currentName] = { transport: 'stdio', enabled: true };
      } else {
        currentName = null;
        inEnv = false;
      }
      continue;
    }

    if (!currentName) continue;
    const kvMatch = /^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*=\s*(.+)$/.exec(trimmed);
    if (!kvMatch) continue;
    const k = parseTomlString(kvMatch[1]);
    const v = kvMatch[2].trim();
    const entry = out[currentName];

    if (inEnv) {
      if (!entry.env) entry.env = {};
      entry.env[k] = parseTomlString(v);
    } else if (k === 'command') {
      entry.command = parseTomlString(v);
      entry.transport = 'stdio';
    } else if (k === 'args') {
      entry.args = parseTomlStringArray(v);
    } else if (k === 'url') {
      entry.url = parseTomlString(v);
      entry.transport = 'http';
    } else if (k === 'enabled') {
      entry.enabled = v.toLowerCase() !== 'false';
    }
  }

  for (const [k, v] of Object.entries(out)) {
    if (!v.command && !v.url) delete out[k];
  }
  return out;
}

function writeCodexServer(filePath: string, name: string, cfg: McpServerConfig | null): void {
  const existingRaw = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const lines = existingRaw ? existingRaw.split(/\r?\n/) : [];
  const kept: string[] = [];

  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      const sec = secMatch[1].trim();
      const envMatch = /^mcp_servers\.([^\s.]+|"[^"]+"|'[^']+')\.env$/.exec(sec);
      const baseMatch = /^mcp_servers\.([^\s.]+|"[^"]+"|'[^']+')$/.exec(sec);
      const secName = envMatch ? parseTomlString(envMatch[1]) : baseMatch ? parseTomlString(baseMatch[1]) : null;
      skipping = secName === name;
    }
    if (!skipping) kept.push(line);
  }

  while (kept.length > 0 && kept[kept.length - 1].trim() === '') {
    kept.pop();
  }

  if (cfg) {
    const key = formatTomlKey(name);
    if (kept.length > 0) kept.push('');
    kept.push(`[mcp_servers.${key}]`);
    if (cfg.transport === 'stdio') {
      if (cfg.command) kept.push(`command = ${escapeTomlString(cfg.command)}`);
      if (cfg.args && cfg.args.length > 0) {
        kept.push(`args = [${cfg.args.map(escapeTomlString).join(', ')}]`);
      }
    } else if (cfg.url) {
      kept.push(`url = ${escapeTomlString(cfg.url)}`);
    }
    if (!cfg.enabled) {
      kept.push('enabled = false');
    }
    if (cfg.env && Object.keys(cfg.env).length > 0) {
      kept.push('');
      kept.push(`[mcp_servers.${key}.env]`);
      for (const [ek, ev] of Object.entries(cfg.env)) {
        kept.push(`${formatTomlKey(ek)} = ${escapeTomlString(ev)}`);
      }
    }
  }

  atomicWriteText(filePath, kept.length > 0 ? `${kept.join('\n')}\n` : '');
}

function readAllRaw(paths: McpPaths): Record<McpScope, Record<string, McpServerConfig>> {
  return {
    agy: readAgyServers(paths.agy),
    claude: readClaudeServers(paths.claude, paths.claudeDisabled),
    codex: readCodexServers(paths.codex),
  };
}

function writeScopeServer(paths: McpPaths, scope: McpScope, name: string, cfg: McpServerConfig | null): void {
  if (scope === 'agy') writeAgyServer(paths.agy, name, cfg);
  else if (scope === 'claude') writeClaudeServer(paths.claude, paths.claudeDisabled, name, cfg);
  else if (scope === 'codex') writeCodexServer(paths.codex, name, cfg);
}

export function listMcpServers(paths: McpPaths = getDefaultMcpPaths()): {
  paths: McpPaths;
  servers: McpServerView[];
} {
  const byScope = readAllRaw(paths);
  const allNames = new Set<string>();
  for (const scope of ALL_SCOPES) {
    for (const name of Object.keys(byScope[scope])) {
      allNames.add(name);
    }
  }

  const servers: McpServerView[] = [];
  for (const name of Array.from(allNames).sort((a, b) => a.localeCompare(b))) {
    const primaryScope = ALL_SCOPES.find((s) => Boolean(byScope[s][name])) || 'agy';
    const primary = byScope[primaryScope][name];
    if (!primary) continue;
    servers.push({
      name,
      transport: primary.transport,
      command: primary.command,
      args: primary.args,
      url: primary.url,
      envMasked: maskRecord(primary.env),
      headersMasked: maskRecord(primary.headers),
      primaryScope,
      scopes: {
        agy: { installed: Boolean(byScope.agy[name]), enabled: Boolean(byScope.agy[name]?.enabled) },
        claude: { installed: Boolean(byScope.claude[name]), enabled: Boolean(byScope.claude[name]?.enabled) },
        codex: { installed: Boolean(byScope.codex[name]), enabled: Boolean(byScope.codex[name]?.enabled) },
      },
    });
  }

  return { paths, servers };
}

export function upsertMcpServer(
  payload: UpsertMcpPayload,
  paths: McpPaths = getDefaultMcpPaths()
): { saved: string[]; servers: McpServerView[] } {
  const scopes = (payload.scopes || []).filter((s): s is McpScope => ALL_SCOPES.includes(s));
  if (scopes.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 1 CLI áp dụng (Agy, Claude hoặc Codex).');
  }

  const existingByScope = readAllRaw(paths);
  const saved: string[] = [];

  if (payload.jsonSnippet && payload.jsonSnippet.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload.jsonSnippet);
    } catch {
      throw new Error('JSON không hợp lệ. Vui lòng kiểm tra lại cú pháp.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON phải là object chứa `mcpServers` hoặc cặp `{ "ten_mcp": { ... } }`.');
    }
    const obj = parsed as Record<string, unknown>;
    const map =
      obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
        ? (obj.mcpServers as Record<string, unknown>)
        : obj;

    for (const [rawName, rawEntry] of Object.entries(map)) {
      const name = rawName.trim();
      if (!VALID_NAME_RE.test(name)) continue;
      const norm = normalizeJsonEntry(rawEntry);
      if (!norm) continue;
      for (const scope of scopes) {
        const existing = existingByScope[scope][name];
        const merged: McpServerConfig = {
          ...norm,
          env: mergePreservingSecrets(norm.env, existing?.env),
          headers: mergePreservingSecrets(norm.headers, existing?.headers),
        };
        writeScopeServer(paths, scope, name, merged);
      }
      saved.push(name);
    }
    if (saved.length === 0) {
      throw new Error('Không tìm thấy cấu hình MCP hợp lệ nào trong đoạn JSON.');
    }
    return { saved, servers: listMcpServers(paths).servers };
  }

  const name = (payload.name || '').trim();
  if (!VALID_NAME_RE.test(name)) {
    throw new Error('Tên MCP chỉ được chứa chữ, số, dấu gạch ngang (-), gạch dưới (_) hoặc dấu chấm (.).');
  }

  const transport: McpTransport = payload.transport || (payload.url?.trim() && !payload.command?.trim() ? 'http' : 'stdio');
  const command = payload.command?.trim() || undefined;
  const url = payload.url?.trim() || undefined;
  if (transport === 'stdio' && !command) {
    throw new Error('Vui lòng nhập Command cho MCP dạng stdio.');
  }
  if (transport !== 'stdio' && !url) {
    throw new Error('Vui lòng nhập URL cho MCP dạng HTTP/SSE.');
  }

  const args = Array.isArray(payload.args) ? payload.args.filter((a) => a.length > 0) : undefined;
  const enabled = payload.enabled !== false;

  for (const scope of scopes) {
    const existing = existingByScope[scope][name];
    const cfg: McpServerConfig = {
      transport,
      command: transport === 'stdio' ? command : undefined,
      args: transport === 'stdio' ? args : undefined,
      url: transport !== 'stdio' ? url : undefined,
      env: mergePreservingSecrets(payload.env, existing?.env),
      headers: mergePreservingSecrets(payload.headers, existing?.headers),
      enabled,
    };
    writeScopeServer(paths, scope, name, cfg);
  }
  saved.push(name);

  return { saved, servers: listMcpServers(paths).servers };
}

export function toggleMcpServer(
  rawName: string,
  scope: McpScope,
  enabled: boolean,
  paths: McpPaths = getDefaultMcpPaths()
): { servers: McpServerView[] } {
  const name = rawName.trim();
  if (!VALID_NAME_RE.test(name) || !ALL_SCOPES.includes(scope)) {
    throw new Error('Tham số không hợp lệ.');
  }
  const byScope = readAllRaw(paths);
  let target = byScope[scope][name];
  if (!target && enabled) {
    // If enabling on a scope where it's not yet installed, copy from another scope that has it
    const sourceScope = ALL_SCOPES.find((s) => Boolean(byScope[s][name]));
    if (sourceScope) {
      target = { ...byScope[sourceScope][name], enabled: true };
    }
  }
  if (!target) {
    throw new Error(`Không tìm thấy MCP "${name}" trong ${scope}.`);
  }
  writeScopeServer(paths, scope, name, { ...target, enabled });
  return { servers: listMcpServers(paths).servers };
}

export function syncMcpServer(
  rawName: string,
  sourceScope: McpScope,
  targetScopes: McpScope[],
  paths: McpPaths = getDefaultMcpPaths()
): { servers: McpServerView[] } {
  const name = rawName.trim();
  if (!VALID_NAME_RE.test(name) || !ALL_SCOPES.includes(sourceScope)) {
    throw new Error('Tham số đồng bộ không hợp lệ.');
  }
  const byScope = readAllRaw(paths);
  const src = byScope[sourceScope][name];
  if (!src) {
    throw new Error(`Không tìm thấy MCP "${name}" ở nguồn ${sourceScope}.`);
  }
  const targets = targetScopes.filter((s) => ALL_SCOPES.includes(s) && s !== sourceScope);
  for (const target of targets) {
    writeScopeServer(paths, target, name, { ...src, enabled: true });
  }
  return { servers: listMcpServers(paths).servers };
}

export function deleteMcpServer(
  rawName: string,
  scopes: McpScope[] = ALL_SCOPES,
  paths: McpPaths = getDefaultMcpPaths()
): { servers: McpServerView[] } {
  const name = rawName.trim();
  if (!VALID_NAME_RE.test(name)) {
    throw new Error('Tên MCP không hợp lệ.');
  }
  const targetScopes = scopes.filter((s) => ALL_SCOPES.includes(s));
  for (const scope of targetScopes.length > 0 ? targetScopes : ALL_SCOPES) {
    writeScopeServer(paths, scope, name, null);
  }
  return { servers: listMcpServers(paths).servers };
}

export async function testMcpServer(
  payload: { name?: string; transport?: McpTransport; command?: string; url?: string },
  paths: McpPaths = getDefaultMcpPaths()
): Promise<McpTestResult> {
  const t0 = performance.now();
  let transport = payload.transport;
  let command = payload.command?.trim();
  let url = payload.url?.trim();

  if (payload.name && (!command && !url)) {
    const byScope = readAllRaw(paths);
    const scope = ALL_SCOPES.find((s) => Boolean(byScope[s][payload.name!]));
    if (scope) {
      const cfg = byScope[scope][payload.name];
      transport = cfg.transport;
      command = cfg.command;
      url = cfg.url;
    }
  }

  if (transport !== 'stdio' && url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, { method: 'GET', signal: controller.signal });
      const latencyMs = Math.round(performance.now() - t0);
      return {
        ok: res.status < 500,
        latencyMs,
        detail: `HTTP ${res.status} (${url})`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - t0),
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  if (!command) {
    return { ok: false, latencyMs: 0, detail: 'Thiếu lệnh command để kiểm tra.' };
  }

  try {
    if (path.isAbsolute(command)) {
      const exists = fs.existsSync(command);
      return {
        ok: exists,
        latencyMs: Math.round(performance.now() - t0),
        detail: exists ? `Tìm thấy binary: ${command}` : `Không tìm thấy file: ${command}`,
      };
    }
    const checkBin = process.platform === 'win32' ? 'where.exe' : 'which';
    const { stdout } = await execFileAsync(checkBin, [command], { timeout: 3000, windowsHide: true });
    const first = stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || command;
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - t0),
      detail: `Sẵn sàng: ${first}`,
    };
  } catch {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - t0),
      detail: `Không tìm thấy lệnh "${command}" trong PATH`,
    };
  }
}
