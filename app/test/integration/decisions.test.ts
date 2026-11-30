// Phase 4 against a real TiDB (see test/support/tidb.ts) and a fake Jira and Confluence
// (test/support/fake-atlassian.ts): the worked example decided and followed up.
//
// Task 2, done when: approving B creates exactly the listed issues, each linked to the disruption issue
// and recorded in action_record, and nothing is created on reject. Task 3: the issue panel's data for a
// linked issue, and the empty state for others. Task 4: the decision record page with the decision's
// figures and references, policy pages linked to rows, and no Confluence means no page.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memorySettings } from '../../src/atlassian/settings';
import { linkPolicyPage, policyTargets, setSpace, unlinkPolicyPage, writeDecisionPage } from '../../src/confluence/pages';
import { runDataJob } from '../../src/data/job';
import { runJiraSetup } from '../../src/jira/setup';
import { confirmActions, getActionProposals, syncActionStatuses } from '../../src/planning/confirm-actions';
import { decide, readDecisions } from '../../src/planning/decisions';
import { recordDisruption } from '../../src/planning/disruptions';
import { readHome } from '../../src/planning/home';
import { readIssuePanel } from '../../src/planning/issue-panel';
import { getDisruption, listDisruptions } from '../../src/planning/read';
import { computeScenarios, createWhatIf, type ScenarioRunBody } from '../../src/planning/scenarios';
import { SAMPLE_PLANT_FILES } from '../../src/sample/files.generated';
import type { ActionProposals } from '../../src/shared/integrations';
import { FakeAtlassian } from '../support/fake-atlassian';
import { createTestDatabase, TIDB_URL, type TestDatabase } from '../support/tidb';

const now = new Date('2026-11-16T09:00:00Z');
const opts = { now: () => now, log: () => {} };
const fast = () => 0;

