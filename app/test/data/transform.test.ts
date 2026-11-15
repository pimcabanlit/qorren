// One test per reference, batch and structure rule of raw-to-core (src/data/transform.ts), against an
// in-memory core.

import { describe, expect, it } from 'vitest';
import { stableId } from '../../src/data/ids';
import { parseFile } from '../../src/data/parse-file';
import type { RawHeader } from '../../src/data/reader';
import { rawTableSpec } from '../../src/data/tables';
import { findCycles, reachable, transformBatch, type TransformResult } from '../../src/data/transform';
import type { RawTableName } from '../../src/shared/data';
import { FakeCoreReader } from '../support/fake-reader';
import { csv } from '../support/rows';

async function run(reader: FakeCoreReader, table: RawTableName, ...lines: string[]): Promise<TransformResult> {
  const spec = rawTableSpec(table);
  const file = parseFile(spec, csv(...lines));
  expect(file.fileError).toBeUndefined();
  const result = await transformBatch(
    {
      spec,
      sourceSystem: 'CSV',
      batchId: 'batch-1',
      rows: file.rows,
      duplicates: file.duplicates,
      asOfDate: '2026-11-15',
      transformedAt: '2026-11-15 09:00:00',
    },
    reader,
  );
  return { ...result, issues: [...file.issues, ...result.issues] };
}

const errors = (r: TransformResult) => r.issues.filter((i) => i.severity === 'ERROR').map((i) => [i.issueType, i.description]);
const header = (sourceRecordId: string, itemSourceId: string, extra: Partial<RawHeader> = {}): RawHeader => ({
  sourceSystem: 'CSV',
  sourceRecordId,
  itemSourceId,
  version: 'A',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  status: 'ACTIVE',
  ...extra,
});
const BOM_LINES = 'bom_id,component_item_id,quantity_per,uom,scrap_factor,sequence_no';
const ORDERS = 'plant_id,order_number,item_id,order_qty,completed_qty,due_date,priority,status,parent_order_number';

