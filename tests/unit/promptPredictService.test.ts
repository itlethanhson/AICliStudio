import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildPredictionPrompt,
  cleanPredictedContinuation,
  clearPredictCache,
  predictPromptContinuation,
  selectPreferredAgyGeminiModel,
} from '../../server/src/services/promptPredictService.js';

describe('promptPredictService', () => {
  beforeEach(() => {
    clearPredictCache();
  });

  it('prefers lightweight Agy Gemini models over orchestrator or non-gemini models', () => {
    const picked = selectPreferredAgyGeminiModel([
      { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
      { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low)' },
      { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
    ]);
    expect(picked).toBe('gemini-4-hydrogen-low');
  });

  it('strips duplicated prefix, markdown fences, and caps to 3 lines', () => {
    const prefix = 'Hãy kiểm tra lỗi build trong server';
    const raw = [
      '```text',
      'Hãy kiểm tra lỗi build trong server và sửa các type bị thiếu.\nChạy lại npm run build\nChạy lại npm test\nDòng thứ 4 bị cắt',
      '```',
    ].join('\n');
    const cleaned = cleanPredictedContinuation(prefix, raw);
    expect(cleaned).toBe('và sửa các type bị thiếu.\nChạy lại npm run build\nChạy lại npm test');
  });

  it('includes branch and activeFile context in prediction prompt', () => {
    const prompt = buildPredictionPrompt({
      prefixText: 'Hãy viết unit test cho service',
      cli: 'claude',
      workspacePath: 'D:\\work\\AICliStudio',
      branch: 'feat/prompt-v2',
      activeFile: 'server/src/services/promptPredictService.ts',
    });
    expect(prompt).toContain('Target CLI: claude');
    expect(prompt).toContain('Workspace: AICliStudio');
    expect(prompt).toContain('Git branch: feat/prompt-v2');
    expect(prompt).toContain('Active file: server/src/services/promptPredictService.ts');
  });

  it('skips prediction for short prompts and uses agy-gemini + cache on repeat/extension', async () => {
    const shortRes = await predictPromptContinuation({ prefixText: 'ngắn quá' });
    expect(shortRes.ok).toBe(true);
    expect(shortRes.suggestion).toBe('');
    expect(shortRes.source).toBe('none');

    let usedModel = '';
    let calls = 0;
    const prefix = 'Tôi muốn tạo API mới cho module quản lý đơn hàng,\nhỗ trợ lọc theo trạng thái và';
    const deps = {
      resolveAgyExe: () => 'C:\\fake\\agy.exe',
      listModels: async () => [
        { id: 'claude-opus-5-5-high', label: 'Claude Opus' },
        { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
      ],
      runAgyPrint: async ({ model }: { model: string }) => {
        calls += 1;
        usedModel = model;
        return 'phân trang theo ngày tạo.\nViết thêm unit test cho endpoint mới.';
      },
    };

    const okRes = await predictPromptContinuation({ prefixText: prefix, cli: 'agy', branch: 'main' }, deps);
    expect(usedModel).toBe('gemini-4-hydrogen-low');
    expect(okRes.ok).toBe(true);
    expect(okRes.source).toBe('agy-gemini');
    expect(okRes.model).toBe('gemini-4-hydrogen-low');
    expect(okRes.suggestion).toContain('phân trang theo ngày tạo.');
    expect(calls).toBe(1);

    // Exact cache hit
    const cachedRes = await predictPromptContinuation({ prefixText: prefix, cli: 'agy', branch: 'main' }, deps);
    expect(cachedRes.source).toBe('cache');
    expect(cachedRes.suggestion).toBe(okRes.suggestion);
    expect(calls).toBe(1);

    // Extended prefix cache hit (user typed part of the suggestion)
    const extRes = await predictPromptContinuation(
      { prefixText: `${prefix} phân trang theo`, cli: 'agy', branch: 'main' },
      deps
    );
    expect(extRes.source).toBe('cache');
    expect(extRes.suggestion).toContain('ngày tạo.');
    expect(calls).toBe(1);
  });

  it('falls back to configured Model Profile API when agy fails or is unavailable', async () => {
    const res = await predictPromptContinuation(
      { prefixText: 'Kiểm tra lại hiệu năng query database trong controller', cli: 'codex' },
      {
        resolveAgyExe: () => null,
        resolveFallbackProfile: () => ({
          id: 'prof_1',
          name: 'Fast OpenAI',
          targetCli: 'codex',
          provider: 'openai',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini',
          authHeader: 'bearer',
        }),
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: 'và thêm index cho cột created_at.' } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )) as typeof fetch,
      }
    );

    expect(res.ok).toBe(true);
    expect(res.source).toBe('api-fallback');
    expect(res.model).toBe('gpt-4o-mini');
    expect(res.suggestion).toBe('và thêm index cho cột created_at.');
  });
});
