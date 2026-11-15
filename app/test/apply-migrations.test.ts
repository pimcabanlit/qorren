import { describe, expect, it } from 'vitest';
import { applyMigrations, type ApplyOptions, type RunnerLike } from '../src/db/migrate';

// A fake clock and runner: each run() either applies some names or throws, in the order given.
function setup(outcomes: (string[] | Error)[], deadlineAfterMs: number) {
  let now = 0;
  const calls: number[] = [];
  const runner: RunnerLike = {
    async run() {
      calls.push(now);
      const next = outcomes.shift();
      if (next === undefined) throw new Error('run() called more often than expected');
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const lines: string[] = [];
  const opts: ApplyOptions = {
    deadlineMs: deadlineAfterMs,
    retryDelayMs: 20_000,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    log: (line) => lines.push(line),
  };
  return { runner, opts, calls, lines };
}

describe('applyMigrations', () => {
  it('returns the names applied when the first run succeeds', async () => {
    const { runner, opts } = setup([['v001_create_a', 'v002_create_b']], 60_000);
    await expect(applyMigrations(runner, opts)).resolves.toEqual(['v001_create_a', 'v002_create_b']);
  });

  it('retries after a rate-limit error and keeps what each attempt applied', async () => {
    const limit = new Error('DDL rate limit exceeded');
    const { runner, opts, calls } = setup([limit, ['v001_create_a']], 600_000);
    // The first attempt fails outright; the second succeeds.
    await expect(applyMigrations(runner, opts)).resolves.toEqual(['v001_create_a']);
    expect(calls).toEqual([0, 20_000]);
  });

  it('stops retrying at the deadline and throws the last error', async () => {
    const { runner, opts, calls, lines } = setup([new Error('one'), new Error('two'), new Error('three')], 35_000);
    await expect(applyMigrations(runner, opts)).rejects.toThrow('two');
    expect(calls).toEqual([0, 20_000]);
    expect(lines.at(-1)).toContain('gave up after attempt 2');
  });
});
