import { useEffect, useState, useSyncExternalStore } from 'react';
import { activityLabel, type TerminalActivity } from '../terminal/terminalActivity';

export function TabActivity({ activity, offline }: { activity: TerminalActivity; offline?: string }) {
  const { phase, start, end } = useSyncExternalStore(activity.subscribe, activity.get);
  const [, tick] = useState(0);
  const showTime = start > 0 && !offline && phase !== 'unknown';
  useEffect(() => {
    if (!showTime || end) return;
    const id = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [showTime, end]);
  const seconds = Math.max(0, Math.floor(((end || Date.now()) - start) / 1000));
  const label = offline || activityLabel[phase];
  return <span className={'tab-activity ' + (offline ? 'offline' : phase)} title={!offline && phase === 'unknown' ? 'Chưa nhận diện được trạng thái CLI. Kiểm tra màn hình TUI.' : label}>
    {label}{showTime && <> · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</>}
  </span>;
}
