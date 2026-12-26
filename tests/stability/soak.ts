/**
 * Stability measurements for PLAN §12.12, run against the production build with the fake CLI.
 *
 *   npx tsx tests/stability/soak.ts soak  [minutes=15] [out.json]
 *   npx tsx tests/stability/soak.ts cycle [cycles=50]  [out.json]
 *
 * soak:  4 PTYs stream output the whole time. Every 10 s each PTY gets Ctrl+C and the time until
 *        "^C [stopped]" comes back over the WebSocket is recorded. Each minute the script records
 *        server RSS and CPU, fake CLI PIDs and RSS, established TCP connections, and the replay size
 *        of one PTY (rotating) by reattaching it.
 * cycle: opens a session, sends one prompt, closes it, and repeats. Resources are compared with the
 *        baseline every 10 cycles, 5 s after the last one and again once the 60 s retention has passed.
 *
 * FAKE_CLI_STREAM_LPS sets the soak stream rate per PTY (default 20 lines per second).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { startStudio, FAKE_CLI_ID, type Studio } from '../e2e/fixtures/studio.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const decoder = new TextDecoder();

interface Conn {
  ws: WebSocket;
  text: string;
  replayBytes: number;
  closed: boolean;
}

async function connect(studio: Studio, sessionId: string): Promise<Conn> {
  const { ticket } = await studio.api<{ ticket: string }>('POST', '/ws-ticket', { sessionId });
  const url = `${studio.baseUrl.replace('http', 'ws')}/ws?sessionId=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(ticket)}`;
  // Node's WebSocket (undici) accepts headers; the server requires a same-origin Origin.
  const ws = new WebSocket(url, { headers: { Origin: studio.baseUrl } } as unknown as string[]);
  ws.binaryType = 'arraybuffer';
  const conn: Conn = { ws, text: '', replayBytes: -1, closed: false };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ready timeout')), 15_000);
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const msg = JSON.parse(ev.data) as { type: string; replayBytes?: number };
        if (msg.type === 'ready') { conn.replayBytes = msg.replayBytes ?? 0; clearTimeout(timer); resolve(); }
        return;
      }
      conn.text = (conn.text + decoder.decode(ev.data as ArrayBuffer, { stream: true })).slice(-8000);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('ws error')); };
    ws.onclose = () => { conn.closed = true; };
  });
  return conn;
}

function send(conn: Conn, s: string) {
  conn.ws.send(new TextEncoder().encode(s));
}

async function waitFor(conn: Conn, needle: string, timeoutMs = 10_000): Promise<number> {
  const t0 = performance.now();
  while (!conn.text.includes(needle)) {
    if (performance.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${JSON.stringify(needle)}`);
    await sleep(2);
  }
  return performance.now() - t0;
}

async function typeLine(conn: Conn, line: string) {
  for (const ch of line) { send(conn, ch); await sleep(5); }
  send(conn, '\r');
}

interface ProcSample { Id: number; WorkingSet64: number; Cpu: number }

/**
 * Samples the given PIDs. Fake CLI PIDs are confirmed by command line: Windows reuses PIDs,
 * so a bare PID that is still alive may belong to an unrelated process.
 */
function sampleProcesses(pids: number[], port: number): { procs: ProcSample[]; fakeIds: number[]; tcp: number } {
  const ids = pids.filter((p) => p > 0).join(',') || '0';
  const script = `$p=@(Get-Process -Id ${ids} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,@{n='Cpu';e={$_.TotalProcessorTime.TotalSeconds}});`
    + `$t=@(Get-NetTCPConnection -LocalPort ${port} -State Established -ErrorAction SilentlyContinue).Count;`
    + `$ids=@(${ids});$f=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $ids -contains $_.ProcessId -and $_.CommandLine -like '*fake-cli.mjs*' } | ForEach-Object { $_.ProcessId });`
    + `ConvertTo-Json -Compress -Depth 3 @{procs=$p;fake=$f;tcp=$t}`;
  const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-Command', script], {
    windowsHide: true, encoding: 'utf8',
  });
  const parsed = JSON.parse(r.stdout.trim()) as { procs: ProcSample[] | ProcSample | null; fake: number[] | number | null; tcp: number };
  const list = <T,>(v: T[] | T | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const fakeIds = list(parsed.fake);
  // Keep the server plus confirmed fake CLIs only.
  const procs = list(parsed.procs).filter((p) => p.Id === pids[0] || fakeIds.includes(p.Id));
  return { procs, fakeIds, tcp: parsed.tcp };
}

