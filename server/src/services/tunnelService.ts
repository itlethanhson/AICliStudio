import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { APP_DATA_DIR } from '../config/config.js';

export const TUNNELS_FILE = path.join(APP_DATA_DIR, 'tunnels.json');

export type TunnelKind = 'ssh' | 'proxy';

export interface TunnelProfileRecord {
  id: string;
  name: string;
  kind: TunnelKind;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  proxyUrl?: string;
  enableJavaProxy?: boolean;
  countryHint?: string;
  renewDays?: number;
  renewUrl?: string;
  updatedAt?: string;
  expiresAt?: string;
}

export type TunnelExpiringStatus = 'none' | 'ok' | 'soon' | 'expired';

export interface TunnelProfileView {
  id: string;
  name: string;
  kind: TunnelKind;
  host: string;
  port: number;
  username: string;
  passwordConfigured: boolean;
  passwordMasked: string;
  proxyUrl: string;
  enableJavaProxy: boolean;
  countryHint: string;
  renewDays: number;
  renewUrl: string;
  updatedAt: string;
  expiresAt: string;
  remainingHours: number | null;
  expiringStatus: TunnelExpiringStatus;
}

export interface TunnelTestResult {
  ok: boolean;
  latencyMs: number;
  ip?: string;
  countryCode?: string;
  country?: string;
  city?: string;
  error?: string;
}

export interface ActiveSessionTunnel {
  tunnelId: string;
  tunnelName: string;
  env: Record<string, string>;
  cleanup: () => void;
}

