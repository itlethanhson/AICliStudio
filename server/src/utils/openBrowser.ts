import { spawn } from 'node:child_process';

export function openBrowser(url: string): void {
  if (process.env.AICLI_NO_BROWSER === '1') return;
  // rundll32.exe is a GUI-subsystem binary, so it opens the browser without flashing a cmd.exe console window
  const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => {}); // The page also shows the link.
  child.unref();
}
