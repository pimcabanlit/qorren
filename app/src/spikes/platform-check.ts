// Phase 1 spike (build-plan.md, task 4): answers two Forge SQL questions on a real installation.
//   1. Does the Forge SQL query policy allow INSERT ... ON DUPLICATE KEY UPDATE?
//   2. Can a queue consumer run for minutes with SQL calls inside, and how long does an engine-sized
//      run (30 orders, 150 scheduled operations) take for its reads and writes?
// Every row it writes carries a spike id and is deleted before it finishes, also when a step fails.
// The answers are recorded in docs/forge-setup.md; this code goes once Phase 3 has the real engine.

import type { PlatformCheckStep } from '../shared/platform-check';

/** Runs one parameterised statement. Injected so tests can run without Forge. */
export type Execute = (query: string, params: unknown[]) => Promise<{ rows: unknown }>;

export interface PlatformCheckOptions {
  execute: Execute;
  /** How long to keep the consumer busy with periodic SQL, to show a minutes-long run works. */
  holdSeconds: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  /** A fresh id, such as crypto.randomUUID(). */
  newId: () => string;
}

export const ORDER_COUNT = 30;
export const OPERATIONS_PER_ORDER = 5;
const WORK_CENTERS = ['WC-CUT', 'WC-WELD', 'WC-PAINT'];
const INSERT_BATCH_ROWS = 50;
const HOLD_PING_MS = 15_000;

/** MySQL DATETIME text for a UTC time. */
export function sqlDateTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function message(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.slice(0, 300);
}

/** Builds `(?, ?, ...), (?, ?, ...)` for a multi-row insert. */
export function placeholders(rowCount: number, columnCount: number): string {
  const row = `(${new Array(columnCount).fill('?').join(', ')})`;
  return new Array(rowCount).fill(row).join(', ');
}

interface PlannedOperation {
  id: string;
  orderId: string;
  sequenceNo: number;
  workCenter: string;
  start: number;
  end: number;
  runMinutes: number;
}

/**
 * A stand-in for the engine's CPU work: a greedy forward schedule of every order's operations over
 * three work centres. The real scheduler comes in Phase 3; this only gives the run realistic shape.
 */
export function planOperations(orderIds: string[], startMs: number, newId: () => string): PlannedOperation[] {
  const centerFreeAt = new Map(WORK_CENTERS.map((wc) => [wc, startMs]));
  const operations: PlannedOperation[] = [];
  orderIds.forEach((orderId, orderIndex) => {
    let previousEnd = startMs;
    for (let seq = 1; seq <= OPERATIONS_PER_ORDER; seq += 1) {
      const workCenter = WORK_CENTERS[(orderIndex + seq) % WORK_CENTERS.length];
      const runMinutes = 30 + ((orderIndex * 7 + seq * 11) % 60);
      const start = Math.max(previousEnd, centerFreeAt.get(workCenter) ?? startMs);
      const end = start + runMinutes * 60_000;
      centerFreeAt.set(workCenter, end);
      previousEnd = end;
      operations.push({ id: newId(), orderId, sequenceNo: seq * 10, workCenter, start, end, runMinutes });
    }
  });
  return operations;
}

