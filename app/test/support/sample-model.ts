// The sample plant's CSV files as core rows, with each record's source ID as its internal ID, so the
// engine tests run on the sample plant without a database. The integration test checks that the same
// plant imported into TiDB and read back with readCoreRows gives the same KPIs.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCsv } from '../../src/data/csv';
import { formatDecimal, parseDecimal } from '../../src/data/decimal';
import { buildPlantModel, type CoreRows, type Row } from '../../src/planning/model';
import { toMinutes } from '../../src/engine/time';
import type { Effect, PlantModel } from '../../src/engine/types';

const DIR = join(__dirname, '..', '..', 'sample-plant');

function load(name: string): Record<string, string>[] {
  const [head, ...records] = parseCsv(readFileSync(join(DIR, `${name}.csv`), 'utf8'));
  return records.map((r) => Object.fromEntries(head.values.map((h, i) => [h, r.values[i] ?? ''])));
}

const dec = (v: string) => parseDecimal(v === '' ? '0' : v)!;
const minus = (a: string, ...b: string[]) => formatDecimal(b.reduce((sum, x) => sum - dec(x), dec(a)));
const time = (v: string) => (v === '' ? null : `${v}:00`.slice(0, 19));
const empty = (v: string) => (v === '' ? null : v);

export function sampleCoreRows(): CoreRows {
  const headers = new Map(load('bom_header').map((h) => [h.source_record_id, h]));
  return {
    plant: { plant_id: 'PLT-01', plant_name: 'Sample Pump Plant', timezone: 'UTC' },
    workCenters: load('work_center').map((r) => ({ work_center_id: r.source_record_id, work_center_code: r.work_center_code })),
    machines: load('equipment').map((r) => ({ equipment_id: r.equipment_code, equipment_code: r.equipment_code, work_center_id: r.work_center_id, status: r.status })),
    shifts: load('work_calendar').map((r) => ({
      shift_start: time(r.shift_start),
      shift_end: time(r.shift_end),
      available_minutes: r.available_minutes,
      is_working_day: r.is_working_day === 'true' ? 1 : 0,
    })),
    items: load('item').map((r) => ({
      item_id: r.item_code,
      item_code: r.item_code,
      item_name: r.item_name,
      item_type: r.item_type,
      item_category: empty(r.item_category),
      base_uom: r.base_uom,
      safety_stock_qty: formatDecimal(dec(r.safety_stock_qty)),
    })),
    bomComponents: load('bom_component').map((r): Row => {
      const h = headers.get(r.bom_id)!;
      return {
        bom_id: r.bom_id,
        parent_item_id: h.parent_item_id,
        component_item_id: r.component_item_id,
        quantity_per: r.quantity_per,
        scrap_factor: r.scrap_factor,
        sequence_no: r.sequence_no,
        effective_from: h.effective_from,
        effective_to: empty(h.effective_to),
      };
    }),
    routingOperations: load('routing_operation').map((r) => ({
      routing_operation_id: `${r.routing_id}|${r.sequence_no}`,
      operation_code: r.operation_code,
      operation_name: r.operation_name,
      work_center_id: r.work_center_id,
      setup_minutes: r.setup_minutes,
      run_minutes_per_unit: r.run_minutes_per_unit,
      queue_minutes: r.queue_minutes,
      transfer_minutes: r.transfer_minutes,
    })),
    operationEquipment: load('operation_equipment').map((r) => ({
      routing_operation_id: r.routing_operation_id,
      equipment_id: r.equipment_id,
      is_primary: r.is_primary === 'true' ? 1 : 0,
      efficiency_factor: r.efficiency_factor,
    })),
    changeoverRules: load('changeover_rule').map((r) => ({ ...r })),
    orders: load('production_order').map((r) => ({
      production_order_id: r.order_number,
      order_number: r.order_number,
      item_id: r.item_id,
      remaining_qty: minus(r.order_qty, r.completed_qty),
      due_date: time(r.due_date),
      priority: r.priority,
      status: r.status,
      parent_production_order_id: empty(r.parent_order_number),
    })),
    operations: load('production_order_operation').map((r) => ({
      order_operation_id: `${r.order_number}|${r.sequence_no}`,
      production_order_id: r.order_number,
      sequence_no: r.sequence_no,
      routing_operation_id: r.routing_operation_id,
      work_center_id: r.work_center_id,
      equipment_id: empty(r.equipment_id),
      planned_start: time(r.planned_start),
      status: r.status,
    })),
    inventory: load('inventory_snapshot').map((r) => ({
      item_id: r.item_id,
      location_id: r.location_id,
      available_qty: minus(r.on_hand_qty, r.reserved_qty, r.blocked_qty),
      as_of_time: time(r.snapshot_time),
    })),
    purchaseLines: load('purchase_order_line').map((r) => {
      const open = dec(r.ordered_qty) - dec(r.received_qty);
      return {
        purchase_order_line_id: r.source_record_id,
        source_record_id: r.source_record_id,
        item_id: r.item_id,
        open_qty: formatDecimal(open > 0n ? open : 0n),
        expected_delivery_date: time(r.expected_delivery_date),
        status: r.status,
      };
    }),
    downtime: load('equipment_downtime').map((r) => ({ equipment_id: r.equipment_id, start_time: time(r.start_time), end_time: time(r.end_time) })),
  };
}

export function sampleModel(): PlantModel {
  return buildPlantModel(sampleCoreRows());
}

/** The demo breakdown (PM-1): ASM-02 down on Dec 9 from 10:00 to 18:00, in the middle of MO-1003's assembly. */
export const BREAKDOWN_ASM_02: Effect = {
  type: 'EQUIPMENT_UNAVAILABLE',
  equipmentId: 'ASM-02',
  start: toMinutes('2026-12-09 10:00:00'),
  end: toMinutes('2026-12-09 18:00:00'),
};
