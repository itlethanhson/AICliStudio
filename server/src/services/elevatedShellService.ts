import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ShellCliId } from '@aiclistudio/shared';
import { ShellAdapter } from '../adapters/ShellAdapter.js';
import { BASE_ENV_WHITELIST } from '../config/config.js';

const execFileAsync = promisify(execFile);
const encode = (value: string) => Buffer.from(value, 'utf16le').toString('base64');
const decode = (value: string) => `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encode(value)}'))`;

export function buildElevationCommand(launcher: string, target: string, cwd: string, cli: ShellCliId): string {
  const argumentsLiteral = cli === 'shell-powershell' ? "'-NoLogo','-NoProfile'" : "'/d'";
  const elevated = `
$ErrorActionPreference = 'Stop'
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 19 }
  $target = ${decode(target)}
  $workspace = ${decode(cwd)}
  Start-Process -FilePath $target -ArgumentList ${argumentsLiteral} -WorkingDirectory $workspace -WindowStyle Normal
  exit 0
} catch {
  exit 20
}`;
  return `
$ErrorActionPreference = 'Stop'
try {
  $launcher = ${decode(launcher)}
  $bootstrap = Start-Process -FilePath $launcher -Verb RunAs -WindowStyle Hidden -PassThru -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand','${encode(elevated)}'
  $bootstrap.WaitForExit()
  exit $bootstrap.ExitCode
} catch {
  $failure = $_.Exception
  while ($failure) {
    if ($failure -is [ComponentModel.Win32Exception] -and $failure.NativeErrorCode -eq 1223) { exit 23 }
    $failure = $failure.InnerException
  }
  exit 20
}`;
}

export type ElevationResult = 'opened' | 'cancelled' | 'unavailable' | 'not-elevated' | 'failed';

export async function openElevatedShell(cli: ShellCliId, cwd: string): Promise<ElevationResult> {
  const [launcher, target] = await Promise.all([
    new ShellAdapter('shell-powershell').detectAvailability(),
    new ShellAdapter(cli).detectAvailability(),
  ]);
  if (!launcher.path || !target.path) return 'unavailable';
  const env: NodeJS.ProcessEnv = {};
  for (const key of BASE_ENV_WHITELIST) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  try {
    await execFileAsync(launcher.path, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      encode(buildElevationCommand(launcher.path, target.path, cwd, cli)),
    ], { windowsHide: true, cwd: path.dirname(launcher.path), env, maxBuffer: 64 * 1024 });
    return 'opened';
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code === 23) return 'cancelled';
    if (code === 19) return 'not-elevated';
    return 'failed';
  }
}
