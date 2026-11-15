// The eight scenario KPIs (data dictionary, Calculations, "KPIs"). Every value is a Decimal4, the
// scale of schedule_kpi.kpi_value.

import { orderCompletion, lateness, scheduledOrders } from './analytics';
import type { ScenarioView } from './overlay';
import { percent, units } from './qty';
import type { EquipmentCapacityRow, Kpis, ProjectionRow, ScheduledOperation } from './types';

export function computeKpis(
  view: ScenarioView,
  schedule: ScheduledOperation[],
  projection: ProjectionRow[],
  machineRows: EquipmentCapacityRow[],
): Kpis {
  const { model } = view;
  const orders = scheduledOrders(view, schedule);
  const completion = orderCompletion(view, schedule);

  let onTime = 0;
  let lateOrders = 0;
  let totalLateness = 0;
  for (const order of orders) {
    const done = completion.get(order.id);
    const late = lateness(order, done, model.planningEnd);
    totalLateness += late;
    // An order not finished within the horizon is never on time, even before its due date.
    if (late === 0 && done?.finished) onTime += 1;
    else lateOrders += 1;
  }

  // Utilization over the machines used in this scenario.
  const used = new Set(schedule.filter((s) => s.placed && s.equipmentId).map((s) => s.equipmentId!));
  let load = 0;
  let available = 0;
  for (const r of machineRows) {
    if (!used.has(r.equipmentId)) continue;
    load += r.loadMinutes;
    available += r.availableMinutes;
  }

  let changeover = 0;
  let moved = 0;
  let shifted = 0;
  for (const s of schedule) {
    changeover += s.changeoverMinutes;
    const machineChanged = s.baselineEquipmentId !== null && s.equipmentId !== s.baselineEquipmentId;
    const startChanged = s.baselineStart !== null && s.start !== s.baselineStart;
    if (machineChanged || startChanged || !s.placed) moved += 1;
    if (s.baselineStart !== null) shifted += Math.abs(s.start - s.baselineStart);
  }

  // Largest safety breach of each item over the horizon, summed over items.
  const largest = new Map<string, bigint>();
  for (const p of projection) if (p.safetyBreachQty > (largest.get(p.itemId) ?? 0n)) largest.set(p.itemId, p.safetyBreachQty);
  let breach = 0n;
  for (const v of largest.values()) breach += v;

  return {
    ON_TIME_RATE: percent(onTime, orders.length),
    TOTAL_LATENESS: units(totalLateness),
    LATE_ORDERS: units(lateOrders),
    UTILIZATION: percent(load, available),
    CHANGEOVER_TIME: units(changeover),
    OPS_MOVED: units(moved),
    START_SHIFT_MINUTES: units(shifted),
    SAFETY_BREACH_QTY: breach,
  };
}
