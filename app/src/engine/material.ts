// Material: opening stock, time-phased allocation and the projection (data dictionary, Calculations).
// All locations of a plant are pooled in the MVP. Every component of an order is needed at the start
// of the order's first operation.
//
// Two separate pieces of code look at material, on purpose:
// - `MaterialBook` is what the scheduler asks "when could this order start without leaving any
//   order short?" while it places operations.
// - `allocate` and `project` compute the stored figures from a finished schedule. The validator uses
//   `allocate`, not the scheduler's book, to decide whether anything is short.

import type { Decimal4 } from '../data/decimal';
import type { OrderNeed } from './explosion';
import type { ScenarioView } from './overlay';
import { maxQty, minQty } from './qty';
import type { Minutes, ProjectionRow, RequirementRow } from './types';

/** Usable stock per item at the planning start, all locations together. */
export function openingStock(view: ScenarioView): Map<string, Decimal4> {
  const result = new Map<string, Decimal4>();
  for (const line of view.stock) result.set(line.itemId, (result.get(line.itemId) ?? 0n) + line.available);
  return result;
}

interface Event {
  time: Minutes;
  qty: Decimal4;
}

/**
 * Supply and committed demand of one item over time. An order can start at `t` without anyone running
 * short when, at every point from `t` on, supply so far covers demand so far plus its own need.
 */
class ItemBook {
  private readonly demands: Event[] = [];

  constructor(
    private readonly opening: Decimal4,
    private readonly receipts: Event[],
  ) {}

  private balanceAt(t: Minutes): Decimal4 {
    let balance = this.opening;
    for (const r of this.receipts) if (r.time <= t) balance += r.qty;
    for (const d of this.demands) if (d.time <= t) balance -= d.qty;
    return balance;
  }

  /** The lowest balance at `t` or any later change point. */
  private lowestFrom(t: Minutes): Decimal4 {
    let lowest = this.balanceAt(t);
    for (const e of [...this.receipts, ...this.demands]) {
      if (e.time > t) {
        const b = this.balanceAt(e.time);
        if (b < lowest) lowest = b;
      }
    }
    return lowest;
  }

  /** The earliest time at or after `from` when `qty` can be taken; null if never. */
  earliest(qty: Decimal4, from: Minutes): Minutes | null {
    const candidates = [from, ...this.receipts.map((r) => r.time).filter((t) => t > from)];
    for (const t of candidates) if (this.lowestFrom(t) >= qty) return t;
    return null;
  }

  commit(time: Minutes, qty: Decimal4): void {
    this.demands.push({ time, qty });
  }
}

/** The scheduler's view of material: one book per item. */
export class MaterialBook {
  private readonly books = new Map<string, ItemBook>();
  private readonly opening: Map<string, Decimal4>;

  constructor(private readonly view: ScenarioView) {
    this.opening = openingStock(view);
  }

  private book(itemId: string): ItemBook {
    let book = this.books.get(itemId);
    if (!book) {
      const opening = this.opening.get(itemId) ?? 0n;
      const receipts = this.view.receipts.filter((r) => r.itemId === itemId).map((r) => ({ time: r.time, qty: r.qty }));
      book = new ItemBook(opening, receipts);
      this.books.set(itemId, book);
    }
    return book;
  }

  /**
   * The earliest time at or after `from` when every need can be taken without leaving an order already
   * placed short, or the item that never has enough.
   */
  earliest(needs: OrderNeed[], from: Minutes): { time: Minutes } | { shortItemId: string } {
    let time = from;
    // Each item's answer only moves later as `time` does, so a second pass settles it.
    for (let pass = 0; pass < needs.length + 1; pass += 1) {
      let moved = false;
      for (const need of needs) {
        const t = this.book(need.itemId).earliest(need.scrapAdjustedQty, time);
        if (t === null) return { shortItemId: need.itemId };
        if (t > time) {
          time = t;
          moved = true;
        }
      }
      if (!moved) return { time };
    }
    return { time };
  }

