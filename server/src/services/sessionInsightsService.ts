import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeWorkspacePath,
  type InsightBigOutput,
  type InsightCli,
  type InsightOverview,
  type InsightSessionItem,
  type InsightTokens,
  type InsightTool,
  type LiveContext,
  type SessionInsight,
} from '@aiclistudio/shared';
import { findProjectDir, listClaudeConversations, type ClaudeConversationItem } from './claudeConversationService.js';
import { formatBytesShort, formatDateMinute, listAgyConversations } from './cliSettingsService.js';
import { getAntigravityBaseDir } from './conversationPortabilityService.js';
import { redactTranscriptSecrets } from './persistentContextService.js';
import { buildFindings, buildHandoffText, buildPlanText, LEVEL_ORDER } from './sessionAdvice.js';
import {
  contextOf,
  listCodexSessionFiles,
  readClaudeSubagents,
  readLastContext,
  readTranscript,
  type Transcript,
  type TranscriptTool,
} from './sessionTranscripts.js';

type SessionFile = InsightSessionItem & { file: string; startedAt?: number };

const OVERVIEW_SESSIONS = 10;
const CACHE_LIMIT = 60;
/** Outputs at least this big are worth naming. */
export const BIG_OUTPUT_TOKENS = 3_000;

const insightCache = new Map<string, { stamp: string; insight: SessionInsight }>();

async function listClaudeFiles(workspace: string): Promise<SessionFile[]> {
  const dir = await findProjectDir(workspace);
  if (!dir) return [];
  const items = await listClaudeConversations(workspace);
  return withStats(items.map(({ id, title }) => ({ cli: 'claude' as const, id, title, files: [path.join(dir, `${id}.jsonl`)] })));
}

async function listAgyFiles(workspace: string): Promise<SessionFile[]> {
  // A custom base folder means an isolated setup, so do not look into the real one.
  const bases = process.env.AICLI_AGY_BASE_DIR
    ? [getAntigravityBaseDir()]
    : [getAntigravityBaseDir(), path.join(os.homedir(), '.gemini', 'antigravity-cli')];
  const items = await listAgyConversations({ workspace, skipCli: Boolean(process.env.AICLI_AGY_BASE_DIR) });
  return withStats(
    items.map(({ id, title }) => ({
      cli: 'agy' as const,
      id,
      title: title || id.slice(0, 8),
      files: bases.flatMap((base) =>
        ['transcript_full.jsonl', 'transcript.jsonl'].map((name) =>
          path.join(base, 'brain', id, '.system_generated', 'logs', name)
        )
      ),
    }))
  );
}

async function withStats(
  items: Array<{ cli: InsightCli; id: string; title: string; files: string[] }>
): Promise<SessionFile[]> {
  const found = await Promise.all(
    items.map(async ({ files, ...item }): Promise<SessionFile | null> => {
      for (const file of files) {
        const stat = await fs.stat(file).catch(() => null);
        if (stat?.isFile()) return { ...item, file, modified: stat.mtime.toISOString(), sizeBytes: stat.size };
      }
      return null;
    })
  );
  return found.filter((item) => item !== null);
}

async function listCodexFiles(workspace: string): Promise<SessionFile[]> {
  const target = normalizeWorkspacePath(workspace);
  return (await listCodexSessionFiles())
    .filter((item) => normalizeWorkspacePath(item.cwd) === target)
    .map(({ id, title, file, startedAt, mtimeMs, size }) => ({
      cli: 'codex',
      startedAt,
      id,
      title: title || id.slice(0, 8),
      file,
      modified: new Date(mtimeMs).toISOString(),
      sizeBytes: size,
    }));
}

const LISTERS: Record<InsightCli, (workspace: string) => Promise<SessionFile[]>> = {
  claude: listClaudeFiles,
  codex: listCodexFiles,
  agy: listAgyFiles,
};