describe('raw-to-core reference rules', () => {
  it('rejects a reference to a record that was never promoted, and says which file to import first', async () => {
    const result = await run(new FakeCoreReader(), 'raw_production_line', 'plant_id,line_code,line_name,status', 'PLT-9,LINE-A,Pump line,ACTIVE');
    expect(errors(result)).toEqual([
      ['INVALID_REFERENCE', 'Line 2 (PLT-9|LINE-A): plant_id "PLT-9" is not a known plant. Import the plants first, or correct the ID.'],
    ]);
    expect(result.rejected).toEqual(new Set(['PLT-9|LINE-A']));
    expect(result.core[0].rows).toEqual([]);
  });

  it('rejects a reference that matches records from two other source systems', async () => {
    const reader = new FakeCoreReader();
    reader.mappings.set('PLANT', new Map([['PLT-1', { ambiguous: true }]]));
    const result = await run(reader, 'raw_production_line', 'plant_id,line_code,line_name,status', 'PLT-1,LINE-A,Pump line,ACTIVE');
    expect(errors(result)).toEqual([['INVALID_REFERENCE', expect.stringContaining('matches plants from more than one source system')]]);
  });

  it('promotes a row whose references resolve, with an ID derived from its business key, and maps its source ID', async () => {
    const reader = new FakeCoreReader().map('PLANT', 'PLT-1');
    const result = await run(reader, 'raw_production_line', 'source_record_id,plant_id,line_code,line_name,status', 'LINE-A,PLT-1,LINE-A,Pump line,ACTIVE');
    const lineId = stableId('PRODUCTION_LINE', 'id:PLT-1', 'LINE-A');
    expect(result.issues).toEqual([]);
    expect(result.core[0].rows).toEqual([[lineId, 'id:PLT-1', 'LINE-A', 'Pump line', 'ACTIVE', 'CSV', 'LINE-A', 'batch-1', '2026-11-15 09:00:00']]);
    expect(result.mappings).toEqual([{ entity: 'PRODUCTION_LINE', externalId: 'LINE-A', internalId: lineId }]);
  });

  it("rejects a machine for an operation when the machine is not in the operation's work center", async () => {
    const reader = new FakeCoreReader().map('ROUTING_OPERATION', 'RT-1|10').map('EQUIPMENT', 'CNC-01');
    reader.operations.set('id:RT-1|10', { workCenterId: 'wc-asm', itemId: 'item' });
    reader.machines.set('id:CNC-01', { workCenterId: 'wc-mach', code: 'CNC-01' });
    const result = await run(reader, 'raw_operation_equipment', 'routing_operation_id,equipment_id,is_primary,efficiency_factor', 'RT-1|10,CNC-01,true,1');
    expect(errors(result)).toEqual([
      ['INVALID_REFERENCE', 'Line 2 (RT-1|10|CNC-01): machine CNC-01 is not in the work center that runs operation RT-1|10.'],
    ]);
  });

  it("rejects a planned operation whose routing operation is not in the order item's routing", async () => {
    const reader = new FakeCoreReader().map('ROUTING_OPERATION', 'RT-P200-A|10').map('WORK_CENTER', 'WC-ASM');
    reader.orders.set('MO-1001', [{ id: 'order-1', plantId: 'plant', itemId: 'item-p100' }]);
    reader.operations.set('id:RT-P200-A|10', { workCenterId: 'id:WC-ASM', itemId: 'item-p200' });
    const result = await run(
      reader,
      'raw_production_order_operation',
      'order_number,routing_operation_id,sequence_no,work_center_id,status',
      'MO-1001,RT-P200-A|10,10,WC-ASM,PLANNED',
    );
    expect(errors(result)).toEqual([
      ['INVALID_REFERENCE', 'Line 2 (MO-1001|10): routing operation RT-P200-A|10 is not in the current routing of the item order MO-1001 makes.'],
    ]);
  });

  it('rejects a planned operation on a machine outside its work center', async () => {
    const reader = new FakeCoreReader().map('ROUTING_OPERATION', 'RT-1|10').map('WORK_CENTER', 'WC-ASM').map('EQUIPMENT', 'TST-01');
    reader.orders.set('MO-1', [{ id: 'order-1', plantId: 'plant', itemId: 'item' }]);
    reader.operations.set('id:RT-1|10', { workCenterId: 'id:WC-ASM', itemId: 'item' });
    reader.machines.set('id:TST-01', { workCenterId: 'id:WC-TEST', code: 'TST-01' });
    const result = await run(
      reader,
      'raw_production_order_operation',
      'order_number,routing_operation_id,sequence_no,work_center_id,equipment_id,status',
      'MO-1,RT-1|10,10,WC-ASM,TST-01,PLANNED',
    );
    expect(errors(result)).toEqual([['INVALID_REFERENCE', 'Line 2 (MO-1|10): machine TST-01 is not in work center WC-ASM.']]);
  });

  it("rejects a child order whose item is not a component anywhere in its parent order's BOM", async () => {
    const reader = new FakeCoreReader().map('PLANT', 'P').map('ITEM', 'P-100', 'MA-15', 'MA-40', 'ST-15');
    reader.edges.push(
      { bomId: 'b1', parentItemId: 'id:P-100', componentItemId: 'id:MA-15' },
      { bomId: 'b2', parentItemId: 'id:MA-15', componentItemId: 'id:ST-15' },
    );
    const result = await run(
      reader,
      'raw_production_order',
      ORDERS,
      'P,MO-1,P-100,5,0,2026-12-10 06:00,1,RELEASED,',
      'P,MO-2,ST-15,5,0,2026-12-09 06:00,1,RELEASED,MO-1',
      'P,MO-3,MA-40,5,0,2026-12-09 06:00,1,RELEASED,MO-1',
    );
    // ST-15 is two levels down, so it can feed MO-1; MA-40 is not in P-100's BOM at all.
    expect(errors(result)).toEqual([
      ['INVALID_REFERENCE', 'Line 4 (MO-3): item MA-40 is not a component anywhere in the BOM of parent order MO-1, so this order can\'t feed it.'],
    ]);
    const parentId = stableId('PRODUCTION_ORDER', 'id:P', 'MO-1');
    expect(result.core[0].rows.find((r) => r[2] === 'MO-2')?.[12]).toBe(parentId);
  });

  it('rejects a child order whose parent is unknown, and the children of a rejected parent', async () => {
    const reader = new FakeCoreReader().map('PLANT', 'P').map('ITEM', 'P-100', 'MA-15', 'ST-15');
    reader.edges.push(
      { bomId: 'b1', parentItemId: 'id:P-100', componentItemId: 'id:MA-15' },
      { bomId: 'b2', parentItemId: 'id:MA-15', componentItemId: 'id:ST-15' },
    );
    const result = await run(
      reader,
      'raw_production_order',
      ORDERS,
      'P,MO-1,P-100,5,0,2026-12-10 06:00,0,RELEASED,',
      'P,MO-2,MA-15,5,0,2026-12-09 06:00,1,RELEASED,MO-1',
      'P,MO-3,ST-15,5,0,2026-12-08 06:00,1,RELEASED,MO-2',
      'P,MO-4,ST-15,5,0,2026-12-08 06:00,1,RELEASED,MO-404',
    );
    expect(errors(result)).toEqual([
      ['INVALID_VALUE', expect.stringContaining('Line 2 (MO-1): priority is 0')],
      ['INVALID_REFERENCE', 'Line 3 (MO-2): parent order MO-1 was rejected, so this order is rejected too.'],
      ['INVALID_REFERENCE', 'Line 5 (MO-4): parent order "MO-404" is not a known production order in this plant.'],
      ['INVALID_REFERENCE', 'Line 4 (MO-3): parent order MO-2 was rejected, so this order is rejected too.'],
    ]);
    expect(result.core[0].rows).toEqual([]);
  });

  it('accepts a child order whose parent was imported earlier and is in core', async () => {
    const reader = new FakeCoreReader().map('PLANT', 'P').map('ITEM', 'MA-15');
    reader.orders.set('MO-1', [{ id: 'order-1', plantId: 'id:P', itemId: 'id:P-100' }]);
    reader.edges.push({ bomId: 'b1', parentItemId: 'id:P-100', componentItemId: 'id:MA-15' });
    const result = await run(reader, 'raw_production_order', ORDERS, 'P,MO-2,MA-15,5,0,2026-12-09 06:00,1,RELEASED,MO-1');
    expect(errors(result)).toEqual([]);
    expect(result.core[0].rows).toHaveLength(1);
  });

  it('rejects a line whose BOM header was rejected at its import', async () => {
    const reader = new FakeCoreReader().map('ITEM', 'C');
    reader.headers.raw_bom_header.set('BOM-1', header('BOM-1', 'P-UNKNOWN'));
    const result = await run(reader, 'raw_bom_component', BOM_LINES, 'BOM-1,C,1,EA,0,10');
    expect(errors(result)).toEqual([['INVALID_REFERENCE', 'Line 2 (BOM-1|10): BOM header "BOM-1" was rejected when it was imported; see that file\'s issues.']]);
  });
});

