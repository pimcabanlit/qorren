// Pure rules for setup status, kept apart from Forge APIs so they can be unit tested.

import type { SetupStatus } from '../shared/setup';
import type { SetupRecord } from './record';

/**
 * A job runs for at most 15 minutes (the consumer's timeout), so a migration queued longer ago
 * than this has either finished or died. Only then do the screens queue it again.
 */
export const REQUEUE_AFTER_MS = 16 * 60 * 1000;

/** The admin's "Run setup again" is ignored if a run was queued less than this long ago. */
export const MANUAL_RETRY_GAP_MS = 60 * 1000;

/**
 * @param expectedTables tables this version of the app defines
 * @param latestMigration the last migration this version defines
 * @param existingTables tables that exist now, or null if they could not be read (only used to show
 *   progress; completion comes from the setup record)
 */
export function computeSetupStatus(
  expectedTables: readonly string[],
  latestMigration: string,
  existingTables: readonly string[] | null,
  record: SetupRecord,
): SetupStatus {
  const tablesTotal = expectedTables.length;
  // Complete only when a migration run finished with this version's full list. Tables existing is
  // not enough: a later version may add migrations that change existing tables.
  if (record.schemaVersion === latestMigration) return { state: 'READY', tablesReady: tablesTotal, tablesTotal };

  const present = new Set(existingTables ?? []);
  const tablesReady = expectedTables.filter((name) => present.has(name)).length;

  // A failure counts only if nothing has been queued since: a new run means we are trying again.
  const failedSinceQueued =
    record.lastError !== undefined &&
    (record.queuedAt === undefined || (record.failedAt ?? '') >= record.queuedAt);
  if (failedSinceQueued) {
    return { state: 'FAILED', tablesReady, tablesTotal, error: record.lastError };
  }
  return { state: 'SETTING_UP', tablesReady, tablesTotal };
}

/** True when setup is unfinished and no run is queued or running. */
export function shouldRequeue(status: SetupStatus, record: SetupRecord, nowMs: number): boolean {
  if (status.state !== 'SETTING_UP') return false;
  if (record.queuedAt === undefined) return true;
  return nowMs - Date.parse(record.queuedAt) > REQUEUE_AFTER_MS;
}

export function canRetryNow(record: SetupRecord, nowMs: number): boolean {
  if (record.queuedAt === undefined) return true;
  return nowMs - Date.parse(record.queuedAt) > MANUAL_RETRY_GAP_MS;
}

/** One short line for logs and the admin page; never a stack trace or a Forge context. */
export function describeError(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}
