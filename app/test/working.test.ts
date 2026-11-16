// "Show the working", without a database: the figure rules in planning/working.ts worked out from an
// engine result laid out as the stored rows, for many random disruptions on the sample plant, must give
// exactly the engine's KPIs; plus the edge cases each rule has, the order working's pure parts, and the
// screen's check line. The same is proved on stored rows in TiDB in test/integration/working.test.ts.

import { describe, expect, it } from 'vitest';
import { formatDecimal } from '../src/data/decimal';
import { computeScenario } from '../src/engine/engine';
import { units } from '../src/engine/qty';
import { sqlTime } from '../src/engine/time';
import { AUTO_STRATEGIES, KPI_NAMES, type Effect, type KpiName, type PlantModel, type ScenarioResult, type ScenarioSpec } from '../src/engine/types';
import { busiestShift, slackMinutes, stockPoints, type ProjectionPoint } from '../src/planning/order-impact';
import {
  workItems,
  workMachines,
  workOperations,
  workOrders,
  type MachineInput,
  type OperationInput,
  type OrderInput,
  type ProjectionInput,
  type Worked,
} from '../src/planning/working';
import { checkText, deliveryText, shiftText } from '../src/frontend/components/disruptions/working-text';
import type { FigureWorking, OrderImpact } from '../src/shared/working';
import { sampleModel } from './support/sample-model';

/** An engine result as the rows Qorren stores for it, as the reads in working.ts hand them on. */
function asStored(model: PlantModel, r: ScenarioResult) {
  const t = sqlTime;
  const orderNumber = new Map(model.orders.map((o) => [o.id, o.number]));
  const orders: OrderInput[] = r.deliveryRisk.map((d) => ({
    orderNumber: orderNumber.get(d.orderId)!,
    itemCode: '',
    due: t(d.due),
    expectedCompletion: d.expectedCompletion === null ? null : t(d.expectedCompletion),
    latenessMinutes: d.latenessMinutes,
  }));
  const operations: OperationInput[] = r.operations.map((o) => ({
    operation: o.operationId,
    workCenter: o.workCenterId,
    equipmentId: o.equipmentId,
    machine: o.equipmentId,
    baselineEquipmentId: o.baselineEquipmentId,
    baselineMachine: o.baselineEquipmentId,
    sequenceNo: o.machineSequence,
    start: t(o.start),
    baselineStart: o.baselineStart === null ? null : t(o.baselineStart),
    changeoverMinutes: o.changeoverMinutes,
    category: null,
  }));
  const machines = new Map<string, MachineInput>();
  for (const m of r.equipmentCapacity) {
    const current = machines.get(m.equipmentId) ?? { equipmentId: m.equipmentId, machine: m.equipmentId, workCenter: '', shifts: 0, availableMinutes: 0, loadMinutes: 0 };
    current.shifts += 1;
    current.availableMinutes += m.availableMinutes;
    current.loadMinutes += m.loadMinutes;
    machines.set(m.equipmentId, current);
  }
  const used = new Set(operations.filter((o) => o.sequenceNo > 0 && o.equipmentId).map((o) => o.equipmentId!));
  const projection: ProjectionInput[] = r.projection.map((p) => ({
    itemId: p.itemId,
    itemCode: p.itemId,
    uom: 'EA',
    time: t(p.time),
    projectedQty: p.projectedQty,
    safetyStockQty: p.safetyStockQty,
    safetyBreachQty: p.safetyBreachQty,
  }));
  return { orders, operations, machines: [...machines.values()], used, projection };
}

function work(kpi: KpiName, s: ReturnType<typeof asStored>): Worked {
  switch (kpi) {
    case 'LATE_ORDERS':
    case 'TOTAL_LATENESS':
    case 'ON_TIME_RATE':
      return workOrders(kpi, s.orders);
    case 'OPS_MOVED':
    case 'START_SHIFT_MINUTES':
    case 'CHANGEOVER_TIME':
      return workOperations(kpi, s.operations);
    case 'UTILIZATION':
      return workMachines(s.machines, s.used);
    case 'SAFETY_BREACH_QTY':
      return workItems(s.projection);
  }
}

/** mulberry32, so a failure can be replayed from its seed. */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  return { int, pick: <T>(list: T[]): T => list[int(0, list.length - 1)] };
}