async function listFiles(workspace: string, clis = Object.keys(LISTERS) as InsightCli[]): Promise<SessionFile[]> {
  // One CLI with an unreadable folder must not hide the chats of the others.
  const lists = await Promise.allSettled(clis.map((cli) => LISTERS[cli](workspace)));
  return lists
    .flatMap((list) => (list.status === 'fulfilled' ? list.value : []))
    .map((item) => ({ ...item, title: redactTranscriptSecrets(item.title) }))
    .sort((a, b) => b.modified.localeCompare(a.modified));
}

const publicItem = ({ file: _file, startedAt: _startedAt, ...item }: SessionFile): InsightSessionItem => item;

/** Saved chats of one workspace that have a readable log, newest first. */
export async function listInsightSessions(workspace: string): Promise<InsightSessionItem[]> {
  return (await listFiles(workspace)).map(publicItem);
}

/** Saved Codex chats of one workspace that `codex resume` can open, newest first. */
export async function listCodexConversations(workspace: string): Promise<ClaudeConversationItem[]> {
  return (await listFiles(workspace, ['codex']))
    .filter((item) => !/[\\/]archived_sessions[\\/]/.test(item.file))
    .map(({ id, title, sizeBytes, modified }) => ({
      id,
      title,
      size: formatBytesShort(sizeBytes),
      modified: formatDateMinute(new Date(modified)),
    }));
}

/** The id is only ever looked up in the workspace list, never used to build a path. */
export async function getSessionInsight(workspace: string, cli: string, id: string): Promise<SessionInsight | null> {
  const item = (await listFiles(workspace)).find((entry) => entry.cli === cli && entry.id === id);
  return item ? analyseFile(item, workspace) : null;
}

export interface LiveTerminal {
  terminalId: string;
  cli: string;
  workspace: string;
  pid: number;
  startedAt: number;
  /** The chat it was opened with, or 'latest' when the CLI picked one itself. */
  resumed?: string;
  /** Another terminal runs the same CLI in the same workspace. */
  shared: boolean;
  /** One of those was opened at almost the same moment. */
  crowded?: boolean;
}

const LOCATE_MS = 60_000;
/** A chat that is not there yet appears with the first prompt. */
const RETRY_MS = 8_000;
/** Codex notes when it was opened, normally two seconds after its terminal. */
export const CODEX_OPEN_MS = 20_000;
const located = new Map<string, { at: number; id: string | undefined; item: SessionFile | null }>();

/** Claude Code notes the open chat of each process, and updates it after /clear or /resume. */
async function claudeChatOf(terminal: LiveTerminal): Promise<string | undefined> {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  try {
    const entry = JSON.parse(await fs.readFile(path.join(dir, 'sessions', `${terminal.pid}.json`), 'utf8'));
    // Windows reuses process ids, so an entry from before this terminal belongs to someone else.
    if (entry.startedAt >= terminal.startedAt - 5_000 && typeof entry.sessionId === 'string') return entry.sessionId;
  } catch {
    // Older versions have no such file.
  }
  return undefined;
}

async function locateChat(terminal: LiveTerminal, cli: InsightCli, id: string | undefined): Promise<SessionFile | null> {
  const files = await listFiles(terminal.workspace, [cli]);
  if (id) return files.find((item) => item.id === id) ?? null;
  if (terminal.shared && !terminal.crowded && !terminal.resumed) {
    const opened = files.filter(
      ({ startedAt = 0 }) => startedAt >= terminal.startedAt && startedAt < terminal.startedAt + CODEX_OPEN_MS
    );
    if (opened.length === 1) return opened[0];
  }
  // Without that note only the times are left, which cannot tell two terminals apart.
  for (const item of files) {
    if (item.id === terminal.resumed) return item;
    if (terminal.shared || Date.parse(item.modified) < terminal.startedAt) continue;
    if (terminal.resumed === 'latest') return item;
    const stat = await fs.stat(item.file).catch(() => null);
    if (stat && stat.birthtimeMs >= terminal.startedAt) return item;
  }
  return null;
}