/** Runs the checks in order and always tries to clean up. Never throws: failures become steps. */
export async function runPlatformCheck(opts: PlatformCheckOptions): Promise<PlatformCheckStep[]> {
  const steps: PlatformCheckStep[] = [];
  const spikeId = `spike-${opts.newId()}`;
  const scenarioId = spikeId.slice(0, 64);

  async function step(name: string, work: () => Promise<string>): Promise<boolean> {
    const started = opts.now();
    try {
      const detail = await work();
      steps.push({ name, ok: true, ms: opts.now() - started, detail });
      opts.log(`${name}: ok in ${opts.now() - started} ms (${detail})`);
      return true;
    } catch (error) {
      steps.push({ name, ok: false, ms: opts.now() - started, detail: message(error) });
      opts.log(`${name}: FAILED after ${opts.now() - started} ms (${message(error)})`);
      return false;
    }
  }

  const runStarted = opts.now();
  const nowText = sqlDateTime(runStarted);

  // 1. Upsert under the query policy: the second insert hits the unique key (scenario_id, kpi_name).
  await step('Upsert with ON DUPLICATE KEY UPDATE', async () => {
    const upsert =
      'INSERT INTO schedule_kpi (schedule_kpi_id, scenario_id, kpi_name, kpi_value, unit, calculated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE kpi_value = kpi_value + 1';
    await opts.execute(upsert, [opts.newId(), scenarioId, 'spike_upsert', 1, 'count', nowText]);
    await opts.execute(upsert, [opts.newId(), scenarioId, 'spike_upsert', 1, 'count', nowText]);
    const { rows } = await opts.execute(
      'SELECT kpi_value FROM schedule_kpi WHERE scenario_id = ? AND kpi_name = ?',
      [scenarioId, 'spike_upsert'],
    );
    const list = rows as Array<{ kpi_value: string | number }>;
    if (list.length !== 1 || Number(list[0].kpi_value) !== 2) {
      throw new Error(`Expected one row with value 2, got ${JSON.stringify(list)}`);
    }
    return 'allowed: the second insert updated the existing row (value 2)';
  });

  // 2. An engine-sized run: write the inputs, read them back, plan, write the output, read it back.
  const orderIds = Array.from({ length: ORDER_COUNT }, (_, i) => `${spikeId}-PO${String(i + 1).padStart(2, '0')}`);
  const engineStarted = opts.now();
  let engineOk = await step(`Write ${ORDER_COUNT} orders (one multi-row insert)`, async () => {
    const columns = [
      'raw_row_id', 'import_batch_id', 'source_system', 'source_record_id', 'ingested_at', 'plant_id',
      'order_number', 'item_id', 'order_qty', 'completed_qty', 'due_date', 'priority', 'status',
    ];
    const params = orderIds.flatMap((orderId, i) => [
      opts.newId(), spikeId, 'SPIKE', orderId, nowText, 'SPIKE-PLANT', orderId, 'SPIKE-ITEM',
      100 + i, 0, sqlDateTime(runStarted + (i + 1) * 3_600_000), (i % 3) + 1, 'RELEASED',
    ]);
    await opts.execute(
      `INSERT INTO raw_production_order (${columns.join(', ')}) VALUES ${placeholders(orderIds.length, columns.length)}`,
      params,
    );
    return `${orderIds.length} rows`;
  });

  let planned: PlannedOperation[] = [];
  if (engineOk) {
    engineOk = await step('Read the orders back and plan them', async () => {
      const { rows } = await opts.execute(
        'SELECT order_number, due_date, priority FROM raw_production_order WHERE import_batch_id = ? ORDER BY due_date',
        [spikeId],
      );
      const list = rows as Array<{ order_number: string }>;
      planned = planOperations(list.map((r) => r.order_number), runStarted, opts.newId);
      return `${list.length} orders read, ${planned.length} operations planned`;
    });
  }

  if (engineOk) {
    engineOk = await step(`Write the schedule (multi-row inserts of ${INSERT_BATCH_ROWS})`, async () => {
      await opts.execute(
        'INSERT INTO schedule_scenario (scenario_id, plant_id, scenario_name, scenario_type, trigger_type, ' +
          'planning_start, planning_end, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [scenarioId, 'SPIKE-PLANT', 'Platform check', 'ALTERNATIVE', 'MANUAL', nowText,
          sqlDateTime(runStarted + 14 * 86_400_000), 'COMPUTING', nowText],
      );
      const columns = [
        'schedule_operation_id', 'scenario_id', 'production_order_id', 'routing_operation_id', 'work_center_id',
        'sequence_no', 'scheduled_start', 'scheduled_end', 'setup_minutes', 'changeover_minutes', 'run_minutes',
        'operation_status', 'created_at',
      ];
      let statements = 1;
      for (let i = 0; i < planned.length; i += INSERT_BATCH_ROWS) {
        const batch = planned.slice(i, i + INSERT_BATCH_ROWS);
        const params = batch.flatMap((op) => [
          op.id, scenarioId, op.orderId.slice(0, 64), `SPIKE-OP${op.sequenceNo}`, op.workCenter, op.sequenceNo,
          sqlDateTime(op.start), sqlDateTime(op.end), 0, 0, op.runMinutes, 'PLANNED', nowText,
        ]);
        await opts.execute(
          `INSERT INTO schedule_operation (${columns.join(', ')}) VALUES ${placeholders(batch.length, columns.length)}`,
          params,
        );
        statements += 1;
      }
      const makespan = Math.max(...planned.map((op) => op.end)) - runStarted;
      await opts.execute(
        'INSERT INTO schedule_kpi (schedule_kpi_id, scenario_id, kpi_name, kpi_value, unit, calculated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [opts.newId(), scenarioId, 'makespan_minutes', Math.round(makespan / 60_000), 'minutes', nowText],
      );
      await opts.execute('UPDATE schedule_scenario SET status = ?, is_feasible = ? WHERE scenario_id = ?', [
        'COMPUTED', true, scenarioId,
      ]);
      return `${planned.length} operations in ${statements + 2} statements`;
    });
  }

  if (engineOk) {
    engineOk = await step('Read the schedule back by index', async () => {
      const { rows } = await opts.execute(
        'SELECT schedule_operation_id FROM schedule_operation WHERE scenario_id = ? ORDER BY scheduled_start',
        [scenarioId],
      );
      const count = (rows as unknown[]).length;
      if (count !== planned.length) throw new Error(`Read ${count} operations, wrote ${planned.length}`);
      return `${count} operations`;
    });
  }
  if (engineOk) {
    steps.push({
      name: 'Engine-sized run, total',
      ok: true,
      ms: opts.now() - engineStarted,
      detail: `${ORDER_COUNT} orders, ${planned.length} operations`,
    });
  }

  // 3. Hold the consumer for minutes, with a SQL call every 15 seconds.
  if (opts.holdSeconds > 0) {
    await step(`Stay busy for ${opts.holdSeconds} s with SQL every 15 s`, async () => {
      const until = opts.now() + opts.holdSeconds * 1000;
      let pings = 0;
      while (opts.now() < until) {
        await opts.sleep(Math.min(HOLD_PING_MS, Math.max(0, until - opts.now())));
        await opts.execute('SELECT COUNT(*) AS n FROM schedule_operation WHERE scenario_id = ?', [scenarioId]);
        pings += 1;
      }
      return `${pings} SQL calls, last at ${Math.round((opts.now() - runStarted) / 1000)} s into the job`;
    });
  }

  // 4. Clean up every spike row, whatever happened above.
  await step('Delete the spike rows', async () => {
    let deleted = 0;
    for (const [query, params] of [
      ['DELETE FROM schedule_operation WHERE scenario_id = ?', [scenarioId]],
      ['DELETE FROM schedule_kpi WHERE scenario_id = ?', [scenarioId]],
      ['DELETE FROM schedule_scenario WHERE scenario_id = ?', [scenarioId]],
      ['DELETE FROM raw_production_order WHERE import_batch_id = ?', [spikeId]],
    ] as const) {
      const { rows } = await opts.execute(query, [...params]);
      deleted += (rows as { affectedRows?: number }).affectedRows ?? 0;
    }
    return `${deleted} rows deleted`;
  });

  return steps;
}
