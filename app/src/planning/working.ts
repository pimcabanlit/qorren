// "Show the working" for one figure of one option: every row the figure is made of, read from what the
// engine stored for the option's latest completed calculation run, and the figure worked out again from
// those rows as a check against the stored schedule_kpi value (data dictionary, "Show the working").
//
// The rules here mirror engine/kpis.ts exactly, but on the stored rows, so the check is a second,
// separate reading: if the two ever disagree, the screen says so instead of hiding it. A test computes
// every figure of every option and what-if on the sample plant and checks the two agree.

import { select, type Execute } from '../data/db';
import { formatDecimal, fromSql, type Decimal4 } from '../data/decimal';
import { percent, units } from '../engine/qty';
import { minutesText, toMinutes } from '../engine/time';
import { KPI_NAMES, KPI_UNITS, type KpiName } from '../engine/types';
import { currentScenarioName } from '../shared/planning';
import {
  WORKING_ROWS_SHOWN,
  type FigureItemRow,
  type FigureMachineRow,
  type FigureOperationRow,
  type FigureOrderRow,
  type FigureRows,
  type FigureWorking,
} from '../shared/working';
import { isComputed, latestRun } from './scenarios';
import { optText, optTimeText, parseId, text, timeText, type Row } from './values';

/** More rows than this for one figure are not read: the screen says so rather than show part of them. */
export const WORKING_READ_CAP = 5_000;

/* The stored rows, as the pure functions below take them. */

export interface OrderInput {
  orderNumber: string;
  itemCode: string;
  due: string;
  expectedCompletion: string | null;
  latenessMinutes: number;
}

export interface OperationInput {
  operation: string;
  workCenter: string;
  equipmentId: string | null;
  machine: string | null;
  baselineEquipmentId: string | null;
  baselineMachine: string | null;
  /** Position on its machine in this scenario, from 1; 0 when it could not be placed. */
  sequenceNo: number;
  start: string;
  baselineStart: string | null;
  changeoverMinutes: number;
  category: string | null;
  /** For an operation that had started when its machine broke down: when it stopped and resumed. */
  pausedAt?: string | null;
  resumedAt?: string | null;
}

export interface MachineInput {
  equipmentId: string;
  machine: string;
  workCenter: string;
  shifts: number;
  availableMinutes: number;
  loadMinutes: number;
}

export interface ProjectionInput {
  itemId: string;
  itemCode: string;
  uom: string;
  time: string;
  projectedQty: Decimal4;
  safetyStockQty: Decimal4;
  safetyBreachQty: Decimal4;
}

export interface Worked {
  /** The figure worked out from every row, as the engine's Decimal4. */
  value: Decimal4;
  part: bigint | null;
  whole: bigint | null;
  rows: FigureRows;
  rest: string;
}

/** How each figure is worked out, in words, for the planner. */
export const FIGURE_RULES: Record<KpiName, string> = {
  LATE_ORDERS:
    'An order counts as late when it finishes after its due date, or when it cannot be finished within the planning horizon. ' +
    "An order finishes when its last operation in this option ends. The figure counts the late orders.",
  TOTAL_LATENESS:
    "Each order's lateness is its finish minus its due date, or 0 when it finishes in time. An order that cannot be finished within the " +
    'planning horizon is late up to the end of the horizon. The figure adds up the lateness of every order.',
  ON_TIME_RATE:
    'The orders that finish by their due date, divided by all the orders with operations in this option, times 100. An order that cannot ' +
    'be finished within the planning horizon is never on time.',
  UTILIZATION:
    'The minutes of setup, changeover and run on the machines this option uses, divided by the minutes those machines are available in ' +
    'working shifts, less downtime, times 100. Machines it does not use are left out.',
  CHANGEOVER_TIME:
    "The minutes added when a machine switches from one changeover group to another, from the plant's changeover rules. The figure adds " +
    'them up.',
  OPS_MOVED:
    'An operation counts as moved when its machine or its start differs from the plan before the disruption, or when it could not be ' +
    'placed at all. The figure counts them.',
  START_SHIFT_MINUTES:
    'For each operation with a planned start, how many minutes its start moves, earlier or later. The figure adds them up.',
  SAFETY_BREACH_QTY:
    "For each component, its largest gap below safety stock at any point in the planning horizon: safety stock minus the projected stock, " +
    "counted from 0 when stock runs out. The figure adds up each component's largest gap.",
};

