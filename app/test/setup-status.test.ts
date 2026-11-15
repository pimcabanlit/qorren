import { describe, expect, it } from 'vitest';
import {
  MANUAL_RETRY_GAP_MS,
  REQUEUE_AFTER_MS,
  canRetryNow,
  computeSetupStatus,
  describeError,
  shouldRequeue,
} from '../src/setup/status';
import type { SetupRecord } from '../src/setup/record';

const TABLES = ['raw_a', 'core_b', 'fact_c'];
const LATEST = 'v003_create_fact_c';
const T0 = Date.parse('2026-11-15T08:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const status = (existing: string[] | null, record: SetupRecord) =>
  computeSetupStatus(TABLES, LATEST, existing, record);

describe('computeSetupStatus', () => {
  it('is setting up with nothing done when the tables cannot be listed yet', () => {
    expect(status(null, {})).toEqual({ state: 'SETTING_UP', tablesReady: 0, tablesTotal: 3 });
  });

  it('counts only the tables this version defines', () => {
    expect(status(['raw_a', '__migrations', 'other'], {})).toEqual({ state: 'SETTING_UP', tablesReady: 1, tablesTotal: 3 });
  });

  it('is not ready just because every table exists, until a run has finished', () => {
    expect(status(TABLES, {}).state).toBe('SETTING_UP');
  });

  it('is ready once a run finished with the latest migration, even with an old error recorded', () => {
    const record = { schemaVersion: LATEST, lastError: 'old', failedAt: iso(T0) };
    expect(status([], record)).toEqual({ state: 'READY', tablesReady: 3, tablesTotal: 3 });
  });

  it('is setting up again when a newer version adds a migration', () => {
    expect(status(TABLES, { schemaVersion: 'v002_create_core_b' }).state).toBe('SETTING_UP');
  });

  it('is failed when the last run failed after it was queued', () => {
    const record = { queuedAt: iso(T0), lastError: 'SQL error', failedAt: iso(T0 + 1000) };
    expect(status(['raw_a'], record)).toEqual({ state: 'FAILED', tablesReady: 1, tablesTotal: 3, error: 'SQL error' });
  });

  it('is setting up again once a new run is queued after a failure', () => {
    const record = { queuedAt: iso(T0 + 5000), lastError: 'SQL error', failedAt: iso(T0) };
    expect(status([], record).state).toBe('SETTING_UP');
  });
});

describe('shouldRequeue', () => {
  const settingUp = status([], {});

  it('queues when setup is unfinished and nothing was ever queued', () => {
    expect(shouldRequeue(settingUp, {}, T0)).toBe(true);
  });

  it('waits while a queued run may still be running', () => {
    expect(shouldRequeue(settingUp, { queuedAt: iso(T0) }, T0 + REQUEUE_AFTER_MS)).toBe(false);
  });

  it('queues again once a queued run must have ended', () => {
    expect(shouldRequeue(settingUp, { queuedAt: iso(T0) }, T0 + REQUEUE_AFTER_MS + 1)).toBe(true);
  });

  it('never queues when setup is ready', () => {
    expect(shouldRequeue(status([], { schemaVersion: LATEST }), {}, T0)).toBe(false);
  });

  it('never queues by itself after a failure; an admin runs setup again', () => {
    const record = { lastError: 'x', failedAt: iso(T0) };
    expect(shouldRequeue(status([], record), record, T0 + REQUEUE_AFTER_MS * 10)).toBe(false);
  });
});

describe('canRetryNow', () => {
  it('ignores a retry within a minute of the last queued run', () => {
    expect(canRetryNow({ queuedAt: iso(T0) }, T0 + MANUAL_RETRY_GAP_MS)).toBe(false);
    expect(canRetryNow({ queuedAt: iso(T0) }, T0 + MANUAL_RETRY_GAP_MS + 1)).toBe(true);
    expect(canRetryNow({}, T0)).toBe(true);
  });
});

describe('describeError', () => {
  it('keeps the error name and message', () => {
    expect(describeError(new TypeError('bad'))).toBe('TypeError: bad');
  });

  it('cuts long text to 300 characters', () => {
    expect(describeError('x'.repeat(500))).toHaveLength(300);
  });
});
