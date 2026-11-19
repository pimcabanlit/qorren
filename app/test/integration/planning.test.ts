// The Phase 3 background-job tests, against a real TiDB (see test/support/tidb.ts): the worked example
// recorded as a disruption, computed by the job code, and read back the way the Disruptions page reads
// it; a run killed halfway shows nothing and the retry finishes it cleanly; what-ifs and their caps.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Execute } from '../../src/data/db';
import { runDataJob } from '../../src/data/job';
import { computeScenario } from '../../src/engine/engine';
import { AUTO_STRATEGIES } from '../../src/engine/types';
import { qtyText } from '../../src/engine/qty';
import { recordDisruption } from '../../src/planning/disruptions';
import { buildPlantModel, readCoreRows } from '../../src/planning/model';
import { getDisruption, getDisruptionFormOptions, getWhatIfOptions, listDisruptions } from '../../src/planning/read';
import { computeScenarios, createWhatIf, recomputeDisruption, type ScenarioRunBody } from '../../src/planning/scenarios';
import { SAMPLE_PLANT_FILES } from '../../src/sample/files.generated';
import type { DisruptionDetail } from '../../src/shared/planning';
import { sampleModel } from '../support/sample-model';
import { createTestDatabase, TIDB_URL, type TestDatabase } from '../support/tidb';

const now = new Date('2026-11-16T09:00:00Z');
const opts = { now: () => now, log: () => {} };

