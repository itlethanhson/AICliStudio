import { useEffect, useState } from 'react';
import { api, type TelegramBridgeStatus } from '../api';
import { SendIcon, XIcon } from './Icons';

interface TelegramBridgeModalProps {
  initialStatus: TelegramBridgeStatus | null;
  onStatusChange: (status: TelegramBridgeStatus) => void;
  onClose: () => void;
}

export function TelegramBridgeModal({
  initialStatus,
  onStatusChange,
  onClose,
}: TelegramBridgeModalProps) {
  const [status, setStatus] = useState<TelegramBridgeStatus | null>(initialStatus);
  const [enabled, setEnabled] = useState(initialStatus?.enabled ?? false);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState(initialStatus?.chatId ?? '');
  const [notifyOnPermission, setNotifyOnPermission] = useState(initialStatus?.notifyOnPermission ?? true);
  const [notifyOnComplete, setNotifyOnComplete] = useState(initialStatus?.notifyOnComplete ?? true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .getTelegramStatus()
      .then((res) => {
        setStatus(res);
        setEnabled(res.enabled);
        setChatId(res.chatId);
        setNotifyOnPermission(res.notifyOnPermission);
        setNotifyOnComplete(res.notifyOnComplete);
        onStatusChange(res);
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSave = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const updated = await api.saveTelegramConfig({
        enabled,
        botToken: botToken.trim() || undefined,
        chatId: chatId.trim(),
        notifyOnPermission,
        notifyOnComplete,
      });
      setStatus(updated);
      setBotToken('');
      onStatusChange(updated);
      setMsg(updated.enabled ? 'Đã lưu & bật Telegram Bridge (Remote Mode).' : 'Đã lưu cấu hình Telegram Bridge.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      // Save first if user typed new token/chatId
      if (botToken.trim() || chatId.trim() !== (status?.chatId ?? '')) {
        const saved = await api.saveTelegramConfig({
          enabled,
          botToken: botToken.trim() || undefined,
          chatId: chatId.trim(),
          notifyOnPermission,
          notifyOnComplete,
        });
        setStatus(saved);
        setBotToken('');
        onStatusChange(saved);
      }
      const res = await api.testTelegramBridge();
      setMsg(`Đã gửi tin nhắn kiểm tra thành công tới Telegram (@${res.botUsername || 'bot'}).`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Telegram Bridge" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h3 className="modal-title">
            <SendIcon size={15} />
            <span>Telegram Bridge (Remote Mode)</span>
            <span className={`badge ${status?.running ? 'ok' : 'muted'}`} style={{ fontSize: 11 }}>
              {status?.running ? 'Đang chạy' : 'Đang tắt'}
            </span>
          </h3>
          <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
            <XIcon size={13} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            Đẩy thông báo khi CLI xin quyền (<code>y/n</code>) hoặc hoàn thành phiên qua Telegram Bot, đồng thời nhận lệnh{' '}
            <code>y</code>, <code>n</code>, <code>/status</code>, <code>/send ...</code> từ xa (chỉ chấp nhận đúng{' '}
            <strong>Chat ID</strong> đã cấu hình).
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>Bật Remote Mode (Telegram Bridge)</span>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-muted)' }}>
            <span>
              Bot Token (tạo qua <code>@BotFather</code>)
              {status?.botTokenConfigured ? (
                <span style={{ color: '#34d399', marginLeft: 6 }}>
                  Đã lưu: {status.botTokenMasked} (để trống nếu giữ nguyên)
                </span>
              ) : null}
            </span>
            <input
              type="password"
              className="input"
              style={{ height: 32, fontSize: 12 }}
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              placeholder={status?.botTokenConfigured ? '•••••••• (giữ nguyên token đã lưu)' : '123456789:ABCdef...'}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-muted)' }}>
            <span>
              Chat ID của bạn (lấy qua <code>@userinfobot</code>)
            </span>
            <input
              type="text"
              className="input"
              style={{ height: 32, fontSize: 12 }}
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              placeholder="Ví dụ: 123456789"
            />
          </label>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={notifyOnPermission}
                onChange={(e) => setNotifyOnPermission(e.target.checked)}
              />
              <span>Gửi thông báo + nút Đồng ý/Từ chối khi CLI xin quyền (y/n)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={notifyOnComplete}
                onChange={(e) => setNotifyOnComplete(e.target.checked)}
              />
              <span>Thông báo khi phiên CLI kết thúc / hoàn thành</span>
            </label>
          </div>

          {(err || status?.lastError) && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                background: 'var(--danger-soft)',
                color: '#fca5a5',
                fontSize: 11.5,
              }}
            >
              {err || `Lỗi kết nối gần nhất: ${status?.lastError}`}
            </div>
          )}

          {msg && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                color: '#34d399',
                fontSize: 11.5,
              }}
            >
              {msg}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" disabled={busy} onClick={() => void handleTest()}>
              Gửi tin nhắn Test
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSave()}>
              Lưu cấu hình
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
