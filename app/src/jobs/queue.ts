// The app's one background queue. The consumer (src/jobs/consumer.ts) runs each job with a
// 15-minute limit, which is what migrations, imports and engine runs need.

import { Queue } from '@forge/events';
import { recordQueued } from '../setup/record';

/** Must match the consumer's `queue` in manifest.yml. */
export const JOBS_QUEUE_KEY = 'qorren-jobs';

export type MigrationReason = 'LIFECYCLE' | 'SETUP_PAGE' | 'ADMIN_RETRY';

export type JobBody = { type: 'MIGRATE_SCHEMA'; reason: MigrationReason };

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
