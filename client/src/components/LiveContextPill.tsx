import { useEffect, useState } from 'react';
import { LONG_CONTEXT, type InsightSessionItem, type LiveContext } from '@aiclistudio/shared';
import { api } from '../api';

const compact = new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumFractionDigits: 0 });
const POLL_MS = 20_000;

/** Size of the running chat. Hidden when the CLI has no readable log or the chat cannot be told for sure. */
export function LiveContextPill({ sessionId, onOpen }: { sessionId: string; onOpen: (session: InsightSessionItem) => void }) {
  const [live, setLive] = useState<LiveContext | null>(null);

  useEffect(() => {
    let version = 0;
    const load = async () => {
      if (document.hidden) return;
      const request = ++version;
      const next = await api.getLiveContext(sessionId).catch(() => null);
      if (request === version) setLive(next);
    };
    void load();
    const timer = window.setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      version++;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [sessionId]);

  const chat = live?.session;
  if (!chat || !live.context) return null;
  const long = live.context > LONG_CONTEXT;
  return (
    <button
      type="button"
      className={`statusbar-pill live-context-pill${long ? ' warn' : ''}`}
      title={[
        `Phiên: ${chat.title}`,
        `Mỗi lượt gọi model đang đọc khoảng ${compact.format(live.context)} token.`,
        long ? 'Phiên đã dài. Bấm để lấy tóm tắt và mở phiên mới khi xong việc này.' : 'Bấm để xem thống kê phiên này.',
      ].join('\n')}
      onClick={() => onOpen(chat)}
    >
      Ngữ cảnh {compact.format(live.context)}
      {long && ' · Tạo tóm tắt'}
    </button>
  );
}
