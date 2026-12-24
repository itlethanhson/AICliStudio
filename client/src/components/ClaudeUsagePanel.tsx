import { useEffect, useState } from 'react';
import { api, type ClaudeModelUsage, type ClaudeQuotaWindow, type ClaudeUsageView } from '../api';
import { RefreshIcon } from './Icons';

const WINDOW_LABELS: Record<ClaudeQuotaWindow['key'], string> = {
  five_hour: 'Phiên 5 giờ',
  seven_day: 'Tuần (7 ngày)',
};

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const formatTokens = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export function describeClaudeQuota(q: ClaudeQuotaWindow): string {
  return q.usedPercentage === null
    ? `Đã reset lúc ${formatTime(q.resetsAt)} · chờ số liệu mới`
    : `Reset lúc ${formatTime(q.resetsAt)} · cập nhật ${formatTime(q.capturedAt)}`;
}

function QuotaCard({ quota }: { quota: ClaudeQuotaWindow }) {
  const used = quota.usedPercentage;
  const color = used === null ? 'var(--text-muted)' : used >= 85 ? '#ef4444' : used >= 60 ? '#38bdf8' : '#10b981';
  return (
    <div className="quota-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, gap: 8 }}>
        <span style={{ fontWeight: 600 }}>{WINDOW_LABELS[quota.key]}</span>
        <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color }}>
          {used === null ? '—' : `Đã dùng ${Math.round(used)}%`}
        </span>
      </div>
      <div className="quota-track">
        <div className="quota-fill" style={{ width: `${Math.min(100, used ?? 0)}%`, background: color }} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
        {describeClaudeQuota(quota)}
      </div>
    </div>
  );
}

function TokenTable({ title, rows }: { title: string; rows: ClaudeModelUsage[] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600 }}>{title}</span>
      {rows.length === 0 ? (
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Chưa có lượt dùng nào.</span>
      ) : (
        <table className="claude-usage-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Phản hồi</th>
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

export function ClaudeUsagePanel() {
  const [usage, setUsage] = useState<ClaudeUsageView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = (refresh: boolean) => {
    setLoading(true);
    setError(null);
    api
      .getClaudeUsage(refresh)
      .then(setUsage)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  };

  useEffect(() => load(false), []);

  const plan = usage?.plan;
  return (
    <section
      aria-label="Mức sử dụng Claude"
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
            onClick={() => load(true)}
          >
            <RefreshIcon size={11} />
            <span>{loading ? 'Đang tải...' : 'Làm mới'}</span>
          </button>
        </div>
      </div>

      {error && <div style={{ fontSize: 12, color: '#ef4444' }}>{error}</div>}

      {usage && (
        <>
          {usage.quota.length > 0 ? (
            usage.quota.map((q) => <QuotaCard key={q.key} quota={q} />)
          ) : (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Chưa có số liệu hạn mức. Mở một phiên Claude mới trong AICliStudio và gửi một câu: Claude chỉ báo hạn mức
              sau phản hồi đầu tiên, và chỉ với tài khoản gói Pro/Max.
            </div>
          )}
          <TokenTable title="Token hôm nay" rows={usage.today} />
          <TokenTable title="Token 7 ngày qua" rows={usage.last7Days} />
          <div style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.5 }}>
            Token tính từ lịch sử Claude Code trên máy này, gồm mọi tài khoản từng đăng nhập. Hạn mức % tính cho cả tài
            khoản, trên mọi thiết bị.
          </div>
        </>
      )}
    </section>
  );
}

/** Status bar label. Polls on its own so a new number never re-renders the whole app. */
export function ClaudeQuotaPill({ onClick }: { onClick: () => void }) {
  const [quota, setQuota] = useState<ClaudeQuotaWindow[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      api
        .getClaudeQuota()
        .then((r) => {
          if (!cancelled) setQuota(r.quota);
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  if (quota.length === 0) return null;
  const isHigh = quota.some((q) => (q.usedPercentage ?? 0) >= 85);
  return (
    <button
      type="button"
      className={`statusbar-pill ${isHigh ? 'warn' : ''}`}
      style={{ cursor: 'pointer', fontVariantNumeric: 'tabular-nums' }}
      title={`Hạn mức Claude đã dùng:\n${quota.map((q) => `${WINDOW_LABELS[q.key]}: ${describeClaudeQuota(q)}`).join('\n')}\n(Click để xem chi tiết)`}
      onClick={onClick}
    >
      {'Đã dùng '}
      {quota
        .map((q) => `${q.key === 'five_hour' ? '5h' : '7d'}: ${q.usedPercentage === null ? '—' : `${Math.round(q.usedPercentage)}%`}`)
        .join(' · ')}
    </button>
  );
}
