// The engine job in the consumer: runs the scenarios, asks the platform to retry when the database
// fails, and marks the scenarios FAILED once retries are used up.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsyncEvent } from '@forge/events';
import type { JobBody } from '../src/jobs/queue';

const computeScenarios = vi.fn();
const failScenarios = vi.fn();
vi.mock('../src/planning/scenarios', () => ({ computeScenarios, failScenarios }));

const { handler } = await import('../src/jobs/consumer');

const body: JobBody = { type: 'COMPUTE_SCENARIOS', disruptionId: 'd-1', scenarioIds: ['s-1', 's-2'] };
function event(retryCount?: number): AsyncEvent<JobBody> {
  return { body, queueName: 'qorren-jobs', jobId: 'job-1', eventId: 'event-1', retryContext: retryCount === undefined ? undefined : { retryCount, retryReason: 'x', retryData: {} } };
}

describe('jobs consumer, engine runs', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    computeScenarios.mockReset();
    failScenarios.mockReset();
  });

  it('computes the scenarios of the job', async () => {
    computeScenarios.mockResolvedValue(2);
    await expect(handler(event())).resolves.toBeUndefined();
    expect(computeScenarios.mock.calls[0][1]).toEqual(body);
    expect(failScenarios).not.toHaveBeenCalled();
  });

  it('asks for a retry twice, then marks the scenarios FAILED', async () => {
    computeScenarios.mockRejectedValue(new Error('connection reset'));
    expect(await handler(event(0))).toMatchObject({ retryOptions: { retryAfter: 30 } });
    expect(await handler(event(1))).toMatchObject({ retryOptions: { retryAfter: 30 } });
    expect(failScenarios).not.toHaveBeenCalled();
    await expect(handler(event(2))).resolves.toBeUndefined();
    expect(failScenarios.mock.calls[0].slice(1)).toEqual([body, 'Error: connection reset', expect.any(Date)]);
  });
});
