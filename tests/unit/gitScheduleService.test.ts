import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeDueAction,
  createDefaultWorkspaceSchedule,
  dismissGitScheduleSlot,
  executeGitScheduleAction,
  getGitScheduleStatus,
  getWorkspaceGitSchedule,
  saveWorkspaceGitSchedule,
} from '../../server/src/services/gitScheduleService.js';

describe('gitScheduleService', () => {
  let tmpDir: string;
  let scheduleFile: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-git-sched-'));
    scheduleFile = path.join(tmpDir, 'git_schedules.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('provides Mon-Fri 08:15 pull / 16:30 push and Sat 11:30 push defaults and respects snooze/dismiss', () => {
    const ws = path.join(tmpDir, 'proj');
    const def = createDefaultWorkspaceSchedule(ws);
    expect(def.days['1'].pullTime).toBe('08:15');
    expect(def.days['1'].pushTime).toBe('16:30');
    expect(def.days['6'].pullEnabled).toBe(false);
    expect(def.days['6'].pushTime).toBe('11:30');
    expect(def.days['0'].enabled).toBe(false);

    const saved = saveWorkspaceGitSchedule(ws, { enabled: true, mode: 'confirm' }, scheduleFile);
    // Not connected to git -> null
    const monMorning = new Date(2026, 11, 7, 8, 15, 0); // Monday 08:15
    expect(computeDueAction(saved, false, monMorning)).toBeNull();

    // Connected to git -> Pull due on Monday 08:15
    const duePull = computeDueAction(saved, true, monMorning);
    expect(duePull?.kind).toBe('pull');
    expect(duePull?.scheduledTime).toBe('08:15');

    // Snooze 15 min -> suppressed within 15 min, returns after 16 min
    const snoozed = dismissGitScheduleSlot(ws, duePull!.slotKey, 15, scheduleFile, monMorning.getTime());
    expect(computeDueAction(snoozed, true, new Date(monMorning.getTime() + 5 * 60_000))).toBeNull();
    expect(computeDueAction(snoozed, true, new Date(monMorning.getTime() + 16 * 60_000))?.kind).toBe('pull');

    // Dismiss for today -> pull no longer due; push due at 16:30
    const dismissed = dismissGitScheduleSlot(ws, duePull!.slotKey, undefined, scheduleFile, monMorning.getTime());
    const monEvening = new Date(2026, 11, 7, 16, 30, 0);
    expect(computeDueAction(dismissed, true, monEvening)?.kind).toBe('push');

    // Saturday 11:30 -> push due
    const satNoon = new Date(2026, 11, 12, 11, 30, 0); // 2026-12-12 is Saturday
    expect(computeDueAction(getWorkspaceGitSchedule(ws, scheduleFile), true, satNoon)?.kind).toBe('push');
  });

  it('does not start Git for a poll while nothing is due', async () => {
    const ws = path.join(tmpDir, 'proj');
    fs.mkdirSync(ws);
    execFileSync('git', ['init', ws], { windowsHide: true, stdio: 'ignore' });
    fs.writeFileSync(path.join(ws, 'a.txt'), 'x');
    saveWorkspaceGitSchedule(ws, { enabled: true, mode: 'confirm' }, scheduleFile);
    const at = (hour: number) => ({ filePath: scheduleFile, now: new Date(2026, 11, 7, hour, 15) });
    expect((await getGitScheduleStatus(ws, at(7))).changedFiles).toHaveLength(1);
    expect(await getGitScheduleStatus(ws, { ...at(7), dueOnly: true })).toMatchObject({ changedFiles: [], dueAction: null });
    expect((await getGitScheduleStatus(ws, { ...at(9), dueOnly: true })).changedFiles).toHaveLength(1);
  });

  it('executes scheduled push and pull against a local bare origin remote', async () => {
    const bareDir = path.join(tmpDir, 'remote.git');
    const localDir = path.join(tmpDir, 'local-ws');
    fs.mkdirSync(bareDir, { recursive: true });
    execFileSync('git', ['init', '--bare', bareDir], { windowsHide: true });

    execFileSync('git', ['clone', bareDir, localDir], { windowsHide: true });
    execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: localDir, windowsHide: true });
    execFileSync('git', ['config', 'user.email', 'tester@example.com'], { cwd: localDir, windowsHide: true });
    execFileSync('git', ['checkout', '-b', 'main'], { cwd: localDir, windowsHide: true });

    fs.writeFileSync(path.join(localDir, 'hello.txt'), 'v1\n', 'utf8');
    const pushRes = await executeGitScheduleAction(localDir, 'push', {
      commitMessage: 'chore: test push {date}',
      filePath: scheduleFile,
      now: new Date(2026, 11, 12, 11, 30, 0),
    });
    expect(pushRes.ok).toBe(true);
    expect(pushRes.config.history[0]?.kind).toBe('push');

    const pullRes = await executeGitScheduleAction(localDir, 'pull', {
      filePath: scheduleFile,
      now: new Date(2026, 11, 14, 8, 15, 0),
    });
    expect(pullRes.ok).toBe(true);
    expect(pullRes.config.history[0]?.kind).toBe('pull');
  });
});
