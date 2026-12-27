import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react';
import type { InsightCli, InsightFinding, InsightOverview, InsightSessionItem, InsightTokens, SessionInsight } from '@aiclistudio/shared';
import { api } from '../api';
import { ChevronDownIcon, RefreshIcon, XIcon } from './Icons';

interface SessionInsightsModalProps {
  workspacePath: string;
  /** Opens on the summary of this chat instead of the overview. */
  initialSession?: InsightSessionItem | null;
  /** Puts text in the composer of the current tab. Missing when no CLI is running there. */
  onInsert?: (text: string) => void;
  onClose: () => void;
}

const CLI_NAMES: Record<InsightCli, string> = { claude: 'Claude', codex: 'Codex', agy: 'Agy' };
const LEVELS: Record<InsightFinding['level'], string> = { high: 'Ảnh hưởng lớn', medium: 'Nên sửa', info: 'Lưu ý' };

const compact = new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('vi-VN');
const readTotal = (tokens: InsightTokens) => tokens.input + tokens.cacheRead + tokens.cacheWrite;
const cachedShare = (tokens: InsightTokens) => Math.round((tokens.cacheRead / Math.max(1, readTotal(tokens))) * 100);
const dateTime = (iso: string) => new Date(iso).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="quota-card insight-stat">
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}

function ContextChart({ insight }: { insight: SessionInsight }) {
  const { calls, prompts } = insight;
  const [active, setActive] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const top = Math.max(1, insight.peakContext) * 1.05;
  const x = (index: number) => (calls.length > 1 ? (index / (calls.length - 1)) * 100 : 50);
  const y = (context: number) => 100 - (context / top) * 100;
  const line = useMemo(
    () => calls.map((call, index) => `${index ? 'L' : 'M'}${x(index).toFixed(2)} ${y(call.context).toFixed(2)}`).join(''),
    [calls]
  );
  const point = active === null ? null : calls[active];

  const onMove = (event: PointerEvent) => {
    const box = plotRef.current?.getBoundingClientRect();
    if (!box?.width) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    setActive(Math.round(ratio * (calls.length - 1)));
  };
  const onKey = (event: ReactKeyboardEvent) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    setActive((current) => Math.min(calls.length - 1, Math.max(0, (current ?? -1) + step)));
  };

  return (
    <figure className="insight-chart">
      <figcaption>
        Ngữ cảnh model phải đọc ở mỗi lượt gọi
        {insight.compactions > 0 && <small> · vạch đứng là lúc phiên được nén</small>}
      </figcaption>
      <div className="insight-plot-row">
        <div className="insight-axis" aria-hidden="true">
          <span>{compact.format(top)}</span>
          <span>{compact.format(top / 2)}</span>
          <span>0</span>
        </div>
        <div
          ref={plotRef}
          className="insight-plot"
          role="img"
          tabIndex={0}
          aria-label={`${calls.length} lượt gọi, trung bình ${full.format(insight.averageContext)} token, cao nhất ${full.format(insight.peakContext)} token`}
          onPointerMove={onMove}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKey}
          onBlur={() => setActive(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line className="insight-grid" x1="0" x2="100" y1="50" y2="50" />
            <line className="insight-grid" x1="0" x2="100" y1="100" y2="100" />
            {calls.map((call, index) =>
              call.compacted ? <line key={index} className="insight-compacted" x1={x(index)} x2={x(index)} y1="0" y2="100" /> : null
            )}
            {calls.length > 1 && <path className="insight-area" d={`${line}L100 100L0 100Z`} />}
            <path className="insight-line" d={line} />
          </svg>
          {point && active !== null && (
            <>
              <span className="insight-cursor" style={{ left: `${x(active)}%` }} />
              <span className="insight-dot" style={{ left: `${x(active)}%`, top: `${y(point.context)}%` }} />
              <div className="insight-tooltip" style={x(active) > 50 ? { right: `${102 - x(active)}%` } : { left: `${x(active) + 2}%` }}>
                <strong>{full.format(point.context)} token</strong>
                <span>Lượt {active + 1}/{calls.length} · viết ra {full.format(point.output)}</span>
                {prompts[point.prompt] && <span className="insight-clip">{prompts[point.prompt].text}</span>}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="insight-x-axis" aria-hidden="true">
        <span>Lượt 1</span>
        <span>Lượt {calls.length}</span>
      </div>
    </figure>
  );
}

function Findings({ findings }: { findings: Array<InsightFinding & { sessions?: number }> }) {
  if (!findings.length) return <p className="cli-usage-note">Chưa thấy chỗ nào lãng phí rõ rệt.</p>;
  return (
    <ul className="insight-findings">
      {findings.map((finding) => (
        <li key={finding.id} className="quota-card">
          <div className="insight-finding-head">
            <strong>{finding.title}</strong>
            <span className={`insight-level is-${finding.level}`}>{LEVELS[finding.level]}</span>
          </div>
          <span>
            {finding.sessions ? `Gặp ở ${finding.sessions} phiên. Phiên nặng nhất: ` : ''}
            {finding.detail}
          </span>
          <span className="insight-action">Cách sửa: {finding.action}</span>
        </li>
      ))}
    </ul>
  );
}

interface TextToSendProps {
  title: string;
  note: string;
  text: string;
  /** Scroll here when it appears. */
  reveal?: boolean;
  onInsert?: (text: string) => void;
}

function TextToSend({ title, note, text, reveal, onInsert }: TextToSendProps) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (reveal) section.current?.scrollIntoView({ block: 'start' });
  }, [reveal]);
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <section className="insight-section" ref={section}>
      <div className="insight-section-head">
        <h4>{title}</h4>
        <div className="insight-buttons">
          <button
            type="button"
            className="btn btn-icon-mini"
            onClick={() => navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed'))}
          >
            {state === 'copied' ? 'Đã sao chép' : 'Sao chép'}
          </button>
          {onInsert && (
            <button type="button" className="btn btn-icon-mini" onClick={() => onInsert(text)}>
              Chèn vào ô nhập
            </button>
          )}
        </div>
      </div>
      <p className="cli-usage-note">{state === 'failed' ? 'Trình duyệt không cho sao chép. Hãy bôi đen nội dung bên dưới.' : note}</p>
      <pre className="insight-text">{text}</pre>
    </section>
  );
}

