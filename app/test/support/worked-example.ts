// The data dictionary's worked example ("an 18-hour supplier delay") as a plant of its own: one
// casting, HSG-200, used by MO-1001 and MO-1002 on one assembly machine, ASM-01. Built as core rows, so
// it goes through the same buildPlantModel as data read from Forge SQL.

import { buildPlantModel, type CoreRows } from '../../src/planning/model';
import type { Effect, PlantModel } from '../../src/engine/types';

export function workedExampleRows(): CoreRows {
  const shifts = ['2026-12-08', '2026-12-09', '2026-12-10'].flatMap((d) => [
    { shift_start: `${d} 06:00:00`, shift_end: `${d} 14:00:00`, available_minutes: 480, is_working_day: 1 },
    { shift_start: `${d} 14:00:00`, shift_end: `${d} 22:00:00`, available_minutes: 480, is_working_day: 1 },
  ]);
  const item = (id: string, type: string, safety = '0.0000') => ({
    item_id: id,
    item_code: id,
    item_name: id,
    item_type: type,
    item_category: null,
    base_uom: 'EA',
    safety_stock_qty: safety,
  });
  return {
    plant: { plant_id: 'PLT-X', plant_name: 'Worked example', timezone: 'UTC' },
    workCenters: [{ work_center_id: 'WC-ASM', work_center_code: 'WC-ASM' }],
    machines: [{ equipment_id: 'ASM-01', equipment_code: 'ASM-01', work_center_id: 'WC-ASM', status: 'ACTIVE' }],
    shifts,
    items: [item('P-100', 'FINISHED_GOOD'), item('P-200', 'FINISHED_GOOD'), item('HSG-200', 'PURCHASED', '5.0000')],
    bomComponents: [
      { bom_id: 'BOM-P100', parent_item_id: 'P-100', component_item_id: 'HSG-200', quantity_per: '1.0000', scrap_factor: '0.0500', sequence_no: 10, effective_from: '2026-01-01', effective_to: null },
      { bom_id: 'BOM-P200', parent_item_id: 'P-200', component_item_id: 'HSG-200', quantity_per: '1.0000', scrap_factor: '0.0000', sequence_no: 10, effective_from: '2026-01-01', effective_to: null },
    ],
    // 40 + 22 × 20 = 480 minutes; 60 + 30 × 10 = 360 minutes.
    routingOperations: [
      { routing_operation_id: 'ASM-P100', operation_code: 'ASM', operation_name: 'Assemble', work_center_id: 'WC-ASM', setup_minutes: 40, run_minutes_per_unit: '22.0000', queue_minutes: 0, transfer_minutes: 0 },
      { routing_operation_id: 'ASM-P200', operation_code: 'ASM', operation_name: 'Assemble', work_center_id: 'WC-ASM', setup_minutes: 60, run_minutes_per_unit: '30.0000', queue_minutes: 0, transfer_minutes: 0 },
    ],
    operationEquipment: [
      { routing_operation_id: 'ASM-P100', equipment_id: 'ASM-01', is_primary: 1, efficiency_factor: '1.0000' },
      { routing_operation_id: 'ASM-P200', equipment_id: 'ASM-01', is_primary: 1, efficiency_factor: '1.0000' },
    ],
    changeoverRules: [],
    orders: [
      { production_order_id: 'MO-1001', order_number: 'MO-1001', item_id: 'P-100', remaining_qty: '20.0000', due_date: '2026-12-10 06:00:00', priority: 3, status: 'RELEASED', parent_production_order_id: null },
      { production_order_id: 'MO-1002', order_number: 'MO-1002', item_id: 'P-200', remaining_qty: '10.0000', due_date: '2026-12-09 10:00:00', priority: 1, status: 'RELEASED', parent_production_order_id: null },
    ],
    operations: [
      { order_operation_id: 'MO-1001|10', production_order_id: 'MO-1001', sequence_no: 10, routing_operation_id: 'ASM-P100', work_center_id: 'WC-ASM', equipment_id: 'ASM-01', planned_start: '2026-12-08 06:00:00', status: 'PLANNED' },
      { order_operation_id: 'MO-1002|10', production_order_id: 'MO-1002', sequence_no: 10, routing_operation_id: 'ASM-P200', work_center_id: 'WC-ASM', equipment_id: 'ASM-01', planned_start: '2026-12-08 14:00:00', status: 'PLANNED' },
    ],
    // On hand 30, reserved 6, blocked 0: available 24.
    inventory: [{ item_id: 'HSG-200', location_id: 'MAIN', available_qty: '24.0000', as_of_time: '2026-12-08 06:00:00' }],
    purchaseLines: [
      { purchase_order_line_id: 'POL-3001', source_record_id: 'POL-3001', item_id: 'HSG-200', open_qty: '40.0000', expected_delivery_date: '2026-12-08 08:00:00', status: 'OPEN' },
    ],
    downtime: [],
  };
}

export function workedExample(): PlantModel {
  return buildPlantModel(workedExampleRows());
}

/** The disruption: POL-3001 18 hours late. */
export const DELAY_POL_3001: Effect = { type: 'DELAY_RECEIPT', purchaseOrderLineId: 'POL-3001', deltaMinutes: 1_080 };
