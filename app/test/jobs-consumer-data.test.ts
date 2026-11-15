import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsyncEvent } from '@forge/events';
import type { JobBody } from '../src/jobs/queue';

const runDataJob = vi.fn();
const writeDataRun = vi.fn();
vi.mock('../src/data/job', () => ({ runDataJob }));
vi.mock('../src/data/job-record', () => ({ writeDataRun }));

const { handler } = await import('../src/jobs/consumer');
const { SAMPLE_PLANT_FILES } = await import('../src/sample/files.generated');

function event(body: JobBody, retryCount?: number): AsyncEvent<JobBody> {
  return {
    body,
    queueName: 'qorren-jobs',
    jobId: 'job-1',
    eventId: 'event-1',
    retryContext: retryCount === undefined ? undefined : { retryCount, retryReason: 'x', retryData: {} },
  };
}
const result = { table: 'raw_item', fileName: 'item.csv', outcome: 'IMPORTED', received: 1, accepted: 1, rejected: 0, warnings: 0 };

describe('jobs consumer, plant data', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    runDataJob.mockReset();
    writeDataRun.mockReset();
  });

  it('loads every bundled sample file as source SAMPLE and records the results', async () => {
    runDataJob.mockResolvedValue([result]);
    await expect(handler(event({ type: 'LOAD_SAMPLE_PLANT', startedBy: 'acc-1' }))).resolves.toBeUndefined();
    const [, files, options] = runDataJob.mock.calls[0];
    expect(files).toHaveLength(SAMPLE_PLANT_FILES.length);
    expect(options).toMatchObject({ sourceSystem: 'SAMPLE', startedBy: 'acc-1' });
    expect(writeDataRun).toHaveBeenLastCalledWith({ startedAt: expect.any(String), finishedAt: expect.any(String), results: [result] });
  });

  it('imports an uploaded file as source CSV', async () => {
    runDataJob.mockResolvedValue([result]);
    await handler(event({ type: 'IMPORT_CSV', table: 'raw_item', fileName: 'item.csv', text: 'a\n', startedBy: null }));
    const [, files, options] = runDataJob.mock.calls[0];
    expect(files).toEqual([{ table: 'raw_item', fileName: 'item.csv', text: 'a\n' }]);
    expect(options.sourceSystem).toBe('CSV');
  });

  it('asks the platform to retry when the database fails, then records the failure once retries are used up', async () => {
    runDataJob.mockRejectedValue(new Error('connection reset'));
    expect(await handler(event({ type: 'LOAD_SAMPLE_PLANT', startedBy: null }, 1))).toMatchObject({ retryOptions: { retryAfter: 30 } });
    expect(writeDataRun.mock.calls.some(([run]) => run.error)).toBe(false);
    await expect(handler(event({ type: 'LOAD_SAMPLE_PLANT', startedBy: null }, 2))).resolves.toBeUndefined();
    expect(writeDataRun).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'Error: connection reset', failedAt: expect.any(String) }));
  });
});
