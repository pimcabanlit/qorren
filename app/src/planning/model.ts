// Reads one plant's core tables into the engine's PlantModel. Two steps, so the same parsing serves
// Forge SQL in the app and plain rows in the unit tests:
// - `readCoreRows` runs the SELECTs (every one with an ORDER BY, so the engine always sees the rows in
//   the same order) and returns the rows as Forge SQL gives them;
// - `buildPlantModel` turns those rows into the model: it picks the planning horizon, the latest stock
//   count per item and location, the open receipts and each item's BOM.
//
// The planning horizon (decided for Phase 3): it starts at the plant's latest inventory snapshot time,
// the moment stock is known, or at the first shift when there is no snapshot, and it ends at the end of
// the last shift in the calendar.

import { fromSql, type Decimal4 } from '../data/decimal';
import { select, type Execute } from '../data/db';
import { toMinutes } from '../engine/time';
import type { Bom, CapableMachine, Machine, Minutes, Operation, Order, PlantModel, Receipt, RoutingOperation, Shift, StockLine } from '../engine/types';

export type Row = Record<string, unknown>;

/** The rows of every core table the engine reads, for one plant. Column names as in the data dictionary. */
export interface CoreRows {
  plant: Row;
  workCenters: Row[];
  machines: Row[];
  shifts: Row[];
  items: Row[];
  bomComponents: Row[];
  routingOperations: Row[];
  operationEquipment: Row[];
  changeoverRules: Row[];
  orders: Row[];
  operations: Row[];
  inventory: Row[];
  purchaseLines: Row[];
  downtime: Row[];
}

const text = (v: unknown): string => String(v ?? '');
const optText = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));
const int = (v: unknown): number => Number(v ?? 0);
const qty = (v: unknown): Decimal4 => fromSql(v ?? '0');
/** A DATETIME as Forge SQL returns it (text), or a Date from a driver. */
const minutes = (v: unknown): Minutes => toMinutes(v instanceof Date ? v.toISOString() : text(v));
const optMinutes = (v: unknown): Minutes | null => (v === null || v === undefined || v === '' ? null : minutes(v));
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'TRUE';