/** Context size of the chat a terminal is running. Asked often, so it only reads the end of one log. */
export async function getLiveContext(terminal: LiveTerminal, fresh = false): Promise<LiveContext> {
  if (!Object.hasOwn(LISTERS, terminal.cli)) return { session: null, context: 0 };
  const cli = terminal.cli as InsightCli;
  const id = cli === 'claude' ? await claudeChatOf(terminal) : undefined;
  let known = located.get(terminal.terminalId);
  if (fresh || !known || known.id !== id || Date.now() - known.at > (known.item ? LOCATE_MS : RETRY_MS)) {
    known = { at: Date.now(), id, item: await locateChat(terminal, cli, id) };
    located.delete(terminal.terminalId);
    located.set(terminal.terminalId, known);
    if (located.size > CACHE_LIMIT) located.delete(located.keys().next().value!);
  }
  // After /clear Claude names a chat that has no messages yet.
  if (!known.item) return { session: null, context: 0, ...(id && id !== terminal.resumed ? { empty: true } : {}) };
  try {
    return { session: publicItem(known.item), context: await readLastContext(cli, known.item.file) };
  } catch {
    // Deleted or moved to the archive meanwhile.
    located.delete(terminal.terminalId);
    return { session: null, context: 0 };
  }
}

export async function getInsightOverview(workspace: string): Promise<InsightOverview> {
  const files = await listFiles(workspace);
  const insights: SessionInsight[] = [];
  // One at a time: a log can be tens of megabytes.
  for (const item of files.slice(0, OVERVIEW_SESSIONS)) {
    try {
      const insight = await analyseFile(item, workspace);
      if (insight.calls.length) insights.push(insight);
    } catch {
      // Deleted or locked meanwhile.
    }
  }
  const merged = new Map<string, InsightOverview['findings'][number]>();
  for (const finding of insights.flatMap((insight) => insight.findings)) {
    const known = merged.get(finding.id);
    if (!known) merged.set(finding.id, { ...finding, sessions: 1 });
    else {
      // Keep the wording of the worst session as the example.
      const worse = LEVEL_ORDER[finding.level] - LEVEL_ORDER[known.level] || known.tokens - finding.tokens;
      const worst = worse < 0 ? finding : known;
      merged.set(finding.id, {
        ...worst,
        tokens: Math.max(known.tokens, finding.tokens),
        sessions: known.sessions + 1,
      });
    }
  }
  const findings = [...merged.values()].sort((a, b) => b.sessions - a.sessions || b.tokens - a.tokens);
  return {
    sessions: insights.map((insight) => ({
      session: insight.session,
      calls: insight.calls.length,
      prompts: insight.prompts.length,
      totals: insight.totals,
      averageContext: insight.averageContext,
      topFinding: insight.findings[0]?.title ?? null,
    })),
    available: files.length,
    totals: sumTokens(insights.map((insight) => insight.totals)),
    findings,
    planText: buildPlanText(findings),
  };
}

async function analyseFile(item: SessionFile, workspace: string): Promise<SessionInsight> {
  const stamp = `${item.modified}|${item.sizeBytes}`;
  const cached = insightCache.get(item.file);
  if (cached?.stamp === stamp) return { ...cached.insight, session: publicItem(item) };
  const [transcript, subagents] = await Promise.all([
    readTranscript(item.cli, item.file),
    item.cli === 'claude' ? readClaudeSubagents(item.file) : null,
  ]);
  const insight = analyseTranscript(publicItem(item), transcript, workspace, subagents);
  insightCache.delete(item.file);
  insightCache.set(item.file, { stamp, insight });
  if (insightCache.size > CACHE_LIMIT) insightCache.delete(insightCache.keys().next().value!);
  return insight;
}

export function sumTokens(list: InsightTokens[]): InsightTokens {
  const total = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const tokens of list) for (const key of Object.keys(total) as Array<keyof InsightTokens>) total[key] += tokens[key];
  return total;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