/** What a figure's rows are. */
const FIGURE_KIND: Record<KpiName, FigureRows['kind']> = {
  LATE_ORDERS: 'ORDERS',
  TOTAL_LATENESS: 'ORDERS',
  ON_TIME_RATE: 'ORDERS',
  UTILIZATION: 'MACHINES',
  CHANGEOVER_TIME: 'OPERATIONS',
  OPS_MOVED: 'OPERATIONS',
  START_SHIFT_MINUTES: 'OPERATIONS',
  SAFETY_BREACH_QTY: 'ITEMS',
};

/** The tables a figure's rows come from. */
const FIGURE_TABLES: Record<KpiName, string[]> = {
  LATE_ORDERS: ['fact_order_delivery_risk'],
  TOTAL_LATENESS: ['fact_order_delivery_risk'],
  ON_TIME_RATE: ['fact_order_delivery_risk'],
  UTILIZATION: ['fact_equipment_capacity', 'schedule_operation'],
  CHANGEOVER_TIME: ['schedule_operation'],
  OPS_MOVED: ['schedule_operation'],
  START_SHIFT_MINUTES: ['schedule_operation'],
  SAFETY_BREACH_QTY: ['fact_material_projection'],
};

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const byText = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/* Orders: late orders, total lateness and orders on time. */

function orderRow(o: OrderInput): FigureOrderRow {
  return { ...o, onTime: o.latenessMinutes === 0 && o.expectedCompletion !== null };
}

/** Late first, the latest first; an order not finished counts before one that finished late by the same minutes. */
function lateFirst(a: FigureOrderRow, b: FigureOrderRow): number {
  return (
    Number(a.onTime) - Number(b.onTime) ||
    b.latenessMinutes - a.latenessMinutes ||
    Number(a.expectedCompletion !== null) - Number(b.expectedCompletion !== null) ||
    byText(a.orderNumber, b.orderNumber)
  );
}

export function workOrders(kpi: 'LATE_ORDERS' | 'TOTAL_LATENESS' | 'ON_TIME_RATE', orders: OrderInput[]): Worked {
  const all = orders.map(orderRow).sort(lateFirst);
  const onTime = all.filter((o) => o.onTime).length;
  if (kpi === 'ON_TIME_RATE') {
    return { value: percent(onTime, all.length), part: BigInt(onTime), whole: BigInt(all.length), rows: { kind: 'ORDERS', rows: all }, rest: '' };
  }
  if (kpi === 'LATE_ORDERS') {
    const late = all.filter((o) => !o.onTime);
    const rest = all.length - late.length;
    return { value: units(late.length), part: null, whole: null, rows: { kind: 'ORDERS', rows: late }, rest: rest > 0 ? `${plural(rest, 'other order finishes', 'other orders finish')} on time.` : '' };
  }
  const late = all.filter((o) => o.latenessMinutes > 0);
  const rest = all.length - late.length;
  return {
    value: units(late.reduce((sum, o) => sum + o.latenessMinutes, 0)),
    part: null,
    whole: null,
    rows: { kind: 'ORDERS', rows: late },
    rest: rest > 0 ? `${plural(rest, 'other order adds', 'other orders add')} no lateness.` : '',
  };
}

/* Operations: operations moved, start times shifted and changeover time. */

/** `2026-12-09 10:00 UTC` for a stored time, as the engine writes times in its own messages. */
const shortTime = (stored: string) => `${stored.slice(0, 16)} UTC`;

