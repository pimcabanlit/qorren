// BOM explosion (data dictionary, Calculations). From each order's item through its BOM, multiplying
// quantities through every level with each level's scrap applied at that level. A subassembly that has
// its own production order linked to this one is not exploded further: the child order supplies it
// (`coveredByOrderId`), and its components belong to the child order. A subassembly without its own
// order is exploded through (a phantom). What is left are the order's material requirements.

import { mulUp, withScrap } from './qty';
import type { Decimal4 } from '../data/decimal';
import type { ExplosionRow, Order, PlantModel } from './types';

/** One material an order needs at the start of its first operation. */
export interface OrderNeed {
  orderId: string;
  itemId: string;
  /** Before this level's scrap. */
  grossQty: Decimal4;
  scrapAdjustedQty: Decimal4;
}

export interface Explosion {
  rows: ExplosionRow[];
  /** Needs per order, by component item code, so the order is the same on every run. */
  needs: Map<string, OrderNeed[]>;
}

/** Orders in the scheduling queue: not completed or cancelled, with something left to make. */
export function isSchedulable(order: Order): boolean {
  return order.status !== 'COMPLETED' && order.status !== 'CANCELLED' && order.remainingQty > 0n;
}

/** Deep enough for any real BOM; a cycle (rejected at import) can't loop forever. */
const MAX_LEVELS = 20;

export function explode(model: PlantModel): Explosion {
  const children = new Map<string, Order[]>();
  for (const o of model.orders) {
    if (o.parentOrderId === null || o.status === 'CANCELLED') continue;
    children.set(o.parentOrderId, [...(children.get(o.parentOrderId) ?? []), o]);
  }

  const rows: ExplosionRow[] = [];
  const needs = new Map<string, OrderNeed[]>();

  for (const order of model.orders.filter(isSchedulable)) {
    const totals = new Map<string, { gross: Decimal4; adjusted: Decimal4 }>();
    const covering = children.get(order.id) ?? [];

    const walk = (itemId: string, qty: Decimal4, level: number, path: Set<string>) => {
      const bom = model.boms.get(itemId);
      if (!bom) return;
      for (const line of bom.lines) {
        const component = model.items.get(line.componentItemId);
        const gross = mulUp(qty, line.quantityPer);
        const required = withScrap(qty, line.quantityPer, line.scrapFactor);
        // A child order may supply a subassembly at any level (the import checks it is in the BOM).
        const cover = covering.find((c) => c.itemId === line.componentItemId);
        rows.push({
          orderId: order.id,
          parentItemId: itemId,
          componentItemId: line.componentItemId,
          bomId: bom.bomId,
          level,
          requiredQty: required,
          uom: component?.uom ?? '',
          coveredByOrderId: cover?.id ?? null,
        });
        if (cover) continue;
        const phantom =
          component?.type === 'SUBASSEMBLY' &&
          model.boms.has(line.componentItemId) &&
          !path.has(line.componentItemId) &&
          level < MAX_LEVELS;
        if (phantom) {
          walk(line.componentItemId, required, level + 1, new Set(path).add(line.componentItemId));
        } else {
          const t = totals.get(line.componentItemId) ?? { gross: 0n, adjusted: 0n };
          totals.set(line.componentItemId, { gross: t.gross + gross, adjusted: t.adjusted + required });
        }
      }
    };
    walk(order.itemId, order.remainingQty, 1, new Set([order.itemId]));

    const code = (id: string) => model.items.get(id)?.code ?? id;
    needs.set(
      order.id,
      [...totals.entries()]
        .sort(([a], [b]) => code(a).localeCompare(code(b)) || a.localeCompare(b))
        .map(([itemId, t]) => ({ orderId: order.id, itemId, grossQty: t.gross, scrapAdjustedQty: t.adjusted })),
    );
  }
  return { rows, needs };
}
