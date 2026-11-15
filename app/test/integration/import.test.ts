// The Phase 2 "Done when" tests, run against a real TiDB (see test/support/tidb.ts): the sample plant
// loads with zero issues and the data dictionary's row counts; the same clean file twice is skipped; a
// changed file makes a new batch and leaves old raw rows alone; a bad file is rejected row by row.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '../../src/data/ids';
import { runDataJob } from '../../src/data/job';
import { readPlantOverview } from '../../src/data/overview';
import { SAMPLE_PLANT_FILES } from '../../src/sample/files.generated';
import { createTestDatabase, TIDB_URL, type TestDatabase } from '../support/tidb';

const clock = () => new Date('2026-11-15T09:00:00Z');
const fixture = (name: string) => readFileSync(join(__dirname, '..', 'fixtures', 'bad-plant', name), 'utf8');

/** Row counts from the data dictionary's "Demo dataset requirements", as loaded into core. */
const EXPECTED_CORE_ROWS: Record<string, number> = {
  core_plant: 1,
  core_production_line: 2,
  core_work_center: 5,
  core_equipment: 10,
  core_work_calendar: 28,
  core_item: 30,
  core_bom_component: 40,
  core_routing_operation: 45,
  core_operation_equipment: 61,
  core_changeover_rule: 8,
  core_customer_order_line: 30,
  core_production_order: 30,
  core_production_order_operation: 91,
  core_inventory_position: 30,
  core_purchase_order_line: 15,
  core_equipment_downtime: 5,
};