function operationRows(operations: OperationInput[]): FigureOperationRow[] {
  // What ran just before each operation on its machine, by the machine sequence of this scenario.
  const before = new Map<OperationInput, OperationInput>();
  const byMachine = new Map<string, OperationInput[]>();
  for (const o of operations) if (o.sequenceNo > 0 && o.equipmentId) byMachine.set(o.equipmentId, [...(byMachine.get(o.equipmentId) ?? []), o]);
  for (const ops of byMachine.values()) {
    ops.sort((a, b) => a.sequenceNo - b.sequenceNo);
    for (let i = 1; i < ops.length; i += 1) before.set(ops[i], ops[i - 1]);
  }
  return operations.map((o) => {
    const placed = o.sequenceNo > 0;
    const machineChanged = o.baselineEquipmentId !== null && o.equipmentId !== o.baselineEquipmentId;
    const delta = o.baselineStart === null ? null : toMinutes(o.start) - toMinutes(o.baselineStart);
    const why: string[] = [];
    const moves = (d: number) => `${minutesText(Math.abs(d))} ${d > 0 ? 'later' : 'earlier'}`;
    if (!placed) {
      // Its start is the end of the horizon, so that is what its start shift counts.
      why.push(delta === null || delta === 0 ? 'Could not be placed within the planning horizon' : `Could not be placed within the planning horizon, so its start counts as the end of the horizon, ${moves(delta)}`);
    } else {
      if (machineChanged) why.push(`Machine ${o.baselineMachine ?? o.baselineEquipmentId} → ${o.machine ?? 'none'}`);
      if (delta !== null && delta !== 0) why.push(`Starts ${moves(delta)}`);
    }
    const prev = before.get(o);
    return {
      operation: o.operation,
      workCenter: o.workCenter,
      baselineMachine: o.baselineMachine,
      baselineStart: o.baselineStart,
      machine: o.machine,
      start: o.start,
      placed,
      changeoverMinutes: o.changeoverMinutes,
      previous: prev?.operation ?? null,
      category: o.category,
      previousCategory: prev?.category ?? null,
      shiftMinutes: delta === null ? null : Math.abs(delta),
      moved: machineChanged || (delta !== null && delta !== 0) || !placed,
      why: why.join('; '),
    };
  });
}

export function workOperations(kpi: 'OPS_MOVED' | 'START_SHIFT_MINUTES' | 'CHANGEOVER_TIME', operations: OperationInput[]): Worked {
  const all = operationRows(operations);
  const label = (a: FigureOperationRow, b: FigureOperationRow) => byText(a.operation, b.operation);
  if (kpi === 'OPS_MOVED') {
    const moved = all.filter((o) => o.moved).sort((a, b) => Number(a.placed) - Number(b.placed) || (b.shiftMinutes ?? 0) - (a.shiftMinutes ?? 0) || label(a, b));
    const rest = all.length - moved.length;
    // An operation paused by the breakdown keeps its machine and start, so it isn't counted; say so.
    const paused = operations
      .filter((o) => o.pausedAt && o.resumedAt)
      .map((o) => `${o.operation} had started on ${o.machine ?? 'its machine'}; it pauses at ${shortTime(o.pausedAt!)} and resumes at ${shortTime(o.resumedAt!)}, after the repair.`);
    return {
      value: units(moved.length),
      part: null,
      whole: null,
      rows: { kind: 'OPERATIONS', rows: moved },
      rest: [rest === 0 ? '' : rest === 1 ? '1 other operation keeps its machine and start.' : `${rest.toLocaleString('en-US')} other operations keep their machine and start.`, ...paused]
        .filter((x) => x !== '')
        .join(' '),
    };
  }
  if (kpi === 'START_SHIFT_MINUTES') {
    const shifted = all.filter((o) => (o.shiftMinutes ?? 0) > 0).sort((a, b) => (b.shiftMinutes ?? 0) - (a.shiftMinutes ?? 0) || label(a, b));
    const asPlanned = all.filter((o) => o.shiftMinutes === 0).length;
    const noBaseline = all.filter((o) => o.shiftMinutes === null).length;
    const parts = [
      ...(asPlanned > 0 ? [`${plural(asPlanned, 'other operation starts', 'other operations start')} as planned`] : []),
      ...(noBaseline > 0 ? [`${plural(noBaseline, 'operation has', 'operations have')} no planned start to compare with`] : []),
    ];
    return {
      value: units(shifted.reduce((sum, o) => sum + (o.shiftMinutes ?? 0), 0)),
      part: null,
      whole: null,
      rows: { kind: 'OPERATIONS', rows: shifted },
      rest: parts.length > 0 ? `${parts.join(', and ')}.` : '',
    };
  }
  const changed = all.filter((o) => o.changeoverMinutes > 0).sort((a, b) => b.changeoverMinutes - a.changeoverMinutes || label(a, b));
  const rest = all.length - changed.length;
  return {
    value: units(all.reduce((sum, o) => sum + o.changeoverMinutes, 0)),
    part: null,
    whole: null,
    rows: { kind: 'OPERATIONS', rows: changed },
    rest: rest > 0 ? `${plural(rest, 'other operation needs', 'other operations need')} no changeover.` : '',
  };
}

