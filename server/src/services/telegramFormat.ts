import type { CliQuotaWindow, CliUsageView } from '@aiclistudio/shared';

export function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} giây`;
  const min = Math.floor(sec / 60);
  if (min < 60) return sec % 60 ? `${min} phút ${sec % 60} giây` : `${min} phút`;
  return `${Math.floor(min / 60)} giờ ${min % 60} phút`;
}

export function formatReset(resetAt: string, now = Date.now()): string {
  const at = new Date(resetAt);
  const ms = at.getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return 'đã tới giờ hồi';
  const two = (n: number) => String(n).padStart(2, '0');
  const mins = Math.floor(ms / 60_000);
  const days = Math.floor(mins / 1440);
  const hrs = Math.floor((mins % 1440) / 60);
  const left = days > 0 ? `${days}n ${hrs}g` : hrs > 0 ? `${hrs}g ${mins % 60}p` : `${mins}p`;
  return `hồi sau ${left} (${two(at.getHours())}:${two(at.getMinutes())} ${two(at.getDate())}/${two(at.getMonth() + 1)})`;
}

const windowLabel = { five_hour: '5 giờ', seven_day: '7 ngày' } as const;

function quotaLine(q: CliQuotaWindow, now: number): string {
  const label = windowLabel[q.key as keyof typeof windowLabel] ?? q.key;
  // The CLI has not reported since the window reset, so the old percentage no longer applies.
  if (q.usedPercentage === null || Date.parse(q.resetsAt) <= now) return `• ${escapeHtml(label)}: đã hồi`;
  return `• ${escapeHtml(label)}: đã dùng <code>${Math.round(q.usedPercentage)}%</code>, ${formatReset(q.resetsAt, now)}`;
}

const MAX_EARLIER_ACCOUNTS = 5;

export function formatCliQuota(
  name: string,
  view: Pick<CliUsageView, 'plan' | 'quota' | 'accounts'>,
  now = Date.now()
): string {
  const { plan, quota, accounts } = view;
  const lines: string[] = [];
  if (!plan) lines.push(`<b>${name}</b>: chưa đọc được tài khoản`);
  else if (!plan.loggedIn) lines.push(`<b>${name}</b>: chưa đăng nhập`);
  else {
    const who = [plan.subscriptionType, plan.email].filter((v): v is string => Boolean(v)).map(escapeHtml).join(' · ');
    lines.push(`<b>${name}</b>${who ? ` · ${who}` : ''}`);
  }
  if (quota.length) lines.push(...quota.map((q) => quotaLine(q, now)));
  else if (plan?.loggedIn) lines.push('• Chưa có số liệu hạn mức');
  for (const account of accounts.slice(0, MAX_EARLIER_ACCOUNTS)) {
    lines.push(`Đã dùng trước đây: ${escapeHtml(account.email)}`);
    lines.push(...account.quota.map((q) => quotaLine(q, now)));
  }
  if (accounts.length > MAX_EARLIER_ACCOUNTS) lines.push(`… và ${accounts.length - MAX_EARLIER_ACCOUNTS} tài khoản khác`);
  return lines.join('\n');
}

const rule = /^\s*[─━═╭╰│┌└┐┘╮╯\s]+$/;

/** Drops frame lines and runs of blank lines, which waste space on a phone. */
export function tidyScreen(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.trim() || !rule.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .trimEnd();
}

/**
 * The answer sits between the last prompt the user sent and the CLI's input box.
 * Both start with the CLI's own marker, so nothing has to be tracked while it runs.
 */
export function lastReply(text: string): string {
  const lines = text.split('\n');
  const inputs = (marker: RegExp) => lines.flatMap((line, i) => (marker.test(line) ? [i] : []));
  // ">" also starts a quote in Markdown, so it only counts when the CLI has no marker of its own.
  let at = inputs(/^\s{0,2}[›❯](?:\s|$)/);
  if (at.length === 0) at = inputs(/^\s{0,2}>(?:\s|$)/);
  if (at.length === 0) return tidyScreen(text);
  const end = at[at.length - 1];
  const start = at.length > 1 ? at[at.length - 2] : -1;
  return tidyScreen(lines.slice(start + 1, end).join('\n')) || tidyScreen(text);
}

const timer = /\(?\b\d+(?:[.,]\d+)?\s?(?:ms|s|m|h|sec|min)\b(?:\s\d+\s?(?:s|m)\b)?/gi;

/** Screen text without the parts that keep moving, so one menu stays one request. */
export function menuIdentity(screen: string): string {
  return screen
    .split('\n')
    .map((line) => {
      const isStatus = /^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✢✳✶✻✽·*•◦]/.test(line) || /\(\s*(?:\d+[hm]\s*)*\d+(?:[.,]\d+)?\s?s\b/.test(line);
      return isStatus ? line.replace(/^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✢✳✶✻✽·*•◦]\s*/, '* ').replace(timer, '#') : line;
    })
    .join('\n');
}
