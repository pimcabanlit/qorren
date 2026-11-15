import { describe, expect, it } from 'vitest';
import {
  OPERATIONS_PER_ORDER,
  ORDER_COUNT,
  placeholders,
  planOperations,
  runPlatformCheck,
  sqlDateTime,
  type Execute,
} from '../src/spikes/platform-check';

function fakeClock() {
  let t = Date.UTC(2026, 10, 15, 8, 0, 0);
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
}

let counter = 0;
const newId = () => `id-${(counter += 1)}`;

/** A stand-in for Forge SQL that answers the spike's reads the way the real tables would. */
function fakeDatabase(overrides: { failOn?: RegExp } = {}) {
  const queries: string[] = [];
  let upserts = 0;
  let orders: string[] = [];
  let operations = 0;
  const execute: Execute = async (query, params) => {
    queries.push(query);
    if (overrides.failOn?.test(query)) throw new Error('SQL_EXECUTION_ERROR: blocked by query policy');
    if (query.startsWith('INSERT INTO schedule_kpi') && query.includes('ON DUPLICATE KEY')) upserts += 1;
    if (query.startsWith('SELECT kpi_value')) return { rows: [{ kpi_value: String(upserts) }] };
    if (query.startsWith('INSERT INTO raw_production_order')) {
      orders = params.filter((_, i) => i % 13 === 6) as string[];
    }
    if (query.startsWith('SELECT order_number')) return { rows: orders.map((order_number) => ({ order_number })) };
    if (query.startsWith('INSERT INTO schedule_operation')) operations += params.length / 13;
    if (query.startsWith('SELECT schedule_operation_id')) return { rows: new Array(operations).fill({}) };
    if (query.startsWith('DELETE')) return { rows: { affectedRows: 1 } };
    return { rows: [] };
  };
  return { execute, queries };
}

describe('platform check helpers', () => {
  it('writes MySQL DATETIME text in UTC', () => {
    expect(sqlDateTime(Date.UTC(2026, 11, 8, 14, 0, 5))).toBe('2026-12-08 14:00:05');
  });

  it('builds placeholders for a multi-row insert', () => {
    expect(placeholders(2, 3)).toBe('(?, ?, ?), (?, ?, ?)');
  });

  it('plans every operation after its predecessor and never overlaps a work centre', () => {
    const ops = planOperations(['A', 'B', 'C'], 0, newId);
    expect(ops).toHaveLength(3 * OPERATIONS_PER_ORDER);
    for (const order of ['A', 'B', 'C']) {
      const own = ops.filter((o) => o.orderId === order);
      for (let i = 1; i < own.length; i += 1) expect(own[i].start).toBeGreaterThanOrEqual(own[i - 1].end);
    }
    const byCenter = new Map<string, typeof ops>();
    for (const op of ops) byCenter.set(op.workCenter, [...(byCenter.get(op.workCenter) ?? []), op]);
    for (const list of byCenter.values()) {
      const sorted = [...list].sort((a, b) => a.start - b.start);
      for (let i = 1; i < sorted.length; i += 1) expect(sorted[i].start).toBeGreaterThanOrEqual(sorted[i - 1].end);
    }
  });
});

describe('runPlatformCheck', () => {
  it('reports every step ok when the database answers as expected', async () => {
    const clock = fakeClock();
    const db = fakeDatabase();
    const steps = await runPlatformCheck({ ...clock, execute: db.execute, holdSeconds: 0, log: () => {}, newId });
    expect(steps.every((s) => s.ok)).toBe(true);
    expect(steps.map((s) => s.name)).toContain('Engine-sized run, total');
    expect(steps.find((s) => s.name.startsWith('Read the schedule'))?.detail).toBe(
      `${ORDER_COUNT * OPERATIONS_PER_ORDER} operations`,
    );
  });

  it('writes the 150 operations in three multi-row inserts', async () => {
    const db = fakeDatabase();
    await runPlatformCheck({ ...fakeClock(), execute: db.execute, holdSeconds: 0, log: () => {}, newId });
    expect(db.queries.filter((q) => q.startsWith('INSERT INTO schedule_operation'))).toHaveLength(3);
  });

  it('records a refused upsert as a failed step and still runs the rest', async () => {
    const db = fakeDatabase({ failOn: /ON DUPLICATE KEY/ });
    const steps = await runPlatformCheck({ ...fakeClock(), execute: db.execute, holdSeconds: 0, log: () => {}, newId });
    const upsert = steps.find((s) => s.name.startsWith('Upsert'));
    expect(upsert).toMatchObject({ ok: false, detail: 'Error: SQL_EXECUTION_ERROR: blocked by query policy' });
    expect(steps.find((s) => s.name === 'Engine-sized run, total')?.ok).toBe(true);
  });

  it('deletes the spike rows even when the engine run fails', async () => {
    const db = fakeDatabase({ failOn: /^INSERT INTO schedule_operation/ });
    const steps = await runPlatformCheck({ ...fakeClock(), execute: db.execute, holdSeconds: 0, log: () => {}, newId });
    expect(steps.some((s) => s.name === 'Engine-sized run, total')).toBe(false);
    expect(steps.at(-1)).toMatchObject({ name: 'Delete the spike rows', ok: true });
    expect(db.queries.filter((q) => q.startsWith('DELETE'))).toHaveLength(4);
  });

  it('keeps running SQL every 15 seconds for the hold time', async () => {
    const db = fakeDatabase();
    const steps = await runPlatformCheck({ ...fakeClock(), execute: db.execute, holdSeconds: 180, log: () => {}, newId });
    expect(steps.find((s) => s.name.startsWith('Stay busy'))).toMatchObject({ ok: true, ms: 180_000 });
    expect(db.queries.filter((q) => q.startsWith('SELECT COUNT(*)'))).toHaveLength(12);
  });
});