/* Machines: machine use. */

export function workMachines(machines: MachineInput[], used: Set<string>): Worked {
  const rows: FigureMachineRow[] = machines
    .filter((m) => used.has(m.equipmentId))
    .map((m) => ({
      machine: m.machine,
      workCenter: m.workCenter,
      shifts: m.shifts,
      availableMinutes: m.availableMinutes,
      loadMinutes: m.loadMinutes,
      utilization: formatDecimal(percent(m.loadMinutes, m.availableMinutes)),
    }))
    .sort((a, b) => byText(a.machine, b.machine));
  const load = rows.reduce((sum, m) => sum + m.loadMinutes, 0);
  const available = rows.reduce((sum, m) => sum + m.availableMinutes, 0);
  const rest = machines.length - rows.length;
  return {
    value: percent(load, available),
    part: BigInt(load),
    whole: BigInt(available),
    rows: { kind: 'MACHINES', rows },
    rest: rest > 0 ? `${plural(rest, 'machine runs', 'machines run')} nothing in this option and ${rest === 1 ? 'is' : 'are'} left out.` : '',
  };
}

/* Components: stock below safety level. */

export function workItems(projection: ProjectionInput[]): Worked {
  const worst = new Map<string, { row: ProjectionInput; points: number }>();
  for (const p of projection) {
    const current = worst.get(p.itemId);
    if (!current) worst.set(p.itemId, { row: p, points: 1 });
    else {
      current.points += 1;
      // The earliest point with the largest gap.
      const gap = p.safetyBreachQty - current.row.safetyBreachQty;
      if (gap > 0n || (gap === 0n && p.time < current.row.time)) current.row = p;
    }
  }
  const rows: FigureItemRow[] = [...worst.values()]
    .filter((w) => w.row.safetyBreachQty > 0n)
    .sort((a, b) => (b.row.safetyBreachQty > a.row.safetyBreachQty ? 1 : b.row.safetyBreachQty < a.row.safetyBreachQty ? -1 : 0) || byText(a.row.itemCode, b.row.itemCode))
    .map((w) => ({
      itemCode: w.row.itemCode,
      uom: w.row.uom,
      safetyStock: formatDecimal(w.row.safetyStockQty),
      projectedAtWorst: formatDecimal(w.row.projectedQty),
      worstAt: w.row.time,
      breach: formatDecimal(w.row.safetyBreachQty),
      points: w.points,
    }));
  const value = [...worst.values()].reduce((sum, w) => sum + (w.row.safetyBreachQty > 0n ? w.row.safetyBreachQty : 0n), 0n);
  const rest = worst.size - rows.length;
  return {
    value,
    part: null,
    whole: null,
    rows: { kind: 'ITEMS', rows },
    rest: rest > 0 ? `${plural(rest, 'other component stays', 'other components stay')} at or above safety stock.` : '',
  };
}

/* Reading the stored rows. */

const isKpi = (v: unknown): v is KpiName => typeof v === 'string' && (KPI_NAMES as readonly string[]).includes(v);

const capped = <T>(rows: T[]): T[] | null => (rows.length > WORKING_READ_CAP ? null : rows);

async function readOrders(execute: Execute, runId: string): Promise<OrderInput[] | null> {
  const rows = await select<Row>(
    execute,
    'SELECT r.production_order_id, r.expected_completion, r.due_date, r.lateness_minutes, po.order_number, i.item_code FROM fact_order_delivery_risk r ' +
      'LEFT JOIN core_production_order po ON po.production_order_id = r.production_order_id LEFT JOIN core_item i ON i.item_id = po.item_id ' +
      `WHERE r.calculation_run_id = ? ORDER BY r.production_order_id LIMIT ${WORKING_READ_CAP + 1}`,
    [runId],
  );
  return (
    capped(rows)?.map((r) => ({
      orderNumber: optText(r.order_number) ?? text(r.production_order_id),
      itemCode: text(r.item_code),
      due: timeText(r.due_date),
      expectedCompletion: optTimeText(r.expected_completion),
      latenessMinutes: Number(r.lateness_minutes),
    })) ?? null
  );
}

