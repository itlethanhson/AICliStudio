#!/usr/bin/env node
// Fake interactive AI CLI for E2E tests. It never calls a network or an AI account.
// - Draws a Codex-like ready prompt ("› " + "? for shortcuts") so the client can detect readiness.
// - Enables bracketed paste and records every received chunk and every submitted prompt
//   as JSON lines in FAKE_CLI_LOG, so tests can compare what the CLI received with the input.
// - "/menu" shows a numbered permission menu; "1" approves, "2"/Esc denies.
// - "/slow" keeps the busy footer ("esc to interrupt") for FAKE_CLI_SLOW_MS.
// - "/stream" prints FAKE_CLI_STREAM_LPS lines per second until Ctrl+C, which prints "^C [stopped]".
import fs from 'node:fs';

const logFile = process.env.FAKE_CLI_LOG || '';
const busyMs = Number(process.env.FAKE_CLI_BUSY_MS || 400);
const slowMs = Number(process.env.FAKE_CLI_SLOW_MS || 4000);
const label = process.env.FAKE_CLI_LABEL || 'Fake CLI';
const streamLps = Number(process.env.FAKE_CLI_STREAM_LPS || 20);
let streamTimer;
let streamLine = 0;

function log(entry) {
  if (!logFile) return;
  fs.appendFileSync(logFile, JSON.stringify({ t: Date.now(), pid: process.pid, cwd: process.cwd(), ...entry }) + '\n');
}

const out = (s) => process.stdout.write(s);
let buf = '';
let pasting = false;
let state = 'ready'; // ready | busy | menu | stream
let pending = '';
let escTimer;

const FOOTER = '  ? for shortcuts';
function drawPrompt() {
  out(`\r\n› ${buf}\r\n${FOOTER}`);
}
function redrawInput() {
  out(`\x1b[1A\r\x1b[2K› ${buf}\r\n\x1b[2K${FOOTER}`);
}
function clearFooter() {
  out('\r\x1b[2K');
}

function finish(text) {
  clearFooter();
  out(`Đã nhận (${[...text].length} ký tự): ${text.replace(/\n/g, '⏎')}\r\n`);
  state = 'ready';
  log({ event: 'done', text });
  drawPrompt();
}

function submit() {
  const text = buf;
  if (!text.trim()) { log({ event: 'empty-enter' }); return; }
  buf = '';
  log({ event: 'submit', text });
  if (text.trim() === '/menu') {
    state = 'menu';
    clearFooter();
    out('Allow the fake CLI to edit files?\r\n› 1. Yes, proceed (y)\r\n  2. No, and tell codex what to do differently (esc)\r\nPress enter to confirm or esc to cancel');
    return;
  }
  if (text.trim() === '/stream') {
    state = 'stream';
    clearFooter();
    streamTimer = setInterval(() => {
      streamLine += 1;
      out(`[${streamLine}] luồng thử nghiệm có dấu — ${'x'.repeat(60)}\r\n`);
    }, Math.max(1, Math.round(1000 / streamLps)));
    return;
  }
  state = 'busy';
  clearFooter();
  out(`• Working (0s • esc to interrupt)`);
  setTimeout(() => finish(text), text.trim() === '/slow' ? slowMs : busyMs);
}

function answerMenu(choice) {
  log({ event: 'menu', choice });
  out('\r\n');
  out(choice === 'approve' ? 'Đã duyệt một lần.\r\n' : 'Đã từ chối.\r\n');
  state = 'ready';
  drawPrompt();
}

function handleKey(ch) {
  if (state === 'menu') {
    if (ch === '1' || ch === 'y' || ch === '\r') answerMenu('approve');
    else if (ch === '2' || ch === 'n' || ch === '\x1b') answerMenu('deny');
    return;
  }
  if (state === 'stream') {
    if (ch === '\x03') {
      clearInterval(streamTimer);
      log({ event: 'ctrl-c' });
      out('^C [stopped]\r\n');
      state = 'ready';
      drawPrompt();
    }
    return;
  }
  if (state === 'busy') return;
  if (ch === '\r') { submit(); return; }
  if (ch === '\x03') { log({ event: 'ctrl-c' }); buf = ''; redrawInput(); return; }
  if (ch === '\x15') { buf = ''; redrawInput(); return; }
  if (ch === '\x7f' || ch === '\b') { buf = [...buf].slice(0, -1).join(''); redrawInput(); return; }
  if (ch < ' ' && ch !== '\n' && ch !== '\t') return;
  buf += ch;
  redrawInput();
}

function feed(chunk) {
  pending += chunk;
  while (pending.length) {
    if (pending.startsWith('\x1b[200~')) { pasting = true; pending = pending.slice(6); continue; }
    if (pending.startsWith('\x1b[201~')) { pasting = false; pending = pending.slice(6); redrawInput(); continue; }
    if (pending[0] === '\x1b') {
      // Like real TUIs, a lone Esc becomes a key press after a short timeout.
      if (pending.length < 6 && ('\x1b[200~'.startsWith(pending) || '\x1b[201~'.startsWith(pending))) {
        clearTimeout(escTimer);
        escTimer = setTimeout(() => { if (pending === '\x1b') { pending = ''; handleKey('\x1b'); } }, 50);
        return;
      }
      const csi = /^\x1b\[[0-9;?]*[A-Za-z~]/.exec(pending);
      if (csi) { log({ event: 'csi', seq: csi[0] }); pending = pending.slice(csi[0].length); continue; }
      pending = pending.slice(1);
      handleKey('\x1b');
      continue;
    }
    const ch = String.fromCodePoint(pending.codePointAt(0));
    pending = pending.slice(ch.length);
    if (pasting) {
      buf += ch === '\r' ? '\n' : ch;
    } else {
      handleKey(ch);
    }
  }
}

process.stdin.setEncoding('utf8');
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  log({ event: 'data', data });
  feed(data);
});
process.stdin.on('end', () => process.exit(0));

log({ event: 'start', argv: process.argv.slice(2), cols: process.stdout.columns, rows: process.stdout.rows, env: { HTTP_PROXY: process.env.HTTP_PROXY || '' } });
process.stdout.on('resize', () => log({ event: 'resize', cols: process.stdout.columns, rows: process.stdout.rows }));
out('\x1b[?2004h');
out(`${label} — phiên thử nghiệm\r\n`);
drawPrompt();
