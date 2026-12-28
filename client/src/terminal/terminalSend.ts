import { CODEX_ENTER_GAP_MS, enterDelayMs, isAiCli, permissionMenu, type PermissionMenu, PROTOCOL_LIMITS, type CliId } from '@aiclistudio/shared';

export type TerminalSendResult = 'sent' | 'blocked' | 'uncertain' | 'pending-edit';
/** 'busy' means the screen cannot be read yet because output is still being drawn. */
export type GuardResult = boolean | 'busy';
export type PromptSender = (text: string, saveCheckpoint?: () => Promise<void>, guard?: () => GuardResult) => Promise<TerminalSendResult>;
export type QuickResult = TerminalSendResult | 'busy' | 'stale';
export type QuickSender = (raw: string, id?: string, expected?: string | null) => Promise<QuickResult>;
export type ActiveMenu = PermissionMenu & { screen: string };
type Socket = Pick<WebSocket, 'readyState' | 'send'>;

const BUSY_RETRY_MS = 15;
const BUSY_LIMIT_MS = 600;
/** Codex redraws after every paste. If that is never seen, send Enter anyway after this long. */
const ECHO_LIMIT_MS = 2000;
const sleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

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
  let onOutput: (() => void) | null = null;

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
    beforeEnter?: () => GuardResult): Promise<TerminalSendResult> {
    const socket = controller;
    if (!socket || socket.readyState !== WebSocket.OPEN || cancelEnter || preparing) return 'blocked';
    if (retryText !== null && (retryText !== text || !saveCheckpoint)) return 'pending-edit';

    // An AI CLI needs seconds before it edits a file, so Enter does not wait for the checkpoint there.
    // A plain shell runs the command at once, so it does.
    const waitForSave = !isAiCli(cli);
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

    let ready = beforeEnter?.() ?? true;
    if (ready === 'busy') {
      preparing = true;
      try {
        for (let waited = 0; ready === 'busy' && waited < BUSY_LIMIT_MS; waited += BUSY_RETRY_MS) {
          await sleep(BUSY_RETRY_MS);
          ready = beforeEnter!();
        }
      } finally {
        preparing = false;
      }
      if (socket !== controller || socket.readyState !== WebSocket.OPEN) return 'blocked';
    }
    if (ready !== true) return 'blocked';
    let echoAt = 0;
    let echoed: (() => void) | undefined;
    onOutput = () => {
      echoAt ||= Date.now();
      echoed?.();
    };
    const alreadyPasted = retryText !== null;
    if (!alreadyPasted) {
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

    // An Enter too close to the paste can become a pasted newline. Never submit twice.
    const delay = enterDelayMs(cli, text.length, isBracketed());
    const minimumAt = Date.now() + delay;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = new Promise<void>(resolve => {
      const after = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(resolve, Math.max(0, ms));
      };
      if (cli !== 'codex' || deliver !== paste || alreadyPasted) return after(delay);
      // The minimum also covers a Codex that is busy, whose output is not a sign that it read the paste.
      echoed = () => {
        echoed = undefined;
        after(Math.max(minimumAt, Date.now() + CODEX_ENTER_GAP_MS) - Date.now());
      };
      if (echoAt) echoed();
      else after(delay + ECHO_LIMIT_MS);
    });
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
      // The caller reports a checkpoint that fails after Enter.
      if (!waitForSave) checkpoint?.catch(() => {});
      await Promise.race([cancelled, Promise.all([quiet, waitForSave ? checkpoint : undefined])]);
      const lost = () => interrupted || socket !== controller || socket.readyState !== WebSocket.OPEN;
      if (lost()) return 'uncertain';
      let ready = beforeEnter?.() ?? true;
      for (let waited = 0; ready === 'busy' && waited < BUSY_LIMIT_MS; waited += BUSY_RETRY_MS) {
        await sleep(BUSY_RETRY_MS);
        if (lost()) return 'uncertain';
        ready = beforeEnter!();
      }
      if (ready !== true) return 'uncertain';
      retryText = null;
      return write('\r') ? 'sent' : 'uncertain';
    } catch (err) {
      // An unchanged retry on this controller needs only the checkpoint and Enter.
      if (!interrupted && socket === controller && socket.readyState === WebSocket.OPEN) retryText = text;
      throw err;
    } finally {
      clearTimeout(timer);
      cancelEnter = null;
      onOutput = null;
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

  /** Call for every chunk the CLI prints. */
  function output() { onOutput?.(); }

  return { setController, output, input, prompt, quickReply, resetAnswer, moveAnswer };
}
