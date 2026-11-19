// "Show the working" for one affected order: the rows the engine read and wrote for it in the original
// plan (the plan as scheduled, with only the disruption applied), so the planner can follow how it is
// affected step by step: its problems, the material it needs and what was free, the stock of each
// component that runs short or falls below safety stock over time, its operations against the plan
// before the disruption, the busiest shift each one runs in, and its finish against its due date.
// Everything is read from the latest completed calculation run of the current set's original plan.

import { inList, select, type Execute } from '../data/db';
import { formatDecimal, fromSql, type Decimal4 } from '../data/decimal';
import { sqlTime, toMinutes } from '../engine/time';
import { currentScenarioName, VIOLATIONS_SHOWN } from '../shared/planning';
import {
  STOCK_ITEMS_SHOWN,
  STOCK_POINTS_SHOWN,
  type ImpactMaterialRow,
  type ImpactOperationRow,
  type ImpactStock,
  type ImpactStockPoint,
  type OrderImpact,
} from '../shared/working';
import { currentSetRoot, isComputed, latestRun } from './scenarios';
import { OPERATION_COLUMNS, OPERATION_JOINS, operationName } from './working';
import { optText, optTimeText, parseId, text, timeText, type Row } from './values';

/** Points shown after this order's own point, so the planner sees what comes next (such as a late receipt). */
const POINTS_AFTER = 5;

/* Pure parts, unit tested. */

export interface ProjectionPoint {
  time: string;
  openingQty: Decimal4;
  incomingQty: Decimal4;
  demandQty: Decimal4;
  projectedQty: Decimal4;
  safetyBreachQty: Decimal4;
  stockoutQty: Decimal4;
}

export interface Demand {
  time: string;
  orderId: string;
  orderNumber: string;
  qty: Decimal4;
}

export interface Arrival {
  time: string;
  code: string;
  qty: Decimal4;
  /** Minutes the disruption moved it; 0 when it did not. */
  delayMinutes: number;
}

const qty = (v: Decimal4) => formatDecimal(v).replace(/\.?0+$/, '');

/**
 * One component's stock over time, as the engine projected it, with each point named: the stock at the
 * planning start, then each receipt and each order that takes stock. A receipt is named only when the
 * open purchase lines arriving then add up to the stored incoming quantity (the plant data may have
 * changed since the run); otherwise it is just "Receipt".
 */
export function stockPoints(
  planningStart: string,
  points: ProjectionPoint[],
  demands: Demand[],
  arrivals: Arrival[],
  orderId: string,
): { points: ImpactStockPoint[]; more: number } {
  if (points.length === 0) return { points: [], more: 0 };
  const sorted = [...points].sort((a, b) => a.time.localeCompare(b.time));
  const named: ImpactStockPoint[] = [
    {
      time: planningStart,
      what: 'Stock at the planning start',
      incomingQty: '0.0000',
      demandQty: '0.0000',
      projectedQty: formatDecimal(sorted[0].openingQty),
      belowSafetyQty: '0.0000',
      stockoutQty: '0.0000',
      thisOrder: false,
    },
  ];
  for (const p of sorted) {
    const what: string[] = [];
    if (p.incomingQty > 0n) {
      const here = arrivals.filter((a) => a.time === p.time);
      const total = here.reduce((sum, a) => sum + a.qty, 0n);
      if (here.length > 0 && total === p.incomingQty) {
        what.push(...here.map((a) => `Receipt ${a.code} (${qty(a.qty)})${a.delayMinutes === 0 ? '' : `, moved ${Math.abs(a.delayMinutes).toLocaleString('en-US')} minutes ${a.delayMinutes > 0 ? 'later' : 'earlier'} by the disruption`}`));
      } else {
        what.push('Receipt');
      }
    }
    const takers = demands.filter((d) => d.time === p.time).sort((a, b) => a.orderNumber.localeCompare(b.orderNumber, 'en', { numeric: true }));
    if (p.demandQty > 0n) what.push(takers.length > 0 ? `Needed by ${takers.map((d) => `${d.orderNumber} (${qty(d.qty)})`).join(', ')}` : 'Needed by orders');
    named.push({
      time: p.time,
      what: what.join('; '),
      incomingQty: formatDecimal(p.incomingQty),
      demandQty: formatDecimal(p.demandQty),
      projectedQty: formatDecimal(p.projectedQty),
      belowSafetyQty: formatDecimal(p.safetyBreachQty),
      stockoutQty: formatDecimal(p.stockoutQty),
      thisOrder: takers.some((d) => d.orderId === orderId),
    });
  }
  // Keep this order's point in view: up to a few points after it, and as many before as fit.
  const mine = named.findIndex((p) => p.thisOrder);
  const end = Math.min(named.length, (mine < 0 ? named.length : mine + 1 + POINTS_AFTER));
  const start = Math.max(0, end - STOCK_POINTS_SHOWN);
  const shown = named.slice(start, end);
  return { points: shown, more: named.length - shown.length };
}

