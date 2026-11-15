import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsyncEvent } from '@forge/events';
import type { JobBody } from '../src/jobs/queue';

const applyMigrations = vi.fn();
const updateRunRecord = vi.fn();

vi.mock('../src/db/migrate', () => ({
  applyMigrations,
  schemaRunner: () => ({ run: vi.fn() }),
  LATEST_MIGRATION: 'v058_create_system_agent_step',
}));
vi.mock('../src/setup/record', () => ({ updateRunRecord: updateRunRecord }));

const { handler } = await import('../src/jobs/consumer');

function migrateEvent(retryCount?: number): AsyncEvent<JobBody> {
  return {
    body: { type: 'MIGRATE_SCHEMA', reason: 'LIFECYCLE' },
    queueName: 'qorren-jobs',
    jobId: 'job-1',
    eventId: 'event-1',
    retryContext: retryCount === undefined ? undefined : { retryCount, retryReason: 'x', retryData: {} },
  };
}

describe('jobs consumer, schema migration', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    applyMigrations.mockReset();
    updateRunRecord.mockReset();
  });

  it('records the finished schema version and clears any old error when the migration succeeds', async () => {
    applyMigrations.mockResolvedValue(['v001_create_raw_plant']);
    await expect(handler(migrateEvent())).resolves.toBeUndefined();
    const last = updateRunRecord.mock.calls.at(-1)![0];
    expect(last).toMatchObject({
      finishedAt: expect.any(String),
      schemaVersion: 'v058_create_system_agent_step',
      lastError: undefined,
      failedAt: undefined,
    });
  });

  it('asks the platform to retry a failed migration while retries remain', async () => {
    applyMigrations.mockRejectedValue(new Error('DDL rate limit'));
    const result = await handler(migrateEvent(2));
    // An InvocationError: the platform retries the event after retryAfter seconds.
    expect(result).toMatchObject({ retryOptions: { retryAfter: 60 } });
    expect(updateRunRecord.mock.calls.some(([c]) => 'lastError' in c && c.lastError)).toBe(false);
  });

  it('records the failure for the screens once the retries are used up', async () => {
    applyMigrations.mockRejectedValue(new Error('DDL rate limit'));
    await expect(handler(migrateEvent(3))).resolves.toBeUndefined();
    expect(updateRunRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ lastError: 'Error: DDL rate limit', failedAt: expect.any(String) }),
    );
  });

  it('drops a job type it does not know without retrying', async () => {
    const event = { ...migrateEvent(), body: { type: 'SOMETHING_NEW' } } as unknown as AsyncEvent<JobBody>;
    await expect(handler(event)).resolves.toBeUndefined();
    expect(applyMigrations).not.toHaveBeenCalled();
  });
});
