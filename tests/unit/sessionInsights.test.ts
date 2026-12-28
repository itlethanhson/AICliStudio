import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInsightOverview, getLiveContext, getSessionInsight, listCodexConversations, listInsightSessions } from '../../server/src/services/sessionInsightsService.js';
import { redactTranscriptSecrets } from '../../server/src/services/persistentContextService.js';
import { agyPrompt, codexPrompt, estimateTokens } from '../../server/src/services/sessionTranscripts.js';

const CLAUDE_ID = '11111111-2222-4333-8444-555555555555';
let root: string;
let workspace: string;

const writeRows = (file: string, rows: unknown[]) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The last line is cut on purpose, as in a chat that is still being written.
  fs.writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n{"type":"assis`);
};
const time = (minute: number) => new Date(Date.UTC(2026, 11, 1, 8, minute)).toISOString();

const claudeReply = (id: string, minute: number, usage: number[], content: unknown[] = []) => ({
  type: 'assistant',
  timestamp: time(minute),
  message: {
    id, model: 'claude-test', content,
    usage: { input_tokens: usage[0], cache_read_input_tokens: usage[1], cache_creation_input_tokens: usage[2], output_tokens: usage[3] },
  },
});
const claudeResult = (id: string, content: unknown) => ({
  type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
});
const claudeFile = (name = CLAUDE_ID) =>
  path.join(root, 'claude', 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'), `${name}.jsonl`);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-insights-')));
  workspace = path.join(root, 'ws');
  fs.mkdirSync(workspace);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'claude'));
  vi.stubEnv('CODEX_HOME', path.join(root, 'codex'));
  vi.stubEnv('AICLI_AGY_BASE_DIR', path.join(root, 'agy'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Claude chats', () => {
  it('counts each reply once and leaves out injected messages', async () => {
    writeRows(claudeFile(), [
      { type: 'user', timestamp: time(0), message: { content: 'Sửa lỗi đăng nhập giúp tôi' } },
      { type: 'user', isMeta: true, message: { content: 'injected' } },
      claudeReply('m1', 1, [10, 0, 30_000, 1], [{ type: 'text', text: 'Đang xem' }]),
      claudeReply('m1', 1, [10, 0, 30_000, 50], [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path.join(workspace, 'src', 'a.ts') } }]),
      claudeResult('t1', 'x'.repeat(40_000)),
      claudeReply('m2', 2, [5, 30_010, 8_000, 70], [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: path.join(workspace, 'src', 'a.ts') } }]),
      claudeResult('t2', 'ok'),
      { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' } },
      { type: 'user', isCompactSummary: true, message: { content: 'summary' } },
      claudeReply('m3', 3, [5, 0, 20_000, 30], [{ type: 'text', text: 'Đã xong, khóa sk-ant-abcdefghijklmnop' }]),
    ]);
    writeRows(path.join(claudeFile().replace('.jsonl', ''), 'subagents', 'agent-1.jsonl'), [
      { ...claudeReply('s1', 1, [100, 0, 0, 9]), isSidechain: true },
    ]);

    const insight = (await getSessionInsight(workspace, 'claude', CLAUDE_ID))!;
    expect(insight.totals).toEqual({ input: 20, cacheRead: 30_010, cacheWrite: 58_000, output: 150 });
    expect(insight.calls.map((call) => call.context)).toEqual([30_010, 38_015, 20_005]);
    expect(insight.calls[2].compacted).toBe(true);
    expect(insight.compactions).toBe(1);
    expect(insight.prompts).toEqual([expect.objectContaining({ text: 'Sửa lỗi đăng nhập giúp tôi', calls: 3, output: 150 })]);
    expect(insight.subagents).toEqual({ count: 1, tokens: { input: 100, cacheRead: 0, cacheWrite: 0, output: 9 } });
    expect(insight.editedFiles).toEqual(['src/a.ts']);
    // 40.000 letters look like 10.000 tokens, but the context only grew by 8.005. Only one call read it before compaction.
    expect(insight.bigOutputs).toEqual([{ tool: 'Read', target: 'src/a.ts', tokens: 8_005, rereadBy: 1 }]);
    expect(insight.handoffText).toContain('- src/a.ts');
    expect(insight.handoffText).not.toContain('sk-ant-');
  });

  it('points out long chats, heavy starts, repeated reads and lost cache', async () => {
    const file = path.join(workspace, 'big.ts');
    const rows: unknown[] = [{ type: 'user', timestamp: time(0), message: { content: 'Làm việc lớn' } }];
    for (let i = 0; i < 40; i += 1) {
      const context = 90_000 + i * 2_000;
      // Calls 20 and 30 come after a break and find no cache.
      const lost = i === 20 || i === 30;
      rows.push(
        claudeReply(`m${i}`, i + (i >= 20 ? 30 : 0) + (i >= 30 ? 30 : 0), lost ? [0, 0, context, 10] : [0, context, 0, 10], [
          { type: 'tool_use', id: `t${i}`, name: 'Read', input: { file_path: file } },
        ]),
        claudeResult(`t${i}`, 'y'.repeat(4_000))
      );
    }
    writeRows(claudeFile(), rows);
    const { findings, planText } = (await getSessionInsight(workspace, 'claude', CLAUDE_ID))!;
    const ids = findings.map((finding) => finding.id);
    expect(ids).toEqual(expect.arrayContaining(['long-context', 'start-overhead', 'repeat-reads', 'cache-miss', 'single-tool-calls']));
    expect(ids).not.toContain('compactions');
    expect(findings.find((finding) => finding.id === 'cache-miss')?.detail).toContain('2 lần sau khi nghỉ');
    expect(findings.find((finding) => finding.id === 'repeat-reads')?.detail).toContain('big.ts (40 lần)');
    expect(planText).toContain('Không đọc lại file đã đọc');
  });

  it('rates repeated compactions and heavy output, telling code from answers', async () => {
    const rows: unknown[] = [{ type: 'user', timestamp: time(0), message: { content: 'Viết nhiều file' } }];
    for (let i = 0; i < 12; i += 1) {
      if (i % 2 === 1) rows.push({ type: 'system', subtype: 'compact_boundary' });
      rows.push(claudeReply(`m${i}`, i, [10, 20_000, i % 2 === 1 ? 50_000 : 300_000, 25_000], [
        { type: 'tool_use', id: `t${i}`, name: 'Write', input: { file_path: 'a.ts', content: 'c'.repeat(36_000) } },
        { type: 'text', text: 'd'.repeat(4_000) },
      ]));
    }
    writeRows(claudeFile(), rows);
    const { findings, written } = (await getSessionInsight(workspace, 'claude', CLAUDE_ID))!;
    const compactions = findings.find((finding) => finding.id === 'compactions')!;
    // Six compactions, each followed by a call that wrote 50.000 tokens to the cache and read 10 without it.
    expect(compactions).toMatchObject({ level: 'high', tokens: 300_060 });
    expect(compactions.detail).toContain('nén 6 lần');
    expect(compactions.detail).toContain('300 nghìn token');
    // 300.000 tokens written is far below 40% of the input here, and still worth saying.
    const output = findings.find((finding) => finding.id === 'long-output')!;
    expect(output.level).toBe('high');
    expect(output.detail).toContain('90% là code và lệnh');
    expect(output.detail).toContain('còn lại không có trong log');
    expect(output.action).toMatch(/^Giảm mức suy nghĩ.*chỉ giảm được ít/);
    expect(written.answers).toBe(12_000);
    const levels = findings.map((finding) => finding.level);
    expect(levels).toEqual([...levels].sort((a, b) => ['high', 'medium', 'info'].indexOf(a) - ['high', 'medium', 'info'].indexOf(b)));
  });

  it('only opens chats of the given workspace', async () => {
    writeRows(claudeFile(), [
      { type: 'user', message: { content: 'xin chào' } },
      claudeReply('m1', 1, [10, 0, 0, 1]),
    ]);
    expect(await getSessionInsight(path.join(root, 'other'), 'claude', CLAUDE_ID)).toBeNull();
    expect(await getSessionInsight(workspace, 'claude', `../${CLAUDE_ID}`)).toBeNull();
    expect(await getSessionInsight(workspace, 'codex', CLAUDE_ID)).toBeNull();
  });
});

