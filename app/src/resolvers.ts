// Resolvers behind the UI Kit pages. Each page gets its own function, so the global page can't call
// what only the admin page offers. Resolvers have 25 seconds and never run migrations themselves:
// they read status and queue jobs.

import { makeResolver } from '@forge/resolver';
import { MIGRATIONS } from './db/migrations';
import { LATEST_MIGRATION, listExistingTables } from './db/migrate';
import { queuePlatformCheck, queueSchemaMigration } from './jobs/queue';
import { readPlatformCheck, writePlatformCheck } from './spikes/record';
import { readSetupRecord } from './setup/record';
import { canRetryNow, computeSetupStatus, shouldRequeue } from './setup/status';
import type { PlatformCheckRecord, RunPlatformCheckResult } from './shared/platform-check';
import type {
  AdminPageResolvers,
  GlobalPageResolvers,
  RunSetupAgainResult,
  SetupStatus,
} from './shared/setup';

const EXPECTED_TABLES = MIGRATIONS.map((m) => m.table);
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

export const globalPageHandler = makeResolver<GlobalPageResolvers>({ getSetupStatus });
export const adminPageHandler = makeResolver<AdminPageResolvers>({
  getSetupStatus,
  runSetupAgain,
  getPlatformCheck,
  runPlatformCheck,
});
