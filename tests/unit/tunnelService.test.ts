import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildProxyEnvVars,
  deleteTunnelProfile,
  getTunnelProfileSecret,
  listTunnelProfilesView,
  saveTunnelProfile,
  startHttpToSocks5Bridge,
} from '../../server/src/services/tunnelService.js';

describe('tunnelService', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('persists SSH and Proxy tunnel profiles with masked passwords and validates inputs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-tunnel-'));
    tempDirs.push(tmpDir);
    const file = path.join(tmpDir, 'tunnels.json');

    expect(() =>
      saveTunnelProfile({ name: 'Bad', kind: 'proxy', proxyUrl: 'ftp://127.0.0.1:21' }, file)
    ).toThrow(/INVALID_PROXY_PROTOCOL/);

    expect(() =>
      saveTunnelProfile({ name: 'BadSSH', kind: 'ssh', host: 'bad host', username: 'u' }, file)
    ).toThrow(/INVALID_SSH_HOST/);

    const sshSaved = saveTunnelProfile(
      {
        name: 'DevEco CN1',
        kind: 'ssh',
        host: 'cn1.vpnjantit.com',
        port: 22,
        username: 'jantit_user',
        password: 'supersecretpassword',
        enableJavaProxy: true,
        countryHint: 'cn',
      },
      file
    );

    expect(sshSaved.passwordConfigured).toBe(true);
    expect(sshSaved.passwordMasked).toBe('su****rd');
    expect(sshSaved.countryHint).toBe('CN');
    expect(getTunnelProfileSecret(sshSaved.id, file)?.password).toBe('supersecretpassword');

    // Partial update without password preserves existing password
    saveTunnelProfile(
      {
        id: sshSaved.id,
        name: 'DevEco CN1 Updated',
        kind: 'ssh',
        host: 'cn1.vpnjantit.com',
        port: 22,
        username: 'jantit_user',
      },
      file
    );
    expect(getTunnelProfileSecret(sshSaved.id, file)?.password).toBe('supersecretpassword');

    const view = listTunnelProfilesView(file);
    expect(view).toHaveLength(1);
    expect(view[0].name).toBe('DevEco CN1 Updated');
    expect(view[0].renewDays).toBe(7);
    expect(view[0].expiringStatus).toBe('ok');
    expect(view[0].remainingHours).toBeGreaterThan(160);
    expect(deleteTunnelProfile(sshSaved.id, file)).toBe(true);
    expect(listTunnelProfilesView(file)).toHaveLength(0);
  });

  it('builds proxy environment variables including JAVA_TOOL_OPTIONS', () => {
    const env = buildProxyEnvVars({
      httpProxyUrl: 'http://127.0.0.1:10809',
      socksProxyUrl: 'socks5h://127.0.0.1:10808',
      enableJavaProxy: true,
    });
    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:10809');
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:10809');
    expect(env.ALL_PROXY).toBe('socks5h://127.0.0.1:10808');
    expect(env.NO_PROXY).toBe('127.0.0.1,localhost');
    expect(env.JAVA_TOOL_OPTIONS).toContain('-Dhttps.proxyHost=127.0.0.1');
    expect(env.JAVA_TOOL_OPTIONS).toContain('-Dhttps.proxyPort=10809');
  });

  it('bridges HTTP CONNECT requests over a SOCKS5 server', async () => {
    // Spin up a minimal mock SOCKS5 server
    const mockSocks = net.createServer((sock) => {
      let step = 0;
      sock.on('data', (chunk) => {
        if (step === 0) {
          step = 1;
          sock.write(Buffer.from([0x05, 0x00]));
        } else if (step === 1) {
          step = 2;
          // Reply success: VER=5, REP=0, RSV=0, ATYP=1, 127.0.0.1:0
          sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
        } else {
          sock.write(Buffer.from('PONG:' + chunk.toString('utf8')));
        }
      });
    });

    await new Promise<void>((resolve) => mockSocks.listen(0, '127.0.0.1', resolve));
    const socksPort = (mockSocks.address() as net.AddressInfo).port;
    const bridge = await startHttpToSocks5Bridge('127.0.0.1', socksPort);

    try {
      const result = await new Promise<string>((resolve, reject) => {
        const client = net.connect({ host: '127.0.0.1', port: bridge.port });
        let data = '';
        let established = false;
        client.on('connect', () => {
          client.write('CONNECT example.cn:443 HTTP/1.1\r\nHost: example.cn:443\r\n\r\n');
        });
        client.on('data', (c) => {
          data += c.toString('utf8');
          if (!established && data.includes('200 Connection Established\r\n')) {
            established = true;
            data = '';
            client.write('HELLO');
          } else if (established && data.includes('PONG:HELLO')) {
            client.end();
            resolve(data);
          }
        });
        client.on('error', reject);
      });
      expect(result).toBe('PONG:HELLO');
    } finally {
      bridge.close();
      await new Promise<void>((resolve) => mockSocks.close(() => resolve()));
    }
  });
});