describe('Context of a running terminal', () => {
  const OTHER_ID = '99999999-2222-4333-8444-555555555555';
  let count = 0;
  const terminal = (extra: object = {}) => ({
    terminalId: `terminal-${(count += 1)}`, cli: 'claude', workspace, pid: 4242, startedAt: Date.now() - 60_000, shared: false, ...extra,
  });
  const chat = (id: string, context: number, tail: unknown[] = []) =>
    writeRows(claudeFile(id), [
      { type: 'user', message: { content: `Phiên ${id.slice(0, 4)}` } },
      claudeReply('m1', 1, [10, 0, 20_000, 1]),
      claudeReply('m2', 2, [0, context, 0, 1]),
      ...tail,
    ]);
  const note = (sessionId: string, startedAt: number) => {
    fs.mkdirSync(path.join(root, 'claude', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(root, 'claude', 'sessions', '4242.json'), JSON.stringify({ pid: 4242, sessionId, startedAt }));
  };

  it('follows the chat Claude notes for the process, also after /clear', async () => {
    chat(CLAUDE_ID, 130_000);
    chat(OTHER_ID, 50_000);
    const running = terminal({ shared: true });
    note(CLAUDE_ID, Date.now());
    expect(await getLiveContext(running)).toMatchObject({ session: { id: CLAUDE_ID }, context: 130_000 });
    note(OTHER_ID, Date.now());
    expect(await getLiveContext(running)).toMatchObject({ session: { id: OTHER_ID }, context: 50_000 });
  });

  it('says nothing rather than guess between two terminals', async () => {
    chat(CLAUDE_ID, 130_000);
    // Left by an earlier process that had the same id.
    note(CLAUDE_ID, Date.now() - 3_600_000);
    expect(await getLiveContext(terminal({ shared: true }))).toEqual({ session: null, context: 0 });
    expect(await getLiveContext(terminal({ shared: true, resumed: CLAUDE_ID }))).toMatchObject({ context: 130_000 });
    expect(await getLiveContext(terminal())).toMatchObject({ context: 130_000 });
    // Written before this terminal was opened.
    expect(await getLiveContext(terminal({ startedAt: Date.now() + 60_000 }))).toEqual({ session: null, context: 0 });
    expect(await getLiveContext(terminal({ cli: 'custom' }))).toEqual({ session: null, context: 0 });
  });

  it('tells a chat that is still empty after /clear from one it cannot find', async () => {
    chat(CLAUDE_ID, 130_000);
    note(OTHER_ID, Date.now());
    expect(await getLiveContext(terminal())).toEqual({ session: null, context: 0, empty: true });
    expect((await getLiveContext(terminal({ resumed: OTHER_ID }))).empty).toBeUndefined();
  });

  it('reads only the end of a long log and waits for a new count after a compaction', async () => {
    const filler = Array.from({ length: 40 }, () => claudeResult('x', 'z'.repeat(10_000)));
    chat(CLAUDE_ID, 130_000, filler);
    expect(await getLiveContext(terminal({ resumed: CLAUDE_ID }))).toMatchObject({ context: 130_000 });
    chat(CLAUDE_ID, 130_000, [{ type: 'system', subtype: 'compact_boundary' }]);
    expect(await getLiveContext(terminal({ resumed: CLAUDE_ID }))).toMatchObject({ session: { id: CLAUDE_ID }, context: 0 });
  });
});

describe('Codex chats', () => {
  it('finds the chat of each terminal in one workspace by when Codex was opened', async () => {
    const now = Date.now();
    const write = (id: string, openedAt: number, folder = 'sessions') =>
      writeRows(path.join(root, 'codex', folder, `rollout-${id}.jsonl`), [
        { type: 'session_meta', payload: { id, cwd: workspace, source: 'cli', timestamp: new Date(openedAt).toISOString() } },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Việc ${id}` }] } },
      ]);
    const find = async (startedAt: number, extra: object = {}) =>
      (await getLiveContext({ terminalId: `${startedAt}${JSON.stringify(extra)}`, cli: 'codex', workspace, pid: 1, startedAt, shared: true, ...extra }, true)).session?.id;
    // Both files are written later, with the first prompt of each chat.
    write('one', now - 598_000);
    write('two', now - 298_000);
    write('old', now - 900_000, 'archived_sessions');
    expect(await find(now - 600_000)).toBe('one');
    expect(await find(now - 300_000)).toBe('two');
    // Two terminals opened together, or one that has not been used yet.
    expect(await find(now - 300_000, { crowded: true })).toBeUndefined();
    expect(await find(now - 100_000)).toBeUndefined();
    // An archived chat cannot be resumed.
    expect((await listCodexConversations(workspace)).map((item) => item.id).sort()).toEqual(['one', 'two']);
  });

  const usage = (input: number, cached: number, output: number, total: number) => ({
    type: 'event_msg', timestamp: time(total),
    payload: {
      type: 'token_count',
      info: { last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output }, total_token_usage: { total_tokens: total } },
    },
  });

  it('splits cached input, skips repeated counts and helper agents', async () => {
    const dir = path.join(root, 'codex', 'sessions', '2026', '12', '01');
    const user = (text: string) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    writeRows(path.join(dir, 'rollout-a.jsonl'), [
      { type: 'session_meta', payload: { id: 'codex-1', cwd: workspace.toUpperCase(), source: 'cli' } },
      { type: 'turn_context', payload: { model: 'gpt-test' } },
      user('# AGENTS.md instructions for x'),
      user('# Context from my IDE setup:\n## Open tabs:\n- a.ts\n## My request:\nThêm nút xuất file'),
      { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"cat src/a.ts"}' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }, { type: 'input_text', text: 'z'.repeat(16_000) }] } },
      usage(1_000, 200, 20, 1),
      usage(1_000, 200, 20, 1),
      usage(6_000, 1_000, 30, 2),
    ]);
    writeRows(path.join(dir, 'rollout-b.jsonl'), [
      { type: 'session_meta', payload: { id: 'codex-2', cwd: workspace, source: { subagent: {} } } },
    ]);
    expect(await listInsightSessions(workspace)).toEqual([expect.objectContaining({ cli: 'codex', id: 'codex-1', title: 'Thêm nút xuất file' })]);
    const insight = (await getSessionInsight(workspace, 'codex', 'codex-1'))!;
    expect(insight.totals).toEqual({ input: 5_800, cacheRead: 1_200, cacheWrite: 0, output: 50 });
    expect(insight.models).toEqual(['gpt-test']);
    expect(insight.tools).toEqual([{ name: 'exec_command', calls: 1, outputTokens: 4_000, images: 1 }]);
    expect(insight.bigOutputs[0]).toMatchObject({ target: 'cat src/a.ts', rereadBy: 1 });
  });
});

describe('Agy chats', () => {
  it('reads the transcript, matching results to calls by order', async () => {
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const base = path.join(root, 'agy');
    fs.mkdirSync(path.join(base, 'conversations'), { recursive: true });
    fs.writeFileSync(path.join(base, 'conversations', `${id}.pb`), 'x');
    writeRows(path.join(base, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'), [
      { type: 'USER_INPUT', created_at: time(0), content: '<USER_REQUEST>\nViết test\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x' },
      { type: 'PLANNER_RESPONSE', model: 'gemini-test', input_tokens: 100, cache_read_tokens: 900, output_tokens: 5, tool_calls: [{ name: 'update_focus' }, { name: 'read_file', args: { Path: 'a.ts' } }] },
      { type: 'GENERIC', content: 'ok' },
      { type: 'GENERIC', content: 'w'.repeat(400) },
      { type: 'CHECKPOINT' },
      { type: 'PLANNER_RESPONSE', input_tokens: 300, output_tokens: 7, content: 'Xong' },
    ]);
    const { listAgyConversations } = await import('../../server/src/services/cliSettingsService.js');
    const listed = await listAgyConversations({ baseDir: base, skipCli: true, includeAll: true } as never);
    expect(listed.map((item) => item.id)).toContain(id);

    const { readTranscript } = await import('../../server/src/services/sessionTranscripts.js');
    const transcript = await readTranscript('agy', path.join(base, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'));
    expect(transcript.prompts[0].text).toBe('Viết test');
    expect(transcript.calls.map((call) => [call.input, call.cacheRead, call.toolCalls])).toEqual([[100, 900, 2], [300, 0, 0]]);
    expect(transcript.tools.map((tool) => [tool.name, tool.tokens])).toEqual([['update_focus', 1], ['read_file', 100]]);
    expect(transcript.compactions).toEqual([1]);
    expect(transcript.lastAnswer).toBe('Xong');
  });
});

it('gives default rules and no findings for an empty workspace', async () => {
  const overview = await getInsightOverview(workspace);
  expect(overview).toMatchObject({ sessions: [], available: 0, findings: [] });
  expect(overview.planText).toContain('Vẫn chạy đủ kiểm tra');
});

it('extracts prompts and estimates sizes', () => {
  expect(codexPrompt(['<environment_context>x', '# Context from my IDE setup:\nx'])).toBe('');
  expect(codexPrompt(['# Context from my IDE setup:\n## My request for Codex:\nabc'])).toBe('abc');
  expect(agyPrompt('chào\n<ADDITIONAL_METADATA>x')).toBe('chào');
  expect(estimateTokens('abcdefgh')).toBe(2);
  expect(estimateTokens('ớớớớ')).toBe(2);
});

it('hides access tokens found in commands', () => {
  const secret = 'Zz9'.repeat(10);
  for (const text of [`-H "X-Figma-Token: figd_${secret}"`, `github_pat_${secret}`, `"X-Api-Key": "${secret}"`, `gho_${secret}`]) {
    expect(redactTranscriptSecrets(text)).not.toContain(secret);
  }
  expect(redactTranscriptSecrets('Authorization: Bearer abcdefghijklmnopqrstuv')).toBe('Authorization: Bearer [REDACTED_TOKEN]');
  expect(redactTranscriptSecrets('maxTokens: 4096, token: string')).toBe('maxTokens: 4096, token: string');
});