function maskSecret(val?: string): string {
  const clean = (val || '').trim();
  if (!clean) return '';
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 2)}****${clean.slice(-2)}`;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadRawTunnels(filePath = TUNNELS_FILE): TunnelProfileRecord[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { tunnels?: TunnelProfileRecord[] };
    return Array.isArray(parsed?.tunnels) ? parsed.tunnels : [];
  } catch {
    return [];
  }
}

export function listTunnelProfilesView(filePath = TUNNELS_FILE): TunnelProfileView[] {
  const nowMs = Date.now();
  return loadRawTunnels(filePath).map((t) => {
    const renewDays = typeof t.renewDays === 'number' && t.renewDays >= 0 ? t.renewDays : 0;
    const expiresAt = renewDays > 0 ? (t.expiresAt || '') : '';
    let remainingHours: number | null = null;
    let expiringStatus: TunnelExpiringStatus = 'none';
    if (renewDays > 0 && expiresAt) {
      const expMs = Date.parse(expiresAt);
      if (Number.isFinite(expMs)) {
        remainingHours = Math.round(((expMs - nowMs) / 3_600_000) * 10) / 10;
        if (remainingHours <= 0) expiringStatus = 'expired';
        else if (remainingHours <= 24) expiringStatus = 'soon';
        else expiringStatus = 'ok';
      }
    }
    return {
      id: t.id,
      name: t.name,
      kind: t.kind,
      host: t.host || '',
      port: t.port || 22,
      username: t.username || '',
      passwordConfigured: Boolean(t.password),
      passwordMasked: maskSecret(t.password),
      proxyUrl: t.proxyUrl || '',
      enableJavaProxy: t.enableJavaProxy !== false,
      countryHint: t.countryHint || 'CN',
      renewDays,
      renewUrl: t.renewUrl || '',
      updatedAt: t.updatedAt || '',
      expiresAt,
      remainingHours,
      expiringStatus,
    };
  });
}

export function getTunnelProfileSecret(id: string, filePath = TUNNELS_FILE): TunnelProfileRecord | null {
  return loadRawTunnels(filePath).find((t) => t.id === id) ?? null;
}

export function saveTunnelProfile(
  input: {
    id?: string;
    name: string;
    kind: TunnelKind;
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    proxyUrl?: string;
    enableJavaProxy?: boolean;
    countryHint?: string;
    renewDays?: number;
    renewUrl?: string;
    resetExpiry?: boolean;
  },
  filePath = TUNNELS_FILE
): TunnelProfileView {
  const name = (input.name || '').trim().slice(0, 64);
  if (!name) throw new Error('MISSING_TUNNEL_NAME: Cần nhập tên đường hầm.');
  const kind: TunnelKind = input.kind === 'proxy' ? 'proxy' : 'ssh';

  const existing = loadRawTunnels(filePath);
  const id = (input.id?.trim() || `tun_${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '');
  const prev = existing.find((t) => t.id === id);

  const renewDays =
    typeof input.renewDays === 'number' && Number.isFinite(input.renewDays) && input.renewDays >= 0
      ? Math.min(365, Math.floor(input.renewDays))
      : prev?.renewDays ?? (kind === 'ssh' ? 7 : 0);

  let renewUrl = typeof input.renewUrl === 'string' ? input.renewUrl.trim().slice(0, 320) : prev?.renewUrl ?? '';
  if (renewUrl && !/^https?:\/\//i.test(renewUrl)) {
    throw new Error('INVALID_RENEW_URL: Link gia hạn phải bắt đầu bằng http:// hoặc https://');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let record: TunnelProfileRecord;
  if (kind === 'ssh') {
    const host = (input.host || '').trim().slice(0, 255);
    const username = (input.username || '').trim().slice(0, 128);
    const port = Number.isInteger(input.port) && input.port! > 0 && input.port! <= 65535 ? input.port! : 22;
    if (!host || /\s/.test(host)) throw new Error('INVALID_SSH_HOST: Host SSH không hợp lệ.');
    if (!username || /\s/.test(username)) throw new Error('INVALID_SSH_USER: Username SSH không hợp lệ.');
    const hasNewPass = typeof input.password === 'string' && input.password.length > 0 && !input.password.includes('****');
    const password = hasNewPass ? input.password : prev?.password ?? '';
    const credChanged = !prev || prev.host !== host || prev.username !== username || hasNewPass || Boolean(input.resetExpiry);
    const updatedAt = credChanged ? nowIso : prev?.updatedAt || nowIso;
    const baseMs = Date.parse(updatedAt) || nowMs;
    const expiresAt = renewDays > 0 ? new Date(baseMs + renewDays * 86_400_000).toISOString() : '';

    record = {
      id,
      name,
      kind: 'ssh',
      host,
      port,
      username,
      password,
      enableJavaProxy: input.enableJavaProxy !== false,
      countryHint: (input.countryHint || 'CN').trim().toUpperCase().slice(0, 8),
      renewDays,
      renewUrl,
      updatedAt,
      expiresAt,
    };
  } else {
    const proxyUrl = (input.proxyUrl || '').trim().slice(0, 320);
    let parsed: URL;
    try {
      parsed = new URL(proxyUrl);
    } catch {
      throw new Error('INVALID_PROXY_URL: URL Proxy phải có dạng http://127.0.0.1:10809 hoặc socks5://127.0.0.1:10808');
    }
    if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol)) {
      throw new Error('INVALID_PROXY_PROTOCOL: Chỉ hỗ trợ http://, https://, socks5:// hoặc socks5h://');
    }
    const changed = !prev || prev.proxyUrl !== proxyUrl || Boolean(input.resetExpiry);
    const updatedAt = changed ? nowIso : prev?.updatedAt || nowIso;
    const baseMs = Date.parse(updatedAt) || nowMs;
    const expiresAt = renewDays > 0 ? new Date(baseMs + renewDays * 86_400_000).toISOString() : '';

    record = {
      id,
      name,
      kind: 'proxy',
      proxyUrl,
      enableJavaProxy: input.enableJavaProxy !== false,
      countryHint: (input.countryHint || 'CN').trim().toUpperCase().slice(0, 8),
      renewDays,
      renewUrl,
      updatedAt,
      expiresAt,
    };
  }

  const next = [...existing.filter((t) => t.id !== id), record];
  atomicWriteJson(filePath, { version: 1, tunnels: next });
  return listTunnelProfilesView(filePath).find((t) => t.id === id)!;
}

export function deleteTunnelProfile(id: string, filePath = TUNNELS_FILE): boolean {
  const existing = loadRawTunnels(filePath);
  const next = existing.filter((t) => t.id !== id);
  if (next.length === existing.length) return false;
  atomicWriteJson(filePath, { version: 1, tunnels: next });
  return true;
}

function getFreeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err || !port) reject(err || new Error('PORT_ALLOC_FAILED'));
        else resolve(port);
      });
    });
  });
}

