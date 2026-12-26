import { composer, expect, sendPrompt, startCli, test } from './fixtures/test.js';

test('fake CLI receives a Vietnamese prompt sent from the composer', async ({ app, studio }) => {
  await startCli(app, studio);
  const text = 'Xin chào, hãy kiểm tra tiếng Việt có dấu: ắ ằ ẳ ẵ ặ ơ ư đ';
  await sendPrompt(app, text);
  await expect.poll(() => studio.submits()).toEqual([text]);
  await expect(composer(app)).toHaveValue('');
});
