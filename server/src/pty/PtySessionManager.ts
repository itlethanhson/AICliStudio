import crypto from 'node:crypto';
import type { IPty } from 'node-pty';
import { WebSocket } from 'ws';
import {
  PROTOCOL_LIMITS,
  WS_CLOSE_CODES,
  type CliId,
  type PermissionMode,
  type ReasoningEffort,
  type ServerMsg,
  type SessionState,
} from '@aiclistudio/shared';
import type { PtyCliAdapter } from '../adapters/PtyCliAdapter.js';
import type { ResumeTarget } from '../adapters/types.js';
import { logger } from '../logger/logger.js';
import { saveSessionTranscript } from '../services/persistentContextService.js';
import { HeadlessScreenBuffer, WINDOWS_BUILD } from './HeadlessScreenBuffer.js';
import { ProcessRegistry } from './processRegistry.js';
import { createPtyInputWriter, type PtyInputWriter } from './ptyInputWriter.js';
import { spawnWindowsPty } from './windowsSpawn.js';

export class RingBuffer {
  private chunks: Buffer[] = [];
  private totalBytes = 0;
  private readonly maxBytes: number;

  constructor(maxBytes: number = PROTOCOL_LIMITS.RING_BUFFER_MAX_BYTES) {
    this.maxBytes = maxBytes;
  }

  push(buf: Buffer): void {
    this.chunks.push(buf);
    this.totalBytes += buf.length;
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      const removed = this.chunks.shift()!;
      this.totalBytes -= removed.length;
    }
  }

  snapshot(): Buffer {
    return Buffer.concat(this.chunks, this.totalBytes);
  }

  size(): number {
    return this.totalBytes;
  }
}

export interface PtySessionInfo {
  sessionId: string;
  cli: CliId;
  workspaceRoot: string;
  state: SessionState;
  cols: number;
  rows: number;
  exitCode: number | null;
  permissionMode: PermissionMode;
  reasoningEffort: ReasoningEffort;
  tunnelId?: string;
  tunnelName?: string;
}

export class PtySession {
  readonly sessionId: string;
  readonly cli: CliId;
  readonly workspaceRoot: string;
  readonly permissionMode: PermissionMode;
  readonly reasoningEffort: ReasoningEffort;
  readonly tunnelId?: string;
  readonly tunnelName?: string;
  state: SessionState = 'starting';
  cols: number;
  rows: number;
  exitCode: number | null = null;

  private ptyProc: IPty | null = null;
  private finishExit!: () => void;
  readonly exited = new Promise<void>(resolve => { this.finishExit = resolve; });
  private activeWs: WebSocket | null = null;
  private attachingWs: WebSocket | null = null;
  private attachLiveQueue: Buffer[] = [];
  private attachBytes = 0;
  private screen: HeadlessScreenBuffer;
  private startedAtIso = new Date().toISOString();
  private resumed?: string;
  private graceTimer: NodeJS.Timeout | null = null;
  private retentionTimer: NodeJS.Timeout | null = null;
  private bufferPollTimer: NodeJS.Timeout | null = null;

  private clientPaused = false;
  private socketPaused = false;
  private ptyPaused = false;

  private readonly registry: ProcessRegistry;
  private readonly onDispose: (id: string) => void;
  private readonly onDataHook?: (info: PtySessionInfo, raw: string) => void;
  private readonly onExitHook?: (info: PtySessionInfo, exitCode: number) => void;
  private readonly inputWriter: PtyInputWriter;
  private readonly extraEnv?: Record<string, string>;
  private readonly onTunnelCleanup?: () => void;
  private tunnelCleaned = false;

