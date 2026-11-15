// The data job record: small Forge KVS entries that say when the plant data job (sample load or CSV
// import) was queued, started and finished, with each file's result. Split by writer like the setup
// record (src/setup/record.ts): resolvers write only the queue entry, and only the consumer, which
// runs one data job at a time, writes the run entry.

import { kvs } from '@forge/kvs';
import type { DataJobKind, FileImportResult } from '../shared/data';

export interface DataQueueEntry {
  /** ISO time the job was last pushed. */
  queuedAt?: string;
  kind?: DataJobKind;
}

export interface DataRunEntry {
  /** ISO time a consumer last started the job. */
  startedAt?: string;
  /** ISO time it last finished. */
  finishedAt?: string;
  /** Files done so far in the current or last run. */
  results?: FileImportResult[];
  /** The last failure, short and without secrets or Forge context. */
  error?: string;
  failedAt?: string;
}

export interface DataJobRecord {
  queue: DataQueueEntry;
  run: DataRunEntry;
}

const QUEUE_KEY = 'qorren:data:queue';
const RUN_KEY = 'qorren:data:run';

export async function readDataJobRecord(): Promise<DataJobRecord> {
  const [queue, run] = await Promise.all([kvs.get<DataQueueEntry>(QUEUE_KEY), kvs.get<DataRunEntry>(RUN_KEY)]);
  return { queue: queue ?? {}, run: run ?? {} };
}

/** Written by whoever pushes a data job. */
export async function recordDataJobQueued(kind: DataJobKind, at: Date): Promise<void> {
  await kvs.set<DataQueueEntry>(QUEUE_KEY, { queuedAt: at.toISOString(), kind });
}

/** Puts back the queue entry as it was before a push that failed. */
export async function restoreDataJobQueue(previous: DataQueueEntry): Promise<void> {
  if (previous.queuedAt) await kvs.set<DataQueueEntry>(QUEUE_KEY, previous);
  else await kvs.delete(QUEUE_KEY);
}

/** Written only by the consumer: replaces the run entry. */
export async function writeDataRun(run: DataRunEntry): Promise<void> {
  await kvs.set<DataRunEntry>(RUN_KEY, run);
}
