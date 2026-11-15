// The contract between the setup resolvers and the screens that show setup progress.
// Imported by both the backend (src/resolvers.ts) and the UI Kit frontend (src/frontend), so a
// mismatch between them fails the type check.

import type { DataJobStatus, PlantOverview, StartJobResult, UploadCsvRequest } from './data';
import type { PlatformCheckRecord, RunPlatformCheckResult } from './platform-check';
import type { PlanningResolvers } from './planning';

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

/** Resolver functions both pages have. */
export type SetupResolvers = {
  getSetupStatus: () => SetupStatus;
  /** Production orders, import batches and quality issues; empty lists before any data is loaded. */
  getPlantOverview: () => PlantOverview;
};

/** Resolver functions behind the global page: the plant overview and the Disruptions tab. */
export type GlobalPageResolvers = SetupResolvers & PlanningResolvers;

/** Resolver functions behind the admin page. */
export type AdminPageResolvers = SetupResolvers & {
  runSetupAgain: () => RunSetupAgainResult;
  getDataJobStatus: () => DataJobStatus;
  /** Queues the sample plant load through the same CSV import as any other data. */
  loadSamplePlant: () => StartJobResult;
  /** Checks the file and queues its import. */
  uploadCsv: (request: UploadCsvRequest) => StartJobResult;
  /** Phase 1 spike (development only). */
  getPlatformCheck: () => PlatformCheckRecord;
  runPlatformCheck: () => RunPlatformCheckResult;
};