function randomEffects(model: PlantModel, seed: number): Effect[] {
  const r = generator(seed);
  const effects: Effect[] = [];
  const machines = [...model.machines.keys()].sort();
  const stocked = [...new Set(model.stock.filter((s) => s.available > 0n).map((s) => s.itemId))].sort();
  for (let i = r.int(1, 3); i > 0; i -= 1) {
    const kind = r.int(0, 3);
    if (kind === 0) effects.push({ type: 'DELAY_RECEIPT', purchaseOrderLineId: r.pick(model.receipts).purchaseOrderLineId, deltaMinutes: r.int(-2_880, 5_760) });
    else if (kind === 1) {
      const start = r.int(model.planningStart, model.planningEnd - 60);
      effects.push({ type: 'EQUIPMENT_UNAVAILABLE', equipmentId: r.pick(machines), start, end: r.int(0, 4) === 0 ? null : start + r.int(60, 4_320) });
    } else if (kind === 2) effects.push({ type: 'QUALITY_BLOCK', itemId: r.pick(stocked), qty: units(r.int(1, 60)), locationId: null });
    else effects.push({ type: 'PRIORITY_CHANGE', orderId: r.pick(model.orders).id, newPriority: r.int(1, 5) });
  }
  return effects;
}

describe('every figure, worked out again from the stored rows, equals the engine', () => {
  const model = sampleModel();
  const SEEDS = Array.from({ length: 40 }, (_, i) => 7_000 + i);

  it('on the plan with no disruption', () => {
    const r = computeScenario(model, { kind: 'BASELINE' });
    const stored = asStored(model, r);
    for (const kpi of KPI_NAMES) expect(work(kpi, stored).value, kpi).toBe(r.kpis[kpi]);
  });

  it.each(SEEDS)('seed %i: the original plan and options A to D', (seed) => {
    const effects = randomEffects(model, seed);
    const specs: ScenarioSpec[] = [{ kind: 'DISRUPTION', effects }, ...AUTO_STRATEGIES.map((strategy) => ({ kind: 'ALTERNATIVE' as const, strategy, effects }))];
    for (const spec of specs) {
      const r = computeScenario(model, spec);
      const stored = asStored(model, r);
      for (const kpi of KPI_NAMES) expect(work(kpi, stored).value, `${kpi} ${spec.kind}`).toBe(r.kpis[kpi]);
    }
  });
});

const order = (n: string, o: Partial<OrderInput> = {}): OrderInput => ({
  orderNumber: n,
  itemCode: 'P-100',
  due: '2026-12-10 06:00:00',
  expectedCompletion: '2026-12-09 06:00:00',
  latenessMinutes: 0,
  ...o,
});

describe('orders', () => {
  const orders = [
    order('MO-1'),
    order('MO-2', { expectedCompletion: '2026-12-10 08:00:00', latenessMinutes: 120 }),
    // Not finished within the horizon and due after it: no lateness, but never on time.
    order('MO-3', { expectedCompletion: null, latenessMinutes: 0, due: '2027-01-30 06:00:00' }),
    order('MO-10', { expectedCompletion: null, latenessMinutes: 300 }),
  ];

  it('counts an order not finished within the horizon as late, even with no lateness', () => {
    const w = workOrders('LATE_ORDERS', orders);
    expect(w.value).toBe(units(3));
    expect(w.rows.kind === 'ORDERS' && w.rows.rows.map((o) => o.orderNumber)).toEqual(['MO-10', 'MO-2', 'MO-3']);
    expect(w.rest).toBe('1 other order finishes on time.');
  });

  it('adds up lateness, leaving out orders with none', () => {
    const w = workOrders('TOTAL_LATENESS', orders);
    expect(w.value).toBe(units(420));
    expect(w.rows.rows).toHaveLength(2);
    expect(w.rest).toBe('2 other orders add no lateness.');
  });

  it('divides orders on time by all orders, listing every one', () => {
    const w = workOrders('ON_TIME_RATE', orders);
    expect(w.value).toBe(250_000n);
    expect([w.part, w.whole]).toEqual([1n, 4n]);
    expect(w.rows.rows).toHaveLength(4);
    expect(w.rest).toBe('');
  });

  it('gives 0% for no orders, as the engine does', () => {
    expect(workOrders('ON_TIME_RATE', []).value).toBe(0n);
  });
});

