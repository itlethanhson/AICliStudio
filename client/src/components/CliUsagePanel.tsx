import { useEffect, useState } from 'react';
import type { CliModelUsage, CliQuotaWindow, CliSavedAccount, CliUsageView } from '@aiclistudio/shared';
import { api, ApiError } from '../api';
import { CliAccountActions } from './CliAccountActions';
import { RefreshIcon, TrashIcon } from './Icons';

type Provider = 'codex' | 'claude';
const LABEL = { codex: 'Codex', claude: 'Claude' };
const WINDOWS = ['five_hour', 'seven_day'] as const;
const WINDOW_LABELS = { five_hour: '5 giờ', seven_day: '7 ngày' };

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const formatTokens = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);


function percentage(q: CliQuotaWindow | undefined, now: number) {
  return q && Date.parse(q.resetsAt) > now ? q.usedPercentage : null;
}

function resetLabel(q: CliQuotaWindow, now: number) {
  const mins = Math.ceil((Date.parse(q.resetsAt) - now) / 60000);
  if (mins <= 0) return 'Đã đặt lại · Chờ cập nhật';
  const remaining = [
    mins >= 1440 && Math.floor(mins / 1440) + ' ngày',
    mins % 1440 >= 60 && Math.floor(mins % 1440 / 60) + ' giờ',
    (mins % 60 || mins < 60) && (mins % 60) + ' phút',
  ].filter(Boolean).join(' ');
  return `Đặt lại sau ${remaining} · ${formatTime(q.resetsAt)}`;
}

function QuotaCard({ period, quota, now }: {
  period: CliQuotaWindow['key']; quota?: CliQuotaWindow; now: number;
}) {
  const used = percentage(quota, now);
  const high = used !== null && used >= 85;
  return (
    <div className={`quota-card cli-window${high ? ' is-high' : ''}`}>
      <div className="cli-window-head">
        <strong>{WINDOW_LABELS[period]}</strong>
        <span>{used === null ? 'Chưa có số liệu' : `Còn ${Math.max(0, 100 - Math.round(used))}%`}</span>
      </div>
      <div className="quota-track">
        {used !== null && <div className="quota-fill" style={{ width: Math.min(100, used) + '%' }} />}
      </div>
      {used !== null && <span>{high && <strong>Cảnh báo · </strong>}Đã dùng {Math.round(used)}%</span>}
      {quota && <small>{resetLabel(quota, now)}<br />Cập nhật {formatTime(quota.capturedAt)}</small>}
    </div>
  );
}

function SavedAccounts({ cli, accounts, now, onChanged }: {
  cli: Provider; accounts: CliSavedAccount[]; now: number; onChanged: () => void;
}) {
  const [error, setError] = useState(false);
  const forget = async (account: CliSavedAccount) => {
    if (!window.confirm(`Xóa ${account.email} khỏi danh sách? Tài khoản không bị ảnh hưởng.`)) return;
    try {
      await api.forgetCliAccount(cli, account.id);
      setError(false);
      onChanged();
    } catch {
      setError(true);
    }
  };
  return (
    <div role="group" aria-label={`Tài khoản ${LABEL[cli]} đã dùng`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12, fontWeight: 600 }}>Tài khoản đã dùng</span>
      {accounts.map(account => (
        <div key={account.id} className="quota-card cli-window">
          <div className="cli-window-head" style={{ alignItems: 'center' }}>
            <strong style={{ overflowWrap: 'anywhere' }}>
              {[account.email, account.subscriptionType?.toUpperCase()].filter(Boolean).join(' · ')}
            </strong>
            <button type="button" className="btn btn-icon-mini" title="Xóa khỏi danh sách"
              aria-label={`Xóa ${account.email} khỏi danh sách`} onClick={() => void forget(account)}>
              <TrashIcon size={12} />
            </button>
          </div>
          {WINDOWS.map(period => {
            const quota = account.quota.find(q => q.key === period);
            const used = percentage(quota, now);
            return (
              <div key={period} className="cli-account-window">
                <span>{WINDOW_LABELS[period]}</span>
                {!quota ? <span>Chưa có số liệu</span> : used === null ? (
                  <span className="is-ready">Đã hồi lúc {formatTime(quota.resetsAt)}</span>
                ) : (
                  <span>
                    <strong className={used >= 85 ? 'is-high' : undefined}>Còn {Math.max(0, 100 - Math.round(used))}%</strong>
                    {' · '}{resetLabel(quota, now)}
                  </span>
                )}
              </div>
            );
          })}
          <small>Đăng nhập gần nhất {formatTime(account.lastSeenAt)}</small>
        </div>
      ))}
      {error && <div role="alert" style={{ fontSize: 12, color: '#fca5a5' }}>Không xóa được tài khoản. Hãy thử lại.</div>}
      <div className="cli-usage-note">
        Số liệu đọc lần cuối khi tài khoản còn đăng nhập trên máy này. Dùng ở máy khác có thể làm số liệu thay đổi.
      </div>
    </div>
  );
}

