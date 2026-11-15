// The disruption overlay: lays a scenario's effects over the plant data in memory. Core and raw rows
// never change; the same engine code then handles any delay, outage, quality hold or priority change,
// with any numbers (data dictionary, "Disruption effects (the overlay)").

import type { Effect, Minutes, PlantModel, Receipt, StockLine } from './types';

/** A plant model as one scenario sees it, once its effects are applied. */
export interface ScenarioView {
  model: PlantModel;
  /** Receipts after DELAY_RECEIPT effects, in time order (an overdue receipt counts at the planning start). */
  receipts: Receipt[];
  /** Stock after QUALITY_BLOCK effects. */
  stock: StockLine[];
  /** Each order's priority after PRIORITY_CHANGE effects. */
  priority: Map<string, number>;
  /** Per machine: merged windows when it can't run (downtime and EQUIPMENT_UNAVAILABLE), clipped to the horizon. */
  downWindows: Map<string, Array<[Minutes, Minutes]>>;
}

export function applyEffects(model: PlantModel, effects: Effect[]): ScenarioView {
  const delay = new Map<string, number>();
  const priority = new Map(model.orders.map((o) => [o.id, o.priority]));
  const stock = model.stock.map((s) => ({ ...s }));
  const windows: Array<{ equipmentId: string; start: Minutes; end: Minutes | null }> = [...model.downtime];

  for (const effect of effects) {
    switch (effect.type) {
      case 'DELAY_RECEIPT':
        delay.set(effect.purchaseOrderLineId, (delay.get(effect.purchaseOrderLineId) ?? 0) + effect.deltaMinutes);
        break;
      case 'EQUIPMENT_UNAVAILABLE':
        windows.push({ equipmentId: effect.equipmentId, start: effect.start, end: effect.end });
        break;
      case 'QUALITY_BLOCK': {
        // Moves qty from available to blocked, never below zero available.
        let left = effect.qty;
        for (const line of stock) {
          if (left <= 0n) break;
          if (line.itemId !== effect.itemId) continue;
          if (effect.locationId !== null && line.locationId !== effect.locationId) continue;
          const blocked = line.available > 0n ? (line.available < left ? line.available : left) : 0n;
          line.available -= blocked;
          left -= blocked;
        }
        break;
      }
      case 'PRIORITY_CHANGE':
        if (priority.has(effect.orderId)) priority.set(effect.orderId, effect.newPriority);
        break;
    }
  }

  const receipts = model.receipts
    .map((r) => ({ ...r, time: Math.max(model.planningStart, r.time + (delay.get(r.purchaseOrderLineId) ?? 0)) }))
    .sort((a, b) => a.time - b.time || a.code.localeCompare(b.code) || a.purchaseOrderLineId.localeCompare(b.purchaseOrderLineId));

  return { model, receipts, stock, priority, downWindows: mergeWindows(model, windows) };
}

function mergeWindows(
  model: PlantModel,
  windows: Array<{ equipmentId: string; start: Minutes; end: Minutes | null }>,
): Map<string, Array<[Minutes, Minutes]>> {
  const byMachine = new Map<string, Array<[Minutes, Minutes]>>();
  for (const w of windows) {
    const start = Math.max(w.start, model.planningStart);
    const end = Math.min(w.end ?? model.planningEnd, model.planningEnd);
    if (end <= start) continue;
    byMachine.set(w.equipmentId, [...(byMachine.get(w.equipmentId) ?? []), [start, end]]);
  }
  for (const [id, list] of byMachine) {
    list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: Array<[Minutes, Minutes]> = [];
    for (const [s, e] of list) {
      const last = merged[merged.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    byMachine.set(id, merged);
  }
  return byMachine;
}
