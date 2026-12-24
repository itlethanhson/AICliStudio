import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { CanvasAddon } from '@xterm/addon-canvas';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { PROTOCOL_LIMITS, WS_CLOSE_CODES, type ServerMsg, type SessionState } from '@aiclistudio/shared';
import { api, ApiError } from '../api';
import {
  ArrowDownIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from '../components/Icons';
import { reconnectDelayMs, shouldReconnect } from './reconnectPolicy';
import { buildTerminalTheme, type TerminalAppearance } from './terminalSettings';

interface TerminalViewProps {
  sessionId: string;
  reconnectKey: number;
  appearance: TerminalAppearance;
  onStateChange: (state: SessionState) => void;
  onDimensionsChange?: (cols: number, rows: number) => void;
  onRegisterSender?: (sender: ((text: string) => void) | null) => void;
  onRegisterRawSender?: (sender: ((raw: string) => void) | null) => void;
  onRegisterBufferReader?: (reader: (() => string) | null) => void;
  onOutputChunk?: (text: string) => void;
  onOpenCommandPalette?: () => void;
  onExit: (exitCode: number | null) => void;
  onTakenOver: () => void;
  onError: (msg: string) => void;
}

export function TerminalView({
  sessionId,
  reconnectKey,
  appearance,
  onStateChange,
  onDimensionsChange,
  onRegisterSender,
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
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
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

    const term = new Terminal({
      allowProposedApi: true,
      rescaleOverlappingGlyphs: true,
      windowsPty: { backend: 'conpty' },
      cursorBlink: appearance.cursorBlink,
      cursorStyle: appearance.cursorStyle,
      fontSize: appearance.fontSize,
      fontFamily: appearance.fontFamily,
      theme: buildTerminalTheme(appearance),
      scrollback: 20000,
      smoothScrollDuration: 120,
      scrollSensitivity: 1.5,
      fastScrollSensitivity: 5,
      scrollOnUserInput: true,
    });
    termRef.current = term;

    const fitAddon = new FitAddon();
    fitRef.current = fitAddon;
    const searchAddon = new SearchAddon();
    searchRef.current = searchAddon;
    const unicode11Addon = new Unicode11Addon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      window.open(uri, '_blank', 'noopener,noreferrer');
    });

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
    try {
      webglAddon = new WebglAddon();
      webglAddon.onContextLoss(() => {
        try {
          webglAddon?.dispose();
        } catch {
          // Ignore
        }
        webglAddon = null;
        loadCanvasFallback();
      });
      term.loadAddon(webglAddon);
    } catch {
      webglAddon = null;
      loadCanvasFallback();
    }

    const fitSafeDimensions = (): { cols: number; rows: number } | null => {
      if (container.clientWidth < 20 || container.clientHeight < 20) return null;
      fitAddon.fit();
      const dims = fitAddon.proposeDimensions();
      if (!dims) return null;
      const cols = Math.max(PROTOCOL_LIMITS.COLS_MIN, dims.cols - 1);
      const rows = Math.max(PROTOCOL_LIMITS.ROWS_MIN, dims.rows);
      if (term.cols !== cols || term.rows !== rows) {
        term.resize(cols, rows);
      }
      return { cols, rows };
    };

    fitSafeDimensions();
    term.focus();

    // Intercept Ctrl+C (copy when selected), Ctrl+V (paste), Ctrl+F (Search), Ctrl+K (Palette), Alt+I / Ctrl+. (Composer)
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === 'keydown') {
        const mod = ev.ctrlKey || ev.metaKey;
        const keyLower = ev.key.toLowerCase();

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
    let hasBeenReady = false;
    let skipNextReplay = false;

    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: false });

    const sendBinaryInput = (text: string) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const bytes = encoder.encode(text);
      const chunkSize = PROTOCOL_LIMITS.PASTE_CHUNK_BYTES;
      let offset = 0;
      while (offset < bytes.length) {
        let end = Math.min(offset + chunkSize, bytes.length);
        // Never slice through the middle of a multi-byte UTF-8 character
        if (end < bytes.length) {
          let back = 0;
          while (end > offset && back < 3 && (bytes[end] & 0xc0) === 0x80) {
            end--;
            back++;
          }
        }
        ws.send(bytes.slice(offset, end));
        offset = end;
      }
    };

    const termDataDisp = term.onData((data) => {
      sendBinaryInput(data);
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

    onRegisterSender?.((promptText: string) => {
      term.paste(promptText);
      const pasteDelayMs = Math.min(120, 20 + Math.ceil(promptText.length / 80));
      window.setTimeout(() => {
        sendBinaryInput('\r');
        term.focus();
      }, pasteDelayMs);
    });

    onRegisterRawSender?.((raw: string) => {
      sendBinaryInput(raw);
      term.focus();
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

    const sendResize = (force = false) => {
      const dims = fitSafeDimensions();
      if (!dims) return;
      onDimensionsChange?.(dims.cols, dims.rows);
      if (
        ws &&
        ws.readyState === WebSocket.OPEN &&
        (force || dims.cols !== lastSentCols || dims.rows !== lastSentRows)
      ) {
        lastSentCols = dims.cols;
        lastSentRows = dims.rows;
        ws.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
      }
    };

    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(sendResize, 50);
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
        wsRef.current = ws;
        ws.binaryType = 'arraybuffer';

        ws.onopen = () => {
          sendResize(true);
        };

        ws.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const chunk = new Uint8Array(ev.data);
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
                  term.reset();
                  pendingBytes = 0;
                  clientPaused = false;
                  onStateChange(msg.state);
                  {
                    const dims = fitSafeDimensions();
                    if (dims) {
                      onDimensionsChange?.(dims.cols, dims.rows);
                      if (
                        (dims.cols !== msg.cols || dims.rows !== msg.rows) &&
                        ws &&
                        ws.readyState === WebSocket.OPEN
                      ) {
                        lastSentCols = dims.cols;
                        lastSentRows = dims.rows;
                        ws.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
                      }
                    }
                  }
                  if (!isReconnect) term.focus();
                  break;
                }
                case 'status':
                  onStateChange(msg.state);
                  break;
                case 'exit':
                  sessionExited = true;
                  onExit(msg.exitCode);
                  break;
                case 'error':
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
          if (ev.code === WS_CLOSE_CODES.TAKEN_OVER) {
            onTakenOver();
          } else if (shouldReconnect(ev.code, sessionExited)) {
            scheduleReconnect();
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
        onError(err instanceof Error ? err.message : String(err));
      }
    };

    connect();

    return () => {
      disposed = true;
      onRegisterSender?.(null);
      onRegisterRawSender?.(null);
      onRegisterBufferReader?.(null);
      if (resizeTimer) window.clearTimeout(resizeTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      container.removeEventListener('mousedown', handleAltClickMouseDown, { capture: true });
      resizeObserver.disconnect();
      termDataDisp.dispose();
      termSelDisp.dispose();
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close(1000, 'CLIENT_UNMOUNT');
      }
      wsRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      termRef.current = null;
      try {
        webglAddon?.dispose();
      } catch {
        // Ignore if already disposed
      }
      try {
        canvasAddon?.dispose();
      } catch {
        // Ignore if already disposed
      }
      term.dispose();
    };
  }, [sessionId, reconnectKey]);

  // Live-update font & theme without reconnecting PTY
  useEffect(() => {
    const term = termRef.current;
    const fitAddon = fitRef.current;
    const container = containerRef.current;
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
    if (fitAddon && container && container.clientWidth >= 20 && container.clientHeight >= 20) {
      fitAddon.fit();
      const ws = wsRef.current;
      const dims = fitAddon.proposeDimensions();
      if (dims) {
        const cols = Math.max(PROTOCOL_LIMITS.COLS_MIN, dims.cols - 1);
        const rows = Math.max(PROTOCOL_LIMITS.ROWS_MIN, dims.rows);
        if (term.cols !== cols || term.rows !== rows) {
          term.resize(cols, rows);
        }
        onDimensionsChange?.(cols, rows);
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols, rows }));
        }
      }
    }
  }, [appearance]);

  const sendCtrlC = () => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(new Uint8Array([0x03]));
    }
    termRef.current?.focus();
  };

  const findNext = () => {
    if (searchTerm) searchRef.current?.findNext(searchTerm);
  };

  const findPrev = () => {
    if (searchTerm) searchRef.current?.findPrevious(searchTerm);
  };

  return (
    <div className="terminal-shell" style={{ background: appearance.background }}>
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
            title="Cuộn xuống cuối"
            onClick={() => {
              termRef.current?.scrollToBottom();
              termRef.current?.focus();
            }}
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