const op = (name: string, o: Partial<OperationInput> = {}): OperationInput => ({
  operation: name,
  workCenter: 'WC-ASM',
  equipmentId: 'm1',
  machine: 'ASM-01',
  baselineEquipmentId: 'm1',
  baselineMachine: 'ASM-01',
  sequenceNo: 1,
  start: '2026-12-08 06:00:00',
  baselineStart: '2026-12-08 06:00:00',
  changeoverMinutes: 0,
  category: 'PUMP-S',
  ...o,
});

describe('operations', () => {
  const ops = [
    op('MO-1 op 10'),
    op('MO-2 op 10', { equipmentId: 'm1', machine: 'ASM-01', baselineEquipmentId: 'm2', baselineMachine: 'ASM-02', sequenceNo: 2, start: '2026-12-08 14:00:00', baselineStart: '2026-12-08 08:20:00', changeoverMinutes: 30, category: 'PUMP-L' }),
    // Could not be placed: its start is the end of the horizon, and it counts as moved.
    op('MO-3 op 10', { sequenceNo: 0, start: '2026-12-20 22:00:00', baselineStart: '2026-12-20 20:00:00' }),
    op('MO-4 op 10', { baselineStart: null, baselineEquipmentId: null, baselineMachine: null, equipmentId: 'm3', machine: 'TST-01', start: '2026-12-09 06:00:00' }),
  ];

  it('counts an operation as moved for a new machine, a new start, or not being placed', () => {
    const w = workOperations('OPS_MOVED', ops);
    expect(w.value).toBe(units(2));
    const rows = w.rows.kind === 'OPERATIONS' ? w.rows.rows : [];
    expect(rows.map((r) => r.operation)).toEqual(['MO-3 op 10', 'MO-2 op 10']);
    expect(rows[0].why).toBe('Could not be placed within the planning horizon, so its start counts as the end of the horizon, 120 minutes later');
    expect(rows[1].why).toBe('Machine ASM-02 → ASM-01; Starts 340 minutes later');
    expect(w.rest).toBe('2 other operations keep their machine and start.');
  });

  it('adds up start shifts over operations with a planned start only', () => {
    const w = workOperations('START_SHIFT_MINUTES', ops);
    expect(w.value).toBe(units(460));
    expect(w.rest).toBe('1 other operation starts as planned, and 1 operation has no planned start to compare with.');
  });

  it('adds up changeover, naming what ran before on the machine', () => {
    const w = workOperations('CHANGEOVER_TIME', ops);
    expect(w.value).toBe(units(30));
    const [row] = w.rows.kind === 'OPERATIONS' ? w.rows.rows : [];
    expect([row.previous, row.previousCategory, row.category]).toEqual(['MO-1 op 10', 'PUMP-S', 'PUMP-L']);
  });
});

describe('machines and components', () => {
  const machine = (id: string, available: number, load: number): MachineInput => ({ equipmentId: id, machine: id.toUpperCase(), workCenter: 'WC', shifts: 2, availableMinutes: available, loadMinutes: load });

  it('works out use over the machines used only, from the total minutes', () => {
    const w = workMachines([machine('a', 960, 480), machine('b', 960, 0), machine('c', 480, 200)], new Set(['a', 'c']));
    // 680 ÷ 1,440 × 100 = 47.2222…, half up to 4 places.
    expect(w.value).toBe(472_222n);
    expect([w.part, w.whole]).toEqual([680n, 1_440n]);
    expect(w.rest).toBe('1 machine runs nothing in this option and is left out.');
  });

  it("adds each component's largest gap below safety stock, at its first worst point", () => {
    const p = (item: string, time: string, projected: bigint, breach: bigint): ProjectionInput => ({
      itemId: item,
      itemCode: item,
      uom: 'EA',
      time,
      projectedQty: projected,
      safetyStockQty: 100_000n,
      safetyBreachQty: breach,
    });
    const w = workItems([
      p('HSG-200', '2026-12-08 06:00:00', 30_000n, 70_000n),
      p('HSG-200', '2026-12-08 14:00:00', -70_000n, 100_000n),
      p('HSG-200', '2026-12-09 06:00:00', -70_000n, 100_000n),
      p('SEAL', '2026-12-08 06:00:00', 200_000n, 0n),
    ]);
    expect(formatDecimal(w.value)).toBe('10.0000');
    const [row] = w.rows.kind === 'ITEMS' ? w.rows.rows : [];
    expect([row.worstAt, row.projectedAtWorst, row.points]).toEqual(['2026-12-08 14:00:00', '-7.0000', 3]);
    expect(w.rest).toBe('1 other component stays at or above safety stock.');
  });
});

