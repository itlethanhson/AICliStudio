import { WebSocketServer, WebSocket } from 'ws';
import pty from 'node-pty';

function createRingBuffer(maxBytes) {
  let chunks = [];
  let totalBytes = 0;

  return {
    push(buf) {
      chunks.push(buf);
      totalBytes += buf.length;
      while (totalBytes > maxBytes && chunks.length > 0) {
        const removed = chunks.shift();
        totalBytes -= removed.length;
      }
    },
    snapshot() {
      return Buffer.concat(chunks, totalBytes);
    },
    size() {
      return totalBytes;
    }
  };
}

async function createListeningWss() {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => wss.once('listening', resolve));
  return { wss, port: wss.address().port };
}

async function benchmarkFrames(payloadCount = 5000, chunkSize = 1024) {
  const { wss, port } = await createListeningWss();
  const rawChunk = Buffer.alloc(chunkSize, 'A');

  const runMode = (mode) => new Promise((resolve) => {
    wss.once('connection', (ws) => {
      const start = performance.now();
      for (let i = 0; i < payloadCount; i++) {
        if (mode === 'binary') {
          ws.send(rawChunk, { binary: true });
        } else {
          ws.send(JSON.stringify({ type: 'data', data: rawChunk.toString('utf8') }));
        }
      }
      ws.send(JSON.stringify({ type: 'done', start }));
    });

    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    client.binaryType = 'arraybuffer';
    let receivedBytes = 0;
    let frames = 0;

    client.on('message', (data, isBinary) => {
      if (!isBinary) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'done') {
          const elapsedMs = performance.now() - msg.start;
          client.close();
          resolve({ mode, frames, receivedBytes, elapsedMs: Number(elapsedMs.toFixed(2)) });
          return;
        }
        receivedBytes += Buffer.byteLength(msg.data, 'utf8');
      } else {
        receivedBytes += data.byteLength;
      }
      frames++;
    });
  });

  const binaryRes = await runMode('binary');
  const jsonRes = await runMode('json');
  await new Promise((r) => wss.close(r));
  return { binaryRes, jsonRes };
}

async function testFlowControlWatermark() {
  const { wss, port } = await createListeningWss();
  const ring = createRingBuffer(1024 * 1024); // 1 MiB

  const SERVER_HIGH_WATER = 256 * 1024;
  const SERVER_LOW_WATER = 64 * 1024;
  const CLIENT_HIGH_WATER = 128 * 1024;
  const CLIENT_LOW_WATER = 32 * 1024;

  return new Promise((resolve) => {
    let pauseTransitions = 0;
    let resumeTransitions = 0;
    let maxWsBuffered = 0;
    let maxClientPending = 0;
    let ctrlCRecvTime = 0;
    let ctrlCSentTime = 0;

    wss.once('connection', (ws) => {
      let socketPaused = false;
      let clientPaused = false;
      let currentPtyPaused = false;
      let pollTimer = null;

      // Spawn a node process that streams ~3MB quickly and listens for Ctrl+C
      const proc = pty.spawn(process.execPath, [
        '-e',
        'let count = 0; const t = setInterval(() => { for(let i=0;i<50;i++) process.stdout.write("LINE_" + (count++) + "_" + "x".repeat(120) + "\\n"); if (count > 20000) { clearInterval(t); process.exit(0); } }, 1);'
      ], { cols: 100, rows: 30, useConpty: true });

      const syncPauseState = () => {
        const shouldPause = clientPaused || socketPaused;
        if (shouldPause && !currentPtyPaused) {
          currentPtyPaused = true;
          pauseTransitions++;
          proc.pause();
        } else if (!shouldPause && currentPtyPaused) {
          currentPtyPaused = false;
          resumeTransitions++;
          proc.resume();
        }
      };

      proc.onData((data) => {
        const buf = Buffer.from(data, 'utf8');
        ring.push(buf);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(buf, { binary: true });
          if (ws.bufferedAmount > maxWsBuffered) maxWsBuffered = ws.bufferedAmount;
          if (!socketPaused && ws.bufferedAmount >= SERVER_HIGH_WATER) {
            socketPaused = true;
            syncPauseState();
            if (!pollTimer) {
              pollTimer = setInterval(() => {
                if (ws.bufferedAmount <= SERVER_LOW_WATER) {
                  clearInterval(pollTimer);
                  pollTimer = null;
                  socketPaused = false;
                  syncPauseState();
                }
              }, 20);
            }
          }
        }
      });

      ws.on('message', (msg, isBinary) => {
        if (isBinary) {
          if (msg.includes(0x03)) {
            ctrlCRecvTime = performance.now();
          }
          proc.write(msg.toString('utf8'));
        } else {
          const parsed = JSON.parse(msg.toString());
          if (parsed.type === 'flow') {
            clientPaused = parsed.action === 'pause';
            syncPauseState();
          }
        }
      });

      proc.onExit(({ exitCode }) => {
        if (pollTimer) clearInterval(pollTimer);
        const exitTime = performance.now();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'exit', exitCode }));
          ws.close();
        }
        wss.close(() => {
          resolve({
            exitCode,
            ringSizeBytes: ring.size(),
            pauseTransitions,
            resumeTransitions,
            maxWsBuffered,
            maxClientPending,
            ctrlCDelayMs: ctrlCSentTime ? Number((exitTime - ctrlCSentTime).toFixed(2)) : null,
          });
        });
      });
    });

    // Simulated browser client with slow parser (~5ms per 16KB) to trigger clientPaused
    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    client.binaryType = 'arraybuffer';
    let pendingBytes = 0;
    let clientIsPaused = false;
    let sentCtrlC = false;
    let totalClientBytes = 0;

    client.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const len = data.byteLength;
      pendingBytes += len;
      totalClientBytes += len;
      if (pendingBytes > maxClientPending) maxClientPending = pendingBytes;

      if (!clientIsPaused && pendingBytes >= CLIENT_HIGH_WATER) {
        clientIsPaused = true;
        client.send(JSON.stringify({ type: 'flow', action: 'pause' }));
      }

      // Send Ctrl+C after receiving ~1MB under load
      if (!sentCtrlC && totalClientBytes >= 1024 * 1024) {
        sentCtrlC = true;
        ctrlCSentTime = performance.now();
        client.send(Buffer.from([0x03]), { binary: true });
      }

      // Simulate async xterm.js write callback
      setTimeout(() => {
        pendingBytes = Math.max(0, pendingBytes - len);
        if (clientIsPaused && pendingBytes <= CLIENT_LOW_WATER) {
          clientIsPaused = false;
          if (client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ type: 'flow', action: 'resume' }));
          }
        }
      }, 4);
    });
  });
}

async function main() {
  console.log('=== POC 2: Frame Benchmark & End-to-End Watermark Flow Control ===');
  const bench = await benchmarkFrames(5000, 1024);
  console.log('\n[Benchmark 5000 x 1KB frames]', bench);

  const flow = await testFlowControlWatermark();
  console.log('\n[Flow Control + Ring Buffer + Ctrl+C under load]', flow);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
