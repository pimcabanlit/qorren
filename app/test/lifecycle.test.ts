import { beforeEach, describe, expect, it, vi } from 'vitest';

const queueSchemaMigration = vi.fn();
vi.mock('../src/jobs/queue', () => ({ queueSchemaMigration }));

const { handler } = await import('../src/lifecycle');

describe('lifecycle trigger', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    queueSchemaMigration.mockReset();
  });

  it('queues the schema migration on install or upgrade', async () => {
    queueSchemaMigration.mockResolvedValue('job-1');
    await expect(handler({})).resolves.toBeUndefined();
    expect(queueSchemaMigration).toHaveBeenCalledWith('LIFECYCLE');
  });

  it('asks for a retry with a longer wait each time the queue push fails', async () => {
    queueSchemaMigration.mockRejectedValue(new Error('rate limited'));
    const first = await handler({});
    const third = await handler({ retryContext: { retryCount: 2 } });
    // InvocationErrors: the platform retries the trigger after retryAfter seconds.
    expect(first).toMatchObject({ retryOptions: { retryAfter: 5 } });
    expect(third).toMatchObject({ retryOptions: { retryAfter: 125 } });
  });
});