describe("an order's working", () => {
  const point = (time: string, incoming: bigint, demand: bigint, projected: bigint, breach = 0n): ProjectionPoint => ({
    time,
    openingQty: projected - incoming + demand,
    incomingQty: incoming,
    demandQty: demand,
    projectedQty: projected,
    safetyBreachQty: breach,
    stockoutQty: projected < 0n ? -projected : 0n,
  });

  it('names each point of the stock: the start, each receipt and the orders that take it', () => {
    const { points, more } = stockPoints(
      '2026-12-08 06:00:00',
      [point('2026-12-08 06:00:00', 0n, 160_000n, 80_000n, 20_000n), point('2026-12-08 14:00:00', 0n, 150_000n, -70_000n, 100_000n), point('2026-12-09 08:00:00', 240_000n, 0n, 170_000n)],
      [
        { time: '2026-12-08 06:00:00', orderId: 'o1', orderNumber: 'MO-1001', qty: 160_000n },
        { time: '2026-12-08 14:00:00', orderId: 'o2', orderNumber: 'MO-1002', qty: 150_000n },
      ],
      [{ time: '2026-12-09 08:00:00', code: 'POL-3001', qty: 240_000n, delayMinutes: 1_080 }],
      'o2',
    );
    expect(more).toBe(0);
    expect(points.map((p) => [p.what, p.projectedQty, p.thisOrder])).toEqual([
      ['Stock at the planning start', '24.0000', false],
      ['Needed by MO-1001 (16)', '8.0000', false],
      ['Needed by MO-1002 (15)', '-7.0000', true],
      ['Receipt POL-3001 (24), moved 1,080 minutes later by the disruption', '17.0000', false],
    ]);
  });

  it('says only "Receipt" when the open lines no longer add up to what arrived', () => {
    const { points } = stockPoints('2026-12-08 06:00:00', [point('2026-12-09 08:00:00', 240_000n, 0n, 240_000n)], [], [{ time: '2026-12-09 08:00:00', code: 'POL-1', qty: 10_000n, delayMinutes: 0 }], 'o');
    expect(points[1].what).toBe('Receipt');
  });

  it("keeps the order's own point in view when there are many points", () => {
    const many = Array.from({ length: 60 }, (_, i) => point(sqlTime(29_400_000 + i * 60), 0n, 10_000n, 600_000n - BigInt(i) * 10_000n));
    const demands = many.map((p, i) => ({ time: p.time, orderId: `o${i}`, orderNumber: `MO-${i}`, qty: 10_000n }));
    const { points, more } = stockPoints(sqlTime(29_400_000), many, demands, [], 'o40');
    expect(points).toHaveLength(30);
    expect(more).toBe(31);
    expect(points.findIndex((p) => p.thisOrder)).toBe(24);
  });

  it('finds the busiest shift an operation runs in, and the slack before the due date', () => {
    const shifts = [
      { equipmentId: 'm1', start: '2026-12-08 06:00:00', end: '2026-12-08 14:00:00', availableMinutes: 480, loadMinutes: 400, utilization: 833_333n },
      { equipmentId: 'm1', start: '2026-12-08 14:00:00', end: '2026-12-08 22:00:00', availableMinutes: 480, loadMinutes: 470, utilization: 979_167n },
      { equipmentId: 'm2', start: '2026-12-08 14:00:00', end: '2026-12-08 22:00:00', availableMinutes: 480, loadMinutes: 480, utilization: 1_000_000n },
    ];
    expect(busiestShift('m1', '2026-12-08 12:00:00', '2026-12-08 15:00:00', shifts)?.loadMinutes).toBe(470);
    expect(busiestShift('m1', '2026-12-08 06:00:00', '2026-12-08 14:00:00', shifts)?.loadMinutes).toBe(400);
    expect(busiestShift(null, '2026-12-08 06:00:00', '2026-12-08 07:00:00', shifts)).toBeNull();
    expect(slackMinutes('2026-12-10 06:00:00', '2026-12-09 06:00:00', 0)).toBe(1_440);
    expect(slackMinutes('2026-12-10 06:00:00', null, 0)).toBeNull();
    expect(slackMinutes('2026-12-10 06:00:00', '2026-12-10 08:00:00', 120)).toBeNull();
  });
});

