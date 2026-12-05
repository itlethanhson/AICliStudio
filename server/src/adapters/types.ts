import type { CliId } from '@aiclistudio/shared';

export type ResumeTarget =
  | { kind: 'latest' }
  | { kind: 'id'; id: string };

export interface CliAvailability {
  available: boolean;
  version?: string;
  path?: string;
  versionWarning?: string;
  error?: string;
}

export interface ProcessLaunchConfig {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export type PtyLaunchConfig = ProcessLaunchConfig;
export type { CliId };