export interface ShiftLoad {
  equipmentId: string;
  start: string;
  end: string;
  availableMinutes: number;
  loadMinutes: number;
  utilization: Decimal4;
}

/** The busiest shift of the machine that the operation runs in (the first, when two are as busy). */
export function busiestShift(equipmentId: string | null, start: string, end: string, shifts: ShiftLoad[]): ShiftLoad | null {
  if (!equipmentId) return null;
  const s = toMinutes(start);
  const e = toMinutes(end);
  let best: ShiftLoad | null = null;
  for (const shift of shifts) {
    if (shift.equipmentId !== equipmentId) continue;
    if (Math.min(e, toMinutes(shift.end)) - Math.max(s, toMinutes(shift.start)) <= 0) continue;
    if (!best || shift.utilization > best.utilization || (shift.utilization === best.utilization && shift.start < best.start)) best = shift;
  }
  return best;
}

/** Minutes between finish and due date, when the order finishes on time; null otherwise. */
export function slackMinutes(due: string, expectedCompletion: string | null, latenessMinutes: number): number | null {
  if (expectedCompletion === null || latenessMinutes > 0) return null;
  return toMinutes(due) - toMinutes(expectedCompletion);
}

/* Reading the stored rows. */

const MATERIAL_SHOWN = 200;
const READ_CAP = 5_000;

const toPoint = (p: Row): ProjectionPoint => ({
  time: timeText(p.bucket_start),
  openingQty: fromSql(p.opening_qty),
  incomingQty: fromSql(p.incoming_qty),
  demandQty: fromSql(p.demand_qty),
  projectedQty: fromSql(p.projected_qty),
  safetyBreachQty: fromSql(p.safety_breach_qty),
  stockoutQty: fromSql(p.stockout_qty),
});

