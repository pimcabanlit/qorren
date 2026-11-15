// One test per row rule of the data dictionary's "Validation rules" (src/data/rules.ts).

import { describe, expect, it } from 'vitest';
import {
  availableMinutesFitShift,
  availableNotNegative,
  downtimeEndsAfterStart,
  durationsNotNegative,
  efficiencyInRange,
  priorityAtLeastOne,
  quantitiesNotNegative,
  rowRules,
  scrapFactorInRange,
  shiftEndsAfterStart,
  validityEndsAfterStart,
  valuesInLists,
} from '../../src/data/rules';
import { rawTableSpec } from '../../src/data/tables';
import { row } from '../support/rows';

const PLANT = 'source_record_id,plant_name,timezone,status';
const SHIFT = 'plant_id,work_date,shift_code,shift_start,shift_end,break_minutes,available_minutes,is_working_day';
const ORDER = 'plant_id,order_number,item_id,order_qty,completed_qty,due_date,priority,status';

describe('row rules', () => {
  it('rejects a status that is not in its list', () => {
    const issues = valuesInLists(rawTableSpec('raw_plant'), row('raw_plant', PLANT, 'PLT-9,Plant,UTC,OPEN'));
    expect(issues).toEqual([
      expect.objectContaining({ issueType: 'INVALID_VALUE', severity: 'ERROR', fieldName: 'status', description: 'Line 2 (PLT-9): status "OPEN" is not one of ACTIVE, INACTIVE.' }),
    ]);
  });

  it('rejects a plant time zone that is not an IANA zone', () => {
    const issues = valuesInLists(rawTableSpec('raw_plant'), row('raw_plant', PLANT, 'PLT-9,Plant,Manila Time,ACTIVE'));
    expect(issues.map((i) => [i.fieldName, i.severity])).toEqual([['timezone', 'ERROR']]);
    expect(valuesInLists(rawTableSpec('raw_plant'), row('raw_plant', PLANT, 'PLT-9,Plant,Asia/Manila,ACTIVE'))).toEqual([]);
  });

  it('rejects a negative quantity', () => {
    const r = row('raw_inventory_snapshot', 'plant_id,item_id,location_id,on_hand_qty,reserved_qty,blocked_qty,snapshot_time', 'P,I,MAIN,-1,0,0,2026-12-08 00:00');
    expect(quantitiesNotNegative(rawTableSpec('raw_inventory_snapshot'), r).map((i) => i.fieldName)).toEqual(['on_hand_qty']);
  });

  it('rejects a negative duration', () => {
    const r = row(
      'raw_routing_operation',
      'routing_id,operation_code,operation_name,sequence_no,work_center_id,setup_minutes,run_minutes_per_unit,queue_minutes,transfer_minutes',
      'RT,OP,Op,10,WC,-5,1,0,0',
    );
    expect(durationsNotNegative(rawTableSpec('raw_routing_operation'), r).map((i) => i.fieldName)).toEqual(['setup_minutes']);
  });

  it('rejects a scrap factor of 1 or more, and accepts 0.05', () => {
    const header = 'bom_id,component_item_id,quantity_per,uom,scrap_factor,sequence_no';
    expect(scrapFactorInRange(row('raw_bom_component', header, 'B,C,1,EA,1,10'))).toHaveLength(1);
    expect(scrapFactorInRange(row('raw_bom_component', header, 'B,C,1,EA,0.05,10'))).toEqual([]);
  });

  it('rejects an efficiency factor of 0 or above 2', () => {
    const header = 'routing_operation_id,equipment_id,is_primary,efficiency_factor';
    expect(efficiencyInRange(row('raw_operation_equipment', header, 'OP,M,true,0'))).toHaveLength(1);
    expect(efficiencyInRange(row('raw_operation_equipment', header, 'OP,M,true,2.0001'))).toHaveLength(1);
    expect(efficiencyInRange(row('raw_operation_equipment', header, 'OP,M,true,2'))).toEqual([]);
  });

  it('rejects a priority below 1', () => {
    expect(priorityAtLeastOne(row('raw_production_order', ORDER, 'P,MO-1,I,5,0,2026-12-10 06:00,0,RELEASED'))).toEqual([
      expect.objectContaining({ fieldName: 'priority', description: 'Line 2 (MO-1): priority is 0; it must be 1 or more (1 is the highest).' }),
    ]);
  });

  it('rejects a shift that ends before it starts', () => {
    const r = row('raw_work_calendar', SHIFT, 'P,2026-12-08,S1,2026-12-08 14:00,2026-12-08 06:00,0,0,true');
    expect(shiftEndsAfterStart(r).map((i) => i.fieldName)).toEqual(['shift_end']);
  });

  it('rejects available minutes above the shift length minus breaks', () => {
    const r = row('raw_work_calendar', SHIFT, 'P,2026-12-08,S1,2026-12-08 06:00,2026-12-08 14:00,30,460,true');
    expect(availableMinutesFitShift(r)).toEqual([
      expect.objectContaining({ fieldName: 'available_minutes', description: expect.stringContaining("more than the shift's 480 minutes minus 30 minutes of breaks") }),
    ]);
    expect(availableMinutesFitShift(row('raw_work_calendar', SHIFT, 'P,2026-12-08,S1,2026-12-08 06:00,2026-12-08 14:00,30,450,true'))).toEqual([]);
  });

  it('rejects a downtime that ends before it starts, and accepts one with no end', () => {
    const header = 'source_record_id,equipment_id,start_time,end_time,status';
    expect(downtimeEndsAfterStart(row('raw_equipment_downtime', header, 'D1,M,2026-12-08 10:00,2026-12-08 09:00,OPEN'))).toHaveLength(1);
    expect(downtimeEndsAfterStart(row('raw_equipment_downtime', header, 'D1,M,2026-12-08 10:00,,OPEN'))).toEqual([]);
  });

  it('rejects a BOM or routing version whose validity ends before it starts', () => {
    const header = 'source_record_id,parent_item_id,version,effective_from,effective_to,status';
    expect(validityEndsAfterStart(row('raw_bom_header', header, 'B,P,A,2026-06-01,2026-06-01,ACTIVE')).map((i) => i.fieldName)).toEqual(['effective_to']);
  });

  it('flags, and does not reject, stock whose reserved plus blocked is above on hand', () => {
    const r = row('raw_inventory_snapshot', 'plant_id,item_id,location_id,on_hand_qty,reserved_qty,blocked_qty,snapshot_time', 'P,I,MAIN,10,8,4,2026-12-08 00:00');
    expect(availableNotNegative(r, -20_000n)).toEqual([expect.objectContaining({ severity: 'WARNING', fieldName: 'reserved_qty' })]);
    expect(availableNotNegative(r, 0n)).toEqual([]);
  });

  it('runs every rule that applies to the table, and none for another table', () => {
    const r = row('raw_production_order', ORDER, 'P,MO-1,I,-5,0,2026-12-10 06:00,0,PAUSED');
    expect(rowRules(rawTableSpec('raw_production_order'), r).map((i) => i.fieldName)).toEqual(['status', 'order_qty', 'priority']);
  });
});
