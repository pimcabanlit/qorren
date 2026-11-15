// The file checks that run before anything is written: header, required values, types, duplicates.

import { describe, expect, it } from 'vitest';
import { parsed } from '../support/rows';

const ORDER = 'plant_id,order_number,item_id,order_qty,completed_qty,due_date,priority,status';

describe('parseFile', () => {
  it('refuses a file whose header lacks a required column, and lists what the file needs', () => {
    const file = parsed('raw_production_order', 'plant_id,order_number,item_id', 'P,MO-1,I');
    expect(file.fileError).toBe(
      'The header has no column "order_qty", "completed_qty", "due_date", "priority", "status". This file needs: plant_id, order_number, item_id, order_qty, completed_qty, due_date, priority, status.',
    );
    expect(file.received).toBe(1);
  });

  it('needs a source_record_id column when the table has no natural key', () => {
    expect(parsed('raw_plant', 'plant_name,timezone,status', 'Plant,UTC,ACTIVE').fileError).toMatch(/no column "source_record_id"/);
  });

  it('refuses an empty file and a header that names a column twice', () => {
    expect(parsed('raw_plant', '').fileError).toMatch(/empty/);
    expect(parsed('raw_plant', 'status,status').fileError).toBe('The header names column "status" twice.');
  });

  it('rejects a row with a required value missing, and keeps the others', () => {
    const file = parsed('raw_production_order', ORDER, 'P,MO-1,I,5,0,2026-12-10 06:00,1,RELEASED', 'P,MO-2,,5,0,2026-12-10 06:00,1,RELEASED');
    expect(file.rows.map((r) => r.sourceRecordId)).toEqual(['MO-1']);
    expect(file.rejectedLines).toEqual([3]);
    expect(file.issues).toEqual([
      expect.objectContaining({ issueType: 'MISSING_VALUE', fieldName: 'item_id', description: 'Line 3: item_id is required but empty.' }),
    ]);
  });

  it('rejects a row with a value of the wrong type, quoting the value', () => {
    const file = parsed('raw_production_order', ORDER, 'P,MO-1,I,five,0,2026-12-10 06:00,1,RELEASED');
    expect(file.issues.map((i) => i.description)).toEqual([
      'Line 2: order_qty is not a number with at most 4 decimal places: "five".',
    ]);
  });

  it('rejects a row with the wrong number of values', () => {
    const file = parsed('raw_production_order', ORDER, 'P,MO-1,I,5,0');
    expect(file.issues.map((i) => i.description)).toEqual(['Line 2: has 5 values, but the header has 8 columns.']);
  });

  it('builds the source ID from the natural key, and keeps unmapped columns in the payload', () => {
    const file = parsed('raw_work_calendar', 'plant_id,work_date,shift_code,shift_start,shift_end,break_minutes,available_minutes,is_working_day,note', 'PLT-01,2026-12-08,S1,2026-12-08 06:00,2026-12-08 14:00,0,480,true,first shift');
    expect(file.rows[0].sourceRecordId).toBe('PLT-01|2026-12-08|S1');
    expect(file.rows[0].payload.note).toBe('first shift');
  });

  it('rejects a key built from the natural key that is too long to store', () => {
    const long = 'R'.repeat(127);
    const file = parsed('raw_routing_operation', 'routing_id,operation_code,operation_name,sequence_no,work_center_id,setup_minutes,run_minutes_per_unit,queue_minutes,transfer_minutes', `${long},A,A,10,WC,0,1,0,0`);
    expect(file.rows).toEqual([]);
    expect(file.issues[0].description).toMatch(/longer than 128 characters; add a shorter source_record_id column/);
  });

  it('drops a later row with the same source ID and reports it as a duplicate', () => {
    const file = parsed('raw_production_order', ORDER, 'P,MO-1,I,5,0,2026-12-10 06:00,1,RELEASED', 'P,MO-1,I,6,0,2026-12-10 06:00,1,RELEASED');
    expect(file.rows).toHaveLength(1);
    expect(file.duplicates.map((r) => r.line)).toEqual([3]);
    expect(file.issues).toEqual([expect.objectContaining({ issueType: 'DUPLICATE', fieldName: 'source_record_id' })]);
  });
});