function percentile(values: number[], p: number) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

// FAKE_CLI_STREAM_LPS sets the /stream rate (lines per second per PTY, default 20).
const studioOptions = process.env.FAKE_CLI_STREAM_LPS
  ? { fakeCliEnv: { FAKE_CLI_STREAM_LPS: process.env.FAKE_CLI_STREAM_LPS } }
  : {};

const MB = 1024 * 1024;
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

async function createSession(studio: Studio, workspacePath: string): Promise<string> {
  const { session } = await studio.api<{ session: { sessionId: string } }>('POST', '/sessions', {
    cli: FAKE_CLI_ID, workspacePath, cols: 120, rows: 30,
  });
  return session.sessionId;
}

async function soak(minutes: number) {
  const studio = await startStudio(studioOptions);
  const port = Number(new URL(studio.baseUrl).port);
  const result: Record<string, unknown> = { mode: 'soak', minutes, startedAt: new Date().toISOString() };
  try {
    const ids: string[] = [];
    const conns: Conn[] = [];
    for (let i = 0; i < 4; i++) {
      const id = await createSession(studio, i % 2 ? studio.workspaces.b : studio.workspaces.a);
      ids.push(id);
      const c = await connect(studio, id);
      conns.push(c);
      await waitFor(c, '? for shortcuts');
      await typeLine(c, '/stream');
    }
    const fakePids = studio.readLog().filter((e) => e.event === 'start').map((e) => e.pid);
    const latencies: number[][] = [];
    const errors: string[] = [];
    const busy = [false, false, false, false];
    let minute = 0;
    let stop = false;

    // Ctrl+C loop per PTY, staggered by 2.5 s.
    const loops = conns.map(async (_, i) => {
      await sleep(i * 2500);
      while (!stop) {
        await sleep(10_000);
        if (stop) break;
        busy[i] = true;
        const c = conns[i];
        try {
          c.text = '';
          const t0 = performance.now();
          send(c, '\x03');
          await waitFor(c, '^C [stopped]', 5000);
          (latencies[minute] ??= []).push(performance.now() - t0);
          await waitFor(c, '? for shortcuts', 5000);
          await typeLine(c, '/stream');
        } catch (err) {
          errors.push(`min ${minute} pty ${i}: ${(err as Error).message}`);
        }
        busy[i] = false;
      }
    });

    const samples: Record<string, unknown>[] = [];
    let lastCpu = sampleProcesses([studio.pid], port).procs[0]?.Cpu ?? 0;
    let lastT = performance.now();
    for (minute = 1; minute <= minutes; minute++) {
      await sleep(60_000);
      // Reattach one PTY per minute to read its replay size.
      const k = (minute - 1) % 4;
      while (busy[k]) await sleep(20);
      busy[k] = true;
      let replayBytes = -1;
      try {
        conns[k].ws.close();
        await sleep(200);
        conns[k] = await connect(studio, ids[k]);
        replayBytes = conns[k].replayBytes;
      } catch (err) {
        errors.push(`min ${minute} reattach ${k}: ${(err as Error).message}`);
      }
      busy[k] = false;

      const { procs, tcp } = sampleProcesses([studio.pid, ...fakePids], port);
      const server = procs.find((p) => p.Id === studio.pid);
      const now = performance.now();
      const cpu = server ? ((server.Cpu - lastCpu) / ((now - lastT) / 1000)) * 100 : NaN;
      lastCpu = server?.Cpu ?? lastCpu;
      lastT = now;
      const { sessions } = await studio.api<{ sessions: { state: string }[] }>('GET', '/sessions');
      const lat = latencies[minute] ?? [];
      const sample = {
        minute,
        serverRssMb: server ? round(server.WorkingSet64 / MB) : null,
        serverCpuPct: round(cpu),
        fakeAlive: procs.filter((p) => p.Id !== studio.pid).length,
        fakeRssMb: round(procs.filter((p) => p.Id !== studio.pid).reduce((s, p) => s + p.WorkingSet64, 0) / MB),
        tcpEstablished: tcp,
        sessionsRunning: sessions.filter((s) => s.state === 'running').length,
        reattachedPty: k,
        replayKb: round(replayBytes / 1024),
        ctrlC: { n: lat.length, p50: round(percentile(lat, 50)), p95: round(percentile(lat, 95)), max: round(Math.max(...lat)) },
      };
      samples.push(sample);
      console.log(JSON.stringify(sample));
    }
    stop = true;
    await Promise.all(loops);
    const all = latencies.flat();
    const rss = (m: number) => (samples[m - 1]?.serverRssMb as number) ?? NaN;
    Object.assign(result, {
      samples,
      errors,
      ctrlC: { n: all.length, p50: round(percentile(all, 50)), p95: round(percentile(all, 95)), max: round(Math.max(...all)) },
      rssRatioLastVsMinute2: round(rss(minutes) / rss(2), 3),
    });
    for (const c of conns) c.ws.close();
  } finally {
    await studio.stop();
  }
  return result;
}

