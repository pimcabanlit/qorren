// Pure rules for the data job's status, kept apart from Forge APIs so they can be unit tested.

import { REQUEUE_AFTER_MS } from '../setup/status';
import type { DataJobStatus } from '../shared/data';
import type { DataJobRecord } from './job-record';

/**
 * A job runs for at most 15 minutes, so one queued or started longer ago than this (16 minutes) and
 * not finished has died, and a new one may start.
 */
export const DATA_JOB_STALE_MS = REQUEUE_AFTER_MS;

export function computeDataJobStatus(record: DataJobRecord, nowMs: number): DataJobStatus {
  const { queue, run } = record;
  const results = run.results ?? [];
  if (!queue.queuedAt) return { state: 'IDLE', results: [] };
  const base = { kind: queue.kind, queuedAt: queue.queuedAt, startedAt: run.startedAt, results };

  // ISO times in UTC compare as text.
  const startedSinceQueued = run.startedAt !== undefined && run.startedAt >= queue.queuedAt;
  if (!startedSinceQueued) {
    if (nowMs - Date.parse(queue.queuedAt) > DATA_JOB_STALE_MS) {
      return { ...base, state: 'FAILED', startedAt: undefined, results: [], error: 'The job was queued but did not start. Try again.' };
    }
    return { ...base, state: 'QUEUED', startedAt: undefined, results: [] };
  }
  const startedAt = run.startedAt!;
  if (run.failedAt !== undefined && run.failedAt >= startedAt) {
    return { ...base, state: 'FAILED', finishedAt: run.failedAt, error: run.error ?? 'The job failed.' };
  }
  if (run.finishedAt !== undefined && run.finishedAt >= startedAt) {
    return { ...base, state: 'FINISHED', finishedAt: run.finishedAt };
  }
  if (nowMs - Date.parse(startedAt) > DATA_JOB_STALE_MS) {
    return { ...base, state: 'FAILED', error: 'The job stopped before it finished. Try again; files already imported are skipped.' };
  }
  return { ...base, state: 'RUNNING' };
}

/** A new job may be queued unless one is queued or running. */
export function canStartDataJob(status: DataJobStatus): boolean {
  return status.state !== 'QUEUED' && status.state !== 'RUNNING';
}
