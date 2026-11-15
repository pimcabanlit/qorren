// The contract between the setup resolvers and the screens that show setup progress.
// Imported by both the backend (src/resolvers.ts) and the UI Kit frontend (src/frontend), so a
// mismatch between them fails the type check.

import type { PlatformCheckRecord, RunPlatformCheckResult } from './platform-check';

/** Where the one-time schema setup of this installation stands. */
export type SetupState = 'SETTING_UP' | 'READY' | 'FAILED';

export interface SetupStatus {
  state: SetupState;
  /** Tables created so far. */
  tablesReady: number;
  /** Tables the data dictionary defines. */
  tablesTotal: number;
  /** For FAILED: what went wrong, in a short line that is safe to show to an admin. */
  error?: string;
}

export interface RunSetupAgainResult {
  /** False when a run was queued less than a minute ago, so this request was not needed. */
  queued: boolean;
}

/** Resolver functions behind the global page. */
export type GlobalPageResolvers = {
  getSetupStatus: () => SetupStatus;
};

/** Resolver functions behind the admin page. */
export type AdminPageResolvers = GlobalPageResolvers & {
  runSetupAgain: () => RunSetupAgainResult;
  /** Phase 1 spike (development only). */
  getPlatformCheck: () => PlatformCheckRecord;
  runPlatformCheck: () => RunPlatformCheckResult;
};