  constructor(
    sessionId: string,
    cli: CliId,
    workspaceRoot: string,
    cols: number,
    rows: number,
    permissionMode: PermissionMode,
    reasoningEffort: ReasoningEffort,
    registry: ProcessRegistry,
    onDispose: (id: string) => void,
    hooks?: {
      onData?: (info: PtySessionInfo, raw: string) => void;
      onExit?: (info: PtySessionInfo, exitCode: number) => void;
      tunnelId?: string;
      tunnelName?: string;
      extraEnv?: Record<string, string>;
      onTunnelCleanup?: () => void;
    }
  ) {
    this.sessionId = sessionId;
    this.cli = cli;
    this.workspaceRoot = workspaceRoot;
    this.cols = cols;
    this.rows = rows;
    this.permissionMode = permissionMode;
    this.reasoningEffort = reasoningEffort;
    this.tunnelId = hooks?.tunnelId;
    this.tunnelName = hooks?.tunnelName;
    this.extraEnv = hooks?.extraEnv;
    this.onTunnelCleanup = hooks?.onTunnelCleanup;
    this.screen = new HeadlessScreenBuffer(cols, rows);
    this.registry = registry;
    this.onDispose = onDispose;
    this.onDataHook = hooks?.onData;
    this.onExitHook = hooks?.onExit;
    this.inputWriter = createPtyInputWriter(cli, (text) => {
      if (this.ptyProc && (this.state === 'running' || this.state === 'detached')) {
        this.ptyProc.write(text);
      }
    });
  }

  /** What is needed to find the chat log this terminal writes to. */
  origin(): { pid: number; startedAt: number; resumed?: string } {
    return { pid: this.ptyProc?.pid ?? 0, startedAt: Date.parse(this.startedAtIso), resumed: this.resumed };
  }

  private runTunnelCleanup(): void {
    if (this.tunnelCleaned) return;
    this.tunnelCleaned = true;
    try {
      this.onTunnelCleanup?.();
    } catch {
      // Ignore cleanup errors
    }
  }

  start(adapter: PtyCliAdapter, model?: string, resume?: ResumeTarget): void {
    const baseLaunch = adapter.buildPtyLaunchConfig({
      cwd: this.workspaceRoot,
      model,
      permissionMode: this.permissionMode,
      reasoningEffort: this.reasoningEffort,
      resume,
    });
    const launch = this.extraEnv
      ? { ...baseLaunch, env: { ...baseLaunch.env, ...this.extraEnv } }
      : baseLaunch;
    const proc = spawnWindowsPty(launch, this.cols, this.rows);
    this.ptyProc = proc;
    this.startedAtIso = new Date().toISOString();
    this.resumed = resume?.kind === 'id' ? resume.id : resume?.kind;
    this.state = 'running';
    void this.registry.register(this.sessionId, proc.pid);
    logger.info('PTY session started', { sessionId: this.sessionId, cli: this.cli, pid: proc.pid });

    let negotiating = process.platform === 'win32';
    proc.onData((raw) => {
      // Bundled ConPTY queries device attributes before the first browser attaches.
      if (negotiating && raw.includes('\x1b[c')) {
        negotiating = false;
        proc.write('\x1b[?1;2c');
        raw = raw.replace('\x1b[c', '');
      }
      if (!raw) return;
      const buf = Buffer.from(raw, 'utf8');
      this.screen.write(buf);
      this.onDataHook?.(this.info(), raw);

      if (this.attachingWs && this.attachingWs.readyState === WebSocket.OPEN) {
        this.attachBytes += buf.length;
        if (this.attachBytes > PROTOCOL_LIMITS.RING_BUFFER_MAX_BYTES) {
          // Reconnect from the headless screen instead of replaying a truncated stream.
          const slowSocket = this.attachingWs;
          this.detach(slowSocket);
          slowSocket.close(1013, 'REPLAY_BACKLOG');
          return;
        }
        this.attachLiveQueue.push(buf);
        if (this.attachBytes >= PROTOCOL_LIMITS.SERVER_HIGH_WATER_BYTES) this.syncPauseState();
        return;
      }

      if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
        this.activeWs.send(buf, { binary: true });
        if (!this.socketPaused && this.activeWs.bufferedAmount >= PROTOCOL_LIMITS.SERVER_HIGH_WATER_BYTES) {
          this.socketPaused = true;
          this.syncPauseState();
          this.startBufferPoll();
        }
      }
    });

