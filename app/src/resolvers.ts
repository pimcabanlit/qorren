// Resolvers behind the UI Kit pages. Each page gets its own function, so the global page can't call
// what only the admin page offers. Resolvers have 25 seconds and never run migrations themselves:
// they read status and queue jobs.

import { makeResolver, type Request } from '@forge/resolver';
import { forgeExecute } from './data/db';
import { readDataJobRecord } from './data/job-record';
import { canStartDataJob, computeDataJobStatus } from './data/job-status';
import { readPlantOverview } from './data/overview';
import { decodeUpload } from './data/upload';
import { TABLES } from './db/migrations';
import { LATEST_MIGRATION, listExistingTables } from './db/migrate';
import { MAX_EVENT_BODY_BYTES, eventBodyBytes, queueDataJob, queuePlatformCheck, queueScenarioRun, queueSchemaMigration, type DataJobBody } from './jobs/queue';
import { recordDisruption } from './planning/disruptions';
import { getDisruption, getDisruptionFormOptions, getWhatIfOptions, listDisruptions } from './planning/read';
import { createWhatIf, recomputeDisruption, type ScenarioRunBody } from './planning/scenarios';
import { readPlatformCheck, writePlatformCheck } from './spikes/record';
import { readSetupRecord } from './setup/record';
import { canRetryNow, computeSetupStatus, shouldRequeue } from './setup/status';
import type { DataJobStatus, PlantOverview, StartJobResult } from './shared/data';
import type { PlatformCheckRecord, RunPlatformCheckResult } from './shared/platform-check';
import type { DisruptionDetail, DisruptionFormOptions, DisruptionList, SaveResult, WhatIfOptions } from './shared/planning';
import type {
  AdminPageResolvers,
  GlobalPageResolvers,
  RunSetupAgainResult,
  SetupStatus,
} from './shared/setup';

const EXPECTED_TABLES = TABLES;
const log = (line: string) => console.log(`[qorren-setup] ${line}`);

/**
 * Reads setup status. If setup is unfinished and nothing is queued or running (the install event was
 * missed, or a minor version added a migration, which sends no upgrade event), it queues the
 * migration.
 */
async function getSetupStatus(): Promise<SetupStatus> {
  const record = await readSetupRecord();
  // Once setup is complete the table count isn't needed, so the usual page load skips the SQL call.
  const tables = record.schemaVersion === LATEST_MIGRATION ? [] : await listExistingTables(log);
  const status = computeSetupStatus(EXPECTED_TABLES, LATEST_MIGRATION, tables, record);
  if (shouldRequeue(status, record, Date.now())) {
    await queueSchemaMigration('SETUP_PAGE');
    log('Setup unfinished and nothing queued: schema migration queued');
  }
  return status;
}

/**
 * Safe to call repeatedly: the migration is idempotent, only one runs at a time, and a request within
 * a minute of the last queued run is ignored. The admin page is shown only to Jira admins.
 */
async function runSetupAgain(): Promise<RunSetupAgainResult> {
  const record = await readSetupRecord();
  if (!canRetryNow(record, Date.now())) return { queued: false };
  await queueSchemaMigration('ADMIN_RETRY');
  log('Admin asked to run setup again: schema migration queued');
  return { queued: true };
}

async function getDataJobStatus(): Promise<DataJobStatus> {
  return computeDataJobStatus(await readDataJobRecord(), Date.now());
}

/** The overview reads core tables, so it waits for setup; before any import every list is empty. */
async function getPlantOverview(): Promise<PlantOverview> {
  const job = await getDataJobStatus();
  if ((await readSetupRecord()).schemaVersion !== LATEST_MIGRATION) {
    return {
      counts: { orders: 0, items: 0, machines: 0, workCenters: 0, purchaseLines: 0 },
      orders: [],
      batches: [],
      issues: [],
      issueCounts: { errors: 0, warnings: 0 },
      truncated: { orders: false, batches: false, issues: false },
      job,
    };
  }
  return readPlantOverview(forgeExecute, job);
}

/**
 * Queues a plant data job unless setup is unfinished or another data job is queued or running. The
 * admin page is shown only to Jira admins (jira:adminPage), as for runSetupAgain.
 */
async function startDataJob(body: DataJobBody): Promise<StartJobResult> {
  if ((await readSetupRecord()).schemaVersion !== LATEST_MIGRATION) {
    return { queued: false, message: 'Qorren is still setting up its tables. Try again when setup is complete.' };
  }
  if (!canStartDataJob(await getDataJobStatus())) {
    return { queued: false, message: 'A data import is already running. Wait for it to finish.' };
  }
  if (eventBodyBytes(body) > MAX_EVENT_BODY_BYTES) {
    return { queued: false, message: 'The file is too large to import in one go. Split it into smaller files.' };
  }
  await queueDataJob(body);
  return { queued: true };
}

async function loadSamplePlant(request: Request): Promise<StartJobResult> {
  const result = await startDataJob({ type: 'LOAD_SAMPLE_PLANT', startedBy: accountIdOf(request) });
  if (result.queued) log('Admin asked to load the sample plant: queued');
  return result;
}