function Overview({ data, onOpen, onInsert }: { data: InsightOverview; onOpen: (session: InsightSessionItem) => void; onInsert?: (text: string) => void }) {
  if (!data.sessions.length) {
    return (
      <p className="cli-usage-note">
        Chưa có phiên Claude, Codex hay Agy nào có log trong thư mục này. CLI tùy chỉnh không có log chung nên chưa thống kê được.
      </p>
    );
  }
  const calls = data.sessions.reduce((sum, item) => sum + item.calls, 0);
  return (
    <>
      <div className="insight-stats">
        <Stat label="Phiên đã phân tích" value={String(data.sessions.length)} note={`mới nhất trong ${data.available} phiên`} />
        <Stat label="Model đã đọc" value={compact.format(readTotal(data.totals))} note={`${cachedShare(data.totals)}% từ cache`} />
        <Stat label="Model đã viết" value={compact.format(data.totals.output)} />
        <Stat label="Lượt gọi model" value={full.format(calls)} />
      </div>
      <section className="insight-section">
        <h4>Vấn đề hay gặp</h4>
        <Findings findings={data.findings} />
      </section>
      <TextToSend
        title="Quy tắc tiết kiệm token"
        note="Dùng được với mọi AI: gửi ở đầu phiên, hoặc lưu vào AGENTS.md để áp dụng cho mọi phiên."
        text={data.planText}
        onInsert={onInsert}
      />
      <section className="insight-section">
        <h4>Các phiên đã phân tích</h4>
        <div className="insight-scroll">
          <table className="cli-usage-table">
            <thead>
              <tr><th>Phiên</th><th>Lượt gọi</th><th>Đọc TB/lượt</th><th>Tổng đọc</th><th>Viết ra</th></tr>
            </thead>
            <tbody>
              {data.sessions.map((item) => (
                <tr key={`${item.session.cli}-${item.session.id}`}>
                  <td>
                    <button type="button" className="insight-link" onClick={() => onOpen(item.session)}>
                      {CLI_NAMES[item.session.cli]} · {item.session.title}
                    </button>
                    {item.topFinding && <small>{item.topFinding}</small>}
                  </td>
                  <td>{full.format(item.calls)}</td>
                  <td>{compact.format(item.averageContext)}</td>
                  <td>{compact.format(readTotal(item.totals))}</td>
                  <td>{compact.format(item.totals.output)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Detail({ insight, revealSummary, onInsert }: { insight: SessionInsight; revealSummary: boolean; onInsert?: (text: string) => void }) {
  const { totals, calls, prompts } = insight;
  const heavyPrompts = prompts
    .map((prompt, index) => ({ ...prompt, index }))
    .filter((prompt) => prompt.calls > 0)
    .sort((a, b) => b.contextRead - a.contextRead)
    .slice(0, 8);
  if (!calls.length) return <p className="cli-usage-note">Phiên này chưa có lượt gọi model nào được ghi token.</p>;
  return (
    <>
      <p className="cli-usage-note">
        {CLI_NAMES[insight.session.cli]}
        {insight.models.length > 0 && ` · ${insight.models.join(', ')}`} · {dateTime(insight.session.modified)}
      </p>
      <div className="insight-stats">
        <Stat label="Model đã đọc" value={compact.format(readTotal(totals))} note={`${cachedShare(totals)}% từ cache`} />
        <Stat label="Model đã viết" value={compact.format(totals.output)} />
        <Stat label="Lượt gọi model" value={full.format(calls.length)} note={`cho ${prompts.length} yêu cầu`} />
        <Stat label="Đọc trung bình/lượt" value={compact.format(insight.averageContext)} note={`lượt đầu ${compact.format(insight.firstContext)}`} />
      </div>
      {insight.subagents && (
        <p className="cli-usage-note">
          Ngoài ra {insight.subagents.count} agent phụ đọc {compact.format(readTotal(insight.subagents.tokens))} và viết{' '}
          {compact.format(insight.subagents.tokens.output)} token, chưa tính ở trên.
        </p>
      )}
      <ContextChart key={insight.session.id} insight={insight} />
      <section className="insight-section">
        <h4>Chỗ tốn token</h4>
        <Findings findings={insight.findings} />
      </section>
      <TextToSend
        title="Quy tắc tiết kiệm token"
        note="Gửi cho bất kỳ AI nào ở đầu phiên tiếp theo."
        text={insight.planText}
        onInsert={onInsert}
      />
      <TextToSend
        title="Tóm tắt để mở phiên mới"
        note="Gửi vào phiên mới của AI bất kỳ thay vì kéo dài phiên này. Đã che khóa và token thường gặp, hãy xem lại trước khi gửi."
        text={insight.handoffText}
        reveal={revealSummary}
        onInsert={onInsert}
      />
      {heavyPrompts.length > 0 && (
        <section className="insight-section">
          <h4>Yêu cầu tốn nhiều nhất</h4>
          <div className="insight-scroll">
            <table className="cli-usage-table">
              <thead><tr><th>Yêu cầu</th><th>Lượt gọi</th><th>Tổng đọc</th><th>Viết ra</th></tr></thead>
              <tbody>
                {heavyPrompts.map((prompt) => (
                  <tr key={prompt.index}>
                    <td><span className="insight-clip" title={prompt.text}>{prompt.text}</span></td>
                    <td>{full.format(prompt.calls)}</td>
                    <td>{compact.format(prompt.contextRead)}</td>
                    <td>{compact.format(prompt.output)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {insight.bigOutputs.length > 0 && (
        <section className="insight-section">
          <h4>Kết quả công cụ dài nhất (ước tính)</h4>
          <div className="insight-scroll">
            <table className="cli-usage-table">
              <thead><tr><th>Lệnh hoặc file</th><th>Token</th><th>Số lượt đọc lại</th></tr></thead>
              <tbody>
                {insight.bigOutputs.map((output, index) => (
                  <tr key={index}>
                    <td><span className="insight-clip" title={output.target}>{output.tool} · {output.target}</span></td>
                    <td>{compact.format(output.tokens)}</td>
                    <td>{full.format(output.rereadBy)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {insight.tools.length > 0 && (
        <section className="insight-section">
          <h4>Công cụ đã dùng (token ước tính)</h4>
          <div className="insight-scroll">
            <table className="cli-usage-table">
              <thead><tr><th>Công cụ</th><th>Số lần</th><th>Token kết quả</th><th>Ảnh</th></tr></thead>
              <tbody>
                {insight.tools.slice(0, 12).map((tool) => (
                  <tr key={tool.name}>
                    <td>{tool.name}</td>
                    <td>{full.format(tool.calls)}</td>
                    <td>{compact.format(tool.outputTokens)}</td>
                    <td>{tool.images || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

export function SessionInsightsModal({ workspacePath, initialSession = null, onInsert, onClose }: SessionInsightsModalProps) {
  const [sessions, setSessions] = useState<InsightSessionItem[]>([]);
  const [cli, setCli] = useState<InsightCli | 'all'>('all');
  const [selected, setSelected] = useState<InsightSessionItem | null>(initialSession);
  const [overview, setOverview] = useState<InsightOverview | null>(null);
  const [insight, setInsight] = useState<SessionInsight | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let current = true;
    api.listInsightSessions(workspacePath).then(
      (res) => current && setSessions(res.sessions),
      (err) => current && setError(errorText(err))
    );
    return () => { current = false; };
  }, [workspacePath, reload]);

  useEffect(() => {
    let current = true;
    setError('');
    const fail = (err: unknown) => current && setError(errorText(err));
    if (selected) {
      setInsight(null);
      api.getSessionInsight(workspacePath, selected.cli, selected.id).then((res) => current && setInsight(res), fail);
    } else {
      setOverview(null);
      api.getInsightOverview(workspacePath).then((res) => current && setOverview(res), fail);
    }
    return () => { current = false; };
  }, [workspacePath, selected, reload]);

  const clis = (Object.keys(CLI_NAMES) as InsightCli[]).filter((name) => sessions.some((item) => item.cli === name));
  const visible = sessions.filter((item) => cli === 'all' || item.cli === cli);
  const loaded = selected ? insight : overview;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Thống kê phiên chat" onClick={onClose}>
      <div className="modal-card insight-card" onClick={(event) => event.stopPropagation()}>
        <div className="insight-head">
          <h3 className="modal-title">Thống kê phiên chat</h3>
          <div className="insight-buttons">
            <button type="button" className="btn btn-icon-mini" onClick={() => setReload((value) => value + 1)}>
              <RefreshIcon size={12} />
              <span>Làm mới</span>
            </button>
            <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
              <XIcon size={13} />
            </button>
          </div>
        </div>
        <div className="insight-layout">
          <nav className="insight-list" aria-label="Danh sách phiên">
            <button type="button" className={`insight-item ${selected ? '' : 'active'}`} onClick={() => setSelected(null)}>
              <span>Tổng quan</span>
              <small>10 phiên mới nhất, mọi CLI</small>
            </button>
            {clis.length > 1 && (
              <label className="insight-filter">
                <select value={cli} onChange={(event) => setCli(event.target.value as InsightCli | 'all')} aria-label="Lọc theo CLI">
                  <option value="all">Mọi CLI ({sessions.length})</option>
                  {clis.map((name) => (
                    <option key={name} value={name}>
                      {CLI_NAMES[name]} ({sessions.filter((item) => item.cli === name).length})
                    </option>
                  ))}
                </select>
                <ChevronDownIcon size={12} />
              </label>
            )}
            {visible.map((item) => (
              <button
                key={`${item.cli}-${item.id}`}
                type="button"
                className={`insight-item ${selected?.id === item.id && selected.cli === item.cli ? 'active' : ''}`}
                title={item.title}
                onClick={() => setSelected(item)}
              >
                <span>{item.title}</span>
                <small>{CLI_NAMES[item.cli]} · {dateTime(item.modified)}</small>
              </button>
            ))}
          </nav>
          <div className="insight-body">
            {error ? (
              <p className="insight-error" role="alert">{error}</p>
            ) : !loaded ? (
              <p className="cli-usage-note" role="status">Đang đọc log phiên...</p>
            ) : selected ? (
              <Detail insight={insight!} revealSummary={selected === initialSession} onInsert={onInsert} />
            ) : (
              <Overview data={overview!} onOpen={setSelected} onInsert={onInsert} />
            )}
            <p className="cli-usage-note">
              Thống kê chạy trên máy từ log của CLI, không gọi AI nên không tốn token. Đọc từ cache rẻ hơn đọc mới, tỉ lệ tùy model.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
