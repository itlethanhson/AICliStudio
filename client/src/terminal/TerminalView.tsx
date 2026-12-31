import { isShellCli, unreadRows, type TerminalActivity } from '@aiclistudio/shared';
import { scrollEdgeKey, syncVisibleScrollArea, wheelAction } from './terminalScroll';
import { fitSafeDimensions } from './terminalDimensions';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { CanvasAddon } from '@xterm/addon-canvas';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { permissionMenu, visibleTerminalText, PROTOCOL_LIMITS, WS_CLOSE_CODES, type CliId, type ServerMsg, type SessionState } from '@aiclistudio/shared';
import { api, ApiError } from '../api';
import {
  ArrowDownIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from '../components/Icons';
import { createTerminalSender, type PromptSender, type QuickSender, type ActiveMenu } from './terminalSend';
import { reconnectDelayMs, shouldReconnect } from './reconnectPolicy';
import { buildTerminalTheme, type TerminalAppearance } from './terminalSettings';

interface TerminalViewProps {
  cli: CliId;
  sessionId: string;
  reconnectKey: number;
  appearance: TerminalAppearance;
  onStateChange: (state: SessionState) => void;
  onDimensionsChange?: (cols: number, rows: number) => void;
  onRegisterSender?: (sender: PromptSender | null) => void;
  layout: 'hidden' | 'split' | 'full';
  activity: TerminalActivity;
  onMenuChange: (menu: ActiveMenu | null) => void;
  onRegisterRawSender?: (sender: QuickSender | null) => void;
  onRegisterBufferReader?: (reader: (() => string) | null) => void;
  onOutputChunk?: (text: string) => void;
  onOpenCommandPalette?: () => void;
  onExit: (exitCode: number | null) => void;
  onTakenOver: () => void;
  onError: (msg: string) => void;
}

// Chrome keeps about 16 WebGL contexts per page and drops the oldest one beyond that,
// which would blank an open terminal. Terminals past this count use the canvas renderer.
const MAX_WEBGL_TERMINALS = 12;
let webglTerminals = 0;

export function TerminalView({
  cli,
  sessionId,
  reconnectKey,
  appearance,
  onStateChange,
  onDimensionsChange,
  onRegisterSender,
  layout,
  activity,
  onMenuChange,
  onRegisterRawSender,
  onRegisterBufferReader,
  onOutputChunk,
  onOpenCommandPalette,
  onExit,
  onTakenOver,
  onError,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const syncSizeRef = useRef<(() => void) | null>(null);
  // A hidden pane retains its old column count. Refit before paint on a tab/split change.
  useLayoutEffect(() => {
    const term = termRef.current;
    if (layout === 'hidden' || !term) return;
    const previousCols = term.cols;
    syncSizeRef.current?.();
    const element = term.element;
    if (!element || previousCols === term.cols) return;
    // xterm defers canvas resizing until IntersectionObserver resumes rendering.
    // Suppress the old narrow frame while keeping the element measurable.
    element.style.visibility = 'hidden';
    const reveal = () => { element.style.visibility = ''; };
    const rendered = term.onRender(() => {
      rendered.dispose();
      syncVisibleScrollArea(term);
      reveal();
    });
    term.refresh(0, term.rows - 1);
    const timeout = window.setTimeout(reveal, 200);
    return () => {
      rendered.dispose();
      window.clearTimeout(timeout);
      reveal();
    };
  }, [layout]);
  const unreadRef = useRef<HTMLButtonElement | null>(null);
  const countRef = useRef<HTMLSpanElement | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const inputRef = useRef<((text: string) => boolean) | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedText, setSelectedText] = useState('');

  const sendTextToComposer = (rawText: string) => {
    const cleaned = rawText.replace(/\r\n/g, '\n').replace(/\s+$/, '');
    if (!cleaned.trim()) return;
    const isMultiLine = cleaned.includes('\n');
    const formatted = isMultiLine ? `\`\`\`\n${cleaned}\n\`\`\`` : cleaned.trim();
    window.dispatchEvent(
      new CustomEvent('aicli:insert-to-composer', {
        detail: { sessionId, text: formatted },
      })
    );
  };

  const getLogicalLineAt = (term: Terminal, targetRow: number): string => {
    const buf = term.buffer.active;
    let start = targetRow;
    while (start > 0 && buf.getLine(start)?.isWrapped) {
      start--;
    }
    let out = '';
    for (let r = start; r < buf.length; r++) {
      if (r > start && !buf.getLine(r)?.isWrapped) break;
      const line = buf.getLine(r);
      if (!line) break;
      out += line.translateToString(true);
    }
    return out.trim();
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Use the same click action for labeled OSC 8 links and plain web URLs.
    const openWebLink = (_event: MouseEvent, uri: string) => {
      window.open(uri, '_blank', 'noopener,noreferrer');
    };
    const term = new Terminal({
      linkHandler: {
        allowNonHttpProtocols: false,
        activate: openWebLink,
        hover: (_event, uri) => { container.title = uri; },
        leave: () => { container.removeAttribute('title'); },
      },
      allowProposedApi: true,
      rescaleOverlappingGlyphs: true,
      windowsPty: { backend: 'conpty' },
      cursorBlink: appearance.cursorBlink,
      cursorStyle: appearance.cursorStyle,
      fontSize: appearance.fontSize,
      fontFamily: appearance.fontFamily,
      theme: buildTerminalTheme(appearance),
      scrollback: 20000,
      smoothScrollDuration: cli === 'agy' ? 0 : 120,
      scrollSensitivity: 1.5,
      fastScrollSensitivity: 5,
      scrollOnUserInput: true,
    });
    termRef.current = term;

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    searchRef.current = searchAddon;
    const unicode11Addon = new Unicode11Addon();
    const webLinksAddon = new WebLinksAddon(openWebLink);

    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(unicode11Addon);
    term.unicode.activeVersion = '11';
    term.loadAddon(webLinksAddon);
    term.open(container);

    let webglAddon: WebglAddon | null = null;
    let canvasAddon: CanvasAddon | null = null;
    const loadCanvasFallback = () => {
      if (canvasAddon) return;
      try {
        canvasAddon = new CanvasAddon();
        term.loadAddon(canvasAddon);
      } catch {
        canvasAddon = null;
      }
    };
    let holdsWebglSlot = false;
    const releaseWebglSlot = () => {
      if (!holdsWebglSlot) return;
      holdsWebglSlot = false;
      webglTerminals--;
    };
    if (webglTerminals < MAX_WEBGL_TERMINALS) {
      holdsWebglSlot = true;
      webglTerminals++;
      try {
        webglAddon = new WebglAddon();
        webglAddon.onContextLoss(() => {
          try {
            webglAddon?.dispose();
          } catch {
            // Ignore
          }
          webglAddon = null;
          releaseWebglSlot();
          loadCanvasFallback();
        });
        term.loadAddon(webglAddon);
      } catch {
        webglAddon = null;
        releaseWebglSlot();
        loadCanvasFallback();
      }
    } else {
      loadCanvasFallback();
    }

    fitSafeDimensions(container, fitAddon, term);
    term.focus();

    // Intercept Ctrl+C (copy when selected), Ctrl+V (paste), Ctrl+F (Search), Ctrl+K (Palette), Alt+I / Ctrl+. (Composer)
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === 'keydown') {
        const mod = ev.ctrlKey || ev.metaKey;
        const keyLower = ev.key.toLowerCase();
        if (isShellCli(cli) && ev.altKey && !mod && !ev.shiftKey && keyLower === 'm') {
          // The app owns Alt+M. Do not pass it to the native shell as command input.
          ev.preventDefault();
          return false;
        }

        if (mod && !ev.altKey && keyLower === 'c') {
          if (term.hasSelection() || ev.shiftKey) {
            const sel = term.getSelection();
            if (sel) {
              ev.preventDefault();
              void navigator.clipboard?.writeText(sel).catch(() => {});
              term.clearSelection();
              return false;
            }
          }
          // Không bôi đen -> cho phép xterm gửi \x03 (Ctrl+C ngắt lệnh) xuống PTY
          return true;
        }

        if (mod && !ev.altKey && keyLower === 'v') {
          if (navigator.clipboard?.readText) {
            ev.preventDefault();
            void navigator.clipboard
              .readText()
              .then((clipText) => {
                if (clipText) term.paste(clipText);
              })
              .catch(() => {});
            return false;
          }
          return true;
        }

        if (mod && keyLower === 'f') {
          setSearchOpen(true);
          window.setTimeout(() => searchInputRef.current?.focus(), 0);
          return false;
        }
        if (mod && keyLower === 'k') {
          onOpenCommandPalette?.();
          return false;
        }
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && keyLower === 'q') {
          ev.preventDefault();
          if (term.hasSelection()) {
            const sel = term.getSelection();
            if (sel.trim()) {
              sendTextToComposer(sel);
              term.clearSelection();
            }
          } else {
            const buf = term.buffer.active;
            const line = getLogicalLineAt(term, buf.baseY + buf.cursorY);
            if (line) sendTextToComposer(line);
          }
          return false;
        }
        if (
          (ev.altKey && !ev.ctrlKey && !ev.metaKey && keyLower === 'i') ||
          (mod && !ev.shiftKey && ev.key === '.')
        ) {
          ev.preventDefault();
          window.dispatchEvent(new CustomEvent('aicli:focus-composer'));
          return false;
        }
      }
      return true;
    });

    let ws: WebSocket | null = null;
    let disposed = false;
    let pendingBytes = 0;
    let clientPaused = false;
    let resizeTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;
    let sessionExited = false;
    let takenOver = false;
    let hasBeenReady = false;
    let skipNextReplay = false;

    const decoder = new TextDecoder('utf-8', { fatal: false });
    const sender = createTerminalSender(text => {
      // Composer prompts use xterm's bracketed paste without taking the reader out of scrollback.
      const previous = term.options.scrollOnUserInput;
      term.options.scrollOnUserInput = false;
      try {
        term.paste(text);
      } finally {
        term.options.scrollOnUserInput = previous;
      }
    }, cli, () => term.modes.bracketedPasteMode);
    const sendBinaryInput = sender.input;
    inputRef.current = sendBinaryInput;
    const setController = (socket: WebSocket | null) => {
      wsRef.current = socket;
      sender.setController(socket);
    };

    if (cli === 'agy') {
      let lastPage = -Infinity;
      term.attachCustomWheelEventHandler(event => {
        if (event.ctrlKey || event.metaKey) return false;
        const action = wheelAction(term.buffer.active, term.modes.mouseTrackingMode !== 'none', event.deltaY);
        if (!action) return true;
        event.preventDefault();
        if (action === 'local') {
          const rowHeight = container.clientHeight / term.rows;
          const distance = event.deltaMode === 2 ? term.rows :
            event.deltaMode === 1 ? Math.abs(event.deltaY) : Math.abs(event.deltaY) / rowHeight;
          term.scrollLines(Math.sign(event.deltaY) * Math.max(1, Math.round(distance)));
        } else if (event.timeStamp - lastPage >= 120) {
          lastPage = event.timeStamp;
          sendBinaryInput(action);
        }
        return false;
      });
    }

    let unread = 0;
    let lastBase = 0;
    let lineFeeds = 0;
    const onLine = term.onLineFeed(() => { lineFeeds++; });
    const updateUnread = (output: boolean) => {
      if (disposed) return;
      const buf = term.buffer.active;
      const distance = buf.type === 'normal' ? buf.baseY - buf.viewportY : 0;
      if (output) {
        const added = buf.baseY === lastBase && buf.baseY >= 20000 ? lineFeeds : buf.baseY - lastBase;
        unread = unreadRows(unread, added, distance);
        lastBase = buf.baseY;
        lineFeeds = 0;
      } else {
        unread = unreadRows(unread, 0, distance);
      }
      if (unreadRef.current) unreadRef.current.hidden = distance === 0;
      if (countRef.current) countRef.current.textContent = unread ? ' · ' + unread + ' dòng mới' : '';
    };
    const onScroll = term.onScroll(() => updateUnread(false));
    const viewport = term.element?.querySelector('.xterm-viewport');
    const handleViewport = () => updateUnread(false);
    viewport?.addEventListener('scroll', handleViewport);

    const termDataDisp = term.onData((data) => {
      if (sendBinaryInput(data) && !isShellCli(cli) && data === '\r' && !permissionMenu(visibleTerminalText(term))) activity.start();
    });

    const termSelDisp = term.onSelectionChange(() => {
      const sel = term.hasSelection() ? term.getSelection() : '';
      setSelectedText(sel.trim() ? sel : '');
    });

    // Shift+Alt+Click copies clicked logical line to Composer; Alt+Click moves CLI cursor horizontally
    const handleAltClickMouseDown = (ev: MouseEvent) => {
      if (!ev.altKey || ev.button !== 0) return;
      const screenEl = term.element?.querySelector('.xterm-screen') as HTMLElement | null;
      if (!screenEl) return;

      const rect = screenEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || term.cols <= 0 || term.rows <= 0) return;

      const clickCol = Math.max(0, Math.min(term.cols - 1, Math.floor(((ev.clientX - rect.left) / rect.width) * term.cols)));
      const clickRow = Math.max(0, Math.min(term.rows - 1, Math.floor(((ev.clientY - rect.top) / rect.height) * term.rows)));

      const buf = term.buffer.active;
      if (ev.shiftKey) {
        const line = getLogicalLineAt(term, buf.viewportY + clickRow);
        if (line) {
          ev.preventDefault();
          ev.stopPropagation();
          sendTextToComposer(line);
        }
        return;
      }

      if (term.modes.mouseTrackingMode !== 'none') return;
      const cursorViewportRow = buf.baseY + buf.cursorY - buf.viewportY;
      if (cursorViewportRow < 0 || cursorViewportRow >= term.rows) return;

      let canMove = clickRow === cursorViewportRow;
      if (!canMove) {
        const startRow = Math.min(cursorViewportRow, clickRow) + 1;
        const endRow = Math.max(cursorViewportRow, clickRow);
        canMove = true;
        for (let r = startRow; r <= endRow; r++) {
          if (!buf.getLine(buf.viewportY + r)?.isWrapped) {
            canMove = false;
            break;
          }
        }
      }
      if (!canMove) return;

      ev.preventDefault();
      ev.stopPropagation();
      term.focus();

      const delta = (clickRow - cursorViewportRow) * term.cols + (clickCol - buf.cursorX);
      if (delta === 0 || Math.abs(delta) > 500) return;
      const arrow = delta > 0 ? '\x1b[C' : '\x1b[D';
      sendBinaryInput(arrow.repeat(Math.abs(delta)));
    };
    container.addEventListener('mousedown', handleAltClickMouseDown, { capture: true });

    onRegisterSender?.(async (promptText, saveCheckpoint, guard) => {
      let firstCheck = true;
      const result = await sender.prompt(promptText, saveCheckpoint, () => {
        if (disposed) return false;
        if (pendingBytes) return 'busy';
        const screen = visibleTerminalText(term);
        if (guard && (!guard() || (firstCheck && !activity.canDispatch(screen)))) return false;
        firstCheck = false;
        return !permissionMenu(screen);
      });
      if (result === 'sent' && !disposed) activity.start();
      if (result === 'sent' && !disposed) term.focus();
      return result;
    });

    let lastMenu: string | null = null;
    let menuTimer: number | undefined;
    function updateMenu() {
      menuTimer = undefined;
      if (disposed || pendingBytes || isShellCli(cli)) return;
      const screen = visibleTerminalText(term);
      const menu = permissionMenu(screen);
      activity.observe(screen, !!menu);
      const next = menu ? screen : null;
      if (lastMenu === next) return;
      lastMenu = next;
      if (!menu) sender.resetAnswer();
      onMenuChange(menu ? { ...menu, screen } : null);
    }
    // A resize shifts the visible lines without any output. Read the open menu again,
    // otherwise its buttons keep comparing with the old screen and refuse every click.
    const onResize = term.onResize(() => {
      // With output on the way, updateMenu runs after it anyway.
      if (disposed || !lastMenu || pendingBytes || menuTimer !== undefined) return;
      sender.moveAnswer(lastMenu, visibleTerminalText(term));
      updateMenu();
    });
    onRegisterRawSender?.(async (raw, id, expected) => {
      const result = await sender.quickReply(raw, id,
        () => pendingBytes ? null : visibleTerminalText(term), expected);
      if (!disposed && result === 'sent') term.focus();
      return result;
    });

    onRegisterBufferReader?.(() => {
      const buf = term.buffer.active;
      const total = buf.length;
      const start = Math.max(0, total - 400);
      const lines: string[] = [];
      for (let i = start; i < total; i++) {
        const lineText = buf.getLine(i)?.translateToString(true) ?? '';
        if (lineText.trim()) lines.push(lineText);
      }
      return lines.join('\n');
    });

    let lastSentCols = 0;
    let lastSentRows = 0;

    const sendResize = (serverGrid?: { cols: number; rows: number }) => {
      if (serverGrid) {
        lastSentCols = serverGrid.cols;
        lastSentRows = serverGrid.rows;
      }
      const dims = fitSafeDimensions(container, fitAddon, term, serverGrid);
      if (!dims) return;
      syncVisibleScrollArea(term);
      onDimensionsChange?.(dims.cols, dims.rows);
      if (
        ws && wsRef.current === ws &&
        ws.readyState === WebSocket.OPEN &&
        (dims.cols !== lastSentCols || dims.rows !== lastSentRows)
      ) {
        lastSentCols = dims.cols;
        lastSentRows = dims.rows;
        ws.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
      }
    };

    syncSizeRef.current = () => sendResize();

    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => sendResize(), 50);
    });
    resizeObserver.observe(container);

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (disposed) return;
        term.clearTextureAtlas();
        sendResize();
        if (term.rows > 0) {
          term.refresh(0, term.rows - 1);
        }
      });
    }

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      onStateChange('detached');
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, reconnectDelayMs(reconnectAttempt++));
    };

    const connect = async () => {
      try {
        const { ticket } = await api.issueWsTicket(sessionId);
        if (disposed) return;

        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${proto}//${window.location.host}/ws?sessionId=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(ticket)}`;
        ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';

        ws.onmessage = (ev) => {
          if (disposed || ev.currentTarget !== ws) return;
          if (ev.data instanceof ArrayBuffer) {
            const chunk = new Uint8Array(ev.data);
            sender.output();
            pendingBytes += chunk.byteLength;

            if (!clientPaused && pendingBytes >= PROTOCOL_LIMITS.CLIENT_HIGH_WATER_BYTES) {
              clientPaused = true;
              if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'flow', action: 'pause' }));
              }
            }

            const isRepeatedReplay = skipNextReplay;
            skipNextReplay = false;
            if (onOutputChunk && !isRepeatedReplay) {
              const decoded = decoder.decode(chunk, { stream: true });
              if (decoded) onOutputChunk(decoded);
            }

            term.write(chunk, () => {
              pendingBytes = Math.max(0, pendingBytes - chunk.byteLength);
              if (!disposed && !pendingBytes) {
                updateUnread(true);
                menuTimer ??= window.setTimeout(updateMenu, 80);
              }
              if (clientPaused && pendingBytes <= PROTOCOL_LIMITS.CLIENT_LOW_WATER_BYTES) {
                clientPaused = false;
                if (ws && ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({ type: 'flow', action: 'resume' }));
                }
              }
            });
            return;
          }

          if (typeof ev.data === 'string') {
            try {
              const msg = JSON.parse(ev.data) as ServerMsg;
              switch (msg.type) {
                case 'ready': {
                  const isReconnect = hasBeenReady;
                  hasBeenReady = true;
                  reconnectAttempt = 0;
                  // After a reconnect the server replays the whole screen, which was already reported
                  skipNextReplay = isReconnect && msg.replayBytes > 0;
                  term.options.windowsPty = { backend: 'conpty', buildNumber: msg.windowsBuild };
                  activity.reset();
                  term.reset();
                  unread = lastBase = lineFeeds = 0;
                  updateUnread(false);
                  if (lastMenu) onMenuChange(null);
                  lastMenu = null;
                  pendingBytes = 0;
                  clientPaused = false;
                  if (msg.state === 'running') {
                    setController(ws);
                  }
                  onStateChange(msg.state);
                  sendResize(msg);
                  if (!isReconnect) term.focus();
                  break;
                }
                case 'status':
                  if (msg.state !== 'running') {
                    setController(null);
                  }
                  onStateChange(msg.state);
                  break;
                case 'exit':
                  setController(null);
                  sessionExited = true;
                  onExit(msg.exitCode);
                  break;
                case 'error':
                  if (msg.code === 'TAKEN_OVER') {
                    takenOver = true;
                    setController(null);
                    onTakenOver();
                  }
                  onError(msg.message);
                  break;
              }
            } catch {
              // Ignore malformed JSON
            }
          }
        };

        ws.onclose = (ev) => {
          if (disposed) return;
          setController(null);
          if (takenOver || ev.code === WS_CLOSE_CODES.TAKEN_OVER) {
            onTakenOver();
          } else if (shouldReconnect(ev.code, sessionExited)) {
            scheduleReconnect();
          } else if (!sessionExited) {
            onStateChange(ev.code === 1008 ? 'exited' : 'detached');
          }
        };
      } catch (err) {
        if (disposed) return;
        if (err instanceof ApiError && err.status === 404) {
          onStateChange('exited');
          onError('Phiên CLI không còn tồn tại trên server. Vui lòng khởi chạy phiên mới.');
          return;
        }
        if (err instanceof TypeError || (err instanceof ApiError && err.status >= 500)) {
          // Server temporarily unreachable
          scheduleReconnect();
          return;
        }
        onStateChange('detached');
        onError(err instanceof Error ? err.message : String(err));
      }
    };

    connect();

    return () => {
      disposed = true;
      setController(null);
      onRegisterSender?.(null);
      window.clearTimeout(menuTimer);
      if (lastMenu) onMenuChange(null);
      onRegisterRawSender?.(null);
      onRegisterBufferReader?.(null);
      if (resizeTimer) window.clearTimeout(resizeTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      container.removeEventListener('mousedown', handleAltClickMouseDown, { capture: true });
      resizeObserver.disconnect();
      inputRef.current = null;
      viewport?.removeEventListener('scroll', handleViewport);
      onScroll.dispose();
      onLine.dispose();
      onResize.dispose();
      activity.reset();
      termDataDisp.dispose();
      termSelDisp.dispose();
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close(1000, 'CLIENT_UNMOUNT');
      }
      syncSizeRef.current = null;
      searchRef.current = null;
      termRef.current = null;
      try {
        webglAddon?.dispose();
      } catch {
        // Ignore if already disposed
      }
      releaseWebglSlot();
      try {
        canvasAddon?.dispose();
      } catch {
        // Ignore if already disposed
      }
      term.dispose();
    };
  }, [sessionId, reconnectKey, cli]);

  // Live-update font & theme without reconnecting PTY
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = appearance.fontFamily;
    term.options.fontSize = appearance.fontSize;
    term.options.cursorStyle = appearance.cursorStyle;
    term.options.cursorBlink = appearance.cursorBlink;
    term.options.theme = buildTerminalTheme(appearance);
    term.clearTextureAtlas();
    if (term.rows > 0) {
      term.refresh(0, term.rows - 1);
    }
    syncSizeRef.current?.();
  }, [appearance]);

  const scrollToEdge = (edge: 'top' | 'bottom') => {
    const term = termRef.current;
    if (!term) return;
    const key = scrollEdgeKey(cli, term.buffer.active, edge);
    if (key) inputRef.current?.(key);
    else {
      syncVisibleScrollArea(term);
      if (edge === 'top') term.scrollToTop();
      else term.scrollToBottom();
    }
    term.focus();
    containerRef.current?.scrollIntoView({ block: 'nearest' });
  };

  const sendCtrlC = () => {
    inputRef.current?.('\x03');
    termRef.current?.focus();
  };

  const findNext = () => {
    if (searchTerm) searchRef.current?.findNext(searchTerm);
  };

  const findPrev = () => {
    if (searchTerm) searchRef.current?.findPrevious(searchTerm);
  };

  return (
    <div className="terminal-shell" style={{
      background: appearance.background,
      minHeight: 58 + PROTOCOL_LIMITS.ROWS_MIN * Math.ceil(appearance.fontSize * 1.35),
    }}>
      <div className="terminal-toolbar">
        <div className="terminal-toolbar-group">
          <span
            style={{ fontSize: 11, color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}
            title="Giữ Alt + Click trên dòng đang nhập để di chuyển con trỏ nhanh"
          >
            CONPTY · UTF-8 · Alt+Click di chuyển con trỏ
          </span>
        </div>
        <div className="terminal-toolbar-group">
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Tìm kiếm trong Terminal (Ctrl+F)"
            onClick={() => {
              setSearchOpen((v) => !v);
              window.setTimeout(() => searchInputRef.current?.focus(), 0);
            }}
          >
            <SearchIcon size={12} />
            <span>Tìm (Ctrl+F)</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Cuộn lên đầu"
            onClick={() => scrollToEdge('top')}
          >
            <ArrowDownIcon size={12} className="terminal-arrow-up" />
            <span>Đầu</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Cuộn xuống cuối"
            onClick={() => scrollToEdge('bottom')}
          >
            <ArrowDownIcon size={12} />
            <span>Cuối</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Xóa màn hình hiển thị cục bộ"
            onClick={() => {
              termRef.current?.clear();
              termRef.current?.focus();
            }}
          >
            <TrashIcon size={12} />
            <span>Clear</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Gửi tín hiệu ngắt Ctrl+C tới tiến trình"
            onClick={sendCtrlC}
          >
            <span>Ctrl+C</span>
          </button>
        </div>
      </div>

      {!searchOpen && selectedText && (
        <div className="terminal-selection-bar" role="region" aria-label="Thao tác đoạn văn bản đã chọn">
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {selectedText.split('\n').length} dòng
          </span>
          <button
            type="button"
            className="btn btn-icon-mini btn-primary"
            title="Đưa đoạn/dòng đã chọn xuống ô chat (Alt+Q)"
            onClick={() => {
              sendTextToComposer(selectedText);
              termRef.current?.clearSelection();
              setSelectedText('');
            }}
          >
            <ArrowDownIcon size={12} />
            <span>Đưa xuống ô chat (Alt+Q)</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Sao chép vào Clipboard (Ctrl+C)"
            onClick={() => {
              void navigator.clipboard?.writeText(selectedText).catch(() => {});
              termRef.current?.clearSelection();
              setSelectedText('');
            }}
          >
            <span>Copy</span>
          </button>
          <button
            type="button"
            className="btn-icon"
            style={{ width: 22, height: 22 }}
            title="Bỏ chọn"
            aria-label="Bỏ chọn"
            onClick={() => {
              termRef.current?.clearSelection();
              setSelectedText('');
            }}
          >
            <XIcon size={11} />
          </button>
        </div>
      )}

      {searchOpen && (
        <div className="terminal-search-bar" role="search" aria-label="Tìm kiếm trong Terminal">
          <input
            ref={searchInputRef}
            className="terminal-search-input"
            value={searchTerm}
            placeholder="Tìm trong terminal..."
            onChange={(e) => {
              setSearchTerm(e.target.value);
              if (e.target.value) searchRef.current?.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (e.shiftKey) findPrev();
                else findNext();
              } else if (e.key === 'Escape') {
                setSearchOpen(false);
                termRef.current?.focus();
              }
            }}
          />
          <button type="button" className="btn btn-icon-mini" onClick={findPrev} aria-label="Kết quả trước">
            <ChevronUpIcon size={13} />
          </button>
          <button type="button" className="btn btn-icon-mini" onClick={findNext} aria-label="Kết quả tiếp theo">
            <ChevronDownIcon size={13} />
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            onClick={() => {
              setSearchOpen(false);
              termRef.current?.focus();
            }}
            aria-label="Đóng tìm kiếm"
          >
            <XIcon size={13} />
          </button>
        </div>
      )}

      <button ref={unreadRef} hidden type="button" className="terminal-unread" onClick={() => scrollToEdge('bottom')}
        title="Cuộn tới dòng mới nhất">
        <ArrowDownIcon size={14} /> Cuối<span ref={countRef} />
      </button>

      <div
        className="terminal-box"
        tabIndex={0}
        onClick={() => termRef.current?.focus()}
      >
        <div ref={containerRef} className="terminal-inner" />
      </div>
    </div>
  );
}
