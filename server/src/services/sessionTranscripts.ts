import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { InsightCli, InsightTokens } from '@aiclistudio/shared';

export interface TranscriptCall extends InsightTokens {
  at: number;
  model: string;
  /** Number of prompts seen so far, minus one. */
  prompt: number;
  toolCalls: number;
}

export interface TranscriptTool {
  name: string;
  target: string;
  /** Set when the tool read one file; includes the line range, so other parts of the file do not count as repeats. */
  readKey?: string;
  readFile?: string;
  editedFile?: string;
  /** Calls made before the output came back. The next call is the first one to read it. */
  callsBefore: number;
  tokens: number;
  images: number;
}

export interface Transcript {
  prompts: Array<{ text: string; at?: string; tokens: number }>;
  calls: TranscriptCall[];
  tools: TranscriptTool[];
  /** Number of calls made before each compaction. */
  compactions: number[];
  lastAnswer: string;
  /** Estimated from the log, which leaves out most of the hidden thinking. */
  written: { tools: number; answers: number };
}

/** Rough size only: CLIs log real counts per call, but not per tool output. Vietnamese needs more tokens per letter. */
export function estimateTokens(text: string): number {
  let wide = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) > 127) wide += 1;
  return Math.round((text.length - wide) / 4 + wide / 2);
}

const DATA_IMAGE = /data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+/g;

function measure(content: unknown): { tokens: number; images: number } {
  let tokens = 0;
  let images = 0;
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      const text = value.replace(DATA_IMAGE, () => {
        images += 1;
        return '';
      });
      tokens += estimateTokens(text);
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value && typeof value === 'object') {
      const part = value as Record<string, unknown>;
      if (part.type === 'image' || part.type === 'input_image') images += 1;
      else if (typeof part.text === 'string') visit(part.text);
      else tokens += estimateTokens(JSON.stringify(part));
    }
  };
  visit(content);
  return { tokens, images };
}

