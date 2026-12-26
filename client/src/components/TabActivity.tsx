import { useEffect, useState, useSyncExternalStore } from 'react';
import { activityLabel, type TerminalActivity } from '../terminal/terminalActivity';

export function TabActivity({ activity, offline }: { activity: TerminalActivity; offline?: string }) {
  const { phase, start, end } = useSyncExternalStore(activity.subscribe, activity.get);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!start || end || offline) return;
    const id = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [start, end, offline]);
  const seconds = Math.max(0, Math.floor(((end || Date.now()) - start) / 1000));
  const label = offline || activityLabel[phase];
  return <span className={'tab-activity ' + (offline ? 'offline' : phase)} title={label}>
    {label}{start > 0 && !offline && <> · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</>}
  </span>;
}
