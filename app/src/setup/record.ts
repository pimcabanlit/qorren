// The setup record: small Forge KVS entries that say when the schema migration was last queued,
// started and finished, and the last error. SQL can't hold this, because the tables it describes may
// not exist yet.
//
// KVS has no transactions here, so the record is split by writer: resolvers and the lifecycle trigger
// only write the queue entry, and only the consumer (one migration at a time) writes the run entry.
// Neither can overwrite what the other wrote.

import { kvs } from '@forge/kvs';

interface QueueEntry {
  /** ISO time the migration job was last pushed to the queue. */
  queuedAt?: string;
}

interface RunEntry {
  /** ISO time a consumer last started the migration. */
  startedAt?: string;
  /** ISO time the migration last finished with every table created. */
  finishedAt?: string;
  /**
   * Name of the last migration in the list when a run last finished, such as `v058_create_...`.
   * Setup is complete when this equals the last migration of the running app version.
   */
  schemaVersion?: string;
  /** The last failure, short and without secrets or Forge context. Cleared on success. */
  lastError?: string;
  /** ISO time of lastError. A run queued after this time means setup is being tried again. */
  failedAt?: string;
}

export type SetupRecord = QueueEntry & RunEntry;

const QUEUE_KEY = 'qorren:setup:queue';
const RUN_KEY = 'qorren:setup:run';

export async function readSetupRecord(): Promise<SetupRecord> {
  const [queued, run] = await Promise.all([kvs.get<QueueEntry>(QUEUE_KEY), kvs.get<RunEntry>(RUN_KEY)]);
  return { ...(run ?? {}), ...(queued ?? {}) };
}

/** Written by whoever pushes a migration job. */
export async function recordQueued(at: Date): Promise<void> {
  await kvs.set<QueueEntry>(QUEUE_KEY, { queuedAt: at.toISOString() });
}

/** Written only by the consumer. Merges `changes` into the run entry; undefined removes a field. */
export async function updateRunRecord(changes: RunEntry): Promise<void> {
  const merged: RunEntry = { ...((await kvs.get<RunEntry>(RUN_KEY)) ?? {}), ...changes };
  for (const key of Object.keys(merged) as (keyof RunEntry)[]) {
    if (merged[key] === undefined) delete merged[key];
  }
  await kvs.set(RUN_KEY, merged);
}
