// "Show the working" against a real TiDB (see test/support/tidb.ts): the sample plant, the worked
// example (POL-3001 1,080 minutes late), ASM-02 down for good and the demo's 8-hour ASM-02 breakdown on
// Dec 9, each computed by the job code with two
// what-ifs. For every option and what-if, and every figure, the rows read back from SQL must add up to
// the stored figure; and MO-1002's working must show, row by row, why it is short.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDataJob } from '../../src/data/job';
import { KPI_NAMES } from '../../src/engine/types';
import { recordDisruption } from '../../src/planning/disruptions';
import { getOrderImpact } from '../../src/planning/order-impact';
import { getDisruption, getWhatIfOptions } from '../../src/planning/read';
import { computeScenarios, createWhatIf, type ScenarioRunBody } from '../../src/planning/scenarios';
import { getOptionTimeline } from '../../src/planning/timeline';
import { getFigureWorking } from '../../src/planning/working';
import { SAMPLE_PLANT_FILES } from '../../src/sample/files.generated';
import type { DisruptionDetail } from '../../src/shared/planning';
import { createTestDatabase, TIDB_URL, type TestDatabase } from '../support/tidb';

const now = new Date('2026-11-16T09:00:00Z');
const opts = { now: () => now, log: () => {} };

describe.skipIf(!TIDB_URL)('show the working against TiDB', () => {
  let db: TestDatabase;
  const queued: ScenarioRunBody[] = [];
  const push = async (body: ScenarioRunBody) => {
    queued.push(body);
  };
  const id = (table: string, column: string, codeColumn: string, code: string) =>
    db.rows<Record<string, string>>(`SELECT ${column} AS id FROM ${table} WHERE ${codeColumn} = ?`, [code]).then((r) => r[0].id);
  let plantId = '';
  const disruptions: string[] = [];
  const details: DisruptionDetail[] = [];

  async function record(request: Record<string, unknown>): Promise<string> {
    const result = await recordDisruption(db.execute, { plantId, ...request }, 'planner-1', now, push);
    expect(result.ok).toBe(true);
    await computeScenarios(db.execute, queued[queued.length - 1], opts);
    const disruptionId = (result as { id: string }).id;
    const options = await getWhatIfOptions(db.execute, disruptionId);
    const op = (label: string) => options.operations.find((o) => o.label.startsWith(label))!.id;
    const machine = (code: string) => options.machines.find((m) => m.code === code)!.id;
    // One what-if that breaks a rule and one that does not, as in the demo.
    for (const changes of [
      [{ type: 'ASSIGN_EQUIPMENT', operationId: op('MO-1001 op 10'), equipmentId: machine('TST-01') }],
      [{ type: 'PLACE_BEFORE', operationId: op('MO-1002 op 10'), beforeOperationId: op('MO-1001 op 10') }],
    ]) {
      expect((await createWhatIf(db.execute, { disruptionId, changes }, 'planner-1', 'QORREN_UI', now, push)).ok).toBe(true);
      await computeScenarios(db.execute, queued[queued.length - 1], opts);
    }
    return disruptionId;
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock: () => now });
    plantId = (await db.rows<{ plant_id: string }>('SELECT plant_id FROM core_plant'))[0].plant_id;
    const pol = await id('core_purchase_order_line', 'purchase_order_line_id', 'source_record_id', 'POL-3001');
    const asm02 = await id('core_equipment', 'equipment_id', 'equipment_code', 'ASM-02');
    disruptions.push(await record({ type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 1_080 }));
    disruptions.push(await record({ type: 'EQUIPMENT_FAILURE', equipmentId: asm02, windowStart: '2026-12-08 06:00' }));
    disruptions.push(await record({ type: 'EQUIPMENT_FAILURE', equipmentId: asm02, windowStart: '2026-12-09 10:00', windowEnd: '2026-12-09 18:00' }));
    for (const d of disruptions) details.push((await getDisruption(db.execute, d, now))!);
  }, 300_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('adds every figure of every option and what-if up again from its stored rows, to the figure shown', async () => {
    let checked = 0;
    for (const detail of details) {
      expect(detail.scenarios).toHaveLength(7);
      for (const s of detail.scenarios) {
        expect(s.state).toBe('COMPUTED');
        for (const kpi of KPI_NAMES) {
          const w = (await getFigureWorking(db.execute, s.scenarioId, kpi))!;
          const shown = s.kpis.find((k) => k.name === kpi)!.value;
          expect(w.check.shown, `${s.name} ${kpi}`).toBe(shown);
          expect(w.check.recomputed, `${s.name} ${kpi}`).toBe(shown);
          // A figure above zero always has rows behind it.
          if (shown !== '0.0000') expect(w.rows.rows.length, `${s.name} ${kpi}`).toBeGreaterThan(0);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(3 * 7 * 8);
  });

  it("lists option A's late order and the original plan's stock below safety level, for the late delivery", async () => {
    const optionA = details[0].scenarios.find((s) => s.name === 'Option A · Keep the sequence')!;
    const late = (await getFigureWorking(db.execute, optionA.scenarioId, 'TOTAL_LATENESS'))!;
    expect(late.rows.kind === 'ORDERS' && late.rows.rows.map((o) => o.latenessMinutes)).toEqual([120]);
    const onTime = (await getFigureWorking(db.execute, optionA.scenarioId, 'ON_TIME_RATE'))!;
    expect([onTime.check.part, onTime.check.whole, onTime.check.recomputed]).toEqual(['29', '30', '96.6667']);
    const original = details[0].scenarios.find((s) => s.type === 'DISRUPTION')!;
    const breach = (await getFigureWorking(db.execute, original.scenarioId, 'SAFETY_BREACH_QTY'))!;
    expect(breach.rows.kind === 'ITEMS' && breach.rows.rows.map((r) => [r.itemCode, r.projectedAtWorst, r.breach])).toEqual([['HSG-200', '-7.0000', '5.0000']]);
    expect(breach.rest).toBe('14 other components stay at or above safety stock.');
  });

  it('lists the orders that cannot be finished once ASM-02 is down for good, as late', async () => {
    const optionB = details[1].scenarios.find((s) => s.name === 'Option B · Earliest due date first')!;
    const late = (await getFigureWorking(db.execute, optionB.scenarioId, 'LATE_ORDERS'))!;
    const rows = late.rows.kind === 'ORDERS' ? late.rows.rows : [];
    expect(rows).toHaveLength(12);
    expect(rows.every((o) => !o.onTime && o.expectedCompletion === null)).toBe(true);
    const moved = (await getFigureWorking(db.execute, optionB.scenarioId, 'OPS_MOVED'))!;
    expect(moved.rows.kind === 'OPERATIONS' && moved.rows.rows.some((o) => o.why.startsWith('Could not be placed'))).toBe(true);
  });

  it('says which started job pauses for the 8-hour breakdown, and when it resumes', async () => {
    for (const name of ['Option A · Keep the sequence', 'Option D · Move to other machines']) {
      const option = details[2].scenarios.find((s) => s.name === name)!;
      const moved = (await getFigureWorking(db.execute, option.scenarioId, 'OPS_MOVED'))!;
      expect(moved.rest, name).toContain('MO-1003 op 10 (ASM) had started on ASM-02; it pauses at 2026-12-09 10:00 UTC and resumes at 2026-12-09 18:00 UTC, after the repair.');
    }
    const [paused] = await db.rows<{ paused_at: string; resumed_at: string }>(
      "SELECT DATE_FORMAT(paused_at, '%Y-%m-%d %H:%i') AS paused_at, DATE_FORMAT(resumed_at, '%Y-%m-%d %H:%i') AS resumed_at FROM schedule_operation WHERE scenario_id = ? AND paused_at IS NOT NULL",
      [details[2].scenarios.find((s) => s.name === 'Option B · Earliest due date first')!.scenarioId],
    );
    expect(paused).toEqual({ paused_at: '2026-12-09 10:00', resumed_at: '2026-12-09 18:00' });
  });

  it('draws each option before and after from the stored schedule, with the pause and the late order', async () => {
    const optionD = details[2].scenarios.find((s) => s.name === 'Option D · Move to other machines')!;
    const d = (await getOptionTimeline(db.execute, optionD.scenarioId))!;
    expect(d.isOriginal).toBe(false);
    expect(d.days.map((x) => x.label)).toEqual(['Dec 9, 2026, 6 AM to 10 PM', 'Dec 10, 2026, 6 AM to 10 PM', 'Dec 11, 2026, 6 AM to 10 PM']);
    expect(d.machines).toEqual(['ASM-01', 'ASM-02', 'TST-01']);
    expect(d.days[0].after!.map((r) => r.machine)).toEqual(d.machines);
    expect(d.days[0].after!.find((r) => r.machine === 'ASM-02')!.segments).toContainEqual(expect.objectContaining({ kind: 'PAUSE', label: '1003' }));
    expect(d.summary).toBe(`${optionD.kpis.find((k) => k.name === 'OPS_MOVED')!.value.replace('.0000', '')} operations move to another machine or time, and 1 operation pauses for the repair. Late: MO-1003 by 35 min.`);
    expect(d.downtime).toEqual(['ASM-02 down Dec 9, 2026, 10 AM to 6 PM']);
    expect(d.changes.find((c) => c.operation === 'MO-1003 op 10 (ASM)')?.note).toBe('Paused Dec 9, 2026, 10 AM to 6 PM for the repair; MO-1003 finishes 35 min late');
    const original = details[2].scenarios.find((s) => s.type === 'DISRUPTION')!;
    const o = (await getOptionTimeline(db.execute, original.scenarioId))!;
    expect(o.isOriginal).toBe(true);
    expect(o.days.every((x) => x.after === null)).toBe(true);
    expect(o.summary).toBe("5 operations can't run as planned once the disruption is applied (outlined in red).");
    // A what-if is drawn against the same original plan.
    const whatIf = details[0].scenarios.find((s) => s.strategy === 'MANUAL')!;
    expect((await getOptionTimeline(db.execute, whatIf.scenarioId))?.isOriginal).toBe(false);
    expect(await getOptionTimeline(db.execute, 'no-such-scenario')).toBeNull();
  });

  it("shows MO-1002's working: short 7 HSG-200 because POL-3001 arrives 1,080 minutes later", async () => {
    const affected = details[0].affectedOrders.find((o) => o.orderNumber === 'MO-1002')!;
    const impact = (await getOrderImpact(db.execute, disruptions[0], affected.productionOrderId))!;
    expect(impact.scenarioName).toBe('Original plan');
    expect(impact.problems.some((p) => p.severity === 'ERROR' && p.constraintType === 'MATERIAL')).toBe(true);
    const hsg = impact.material.find((m) => m.itemCode === 'HSG-200')!;
    expect(hsg.shortQty).toBe('7.0000');
    const stock = impact.stock.find((s) => s.itemCode === 'HSG-200')!;
    expect(stock.points[0].what).toBe('Stock at the planning start');
    const mine = stock.points.find((p) => p.thisOrder)!;
    expect(mine.what).toContain('MO-1002');
    expect(mine.stockoutQty).toBe('7.0000');
    expect(stock.points.some((p) => /^Receipt POL-3001 \(\d+\), moved 1,080 minutes later by the disruption$/.test(p.what))).toBe(true);
    // Each point follows from the one before: stock after = stock before + in − out.
    for (let i = 1; i < stock.points.length; i += 1) {
      const [before, p] = [stock.points[i - 1], stock.points[i]];
      expect(Number(p.projectedQty), p.what).toBe(Number(before.projectedQty) + Number(p.incomingQty) - Number(p.demandQty));
    }
    expect(impact.operations.length).toBeGreaterThan(0);
    expect(impact.delivery?.due).toBe(affected.due);
    expect(impact.risk?.material).toBe('HIGH');
  });

  it("shows an order's operation on ASM-02 while it is down, in a shift with no working time", async () => {
    expect(details[1].affectedOrders.length).toBeGreaterThan(0);
    for (const o of details[1].affectedOrders) expect((await getOrderImpact(db.execute, disruptions[1], o.productionOrderId))?.orderNumber).toBe(o.orderNumber);
    const mo = details[1].affectedOrders.find((o) => o.orderNumber === 'MO-1007')!;
    const impact = (await getOrderImpact(db.execute, disruptions[1], mo.productionOrderId))!;
    expect(impact.problems.map((p) => p.constraintType)).toEqual(['DOWNTIME']);
    const asm = impact.operations.find((op) => op.machine === 'ASM-02')!;
    expect([asm.status, asm.baselineMachine, asm.busiestShift?.availableMinutes]).toEqual(['INFEASIBLE', 'ASM-02', 0]);
    expect(impact.stock).toEqual([]);
  });

  it('returns nothing for a figure, scenario or order it does not know', async () => {
    const s = details[0].scenarios[0].scenarioId;
    expect(await getFigureWorking(db.execute, s, 'NOT_A_KPI')).toBeNull();
    expect(await getFigureWorking(db.execute, 'nope', 'LATE_ORDERS')).toBeNull();
    expect(await getFigureWorking(db.execute, 42, 'LATE_ORDERS')).toBeNull();
    expect(await getOrderImpact(db.execute, disruptions[0], 'nope')).toBeNull();
    expect(await getOrderImpact(db.execute, 'nope', details[0].affectedOrders[0].productionOrderId)).toBeNull();
  });
});