async function cycle(cycles: number) {
  const studio = await startStudio(studioOptions);
  const port = Number(new URL(studio.baseUrl).port);
  const result: Record<string, unknown> = { mode: 'cycle', cycles, startedAt: new Date().toISOString() };
  const errors: string[] = [];
  const snapshot = async (label: string) => {
    await sleep(1500);
    const pids = studio.readLog().filter((e) => e.event === 'start').map((e) => e.pid);
    const { procs, tcp } = sampleProcesses([studio.pid, ...pids], port);
    const { sessions } = await studio.api<{ sessions: { state: string }[] }>('GET', '/sessions');
    const server = procs.find((p) => p.Id === studio.pid);
    const s = {
      label,
      serverRssMb: server ? round(server.WorkingSet64 / MB) : null,
      fakeAlive: procs.filter((p) => p.Id !== studio.pid).length,
      sessionsListed: sessions.length,
      sessionsActive: sessions.filter((x) => ['starting', 'running', 'detached'].includes(x.state)).length,
      tcpEstablished: tcp,
    };
    console.log(JSON.stringify(s));
    return s;
  };
  try {
    // Warm up once so lazy imports are not counted as growth.
    const warm = await createSession(studio, studio.workspaces.a);
    const wc = await connect(studio, warm);
    await waitFor(wc, '? for shortcuts');
    await studio.api('DELETE', `/sessions/${warm}`);
    wc.ws.close();
    const snapshots = [await snapshot('baseline')];
    const openMs: number[] = [];
    for (let i = 1; i <= cycles; i++) {
      try {
        const t0 = performance.now();
        const id = await createSession(studio, i % 2 ? studio.workspaces.b : studio.workspaces.a);
        const c = await connect(studio, id);
        await waitFor(c, '? for shortcuts');
        openMs.push(performance.now() - t0);
        await typeLine(c, `vòng ${i}`);
        await waitFor(c, `vòng ${i}`.replace(/\n/g, '⏎'), 5000);
        await waitFor(c, 'Đã nhận', 5000);
        await studio.api('DELETE', `/sessions/${id}`);
        c.ws.close();
      } catch (err) {
        errors.push(`cycle ${i}: ${(err as Error).message}`);
      }
      if (i % 10 === 0) snapshots.push(await snapshot(`after ${i}`));
    }
    await sleep(5000);
    snapshots.push(await snapshot('after +5 s'));
    // Exited sessions stay listed for 60 s (PtySession retentionTimer) before they are disposed.
    await sleep(65_000);
    snapshots.push(await snapshot('after retention (+70 s)'));
    Object.assign(result, {
      snapshots, errors,
      openToPromptMs: { p50: round(percentile(openMs, 50)), p95: round(percentile(openMs, 95)), max: round(Math.max(...openMs)) },
    });
  } finally {
    await studio.stop();
  }
  return result;
}

const [mode = 'soak', countArg, outFile] = process.argv.slice(2);
const run = mode === 'cycle' ? cycle(Number(countArg || 50)) : soak(Number(countArg || 15));
run.then((r) => {
  const json = JSON.stringify({ ...r, node: process.version, finishedAt: new Date().toISOString() }, null, 2);
  if (outFile) fs.writeFileSync(outFile, json);
  console.log('RESULT', json.length > 4000 ? `(saved to ${outFile})` : json);
}).catch((err) => { console.error(err); process.exit(1); });