function TokenTable({ title, rows }: { title: string; rows: CliModelUsage[] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, overflowX: 'auto' }}>
      <span style={{ fontSize: 12, fontWeight: 600 }}>{title}</span>
      {rows.length === 0 ? (
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Chưa có lượt dùng nào.</span>
      ) : (
        <table className="cli-usage-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Lượt</th>
              <th>Input</th>
              <th>Output</th>
              <th>Ghi cache</th>
              <th>Đọc cache</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.model}>
                <td>{r.model}</td>
                <td>{r.messages.toLocaleString('vi-VN')}</td>
                <td>{formatTokens(r.input)}</td>
                <td>{formatTokens(r.output)}</td>
                <td>{formatTokens(r.cacheWrite)}</td>
                <td>{formatTokens(r.cacheRead)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function CliUsagePanel({ cli }: { cli: Provider }) {
  const [usage, setUsage] = useState<CliUsageView | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let busy = false;
    const load = async (force = false) => {
      if (busy || document.hidden) return;
      busy = true;
      setLoading(true);
      try {
        const data = await (cli === 'codex' ? api.getCodexUsage(force) : api.getClaudeUsage(force));
        if (cancelled) return;
        setUsage(data);
        setError(null);
        setNow(Date.now());
        window.dispatchEvent(new CustomEvent('cli-quota', { detail: { cli, quota: data.quota } }));
      } catch (err) {
        if (!cancelled) {
          setUsage(null);
          setError(err instanceof ApiError && err.status === 404
            ? 'Server chưa hỗ trợ bảng Usage. Lưu công việc, khởi động lại AICliStudio rồi tải lại trang.'
            : 'Không tải được mức sử dụng. Kiểm tra kết nối và thử làm mới.');
        }
      } finally {
        busy = false;
        if (!cancelled) setLoading(false);
      }
    };
    const refresh = () => void load();
    void load(revision > 0);
    const timer = window.setInterval(refresh, 60_000);
    const clock = window.setInterval(() => setNow(Date.now()), 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(clock);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [cli, revision]);

  const plan = usage?.plan;
  return (
    <section
      aria-label={`Mức sử dụng ${LABEL[cli]}`}
      style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 12, borderBottom: '1px solid var(--border-subtle)' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 600 }}>Mức sử dụng tài khoản</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {usage && (
            <span className={`badge ${plan?.loggedIn ? 'ok' : ''}`} style={{ fontSize: 11, padding: '2px 8px' }}>
              {!plan
                ? 'Không đọc được trạng thái đăng nhập'
                : plan.loggedIn
                  ? [plan.email || plan.authMethod || 'Đã đăng nhập', plan.subscriptionType?.toUpperCase()].filter(Boolean).join(' · ')
                  : 'Chưa đăng nhập'}
            </span>
          )}
          <button
            type="button"
            className="btn btn-icon-mini"
            style={{ height: 26, fontSize: 11, padding: '0 8px' }}
            disabled={loading}
            onClick={() => setRevision(v => v + 1)}
          >
            <RefreshIcon size={11} />
            <span>{loading ? 'Đang tải...' : 'Làm mới'}</span>
          </button>
        </div>
      </div>

      <CliAccountActions cli={cli} plan={usage?.plan ?? null} onChanged={() => setRevision(v => v + 1)} />

      {error && <div style={{ fontSize: 12, color: '#ef4444' }}>{error}</div>}

      {usage && (
        <>
          <div className="cli-windows">
            {WINDOWS.map(period => (
              <QuotaCard key={period} period={period} now={now} quota={usage.quota.find(q => q.key === period)} />
            ))}
          </div>
          {usage.quota.length === 0 && (
            <div className="cli-usage-note">
              {cli === 'claude'
                ? 'Chưa nhận được hạn mức từ status line của Claude. Dữ liệu có thể xuất hiện sau phản hồi trong phiên Claude mới. Dự án dùng status line riêng có thể không cung cấp số liệu.'
                : 'Codex chưa trả về hạn mức. Kiểm tra đăng nhập ChatGPT và phiên bản CLI. Tài khoản dùng API key có thể không có số liệu này.'}
            </div>
          )}
          {/* A server started before this feature sends no list. */}
          {usage.accounts?.length > 0 && (
            <SavedAccounts cli={cli} accounts={usage.accounts} now={now} onChanged={() => setRevision(v => v + 1)} />
          )}
          <TokenTable title="Token hôm nay" rows={usage.today} />
          <TokenTable title="Token 7 ngày qua" rows={usage.last7Days} />
          <div className="cli-usage-note">
            Hạn mức theo tài khoản. Token tổng hợp từ lịch sử {LABEL[cli]} trên máy, gồm cả tài khoản khác.
            {cli === 'codex' && ' Input đã gồm token đọc từ cache.'}
          </div>
        </>
      )}
    </section>
  );
}

