import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAgyEntry } from '../adapters/AgyAdapter.js';
import { listAgyModels, type AgyModelItem } from './cliSettingsService.js';
import {
  getModelProfileSecret,
  listModelProfilesView,
  type ModelProfileRecord,
} from './modelProfileService.js';

export interface PredictPromptOptions {
  prefixText: string;
  workspacePath?: string;
  cli?: string;
  branch?: string;
  activeFile?: string;
  signal?: AbortSignal;
}

export type PredictPromptSource = 'agy-gemini' | 'api-fallback' | 'cache' | 'none';

export interface PredictPromptResult {
  ok: boolean;
  suggestion: string;
  model: string | null;
  source: PredictPromptSource;
  error?: string;
}

export interface PredictPromptDeps {
  resolveAgyExe?: () => string | null;
  listModels?: () => Promise<AgyModelItem[]>;
  runAgyPrint?: (args: {
    exe: string;
    model: string;
    prompt: string;
    cwd: string;
    signal?: AbortSignal;
  }) => Promise<string>;
  resolveFallbackProfile?: (cli?: string) => ModelProfileRecord | null;
  fetchImpl?: typeof fetch;
  bypassCache?: boolean;
}

interface PredictCacheEntry {
  scopeKey: string;
  prefixText: string;
  suggestion: string;
  model: string | null;
  at: number;
}

const MAX_PREFIX_CHARS = 1600;
const MAX_SUGGESTION_CHARS = 280;
const MAX_SUGGESTION_LINES = 3;
const AGY_PREDICT_TIMEOUT_MS = 18000;
const API_FALLBACK_TIMEOUT_MS = 4500;
const PREDICT_CACHE_MAX_ENTRIES = 50;
const PREDICT_CACHE_TTL_MS = 3 * 60_000;

const predictCache: PredictCacheEntry[] = [];

export function clearPredictCache(): void {
  predictCache.length = 0;
}

function buildScopeKey(options: PredictPromptOptions): string {
  return [
    options.cli || '',
    options.workspacePath || '',
    options.branch || '',
    options.activeFile || '',
  ].join('|');
}

function lookupPredictCache(
  scopeKey: string,
  prefixText: string
): { suggestion: string; model: string | null } | null {
  const now = Date.now();
  // Prune expired entries
  for (let i = predictCache.length - 1; i >= 0; i--) {
    if (now - predictCache[i].at > PREDICT_CACHE_TTL_MS) {
      predictCache.splice(i, 1);
    }
  }

  for (let i = predictCache.length - 1; i >= 0; i--) {
    const entry = predictCache[i];
    if (entry.scopeKey !== scopeKey) continue;
    if (entry.prefixText === prefixText && entry.suggestion) {
      return { suggestion: entry.suggestion, model: entry.model };
    }
    if (entry.suggestion && prefixText.startsWith(entry.prefixText)) {
      const needsSpace =
        !/\s$/.test(entry.prefixText) &&
        !/^[,.;:!?\)\]]/.test(entry.suggestion) &&
        !/^([-*•]|\d+\.)\s/.test(entry.suggestion);
      const combined = `${entry.prefixText}${needsSpace ? ' ' : ''}${entry.suggestion}`;
      if (combined.startsWith(prefixText) && combined.length > prefixText.length) {
        const rest = combined.slice(prefixText.length).trimStart();
        if (rest) {
          return { suggestion: rest, model: entry.model };
        }
      }
    }
  }
  return null;
}

function storePredictCache(
  scopeKey: string,
  prefixText: string,
  suggestion: string,
  model: string | null
): void {
  if (!suggestion) return;
  const idx = predictCache.findIndex(
    (e) => e.scopeKey === scopeKey && e.prefixText === prefixText
  );
  if (idx >= 0) predictCache.splice(idx, 1);
  predictCache.push({ scopeKey, prefixText, suggestion, model, at: Date.now() });
  while (predictCache.length > PREDICT_CACHE_MAX_ENTRIES) {
    predictCache.shift();
  }
}

/**
 * Picks the fastest/lightest Gemini model available from Agy CLI.
 */
