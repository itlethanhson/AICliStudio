import { expect, it } from 'vitest';
import { permissionMenu } from '../../shared/src/permissionMenu.js';
import { TerminalActivity } from '../../shared/src/terminalActivity.js';

it.each([
  '1. Hotline\n2. Zalo\n3. Messenger\n4. Google Map',
  '1. Hotline\n3. Messenger\n4. Google Map',
  '1. Hotline\n2. Zalo\n2. Messenger',
  '❯ 2. Old choice\n──────\nĐã xong',
])('does not treat output as a live menu: %s', output => {
  expect(permissionMenu(output)).toBeNull();
  const screen = output + '\n──────\n❯ \n──────\n? for shortcuts';
  const activity = new TerminalActivity();
  activity.observe('❯ 1. Yes\n2. No', true);
  activity.observe(screen, permissionMenu(screen) !== null);
  expect(activity.get().phase).toBe('idle');
  expect(activity.canDispatch(screen)).toBe(false);
});

it('keeps ambiguous permissions blocked and valid choices available', () => {
  for (const screen of ['❯ 2. Other', '❯ 1. Yes\n3. No', '1. Yes\n3. No', '1. A\n3. B\nEsc to cancel', 'Allow? (y/']) {
    expect(permissionMenu(screen)).toEqual({ kind: 'unknown', choices: [] });
  }
  expect(permissionMenu('Allow? (y/n)')?.kind).toBe('yn');
  expect(permissionMenu('❯ 1. Yes\n2. No')?.kind).toBe('numbered');
});