function openSocks5Connection(
  socksHost: string,
  socksPort: number,
  targetHost: string,
  targetPort: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: socksHost, port: socksPort });
    let stage: 'greeting' | 'connect' | 'done' = 'greeting';
    let buf = Buffer.alloc(0);

    const fail = (err: Error) => {
      socket.destroy();
      reject(err);
    };

    socket.setTimeout(15_000, () => fail(new Error('SOCKS5_TIMEOUT')));
    socket.on('error', fail);

    socket.on('connect', () => {
      // SOCKS5 no-auth greeting
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting') {
        if (buf.length < 2) return;
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          fail(new Error(`SOCKS5_AUTH_UNSUPPORTED:${buf[1]}`));
          return;
        }
        buf = buf.subarray(2);
        stage = 'connect';
        const hostBuf = Buffer.from(targetHost, 'utf8');
        if (hostBuf.length > 255) {
          fail(new Error('TARGET_HOST_TOO_LONG'));
          return;
        }
        const req = Buffer.alloc(4 + 1 + hostBuf.length + 2);
        req[0] = 0x05; // VER
        req[1] = 0x01; // CMD CONNECT
        req[2] = 0x00; // RSV
        req[3] = 0x03; // ATYP DOMAINNAME (remote DNS resolution)
        req[4] = hostBuf.length;
        hostBuf.copy(req, 5);
        req.writeUInt16BE(targetPort, 5 + hostBuf.length);
        socket.write(req);
      }

      if (stage === 'connect') {
        if (buf.length < 4) return;
        const atyp = buf[3];
        let expectedLen = 4;
        if (atyp === 0x01) expectedLen = 4 + 4 + 2;
        else if (atyp === 0x04) expectedLen = 4 + 16 + 2;
        else if (atyp === 0x03) {
          if (buf.length < 5) return;
          expectedLen = 4 + 1 + buf[4] + 2;
        }
        if (buf.length < expectedLen) return;

        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          fail(new Error(`SOCKS5_CONNECT_FAILED:${buf[1]}`));
          return;
        }
        const leftover = buf.subarray(expectedLen);
        stage = 'done';
        socket.removeAllListeners('data');
        socket.removeAllListeners('error');
        socket.setTimeout(0);
        if (leftover.length > 0) socket.unshift(leftover);
        resolve(socket);
      }
    });
  });
}

export function startHttpToSocks5Bridge(
  socksHost: string,
  socksPort: number
): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<net.Socket>();
    const server = http.createServer((req, res) => {
      try {
        const rawUrl = req.url || '';
        const parsed = new URL(rawUrl.startsWith('http') ? rawUrl : `http://${req.headers.host || 'localhost'}${rawUrl}`);
        const targetHost = parsed.hostname;
        const targetPort = Number(parsed.port || 80);

        void openSocks5Connection(socksHost, socksPort, targetHost, targetPort)
          .then((remote) => {
            sockets.add(remote);
            remote.on('close', () => sockets.delete(remote));
            const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
            const headerLines: string[] = [`${req.method || 'GET'} ${reqPath} HTTP/1.1`];
            for (const [k, v] of Object.entries(req.headers)) {
              if (!v || k.toLowerCase() === 'proxy-connection' || k.toLowerCase() === 'connection') continue;
              headerLines.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
            }
            if (!req.headers.host) headerLines.push(`Host: ${parsed.host}`);
            headerLines.push('Connection: close', '', '');
            remote.write(headerLines.join('\r\n'));
            req.pipe(remote);
            remote.on('data', (chunk) => {
              // Pipe raw HTTP response bytes directly to client socket if available
              if (res.socket && !res.socket.destroyed) {
                res.socket.write(chunk);
              }
            });
            remote.on('end', () => {
              if (res.socket && !res.socket.destroyed) res.socket.end();
            });
            remote.on('error', () => {
              if (!res.headersSent) res.writeHead(502);
              res.end('Bad Gateway');
            });
          })
          .catch(() => {
            if (!res.headersSent) res.writeHead(502);
            res.end('SOCKS5 Bridge Error');
          });
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
      }
    });

    server.on('connect', (req, clientSocket, head) => {
      sockets.add(clientSocket as net.Socket);
      clientSocket.on('close', () => sockets.delete(clientSocket as net.Socket));

      const rawTarget = req.url || '';
      const lastColon = rawTarget.lastIndexOf(':');
      const targetHost = (lastColon > 0 ? rawTarget.slice(0, lastColon) : rawTarget).replace(/^\[|\]$/g, '');
      const targetPort = lastColon > 0 ? Number(rawTarget.slice(lastColon + 1)) || 443 : 443;

      void openSocks5Connection(socksHost, socksPort, targetHost, targetPort)
        .then((remote) => {
          sockets.add(remote);
          remote.on('close', () => sockets.delete(remote));
          clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-agent: AICliStudio-Tunnel\r\n\r\n');
          if (head.length > 0) remote.write(head);
          remote.pipe(clientSocket);
          clientSocket.pipe(remote);
          remote.on('error', () => clientSocket.destroy());
          clientSocket.on('error', () => remote.destroy());
        })
        .catch(() => {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          clientSocket.destroy();
        });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        port,
        close: () => {
          for (const s of sockets) {
            try {
              s.destroy();
            } catch {
              // ignore
            }
          }
          sockets.clear();
          try {
            server.close();
          } catch {
            // ignore
          }
        },
      });
    });
  });
}

