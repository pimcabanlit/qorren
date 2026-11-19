// The sample plant (sample-plant/*.csv): the embedded copy is current, every file parses cleanly with
// the data dictionary's row counts, and the baseline plan in it is consistent, so the engine starts
// from a feasible plan and the worked example (HSG-200, MO-1001, MO-1002, POL-3001) holds.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/data/csv';
import { fromSql, formatDecimal } from '../src/data/decimal';
import { parseFile } from '../src/data/parse-file';
import { rawTableSpec } from '../src/data/tables';
import { dateTimeMs } from '../src/data/values';
import { SAMPLE_PLANT_FILES } from '../src/sample/files.generated';
import type { RawTableName } from '../src/shared/data';

const DIR = join(__dirname, '..', 'sample-plant');
type Row = Record<string, string>;
function load(name: string): Row[] {
  const [head, ...records] = parseCsv(readFileSync(join(DIR, `${name}.csv`), 'utf8'));
  return records.map((r) => Object.fromEntries(head.values.map((h, i) => [h, r.values[i]])));
}
const ms = (text: string) => dateTimeMs(`${text}:00`.slice(0, 19));
const MIN = 60_000;

const ROW_COUNTS: Record<string, number> = {
  plant: 1, production_line: 2, work_center: 5, equipment: 10, work_calendar: 28, item: 30, bom_header: 15, bom_component: 40,
  routing_header: 15, routing_operation: 45, operation_equipment: 61, changeover_rule: 8, customer_order_line: 30, production_order: 30,
  production_order_operation: 91, inventory_snapshot: 30, purchase_order_line: 15, equipment_downtime: 5,
};

describe('sample plant files', () => {
  it('are embedded as they are in sample-plant/ (run npm run sample:embed after a change)', () => {
    const onDisk = readdirSync(DIR).filter((n) => n.endsWith('.csv')).sort();
    expect(SAMPLE_PLANT_FILES.map((f) => f.fileName)).toEqual(onDisk);
    for (const file of SAMPLE_PLANT_FILES) expect(file.text).toBe(readFileSync(join(DIR, file.fileName), 'utf8'));
  });

  it.each(Object.entries(ROW_COUNTS))('%s parses with no issues and has the dictionary row count (%i)', (name, count) => {
    const file = SAMPLE_PLANT_FILES.find((f) => f.fileName === `${name}.csv`)!;
    const parsed = parseFile(rawTableSpec(file.table as RawTableName), file.text);
    expect(parsed.fileError).toBeUndefined();
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows).toHaveLength(count);
  });
});