/** The plant's plans, in the shape the engine reads. */
export function buildPlantModel(rows: CoreRows): PlantModel {
  const plantId = text(rows.plant.plant_id);

  const shifts: Shift[] = rows.shifts.map((r) => ({
    start: minutes(r.shift_start),
    end: minutes(r.shift_end),
    availableMinutes: int(r.available_minutes),
    working: bool(r.is_working_day),
  }));
  const snapshotTimes = rows.inventory.map((r) => minutes(r.as_of_time));
  const firstShift = shifts.length > 0 ? Math.min(...shifts.map((s) => s.start)) : 0;
  const planningStart = snapshotTimes.length > 0 ? Math.max(...snapshotTimes) : firstShift;
  const lastShift = shifts.length > 0 ? Math.max(...shifts.map((s) => s.end)) : planningStart;
  const planningEnd = Math.max(planningStart, lastShift);

  const items = new Map(
    rows.items.map((r) => [
      text(r.item_id),
      {
        id: text(r.item_id),
        code: text(r.item_code),
        name: text(r.item_name),
        type: text(r.item_type),
        category: optText(r.item_category),
        uom: text(r.base_uom),
        safetyStock: qty(r.safety_stock_qty),
      },
    ]),
  );

  // One BOM per parent item: the version valid on the planning start's date, latest first. The import
  // already keeps only the version current when it ran; this guards a core table holding more than one.
  const startDate = new Date(planningStart * 60_000).toISOString().slice(0, 10);
  const versions = new Map<string, Map<string, Row[]>>();
  for (const r of rows.bomComponents) {
    const from = text(r.effective_from).slice(0, 10);
    const to = optText(r.effective_to)?.slice(0, 10) ?? null;
    if (from > startDate || (to !== null && to <= startDate)) continue;
    const parent = text(r.parent_item_id);
    const byBom = versions.get(parent) ?? new Map<string, Row[]>();
    byBom.set(text(r.bom_id), [...(byBom.get(text(r.bom_id)) ?? []), r]);
    versions.set(parent, byBom);
  }
  const boms = new Map<string, Bom>();
  for (const [parent, byBom] of versions) {
    const [bomId, lines] = [...byBom.entries()].sort(
      ([a, la], [b, lb]) => text(lb[0].effective_from).localeCompare(text(la[0].effective_from)) || a.localeCompare(b),
    )[0];
    boms.set(parent, {
      bomId,
      parentItemId: parent,
      lines: lines
        .map((l) => ({ componentItemId: text(l.component_item_id), quantityPer: qty(l.quantity_per), scrapFactor: qty(l.scrap_factor), sequenceNo: int(l.sequence_no) }))
        .sort((a, b) => a.sequenceNo - b.sequenceNo),
    });
  }

  const routingOperations = new Map<string, RoutingOperation>(
    rows.routingOperations.map((r) => [
      text(r.routing_operation_id),
      {
        id: text(r.routing_operation_id),
        code: text(r.operation_code),
        name: text(r.operation_name),
        workCenterId: text(r.work_center_id),
        setupMinutes: int(r.setup_minutes),
        runMinutesPerUnit: qty(r.run_minutes_per_unit),
        queueMinutes: int(r.queue_minutes),
        transferMinutes: int(r.transfer_minutes),
      },
    ]),
  );

  const capable = new Map<string, CapableMachine[]>();
  for (const r of rows.operationEquipment) {
    const id = text(r.routing_operation_id);
    capable.set(id, [...(capable.get(id) ?? []), { equipmentId: text(r.equipment_id), isPrimary: bool(r.is_primary), efficiency: qty(r.efficiency_factor) }]);
  }

  const machines = new Map<string, Machine>(
    rows.machines.map((r) => [
      text(r.equipment_id),
      { id: text(r.equipment_id), code: text(r.equipment_code), workCenterId: text(r.work_center_id), active: text(r.status) === 'ACTIVE' },
    ]),
  );
  const workCenters = new Map(rows.workCenters.map((r) => [text(r.work_center_id), { id: text(r.work_center_id), code: text(r.work_center_code) }]));

  const orders: Order[] = rows.orders.map((r) => ({
    id: text(r.production_order_id),
    number: text(r.order_number),
    itemId: text(r.item_id),
    remainingQty: qty(r.remaining_qty),
    due: minutes(r.due_date),
    priority: int(r.priority),
    status: text(r.status),
    parentOrderId: optText(r.parent_production_order_id),
  }));
  const operations: Operation[] = rows.operations.map((r) => ({
    id: text(r.order_operation_id),
    orderId: text(r.production_order_id),
    sequenceNo: int(r.sequence_no),
    routingOperationId: text(r.routing_operation_id),
    workCenterId: text(r.work_center_id),
    baselineEquipmentId: optText(r.equipment_id),
    baselineStart: optMinutes(r.planned_start),
    status: text(r.status),
  }));

  // Stock: per item and location, the latest snapshot at or before the planning start.
  const latest = new Map<string, Row>();
  for (const r of rows.inventory) {
    const t = minutes(r.as_of_time);
    if (t > planningStart) continue;
    const key = `${text(r.item_id)}|${text(r.location_id)}`;
    const current = latest.get(key);
    if (!current || t > minutes(current.as_of_time)) latest.set(key, r);
  }
  const stock: StockLine[] = [...latest.values()].map((r) => ({ itemId: text(r.item_id), locationId: text(r.location_id), available: qty(r.available_qty) }));

  // Receipts: what is still to arrive on open lines.
  const receipts: Receipt[] = rows.purchaseLines
    .filter((r) => (text(r.status) === 'OPEN' || text(r.status) === 'PARTIALLY_RECEIVED') && qty(r.open_qty) > 0n)
    .map((r) => ({
      purchaseOrderLineId: text(r.purchase_order_line_id),
      code: text(r.source_record_id),
      itemId: text(r.item_id),
      qty: qty(r.open_qty),
      time: minutes(r.expected_delivery_date),
    }));

  return {
    plantId,
    planningStart,
    planningEnd,
    items,
    boms,
    routingOperations,
    capable,
    machines,
    workCenters,
    shifts,
    downtime: rows.downtime.map((r) => ({ equipmentId: text(r.equipment_id), start: minutes(r.start_time), end: optMinutes(r.end_time) })),
    changeoverRules: rows.changeoverRules.map((r) => ({
      workCenterId: text(r.work_center_id),
      from: text(r.from_item_category),
      to: text(r.to_item_category),
      minutes: int(r.changeover_minutes),
    })),
    orders,
    operations,
    stock,
    receipts,
  };
}