    proc.onExit(({ exitCode, signal }) => {
      if (this.state === 'exited') return;
      this.clearTimers();
      this.runTunnelCleanup();
      this.state = 'exited';
      this.ptyProc = null;
      this.exitCode = exitCode;
      this.registry.unregister(this.sessionId);
      logger.info('PTY session exited', { sessionId: this.sessionId, exitCode });

      this.sendJson({ type: 'exit', exitCode, signal: signal ? String(signal) : null });
      this.sendJson({ type: 'status', state: 'exited' });
      this.onExitHook?.(this.info(), exitCode);

      void this.screen.snapshotAsync().then((snap) => {
        try {
          saveSessionTranscript({
            sessionId: this.sessionId,
            cli: this.cli,
            workspaceRoot: this.workspaceRoot,
            startedAt: this.startedAtIso,
            endedAt: new Date().toISOString(),
            exitCode,
            rawText: snap.toString('utf8'),
          });
        } catch {
          // Non-fatal
        }
      }).finally(this.finishExit);

      this.retentionTimer = setTimeout(() => {
        this.screen.dispose();
        this.onDispose(this.sessionId);
      }, 60_000);
    });
  }

  waitForFirstConnection(): void {
    this.graceTimer = setTimeout(() => this.kill(), 60_000);
  }

  abortStartup(): void {
    this.kill();
    this.registry.unregister(this.sessionId);
    this.screen.dispose();
  }

  isController(ws: WebSocket): boolean {
    return this.activeWs === ws && ws.readyState === WebSocket.OPEN && this.state === 'running';
  }

  async attach(ws: WebSocket): Promise<void> {
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }

    if (this.activeWs && this.activeWs !== ws && this.activeWs.readyState === WebSocket.OPEN) {
      this.sendJsonTo(this.activeWs, {
        type: 'error',
        code: 'TAKEN_OVER',
        message: 'Phiên đã được mở ở tab/kết nối khác.',
      });
      this.activeWs.close(WS_CLOSE_CODES.TAKEN_OVER, 'TAKEN_OVER');
    }
    if (this.attachingWs && this.attachingWs !== ws && this.attachingWs.readyState === WebSocket.OPEN) {
      this.sendJsonTo(this.attachingWs, {
        type: 'error',
        code: 'TAKEN_OVER',
        message: 'Phiên đã được mở ở tab/kết nối khác.',
      });
      this.attachingWs.close(WS_CLOSE_CODES.TAKEN_OVER, 'TAKEN_OVER');
    }

    this.activeWs = null;
    this.attachingWs = ws;
    this.attachBytes = 0;
    this.attachLiveQueue = [];
    this.clientPaused = false;
    this.socketPaused = false;
    this.syncPauseState();

    if (this.state === 'detached') {
      this.state = 'running';
    }

    const replay = await this.screen.snapshotAsync();
    if (this.attachingWs !== ws || ws.readyState !== WebSocket.OPEN) {
      if (this.attachingWs === ws) {
        this.detach(ws);
      }
      return;
    }

    this.sendJsonTo(ws, {
      type: 'ready',
      sessionId: this.sessionId,
      state: this.state,
      cols: this.cols,
      rows: this.rows,
      replayBytes: replay.length,
      windowsBuild: WINDOWS_BUILD,
    });

    if (replay.length > 0 && ws.readyState === WebSocket.OPEN) {
      ws.send(replay, { binary: true });
    }

    const queued = this.attachLiveQueue;
    this.attachBytes = 0;
    this.attachLiveQueue = [];
    this.attachingWs = null;
    this.activeWs = ws;

    for (const chunk of queued) {
      if (ws.readyState !== WebSocket.OPEN) break;
      ws.send(chunk, { binary: true });
    }

    if (
      this.activeWs === ws &&
      ws.readyState === WebSocket.OPEN &&
      !this.socketPaused &&
      ws.bufferedAmount >= PROTOCOL_LIMITS.SERVER_HIGH_WATER_BYTES
    ) {
      this.socketPaused = true;
      this.syncPauseState();
      this.startBufferPoll();
    }

    this.syncPauseState();
    if (this.state === 'exited') {
      this.sendJson({ type: 'exit', exitCode: this.exitCode });
    }
  }

  detach(ws: WebSocket): void {
    const wasAttaching = this.attachingWs === ws;
    const wasActive = this.activeWs === ws;
    if (!wasAttaching && !wasActive) return;

    if (wasAttaching) {
      this.attachBytes = 0;
      this.attachingWs = null;
      this.attachLiveQueue = [];
    }
    if (wasActive) {
      this.activeWs = null;
    }

    this.clientPaused = false;
    this.socketPaused = false;
    this.syncPauseState();
    this.stopBufferPoll();

    if (this.state === 'running') {
      this.state = 'detached';
      this.graceTimer = setTimeout(() => {
        logger.info('Grace period expired, killing detached PTY session', { sessionId: this.sessionId });
        this.kill();
      }, PROTOCOL_LIMITS.GRACE_PERIOD_MS);
    }
  }

  inputRevision = 0;

  visibleScreen(): string | null {
    return this.screen.visibleScreen();
  }

  recentText(maxRows: number): Promise<string> {
    return this.screen.recentText(maxRows);
  }

  get bracketedPaste(): boolean {
    return this.screen.bracketedPaste;
  }

  writeInput(buf: Buffer): boolean {
    if (!this.ptyProc || (this.state !== 'running' && this.state !== 'detached')) return false;
    if (!/^\x1b\[(?:[IO]|\d+;\d+R|\??[\d;]+c)$/.test(buf.toString())) this.inputRevision++;
    this.inputWriter.write(buf);
    return true;
  }

  resize(cols: number, rows: number): void {
    if (this.cols === cols && this.rows === rows) return;
    this.cols = cols;
    this.rows = rows;
    this.screen.resize(cols, rows);
    if (this.ptyProc && (this.state === 'running' || this.state === 'detached')) {
      try {
        this.ptyProc.resize(cols, rows);
      } catch {
        // Ignore if exited
      }
    }
  }

  setClientPaused(paused: boolean): void {
    this.clientPaused = paused;
    this.syncPauseState();
  }

  kill(): void {
    if (this.state === 'closing' || this.state === 'exited') return;
    this.state = 'closing';
    this.sendJson({ type: 'status', state: 'closing' });
    this.clearTimers();

    try {
      this.ptyProc?.kill();
    } catch (error) {
      logger.warn('PTY close failed', { sessionId: this.sessionId, error: String(error) });
    }
    this.runTunnelCleanup();
  }

  info(): PtySessionInfo {
    return {
      sessionId: this.sessionId,
      cli: this.cli,
      workspaceRoot: this.workspaceRoot,
      state: this.state,
      cols: this.cols,
      rows: this.rows,
      exitCode: this.exitCode,
      permissionMode: this.permissionMode,
      reasoningEffort: this.reasoningEffort,
      ...(this.tunnelId ? { tunnelId: this.tunnelId } : {}),
      ...(this.tunnelName ? { tunnelName: this.tunnelName } : {}),
    };
  }

  private syncPauseState(): void {
    if (!this.ptyProc || (this.state !== 'running' && this.state !== 'detached')) return;
    const shouldPause = this.clientPaused || this.socketPaused ||
      this.attachBytes >= PROTOCOL_LIMITS.SERVER_HIGH_WATER_BYTES;
    if (shouldPause && !this.ptyPaused) {
      this.ptyPaused = true;
      this.ptyProc.pause();
    } else if (!shouldPause && this.ptyPaused) {
      this.ptyPaused = false;
      this.ptyProc.resume();
    }
  }

  private startBufferPoll(): void {
    if (this.bufferPollTimer) return;
    this.bufferPollTimer = setInterval(() => {
      if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) {
        this.stopBufferPoll();
        this.socketPaused = false;
        this.syncPauseState();
        return;
      }
      if (this.activeWs.bufferedAmount <= PROTOCOL_LIMITS.SERVER_LOW_WATER_BYTES) {
        this.stopBufferPoll();
        this.socketPaused = false;
        this.syncPauseState();
      }
    }, 50);
  }

  private stopBufferPoll(): void {
    if (this.bufferPollTimer) {
      clearInterval(this.bufferPollTimer);
      this.bufferPollTimer = null;
    }
  }

  private clearTimers(): void {
    this.inputWriter.dispose();
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    if (this.retentionTimer) {
      clearTimeout(this.retentionTimer);
      this.retentionTimer = null;
    }
    this.stopBufferPoll();
  }

  private sendJson(msg: ServerMsg): void {
    if (this.activeWs) this.sendJsonTo(this.activeWs, msg);
  }

  private sendJsonTo(ws: WebSocket, msg: ServerMsg): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }
}