export function selectPreferredAgyGeminiModel(models: AgyModelItem[]): string {
  const geminiModels = models.filter((m) => m.id.toLowerCase().includes('gemini'));
  if (geminiModels.length === 0) {
    return 'gemini-4-hydrogen-low';
  }

  const nonOrchestrator = geminiModels.filter((m) => !m.id.toLowerCase().includes('orchestrator'));
  const pool = nonOrchestrator.length > 0 ? nonOrchestrator : geminiModels;

  const scoreModel = (id: string): number => {
    const lower = id.toLowerCase();
    let score = 0;
    if (lower.includes('flash') || lower.includes('hydrogen')) score += 100;
    else if (lower.includes('carbon')) score += 50;
    else if (lower.includes('neon')) score += 20;

    if (lower.includes('low')) score += 30;
    else if (lower.includes('medium')) score += 20;
    else if (lower.includes('high') && !lower.includes('xhigh')) score += 10;
    return score;
  };

  return [...pool].sort((a, b) => scoreModel(b.id) - scoreModel(a.id))[0].id;
}

/**
 * Normalizes raw LLM output into a clean 1-3 line continuation without repeating the user's prefix.
 */
export function cleanPredictedContinuation(prefixText: string, rawOutput: string): string {
  let text = (rawOutput || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  // Strip wrapping markdown fences if the model included them
  const fenceMatch = text.match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  }

  // Strip wrapping quotes if the whole response is quoted
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    text = text.slice(1, -1).trim();
  }

  // Remove exact prefix echo or last-line overlap
  const trimmedPrefix = prefixText.replace(/\r\n/g, '\n').trimEnd();
  if (trimmedPrefix && text.startsWith(trimmedPrefix)) {
    text = text.slice(trimmedPrefix.length);
  } else {
    const lastLine = trimmedPrefix.split('\n').pop()?.trim() || '';
    if (lastLine.length >= 6 && text.startsWith(lastLine)) {
      text = text.slice(lastLine.length);
    }
  }

  text = text.replace(/^\s+/, '').trimEnd();
  if (!text) return '';

  const lines = text.split('\n').slice(0, MAX_SUGGESTION_LINES);
  let joined = lines.join('\n').trimEnd();
  if (joined.length > MAX_SUGGESTION_CHARS) {
    joined = joined.slice(0, MAX_SUGGESTION_CHARS).replace(/\s+\S*$/, '').trimEnd();
  }

  return joined;
}

export function buildPredictionPrompt(options: {
  prefixText: string;
  cli?: string;
  workspacePath?: string;
  branch?: string;
  activeFile?: string;
}): string {
  const clipped =
    options.prefixText.length > MAX_PREFIX_CHARS
      ? options.prefixText.slice(-MAX_PREFIX_CHARS)
      : options.prefixText;
  const ctxParts: string[] = [`Target CLI: ${options.cli || 'ai-cli'}`];
  if (options.workspacePath) {
    ctxParts.push(`Workspace: ${path.basename(options.workspacePath) || options.workspacePath}`);
  }
  if (options.branch) {
    ctxParts.push(`Git branch: ${options.branch}`);
  }
  if (options.activeFile) {
    ctxParts.push(`Active file: ${options.activeFile}`);
  }

  return [
    'You are an inline prompt autocomplete engine for a developer coding terminal.',
    ctxParts.join(' | '),
    'Continue the user prompt below with 1 to 3 concise, practical next lines or clauses in the SAME language as the user (Vietnamese or English).',
    'Rules:',
    '- Output ONLY the continuation text. Do NOT repeat the user text.',
    '- Do NOT add explanations, greetings, or markdown code fences.',
    '- Keep it short, specific, and immediately usable as the next part of the prompt.',
    '',
    'USER PROMPT SO FAR:',
    clipped,
    '',
    'CONTINUATION:',
  ].join('\n');
}

function defaultRunAgyPrint(args: {
  exe: string;
  model: string;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (args.signal?.aborted) {
      reject(new Error('ABORTED'));
      return;
    }

    const child = spawn(
      args.exe,
      [
        '--model',
        args.model,
        '--disable-slash-commands',
        '--output-format',
        'text',
        '--print-timeout',
        '15s',
        `--print=${args.prompt}`,
      ],
      {
        cwd: args.cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      args.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {
        // Ignore kill errors
      }
      reject(new Error('ABORTED'));
    };

    args.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {
        // Ignore kill errors
      }
      reject(new Error('PREDICT_TIMEOUT'));
    }, AGY_PREDICT_TIMEOUT_MS);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 0 && stdout.trim()) {
        resolve(stdout);
      } else {
        reject(new Error(stderr.trim() || `agy exited with code ${code ?? 'unknown'}`));
      }
    });
  });
}

