// The queue consumer: runs background jobs pushed to the qorren-jobs queue.

import { InvocationError, InvocationErrorCode, type AsyncEvent } from '@forge/events';
import { LATEST_MIGRATION, applyMigrations, schemaRunner } from '../db/migrate';
import { updateRunRecord } from '../setup/record';
import { describeError } from '../setup/status';
import type { JobBody } from './queue';

/**
 * Stop retrying inside one invocation well before the 900-second function timeout: the last attempt
 * may still apply up to 25 statements (a minute or more of DDL) after the deadline check.
 */
const MIGRATION_BUDGET_MS = 11 * 60 * 1000;
/** Long enough for the one-minute DDL rate-limit window to move on. */
const RETRY_DELAY_MS = 20 * 1000;
/** After this many platform retries of the same event, give up and show the failure. */
const MAX_EVENT_RETRIES = 3;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const log = (line: string) => console.log(`[qorren-jobs] ${line}`);

export async function handler(event: AsyncEvent<JobBody>): Promise<InvocationError | void> {
  const body = event.body;
  switch (body.type) {
    case 'MIGRATE_SCHEMA':
      return migrateSchema(event);
    default:
      // A job type this version does not know (for example, pushed by a newer version just before a
      // rollback). Retrying would not help, so it is logged and dropped.
      log(`Dropped job with unknown type ${JSON.stringify((body as { type?: unknown }).type)}`);
  }
}

async function migrateSchema(event: AsyncEvent<JobBody>): Promise<InvocationError | void> {
  const retryCount = event.retryContext?.retryCount ?? 0;
  log(`Schema migration started (reason ${event.body.reason}, retry ${retryCount})`);
  await updateRunRecord({ startedAt: new Date().toISOString() });
  try {
    await applyMigrations(schemaRunner(), {
      deadlineMs: Date.now() + MIGRATION_BUDGET_MS,
      retryDelayMs: RETRY_DELAY_MS,
      now: Date.now,
      sleep,
      log,
    });
    await updateRunRecord({
      finishedAt: new Date().toISOString(),
      schemaVersion: LATEST_MIGRATION,
      lastError: undefined,
      failedAt: undefined,
    });
  } catch (error) {
    const message = describeError(error);
    if (retryCount < MAX_EVENT_RETRIES) {
      log(`Schema migration will be retried by the platform: ${message}`);
      return new InvocationError({
        retryAfter: 60,
        retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
      });
    }
    // Out of retries: record the failure so the screens show it and an admin can run setup again.
    log(`Schema migration failed for good: ${message}`);
    await updateRunRecord({ lastError: message, failedAt: new Date().toISOString() });
  }
}
