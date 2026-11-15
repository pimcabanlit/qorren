// Capacity facts and delivery risk for one computed scenario (data dictionary, Analytics tables and
// Calculations, "Risk levels"). Everything here is read off the finished schedule and the material
// figures; nothing here changes the schedule.

import { downMinutes, shiftCapacity, workingShifts } from './calendar';
import type { ScenarioView } from './overlay';
import { percent, qtyText, UNIT } from './qty';
import { minutesText, overlap } from './time';
import type {
  DeliveryRiskRow,
  EquipmentCapacityRow,
  Minutes,
  Order,
  ProjectionRow,
  RequirementRow,
  RiskLevel,
  ScheduledOperation,
  Shift,
  WorkCenterCapacityRow,
} from './types';

/** The thresholds behind the risk levels. These are the data dictionary's defaults. */
export interface RiskThresholds {
  /** A machine shift above this utilization (percent) is a MEDIUM capacity risk. */
  capacityMediumPct: number;
  /** Above this, LOW. */
  capacityLowPct: number;
  /** Slack (due − completion) under this many minutes is a MEDIUM delivery risk. */
  slackMediumMinutes: number;
  /** Under this, LOW. */
  slackLowMinutes: number;
}

export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
  capacityMediumPct: 90,
  capacityLowPct: 75,
  slackMediumMinutes: 240,
  slackLowMinutes: 1_440,
};

/** Working shifts that overlap the planning horizon. */
export function horizonShifts(view: ScenarioView): Shift[] {
  const { planningStart, planningEnd } = view.model;
  return workingShifts(view.model.shifts).filter((s) => s.end > planningStart && s.start < planningEnd);
}

/** One row per machine × working shift in the horizon, machines by code. */
export function equipmentCapacity(view: ScenarioView, schedule: ScheduledOperation[]): EquipmentCapacityRow[] {
  const { model } = view;
  const shifts = horizonShifts(view);
  const machines = [...model.machines.values()].sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id));
  const placedOn = new Map<string, ScheduledOperation[]>();
  for (const s of schedule) if (s.placed && s.equipmentId) placedOn.set(s.equipmentId, [...(placedOn.get(s.equipmentId) ?? []), s]);

  const rows: EquipmentCapacityRow[] = [];
  for (const machine of machines) {
    const ops = placedOn.get(machine.id) ?? [];
    for (const shift of shifts) {
      const available = shiftCapacity(view, machine.id, shift);
      const load = ops.reduce((sum, s) => sum + overlap(s.start, s.end, shift.start, shift.end), 0);
      rows.push({
        equipmentId: machine.id,
        shiftStart: shift.start,
        shiftEnd: shift.end,
        scheduledMinutes: machine.active ? shift.availableMinutes : 0,
        downtimeMinutes: machine.active ? downMinutes(view, machine.id, shift) : 0,
        availableMinutes: available,
        loadMinutes: load,
        utilizationPct: percent(load, available),
      });
    }
  }
  return rows;
}

/** One row per work center × working shift in the horizon: the sum over its machines. */
export function workCenterCapacity(view: ScenarioView, machineRows: EquipmentCapacityRow[]): WorkCenterCapacityRow[] {
  const { model } = view;
  const totals = new Map<string, { available: number; load: number; shiftEnd: Minutes }>();
  const keyOf = (workCenterId: string, shiftStart: Minutes) => `${workCenterId}|${shiftStart}`;
  for (const r of machineRows) {
    const workCenterId = model.machines.get(r.equipmentId)?.workCenterId;
    if (!workCenterId) continue;
    const key = keyOf(workCenterId, r.shiftStart);
    const t = totals.get(key) ?? { available: 0, load: 0, shiftEnd: r.shiftEnd };
    t.available += r.availableMinutes;
    t.load += r.loadMinutes;
    totals.set(key, t);
  }
  const rows: WorkCenterCapacityRow[] = [];
  const workCenters = [...model.workCenters.values()].sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id));
  for (const wc of workCenters) {
    for (const shift of horizonShifts(view)) {
      const t = totals.get(keyOf(wc.id, shift.start)) ?? { available: 0, load: 0, shiftEnd: shift.end };
      rows.push({
        workCenterId: wc.id,
        shiftStart: shift.start,
        shiftEnd: shift.end,
        availableMinutes: t.available,
        loadMinutes: t.load,
        remainingMinutes: t.available - t.load,
        utilizationPct: percent(t.load, t.available),
      });
    }
  }
  return rows;
}

/** An order's last operation in the schedule, by sequence; null when it has none. */
export function orderCompletion(view: ScenarioView, schedule: ScheduledOperation[]): Map<string, { finished: boolean; end: Minutes }> {
  const seq = new Map(view.model.operations.map((o) => [o.id, o.sequenceNo]));
  const result = new Map<string, { finished: boolean; end: Minutes; lastSeq: number; allPlaced: boolean }>();
  for (const s of schedule) {
    const n = seq.get(s.operationId) ?? 0;
    const current = result.get(s.orderId);
    if (!current) {
      result.set(s.orderId, { finished: s.placed, end: s.end, lastSeq: n, allPlaced: s.placed });
      continue;
    }
    current.allPlaced &&= s.placed;
    if (n > current.lastSeq) {
      current.lastSeq = n;
      current.end = s.end;
    }
    current.finished = current.allPlaced;
  }
  return new Map([...result.entries()].map(([id, r]) => [id, { finished: r.finished, end: r.end }]));
}

