import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AuthCli, CliLoginState, CliPlan } from '@aiclistudio/shared';
import { api, ApiError } from '../api';
import { UserIcon } from './Icons';

const LABEL = { codex: 'Codex', claude: 'Claude' };
const SMALL_BUTTON = { height: 28, fontSize: 11.5, padding: '0 10px' };

const errorText = (err: unknown) =>
  err instanceof ApiError && err.status === 404
    ? 'Server chưa hỗ trợ đăng nhập tại đây. Lưu công việc, khởi động lại AICliStudio rồi tải lại trang.'
    : err instanceof Error ? err.message : String(err);

export function CliAccountActions({ cli, plan, onChanged }: {
  cli: AuthCli; plan: CliPlan | null; onChanged: () => void;
}) {
  const [login, setLogin] = useState<CliLoginState | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const pending = login?.status === 'pending';

  // A login keeps running on the server while this panel is closed.
  useEffect(() => {
    let cancelled = false;
    api.getCliLogin(cli)
      .then((state) => { if (!cancelled && state.status === 'pending') setLogin(state); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [cli]);

  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const state = await api.getCliLogin(cli).catch(() => null); // Try again on the next tick.
      if (cancelled || !state) return;
      setLogin(state);
      if (state.status === 'success') {
        setNote({ ok: true, text: `Đã đăng nhập ${LABEL[cli]}. Khởi động lại phiên đang chạy để dùng tài khoản này.` });
        onChangedRef.current();
      } else if (state.status === 'failed') {
        setNote({ ok: false, text: `Đăng nhập không thành công: ${state.error}` });
      }
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [cli, pending]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    try {
      await action();
    } catch (err) {
      setNote({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const startLogin = () => run(async () => {
    setCode('');
    setLogin(await api.startCliLogin(cli));
  });

  const cancelLogin = () => run(async () => setLogin(await api.cancelCliLogin(cli)));

  const sendCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.submitCliLoginCode(cli, code);
      setCode('');
      setNote({ ok: true, text: 'Đã gửi mã, đang chờ CLI xác nhận...' });
    });
  };

  const logout = () => {
    if (!window.confirm(
      `Đăng xuất ${LABEL[cli]} khỏi máy này? Các phiên ${LABEL[cli]} đang chạy, kể cả ngoài AICliStudio, có thể ngừng hoạt động.`
    )) return;
    void run(async () => {
      const { plan: left } = await api.logoutCli(cli);
      setLogin(null);
      setNote({
        ok: true,
        text: left?.loggedIn
          ? `Đã đăng xuất, nhưng ${LABEL[cli]} vẫn dùng thông tin xác thực khác (${left.authMethod || 'API key'}).`
          : `Đã đăng xuất ${LABEL[cli]}.`,
      });
      onChangedRef.current();
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {pending ? (
        <div className="summary-cell" style={{ gap: 8 }}>
          <span role="status" style={{ fontSize: 12 }}>
            Đang chờ bạn đăng nhập {LABEL[cli]} trong trình duyệt.
            {plan?.loggedIn && ' Tài khoản hiện tại được giữ đến khi đăng nhập xong.'}
          </span>
          {login.url && (
            <a href={login.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, color: 'var(--accent)' }}>
              Trình duyệt chưa mở? Mở trang đăng nhập
            </a>
          )}
          {login.acceptsCode && (
            <form onSubmit={sendCode} style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 0 }}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Dán mã nếu trang đăng nhập hiện mã"
                aria-label="Mã đăng nhập"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit" className="btn" disabled={busy || !code.trim()}>Gửi mã</button>
            </form>
          )}
          <button type="button" className="btn" style={{ ...SMALL_BUTTON, alignSelf: 'flex-start' }} disabled={busy} onClick={cancelLogin}>
            Hủy đăng nhập
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-primary" style={SMALL_BUTTON} disabled={busy} onClick={startLogin}>
            <UserIcon size={12} />
            <span>{plan?.loggedIn ? 'Đổi tài khoản' : `Đăng nhập ${LABEL[cli]}`}</span>
          </button>
          {plan?.loggedIn && (
            <button type="button" className="btn btn-danger" style={SMALL_BUTTON} disabled={busy} onClick={logout}>
              Đăng xuất
            </button>
          )}
        </div>
      )}
      {note && (
        <div role={note.ok ? 'status' : 'alert'} style={{ fontSize: 12, color: note.ok ? '#34d399' : '#fca5a5', overflowWrap: 'anywhere' }}>
          {note.text}
        </div>
      )}
    </div>
  );
}