/** `MO-1002 op 10 (ASM)`, as the rest of the Disruptions page names an operation. */
export function operationName(r: Row): string {
  const order = optText(r.order_number) ?? text(r.production_order_id);
  return `${order}${r.op_seq === null || r.op_seq === undefined ? '' : ` op ${text(r.op_seq)}`}${r.operation_code ? ` (${text(r.operation_code)})` : ''}`;
}

export const OPERATION_COLUMNS =
  'so.production_order_id, so.equipment_id, so.baseline_equipment_id, so.sequence_no, so.scheduled_start, so.scheduled_end, so.baseline_start, ' +
  'so.setup_minutes, so.changeover_minutes, so.run_minutes, so.operation_status, so.paused_at, so.resumed_at, po.order_number, ro.sequence_no AS op_seq, ro.operation_code, ' +
  'w.work_center_code, e.equipment_code, be.equipment_code AS baseline_code, i.item_category';

export const OPERATION_JOINS =
  'FROM schedule_operation so LEFT JOIN core_production_order po ON po.production_order_id = so.production_order_id ' +
  'LEFT JOIN core_routing_operation ro ON ro.routing_operation_id = so.routing_operation_id ' +
  'LEFT JOIN core_work_center w ON w.work_center_id = so.work_center_id LEFT JOIN core_equipment e ON e.equipment_id = so.equipment_id ' +
  'LEFT JOIN core_equipment be ON be.equipment_id = so.baseline_equipment_id LEFT JOIN core_item i ON i.item_id = po.item_id ';

export function operationInput(r: Row): OperationInput {
  return {
    operation: operationName(r),
    workCenter: text(r.work_center_code),
    equipmentId: optText(r.equipment_id),
    machine: optText(r.equipment_code) ?? optText(r.equipment_id),
    baselineEquipmentId: optText(r.baseline_equipment_id),
    baselineMachine: optText(r.baseline_code) ?? optText(r.baseline_equipment_id),
    sequenceNo: Number(r.sequence_no),
    start: timeText(r.scheduled_start),
    baselineStart: optTimeText(r.baseline_start),
    changeoverMinutes: Number(r.changeover_minutes),
    category: optText(r.item_category),
    pausedAt: optTimeText(r.paused_at),
    resumedAt: optTimeText(r.resumed_at),
  };
}

async function readOperations(execute: Execute, scenarioId: string): Promise<OperationInput[] | null> {
  const rows = await select<Row>(
    execute,
    `SELECT ${OPERATION_COLUMNS} ${OPERATION_JOINS}WHERE so.scenario_id = ? ORDER BY so.schedule_operation_id LIMIT ${WORKING_READ_CAP + 1}`,
    [scenarioId],
  );
  return capped(rows)?.map(operationInput) ?? null;
}

async function readMachines(execute: Execute, scenarioId: string, runId: string): Promise<{ machines: MachineInput[]; used: Set<string> } | null> {
  // Whole numbers added up by the database: exact, and one row per machine however long the horizon.
  const rows = await select<Row>(
    execute,
    'SELECT c.equipment_id, COUNT(*) AS shifts, SUM(c.available_minutes) AS available, SUM(c.planned_load_minutes) AS load_minutes, e.equipment_code, w.work_center_code ' +
      'FROM fact_equipment_capacity c LEFT JOIN core_equipment e ON e.equipment_id = c.equipment_id LEFT JOIN core_work_center w ON w.work_center_id = e.work_center_id ' +
      `WHERE c.calculation_run_id = ? GROUP BY c.equipment_id, e.equipment_code, w.work_center_code ORDER BY c.equipment_id LIMIT ${WORKING_READ_CAP + 1}`,
    [runId],
  );
  const used = await select<Row>(
    execute,
    `SELECT DISTINCT equipment_id FROM schedule_operation WHERE scenario_id = ? AND sequence_no > 0 AND equipment_id IS NOT NULL ORDER BY equipment_id LIMIT ${WORKING_READ_CAP + 1}`,
    [scenarioId],
  );
  if (rows.length > WORKING_READ_CAP || used.length > WORKING_READ_CAP) return null;
  return {
    machines: rows.map((r) => ({
      equipmentId: text(r.equipment_id),
      machine: optText(r.equipment_code) ?? text(r.equipment_id),
      workCenter: text(r.work_center_code),
      shifts: Number(r.shifts),
      availableMinutes: Number(r.available ?? 0),
      loadMinutes: Number(r.load_minutes ?? 0),
    })),
    used: new Set(used.map((r) => text(r.equipment_id))),
  };
}

