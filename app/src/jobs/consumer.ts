// The queue consumer: runs background jobs pushed to the qorren-jobs queue.

import { randomUUID } from 'node:crypto';
import { InvocationError, InvocationErrorCode, type AsyncEvent } from '@forge/events';
import { sql } from '@forge/sql';
import { forgeExecute } from '../data/db';
import { runDataJob, type JobFile } from '../data/job';
import { writeDataRun } from '../data/job-record';
import { LATEST_MIGRATION, applyMigrations, schemaRunner } from '../db/migrate';
import { SAMPLE_PLANT_FILES } from '../sample/files.generated';
import type { FileImportResult } from '../shared/data';
import { updateRunRecord } from '../setup/record';
import { describeError } from '../setup/status';
import { runPlatformCheck } from '../spikes/platform-check';
import { readPlatformCheck, writePlatformCheck } from '../spikes/record';
import { computeScenarios, failScenarios } from '../planning/scenarios';
import type { DataJobBody, JobBody } from './queue';

/**
 * Stop retrying inside one invocation well before the 900-second function timeout: the last attempt
 * may still apply up to 25 statements (a minute or more of DDL) after the deadline check.
 */
const MIGRATION_BUDGET_MS = 11 * 60 * 1000;
/** Long enough for the one-minute DDL rate-limit window to move on. */
const RETRY_DELAY_MS = 20 * 1000;
/** After this many platform retries of the same event, give up and show the failure. */
const MAX_EVENT_RETRIES = 3;
/**
 * A data job that throws hit the database or the platform, not the data (file problems are results).
 * It is retried twice; the retry skips files already imported (same content hash).
 */
const MAX_DATA_JOB_RETRIES = 2;
const DATA_RETRY_AFTER_SECONDS = 30;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const log = (line: string) => console.log(`[qorren-jobs] ${line}`);

export async function handler(event: AsyncEvent<JobBody>): Promise<InvocationError | void> {
  const body = event.body;
  switch (body.type) {
    case 'MIGRATE_SCHEMA':
      return migrateSchema(event, body.reason);
    case 'PLATFORM_CHECK':
      return platformCheck(body.holdSeconds);
    case 'LOAD_SAMPLE_PLANT':
    case 'IMPORT_CSV':
      return dataJob(event, body);
    case 'COMPUTE_SCENARIOS':
      return scenarioJob(event, body);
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

async function dataJob(event: AsyncEvent<JobBody>, body: DataJobBody): Promise<InvocationError | void> {
  const retryCount = event.retryContext?.retryCount ?? 0;
  const startedAt = new Date().toISOString();
  let results: FileImportResult[] = [];
  log(`Data job ${body.type} started (retry ${retryCount})`);
  await writeDataRun({ startedAt, results });
  try {
    const files: JobFile[] =
      body.type === 'LOAD_SAMPLE_PLANT' ? [...SAMPLE_PLANT_FILES] : [{ table: body.table, fileName: body.fileName, text: body.text }];
    results = await runDataJob(forgeExecute, files, {
      sourceSystem: body.type === 'LOAD_SAMPLE_PLANT' ? 'SAMPLE' : 'CSV',
      startedBy: body.startedBy,
      onProgress: async (done) => {
        results = [...done];
        await writeDataRun({ startedAt, results });
      },
    });
    await writeDataRun({ startedAt, finishedAt: new Date().toISOString(), results });
    // Counts only: file names and contents stay out of the logs.
    log(`Data job ${body.type} finished: ${results.map((r) => `${r.table} ${r.outcome} ${r.accepted}/${r.received}`).join(', ')}`);
  } catch (error) {
    const message = describeError(error);
    if (retryCount < MAX_DATA_JOB_RETRIES) {
      log(`Data job ${body.type} will be retried by the platform: ${message}`);
      return new InvocationError({ retryAfter: DATA_RETRY_AFTER_SECONDS, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
    }
    log(`Data job ${body.type} failed for good: ${message}`);
    await writeDataRun({ startedAt, results, error: message, failedAt: new Date().toISOString() });
  }
}

/**
 * An engine run. Each attempt computes the scenarios still COMPUTING from the start, after clearing
 * what a killed attempt left; nothing shows until the scenarios are marked COMPUTED. Retried twice,
 * then the scenarios are marked FAILED so the screen offers "Compute again".
 */
async function scenarioJob(event: AsyncEvent<JobBody>, body: Extract<JobBody, { type: 'COMPUTE_SCENARIOS' }>): Promise<InvocationError | void> {
  const retryCount = event.retryContext?.retryCount ?? 0;
  const started = Date.now();
  log(`Engine run started for ${body.scenarioIds.length} scenario(s) (retry ${retryCount})`);
  try {
    const computed = await computeScenarios(forgeExecute, body, { now: () => new Date(), log });
    log(`Engine run finished: ${computed} scenario(s) computed in ${Date.now() - started} ms`);
  } catch (error) {
    const message = describeError(error);
    if (retryCount < MAX_DATA_JOB_RETRIES) {
      log(`Engine run will be retried by the platform: ${message}`);
      return new InvocationError({ retryAfter: DATA_RETRY_AFTER_SECONDS, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
    }
    log(`Engine run failed for good: ${message}`);
    await failScenarios(forgeExecute, body, message, new Date());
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
