import { permissionMenu, type PermissionMenu, PROTOCOL_LIMITS, type CliId } from '@aiclistudio/shared';

export type TerminalSendResult = 'sent' | 'blocked' | 'uncertain' | 'pending-edit';
export type PromptSender = (text: string, saveCheckpoint?: () => Promise<void>, guard?: () => boolean) => Promise<TerminalSendResult>;
export type QuickResult = TerminalSendResult | 'busy' | 'stale';
export type QuickSender = (raw: string, id?: string, expected?: string | null) => Promise<QuickResult>;
export type ActiveMenu = PermissionMenu & { screen: string };
type Socket = Pick<WebSocket, 'readyState' | 'send'>;

export function createTerminalSender(
  paste: (text: string) => void,
  cli: CliId,
  isBracketed: () => boolean = () => false
) {
  const encoder = new TextEncoder();
  let controller: Socket | null = null;
  let cancelEnter: (() => void) | null = null;
  let sentBytes = 0;
  let pasteFailed = false;
  let preparing = false;
  let retryText: string | null = null;

  function setController(socket: Socket | null) {
    if (socket !== controller) {
      cancelEnter?.();
      retryText = null;
    }
    controller = socket;
  }

  function write(text: string): boolean {
    const socket = controller;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    const bytes = encoder.encode(text);
    let offset = 0;
    while (offset < bytes.length) {
      if (socket !== controller || socket.readyState !== WebSocket.OPEN) return false;
      let end = Math.min(offset + PROTOCOL_LIMITS.PASTE_CHUNK_BYTES, bytes.length);
      while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
      try {
        socket.send(bytes.subarray(offset, end));
      } catch {
        pasteFailed = true;
        return false;
      }
      sentBytes += end - offset;
      offset = end;
    }
    return socket.readyState === WebSocket.OPEN;
  }

  // xterm's paste emits onData synchronously. Keep terminal replies (focus,
  // cursor reports) flowing, but never let a second Enter race the checkpoint.
  function input(text: string): boolean {
    if (cancelEnter && (text === '\r' || text === '\n')) return false;
    if (text && !/^\x1b\[(?:[IO]|\d+;\d+R|\??[\d;]+c)$/.test(text)) {
      cancelEnter?.();
      retryText = null;
    }
    return write(text);
  }

  async function submit(text: string, saveCheckpoint?: () => Promise<void>, deliver = paste,
    beforeEnter?: () => boolean): Promise<TerminalSendResult> {
    const socket = controller;
    if (!socket || socket.readyState !== WebSocket.OPEN || cancelEnter || preparing) return 'blocked';
    if (retryText !== null && (retryText !== text || !saveCheckpoint)) return 'pending-edit';

    // Without bracketed paste a newline can execute a command by itself.
    const mustSaveFirst = /[\x03\x04\x1b]/.test(text) || (/[\r\n]/.test(text) && !isBracketed());
    if (saveCheckpoint && mustSaveFirst) {
      preparing = true;
      try {
        await saveCheckpoint();
      } finally {
        preparing = false;
      }
      if (socket !== controller || socket.readyState !== WebSocket.OPEN) return 'blocked';
    }

    if (beforeEnter && !beforeEnter()) return 'blocked';
    if (retryText === null) {
      const before = sentBytes;
      pasteFailed = false;
      try {
        deliver(text);
      } catch {
        return 'uncertain';
      }
      if (pasteFailed || socket !== controller || socket.readyState !== WebSocket.OPEN) return 'uncertain';
      if (sentBytes === before) return 'blocked';
    }

    // On ConPTY an Enter immediately after paste can become a pasted newline.
    // Overlap this quiet period with Shadow Git, never submit twice.
    const delay = cli === 'codex' || cli === 'claude'
      ? 350 + Math.min(650, Math.floor(text.length / 80))
      : Math.min(120, 20 + Math.ceil(text.length / 80));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = new Promise<void>(resolve => { timer = setTimeout(resolve, delay); });
    let interrupted = false;
    const cancelled = new Promise<void>(resolve => {
      cancelEnter = () => {
        interrupted = true;
        clearTimeout(timer);
        resolve();
      };
    });
    try {
      const checkpoint = mustSaveFirst ? undefined : saveCheckpoint?.();
      await Promise.race([cancelled, Promise.all([quiet, checkpoint])]);
      if (interrupted || socket !== controller || socket.readyState !== WebSocket.OPEN) return 'uncertain';
      if (beforeEnter && !beforeEnter()) return 'uncertain';
      retryText = null;
      return write('\r') ? 'sent' : 'uncertain';
    } catch (err) {
      // An unchanged retry on this controller needs only the checkpoint and Enter.
      if (!interrupted && socket === controller && socket.readyState === WebSocket.OPEN) retryText = text;
      throw err;
    } finally {
      clearTimeout(timer);
      cancelEnter = null;
    }
  }

  const prompt: PromptSender = (text, saveCheckpoint, guard) => submit(text, saveCheckpoint, paste, guard);

  let answered: string | null = null;
  let lastClick = -Infinity;
  async function quickReply(raw: string, id: string | undefined, screen: () => string | null,
    expected?: string | null): Promise<QuickResult> {
    if (!controller || controller.readyState !== WebSocket.OPEN) return 'blocked';
    const key = raw[0];
    const standard = id === 'qr-' + key && /^[yn1-9]\r$/.test(raw);
    const direct = (value: string): QuickResult => input(value) ? 'sent' : 'uncertain';
    if (!standard && !(id === 'qr-enter' && raw === '\r')) {
      if (raw === '\r' && cancelEnter) return 'busy';
      return direct(raw);
    }
    if (cancelEnter || preparing || retryText !== null) return 'busy';
    const current = screen();
    if (current === null) return 'busy';
    const menu = permissionMenu(current);
    if (expected !== undefined && expected !== (menu ? current : null)) return 'stale';
    if (menu?.kind === 'unknown') return 'stale';
    if ((menu && current === answered) || Date.now() - lastClick < 300) return 'busy';
    if (menu) {
      const choice = menu.choices.find(option => option.key === key);
      const value = key === 'y' || choice?.action === 'once' ? menu.approve
        : key === 'n' || choice?.action === 'deny' ? menu.deny : choice?.key;
      if (!value) return 'stale';
      answered = current;
      lastClick = Date.now();
      return direct(value);
    }
    answered = null;
    lastClick = Date.now();
    if (!standard || (cli !== 'codex' && cli !== 'claude')) return direct(raw);
    return submit(key, undefined, input, () => {
      const latest = screen();
      return latest !== null && permissionMenu(latest) === null;
    });
  }

  function resetAnswer() { answered = null; }

  // The same menu reads differently after a resize, but it is still answered.
  function moveAnswer(before: string, after: string) {
    if (answered === before) answered = after;
  }

  return { setController, input, prompt, quickReply, resetAnswer, moveAnswer };
}
