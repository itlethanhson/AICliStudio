import { useEffect, useState } from 'react';
import { api, type TelegramBridgeStatus, type TelegramShortcutItem } from '../api';
import { DocViewerModal } from './DocViewerModal';
import { FileTextIcon, RefreshIcon, SendIcon, TrashIcon, XIcon, ZapIcon } from './Icons';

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
  const [tab, setTab] = useState<'connect' | 'shortcuts'>('connect');
  const [status, setStatus] = useState<TelegramBridgeStatus | null>(initialStatus);
  const [enabled, setEnabled] = useState(initialStatus?.enabled ?? false);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState(initialStatus?.chatId ?? '');
  const [notifyOnPermission, setNotifyOnPermission] = useState(initialStatus?.notifyOnPermission ?? true);
  const [notifyOnComplete, setNotifyOnComplete] = useState(initialStatus?.notifyOnComplete ?? true);
  const [notifyOnTurnDone, setNotifyOnTurnDone] = useState(initialStatus?.notifyOnTurnDone ?? true);
  const [autoReplyOnIdle, setAutoReplyOnIdle] = useState(initialStatus?.autoReplyOnIdle ?? true);
  const [showReplyKeyboard, setShowReplyKeyboard] = useState(initialStatus?.showReplyKeyboard ?? true);
  const [shortcuts, setShortcuts] = useState<TelegramShortcutItem[]>(initialStatus?.shortcuts ?? []);

  const [newLabel, setNewLabel] = useState('');
  const [newKind, setNewKind] = useState<'prompt' | 'git'>('prompt');
  const [newCmd, setNewCmd] = useState('');
  const [showDocs, setShowDocs] = useState(false);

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
        setNotifyOnTurnDone(res.notifyOnTurnDone);
        setAutoReplyOnIdle(res.autoReplyOnIdle);
        setShowReplyKeyboard(res.showReplyKeyboard);
        setShortcuts(res.shortcuts || []);
        onStatusChange(res);
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const persistConfig = async (overrideShortcuts?: TelegramShortcutItem[]) => {
    const updated = await api.saveTelegramConfig({
      enabled,
      botToken: botToken.trim() || undefined,
      chatId: chatId.trim(),
      notifyOnPermission,
      notifyOnComplete,
      notifyOnTurnDone,
      autoReplyOnIdle,
      showReplyKeyboard,
      shortcuts: overrideShortcuts ?? shortcuts,
    });
    setStatus(updated);
    setBotToken('');
    setShortcuts(updated.shortcuts || []);
    onStatusChange(updated);
    return updated;
  };

  const handleSave = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const updated = await persistConfig();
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
      if (botToken.trim() || chatId.trim() !== (status?.chatId ?? '')) {
        await persistConfig();
      }
      const res = await api.testTelegramBridge();
      setMsg(`Đã gửi tin nhắn kiểm tra thành công tới Telegram (@${res.botUsername || 'bot'}).`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSyncMenu = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await persistConfig();
      const res = await api.syncTelegramMenu();
      setMsg(`Đã đồng bộ Menu & Lệnh tắt lên Telegram (@${res.botUsername || 'bot'}).`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAddShortcut = () => {
    const label = newLabel.trim();
    const command = newCmd.trim();
    if (!label || !command) return;
    const id = `sc${Date.now().toString(36).slice(-5)}`;
    setShortcuts((prev) => [...prev, { id, label, kind: newKind, command, enabled: true }]);
    setNewLabel('');
    setNewCmd('');
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Telegram Bridge" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 620, maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h3 className="modal-title">
            <SendIcon size={15} />
            <span>Telegram Bridge (Remote Mode)</span>
            <span className={`badge ${status?.running && !status.lastError ? 'ok' : 'muted'}`} style={{ fontSize: 11 }}>
              {!status?.running ? 'Đang tắt' : status.lastError ? 'Mất kết nối, đang thử lại' : 'Đang chạy'}
            </span>
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="btn btn-icon-mini"
              title="Đọc hướng dẫn cài đặt Telegram Bot (docs/TELEGRAM_BRIDGE_GUIDE.md)"
              onClick={() => setShowDocs(true)}
            >
              <FileTextIcon size={12} />
              <span>Hướng dẫn</span>
            </button>
            <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
              <XIcon size={13} />
            </button>
          </div>
        </div>

        <div className="git-mgr-tabs">
          <button
            type="button"
            className={`git-mgr-tab ${tab === 'connect' ? 'active' : ''}`}
            onClick={() => setTab('connect')}
          >
            <SendIcon size={12} />
            <span>Kết nối & Thông báo</span>
          </button>
          <button
            type="button"
            className={`git-mgr-tab ${tab === 'shortcuts' ? 'active' : ''}`}
            onClick={() => setTab('shortcuts')}
          >
            <ZapIcon size={12} />
            <span>Menu & Lệnh tắt ({shortcuts.filter((s) => s.enabled).length})</span>
          </button>
        </div>

        {tab === 'connect' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Khi CLI xin quyền, dùng nút trong đúng thông báo hoặc trả lời tin đó bằng <code>y</code> hay <code>n</code>.
              Chỉ nhận yêu cầu từ <strong>Chat ID</strong> đã cấu hình.
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              <span>Bật Remote Mode (Telegram Bridge)</span>
            </label>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-muted)' }}>
                <span>
                  Bot Token (<code>@BotFather</code>)
                  {status?.botTokenConfigured ? (
                    <span style={{ color: '#34d399', marginLeft: 6 }}>{status.botTokenMasked}</span>
                  ) : null}
                </span>
                <input
                  type="password"
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder={status?.botTokenConfigured ? 'Giữ nguyên token đã lưu' : '123456789:ABCdef...'}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-muted)' }}>
                <span>
                  Chat ID (<code>@userinfobot</code>)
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
            </div>

            <div className="git-mgr-box" style={{ gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={notifyOnPermission}
                  onChange={(e) => setNotifyOnPermission(e.target.checked)}
                />
                <span>Gửi thông báo + nút Đồng ý / Từ chối khi CLI xin quyền</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={notifyOnComplete}
                  onChange={(e) => setNotifyOnComplete(e.target.checked)}
                />
                <span>Thông báo khi phiên CLI đóng</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={notifyOnTurnDone}
                  onChange={(e) => setNotifyOnTurnDone(e.target.checked)}
                />
                <span>Báo khi AI làm xong một lượt từ 20 giây trở lên, kể cả lượt gửi từ web</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoReplyOnIdle}
                  onChange={(e) => setAutoReplyOnIdle(e.target.checked)}
                />
                <span>Gửi câu trả lời của AI về Telegram cho prompt gửi từ Telegram</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={showReplyKeyboard}
                  onChange={(e) => setShowReplyKeyboard(e.target.checked)}
                />
                <span>Hiện thanh bàn phím nút bấm nhanh 2 hàng dưới ô chat Telegram</span>
              </label>
            </div>
          </div>
        )}

        {tab === 'shortcuts' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Các nút này xuất hiện trong lệnh <code>/shortcuts</code> (hoặc nút <strong>Lệnh tắt</strong> trên
              Telegram). Chọn <strong>Git (0 token)</strong> để chạy trực tiếp hoặc <strong>AI Prompt</strong> để gửi
              vào tab CLI đang chọn.
            </div>

            <div className="dir-list" style={{ maxHeight: 200 }}>
              {shortcuts.length === 0 ? (
                <div style={{ padding: '10px', fontSize: 12, color: 'var(--text-dim)' }}>
                  Chưa có lệnh tắt nào. Hãy thêm mới bên dưới.
                </div>
              ) : (
                shortcuts.map((sc) => (
                  <div
                    key={sc.id}
                    className="dir-item"
                    style={{ justifyContent: 'space-between', cursor: 'default', gap: 8 }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={sc.enabled}
                        onChange={(e) =>
                          setShortcuts((prev) =>
                            prev.map((item) => (item.id === sc.id ? { ...item, enabled: e.target.checked } : item))
                          )
                        }
                      />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <strong style={{ fontSize: 12 }}>{sc.label}</strong>
                          <span className={`badge ${sc.kind === 'git' ? 'ok' : 'muted'}`} style={{ fontSize: 10 }}>
                            {sc.kind === 'git' ? 'Git (0 token)' : 'AI Prompt'}
                          </span>
                        </div>
                        <span
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            color: 'var(--text-dim)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {sc.command}
                        </span>
                      </div>
                    </label>
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      style={{ color: '#fca5a5', flexShrink: 0 }}
                      onClick={() => setShortcuts((prev) => prev.filter((item) => item.id !== sc.id))}
                      title={`Xóa lệnh tắt ${sc.label}`}
                      aria-label={`Xóa ${sc.label}`}
                    >
                      <TrashIcon size={12} />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="git-mgr-box" style={{ gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>Thêm lệnh tắt mới</span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 125px', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="Tên nút (vd: Check Status)"
                />
                <select
                  className="input"
                  style={{ height: 32, fontSize: 12, fontFamily: 'inherit' }}
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as 'prompt' | 'git')}
                >
                  <option value="prompt">AI Prompt</option>
                  <option value="git">Git (0 token)</option>
                </select>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12, flex: 1 }}
                  value={newCmd}
                  onChange={(e) => setNewCmd(e.target.value)}
                  placeholder={newKind === 'git' ? 'vd: git status -s' : 'vd: Kiểm tra lỗi TypeScript trong dự án'}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 32 }}
                  disabled={!newLabel.trim() || !newCmd.trim()}
                  onClick={handleAddShortcut}
                >
                  + Thêm
                </button>
              </div>
            </div>
          </div>
        )}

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

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void handleTest()}>
            Gửi tin nhắn Test
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void handleSyncMenu()}>
            <RefreshIcon size={12} />
            <span>Đồng bộ Menu lên Bot</span>
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSave()}>
            Lưu cấu hình
          </button>
        </div>
      </div>
      {showDocs && (
        <DocViewerModal
          docName="TELEGRAM_BRIDGE_GUIDE.md"
          title="Hướng dẫn thiết lập Telegram Bridge"
          onClose={() => setShowDocs(false)}
        />
      )}
    </div>
  );
}
