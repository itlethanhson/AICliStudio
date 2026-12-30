import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { AgyAdapter } from './adapters/AgyAdapter.js';
import { ClaudeAdapter } from './adapters/ClaudeAdapter.js';
import { CodexAdapter } from './adapters/CodexAdapter.js';
import { CustomCliAdapter } from './adapters/CustomCliAdapter.js';
import { SHELL_LABELS, isShellCli } from '@aiclistudio/shared';
import { ShellAdapter } from './adapters/ShellAdapter.js';
import { loadConfig } from './config/config.js';
import { listCustomClis } from './services/customCliService.js';
import { createApiRouter } from './http/routes.js';
import { mountStaticClient } from './http/static.js';
import { logger } from './logger/logger.js';
import { ProcessRegistry } from './pty/processRegistry.js';
import { PtySessionManager } from './pty/PtySessionManager.js';
import { TelegramBridgeService } from './services/telegramBridgeService.js';
import { AuthService } from './security/auth.js';
import { openBrowser } from './utils/openBrowser.js';
import { WorkspaceGuard } from './security/workspaceGuard.js';
import { WsGateway } from './ws/WsGateway.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function startServer(): Promise<void> {
  const config = loadConfig();
  const registry = new ProcessRegistry();

  const lock = registry.acquireServerLock();
  if (!lock.ok) {
    console.error(`[AICliStudio] Another server instance is already running (PID ${lock.existingPid}).`);
    process.exit(1);
  }

  const swept = await registry.sweepOrphans();
  if (swept > 0) {
    console.log(`[AICliStudio] Swept ${swept} orphaned child process(es) from previous run.`);
  }

  const viteDev = process.argv.includes('--vite-dev');
  const auth = new AuthService(config.port, undefined, viteDev);
  const guard = new WorkspaceGuard(config.allowedRoots);
  const sessions = new PtySessionManager(registry);
  sessions.registerAdapter(new CodexAdapter(config));
  sessions.registerAdapter(new ClaudeAdapter(config));
  sessions.registerAdapter(new AgyAdapter(config));
  for (const id of Object.keys(SHELL_LABELS)) {
    if (isShellCli(id)) sessions.registerAdapter(new ShellAdapter(id));
  }
  for (const customDef of listCustomClis()) {
    if (customDef.enabled && !isShellCli(customDef.id)) {
      sessions.registerAdapter(new CustomCliAdapter(customDef, config));
    }
  }
  const telegramBridge = new TelegramBridgeService(sessions, undefined, guard);

  const app = express();
  const server = http.createServer(app);
  const wsGateway = new WsGateway(server, auth, sessions);

  let shuttingDown = false;
  const shutdown = (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down server', { reason });
    telegramBridge.dispose();
    const stopped = sessions.killAll();
    wsGateway.close();
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    const finish = () => {
      registry.releaseServerLock();
      process.exit(0);
    };
    void Promise.all([stopped, closed]).then(finish);
    setTimeout(finish, 5000).unref();
  };

  app.use('/api', createApiRouter({
    auth,
    guard,
    sessions,
    telegramBridge,
    onShutdownRequested: () => shutdown('API_SHUTDOWN'),
  }));

  const clientDistDir = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDistDir)) {
    mountStaticClient(app, clientDistDir, config.port, auth);
  }

  server.on('error', (err: NodeJS.ErrnoException) => {
    registry.releaseServerLock();
    if (err.code === 'EADDRINUSE') {
      console.error(`[AICliStudio] Port ${config.port} is already in use on ${config.host}.`);
    } else {
      console.error('[AICliStudio] Server error:', err.message);
    }
    process.exit(1);
  });

  server.listen(config.port, config.host, () => {
    const clientOrigin = viteDev ? 'http://127.0.0.1:5173' : `http://${config.host}:${config.port}`;
    const url = `${clientOrigin}/#token=${auth.sessionToken}`;
    console.log(`\n========================================`);
    console.log(`AICliStudio Server running!`);
    console.log(`Open URL: ${url}`);
    console.log(`========================================\n`);

    if (!viteDev && config.autoOpenBrowser && fs.existsSync(clientDistDir) && process.env.AICLI_NO_OPEN !== '1') {
      openBrowser(url);
    }
  });

  let promptingSigint = false;
  const handleSignal = (sig: string) => {
    if (sig === 'SIGINT' && sessions.activeSessionCount() > 0 && process.stdin.isTTY) {
      if (promptingSigint) {
        shutdown('DOUBLE_SIGINT');
        return;
      }
      promptingSigint = true;
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(`\n[AICliStudio] ${sessions.activeSessionCount()} active PTY session(s) running. Kill and exit? (y/N) `, (ans) => {
        rl.close();
        promptingSigint = false;
        if (ans.trim().toLowerCase() === 'y') {
          shutdown('SIGINT_CONFIRMED');
        }
      });
      return;
    }
    shutdown(sig);
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGBREAK', () => handleSignal('SIGBREAK'));
}

startServer().catch((err) => {
  console.error(err);
  process.exit(1);
});