describe('sample plant baseline plan', () => {
  const items = new Map(load('item').map((r) => [r.item_code, r]));
  const routingOps = new Map(load('routing_operation').map((r) => [`${r.routing_id}|${r.sequence_no}`, r]));
  const capable = new Map<string, Map<string, string>>();
  for (const r of load('operation_equipment')) capable.set(r.routing_operation_id, (capable.get(r.routing_operation_id) ?? new Map()).set(r.equipment_id, r.efficiency_factor));
  const machineWc = new Map(load('equipment').map((r) => [r.equipment_code, r.work_center_id]));
  const orders = new Map(load('production_order').map((r) => [r.order_number, r]));
  const ops = load('production_order_operation');
  const calendar = load('work_calendar');
  const downtime = load('equipment_downtime');
  const changeovers = load('changeover_rule');

  it('puts every operation on a capable machine of its work center, inside one working day, outside downtime', () => {
    const days = new Map<string, { start: number; end: number }>();
    for (const s of calendar.filter((c) => c.is_working_day === 'true')) {
      const day = days.get(s.work_date) ?? { start: Infinity, end: -Infinity };
      days.set(s.work_date, { start: Math.min(day.start, ms(s.shift_start)), end: Math.max(day.end, ms(s.shift_end)) });
    }
    for (const op of ops) {
      expect(capable.get(op.routing_operation_id)?.has(op.equipment_id), `${op.order_number} ${op.sequence_no}`).toBe(true);
      expect(machineWc.get(op.equipment_id)).toBe(op.work_center_id);
      const day = days.get(op.planned_start.slice(0, 10));
      expect(day && ms(op.planned_start) >= day.start && ms(op.planned_end) <= day.end, `${op.order_number} in a working day`).toBe(true);
      for (const d of downtime.filter((x) => x.equipment_id === op.equipment_id)) {
        expect(ms(op.planned_start) < ms(d.end_time) && ms(op.planned_end) > ms(d.start_time), `${op.order_number} during ${d.source_record_id}`).toBe(false);
      }
    }
  });

  it('gives every operation at least its setup, changeover and run time, and never two at once on a machine', () => {
    const byMachine = new Map<string, Row[]>();
    for (const op of ops) byMachine.set(op.equipment_id, [...(byMachine.get(op.equipment_id) ?? []), op]);
    for (const [machine, list] of byMachine) {
      list.sort((a, b) => ms(a.planned_start) - ms(b.planned_start));
      list.forEach((op, i) => {
        const order = orders.get(op.order_number)!;
        const rop = routingOps.get(op.routing_operation_id)!;
        const eff = Number(capable.get(op.routing_operation_id)!.get(machine));
        const prev = list[i - 1];
        const from = prev ? items.get(orders.get(prev.order_number)!.item_id)!.item_category : undefined;
        const to = items.get(order.item_id)!.item_category;
        const change = from && from !== to ? Number(changeovers.find((c) => c.work_center_id === op.work_center_id && c.from_item_category === from && c.to_item_category === to)?.changeover_minutes ?? 0) : 0;
        const needed = Number(rop.setup_minutes) + change + Math.ceil((Number(rop.run_minutes_per_unit) * Number(order.order_qty)) / eff - 1e-9);
        expect((ms(op.planned_end) - ms(op.planned_start)) / MIN, `${op.order_number} ${op.sequence_no}`).toBeGreaterThanOrEqual(needed);
        if (prev) expect(ms(op.planned_start), `${machine} overlap at ${op.order_number}`).toBeGreaterThanOrEqual(ms(prev.planned_end));
      });
    }
  });

  it('runs operations in order with transfer time, children before parents, and every order on time', () => {
    const byOrder = new Map<string, Row[]>();
    for (const op of ops) byOrder.set(op.order_number, [...(byOrder.get(op.order_number) ?? []), op]);
    const finish = new Map<string, number>();
    for (const [number, list] of byOrder) {
      list.sort((a, b) => Number(a.sequence_no) - Number(b.sequence_no));
      list.forEach((op, i) => {
        if (i === 0) return;
        const prev = list[i - 1];
        expect(ms(op.planned_start)).toBeGreaterThanOrEqual(ms(prev.planned_end) + Number(routingOps.get(prev.routing_operation_id)!.transfer_minutes) * MIN);
      });
      const last = list[list.length - 1];
      finish.set(number, ms(last.planned_end) + Number(routingOps.get(last.routing_operation_id)!.transfer_minutes) * MIN);
      const order = orders.get(number)!;
      expect(ms(last.planned_end), `${number} on time`).toBeLessThanOrEqual(ms(order.due_date));
      expect([order.planned_start, order.planned_end]).toEqual([list[0].planned_start, last.planned_end]);
    }
    expect(byOrder.size).toBe(30);
    for (const order of orders.values()) {
      if (!order.parent_order_number) continue;
      expect(finish.get(order.order_number)!, `${order.order_number} before ${order.parent_order_number}`).toBeLessThanOrEqual(
        ms(byOrder.get(order.parent_order_number)![0].planned_start),
      );
    }
  });

  it('holds the worked example: HSG-200 goes 24, 3, 33 in the baseline and to -7 when POL-3001 is 18 hours late', () => {
    const stock = load('inventory_snapshot').find((r) => r.item_id === 'HSG-200')!;
    const available = fromSql(stock.on_hand_qty) - fromSql(stock.reserved_qty) - fromSql(stock.blocked_qty);
    expect(formatDecimal(available)).toBe('24.0000');
    expect(items.get('HSG-200')!.safety_stock_qty).toBe('5');
    const users = load('bom_component').filter((c) => c.component_item_id === 'HSG-200').map((c) => c.bom_id).sort();
    expect(users).toEqual(['BOM-P100-A', 'BOM-P200-A']);
    expect([...orders.values()].filter((o) => o.item_id === 'P-100' || o.item_id === 'P-200').map((o) => o.order_number)).toEqual(['MO-1001', 'MO-1002']);
    // MO-1001 needs 20 x 1 x 1.05 = 21 at 06:00; POL-3001 brings 40 at 08:00; MO-1002 needs 10 at 14:00.
    const after1001 = available - 210_000n;
    expect(formatDecimal(after1001)).toBe('3.0000');
    expect(formatDecimal(after1001 + 400_000n - 100_000n)).toBe('33.0000');
    expect(formatDecimal(after1001 - 100_000n)).toBe('-7.0000');
    const pol = load('purchase_order_line').find((p) => p.source_record_id === 'POL-3001')!;
    expect([pol.item_id, pol.ordered_qty, pol.expected_delivery_date]).toEqual(['HSG-200', '40.0000', '2026-12-08 08:00']);
    // Both assembly machines are fully booked from the start of Dec 9, so a late delivery for MO-1002 pushes other work.
    for (const machine of ['ASM-01', 'ASM-02']) {
      const dec9 = ops.filter((o) => o.equipment_id === machine && o.planned_start.startsWith('2026-12-09')).map((o) => o.planned_start).sort();
      expect(dec9[0], machine).toBe('2026-12-09 06:00');
    }
    const asm02 = load('operation_equipment').filter((r) => r.routing_operation_id === 'RT-P100-A|10').map((r) => [r.equipment_id, r.efficiency_factor]);
    expect(asm02).toEqual([['ASM-01', '1.0000'], ['ASM-02', '0.8000']]);
  });

  it('has a second purchase order line from the same supplier, for a second delay to find the first decision', () => {
    const lines = load('purchase_order_line');
    const supplier = lines.find((l) => l.source_record_id === 'POL-3001')!.supplier_id;
    expect(lines.filter((l) => l.supplier_id === supplier && l.status === 'OPEN').length).toBeGreaterThanOrEqual(2);
  });
});