export function analyseTranscript(
  session: InsightSessionItem,
  transcript: Transcript,
  workspace: string,
  subagents: SessionInsight['subagents'] = null
): SessionInsight {
  const { calls, compactions } = transcript;
  const contexts = calls.map(contextOf);
  const read = contexts.reduce((sum, value) => sum + value, 0);
  const root = normalizeWorkspacePath(workspace);
  const shortPath = (file: string): string => {
    const clean = file.replace(/\\+/g, '/');
    return clean.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? clean.slice(root.length + 1) : clean;
  };
  const label = (tool: TranscriptTool): string =>
    clip(redactTranscriptSecrets(tool.editedFile || (tool.readFile && tool.target === tool.readFile) ? shortPath(tool.target) : tool.target), 140);
  const rereadBy = (tool: TranscriptTool): number =>
    Math.max(0, (compactions.find((index) => index > tool.callsBefore) ?? calls.length) - tool.callsBefore);

  const tools = new Map<string, InsightTool>();
  const reads = new Map<string, { target: string; times: number; tokens: number }>();
  const edited = new Set<string>();
  for (const tool of transcript.tools) {
    const stat = tools.get(tool.name) ?? { name: tool.name, calls: 0, outputTokens: 0, images: 0 };
    stat.calls += 1;
    stat.outputTokens += tool.tokens;
    stat.images += tool.images;
    tools.set(tool.name, stat);
    if (tool.editedFile) edited.add(shortPath(tool.editedFile));
    if (tool.readKey && tool.readFile) {
      const entry = reads.get(tool.readKey) ?? { target: redactTranscriptSecrets(shortPath(tool.readFile)), times: 0, tokens: 0 };
      entry.times += 1;
      entry.tokens += tool.tokens;
      reads.set(tool.readKey, entry);
    }
  }

  const bigOutputs: InsightBigOutput[] = transcript.tools
    .filter((tool) => tool.tokens >= BIG_OUTPUT_TOKENS)
    .map((tool) => ({ tool: tool.name, target: label(tool), tokens: tool.tokens, rereadBy: rereadBy(tool) }))
    .sort((a, b) => b.tokens * b.rereadBy - a.tokens * a.rereadBy);

  const prompts = transcript.prompts.map((prompt, index) => {
    const own = calls.filter((call) => call.prompt === index);
    return {
      text: clip(redactTranscriptSecrets(prompt.text), 600),
      at: prompt.at,
      calls: own.length,
      contextRead: own.reduce((sum, call) => sum + contextOf(call), 0),
      output: own.reduce((sum, call) => sum + call.output, 0),
    };
  });

  const base = {
    session,
    models: [...new Set(calls.map((call) => call.model).filter(Boolean))],
    totals: sumTokens(calls),
    subagents,
    firstContext: contexts[0] ?? 0,
    averageContext: calls.length ? Math.round(read / calls.length) : 0,
    peakContext: contexts.reduce((max, value) => Math.max(max, value), 0),
    compactions: compactions.length,
    written: transcript.written,
    calls: calls.map((call, index) => ({
      context: contexts[index],
      output: call.output,
      prompt: call.prompt,
      ...(compactions.includes(index) ? { compacted: true } : {}),
    })),
    prompts,
    tools: [...tools.values()].sort((a, b) => b.outputTokens - a.outputTokens || b.calls - a.calls),
    bigOutputs,
    repeatReads: [...reads.values()].filter((entry) => entry.times >= 3).sort((a, b) => b.tokens - a.tokens),
    editedFiles: [...edited],
  };
  const findings = buildFindings(base, transcript);
  return {
    ...base,
    bigOutputs: bigOutputs.slice(0, 12),
    findings,
    planText: buildPlanText(findings),
    handoffText: buildHandoffText(base, redactTranscriptSecrets(transcript.lastAnswer)),
  };
}