function resolveSshBinary(): string {
  if (process.platform === 'win32') {
    const sysSsh = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
    if (fs.existsSync(sysSsh)) return sysSsh;
  }
  return 'ssh';
}

function waitForLocalPortReady(
  port: number,
  proc: ChildProcess,
  getStderr: () => string,
  timeoutMs = 12_000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let settled = false;

    const onExit = (code: number | null) => {
      if (settled) return;
      settled = true;
      const errText = getStderr().trim();
      reject(new Error(errText || `SSH exited early with code ${code ?? 'null'}`));
    };
    proc.once('exit', onExit);

    const probe = () => {
      if (settled) return;
      const sock = net.connect({ host: '127.0.0.1', port });
      sock.once('connect', () => {
        sock.destroy();
        if (settled) return;
        settled = true;
        proc.off('exit', onExit);
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (settled) return;
        if (Date.now() >= deadline) {
          settled = true;
          proc.off('exit', onExit);
          reject(new Error(getStderr().trim() || 'SSH_TUNNEL_TIMEOUT: Không kết nối được tới máy chủ SSH.'));
          return;
        }
        setTimeout(probe, 180);
      });
    };

    setTimeout(probe, 200);
  });
}

export function buildProxyEnvVars(options: {
  httpProxyUrl?: string;
  socksProxyUrl?: string;
  enableJavaProxy?: boolean;
}): Record<string, string> {
  const env: Record<string, string> = {
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  const primaryHttp = options.httpProxyUrl?.trim();
  const primarySocks = options.socksProxyUrl?.trim();
  if (primaryHttp) {
    env.HTTP_PROXY = primaryHttp;
    env.HTTPS_PROXY = primaryHttp;
    env.http_proxy = primaryHttp;
    env.https_proxy = primaryHttp;
    env.npm_config_proxy = primaryHttp;
    env.npm_config_https_proxy = primaryHttp;
    if (options.enableJavaProxy !== false) {
      try {
        const u = new URL(primaryHttp);
        const p = u.port || (u.protocol === 'https:' ? '443' : '80');
        env.JAVA_TOOL_OPTIONS = `-Dhttp.proxyHost=${u.hostname} -Dhttp.proxyPort=${p} -Dhttps.proxyHost=${u.hostname} -Dhttps.proxyPort=${p}`;
      } catch {
        // ignore invalid URL
      }
    }
  }
  const allProxy = primarySocks || primaryHttp;
  if (allProxy) {
    env.ALL_PROXY = allProxy;
    env.all_proxy = allProxy;
  }
  return env;
}

export async function startSessionTunnel(
  tunnelId: string,
  filePath = TUNNELS_FILE
): Promise<ActiveSessionTunnel> {
  const profile = getTunnelProfileSecret(tunnelId, filePath);
  if (!profile) {
    throw new Error(`TUNNEL_NOT_FOUND:${tunnelId}`);
  }

  if (profile.kind === 'proxy') {
    const raw = (profile.proxyUrl || '').trim();
    const parsed = new URL(raw);
    if (parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:') {
      const bridge = await startHttpToSocks5Bridge(parsed.hostname, Number(parsed.port || 1080));
      const httpUrl = `http://127.0.0.1:${bridge.port}`;
      return {
        tunnelId: profile.id,
        tunnelName: profile.name,
        env: buildProxyEnvVars({
          httpProxyUrl: httpUrl,
          socksProxyUrl: raw,
          enableJavaProxy: profile.enableJavaProxy,
        }),
        cleanup: () => bridge.close(),
      };
    }
    return {
      tunnelId: profile.id,
      tunnelName: profile.name,
      env: buildProxyEnvVars({
        httpProxyUrl: raw,
        enableJavaProxy: profile.enableJavaProxy,
      }),
      cleanup: () => {},
    };
  }

  // SSH Dynamic Tunnel (-D) + Node HTTP->SOCKS5 Bridge
  const socksPort = await getFreeLocalPort();
  const sshBin = resolveSshBinary();
  const host = profile.host!;
  const port = profile.port || 22;
  const username = profile.username!;
  const password = profile.password || '';

  let askpassFile: string | null = null;
  const childEnv: Record<string, string> = { ...process.env } as Record<string, string>;
  if (password) {
    const helperId = crypto.randomBytes(6).toString('hex');
    if (process.platform === 'win32') {
      askpassFile = path.join(os.tmpdir(), `aicli-askpass-${helperId}.cmd`);
      const nodeExe = process.execPath.replace(/"/g, '');
      fs.writeFileSync(
        askpassFile,
        `@echo off\r\n"${nodeExe}" -e "process.stdout.write(process.env.AICLI_SSH_PASS||'')"\r\n`,
        'utf8'
      );
    } else {
      askpassFile = path.join(os.tmpdir(), `aicli-askpass-${helperId}.sh`);
      fs.writeFileSync(askpassFile, '#!/bin/sh\nprintf "%s" "$AICLI_SSH_PASS"\n', { mode: 0o700 });
    }
    childEnv.AICLI_SSH_PASS = password;
    childEnv.SSH_ASKPASS = askpassFile;
    childEnv.SSH_ASKPASS_REQUIRE = 'force';
    childEnv.DISPLAY = 'dummy:0';
  }

  const args = [
    '-N',
    '-D',
    `127.0.0.1:${socksPort}`,
    '-p',
    String(port),
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=3',
    ...(password ? ['-o', 'NumberOfPasswordPrompts=1'] : ['-o', 'BatchMode=yes']),
    `${username}@${host}`,
  ];

  const proc = spawn(sshBin, args, {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderrBuf = '';
  proc.stderr?.on('data', (chunk: Buffer) => {
    stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-2000);
  });

  const removeAskpass = () => {
    if (askpassFile) {
      try {
        fs.rmSync(askpassFile, { force: true });
      } catch {
        // ignore
      }
      askpassFile = null;
    }
  };

  try {
    await waitForLocalPortReady(socksPort, proc, () => stderrBuf, 14_000);
    const bridge = await startHttpToSocks5Bridge('127.0.0.1', socksPort);
    const httpUrl = `http://127.0.0.1:${bridge.port}`;
    const socksUrl = `socks5h://127.0.0.1:${socksPort}`;
    return {
      tunnelId: profile.id,
      tunnelName: profile.name,
      env: buildProxyEnvVars({
        httpProxyUrl: httpUrl,
        socksProxyUrl: socksUrl,
        enableJavaProxy: profile.enableJavaProxy,
      }),
      cleanup: () => {
        bridge.close();
        removeAskpass();
        try {
          if (!proc.killed) proc.kill();
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    removeAskpass();
    try {
      if (!proc.killed) proc.kill();
    } catch {
      // ignore
    }
    throw err;
  }
}

export async function testTunnelProfile(id: string, filePath = TUNNELS_FILE): Promise<TunnelTestResult> {
  const t0 = performance.now();
  let active: ActiveSessionTunnel | null = null;
  try {
    active = await startSessionTunnel(id, filePath);
    const httpProxy = active.env.HTTP_PROXY;
    if (!httpProxy) {
      return { ok: false, latencyMs: Math.round(performance.now() - t0), error: 'NO_HTTP_PROXY_ENDPOINT' };
    }
    const proxyUrl = new URL(httpProxy);
    const geo = await new Promise<{ query?: string; countryCode?: string; country?: string; city?: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host: proxyUrl.hostname,
            port: Number(proxyUrl.port || 80),
            method: 'GET',
            path: 'http://ip-api.com/json/?fields=status,message,country,countryCode,city,query',
            headers: {
              Host: 'ip-api.com',
              Accept: 'application/json',
            },
            timeout: 12_000,
          },
          (res) => {
            let raw = '';
            res.on('data', (c) => {
              raw += String(c);
            });
            res.on('end', () => {
              try {
                const parsed = JSON.parse(raw) as {
                  status?: string;
                  message?: string;
                  query?: string;
                  countryCode?: string;
                  country?: string;
                  city?: string;
                };
                if (parsed.status === 'fail') {
                  reject(new Error(parsed.message || 'GEO_LOOKUP_FAILED'));
                  return;
                }
                resolve(parsed);
              } catch {
                reject(new Error(`INVALID_GEO_RESPONSE: ${raw.slice(0, 120)}`));
              }
            });
          }
        );
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('TEST_IP_TIMEOUT'));
        });
        req.on('error', reject);
        req.end();
      }
    );

    return {
      ok: true,
      latencyMs: Math.round(performance.now() - t0),
      ip: geo.query,
      countryCode: geo.countryCode,
      country: geo.country,
      city: geo.city,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    active?.cleanup();
  }
}