/**
 * Lateness of an order: max(0, completion − due). An order that can't be finished within the horizon
 * has no completion; its lateness is counted up to the horizon end, and it is never on time.
 */
export function lateness(order: Order, completion: { finished: boolean; end: Minutes } | undefined, planningEnd: Minutes): number {
  const end = completion?.finished ? completion.end : planningEnd;
  return Math.max(0, end - order.due);
}

/** Orders that have operations in this scenario, by order number. */
export function scheduledOrders(view: ScenarioView, schedule: ScheduledOperation[]): Order[] {
  const ids = new Set(schedule.map((s) => s.orderId));
  return view.model.orders.filter((o) => ids.has(o.id)).sort((a, b) => a.number.localeCompare(b.number) || a.id.localeCompare(b.id));
}

const LEVELS: RiskLevel[] = ['NONE', 'LOW', 'MEDIUM', 'HIGH'];
const worst = (a: RiskLevel, b: RiskLevel): RiskLevel => (LEVELS.indexOf(a) >= LEVELS.indexOf(b) ? a : b);

/** One row per order in the scenario: material, capacity and delivery risk, and why. */
export function deliveryRisk(
  view: ScenarioView,
  schedule: ScheduledOperation[],
  requirements: RequirementRow[],
  projection: ProjectionRow[],
  machineRows: EquipmentCapacityRow[],
  thresholds: RiskThresholds = DEFAULT_RISK_THRESHOLDS,
): DeliveryRiskRow[] {
  const { model } = view;
  const itemCode = (id: string) => model.items.get(id)?.code ?? id;
  const machineCode = (id: string) => model.machines.get(id)?.code ?? id;
  const completion = orderCompletion(view, schedule);
  const breachAt = new Map(projection.map((p) => [`${p.itemId}|${p.time}`, p]));
  const shiftUtil = new Map(machineRows.map((r) => [`${r.equipmentId}|${r.shiftStart}`, r]));
  const shifts = horizonShifts(view);
  const mediumPct = BigInt(thresholds.capacityMediumPct) * UNIT;
  const lowPct = BigInt(thresholds.capacityLowPct) * UNIT;

  return scheduledOrders(view, schedule).map((order) => {
    const reasons: string[] = [];
    const ops = schedule.filter((s) => s.orderId === order.id);

    // Material: a stockout for this order, or taking its material leaves a component below safety stock.
    let materialRisk: RiskLevel = 'NONE';
    for (const r of requirements.filter((x) => x.orderId === order.id)) {
      if (r.shortageQty > 0n) {
        materialRisk = 'HIGH';
        reasons.push(`short ${qtyText(r.shortageQty)} of ${itemCode(r.itemId)}`);
        continue;
      }
      const p = breachAt.get(`${r.itemId}|${r.requiredBy}`);
      if (p && p.safetyBreachQty > 0n) {
        materialRisk = worst(materialRisk, 'MEDIUM');
        reasons.push(`${itemCode(r.itemId)} ${qtyText(p.safetyBreachQty)} below safety stock`);
      }
    }

    // Capacity: an operation not placed, or one in a busy machine shift.
    let capacityRisk: RiskLevel = 'NONE';
    let busiest: { pct: bigint; equipmentId: string } | undefined;
    for (const s of ops) {
      if (!s.placed || !s.equipmentId) {
        capacityRisk = 'HIGH';
        continue;
      }
      for (const shift of shifts) {
        if (overlap(s.start, s.end, shift.start, shift.end) === 0) continue;
        const row = shiftUtil.get(`${s.equipmentId}|${shift.start}`);
        if (row && (!busiest || row.utilizationPct > busiest.pct)) busiest = { pct: row.utilizationPct, equipmentId: s.equipmentId };
      }
    }
    if (capacityRisk === 'HIGH') reasons.push('an operation cannot be placed in the planning horizon');
    else if (busiest && busiest.pct > lowPct) {
      capacityRisk = busiest.pct > mediumPct ? 'MEDIUM' : 'LOW';
      reasons.push(`${machineCode(busiest.equipmentId)} above ${busiest.pct > mediumPct ? thresholds.capacityMediumPct : thresholds.capacityLowPct}% in a shift it runs in`);
    }

    // Delivery: late, or little slack before the due date.
    const done = completion.get(order.id);
    const late = lateness(order, done, model.planningEnd);
    let deliveryRisk: RiskLevel = 'NONE';
    if (!done?.finished) {
      deliveryRisk = 'HIGH';
      reasons.push('not finished within the planning horizon');
    } else if (late > 0) {
      deliveryRisk = 'HIGH';
      reasons.push(`${minutesText(late)} late`);
    } else {
      const slack = order.due - done.end;
      if (slack < thresholds.slackMediumMinutes) deliveryRisk = 'MEDIUM';
      else if (slack < thresholds.slackLowMinutes) deliveryRisk = 'LOW';
      if (deliveryRisk !== 'NONE') reasons.push(`${minutesText(slack)} of slack`);
    }

    return {
      orderId: order.id,
      expectedCompletion: done?.finished ? done.end : null,
      due: order.due,
      latenessMinutes: late,
      materialRisk,
      capacityRisk,
      deliveryRisk,
      reason: reasons.length > 0 ? `${capitalise(reasons.join('; '))}.` : '',
    };
  });
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