export function CliQuotaPill({ cli, onClick }: { cli: Provider; onClick: () => void }) {
  const [quota, setQuota] = useState<CliQuotaWindow[]>([]);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let version = 0;
    const load = async () => {
      if (document.hidden) return;
      const request = ++version;
      const data = await (cli === 'codex' ? api.getCodexQuota() : api.getClaudeQuota()).catch(() => null);
      if (request !== version) return;
      setQuota(data?.quota ?? []);
      setNow(Date.now());
    };
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ cli: Provider; quota: CliQuotaWindow[] }>).detail;
      if (detail.cli !== cli) return;
      version++;
      setQuota(detail.quota);
      setNow(Date.now());
    };
    void load();
    // Codex starts a process for each read; Claude only reads a file.
    const timer = window.setInterval(load, cli === 'codex' ? 180_000 : 15_000);
    const clock = window.setInterval(() => setNow(Date.now()), 15_000);
    window.addEventListener('cli-quota', sync);
    document.addEventListener('visibilitychange', load);
    return () => {
      version++;
      window.clearInterval(timer);
      window.clearInterval(clock);
      window.removeEventListener('cli-quota', sync);
      document.removeEventListener('visibilitychange', load);
    };
  }, [cli]);

  const high = quota.some(q => (percentage(q, now) ?? 0) >= 85);
  const summary = quota.map(q => {
    const used = percentage(q, now);
    return `${q.key === 'five_hour' ? '5h' : '7d'} ${used === null ? '—' : Math.round(used) + '%'}`;
  });
  return (
    <button type="button" className={`statusbar-pill cli-quota-pill${high ? ' warn' : ''}`}
      title={[`Mức sử dụng ${LABEL[cli]}`, ...quota.map(q => WINDOW_LABELS[q.key] + ' · ' + resetLabel(q, now))].join('\n')}
      onClick={onClick}>
      {summary.length ? (high ? 'Cảnh báo · ' : 'Đã dùng ') + summary.join(' · ') : `Usage ${LABEL[cli]}`}
    </button>
  );
}
