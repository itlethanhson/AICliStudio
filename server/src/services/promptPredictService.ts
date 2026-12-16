import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { resolveAgyEntry } from '../adapters/AgyAdapter.js';
import { listAgyModels, type AgyModelItem } from './cliSettingsService.js';

export interface PredictPromptOptions {
  prefixText: string;
  workspacePath?: string;
  cli?: string;
  signal?: AbortSignal;
}

export interface PredictPromptResult {
  ok: boolean;
  suggestion: string;
  model: string | null;
  source: 'agy-gemini' | 'none';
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
}

const MAX_PREFIX_CHARS = 1600;
const MAX_SUGGESTION_CHARS = 280;
const MAX_SUGGESTION_LINES = 3;
const AGY_PREDICT_TIMEOUT_MS = 18000;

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

function buildPredictionPrompt(prefixText: string, cli?: string): string {
  const clipped = prefixText.length > MAX_PREFIX_CHARS ? prefixText.slice(-MAX_PREFIX_CHARS) : prefixText;
  return [
    'You are an inline prompt autocomplete engine for a developer coding terminal.',
    `Target CLI: ${cli || 'ai-cli'}.`,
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

export async function predictPromptContinuation(
  options: PredictPromptOptions,
  deps: PredictPromptDeps = {}
): Promise<PredictPromptResult> {
  const prefixText = (options.prefixText || '').replace(/\r\n/g, '\n');
  if (prefixText.trim().length < 15) {
    return { ok: true, suggestion: '', model: null, source: 'none' };
  }

  const resolveExe = deps.resolveAgyExe ?? resolveAgyEntry;
  const exe = resolveExe();
  if (!exe) {
    return { ok: true, suggestion: '', model: null, source: 'none', error: 'AGY_NOT_FOUND' };
  }

  const models = await (deps.listModels ?? (() => listAgyModels(false)))().catch(() => []);
  const model = selectPreferredAgyGeminiModel(models);
  const cwd =
    options.workspacePath && fs.existsSync(options.workspacePath)
      ? options.workspacePath
      : process.cwd();

  try {
    const prompt = buildPredictionPrompt(prefixText, options.cli);
    const runner = deps.runAgyPrint ?? defaultRunAgyPrint;
    const raw = await runner({ exe, model, prompt, cwd, signal: options.signal });
    const suggestion = cleanPredictedContinuation(prefixText, raw);
    return {
      ok: true,
      suggestion,
      model,
      source: 'agy-gemini',
    };
  } catch (err) {
    return {
      ok: true,
      suggestion: '',
      model,
      source: 'none',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