describe.skipIf(!TIDB_URL)('scenario runs against TiDB', () => {
  let db: TestDatabase;
  const queued: ScenarioRunBody[] = [];
  const push = async (body: ScenarioRunBody) => {
    queued.push(body);
  };
  const count = async (table: string, where = '1 = 1', params: unknown[] = []) =>
    Number((await db.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, params))[0].n);
  let plantId = '';
  let disruptionId = '';
  const id = (table: string, column: string, codeColumn: string, code: string) =>
    db.rows<Record<string, string>>(`SELECT ${column} AS id FROM ${table} WHERE ${codeColumn} = ?`, [code]).then((r) => r[0].id);
  const kpi = (d: DisruptionDetail, name: string, kpiName: string) => qtyText(BigInt(d.scenarios.find((s) => s.name === name)!.kpis.find((k) => k.name === kpiName)!.value.replace('.', '')));

  beforeAll(async () => {
    db = await createTestDatabase();
    await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock: () => now });
    plantId = (await db.rows<{ plant_id: string }>('SELECT plant_id FROM core_plant'))[0].plant_id;
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('reads the same plant from SQL as from the CSV files: same KPIs for every strategy', async () => {
    const fromSql = buildPlantModel((await readCoreRows(db.execute, plantId))!);
    const fromCsv = sampleModel();
    const polSql = fromSql.receipts.find((r) => r.code === 'POL-3001')!.purchaseOrderLineId;
    for (const strategy of AUTO_STRATEGIES) {
      const a = computeScenario(fromSql, { kind: 'ALTERNATIVE', strategy, effects: [{ type: 'DELAY_RECEIPT', purchaseOrderLineId: polSql, deltaMinutes: 1_080 }] });
      const b = computeScenario(fromCsv, { kind: 'ALTERNATIVE', strategy, effects: [{ type: 'DELAY_RECEIPT', purchaseOrderLineId: 'POL-3001', deltaMinutes: 1_080 }] });
      expect(a.kpis).toEqual(b.kpis);
      expect(a.feasible).toBe(b.feasible);
    }
    expect(fromSql.planningStart).toBe(fromCsv.planningStart);
  });

  it('offers the plant data on the form', async () => {
    const form = await getDisruptionFormOptions(db.execute, plantId);
    expect(form.plant?.name).toBe('Sample Pump Plant');
    expect(form.purchaseLines.map((p) => p.code)).toContain('POL-3001');
    expect(form.machines).toHaveLength(10);
    expect(form.items.find((i) => i.code === 'HSG-200')?.available).toBe('24.0000');
  });

  it('refuses a form with a bad value, and an unknown or foreign ID', async () => {
    const pol = await id('core_purchase_order_line', 'purchase_order_line_id', 'source_record_id', 'POL-3001');
    expect(await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 0 }, 'acc', now, push)).toMatchObject({ ok: false });
    expect(await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: 'nope', deltaMinutes: 60 }, 'acc', now, push)).toMatchObject({ ok: false });
    expect(await recordDisruption(db.execute, { plantId: 'nope', type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 60 }, 'acc', now, push)).toMatchObject({ ok: false });
    expect(await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 60, jiraIssueKey: 'not a key' }, 'acc', now, push)).toMatchObject({
      ok: false,
    });
    expect(await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 60 }, null, now, push)).toMatchObject({ ok: false });
    expect(await count('operational_disruption')).toBe(0);
    expect(queued).toHaveLength(0);
  });

  it('records the worked example, shows COMPUTING, and queues one run of five scenarios', async () => {
    const pol = await id('core_purchase_order_line', 'purchase_order_line_id', 'source_record_id', 'POL-3001');
    const result = await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 1_080, jiraIssueKey: 'ops-12' }, 'acc-1', now, push);
    expect(result.ok).toBe(true);
    disruptionId = (result as { id: string }).id;
    expect(queued).toHaveLength(1);
    expect(queued[0].scenarioIds).toHaveLength(5);
    const detail = (await getDisruption(db.execute, disruptionId, now))!;
    expect(detail.title).toBe('POL-3001 (HSG-200) 1,080 minutes late');
    expect(detail.jiraIssueKey).toBe('OPS-12');
    expect(detail.state).toBe('COMPUTING');
    expect(detail.scenarios.every((s) => s.state === 'COMPUTING' && s.kpis.length === 0)).toBe(true);
    const list = await listDisruptions(db.execute, now);
    expect(list.disruptions.map((d) => [d.title, d.state])).toEqual([['POL-3001 (HSG-200) 1,080 minutes late', 'COMPUTING']]);
  });

  it('leaves nothing visible when a run is killed halfway, and the retry finishes it cleanly', async () => {
    let calls = 0;
    const dying: Execute = async (query, params) => {
      calls += 1;
      if (calls > 60) throw new Error('killed');
      return db.execute(query, params);
    };
    await expect(computeScenarios(dying, queued[0], opts)).rejects.toThrow('killed');
    const halfway = (await getDisruption(db.execute, disruptionId, now))!;
    expect(halfway.state).toBe('COMPUTING');
    expect(halfway.scenarios.every((s) => s.kpis.length === 0 && s.violations.length === 0)).toBe(true);
    expect(halfway.affectedOrders).toEqual([]);
    expect(await count('system_calculation_run', "run_status = 'RUNNING'")).toBeGreaterThan(0);

    expect(await computeScenarios(db.execute, queued[0], opts)).toBe(5);
    // One completed run per scenario, the killed one marked FAILED, no duplicate rows.
    expect(await count('system_calculation_run', "run_status = 'COMPLETED'")).toBe(5);
    expect(await count('system_calculation_run', "run_status = 'RUNNING'")).toBe(0);
    for (const sid of queued[0].scenarioIds) {
      expect(await count('schedule_operation', 'scenario_id = ?', [sid])).toBe(91);
      expect(await count('schedule_kpi', 'scenario_id = ?', [sid])).toBe(8);
    }
    const runs = await db.rows<{ calculation_run_id: string }>("SELECT calculation_run_id FROM system_calculation_run WHERE run_status = 'FAILED'");
    for (const r of runs) expect(await count('fact_equipment_capacity', 'calculation_run_id = ?', [r.calculation_run_id])).toBe(0);
    // A second delivery of the same event changes nothing.
    expect(await computeScenarios(db.execute, queued[0], opts)).toBe(0);
  });

  it('shows the affected orders and the alternatives side by side, with B ranked first', async () => {
    const d = (await getDisruption(db.execute, disruptionId, now))!;
    expect(d.state).toBe('COMPUTED');
    expect(d.scenarios.map((s) => [s.name, s.feasible, s.rank])).toEqual([
      ['Original plan', false, null],
      ['Option B · Earliest due date first', true, 1],
      ['Option C · Highest priority first', true, 2],
      ['Option A · Keep the sequence', true, 3],
      ['Option D · Move to other machines', true, 4],
    ]);
    const disrupted = d.scenarios[0];
    expect(disrupted.errorCount).toBe(1);
    expect(disrupted.violations[0]).toMatchObject({ severity: 'ERROR', constraintType: 'MATERIAL' });
    expect(disrupted.violations[0].description).toContain('MO-1002 is short 7 EA of HSG-200');
    expect(d.affectedOrders.map((o) => [o.orderNumber, o.risk])).toEqual([['MO-1002', 'HIGH']]);
    // The list says the same in one row: the recommended option, how many orders are affected, and in total.
    const list = await listDisruptions(db.execute, now);
    expect(list.disruptions.map((x) => [x.state, x.recommended, x.approved, x.affectedOrders])).toEqual([['COMPUTED', 'Option B · Earliest due date first', null, d.affectedOrders.length]]);
    expect(list.ordersAtRisk).toBe(d.affectedOrders.length);
    expect(list.plants.map((p) => p.timezone)).toEqual([d.timezone]);
    expect(kpi(d, 'Option A · Keep the sequence', 'TOTAL_LATENESS')).toBe('120');
    expect(kpi(d, 'Option B · Earliest due date first', 'LATE_ORDERS')).toBe('0');
    expect(d.recommendation?.scenarioId).toBe(d.scenarios[1].scenarioId);
    expect(d.recommendation?.description).toMatch(/^Option B · Earliest due date first is the best feasible option: 0 late orders/);
    // The original plan keeps every start, so its KPIs look fine: the text says what breaks instead.
    expect(d.recommendation?.description).toMatch(/Keeping the original plan is not an option: it can't run, because 1 material shortage stops work from starting\. It would also leave 1 component below safety stock\./);
    expect(await count('schedule_recommendation', "status = 'PROPOSED'")).toBe(1);
    // The risk tooltip's basis comes from the same row as the risk.
    expect(d.affectedOrders[0].riskBasis).toMatchObject({ material: 'HIGH', capacity: 'NONE', delivery: 'LOW' });
    expect(d.affectedOrders[0].riskBasis?.reason).not.toBe('');
  });

  it('shows the current names for scenarios and a recommendation stored before the rename', async () => {
    const before = (await getDisruption(db.execute, disruptionId, now))!;
    const [original, b] = before.scenarios;
    const oldNames: [string, string][] = [
      [original.scenarioId, 'Disrupted plan'],
      [b.scenarioId, 'B · Earliest due date first'],
    ];
    const rec = await db.rows<{ description: string }>("SELECT description FROM schedule_recommendation WHERE scenario_id = ? AND status = 'PROPOSED'", [b.scenarioId]);
    const oldText = rec[0].description.replace(/^Option B · /, 'B · ').replace('The original plan', 'The disrupted plan');
    try {
      for (const [sid, name] of oldNames) await db.execute('UPDATE schedule_scenario SET scenario_name = ? WHERE scenario_id = ?', [name, sid]);
      await db.execute("UPDATE schedule_recommendation SET description = ? WHERE scenario_id = ? AND status = 'PROPOSED'", [oldText, b.scenarioId]);
      const d = (await getDisruption(db.execute, disruptionId, now))!;
      expect(d.scenarios.slice(0, 2).map((s) => s.name)).toEqual(['Original plan', 'Option B · Earliest due date first']);
      expect(d.recommendation?.description).toBe(before.recommendation?.description);
    } finally {
      await db.execute('UPDATE schedule_scenario SET scenario_name = ? WHERE scenario_id = ?', [original.name, original.scenarioId]);
      await db.execute('UPDATE schedule_scenario SET scenario_name = ? WHERE scenario_id = ?', [b.name, b.scenarioId]);
      await db.execute("UPDATE schedule_recommendation SET description = ? WHERE scenario_id = ? AND status = 'PROPOSED'", [rec[0].description, b.scenarioId]);
    }
  });

  it('computes a what-if: an incapable machine is infeasible with an EQUIPMENT error, a good change is feasible', async () => {
    const options = await getWhatIfOptions(db.execute, disruptionId);
    const op = (label: string) => options.operations.find((o) => o.label.startsWith(label))!.id;
    const machine = (code: string) => options.machines.find((m) => m.code === code)!.id;

    const bad = await createWhatIf(db.execute, { disruptionId, changes: [{ type: 'ASSIGN_EQUIPMENT', operationId: op('MO-1001 op 10'), equipmentId: machine('TST-01') }] }, 'acc-1', 'QORREN_UI', now, push);
    const good = await createWhatIf(
      db.execute,
      { disruptionId, changes: [{ type: 'PLACE_BEFORE', operationId: op('MO-1002 op 10'), beforeOperationId: op('MO-1001 op 10') }] },
      'acc-1',
      'QORREN_UI',
      now,
      push,
    );
    expect(bad.ok && good.ok).toBe(true);
    for (const body of queued.slice(-2)) await computeScenarios(db.execute, body, opts);
    const d = (await getDisruption(db.execute, disruptionId, now))!;
    const badCard = d.scenarios.find((s) => s.scenarioId === (bad as { id: string }).id)!;
    const goodCard = d.scenarios.find((s) => s.scenarioId === (good as { id: string }).id)!;
    expect(badCard.feasible).toBe(false);
    expect(badCard.violations.some((v) => v.severity === 'ERROR' && v.constraintType === 'EQUIPMENT')).toBe(true);
    expect(badCard.changes).toEqual(['MO-1001 op 10 (ASM) on TST-01']);
    expect(goodCard.feasible).toBe(true);
    expect(goodCard.kpis.find((k) => k.name === 'LATE_ORDERS')?.value).toBe('0.0000');
    expect(goodCard.name).toBe('What-if 2 · MO-1002 op 10 (ASM) before MO-1001 op 10 (ASM)');
    expect(d.whatIfsUsed).toBe(2);
  });

  it('enforces the caps: 3 changes per what-if, 20 what-ifs per disruption', async () => {
    const options = await getWhatIfOptions(db.execute, disruptionId);
    const change = (i: number) => ({ type: 'NOT_BEFORE', operationId: options.operations[i].id, notBefore: '2026-12-09 06:00' });
    expect(await createWhatIf(db.execute, { disruptionId, changes: [change(0), change(1), change(2), change(3)] }, 'acc-1', 'QORREN_UI', now, push)).toEqual({
      ok: false,
      message: 'A what-if can have at most 3 changes.',
    });
    for (let i = 2; i < 20; i += 1) expect((await createWhatIf(db.execute, { disruptionId, changes: [change(i)] }, 'acc-1', 'QORREN_UI', now, push)).ok).toBe(true);
    expect(await createWhatIf(db.execute, { disruptionId, changes: [change(21)] }, 'acc-1', 'QORREN_UI', now, push)).toMatchObject({ ok: false, message: expect.stringContaining('20 what-ifs') });
    expect(await count('schedule_scenario', "strategy = 'MANUAL'")).toBe(20);
  });

  it('computes again as a new set, superseding the old one', async () => {
    expect((await recomputeDisruption(db.execute, disruptionId, 'acc-1', now, push)).ok).toBe(true);
    await computeScenarios(db.execute, queued[queued.length - 1], opts);
    const d = (await getDisruption(db.execute, disruptionId, now))!;
    expect(d.scenarios).toHaveLength(5);
    expect(d.state).toBe('COMPUTED');
    expect(d.scenarios[1].rank).toBe(1);
    expect(await count('schedule_recommendation', "status = 'PROPOSED'")).toBe(1);
    expect(await count('schedule_scenario', "status = 'SUPERSEDED'")).toBe(25);
  });

  it('shows a run that never finished as stalled after 20 minutes, and only then computes it again', async () => {
    const pol = await id('core_purchase_order_line', 'purchase_order_line_id', 'source_record_id', 'POL-3002');
    const r = await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 600 }, 'acc-1', now, push);
    const later = new Date(now.getTime() + 21 * 60_000);
    const stalledId = (r as { id: string }).id;
    expect((await getDisruption(db.execute, stalledId, later))!.state).toBe('STALLED');
    // While it is still computing, "Compute again" is refused; once stalled, it starts a new set.
    expect(await recomputeDisruption(db.execute, stalledId, 'acc-1', now, push)).toMatchObject({ ok: false, message: expect.stringContaining('still being worked out') });
    expect((await recomputeDisruption(db.execute, stalledId, 'acc-1', later, push)).ok).toBe(true);
    expect((await getDisruption(db.execute, stalledId, later))!.state).toBe('COMPUTING');
  });
});
