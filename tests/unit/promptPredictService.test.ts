import { describe, expect, it } from 'vitest';
import {
  cleanPredictedContinuation,
  predictPromptContinuation,
  selectPreferredAgyGeminiModel,
} from '../../server/src/services/promptPredictService.js';

describe('promptPredictService', () => {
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

  it('skips prediction for short prompts and uses agy-gemini when prompt is long enough', async () => {
    const shortRes = await predictPromptContinuation({ prefixText: 'ngắn quá' });
    expect(shortRes.ok).toBe(true);
    expect(shortRes.suggestion).toBe('');
    expect(shortRes.source).toBe('none');

    let usedModel = '';
    const okRes = await predictPromptContinuation(
      { prefixText: 'Tôi muốn tạo API mới cho module quản lý đơn hàng,\nhỗ trợ lọc theo trạng thái và' },
      {
        resolveAgyExe: () => 'C:\\fake\\agy.exe',
        listModels: async () => [
          { id: 'claude-opus-5-5-high', label: 'Claude Opus' },
          { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
        ],
        runAgyPrint: async ({ model }) => {
          usedModel = model;
          return 'phân trang theo ngày tạo.\nViết thêm unit test cho endpoint mới.';
        },
      }
    );

    expect(usedModel).toBe('gemini-4-hydrogen-low');
    expect(okRes.ok).toBe(true);
    expect(okRes.source).toBe('agy-gemini');
    expect(okRes.model).toBe('gemini-4-hydrogen-low');
    expect(okRes.suggestion).toContain('phân trang theo ngày tạo.');
  });
});