describe('raw-to-core batch rule', () => {
  it('rejects the later rows that share a business key with an earlier row of the same file', async () => {
    // Different source IDs, same item code: two rows for one core item.
    const result = await run(
      new FakeCoreReader(),
      'raw_item',
      'source_record_id,item_code,item_name,item_type,base_uom,status',
      'ERP-1,P-100,Pump,FINISHED_GOOD,EA,ACTIVE',
      'ERP-2,P-100,Pump again,FINISHED_GOOD,EA,ACTIVE',
    );
    expect(errors(result)).toEqual([['DUPLICATE', 'Line 3 (ERP-2): Item P-100 already appears on line 2 of this file; only the first is kept.']]);
    expect(result.core[0].rows.map((r) => r[2])).toEqual(['Pump']);
  });
});

describe('raw-to-core structure rules', () => {
  it('rejects every line of a BOM that closes a cycle, naming the items on it', async () => {
    const reader = new FakeCoreReader().map('ITEM', 'MA-15', 'BOLT');
    reader.headers.raw_bom_header.set('BOM-ST', header('BOM-ST', 'ST-15'));
    reader.mappings.get('ITEM')!.set('ST-15', { id: 'id:ST-15' });
    reader.edges.push({ bomId: 'bom-ma', parentItemId: 'id:MA-15', componentItemId: 'id:ST-15' });
    reader.codes.set('id:MA-15', 'MA-15').set('id:ST-15', 'ST-15');
    const result = await run(reader, 'raw_bom_component', BOM_LINES, 'BOM-ST,MA-15,1,EA,0,10', 'BOM-ST,BOLT,4,EA,0,20');
    expect(errors(result)).toEqual([
      ['CYCLE', "Line 2 (BOM-ST|10): BOM BOM-ST is part of a cycle (ST-15 → MA-15 → ST-15): an item can't require itself. The whole BOM is rejected."],
      ['CYCLE', "Line 3 (BOM-ST|20): BOM BOM-ST is part of a cycle (ST-15 → MA-15 → ST-15): an item can't require itself. The whole BOM is rejected."],
    ]);
    expect(result.core[0].rows).toEqual([]);
  });

  it('rejects the whole routing when two operations share a number', async () => {
    const reader = new FakeCoreReader().map('WORK_CENTER', 'WC');
    reader.mappings.set('ITEM', new Map([['P', { id: 'id:P' }]]));
    reader.headers.raw_routing_header.set('RT-1', header('RT-1', 'P'));
    reader.headers.raw_routing_header.set('RT-2', header('RT-2', 'P', { version: 'B' }));
    const head = 'source_record_id,routing_id,operation_code,operation_name,sequence_no,work_center_id,setup_minutes,run_minutes_per_unit,queue_minutes,transfer_minutes';
    const result = await run(reader, 'raw_routing_operation', head, 'a,RT-1,A,A,10,WC,0,1,0,0', 'b,RT-1,B,B,20,WC,0,1,0,0', 'c,RT-1,C,C,10,WC,0,1,0,0', 'd,RT-2,A,A,10,WC,0,1,0,0');
    expect(errors(result).map(([, d]) => d)).toEqual([
      'Line 2 (a): routing RT-1 has two operations numbered 10 (lines 2 and 4), so the whole routing is rejected.',
      'Line 3 (b): routing RT-1 has two operations numbered 10 (lines 2 and 4), so the whole routing is rejected.',
      'Line 4 (c): routing RT-1 has two operations numbered 10 (lines 2 and 4), so the whole routing is rejected.',
    ]);
    expect(result.core[0].rows.map((r) => r[5])).toEqual([10]);
  });

  it('accepts but does not promote the lines of a BOM version that is not current', async () => {
    const reader = new FakeCoreReader().map('ITEM', 'C', 'P');
    reader.headers.raw_bom_header.set('OLD', header('OLD', 'P', { effectiveTo: '2026-06-01' }));
    reader.headers.raw_bom_header.set('DRAFT', header('DRAFT', 'P', { version: 'C', status: 'DRAFT' }));
    reader.headers.raw_bom_header.set('NOW', header('NOW', 'P', { version: 'B', effectiveFrom: '2026-06-01' }));
    const result = await run(reader, 'raw_bom_component', BOM_LINES, 'OLD,C,1,EA,0,10', 'DRAFT,C,1,EA,0,10', 'NOW,C,2,EA,0,10');
    expect(result.issues).toEqual([]);
    expect(result.rejected.size).toBe(0);
    expect(result.core[0].rows.map((r) => [r[2], r[5]])).toEqual([['B', '2.0000']]);
  });

  it('removes defaulted machines for the operations an operation-machine file lists', async () => {
    const reader = new FakeCoreReader().map('ROUTING_OPERATION', 'RT-1|10').map('EQUIPMENT', 'ASM-01');
    reader.operations.set('id:RT-1|10', { workCenterId: 'wc', itemId: 'item' });
    reader.machines.set('id:ASM-01', { workCenterId: 'wc', code: 'ASM-01' });
    const result = await run(reader, 'raw_operation_equipment', 'routing_operation_id,equipment_id,is_primary,efficiency_factor', 'RT-1|10,ASM-01,true,0.8');
    expect(result.clearDefaultedMachines).toEqual(['id:RT-1|10']);
    expect(result.core[0].rows[0].slice(1, 5)).toEqual(['id:RT-1|10', 'id:ASM-01', true, '0.8000']);
  });
});

describe('BOM graph helpers', () => {
  it('finds no cycle in a tree, and the path of one that loops back', () => {
    const tree = [
      { bomId: 'a', parentItemId: 'A', componentItemId: 'B' },
      { bomId: 'b', parentItemId: 'B', componentItemId: 'C' },
    ];
    expect(findCycles(tree, new Set(['a', 'b'])).size).toBe(0);
    const loop = [...tree, { bomId: 'c', parentItemId: 'C', componentItemId: 'A' }];
    expect(findCycles(loop, new Set(['c']))).toEqual(new Map([['c', ['C', 'A', 'B', 'C']]]));
  });

  it('reaches components at every depth', () => {
    const children = new Map([
      ['A', new Set(['B'])],
      ['B', new Set(['C'])],
    ]);
    expect(reachable(children, 'A')).toEqual(new Set(['B', 'C']));
  });
});
