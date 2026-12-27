// Status line wrapper passed to Claude Code through `--settings` (see claudeUsageService.ts).
// It stores the rate limits of each account, then runs the user's own status line command unchanged.
// Usage: node claude-statusline.mjs <output.json>
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
};

const input = fs.readFileSync(0, 'utf8');
const configDir = process.env.CLAUDE_CONFIG_DIR;

try {
  saveRateLimits(process.argv[2], JSON.parse(input).rate_limits);
} catch {
  // Never let usage tracking break the status line.
}
process.exitCode = runUserStatusLine();

function saveRateLimits(outFile, limits) {
  if (!outFile || !limits) return;
  const account = readJson(path.join(configDir || os.homedir(), '.claude.json'))?.oauthAccount?.accountUuid ?? null;
  const previous = readJson(outFile);
  // After a switch, the earlier account's numbers move to `others` so its reset times stay known.
  const others = { ...previous?.others };
  let windows = { ...previous?.windows };
  if (previous && previous.account !== account) {
    if (previous.account) {
      delete others[previous.account];
      others[previous.account] = windows;
    }
    windows = { ...others[account] };
    delete others[account];
  }
  // A session opened before the switch can still report the earlier account's windows.
  const isSame = (other, key) =>
    Number.isFinite(limits[key]?.resets_at) && other[key]?.resetsAt === limits[key].resets_at;
  if (Object.values(others).some((o) => isSame(o, 'five_hour') && isSame(o, 'seven_day'))) return;

  const now = Date.now();
  let changed = false;

  for (const key of ['five_hour', 'seven_day']) {
    const usedPercentage = limits[key]?.used_percentage;
    const resetsAt = limits[key]?.resets_at;
    if (!Number.isFinite(usedPercentage) || !Number.isFinite(resetsAt)) continue;
    // Usage only grows inside a window, so an idle session re-rendering old numbers must not win.
    const old = windows[key];
    if (old && (old.resetsAt > resetsAt || (old.resetsAt === resetsAt && old.usedPercentage > usedPercentage))) continue;
    windows[key] = { usedPercentage, resetsAt, capturedAt: now };
    changed = true;
  }
  if (!changed) return;

  const tmp = `${outFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ account, windows, others: Object.fromEntries(Object.entries(others).slice(-20)) }));
    fs.renameSync(tmp, outFile);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function runUserStatusLine() {
  const settings = readJson(path.join(configDir || path.join(os.homedir(), '.claude'), 'settings.json'));
  const command = settings?.statusLine?.command;
  if (typeof command !== 'string' || !command.trim()) return 0;
  // Claude Code runs status lines through Git Bash (which sets SHELL), or PowerShell without it.
  const shell = process.env.SHELL;
  const [file, args] = shell
    ? [shell, ['-c', command]]
    : ['powershell.exe', ['-NoLogo', '-NoProfile', '-Command', command]];
  const result = spawnSync(file, args, { input, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  return result.status ?? 1;
}