const READ_COMMAND = /(?:^|[\s;&|(`"'])(?:cat|type|Get-Content|gc|head|tail|sed\s+-n)\s+([^|;&\r\n`]+)/i;

function shellRead(command: string): string | undefined {
  const args = command.match(READ_COMMAND)?.[1];
  // Only paths with a file extension; options and heredocs are not files.
  return args?.match(/[^\s"'<>]*[\w-]\.[A-Za-z]\w{0,7}(?=$|["'\s)])/)?.[0];
}

const first = (input: Record<string, unknown>, ...keys: string[]): string => {
  for (const key of keys) if (typeof input[key] === 'string' && input[key]) return input[key] as string;
  return '';
};

function describeTool(name: string, input: Record<string, unknown> | string): Omit<TranscriptTool, 'callsBefore' | 'tokens' | 'images'> {
  const args = typeof input === 'string' ? { input } : input;
  const file = first(args, 'file_path', 'notebook_path', 'Path', 'AbsolutePath', 'TargetFile', 'path');
  const command = first(args, 'command', 'cmd', 'CommandLine', 'input', 'code');
  const target = (file || command || first(args, 'query', 'pattern', 'url', 'description', 'prompt', 'ToolName') || '')
    .replace(/\s+/g, ' ')
    .trim();
  const tool = { name, target };
  if (/^(edit|write|multiedit|notebookedit|edit_file|write_file|replace_file_content|write_to_file)$/i.test(name)) {
    return { ...tool, editedFile: file || undefined };
  }
  if (name === 'apply_patch' || command.includes('*** Begin Patch')) {
    const patched = command.match(/\*\*\* (?:Update|Add) File: ([^\r\n\\]+(?:\\(?!n)[^\r\n\\]+)*)/)?.[1]?.trim();
    return { ...tool, editedFile: patched };
  }
  if (/^(read|read_file|view_file)$/i.test(name) && file) {
    const range = [args.offset, args.limit, args.StartLine, args.EndLine, args.ByteOffset].map((v) => v ?? '').join(':');
    return { ...tool, readFile: file, readKey: `${file.toLowerCase()}|${range}` };
  }
  const read = command && shellRead(command);
  // The same file read by the same command: a different `sed -n` range is a different read.
  return read ? { ...tool, readFile: read, readKey: command } : tool;
}

class TranscriptBuilder {
  readonly prompts: Transcript['prompts'] = [];
  readonly calls: TranscriptCall[] = [];
  readonly tools: TranscriptTool[] = [];
  readonly compactions: number[] = [];
  lastAnswer = '';
  readonly written = { tools: 0, answers: 0 };
  private readonly pending = new Map<string, TranscriptTool>();

  prompt(text: string, at?: string): void {
    const clean = text.trim();
    if (clean) this.prompts.push({ text: clean.slice(0, 2000), at, tokens: estimateTokens(clean) });
  }

  call(tokens: InsightTokens, at: unknown, model: string): TranscriptCall {
    const call = { ...tokens, at: Date.parse(String(at)) || 0, model, prompt: this.prompts.length - 1, toolCalls: 0 };
    this.calls.push(call);
    return call;
  }

  answer(text: string): void {
    if (!text.trim()) return;
    this.lastAnswer = text.trim();
    this.written.answers += estimateTokens(text);
  }

  tool(id: string, name: string, input: Record<string, unknown> | string): void {
    this.written.tools += estimateTokens(typeof input === 'string' ? input : JSON.stringify(input));
    const tool = { ...describeTool(name, input), callsBefore: this.calls.length, tokens: 0, images: 0 };
    this.tools.push(tool);
    this.pending.set(id, tool);
  }

  result(id: string, content: unknown): void {
    const tool = this.pending.get(id);
    if (!tool) return;
    this.pending.delete(id);
    Object.assign(tool, measure(content), { callsBefore: this.calls.length });
  }

  compacted(): void {
    // Some CLIs log the same compaction twice.
    if (this.compactions.at(-1) !== this.calls.length) this.compactions.push(this.calls.length);
  }

  build(): Transcript {
    this.fitToRealGrowth();
    const { prompts, calls, tools, compactions, lastAnswer, written } = this;
    return { prompts, calls, tools, compactions, lastAnswer, written };
  }

  /** The context grew by a known amount, so tool outputs of that step cannot have been bigger than that. */
  private fitToRealGrowth(): void {
    const steps = new Map<number, TranscriptTool[]>();
    for (const tool of this.tools) steps.set(tool.callsBefore, [...(steps.get(tool.callsBefore) ?? []), tool]);
    for (const [step, tools] of steps) {
      const before = this.calls[step - 1];
      const after = this.calls[step];
      if (!before || !after || this.compactions.includes(step)) continue;
      const growth = contextOf(after) - contextOf(before);
      const estimated = tools.reduce((sum, tool) => sum + tool.tokens, 0);
      if (growth <= 0 || estimated <= growth) continue;
      for (const tool of tools) tool.tokens = Math.round((tool.tokens * growth) / estimated);
    }
  }
}

export const contextOf = (tokens: InsightTokens): number => tokens.input + tokens.cacheRead + tokens.cacheWrite;

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);

async function* readRows(file: string, start = 0): AsyncGenerator<any> {
  const stream = createReadStream(file, { encoding: 'utf8', start });
  try {
    for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
      try {
        const row = JSON.parse(line);
        if (row && typeof row === 'object') yield row;
      } catch {
        // The last line can be half written while the CLI is running.
      }
    }
  } finally {
    stream.destroy();
  }
}

const textParts = (content: unknown): string[] =>
  typeof content === 'string'
    ? [content]
    : Array.isArray(content)
      ? content.map((part) => part?.text).filter((text): text is string => typeof text === 'string')
      : [];

function claudeTokens(usage: any): InsightTokens {
  return {
    input: count(usage?.input_tokens),
    cacheRead: count(usage?.cache_read_input_tokens),
    cacheWrite: count(usage?.cache_creation_input_tokens),
    output: count(usage?.output_tokens),
  };
}

async function readClaude(file: string, sidechain: boolean, start = 0): Promise<Transcript> {
  const out = new TranscriptBuilder();
  const calls = new Map<string, TranscriptCall>();
  for await (const row of readRows(file, start)) {
    if (Boolean(row.isSidechain) !== sidechain) continue;
    if (row.type === 'system' && row.subtype === 'compact_boundary') out.compacted();
    const content = row.message?.content;
    if (row.type === 'user') {
      if (Array.isArray(content)) {
        for (const part of content) if (part?.type === 'tool_result') out.result(part.tool_use_id, part.content);
      }
      if (row.isMeta || row.isCompactSummary) continue;
      const text = textParts(content).filter((part) => !part.startsWith('<')).join('\n');
      if (!text.startsWith('[Request interrupted')) out.prompt(text, row.timestamp);
    } else if (row.type === 'assistant' && row.message?.model !== '<synthetic>') {
      // One reply is logged as several rows with the same id; the last one has the final counts.
      const id = String(row.message?.id ?? row.uuid);
      const tokens = claudeTokens(row.message?.usage);
      let call = calls.get(id);
      if (call) Object.assign(call, tokens);
      else {
        call = out.call(tokens, row.timestamp, String(row.message?.model ?? ''));
        calls.set(id, call);
      }
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type === 'tool_use') {
          call.toolCalls += 1;
          out.tool(part.id, part.name, part.input ?? {});
        } else if (part?.type === 'text') out.answer(String(part.text ?? ''));
      }
    }
  }
  return out.build();
}