describe('the check line on the screen', () => {
  const figure = (kpi: string, unit: string, shown: string, recomputed: string | null, part: string | null = null, whole: string | null = null): FigureWorking => ({
    scenarioId: 's',
    scenarioName: 'Option B · Earliest due date first',
    timezone: 'UTC',
    kpi,
    unit,
    rule: '',
    check: { shown, recomputed, part, whole },
    rows: { kind: 'ORDERS', rows: [] },
    moreRows: 0,
    rest: 'Too many rows.',
    source: { calculationRunId: 'run', tables: [] },
  });

  it('says the rows add up to the figure shown', () => {
    expect(checkText(figure('TOTAL_LATENESS', 'MINUTES', '120.0000', '120.0000'))).toEqual({ ok: true, text: 'These add up to 120 min, the figure shown.' });
    expect(checkText(figure('ON_TIME_RATE', 'PERCENT', '75.0000', '75.0000', '3', '4')).text).toBe('3 of 4 orders finish on time: 3 ÷ 4 × 100 = 75%, the figure shown.');
    expect(checkText(figure('UTILIZATION', 'PERCENT', '47.2222', '47.2222', '680', '1440')).text).toBe('680 minutes of work ÷ 1,440 minutes available × 100 = 47.2%, the figure shown.');
  });

  it('says so when they do not, and when they were not added up', () => {
    expect(checkText(figure('LATE_ORDERS', 'COUNT', '2.0000', '3.0000'))).toEqual({
      ok: false,
      text: 'These add up to 3, but the figure shown is 2. The stored figure and its rows disagree; compute the options again.',
    });
    expect(checkText(figure('LATE_ORDERS', 'COUNT', '2.0000', null))).toEqual({ ok: null, text: 'Too many rows.' });
  });

  it('words the busiest shift, and a shift with no working time as the machine being down', () => {
    const shift = { start: '2026-12-09 06:00:00', end: '2026-12-09 14:00:00', availableMinutes: 480, loadMinutes: 360, utilization: '75.0000' };
    expect(shiftText(shift, 'UTC')).toBe('75% busy in the shift from Dec 9, 2026, 06:00: 360 of 480 min.');
    expect(shiftText({ ...shift, availableMinutes: 0, utilization: '0.0000' }, 'UTC')).toBe(
      'No working time in the shift from Dec 9, 2026, 06:00: the machine is down, yet 360 min of work is placed in it.',
    );
  });

  it("words an order's finish against its due date", () => {
    const impact = (delivery: OrderImpact['delivery']) => ({ timezone: 'UTC', planningEnd: '2026-12-20 22:00:00', delivery }) as OrderImpact;
    expect(deliveryText(impact({ due: '2026-12-10 06:00:00', expectedCompletion: '2026-12-10 08:00:00', latenessMinutes: 120, slackMinutes: null }))).toBe(
      'It finishes Dec 10, 2026, 08:00, 120 min after it is due (Dec 10, 2026, 06:00).',
    );
    expect(deliveryText(impact({ due: '2026-12-10 06:00:00', expectedCompletion: '2026-12-09 06:00:00', latenessMinutes: 0, slackMinutes: 1_440 }))).toBe(
      'It finishes Dec 9, 2026, 06:00, 1,440 min before it is due (Dec 10, 2026, 06:00).',
    );
    expect(deliveryText(impact({ due: '2026-12-10 06:00:00', expectedCompletion: null, latenessMinutes: 15_360, slackMinutes: null }))).toBe(
      'It cannot be finished within the planning horizon, which ends Dec 20, 2026, 22:00. It is due Dec 10, 2026, 06:00, so it counts as late, by 15,360 min up to the end of the horizon.',
    );
  });
});