/** The plant with this ID, or null. */
export async function readCoreRows(execute: Execute, plantId: string): Promise<CoreRows | null> {
  const [plant] = await select<Row>(execute, 'SELECT plant_id, plant_name, timezone FROM core_plant WHERE plant_id = ?', [plantId]);
  if (!plant) return null;
  const q = (query: string, params: unknown[] = [plantId]) => select<Row>(execute, query, params);
  // The plant's work centers, for the tables that hang off them.
  const wcOfPlant = 'SELECT work_center_id FROM core_work_center WHERE plant_id = ?';
  return {
    plant,
    workCenters: await q('SELECT work_center_id, work_center_code FROM core_work_center WHERE plant_id = ? ORDER BY work_center_code, work_center_id'),
    machines: await q('SELECT equipment_id, equipment_code, work_center_id, status FROM core_equipment WHERE plant_id = ? ORDER BY equipment_code, equipment_id'),
    shifts: await q(
      'SELECT shift_start, shift_end, available_minutes, is_working_day FROM core_work_calendar WHERE plant_id = ? ORDER BY shift_start, shift_end, shift_code',
    ),
    // Items are shared by plants; the engine reads every item (the MVP has one plant).
    items: await q(
      'SELECT item_id, item_code, item_name, item_type, item_category, base_uom, safety_stock_qty FROM core_item ORDER BY item_code, item_id',
      [],
    ),
    bomComponents: await q(
      'SELECT bom_id, parent_item_id, component_item_id, quantity_per, scrap_factor, sequence_no, effective_from, effective_to ' +
        'FROM core_bom_component ORDER BY parent_item_id, bom_id, sequence_no',
      [],
    ),
    routingOperations: await q(
      'SELECT routing_operation_id, operation_code, operation_name, work_center_id, setup_minutes, run_minutes_per_unit, queue_minutes, transfer_minutes ' +
        `FROM core_routing_operation WHERE work_center_id IN (${wcOfPlant}) ORDER BY routing_id, sequence_no, routing_operation_id`,
    ),
    operationEquipment: await q(
      'SELECT oe.routing_operation_id, oe.equipment_id, oe.is_primary, oe.efficiency_factor FROM core_operation_equipment oe ' +
        'JOIN core_equipment e ON e.equipment_id = oe.equipment_id WHERE e.plant_id = ? ORDER BY oe.routing_operation_id, e.equipment_code, oe.equipment_id',
    ),
    changeoverRules: await q(
      'SELECT work_center_id, from_item_category, to_item_category, changeover_minutes FROM core_changeover_rule ' +
        `WHERE work_center_id IN (${wcOfPlant}) ORDER BY work_center_id, from_item_category, to_item_category`,
    ),
    orders: await q(
      'SELECT production_order_id, order_number, item_id, remaining_qty, due_date, priority, status, parent_production_order_id ' +
        'FROM core_production_order WHERE plant_id = ? ORDER BY order_number, production_order_id',
    ),
    operations: await q(
      'SELECT op.order_operation_id, op.production_order_id, op.sequence_no, op.routing_operation_id, op.work_center_id, op.equipment_id, op.planned_start, op.status ' +
        'FROM core_production_order_operation op JOIN core_production_order po ON po.production_order_id = op.production_order_id ' +
        'WHERE po.plant_id = ? ORDER BY po.order_number, op.sequence_no, op.order_operation_id',
    ),
    inventory: await q(
      'SELECT item_id, location_id, available_qty, as_of_time FROM core_inventory_position WHERE plant_id = ? ' +
        'AND as_of_time = (SELECT MAX(l.as_of_time) FROM core_inventory_position l WHERE l.plant_id = core_inventory_position.plant_id ' +
        'AND l.item_id = core_inventory_position.item_id AND l.location_id = core_inventory_position.location_id) ' +
        'ORDER BY item_id, location_id',
    ),
    purchaseLines: await q(
      'SELECT purchase_order_line_id, source_record_id, item_id, open_qty, expected_delivery_date, status FROM core_purchase_order_line ' +
        "WHERE plant_id = ? AND status IN ('OPEN', 'PARTIALLY_RECEIVED') ORDER BY expected_delivery_date, source_record_id, purchase_order_line_id",
    ),
    downtime: await q(
      'SELECT d.equipment_id, d.start_time, d.end_time FROM core_equipment_downtime d JOIN core_equipment e ON e.equipment_id = d.equipment_id ' +
        'WHERE e.plant_id = ? ORDER BY d.equipment_id, d.start_time, d.downtime_id',
    ),
  };
}

/** The plants with core data, by name: the disruption screen picks one. */
export async function listPlants(execute: Execute): Promise<Array<{ plantId: string; name: string; timezone: string }>> {
  const rows = await select<Row>(execute, 'SELECT plant_id, plant_name, timezone FROM core_plant ORDER BY plant_name, plant_id LIMIT 20');
  return rows.map((r) => ({ plantId: text(r.plant_id), name: text(r.plant_name), timezone: text(r.timezone) }));
}