/** Text the user typed, without the instructions and context Codex adds as extra "user" messages. */
export function codexPrompt(parts: string[]): string {
  return parts
    .map((part) => {
      const request = part.match(/## My request(?: for Codex)?:\s*([\s\S]*)/)?.[1];
      return request ?? (/^(<|# AGENTS\.md instructions|# Context from my IDE)/.test(part.trimStart()) ? '' : part);
    })
    .filter(Boolean)
    .join('\n');
}

function parseJson(value: unknown): Record<string, unknown> | string {
  try {
    const parsed = JSON.parse(String(value));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Free-form tools get plain text.
  }
  return String(value ?? '');
}

async function readCodex(file: string, start = 0): Promise<Transcript> {
  const out = new TranscriptBuilder();
  let model = '';
  let seen = '';
  let toolCalls = 0;
  let counted = 0;
  for await (const row of readRows(file, start)) {
    const item = row.payload;
    if (row.type === 'turn_context') model = String(item?.model ?? model);
    else if (row.type === 'compacted') out.compacted();
    else if (row.type === 'event_msg' && item?.type === 'token_count') {
      const last = item.info?.last_token_usage;
      if (!last) continue;
      // The same count is sent again when only the rate limits changed.
      const key = JSON.stringify([item.info.total_token_usage, last]);
      if (key === seen) continue;
      seen = key;
      const cacheRead = Math.min(count(last.cached_input_tokens), count(last.input_tokens));
      const tokens = { input: count(last.input_tokens) - cacheRead, cacheRead, cacheWrite: 0, output: count(last.output_tokens) };
      if (!contextOf(tokens)) continue;
      out.call(tokens, row.timestamp, model).toolCalls = toolCalls;
      toolCalls = 0;
      // Codex logs the count after the tools of that call have run, so their output belongs to the next call.
      for (const tool of out.tools.slice(counted)) tool.callsBefore = out.calls.length;
      counted = out.tools.length;
    } else if (row.type === 'response_item') {
      if (item?.type === 'message' && item.role === 'user') out.prompt(codexPrompt(textParts(item.content)), row.timestamp);
      else if (item?.type === 'message' && item.role === 'assistant') {
        out.answer(textParts(item.content).join('\n'));
      } else if (item?.type === 'function_call' || item?.type === 'custom_tool_call') {
        toolCalls += 1;
        out.tool(item.call_id, item.name, item.type === 'function_call' ? parseJson(item.arguments) : String(item.input ?? ''));
      } else if (item?.type === 'function_call_output' || item?.type === 'custom_tool_call_output') {
        out.result(item.call_id, item.output);
      }
    }
  }
  return out.build();
}

export function agyPrompt(content: unknown): string {
  const text = String(content ?? '');
  return (text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? text.split('<ADDITIONAL_METADATA>')[0]).trim();
}

async function readAgy(file: string, start = 0): Promise<Transcript> {
  const out = new TranscriptBuilder();
  // Tool results carry no id; they follow the reply that asked for them, in the same order.
  let waiting: string[] = [];
  let nextId = 0;
  for await (const row of readRows(file, start)) {
    const tokens = {
      input: count(row.input_tokens),
      cacheRead: count(row.cache_read_tokens),
      cacheWrite: 0,
      output: count(row.output_tokens),
    };
    if (row.type === 'USER_INPUT') out.prompt(agyPrompt(row.content), row.created_at);
    else if (row.type === 'CHECKPOINT') out.compacted();
    else if (row.type === 'GENERIC') {
      const id = waiting.shift();
      if (id) out.result(id, row.content);
    } else if (row.type === 'PLANNER_RESPONSE') {
      const toolCalls: any[] = Array.isArray(row.tool_calls) ? row.tool_calls : [];
      if (contextOf(tokens)) out.call(tokens, row.created_at, String(row.model ?? '')).toolCalls = toolCalls.length;
      waiting = toolCalls.map((tool) => {
        const id = String((nextId += 1));
        out.tool(id, String(tool?.name ?? ''), tool?.args ?? {});
        return id;
      });
      if (typeof row.content === 'string') out.answer(row.content);
    }
  }
  return out.build();
}

/** With `start`, reads from that byte on; a line cut in half there is skipped. */
export function readTranscript(cli: InsightCli, file: string, start = 0): Promise<Transcript> {
  if (cli === 'claude') return readClaude(file, false, start);
  return cli === 'codex' ? readCodex(file, start) : readAgy(file, start);
}

const TAIL_SIZES = [256 * 1024, 4 * 1024 * 1024];

/** What the last call read. Only the end of the log is needed, which matters for logs of tens of megabytes. */
export async function readLastContext(cli: InsightCli, file: string): Promise<number> {
  const { size } = await fs.stat(file);
  for (const tail of TAIL_SIZES) {
    const { calls, compactions } = await readTranscript(cli, file, Math.max(0, size - tail));
    // The size after a compaction is only known once the next call is logged.
    if (compactions.at(-1) === calls.length) return 0;
    const last = calls.at(-1);
    if (last) return contextOf(last);
    if (size <= tail) break;
  }
  return 0;
}

/** Claude's helper agents write their own files next to the chat. */
export async function readClaudeSubagents(file: string): Promise<{ count: number; tokens: InsightTokens } | null> {
  const dir = path.join(file.replace(/\.jsonl$/i, ''), 'subagents');
  const names = (await fs.readdir(dir, { recursive: true }).catch(() => [] as string[])).filter((name) => name.endsWith('.jsonl'));
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const name of names) {
    for (const call of (await readClaude(path.join(dir, name), true)).calls) {
      for (const key of Object.keys(tokens) as Array<keyof InsightTokens>) tokens[key] += call[key];
    }
  }
  return names.length ? { count: names.length, tokens } : null;
}

export interface CodexSessionFile {
  id: string;
  title: string;
  cwd: string;
  /** When Codex was opened, which is earlier than the file: that waits for the first prompt. */
  startedAt: number;
  file: string;
  mtimeMs: number;
  size: number;
}

type CodexHead = Pick<CodexSessionFile, 'id' | 'title' | 'cwd' | 'startedAt'>;
const codexHeads = new Map<string, CodexHead | null>();
const TITLE_ROWS = 60;

async function readCodexHead(file: string): Promise<CodexHead | null> {
  let head: CodexHead | null = null;
  let rows = 0;
  for await (const row of readRows(file)) {
    const item = row.payload;
    if (row.type === 'session_meta' && !head) {
      // Helper agents have their own file but are not chats the user opened.
      if (item?.source && typeof item.source === 'object') return null;
      head = { id: String(item?.id ?? ''), title: '', cwd: String(item?.cwd ?? ''), startedAt: Date.parse(item?.timestamp) || 0 };
    } else if (head && row.type === 'response_item' && item?.type === 'message' && item.role === 'user') {
      head.title = codexPrompt(textParts(item.content)).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (head.title) break;
    }
    if ((rows += 1) >= TITLE_ROWS) break;
  }
  return head?.id && head.cwd ? head : null;
}

export async function listCodexSessionFiles(): Promise<CodexSessionFile[]> {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const names = new Map<string, string>();
  for await (const row of readRowsIfExists(path.join(home, 'session_index.jsonl'))) {
    if (typeof row.id === 'string' && typeof row.thread_name === 'string') names.set(row.id, row.thread_name);
  }
  const found: CodexSessionFile[] = [];
  for (const folder of ['sessions', 'archived_sessions']) {
    const dir = path.join(home, folder);
    for (const name of await fs.readdir(dir, { recursive: true }).catch(() => [] as string[])) {
      if (!/rollout-[^\\/]*\.jsonl$/.test(name)) continue;
      const file = path.join(dir, name);
      try {
        const { mtimeMs, size } = await fs.stat(file);
        let head = codexHeads.get(file);
        // A chat just opened has no prompt yet, so look again until it has a title.
        if (head === undefined || head?.title === '') {
          head = await readCodexHead(file);
          codexHeads.set(file, head);
        }
        if (head) found.push({ ...head, title: names.get(head.id) || head.title, file, mtimeMs, size });
      } catch {
        // Moved to the archive or locked meanwhile.
      }
    }
  }
  return found;
}

async function* readRowsIfExists(file: string): AsyncGenerator<any> {
  if (await fs.stat(file).catch(() => null)) yield* readRows(file);
}