function defaultResolveFallbackProfile(cli?: string): ModelProfileRecord | null {
  try {
    const profiles = listModelProfilesView();
    if (profiles.length === 0) return null;
    const preferred =
      (cli ? profiles.find((p) => p.targetCli === cli && p.baseUrl && p.model) : undefined) ??
      profiles.find((p) => p.baseUrl && p.model);
    return preferred ? getModelProfileSecret(preferred.id) : null;
  } catch {
    return null;
  }
}

async function callFallbackProfileApi(
  profile: ModelProfileRecord,
  prompt: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<string> {
  const cleanBase = (profile.baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
    throw new Error('INVALID_FALLBACK_BASE_URL');
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), API_FALLBACK_TIMEOUT_MS);

  try {
    const isAnthropic =
      profile.authHeader === 'x-api-key' || profile.provider.toLowerCase() === 'anthropic';
    const hasV1 = /\/v1$/i.test(cleanBase);

    if (isAnthropic) {
      const endpoint = hasV1 ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
      };
      if (profile.apiKey) headers['x-api-key'] = profile.apiKey;
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: profile.model,
          max_tokens: 100,
          temperature: 0.2,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP_${res.status}`);
      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      return data.content?.find((c) => typeof c.text === 'string')?.text ?? '';
    }

    const endpoint = hasV1 ? `${cleanBase}/chat/completions` : `${cleanBase}/v1/chat/completions`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (profile.apiKey && profile.authHeader !== 'none') {
      headers.Authorization = `Bearer ${profile.apiKey}`;
    }
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: profile.model,
        max_tokens: 100,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? '';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function predictPromptContinuation(
  options: PredictPromptOptions,
  deps: PredictPromptDeps = {}
): Promise<PredictPromptResult> {
  const prefixText = (options.prefixText || '').replace(/\r\n/g, '\n');
  if (prefixText.trim().length < 15) {
    return { ok: true, suggestion: '', model: null, source: 'none' };
  }

  const scopeKey = buildScopeKey(options);
  if (!deps.bypassCache) {
    const cached = lookupPredictCache(scopeKey, prefixText);
    if (cached) {
      return {
        ok: true,
        suggestion: cached.suggestion,
        model: cached.model,
        source: 'cache',
      };
    }
  }

  const prompt = buildPredictionPrompt({
    prefixText,
    cli: options.cli,
    workspacePath: options.workspacePath,
    branch: options.branch,
    activeFile: options.activeFile,
  });

  const resolveExe = deps.resolveAgyExe ?? resolveAgyEntry;
  const exe = resolveExe();
  let lastError: string | undefined;

  if (exe) {
    const models = await (deps.listModels ?? (() => listAgyModels(false)))().catch(() => []);
    const model = selectPreferredAgyGeminiModel(models);
    const cwd =
      options.workspacePath && fs.existsSync(options.workspacePath)
        ? options.workspacePath
        : process.cwd();

    try {
      const runner = deps.runAgyPrint ?? defaultRunAgyPrint;
      const raw = await runner({ exe, model, prompt, cwd, signal: options.signal });
      const suggestion = cleanPredictedContinuation(prefixText, raw);
      if (suggestion) {
        storePredictCache(scopeKey, prefixText, suggestion, model);
      }
      return {
        ok: true,
        suggestion,
        model,
        source: 'agy-gemini',
      };
    } catch (err) {
      if (options.signal?.aborted) {
        return { ok: true, suggestion: '', model, source: 'none', error: 'ABORTED' };
      }
      lastError = err instanceof Error ? err.message : String(err);
    }
  } else {
    lastError = 'AGY_NOT_FOUND';
  }

  // Fallback to configured Model Profile API (OpenAI-compatible / Anthropic)
  if (!options.signal?.aborted) {
    const profile = (deps.resolveFallbackProfile ?? defaultResolveFallbackProfile)(options.cli);
    if (profile && profile.baseUrl && profile.model) {
      try {
        const raw = await callFallbackProfileApi(
          profile,
          prompt,
          deps.fetchImpl ?? fetch,
          options.signal
        );
        const suggestion = cleanPredictedContinuation(prefixText, raw);
        if (suggestion) {
          storePredictCache(scopeKey, prefixText, suggestion, profile.model);
        }
        return {
          ok: true,
          suggestion,
          model: profile.model,
          source: 'api-fallback',
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  return {
    ok: true,
    suggestion: '',
    model: null,
    source: 'none',
    error: lastError,
  };
}
