import type { PermissionMode, ReasoningEffort } from '@aiclistudio/shared';
import type { CliAvailability, CliId, PtyLaunchConfig, ResumeTarget } from './types.js';

export interface PtyCliAdapter {
  readonly id: CliId;
  readonly supportsModelFlag: boolean;
  readonly supportsResume: boolean;
  detectAvailability(): Promise<CliAvailability>;
  buildPtyLaunchConfig(options: {
    cwd: string;
    model?: string;
    resume?: ResumeTarget;
    permissionMode?: PermissionMode;
    reasoningEffort?: ReasoningEffort;
  }): PtyLaunchConfig;
}