export class PtySessionManager {
  private readonly sessions = new Map<string, PtySession>();
  private readonly adapters = new Map<CliId, PtyCliAdapter>();
  private readonly registry: ProcessRegistry;
  private readonly dataListeners = new Set<(info: PtySessionInfo, raw: string) => void>();
  private readonly exitListeners = new Set<(info: PtySessionInfo, exitCode: number) => void>();

  constructor(registry: ProcessRegistry) {
    this.registry = registry;
  }

  onSessionData(listener: (info: PtySessionInfo, raw: string) => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  onSessionExit(listener: (info: PtySessionInfo, exitCode: number) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  registerAdapter(adapter: PtyCliAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  unregisterAdapter(cli: CliId): void {
    this.adapters.delete(cli);
  }

  getAdapter(cli: CliId): PtyCliAdapter | undefined {
    return this.adapters.get(cli);
  }

  listAdapters(): PtyCliAdapter[] {
    return Array.from(this.adapters.values());
  }

  listSessions(): PtySessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => s.info());
  }

  activeSessionCount(): number {
    return Array.from(this.sessions.values()).filter(
      (s) => s.state === 'starting' || s.state === 'running' || s.state === 'detached'
    ).length;
  }

  getSession(sessionId: string): PtySession | undefined {
    return this.sessions.get(sessionId);
  }

  createSession(
    cli: CliId,
    workspaceRoot: string,
    cols: number,
    rows: number,
    options?: {
      model?: string;
      permissionMode?: PermissionMode;
      reasoningEffort?: ReasoningEffort;
      resume?: ResumeTarget;
      waitForBrowser?: boolean;
      tunnelId?: string;
      tunnelName?: string;
      extraEnv?: Record<string, string>;
      onTunnelCleanup?: () => void;
    }
  ): PtySessionInfo {
    const adapter = this.adapters.get(cli);
    if (!adapter) {
      throw new Error(`UNKNOWN_CLI:${cli}`);
    }

    const sessionId = crypto.randomUUID();
    const session = new PtySession(
      sessionId,
      cli,
      workspaceRoot,
      cols,
      rows,
      options?.permissionMode ?? 'default',
      options?.reasoningEffort ?? 'default',
      this.registry,
      (id) => {
        this.sessions.delete(id);
      },
      {
        onData: (info, raw) => {
          for (const fn of this.dataListeners) fn(info, raw);
        },
        onExit: (info, code) => {
          for (const fn of this.exitListeners) fn(info, code);
        },
        tunnelId: options?.tunnelId,
        tunnelName: options?.tunnelName,
        extraEnv: options?.extraEnv,
        onTunnelCleanup: options?.onTunnelCleanup,
      }
    );
    this.sessions.set(sessionId, session);
    try {
      session.start(adapter, options?.model, options?.resume);
      if (options?.waitForBrowser) session.waitForFirstConnection();
      return session.info();
    } catch (err) {
      this.sessions.delete(sessionId);
      session.abortStartup();
      throw err;
    }
  }

  killSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.kill();
    return true;
  }

  async killAll(): Promise<void> {
    const sessions = Array.from(this.sessions.values());
    for (const session of sessions) session.kill();
    await Promise.all(sessions.map(session => session.exited));
  }
}
