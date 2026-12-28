export type InsightCli = 'claude' | 'codex' | 'agy';

export interface InsightSessionItem {
  cli: InsightCli;
  id: string;
  title: string;
  /** ISO time of the last write. */
  modified: string;
  sizeBytes: number;
}

/** Token counts as logged by the CLI. The three input kinds never overlap. */
export interface InsightTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** The chat a running terminal is writing to. `session` is null when it cannot be told for sure. */
export interface LiveContext {
  session: InsightSessionItem | null;
  /** What the last call had to read; 0 right after a compaction or before the first call. */
  context: number;
  /** The CLI is known to be in a new chat without messages, e.g. after /clear. */
  empty?: boolean;
}

/** Above this, most coding steps are paying for old chat rather than for the task at hand. */
export const LONG_CONTEXT = 100_000;

export interface InsightCall {
  /** Everything the model had to read for this call: input + cacheRead + cacheWrite. */
  context: number;
  output: number;
  /** Index into `prompts`, or -1 before the first one. */
  prompt: number;
  /** The CLI compacted the chat just before this call. */
  compacted?: boolean;
}

export interface InsightPrompt {
  text: string;
  at?: string;
  calls: number;
  /** Context read by all calls made for this prompt. */
  contextRead: number;
  output: number;
}

export interface InsightTool {
  name: string;
  calls: number;
  /** Estimated from the length of the output. */
  outputTokens: number;
  images: number;
}

export interface InsightBigOutput {
  tool: string;
  target: string;
  /** Estimated size. */
  tokens: number;
  /** How many later calls had to read it again before the chat was compacted. */
  rereadBy: number;
}

export type InsightFindingId =
  | 'long-context'
  | 'start-overhead'
  | 'big-outputs'
  | 'repeat-reads'
  | 'cache-miss'
  | 'images'
  | 'single-tool-calls'
  | 'compactions'
  | 'long-output';

export interface InsightFinding {
  id: InsightFindingId;
  level: 'high' | 'medium' | 'info';
  title: string;
  detail: string;
  action: string;
  /** Context tokens tied to this problem. Findings can overlap, so never add them up. */
  tokens: number;
}

export interface SessionInsight {
  session: InsightSessionItem;
  models: string[];
  totals: InsightTokens;
  /** Tokens of helper agents, which run in their own context (Claude only). */
  subagents: { count: number; tokens: InsightTokens } | null;
  firstContext: number;
  averageContext: number;
  peakContext: number;
  /** Visible part of the output, estimated: code and commands sent to tools, and text for the user. */
  written: { tools: number; answers: number };
  compactions: number;
  calls: InsightCall[];
  prompts: InsightPrompt[];
  tools: InsightTool[];
  bigOutputs: InsightBigOutput[];
  repeatReads: Array<{ target: string; times: number; tokens: number }>;
  editedFiles: string[];
  findings: InsightFinding[];
  /** Token-saving rules built from the findings, written so any AI can follow them. */
  planText: string;
  /** Short summary for opening a new chat instead of continuing this one. */
  handoffText: string;
}

export interface InsightOverview {
  sessions: Array<{
    session: InsightSessionItem;
    calls: number;
    prompts: number;
    totals: InsightTokens;
    averageContext: number;
    topFinding: string | null;
  }>;
  /** Sessions in this workspace, including the ones not analysed. */
  available: number;
  totals: InsightTokens;
  findings: Array<InsightFinding & { sessions: number }>;
  planText: string;
}