/** One component's stock over time in a run, named point by point; null when it has too many points to read. */
async function readStock(
  execute: Execute,
  runId: string,
  scenarioId: string,
  plantId: string,
  planningStart: string,
  itemId: string,
  orderId: string,
): Promise<{ points: ImpactStockPoint[]; more: number } | null> {
  const [projection, demands, lines, delays] = await Promise.all([
    select<Row>(
      execute,
      'SELECT bucket_start, opening_qty, incoming_qty, demand_qty, projected_qty, stockout_qty, safety_breach_qty FROM fact_material_projection ' +
        `WHERE calculation_run_id = ? AND item_id = ? ORDER BY bucket_start, projection_id LIMIT ${READ_CAP + 1}`,
      [runId, itemId],
    ),
    select<Row>(
      execute,
      'SELECT r.required_by_time, r.scrap_adjusted_qty, r.production_order_id, po.order_number FROM fact_material_requirement r ' +
        'LEFT JOIN core_production_order po ON po.production_order_id = r.production_order_id ' +
        `WHERE r.calculation_run_id = ? AND r.item_id = ? ORDER BY r.required_by_time, po.order_number, r.requirement_id LIMIT ${READ_CAP + 1}`,
      [runId, itemId],
    ),
    select<Row>(
      execute,
      'SELECT purchase_order_line_id, source_record_id, open_qty, expected_delivery_date FROM core_purchase_order_line ' +
        `WHERE plant_id = ? AND item_id = ? AND status IN ('OPEN', 'PARTIALLY_RECEIVED') AND open_qty > 0 ORDER BY expected_delivery_date, source_record_id LIMIT ${READ_CAP + 1}`,
      [plantId, itemId],
    ),
    select<Row>(
      execute,
      'SELECT e.target_entity_id, e.delta_minutes FROM schedule_scenario_effect se JOIN disruption_effect e ON e.effect_id = se.effect_id ' +
        "WHERE se.scenario_id = ? AND e.effect_type = 'DELAY_RECEIPT' ORDER BY e.created_at, e.effect_id",
      [scenarioId],
    ),
  ]);
  if (projection.length > READ_CAP || demands.length > READ_CAP || lines.length > READ_CAP) return null;
  const delayOf = new Map<string, number>();
  for (const d of delays) delayOf.set(text(d.target_entity_id), (delayOf.get(text(d.target_entity_id)) ?? 0) + Number(d.delta_minutes));
  const start = toMinutes(planningStart);
  const arrivals: Arrival[] = lines.map((l) => {
    const delay = delayOf.get(text(l.purchase_order_line_id)) ?? 0;
    // As the engine reads a receipt: moved by the delay, and an overdue one counts at the planning start.
    return { time: sqlTime(Math.max(start, toMinutes(timeText(l.expected_delivery_date)) + delay)), code: text(l.source_record_id), qty: fromSql(l.open_qty), delayMinutes: delay };
  });
  return stockPoints(
    planningStart,
    projection.map(toPoint),
    demands.map((d) => ({
      time: timeText(d.required_by_time),
      orderId: text(d.production_order_id),
      orderNumber: optText(d.order_number) ?? text(d.production_order_id),
      qty: fromSql(d.scrap_adjusted_qty),
    })),
    arrivals,
    orderId,
  );
}