async function uploadCsv(request: Request): Promise<StartJobResult> {
  const upload = decodeUpload(request.payload);
  if (!upload.ok) return { queued: false, message: upload.message };
  const result = await startDataJob({
    type: 'IMPORT_CSV',
    table: upload.table,
    fileName: upload.fileName,
    text: upload.text,
    startedBy: accountIdOf(request),
  });
  if (result.queued) log(`Admin uploaded a CSV for ${upload.table}: queued`);
  return result;
}

function accountIdOf(request: Request): string | null {
  const id: unknown = request.context?.accountId;
  return typeof id === 'string' && id !== '' ? id.slice(0, 128) : null;
}

/** The platform-check spike keeps the consumer busy this long, to show minutes-long jobs work. */
const PLATFORM_CHECK_HOLD_SECONDS = 180;
/** A queued check that has not finished within this time is treated as lost, so it can be run again. */
const PLATFORM_CHECK_GAP_MS = 5 * 60 * 1000;

async function getPlatformCheck(): Promise<PlatformCheckRecord> {
  return readPlatformCheck();
}

/** Phase 1 spike: queues the platform check unless one is already waiting or running. */
async function runPlatformCheck(): Promise<RunPlatformCheckResult> {
  const record = await readPlatformCheck();
  const queuedAt = record.queuedAt ? Date.parse(record.queuedAt) : undefined;
  const finished = record.finishedAt !== undefined && queuedAt !== undefined && Date.parse(record.finishedAt) >= queuedAt;
  if (queuedAt !== undefined && !finished && Date.now() - queuedAt < PLATFORM_CHECK_GAP_MS) return { queued: false };
  await writePlatformCheck({ ...record, queuedAt: new Date().toISOString() });
  await queuePlatformCheck(PLATFORM_CHECK_HOLD_SECONDS);
  log('Admin asked for the platform check: queued');
  return { queued: true };
}

/* Disruptions tab. Every write takes the account from the Forge context, never from the payload. */

const NOT_READY = 'Qorren is still setting up its tables. Try again when setup is complete.';
const setupReady = async () => (await readSetupRecord()).schemaVersion === LATEST_MIGRATION;
const pushScenarioRun = (body: ScenarioRunBody) => queueScenarioRun(body);
const planLog = (line: string) => console.log(`[qorren-planning] ${line}`);

async function listDisruptionsResolver(): Promise<DisruptionList> {
  if (!(await setupReady())) return { plants: [], disruptions: [], truncated: false };
  return listDisruptions(forgeExecute, new Date());
}

async function getDisruptionFormOptionsResolver(request: Request): Promise<DisruptionFormOptions> {
  if (!(await setupReady())) return { plant: null, purchaseLines: [], machines: [], items: [], orders: [] };
  return getDisruptionFormOptions(forgeExecute, payloadOf(request).plantId);
}

async function recordDisruptionResolver(request: Request): Promise<SaveResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  const result = await recordDisruption(forgeExecute, request.payload, accountIdOf(request), new Date(), pushScenarioRun);
  if (result.ok) planLog(`Disruption recorded and its scenarios queued: ${result.id}`);
  return result;
}

async function getDisruptionResolver(request: Request): Promise<DisruptionDetail | null> {
  if (!(await setupReady())) return null;
  return getDisruption(forgeExecute, payloadOf(request).disruptionId, new Date());
}

async function recomputeDisruptionResolver(request: Request): Promise<SaveResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  const result = await recomputeDisruption(forgeExecute, payloadOf(request).disruptionId, accountIdOf(request), new Date(), pushScenarioRun);
  if (result.ok) planLog(`Scenarios queued again for ${result.id}`);
  return result;
}

async function getWhatIfOptionsResolver(request: Request): Promise<WhatIfOptions> {
  if (!(await setupReady())) return { operations: [], machines: [] };
  return getWhatIfOptions(forgeExecute, payloadOf(request).disruptionId);
}

async function createWhatIfResolver(request: Request): Promise<SaveResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  const result = await createWhatIf(forgeExecute, request.payload, accountIdOf(request), 'QORREN_UI', new Date(), pushScenarioRun);
  if (result.ok) planLog(`What-if queued: ${result.id}`);
  return result;
}

function payloadOf(request: Request): Record<string, unknown> {
  return typeof request.payload === 'object' && request.payload !== null ? (request.payload as Record<string, unknown>) : {};
}

export const globalPageHandler = makeResolver<GlobalPageResolvers>({
  getSetupStatus,
  getPlantOverview,
  listDisruptions: listDisruptionsResolver,
  getDisruptionFormOptions: getDisruptionFormOptionsResolver,
  recordDisruption: recordDisruptionResolver,
  getDisruption: getDisruptionResolver,
  recomputeDisruption: recomputeDisruptionResolver,
  getWhatIfOptions: getWhatIfOptionsResolver,
  createWhatIf: createWhatIfResolver,
});
export const adminPageHandler = makeResolver<AdminPageResolvers>({
  getSetupStatus,
  getPlantOverview,
  runSetupAgain,
  getDataJobStatus,
  loadSamplePlant,
  uploadCsv,
  getPlatformCheck,
  runPlatformCheck,
});