  commit(needs: OrderNeed[], time: Minutes): void {
    for (const need of needs) this.book(need.itemId).commit(time, need.scrapAdjustedQty);
  }
}

/** An order's needs with the time they are needed and the order's priority in this scenario. */
export interface TimedNeeds {
  orderId: string;
  orderNumber: string;
  priority: number;
  requiredBy: Minutes;
  needs: OrderNeed[];
}

/**
 * Time-phased allocation. Requirements are taken in order of time needed, then priority (1 first),
 * then order number. Each is covered from opening stock plus receipts arriving at or before the time
 * it is needed, less what earlier requirements took. A receipt arriving later can't cover it.
 */
export function allocate(view: ScenarioView, orders: TimedNeeds[]): RequirementRow[] {
  const opening = openingStock(view);
  const taken = new Map<string, Decimal4>();
  const sorted = [...orders].sort(
    (a, b) => a.requiredBy - b.requiredBy || a.priority - b.priority || a.orderNumber.localeCompare(b.orderNumber) || a.orderId.localeCompare(b.orderId),
  );
  const rows: RequirementRow[] = [];
  for (const o of sorted) {
    for (const need of o.needs) {
      const arrived = view.receipts.filter((r) => r.itemId === need.itemId && r.time <= o.requiredBy).reduce((sum, r) => sum + r.qty, 0n);
      const available = (opening.get(need.itemId) ?? 0n) + arrived - (taken.get(need.itemId) ?? 0n);
      const allocated = minQty(need.scrapAdjustedQty, maxQty(0n, available));
      taken.set(need.itemId, (taken.get(need.itemId) ?? 0n) + allocated);
      rows.push({
        orderId: o.orderId,
        itemId: need.itemId,
        grossQty: need.grossQty,
        scrapAdjustedQty: need.scrapAdjustedQty,
        allocatedQty: allocated,
        availableQty: available,
        shortageQty: need.scrapAdjustedQty - allocated,
        requiredBy: o.requiredBy,
      });
    }
  }
  return rows;
}

/**
 * The projection per item with demand, one row per change point (a receipt or a requirement):
 * projected = opening + incoming − demand; stockout = max(0, −projected);
 * safety breach = max(0, safety stock − max(0, projected)).
 */
export function project(view: ScenarioView, requirements: RequirementRow[]): ProjectionRow[] {
  const opening = openingStock(view);
  const items = [...new Set(requirements.map((r) => r.itemId))];
  const code = (id: string) => view.model.items.get(id)?.code ?? id;
  items.sort((a, b) => code(a).localeCompare(code(b)) || a.localeCompare(b));

  const rows: ProjectionRow[] = [];
  for (const itemId of items) {
    const points = new Map<Minutes, { incoming: Decimal4; demand: Decimal4 }>();
    const at = (t: Minutes) => {
      let p = points.get(t);
      if (!p) {
        p = { incoming: 0n, demand: 0n };
        points.set(t, p);
      }
      return p;
    };
    for (const r of view.receipts) if (r.itemId === itemId && r.time <= view.model.planningEnd) at(r.time).incoming += r.qty;
    for (const r of requirements) if (r.itemId === itemId) at(r.requiredBy).demand += r.scrapAdjustedQty;

    const safety = view.model.items.get(itemId)?.safetyStock ?? 0n;
    let balance = opening.get(itemId) ?? 0n;
    for (const time of [...points.keys()].sort((a, b) => a - b)) {
      const p = points.get(time)!;
      const projected = balance + p.incoming - p.demand;
      rows.push({
        itemId,
        time,
        openingQty: balance,
        incomingQty: p.incoming,
        demandQty: p.demand,
        projectedQty: projected,
        safetyStockQty: safety,
        stockoutQty: maxQty(0n, -projected),
        safetyBreachQty: maxQty(0n, safety - maxQty(0n, projected)),
      });
      balance = projected;
    }
  }
  return rows;
}
