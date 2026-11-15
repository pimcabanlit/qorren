// How the admin page and the overview read the data job record (src/data/job-status.ts).

import { describe, expect, it } from 'vitest';
import { canStartDataJob, computeDataJobStatus, DATA_JOB_STALE_MS } from '../../src/data/job-status';

const at = (iso: string) => Date.parse(iso);
const queued = { queuedAt: '2026-11-15T09:00:00.000Z', kind: 'SAMPLE_PLANT' as const };

describe('data job status', () => {
  it('is idle before any job, and a job can start', () => {
    const status = computeDataJobStatus({ queue: {}, run: {} }, at('2026-11-15T09:00:00Z'));
    expect(status).toEqual({ state: 'IDLE', results: [] });
    expect(canStartDataJob(status)).toBe(true);
  });

  it('is queued until the consumer starts, ignoring an older run, and blocks a second job', () => {
    const status = computeDataJobStatus(
      { queue: queued, run: { startedAt: '2026-11-14T09:00:00.000Z', finishedAt: '2026-11-14T09:01:00.000Z', results: [] } },
      at('2026-11-15T09:01:00Z'),
    );
    expect(status.state).toBe('QUEUED');
    expect(status.results).toEqual([]);
    expect(canStartDataJob(status)).toBe(false);
  });

  it('is running once started, then finished or failed', () => {
    const run = { startedAt: '2026-11-15T09:00:05.000Z', results: [] };
    expect(computeDataJobStatus({ queue: queued, run }, at('2026-11-15T09:01:00Z')).state).toBe('RUNNING');
    expect(computeDataJobStatus({ queue: queued, run: { ...run, finishedAt: '2026-11-15T09:01:00.000Z' } }, at('2026-11-15T09:02:00Z')).state).toBe('FINISHED');
    const failed = computeDataJobStatus({ queue: queued, run: { ...run, error: 'Error: boom', failedAt: '2026-11-15T09:01:00.000Z' } }, at('2026-11-15T09:02:00Z'));
    expect(failed).toMatchObject({ state: 'FAILED', error: 'Error: boom' });
  });

  it('treats a job that never started or never finished within 16 minutes as failed, so a new one can start', () => {
    const late = at('2026-11-15T09:00:00Z') + DATA_JOB_STALE_MS + 1;
    expect(computeDataJobStatus({ queue: queued, run: {} }, late)).toMatchObject({ state: 'FAILED' });
    const stuck = computeDataJobStatus({ queue: queued, run: { startedAt: '2026-11-15T09:00:00.000Z' } }, late);
    expect(stuck.state).toBe('FAILED');
    expect(canStartDataJob(stuck)).toBe(true);
  });
});