export async function getOrderImpact(execute: Execute, disruptionId: unknown, orderId: unknown): Promise<OrderImpact | null> {
  const did = parseId(disruptionId);
  const oid = parseId(orderId);
  if (!did || !oid) return null;
  const root = await currentSetRoot(execute, did);
  if (!root || !isComputed(text(root.status))) return null;
  const scenarioId = text(root.scenario_id);
  const plantId = text(root.plant_id);
  const [[s], [order], runId, problems, [problemCount], ops] = await Promise.all([
    select<Row>(
      execute,
      'SELECT s.scenario_name, s.planning_start, s.planning_end, p.timezone FROM schedule_scenario s LEFT JOIN core_plant p ON p.plant_id = s.plant_id WHERE s.scenario_id = ?',
      [scenarioId],
    ),
    select<Row>(
      execute,
      'SELECT po.order_number, po.priority, po.remaining_qty, i.item_code, i.base_uom FROM core_production_order po JOIN core_item i ON i.item_id = po.item_id ' +
        'WHERE po.production_order_id = ? AND po.plant_id = ?',
      [oid, plantId],
    ),
    latestRun(execute, scenarioId),
    select<Row>(
      execute,
      "SELECT severity, constraint_type, description FROM schedule_constraint_violation WHERE scenario_id = ? AND affected_entity_type = 'ORDER' AND affected_entity_id = ? " +
        `ORDER BY severity, constraint_type, description, violation_id LIMIT ${VIOLATIONS_SHOWN}`,
      [scenarioId, oid],
    ),
    select<Row>(
      execute,
      "SELECT COUNT(*) AS n FROM schedule_constraint_violation WHERE scenario_id = ? AND affected_entity_type = 'ORDER' AND affected_entity_id = ?",
      [scenarioId, oid],
    ),
    select<Row>(
      execute,
      `SELECT ${OPERATION_COLUMNS} ${OPERATION_JOINS}WHERE so.scenario_id = ? AND so.production_order_id = ? ORDER BY ro.sequence_no, so.schedule_operation_id LIMIT ${MATERIAL_SHOWN}`,
      [scenarioId, oid],
    ),
  ]);
  if (!s || !order) return null;

  const [[risk], requirements] = runId
    ? await Promise.all([
        select<Row>(
          execute,
          'SELECT expected_completion, due_date, lateness_minutes, material_risk, capacity_risk, delivery_risk, risk_reason FROM fact_order_delivery_risk ' +
            'WHERE calculation_run_id = ? AND production_order_id = ? ORDER BY delivery_risk_id LIMIT 1',
          [runId, oid],
        ),
        // Each component with the projection at the time it is needed: how far below safety stock it is then.
        select<Row>(
          execute,
          'SELECT r.item_id, r.gross_requirement_qty, r.scrap_adjusted_qty, r.available_qty, r.allocated_qty, r.shortage_qty, r.required_by_time, ' +
            'i.item_code, i.base_uom, i.safety_stock_qty, p.safety_breach_qty FROM fact_material_requirement r LEFT JOIN core_item i ON i.item_id = r.item_id ' +
            'LEFT JOIN fact_material_projection p ON p.calculation_run_id = r.calculation_run_id AND p.item_id = r.item_id AND p.bucket_start = r.required_by_time ' +
            `WHERE r.calculation_run_id = ? AND r.production_order_id = ? ORDER BY i.item_code, r.item_id LIMIT ${MATERIAL_SHOWN}`,
          [runId, oid],
        ),
      ])
    : [[], []];

  const components = requirements.map((r) => ({
    itemId: text(r.item_id),
    itemCode: optText(r.item_code) ?? text(r.item_id),
    uom: text(r.base_uom),
    safetyStock: fromSql(r.safety_stock_qty ?? '0'),
    short: fromSql(r.shortage_qty),
    below: r.safety_breach_qty === null || r.safety_breach_qty === undefined ? 0n : fromSql(r.safety_breach_qty),
    row: r,
  }));
  const material: ImpactMaterialRow[] = components.map((c) => ({
    itemCode: c.itemCode,
    uom: c.uom,
    grossQty: formatDecimal(fromSql(c.row.gross_requirement_qty)),
    neededQty: formatDecimal(fromSql(c.row.scrap_adjusted_qty)),
    availableQty: formatDecimal(fromSql(c.row.available_qty)),
    allocatedQty: formatDecimal(fromSql(c.row.allocated_qty)),
    shortQty: formatDecimal(c.short),
    requiredBy: timeText(c.row.required_by_time),
    belowSafetyQty: formatDecimal(c.below),
  }));

  // Stock over time for the components that run short, then those that fall below safety stock.
  const order3 = (a: bigint, b: bigint) => (b > a ? 1 : b < a ? -1 : 0);
  const troubled = components
    .filter((c) => c.short > 0n || c.below > 0n)
    .sort((a, b) => order3(a.short, b.short) || order3(a.below, b.below) || a.itemCode.localeCompare(b.itemCode));
  const shownItems = runId ? troubled.slice(0, STOCK_ITEMS_SHOWN) : [];
  const stock: ImpactStock[] = await Promise.all(
    shownItems.map(async (c) => {
      const read = await readStock(execute, runId!, scenarioId, plantId, timeText(s.planning_start), c.itemId, oid);
      return { itemCode: c.itemCode, uom: c.uom, safetyStock: formatDecimal(c.safetyStock), points: read?.points ?? [], morePoints: read?.more ?? 0, tooMany: read === null };
    }),
  );

  // The machine shifts the order's placed operations run in: the basis of its capacity risk.
  const placed = ops.filter((o) => Number(o.sequence_no) > 0 && optText(o.equipment_id));
  const machineIds = [...new Set(placed.map((o) => text(o.equipment_id)))];
  const shifts: ShiftLoad[] =
    runId && placed.length > 0
      ? (
          await select<Row>(
            execute,
            'SELECT equipment_id, shift_start, shift_end, available_minutes, planned_load_minutes, utilization_pct FROM fact_equipment_capacity ' +
              `WHERE calculation_run_id = ? AND equipment_id IN (${inList(machineIds.length)}) AND shift_end > ? AND shift_start < ? ORDER BY equipment_id, shift_start LIMIT ${READ_CAP}`,
            [
              runId,
              ...machineIds,
              placed.map((o) => timeText(o.scheduled_start)).reduce((a, b) => (a < b ? a : b)),
              placed.map((o) => timeText(o.scheduled_end)).reduce((a, b) => (a > b ? a : b)),
            ],
          )
        ).map((r) => ({
          equipmentId: text(r.equipment_id),
          start: timeText(r.shift_start),
          end: timeText(r.shift_end),
          availableMinutes: Number(r.available_minutes),
          loadMinutes: Number(r.planned_load_minutes),
          utilization: fromSql(r.utilization_pct),
        }))
      : [];
  const operations: ImpactOperationRow[] = ops.map((o) => {
    const isPlaced = Number(o.sequence_no) > 0;
    const start = timeText(o.scheduled_start);
    const end = timeText(o.scheduled_end);
    const pausedAt = optTimeText(o.paused_at);
    const resumedAt = optTimeText(o.resumed_at);
    const busiest = isPlaced ? busiestShift(optText(o.equipment_id), start, end, shifts) : null;
    return {
      operation: operationName(o),
      workCenter: text(o.work_center_code),
      baselineMachine: optText(o.baseline_code) ?? optText(o.baseline_equipment_id),
      baselineStart: optTimeText(o.baseline_start),
      machine: optText(o.equipment_code) ?? optText(o.equipment_id),
      start,
      end,
      setupMinutes: Number(o.setup_minutes),
      changeoverMinutes: Number(o.changeover_minutes),
      runMinutes: Number(o.run_minutes),
      placed: isPlaced,
      pause: pausedAt && resumedAt ? { start: pausedAt, end: resumedAt } : null,
      status: text(o.operation_status),
      busiestShift: busiest && {
        start: busiest.start,
        end: busiest.end,
        availableMinutes: busiest.availableMinutes,
        loadMinutes: busiest.loadMinutes,
        utilization: formatDecimal(busiest.utilization),
      },
    };
  });

  const expected = risk ? optTimeText(risk.expected_completion) : null;
  return {
    orderNumber: text(order.order_number),
    itemCode: text(order.item_code),
    quantity: formatDecimal(fromSql(order.remaining_qty)),
    uom: text(order.base_uom),
    priority: Number(order.priority),
    timezone: text(s.timezone) || 'UTC',
    scenarioName: currentScenarioName(text(s.scenario_name)),
    planningEnd: timeText(s.planning_end),
    risk: risk
      ? { material: text(risk.material_risk), capacity: text(risk.capacity_risk), delivery: text(risk.delivery_risk), reason: optText(risk.risk_reason) ?? '' }
      : null,
    delivery: risk
      ? {
          due: timeText(risk.due_date),
          expectedCompletion: expected,
          latenessMinutes: Number(risk.lateness_minutes),
          slackMinutes: slackMinutes(timeText(risk.due_date), expected, Number(risk.lateness_minutes)),
        }
      : null,
    problems: problems.map((v) => ({ severity: text(v.severity) as 'ERROR' | 'WARNING', constraintType: text(v.constraint_type), description: text(v.description) })),
    problemCount: Number(problemCount?.n ?? 0),
    material,
    stock,
    moreStockItems: troubled.length - shownItems.length,
    operations,
    source: {
      calculationRunId: runId,
      tables: ['schedule_constraint_violation', 'fact_material_requirement', 'fact_material_projection', 'schedule_operation', 'fact_equipment_capacity', 'fact_order_delivery_risk'],
    },
  };
}