describe.skipIf(!TIDB_URL)('import against TiDB', () => {
  let db: TestDatabase;
  const count = async (table: string, where = '1 = 1', params: unknown[] = []) =>
    Number((await db.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, params))[0].n);

  beforeAll(async () => {
    db = await createTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('loads the sample plant with zero issues and the row counts of the data dictionary', async () => {
    const results = await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock });
    expect(results).toHaveLength(18);
    for (const r of results) {
      expect({ file: r.fileName, outcome: r.outcome, rejected: r.rejected, warnings: r.warnings }).toEqual({
        file: r.fileName,
        outcome: 'IMPORTED',
        rejected: 0,
        warnings: 0,
      });
      expect(r.accepted).toBe(r.received);
    }
    expect(await count('system_data_quality_issue')).toBe(0);
    expect(await count('system_import_batch', "batch_status = 'COMPLETED'")).toBe(18);
    for (const [table, rows] of Object.entries(EXPECTED_CORE_ROWS)) {
      expect({ table, rows: await count(table) }).toEqual({ table, rows });
    }
    // Every batch is recorded with who started it and the file's hash.
    expect(await count('system_import_batch', "started_by = 'test-account' AND CHAR_LENGTH(content_hash) = 64")).toBe(18);
  }, 120_000);

  it('promotes the worked example exactly: HSG-200 stock, the two orders and POL-3001', async () => {
    const [stock] = await db.rows<Record<string, string>>(
      'SELECT p.on_hand_qty, p.reserved_qty, p.available_qty, i.safety_stock_qty FROM core_inventory_position p JOIN core_item i ON i.item_id = p.item_id WHERE i.item_code = ?',
      ['HSG-200'],
    );
    expect(stock).toEqual({ on_hand_qty: '30.0000', reserved_qty: '6.0000', available_qty: '24.0000', safety_stock_qty: '5.0000' });
    const orders = await db.rows<Record<string, unknown>>(
      'SELECT order_number, order_qty, remaining_qty, planned_start, planned_end, due_date, priority FROM core_production_order WHERE order_number IN (?, ?) ORDER BY order_number',
      ['MO-1001', 'MO-1002'],
    );
    expect(orders).toEqual([
      { order_number: 'MO-1001', order_qty: '20.0000', remaining_qty: '20.0000', planned_start: '2026-12-08 06:00:00', planned_end: '2026-12-08 14:00:00', due_date: '2026-12-10 06:00:00', priority: 3 },
      { order_number: 'MO-1002', order_qty: '10.0000', remaining_qty: '10.0000', planned_start: '2026-12-08 14:00:00', planned_end: '2026-12-08 20:00:00', due_date: '2026-12-09 10:00:00', priority: 1 },
    ]);
    const [po] = await db.rows<Record<string, unknown>>(
      'SELECT open_qty, expected_delivery_date FROM core_purchase_order_line WHERE source_record_id = ?',
      ['POL-3001'],
    );
    expect(po).toEqual({ open_qty: '40.0000', expected_delivery_date: '2026-12-08 08:00:00' });
    const [scrap] = await db.rows<{ scrap_factor: string }>(
      'SELECT c.scrap_factor FROM core_bom_component c JOIN core_item p ON p.item_id = c.parent_item_id JOIN core_item k ON k.item_id = c.component_item_id WHERE p.item_code = ? AND k.item_code = ?',
      ['P-100', 'HSG-200'],
    );
    expect(scrap.scrap_factor).toBe('0.0500');
  });

  it('skips the same files the second time, without touching anything', async () => {
    const rawBefore = await count('raw_production_order');
    const results = await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: null, clock });
    expect(results.map((r) => r.outcome)).toEqual(new Array(18).fill('SKIPPED'));
    expect(results[0].message).toMatch(/already imported/);
    expect(await count('system_import_batch')).toBe(18);
    expect(await count('raw_production_order')).toBe(rawBefore);
  }, 120_000);

  it('imports a changed file as a new batch and leaves the old raw rows as they were', async () => {
    const original = SAMPLE_PLANT_FILES.find((f) => f.table === 'raw_production_order')!;
    const [oldBatch] = await db.rows<{ import_batch_id: string }>(
      "SELECT import_batch_id FROM system_import_batch WHERE entity_type = 'raw_production_order'",
    );
    const oldRaw = await db.rows('SELECT * FROM raw_production_order WHERE import_batch_id = ? ORDER BY raw_row_id', [oldBatch.import_batch_id]);
    const changed = original.text.replace('MO-1005,P-300,5.0000,0.0000,2026-12-10 06:00,2026-12-10 20:30,2026-12-11 22:00,3,', 'MO-1005,P-300,5.0000,0.0000,2026-12-10 06:00,2026-12-10 20:30,2026-12-11 22:00,1,');
    expect(changed).not.toBe(original.text);

    const [result] = await runDataJob(db.execute, [{ ...original, text: changed }], { sourceSystem: 'SAMPLE', startedBy: null, clock });
    expect(result).toMatchObject({ outcome: 'IMPORTED', received: 30, accepted: 30, rejected: 0 });
    expect(result.batchId).not.toBe(oldBatch.import_batch_id);

    expect(await db.rows('SELECT * FROM raw_production_order WHERE import_batch_id = ? ORDER BY raw_row_id', [oldBatch.import_batch_id])).toEqual(oldRaw);
    expect(await count('raw_production_order')).toBe(60);
    const [order] = await db.rows<{ priority: number; import_batch_id: string }>(
      'SELECT priority, import_batch_id FROM core_production_order WHERE order_number = ?',
      ['MO-1005'],
    );
    expect(order).toEqual({ priority: 1, import_batch_id: result.batchId });
    expect(await count('core_production_order')).toBe(30);
  }, 120_000);

  it('rejects a BOM cycle, a missing item and a duplicate order row by row, with readable messages', async () => {
    const results = await runDataJob(
      db.execute,
      [
        { table: 'raw_bom_header', fileName: 'bad-bom-header.csv', text: fixture('bom_header.csv') },
        { table: 'raw_bom_component', fileName: 'bad-bom-component.csv', text: fixture('bom_component.csv') },
        { table: 'raw_production_order', fileName: 'bad-production-order.csv', text: fixture('production_order.csv') },
      ],
      { sourceSystem: 'CSV', startedBy: null, clock },
    );
    expect(results.map((r) => [r.fileName, r.outcome, r.accepted, r.rejected])).toEqual([
      ['bad-bom-header.csv', 'IMPORTED', 1, 0],
      ['bad-bom-component.csv', 'IMPORTED', 0, 2],
      ['bad-production-order.csv', 'IMPORTED', 1, 1],
    ]);
    const issues = await db.rows<{ entity_type: string; issue_type: string; severity: string; description: string }>(
      "SELECT i.entity_type, i.issue_type, i.severity, i.description FROM system_data_quality_issue i JOIN system_import_batch b ON b.import_batch_id = i.import_batch_id WHERE b.file_name LIKE 'bad-%' ORDER BY i.entity_type, i.description",
    );
    expect(issues).toEqual([
      {
        entity_type: 'raw_bom_component',
        issue_type: 'CYCLE',
        severity: 'ERROR',
        description: 'Line 2 (BOM-LAMS-X|10): BOM BOM-LAMS-X is part of a cycle (LAM-S → MA-15 → ST-15 → LAM-S): an item can\'t require itself. The whole BOM is rejected.',
      },
      {
        entity_type: 'raw_bom_component',
        issue_type: 'INVALID_REFERENCE',
        severity: 'ERROR',
        description: 'Line 3 (BOM-LAMS-X|20): component_item_id "WIDGET-9" is not a known item. Import the items first, or correct the ID.',
      },
      {
        entity_type: 'raw_production_order',
        issue_type: 'DUPLICATE',
        severity: 'ERROR',
        description: 'Line 3 (MO-9001): the same record already appears on line 2; only the first is kept.',
      },
    ]);
    // Nothing of the rejected rows reached core; the accepted order did.
    expect(await count('core_bom_component', 'source_record_id LIKE ?', ['BOM-LAMS-X%'])).toBe(0);
    expect(await count('core_production_order', 'order_number = ?', ['MO-9001'])).toBe(1);
  }, 120_000);

  it('lists every active machine of the work center for an operation with none, then replaces them when machines are imported', async () => {
    const csv = (header: string, ...rows: string[]) => [header, ...rows].join('\n') + '\n';
    const [first] = await runDataJob(
      db.execute,
      [
        { table: 'raw_item', fileName: 'fixture-item.csv', text: csv('item_code,item_name,item_type,base_uom,status', 'FIX-1,Fixture pump,FINISHED_GOOD,EA,ACTIVE') },
        { table: 'raw_routing_header', fileName: 'fixture-rt.csv', text: csv('source_record_id,item_id,version,effective_from,status', 'RT-FIX-1,FIX-1,A,2026-01-01,ACTIVE') },
        {
          table: 'raw_routing_operation',
          fileName: 'fixture-ops.csv',
          text: csv('routing_id,operation_code,operation_name,sequence_no,work_center_id,setup_minutes,run_minutes_per_unit,queue_minutes,transfer_minutes', 'RT-FIX-1,ASM,Assemble,10,WC-ASM,10,5,0,0'),
        },
      ],
      { sourceSystem: 'CSV', startedBy: null, clock },
    ).then((results) => results.filter((r) => r.table === 'raw_routing_operation'));
    expect(first).toMatchObject({ outcome: 'IMPORTED', accepted: 1, warnings: 1 });
    const machines = () =>
      db.rows<{ equipment_code: string; source_record_id: string; is_primary: number; efficiency_factor: string }>(
        'SELECT e.equipment_code, oe.source_record_id, oe.is_primary, oe.efficiency_factor FROM core_operation_equipment oe ' +
          'JOIN core_routing_operation ro ON ro.routing_operation_id = oe.routing_operation_id JOIN core_equipment e ON e.equipment_id = oe.equipment_id ' +
          'WHERE ro.source_record_id = ? ORDER BY e.equipment_code',
        ['RT-FIX-1|10'],
      );
    expect(await machines()).toEqual([
      { equipment_code: 'ASM-01', source_record_id: 'DEFAULTED|RT-FIX-1|10|ASM-01', is_primary: 0, efficiency_factor: '1.0000' },
      { equipment_code: 'ASM-02', source_record_id: 'DEFAULTED|RT-FIX-1|10|ASM-02', is_primary: 0, efficiency_factor: '1.0000' },
    ]);
    const [warning] = await db.rows<{ issue_type: string; severity: string; description: string }>(
      'SELECT issue_type, severity, description FROM system_data_quality_issue WHERE import_batch_id = ?',
      [first.batchId],
    );
    expect(warning).toEqual({
      issue_type: 'DEFAULTED',
      severity: 'WARNING',
      description:
        'Routing operation RT-FIX-1|10 lists no machines, so Qorren lists every active machine of work center WC-ASM (ASM-01, ASM-02) at standard speed. Import machines for operations to set them.',
    });

    const [second] = await runDataJob(
      db.execute,
      [{ table: 'raw_operation_equipment', fileName: 'fixture-oe.csv', text: csv('routing_operation_id,equipment_id,is_primary,efficiency_factor', 'RT-FIX-1|10,ASM-01,yes,1.1') }],
      { sourceSystem: 'CSV', startedBy: null, clock },
    );
    expect(second).toMatchObject({ outcome: 'IMPORTED', accepted: 1, warnings: 0 });
    expect(await machines()).toEqual([{ equipment_code: 'ASM-01', source_record_id: 'RT-FIX-1|10|ASM-01', is_primary: 1, efficiency_factor: '1.1000' }]);
  }, 120_000);

  it('imports an unchanged file again when its last import rejected rows, and skips it once it is clean', async () => {
    const csv = (header: string, ...rows: string[]) => [header, ...rows].join('\n') + '\n';
    const orders = {
      table: 'raw_production_order' as const,
      fileName: 'retry-orders.csv',
      text: csv(
        'plant_id,order_number,item_id,order_qty,completed_qty,planned_start,planned_end,due_date,priority,status,parent_order_number,customer_order_line_id',
        'PLT-01,MO-9101,RETRY-1,4,0,,,2026-12-18 14:00,3,RELEASED,,',
      ),
    };
    const run = (files: Parameters<typeof runDataJob>[1]) => runDataJob(db.execute, files, { sourceSystem: 'CSV', startedBy: null, clock });

    const [first] = await run([orders]);
    expect(first).toMatchObject({ outcome: 'IMPORTED', accepted: 0, rejected: 1 });
    await run([{ table: 'raw_item', fileName: 'retry-item.csv', text: csv('item_code,item_name,item_type,base_uom,status', 'RETRY-1,Retry pump,FINISHED_GOOD,EA,ACTIVE') }]);

    const [second] = await run([orders]);
    expect(second).toMatchObject({
      outcome: 'IMPORTED',
      accepted: 1,
      rejected: 0,
      message: 'Imported again: an earlier import of this file rejected 1 row, and this one rejected 0 rows.',
    });
    expect(second.batchId).not.toBe(first.batchId);
    expect(await count('core_production_order', 'order_number = ?', ['MO-9101'])).toBe(1);

    const [third] = await run([orders]);
    expect(third).toMatchObject({ outcome: 'SKIPPED', batchId: second.batchId });
    expect(await count('system_import_batch', 'file_name = ?', ['retry-orders.csv'])).toBe(2);
  }, 120_000);

  it('marks a batch left PROCESSING by a failed attempt as FAILED before importing the same file again', async () => {
    const text = 'item_code,item_name,item_type,base_uom,status\nFIX-2,Fixture part,PURCHASED_COMPONENT,EA,ACTIVE\n';
    await db.execute(
      'INSERT INTO system_import_batch (import_batch_id, data_source_id, entity_type, content_hash, records_received, records_accepted, records_rejected, batch_status, started_at) ' +
        "VALUES ('stale-batch', 'x', 'raw_item', ?, 0, 0, 0, 'PROCESSING', '2026-11-15 08:00:00')",
      [sha256Hex(text)],
    );
    const [result] = await runDataJob(db.execute, [{ table: 'raw_item', fileName: 'fixture-2.csv', text }], { sourceSystem: 'CSV', startedBy: null, clock });
    expect(result).toMatchObject({ outcome: 'IMPORTED', accepted: 1 });
    const [stale] = await db.rows<{ batch_status: string }>("SELECT batch_status FROM system_import_batch WHERE import_batch_id = 'stale-batch'");
    expect(stale.batch_status).toBe('FAILED');
  }, 120_000);

  it('records an unreadable file as a FAILED batch with one issue', async () => {
    const [result] = await runDataJob(db.execute, [{ table: 'raw_item', fileName: 'no-header.csv', text: 'item_code,item_name\nX,Y\n' }], {
      sourceSystem: 'CSV',
      startedBy: null,
      clock,
    });
    expect(result.outcome).toBe('FAILED');
    expect(result.message).toMatch(/item_type/);
    const [batch] = await db.rows<{ batch_status: string; records_received: number }>(
      'SELECT batch_status, records_received FROM system_import_batch WHERE import_batch_id = ?',
      [result.batchId],
    );
    expect(batch).toEqual({ batch_status: 'FAILED', records_received: 1 });
    expect(await count('system_data_quality_issue', 'import_batch_id = ?', [result.batchId])).toBe(1);
  }, 120_000);

  it('reads the plant overview: orders in queue order, batches newest first, issues errors first', async () => {
    const overview = await readPlantOverview(db.execute, { state: 'IDLE', results: [] });
    expect(overview.plant).toEqual({ name: 'Sample Pump Plant', timezone: 'UTC', plantCount: 1 });
    expect(overview.counts).toEqual({ orders: 32, items: 33, machines: 10, workCenters: 5, purchaseLines: 15 });
    expect(overview.orders).toHaveLength(32);
    const keys = overview.orders.map((o) => `${o.dueDate}|${o.priority}|${o.orderNumber}`);
    expect(keys).toEqual([...keys].sort());
    expect(overview.orders.find((o) => o.orderNumber === 'MO-2001')).toMatchObject({ itemCode: 'MA-15', parentOrderNumber: 'MO-1003', remainingQty: '6.0000' });
    expect(overview.orders.find((o) => o.orderNumber === 'MO-1002')).toMatchObject({ dueDate: '2026-12-09 10:00:00', priority: 1, status: 'RELEASED' });
    expect(overview.batches.length).toBeGreaterThan(18);
    expect(overview.issues[0].severity).toBe('ERROR');
    expect(overview.issueCounts.errors).toBeGreaterThan(0);
    expect(overview.truncated).toEqual({ orders: false, batches: false, issues: false });
  });
});