async function readProjection(execute: Execute, runId: string): Promise<ProjectionInput[] | null> {
  const rows = await select<Row>(
    execute,
    'SELECT p.item_id, p.bucket_start, p.projected_qty, p.safety_stock_qty, p.safety_breach_qty, i.item_code, i.base_uom FROM fact_material_projection p ' +
      `LEFT JOIN core_item i ON i.item_id = p.item_id WHERE p.calculation_run_id = ? ORDER BY p.item_id, p.bucket_start, p.projection_id LIMIT ${WORKING_READ_CAP + 1}`,
    [runId],
  );
  return (
    capped(rows)?.map((r) => ({
      itemId: text(r.item_id),
      itemCode: optText(r.item_code) ?? text(r.item_id),
      uom: text(r.base_uom),
      time: timeText(r.bucket_start),
      projectedQty: fromSql(r.projected_qty),
      safetyStockQty: fromSql(r.safety_stock_qty),
      safetyBreachQty: fromSql(r.safety_breach_qty),
    })) ?? null
  );
}

/** The rows behind one figure of one computed option or what-if; null when there is no such figure. */
export async function getFigureWorking(execute: Execute, scenarioId: unknown, kpi: unknown): Promise<FigureWorking | null> {
  const id = parseId(scenarioId);
  if (!id || !isKpi(kpi)) return null;
  const [s] = await select<Row>(
    execute,
    'SELECT s.scenario_id, s.scenario_name, s.status, p.timezone FROM schedule_scenario s LEFT JOIN core_plant p ON p.plant_id = s.plant_id WHERE s.scenario_id = ?',
    [id],
  );
  if (!s || !isComputed(text(s.status))) return null;
  const [stored] = await select<Row>(execute, 'SELECT kpi_value FROM schedule_kpi WHERE scenario_id = ? AND kpi_name = ?', [id, kpi]);
  if (!stored) return null;
  const runId = await latestRun(execute, id);

  let worked: Worked | null = null;
  if (runId) {
    switch (kpi) {
      case 'LATE_ORDERS':
      case 'TOTAL_LATENESS':
      case 'ON_TIME_RATE': {
        const orders = await readOrders(execute, runId);
        worked = orders && workOrders(kpi, orders);
        break;
      }
      case 'OPS_MOVED':
      case 'START_SHIFT_MINUTES':
      case 'CHANGEOVER_TIME': {
        const operations = await readOperations(execute, id);
        worked = operations && workOperations(kpi, operations);
        break;
      }
      case 'UTILIZATION': {
        const read = await readMachines(execute, id, runId);
        worked = read && workMachines(read.machines, read.used);
        break;
      }
      case 'SAFETY_BREACH_QTY': {
        const projection = await readProjection(execute, runId);
        worked = projection && workItems(projection);
        break;
      }
    }
  }

  const unit = KPI_UNITS[kpi];
  const rows: FigureRows = worked?.rows ?? ({ kind: FIGURE_KIND[kpi], rows: [] } as FigureRows);
  const all = rows.rows.length;
  const shownRows = { ...rows, rows: rows.rows.slice(0, WORKING_ROWS_SHOWN) } as FigureRows;
  return {
    scenarioId: id,
    scenarioName: currentScenarioName(text(s.scenario_name)),
    timezone: text(s.timezone) || 'UTC',
    kpi,
    unit,
    rule: FIGURE_RULES[kpi],
    check: {
      shown: formatDecimal(fromSql(stored.kpi_value)),
      recomputed: worked ? formatDecimal(worked.value) : null,
      part: worked?.part === null || worked?.part === undefined ? null : worked.part.toString(),
      whole: worked?.whole === null || worked?.whole === undefined ? null : worked.whole.toString(),
    },
    rows: shownRows,
    moreRows: Math.max(0, all - WORKING_ROWS_SHOWN),
    rest: worked
      ? worked.rest
      : runId
        ? `This option has more than ${WORKING_READ_CAP.toLocaleString('en-US')} rows for this figure, too many to list and add up here.`
        : 'The rows behind this figure are no longer stored.',
    source: { calculationRunId: runId, tables: FIGURE_TABLES[kpi] },
  };
}
