import { useEffect, useState, useSyncExternalStore } from 'react';
import { activityLabel, type TerminalActivity } from '@aiclistudio/shared';

export function TabActivity({ activity, offline }: { activity: TerminalActivity; offline?: string }) {
  const { phase, start, end } = useSyncExternalStore(activity.subscribe, activity.get);
  const [, tick] = useState(0);
  const quiet = !offline && (phase === 'idle' || phase === 'done' || phase === 'unknown');
  const showTime = start > 0 && !offline && !quiet;
  useEffect(() => {
    if (!showTime || end) return;
    const id = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [showTime, end]);
  const seconds = Math.max(0, Math.floor(((end || Date.now()) - start) / 1000));
  const label = offline || activityLabel[phase];
  return <span className={'tab-activity ' + (offline ? 'offline' : phase) + (quiet ? ' tab-activity-quiet' : '')} title={!offline && phase === 'unknown' ? 'Chưa nhận diện được trạng thái CLI. Kiểm tra màn hình TUI.' : label}>
    {label}{showTime && <> · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</>}
  </span>;
}

export function FooterSessionStatus({ activity, connection, isShell }: {
  activity: TerminalActivity;
  connection: { label: string; connected: boolean };
  isShell: boolean;
}) {
  const { phase } = useSyncExternalStore(activity.subscribe, activity.get);
  const aiStatus = !isShell && connection.connected
    ? phase === 'running' ? 'AI đang xử lý'
      : phase === 'permission' ? 'AI chờ xác nhận'
      : phase === 'error' ? 'AI gặp lỗi' : null
    : null;
  return (
    <>
      <span className="footer-session-state" title="Trạng thái kết nối CLI">
        <span className={`status-dot${connection.connected ? ' green' : ''}`} aria-hidden="true" />
        {connection.label}
      </span>
      {aiStatus && <span className="footer-ai-state" role="status">{aiStatus}</span>}
    </>
  );
}
