import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import pty from 'node-pty';

const appData = process.env.APPDATA || '';
const npmDir = path.join(appData, 'npm');
const codexPs1 = path.join(npmDir, 'codex.ps1');
const codexCmd = path.join(npmDir, 'codex.cmd');
const codexJs = path.join(npmDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');

function runPtyTest(name, command, args, options = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    let output = '';
    let settled = false;
    const timeoutMs = options.timeoutMs ?? 8000;

    let proc;
    try {
      proc = pty.spawn(command, args, {
        name: 'xterm-256color',
        cols: options.cols ?? 100,
        rows: options.rows ?? 30,
        cwd: options.cwd ?? process.cwd(),
        env: {
          ...process.env,
          LANG: 'en_US.UTF-8',
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
        },
        useConpty: true,
      });
    } catch (err) {
      resolve({ name, ok: false, error: err.message, durationMs: Date.now() - start });
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill(); } catch {}
      resolve({ name, ok: false, error: 'TIMEOUT', pid: proc.pid, output: output.slice(0, 400), durationMs: Date.now() - start });
    }, timeoutMs);

    proc.onData((data) => {
      output += data;
      if (options.onData) {
        options.onData(data, proc);
      }
    });

    proc.onExit(({ exitCode, signal }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        name,
        ok: true,
        pid: proc.pid,
        exitCode,
        signal,
        output: output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim(),
        durationMs: Date.now() - start,
      });
    });

    if (options.afterSpawn) {
      options.afterSpawn(proc);
    }
  });
}

function getProcessStartTime(pid) {
  try {
    const res = execFileSync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-Command',
      `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToString('o')`
    ], { encoding: 'utf8', timeout: 3000 }).trim();
    return res;
  } catch (e) {
    return null;
  }
}

async function main() {
  console.log('=== POC 1: node-pty on Windows + Node', process.version, '===');
  console.log('OS:', os.type(), os.release());
  console.log('Files:', {
    codexPs1: fs.existsSync(codexPs1),
    codexCmd: fs.existsSync(codexCmd),
    codexJs: fs.existsSync(codexJs),
  });

  // 1. Test ConPTY basic spawn + UTF-8 Vietnamese + resize
  const utf8Test = await runPtyTest(
    '1. ConPTY UTF-8 Vietnamese & Resize',
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-Command', '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output "Tiếng Việt có dấu: Đặng Thị Ngọc Ánh — OK"'],
    {
      afterSpawn: (proc) => {
        proc.resize(120, 40);
      }
    }
  );
  console.log('\n[Test 1]', utf8Test);

  // 2. Compare 3 Codex spawn methods (--version)
  const methodA = await runPtyTest(
    '2A. Method A (powershell.exe -ExecutionPolicy Bypass -File codex.ps1 --version)',
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', codexPs1, '--version']
  );
  console.log('\n[Test 2A]', methodA);

  const methodB = await runPtyTest(
    '2B. Method B (cmd.exe /d /c codex.cmd --version)',
    'cmd.exe',
    ['/d', '/c', codexCmd, '--version']
  );
  console.log('\n[Test 2B]', methodB);

  const methodC = await runPtyTest(
    '2C. Method C (node.exe codex.js --version)',
    process.execPath,
    [codexJs, '--version']
  );
  console.log('\n[Test 2C]', methodC);

  // 3. Test quoting spaces + Unicode args via Method C vs Method A
  const quoteC = await runPtyTest(
    '3A. Quoting spaces + Unicode (node.exe -e)',
    process.execPath,
    ['-e', 'console.log("ARG:", process.argv[1])', 'Xin chào "thế giới" & folder có dấu cách'],
  );
  console.log('\n[Test 3A]', quoteC);

  // 4. Test Ctrl+C under heavy output + childStartTime + taskkill /T /F
  let ctrlCSentAt = 0;
  let ctrlCExitedAt = 0;
  const ctrlCTest = await runPtyTest(
    '4. Ctrl+C under heavy output',
    process.execPath,
    ['-e', 'setInterval(() => process.stdout.write("LINE_" + "x".repeat(80) + "\\n"), 5);'],
    {
      timeoutMs: 6000,
      onData: (_data, proc) => {
        if (!ctrlCSentAt) {
          setTimeout(() => {
            ctrlCSentAt = Date.now();
            proc.write('\x03');
          }, 150);
        }
      }
    }
  );
  ctrlCExitedAt = Date.now();
  console.log('\n[Test 4]', {
    ...ctrlCTest,
    output: `(${ctrlCTest.output?.length ?? 0} chars)`,
    ctrlCResponseMs: ctrlCSentAt ? ctrlCTest.durationMs - 150 : null,
  });

  // 5. Test childStartTime & taskkill /T /F on a tree
  const procTree = pty.spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-Command',
    'Start-Sleep -Seconds 30'
  ], { cols: 80, rows: 24, useConpty: true });
  const startTime = getProcessStartTime(procTree.pid);
  const killRes = spawnSync('taskkill', ['/PID', String(procTree.pid), '/T', '/F'], { encoding: 'utf8' });
  try { procTree.kill(); } catch {}
  console.log('\n[Test 5] Process Registry & taskkill /T /F:', {
    pid: procTree.pid,
    childStartTime: startTime,
    taskkillExitCode: killRes.status,
    taskkillStdout: killRes.stdout?.trim(),
    taskkillStderr: killRes.stderr?.trim(),
  });
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