describe.skipIf(!TIDB_URL)('decisions, Jira actions and Confluence against TiDB', () => {
  let db: TestDatabase;
  const queued: ScenarioRunBody[] = [];
  const push = async (body: ScenarioRunBody) => {
    queued.push(body);
  };
  const count = async (table: string, where = '1 = 1', params: unknown[] = []) =>
    Number((await db.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, params))[0].n);
  const atl = new FakeAtlassian();
  const store = memorySettings();
  let plantId = '';
  let pol = '';
  let disruptionId = '';
  let decisionId = '';
  let proposals: ActionProposals;

  const recordAndCompute = async () => {
    const result = await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 1_080 }, 'planner-1', now, push);
    if (!result.ok) throw new Error(result.message);
    await computeScenarios(db.execute, queued[queued.length - 1], opts);
    return result.id;
  };
  const scenarioNamed = async (id: string, name: string) => (await getDisruption(db.execute, id, now))!.scenarios.find((s) => s.name === name)!.scenarioId;

  beforeAll(async () => {
    db = await createTestDatabase();
    await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock: () => now });
    plantId = (await db.rows<{ plant_id: string }>('SELECT plant_id FROM core_plant'))[0].plant_id;
    pol = (await db.rows<{ id: string }>("SELECT purchase_order_line_id AS id FROM core_purchase_order_line WHERE source_record_id = 'POL-3001'"))[0].id;
    disruptionId = await recordAndCompute();
  }, 240_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('refuses a decision without a person, a reason where one is needed, or on a scenario outside the set', async () => {
    const d = (await getDisruption(db.execute, disruptionId, now))!;
    const b = d.recommendation!.scenarioId;
    const c = await scenarioNamed(disruptionId, 'Highest priority first');
    const disrupted = d.scenarios.find((s) => s.type === 'DISRUPTION')!.scenarioId;
    expect(await decide(db.execute, { disruptionId, scenarioId: b, verdict: 'APPROVE' }, null, now)).toMatchObject({ ok: false });
    expect(await decide(db.execute, { disruptionId, scenarioId: c, verdict: 'APPROVE' }, 'planner-1', now)).toMatchObject({ ok: false });
    expect(await decide(db.execute, { disruptionId, scenarioId: b, verdict: 'REJECT' }, 'planner-1', now)).toMatchObject({ ok: false });
    expect(await decide(db.execute, { disruptionId, scenarioId: c, verdict: 'REJECT', rationale: 'no' }, 'planner-1', now)).toMatchObject({ ok: false });
    expect(await decide(db.execute, { disruptionId, scenarioId: disrupted, verdict: 'APPROVE' }, 'planner-1', now)).toMatchObject({ ok: false });
    expect(await count('decision_record')).toBe(0);
  });

  it('approves B: an APPROVED decision from the context account, the scenario and recommendation approved', async () => {
    const d = (await getDisruption(db.execute, disruptionId, now))!;
    const b = d.recommendation!.scenarioId;
    expect(d.scenarios.find((s) => s.scenarioId === b)!.name).toBe('Earliest due date first');
    const result = await decide(db.execute, { disruptionId, scenarioId: b, verdict: 'APPROVE' }, 'planner-1', now);
    expect(result.ok).toBe(true);
    decisionId = (result as { id: string }).id;
    const [row] = await db.rows<Record<string, unknown>>('SELECT * FROM decision_record WHERE decision_id = ?', [decisionId]);
    expect(row).toMatchObject({ scenario_id: b, decision_status: 'APPROVED', decided_by: 'planner-1' });
    expect(await count('schedule_scenario', "scenario_id = ? AND status = 'APPROVED'", [b])).toBe(1);
    expect(await count('schedule_recommendation', "scenario_id = ? AND status = 'APPROVED'", [b])).toBe(1);
    const after = (await getDisruption(db.execute, disruptionId, now))!;
    expect(after.decided).toBe(true);
    expect(after.decisions.map((x) => [x.status, x.scenarioName])).toEqual([['APPROVED', 'Earliest due date first']]);
    // Repeating it finds the same decision; another option can't be approved; no more what-ifs.
    expect(await decide(db.execute, { disruptionId, scenarioId: b, verdict: 'APPROVE' }, 'planner-1', now)).toEqual({ ok: true, id: decisionId });
    const a = await scenarioNamed(disruptionId, 'Keep the sequence');
    expect(await decide(db.execute, { disruptionId, scenarioId: a, verdict: 'APPROVE', rationale: 'x' }, 'planner-1', now)).toMatchObject({ ok: false });
    const op = (await db.rows<{ id: string }>('SELECT order_operation_id AS id FROM core_production_order_operation ORDER BY order_operation_id LIMIT 1'))[0].id;
    expect(await createWhatIf(db.execute, { disruptionId, changes: [{ type: 'NOT_BEFORE', operationId: op, notBefore: '2026-12-09 06:00' }] }, 'planner-1', 'QORREN_UI', now, push)).toMatchObject({ ok: false });
    expect(await count('decision_record')).toBe(1);
  });

  it('lists the follow-up actions code works out for B: confirm POL-3001, resequence ASM-01 and the test stand', async () => {
    proposals = (await getActionProposals(db.execute, store, decisionId))!;
    expect(proposals.jiraReady).toBe(false);
    expect(proposals.disruptionIssue).toMatchObject({ key: null, typeName: 'Material Shortage', summary: 'POL-3001 (HSG-200) 1,080 minutes late' });
    expect(proposals.actions.map((a) => [a.type, a.summary])).toEqual([
      ['CONTACT_SUPPLIER', 'Confirm the new arrival of POL-3001 (HSG-200) with SUP-CAST'],
      ['UPDATE_SCHEDULE', 'Resequence ASM-01: 8 operations change order'],
      ['UPDATE_SCHEDULE', 'Resequence TST-01: 30 operations change order'],
    ]);
    expect(proposals.actions[1].description).toMatch(/^Run ASM-01 as planned in the approved plan \(Earliest due date first\): MO-1002/);
    expect(proposals.actions.every((a) => a.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(a.dueDate))).toBe(true);
    // The same list every time it is read.
    expect((await getActionProposals(db.execute, store, decisionId))!.actions).toEqual(proposals.actions);
  });

  it('creates nothing in Jira before the Jira project is set up', async () => {
    const result = await confirmActions(db.execute, atl, store, { decisionId, actions: proposals.actions.map((a) => ({ key: a.key, ownerId: null, dueDate: null })) }, 'planner-1', now, fast);
    expect(result.ok).toBe(false);
    expect(atl.writes()).toEqual([]);
    expect(await count('action_record')).toBe(0);
  });

  it('creates exactly the listed issues, each linked to the disruption issue and recorded in action_record', async () => {
    expect((await runJiraSetup(atl, store, { projectKey: 'QRN', projectName: 'Qorren' }, 'admin-1', now)).ok).toBe(true);
    atl.calls = [];
    const owner = '5b10ac8d82e05b22cc7d4ef5';
    const request = {
      decisionId,
      actions: [
        { key: proposals.actions[0].key, ownerId: owner, dueDate: '2026-12-08' },
        { key: proposals.actions[1].key, ownerId: null, dueDate: null },
      ],
    };
    const result = await confirmActions(db.execute, atl, store, request, 'planner-1', now, fast);
    expect(result).toMatchObject({ ok: true, created: ['QRN-1', 'QRN-2', 'QRN-3'] });
    expect(atl.writes().map((c) => `${c.method} ${c.path.split('?')[0]}`)).toEqual([
      'POST /rest/api/3/issue',
      'POST /rest/api/3/issue',
      'POST /rest/api/3/issueLink',
      'POST /rest/api/3/issue',
      'POST /rest/api/3/issueLink',
    ]);
    const [disruptionIssue, supplier, schedule] = atl.issues;
    expect(disruptionIssue.fields.issuetype).toEqual({ id: (await store.readJira())!.issueTypes.MATERIAL_SHORTAGE });
    expect(supplier.fields).toMatchObject({ summary: 'Confirm the new arrival of POL-3001 (HSG-200) with SUP-CAST', duedate: '2026-12-08', assignee: { accountId: owner } });
    expect(schedule.fields).not.toHaveProperty('assignee');
    expect(supplier.properties['qorren-link']).toMatchObject({ kind: 'ACTION' });
    expect(atl.links).toEqual([
      { type: 'Relates', inward: 'QRN-2', outward: 'QRN-1' },
      { type: 'Relates', inward: 'QRN-3', outward: 'QRN-1' },
    ]);
    const rows = await db.rows<Record<string, unknown>>('SELECT action_type, jira_issue_key, owner_id, action_status FROM action_record WHERE decision_id = ? ORDER BY jira_issue_key', [decisionId]);
    expect(rows).toEqual([
      { action_type: 'CONTACT_SUPPLIER', jira_issue_key: 'QRN-2', owner_id: owner, action_status: 'OPEN' },
      { action_type: 'UPDATE_SCHEDULE', jira_issue_key: 'QRN-3', owner_id: null, action_status: 'OPEN' },
    ]);
    expect((await db.rows<{ k: string }>('SELECT jira_issue_key AS k FROM operational_disruption WHERE disruption_id = ?', [disruptionId]))[0].k).toBe('QRN-1');
    expect(await count('system_integration_mapping', "target_system = 'JIRA'")).toBe(3);
  });

  it('creates nothing more when the same actions are confirmed again', async () => {
    atl.calls = [];
    const same = proposals.actions.slice(0, 2).map((a) => ({ key: a.key, ownerId: null, dueDate: null }));
    const again = await confirmActions(db.execute, atl, store, { decisionId, actions: same }, 'planner-1', now, fast);
    expect(again.ok).toBe(true);
    expect(again.created).toEqual([]);
    expect(atl.writes()).toEqual([]);
    expect(atl.issues).toHaveLength(3);
    expect(await count('action_record')).toBe(2);
  });

  it('finds an issue Jira created before a run stopped, instead of creating a second one', async () => {
    // As if the run stopped after Jira created QRN-3 and linked it, but before its key was saved.
    await db.execute("UPDATE action_record SET jira_issue_key = NULL WHERE jira_issue_key = 'QRN-3'", []);
    atl.calls = [];
    const result = await confirmActions(db.execute, atl, store, { decisionId, actions: [{ key: proposals.actions[1].key, ownerId: null, dueDate: null }] }, 'planner-1', now, fast);
    expect(result).toMatchObject({ ok: true, created: ['QRN-3'] });
    expect(atl.writes()).toEqual([]);
    expect(atl.issues).toHaveLength(3);
    expect(atl.links).toHaveLength(2);
    expect(await count('action_record', "jira_issue_key = 'QRN-3'")).toBe(1);
  });

  it('shows the decision, the figures and the affected orders on a linked issue, and an empty state elsewhere', async () => {
    const onAction = await readIssuePanel(db.execute, 'QRN-2', now);
    expect(onAction).toMatchObject({ state: 'LINKED', role: 'ACTION', disruption: { title: 'POL-3001 (HSG-200) 1,080 minutes late', issueKey: 'QRN-1' } });
    if (onAction.state !== 'LINKED') throw new Error('expected linked');
    expect(onAction.action?.type).toBe('CONTACT_SUPPLIER');
    expect(onAction.decision).toMatchObject({ status: 'APPROVED', scenarioName: 'Earliest due date first', decidedBy: 'planner-1' });
    expect(onAction.scenario?.name).toBe('Earliest due date first');
    expect(onAction.scenario?.kpis.find((k) => k.name === 'LATE_ORDERS')?.value).toBe('0.0000');
    expect(onAction.affectedOrders.map((o) => o.orderNumber)).toEqual(['MO-1002']);
    expect(onAction.affectedTotal).toBe(1);
    // "Original plan: …" goes under the chosen option's figures only when the original plan can run. Here it
    // can't (MO-1002 is short of HSG-200), and its figures would describe a plan that can't happen.
    const original = (await getDisruption(db.execute, disruptionId, now))!.scenarios.find((s) => s.type === 'DISRUPTION')!;
    expect(original.feasible).toBe(false);
    expect(onAction.scenario?.originalKpis).toEqual([]);
    const onDisruption = await readIssuePanel(db.execute, 'QRN-1', now);
    expect(onDisruption).toMatchObject({ state: 'LINKED', role: 'DISRUPTION', action: null });
    if (onDisruption.state !== 'LINKED') throw new Error('expected linked');
    expect(onDisruption.decision?.actions.map((a) => a.jiraIssueKey)).toEqual(['QRN-2', 'QRN-3']);
    expect(await readIssuePanel(db.execute, 'QRN-99', now)).toEqual({ state: 'NOT_LINKED' });
    expect(await readIssuePanel(db.execute, 'not a key', now)).toEqual({ state: 'NOT_LINKED' });
  });

  it('shows the approval on the list and the Overview: the open follow-up actions and the latest decision', async () => {
    const list = await listDisruptions(db.execute, now);
    expect(list.disruptions.map((x) => x.approved)).toEqual(['Earliest due date first']);
    // A decided disruption no longer puts its orders at risk.
    expect(list.ordersAtRisk).toBe(0);
    const home = await readHome(db.execute);
    expect(home.plant?.timezone).toBe((await getDisruption(db.execute, disruptionId, now))!.timezone);
    expect(home.openActionCount).toBe(2);
    expect(home.openActions.map((a) => [a.jiraIssueKey, a.disruptionId, a.disruptionTitle])).toEqual([
      ['QRN-2', disruptionId, 'POL-3001 (HSG-200) 1,080 minutes late'],
      ['QRN-3', disruptionId, 'POL-3001 (HSG-200) 1,080 minutes late'],
    ]);
    expect(home.recentDecisions.map((d) => [d.decisionId, d.scenarioName, d.status, d.disruptionId])).toEqual([[decisionId, 'Earliest due date first', 'APPROVED', disruptionId]]);
    expect(home.dataQuality.lastImport).not.toBeNull();
  });

  it('follows the Jira issue status', async () => {
    atl.issues.find((i) => i.key === 'QRN-2')!.status = { category: 'done' };
    atl.issues.find((i) => i.key === 'QRN-3')!.status = { category: 'done', resolution: "Won't Do" };
    const synced = await syncActionStatuses(db.execute, atl, await readDecisions(db.execute, disruptionId, 'Asia/Manila'), now);
    expect(synced[0].actions.map((a) => [a.jiraIssueKey, a.status])).toEqual([
      ['QRN-2', 'COMPLETED'],
      ['QRN-3', 'CANCELLED'],
    ]);
    expect(await count('action_record', "action_status = 'COMPLETED'")).toBe(1);
  });

  it('links policy pages to rows, and a re-import keeps the links', async () => {
    expect((await linkPolicyPage(db.execute, atl, store, { pageId: '65601', kind: 'SAFETY_STOCK', targetIds: [] })).ok).toBe(false); // no space yet
    expect((await setSpace(atl, store, { spaceId: '98305' }, 'admin-1', now)).ok).toBe(true);
    const linked = await linkPolicyPage(db.execute, atl, store, { pageId: '65601', kind: 'SAFETY_STOCK', targetIds: [] });
    expect(linked.ok).toBe(true);
    const withStock = await count('core_item', 'safety_stock_qty > 0');
    expect(await count('core_item', "safety_stock_page_id = '65601' AND safety_stock_page_version = 3")).toBe(withStock);
    const asm = (await db.rows<{ id: string }>("SELECT work_center_id AS id FROM core_work_center WHERE work_center_code = 'ASM'"))[0]?.id;
    if (asm && (await count('core_changeover_rule', 'work_center_id = ?', [asm])) > 0) {
      expect((await linkPolicyPage(db.execute, atl, store, { pageId: '65602', kind: 'CHANGEOVER', targetIds: [asm] })).ok).toBe(true);
    }
    expect((await linkPolicyPage(db.execute, atl, store, { pageId: '99999', kind: 'SAFETY_STOCK', targetIds: [] })).ok).toBe(false);

    const items = SAMPLE_PLANT_FILES.find((f) => f.table === 'raw_item')!;
    const changed = { ...items, text: items.text.replace('Housing casting 200', 'Housing casting 200 (cast iron)') };
    expect(changed.text).not.toBe(items.text);
    const [result] = await runDataJob(db.execute, [changed], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock: () => now });
    expect(result.outcome).toBe('IMPORTED');
    expect(await count('core_item', "safety_stock_page_id = '65601'")).toBe(withStock);
  });

  it('links a breakdown procedure to any work center, keeps it on a re-import and unlinks it', async () => {
    atl.pages.push({ id: '65604', title: 'Pump assembly breakdown procedure', spaceId: '98305', version: 4, body: '' });
    const asm = (await db.rows<{ id: string }>("SELECT work_center_id AS id FROM core_work_center WHERE work_center_code = 'WC-ASM'"))[0].id;
    // WC-ASM has no changeover rules: a changeover page can't be linked, a breakdown procedure can.
    expect(await count('core_changeover_rule', 'work_center_id = ?', [asm])).toBe(0);
    expect(await linkPolicyPage(db.execute, atl, store, { pageId: '65604', kind: 'CHANGEOVER', targetIds: [asm] })).toEqual({ ok: false, message: 'That work center has no changeover rules.' });
    expect((await policyTargets(db.execute)).workCenters.find((w) => w.id === asm)).toMatchObject({ code: 'WC-ASM', rules: 0 });
    expect((await linkPolicyPage(db.execute, atl, store, { pageId: '65604', kind: 'BREAKDOWN', targetIds: [] })).ok).toBe(false);
    expect((await linkPolicyPage(db.execute, atl, store, { pageId: '65604', kind: 'BREAKDOWN', targetIds: ['not-a-work-center'] })).ok).toBe(false);
    expect(await linkPolicyPage(db.execute, atl, store, { pageId: '65604', kind: 'BREAKDOWN', targetIds: [asm] })).toEqual({
      ok: true,
      message: 'Linked "Pump assembly breakdown procedure" as the breakdown procedure of WC-ASM.',
    });
    expect(await count('core_work_center', "breakdown_page_id = '65604' AND breakdown_page_version = 4")).toBe(1);

    const centers = SAMPLE_PLANT_FILES.find((f) => f.table === 'raw_work_center')!;
    const changed = { ...centers, text: centers.text.replace('Pump assembly', 'Pump assembly cell') };
    expect(changed.text).not.toBe(centers.text);
    const [result] = await runDataJob(db.execute, [changed], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock: () => now });
    expect(result.outcome).toBe('IMPORTED');
    expect(await count('core_work_center', "breakdown_page_id = '65604' AND work_center_name = 'Pump assembly cell'")).toBe(1);

    expect((await unlinkPolicyPage(db.execute, { pageId: '65604', kind: 'BREAKDOWN' })).ok).toBe(true);
    expect(await count('core_work_center', 'breakdown_page_id IS NOT NULL')).toBe(0);
  });

  it('writes the decision record page once, with the figures and references, only when Confluence is connected', async () => {
    expect(await writeDecisionPage(db.execute, atl, store, { decisionId }, 'planner-1', now, false)).toMatchObject({ ok: false });
    expect(atl.writes('confluence')).toEqual([]);
    const written = await writeDecisionPage(db.execute, atl, store, { decisionId }, 'planner-1', now, true);
    expect(written.ok).toBe(true);
    const page = atl.pages[atl.pages.length - 1];
    expect(page.title).toMatch(/^Qorren decision 2026-11-16 · POL-3001 \(HSG-200\) 1,080 minutes late \([0-9a-f]{8}\)$/);
    expect(page.body).toContain('<strong>Earliest due date first</strong>');
    expect(page.body).toContain('ri:account-id="planner-1"');
    expect(page.body).toContain('<a href="/browse/QRN-2">QRN-2</a>');
    expect(page.body).toContain('MO-1002');
    expect(page.body).toContain('Safety stock of HSG-200');
    const kpiId = (await db.rows<{ id: string }>("SELECT schedule_kpi_id AS id FROM schedule_kpi WHERE scenario_id = (SELECT scenario_id FROM decision_record WHERE decision_id = ?) AND kpi_name = 'LATE_ORDERS'", [decisionId]))[0].id;
    expect(page.body).toContain(`schedule_kpi ${kpiId}`);
    expect(page.body).toContain('engine version');
    expect(page.body).not.toMatch(/<script/i);
    const [mapping] = await db.rows<Record<string, unknown>>("SELECT external_id, external_version FROM system_integration_mapping WHERE entity_type = 'DECISION'");
    expect(mapping).toEqual({ external_id: page.id, external_version: 1 });
    expect((await readDecisions(db.execute, disruptionId, 'UTC'))[0].page?.id).toBe(page.id);

    const pagesBefore = atl.pages.length;
    expect((await writeDecisionPage(db.execute, atl, store, { decisionId }, 'planner-1', now, true)).ok).toBe(true);
    expect(atl.pages).toHaveLength(pagesBefore);
  });

  it('on reject: proposes the next best option and creates nothing in Jira or Confluence', async () => {
    const second = await recordAndCompute();
    const d = (await getDisruption(db.execute, second, now))!;
    const b = d.recommendation!.scenarioId;
    const calls = atl.calls.length;
    const rejected = await decide(db.execute, { disruptionId: second, scenarioId: b, verdict: 'REJECT', rationale: 'Assembly is short-staffed on Dec 8.' }, 'planner-2', now);
    expect(rejected.ok).toBe(true);
    const id = (rejected as { id: string }).id;
    const after = (await getDisruption(db.execute, second, now))!;
    expect(after.scenarios.find((s) => s.scenarioId === b)).toMatchObject({ decision: 'REJECTED', rank: null });
    expect(after.recommendation?.scenarioId).not.toBe(b);
    expect(after.scenarios.find((s) => s.scenarioId === after.recommendation?.scenarioId)?.name).toBe('Highest priority first');
    expect(after.decided).toBe(false);
    expect(await getActionProposals(db.execute, store, id)).toBeNull();
    expect(await confirmActions(db.execute, atl, store, { decisionId: id, actions: [{ key: 'CONTACT_SUPPLIER:x', ownerId: null, dueDate: null }] }, 'planner-2', now, fast)).toMatchObject({ ok: false });
    expect(await writeDecisionPage(db.execute, atl, store, { decisionId: id }, 'planner-2', now, true)).toMatchObject({ ok: false });
    expect(atl.calls.length).toBe(calls);
    expect(await count('action_record', 'decision_id = ?', [id])).toBe(0);

    // Approving another option after the rejection needs a reason and is MODIFIED.
    const a = await scenarioNamed(second, 'Keep the sequence');
    const modified = await decide(db.execute, { disruptionId: second, scenarioId: a, verdict: 'APPROVE', rationale: 'Keep the floor stable this week.' }, 'planner-2', now);
    expect(modified.ok).toBe(true);
    expect((await readDecisions(db.execute, second, 'UTC')).map((x) => x.status)).toEqual(expect.arrayContaining(['MODIFIED', 'REJECTED']));
  });

  it('stops after the time budget and finishes on the next confirm', async () => {
    const third = await recordAndCompute();
    const b = (await getDisruption(db.execute, third, now))!.recommendation!.scenarioId;
    const id = ((await decide(db.execute, { disruptionId: third, scenarioId: b, verdict: 'APPROVE' }, 'planner-1', now)) as { id: string }).id;
    const list = (await getActionProposals(db.execute, store, id))!;
    const actions = list.actions.map((a) => ({ key: a.key, ownerId: null, dueDate: null }));
    let ticks = 0;
    const slow = () => (ticks++ === 0 ? 0 : 60_000);
    const first = await confirmActions(db.execute, atl, store, { decisionId: id, actions }, 'planner-1', now, slow);
    expect(first.ok).toBe(false);
    expect(first.message).toContain('confirm again');
    const second = await confirmActions(db.execute, atl, store, { decisionId: id, actions }, 'planner-1', now, fast);
    expect(second.ok).toBe(true);
    expect(await count('action_record', 'decision_id = ? AND jira_issue_key IS NOT NULL', [id])).toBe(actions.length);
    const keys = await db.rows<{ k: string }>('SELECT jira_issue_key AS k FROM action_record WHERE decision_id = ?', [id]);
    expect(new Set(keys.map((k) => k.k)).size).toBe(actions.length);

    // A Jira failure part-way is reported, and confirming again creates only what is missing.
    const fourth = await recordAndCompute();
    const b4 = (await getDisruption(db.execute, fourth, now))!.recommendation!.scenarioId;
    const id4 = ((await decide(db.execute, { disruptionId: fourth, scenarioId: b4, verdict: 'APPROVE' }, 'planner-1', now)) as { id: string }).id;
    const actions4 = (await getActionProposals(db.execute, store, id4))!.actions.map((a) => ({ key: a.key, ownerId: null, dueDate: null }));
    const issuesBefore = atl.issues.length;
    // The disruption issue is created, then the first action's create fails.
    atl.failCreateAt = atl.creates + 2;
    const broken = await confirmActions(db.execute, atl, store, { decisionId: id4, actions: actions4 }, 'planner-1', now, fast);
    expect(broken.ok).toBe(false);
    expect(broken.message).toContain('Jira refused');
    const fixed = await confirmActions(db.execute, atl, store, { decisionId: id4, actions: actions4 }, 'planner-1', now, fast);
    expect(fixed.ok).toBe(true);
    expect(atl.issues.length - issuesBefore).toBe(1 + actions4.length);
  });
});

