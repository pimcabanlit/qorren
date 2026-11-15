// The app's one background queue. The consumer (src/jobs/consumer.ts) runs each job with a
// 15-minute limit, which is what migrations, imports and engine runs need.

import { Queue } from '@forge/events';
import { readDataJobRecord, recordDataJobQueued, restoreDataJobQueue } from '../data/job-record';
import { recordQueued } from '../setup/record';
import type { ScenarioRunBody } from '../planning/scenarios';
import type { DataJobKind, RawTableName } from '../shared/data';

/** Must match the consumer's `queue` in manifest.yml. */
export const JOBS_QUEUE_KEY = 'qorren-jobs';

export type MigrationReason = 'LIFECYCLE' | 'SETUP_PAGE' | 'ADMIN_RETRY';

export type JobBody =
  | { type: 'MIGRATE_SCHEMA'; reason: MigrationReason }
  /** Phase 1 spike: see src/spikes/platform-check.ts. */
  | { type: 'PLATFORM_CHECK'; holdSeconds: number }
  /** Imports the bundled sample plant (src/sample) through the CSV import. */
  | { type: 'LOAD_SAMPLE_PLANT'; startedBy: string | null }
  /** Imports one uploaded CSV file; the file travels in the event (at most MAX_UPLOAD_BYTES). */
  | { type: 'IMPORT_CSV'; table: RawTableName; fileName: string; text: string; startedBy: string | null }
  /** Computes a disruption's scenarios (src/planning/scenarios.ts): a few IDs, never data. */
  | { type: 'COMPUTE_SCENARIOS'; disruptionId: string; scenarioIds: string[] };

export type DataJobBody = Extract<JobBody, { type: 'LOAD_SAMPLE_PLANT' | 'IMPORT_CSV' }>;

/**
 * Forge limits an event for a long-running consumer to 100 KB. The serialized body is checked against
 * this before it is pushed, leaving room for the platform's own fields.
 */
export const MAX_EVENT_BODY_BYTES = 99_000;

/**
 * One plant data job at a time per installation, so imports never interleave. Engine runs share the
 * key, so the engine never reads core data while an import is changing it.
 */
const DATA_CONCURRENCY = { key: 'qorren-data', limit: 1 };

/** Only one schema migration runs at a time per installation. */
const SCHEMA_CONCURRENCY = { key: 'schema-migration', limit: 1 };

const queue = new Queue<JobBody>({ key: JOBS_QUEUE_KEY });

/** Pushes a schema migration job and records when it was queued. */
export async function queueSchemaMigration(reason: MigrationReason, now: Date = new Date()): Promise<string> {
  const { jobId } = await queue.push({
    body: { type: 'MIGRATE_SCHEMA', reason },
    concurrency: SCHEMA_CONCURRENCY,
  });
  await recordQueued(now);
  return jobId;
}

/** Pushes the platform-check spike. One at a time, so two runs never share the spike tables. */
export async function queuePlatformCheck(holdSeconds: number): Promise<string> {
  const { jobId } = await queue.push({
    body: { type: 'PLATFORM_CHECK', holdSeconds },
    concurrency: { key: 'platform-check', limit: 1 },
  });
  return jobId;
}

export function dataJobKind(body: DataJobBody): DataJobKind {
  return body.type === 'LOAD_SAMPLE_PLANT' ? 'SAMPLE_PLANT' : 'CSV_UPLOAD';
}

/** Bytes of the body as the queue sends it. */
export function eventBodyBytes(body: JobBody): number {
  return Buffer.byteLength(JSON.stringify(body), 'utf8');
}

/**
 * Pushes a plant data job. The queued time is recorded first, so a consumer that starts at once never
 * looks older than its own request; if the push fails, the previous entry is put back.
 */
export async function queueDataJob(body: DataJobBody, now: Date = new Date()): Promise<string> {
  const previous = (await readDataJobRecord()).queue;
  await recordDataJobQueued(dataJobKind(body), now);
  try {
    const { jobId } = await queue.push({ body, concurrency: DATA_CONCURRENCY });
    return jobId;
  } catch (error) {
    await restoreDataJobQueue(previous);
    throw error;
  }
}

/** Pushes an engine run for scenarios already written as COMPUTING. */
export async function queueScenarioRun(body: ScenarioRunBody): Promise<void> {
  await queue.push({ body: { type: 'COMPUTE_SCENARIOS', disruptionId: body.disruptionId, scenarioIds: body.scenarioIds }, concurrency: DATA_CONCURRENCY });
}
