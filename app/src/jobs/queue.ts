// The app's one background queue. The consumer (src/jobs/consumer.ts) runs each job with a
// 15-minute limit, which is what migrations, imports and engine runs need.

import { Queue } from '@forge/events';
import { recordQueued } from '../setup/record';

/** Must match the consumer's `queue` in manifest.yml. */
export const JOBS_QUEUE_KEY = 'qorren-jobs';

export type MigrationReason = 'LIFECYCLE' | 'SETUP_PAGE' | 'ADMIN_RETRY';

export type JobBody =
  | { type: 'MIGRATE_SCHEMA'; reason: MigrationReason }
  /** Phase 1 spike: see src/spikes/platform-check.ts. */
  | { type: 'PLATFORM_CHECK'; holdSeconds: number };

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
