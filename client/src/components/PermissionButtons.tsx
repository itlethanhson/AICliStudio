import type { ActiveMenu, QuickSender } from '../terminal/terminalSend';

export function PermissionButtons({ menu, send, disabled }: {
  menu: ActiveMenu; send: QuickSender; disabled?: boolean;
}) {
  if (menu.kind === 'unknown') return <span>Chưa rõ lựa chọn. Hãy kiểm tra trong TUI.</span>;
  const options = menu.kind === 'yn'
    ? [{ key: 'y', label: 'Đồng ý' }, { key: 'n', label: 'Từ chối' }]
    : menu.choices;
  return <>{options.map(({ key, label }) => (
    <button key={key} type="button" className="composer-chip is-urgent permission-choice"
      title={label} disabled={disabled}
      onClick={() => void send(key + '\r', 'qr-' + key, menu.screen)}>
      {key}. {label}
    </button>
  ))}</>;
}
