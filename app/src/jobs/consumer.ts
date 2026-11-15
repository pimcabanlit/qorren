// The queue consumer: runs background jobs pushed to the qorren-jobs queue.

import { randomUUID } from 'node:crypto';
import { InvocationError, InvocationErrorCode, type AsyncEvent } from '@forge/events';
import { sql } from '@forge/sql';
import { LATEST_MIGRATION, applyMigrations, schemaRunner } from '../db/migrate';
import { updateRunRecord } from '../setup/record';
import { describeError } from '../setup/status';
import { runPlatformCheck } from '../spikes/platform-check';
import { readPlatformCheck, writePlatformCheck } from '../spikes/record';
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
      return migrateSchema(event, body.reason);
    case 'PLATFORM_CHECK':
      return platformCheck(body.holdSeconds);
    default:
      // A job type this version does not know (for example, pushed by a newer version just before a
      // rollback). Retrying would not help, so it is logged and dropped.
      log(`Dropped job with unknown type ${JSON.stringify((body as { type?: unknown }).type)}`);
  }
}

async function migrateSchema(event: AsyncEvent<JobBody>, reason: string): Promise<InvocationError | void> {
  const retryCount = event.retryContext?.retryCount ?? 0;
  log(`Schema migration started (reason ${reason}, retry ${retryCount})`);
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

/** Phase 1 spike. Not retried: a failed step is the answer, and it is recorded for the admin page. */
async function platformCheck(holdSeconds: number): Promise<void> {
  const started = new Date().toISOString();
  log(`Platform check started (hold ${holdSeconds} s)`);
  const previous = await readPlatformCheck();
  await writePlatformCheck({ queuedAt: previous.queuedAt, startedAt: started });
  const steps = await runPlatformCheck({
    execute: (query, params) => sql.prepare(query).bindParams(...params).execute(),
    holdSeconds,
    now: Date.now,
    sleep,
    log: (line) => log(`Platform check: ${line}`),
    newId: randomUUID,
  });
  await writePlatformCheck({
    queuedAt: previous.queuedAt,
    startedAt: started,
    finishedAt: new Date().toISOString(),
    steps,
  });
  log(`Platform check finished: ${steps.filter((s) => s.ok).length} of ${steps.length} steps ok`);
}
