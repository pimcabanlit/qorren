// Related work as a diagram (build plan, Phase 4.1) against a real TiDB and a fake Jira: one disruption of
// each kind on the sample plant, computed by the job code, and the diagram read the way the section reads
// it. Done when every kind of disruption gets its plant chain, its orders and its decision, each box
// opens the right thing, and the action issues show their assignees.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memorySettings } from '../../src/atlassian/settings';
import { policyPagesFor } from '../../src/confluence/pages';
import { runDataJob } from '../../src/data/job';
import { readRelatedGraph } from '../../src/graph/related-graph';
import { runJiraSetup } from '../../src/jira/setup';
import { confirmActions, getActionProposals } from '../../src/planning/confirm-actions';
import { decide } from '../../src/planning/decisions';
import { recordDisruption } from '../../src/planning/disruptions';
import { getDisruption } from '../../src/planning/read';
import { computeScenarios, type ScenarioRunBody } from '../../src/planning/scenarios';
import { readPolicyExcerpts } from '../../src/rovo/policies';
import { SAMPLE_PLANT_FILES } from '../../src/sample/files.generated';
import { parseGraph, type GraphNode, type RelatedGraph } from '../../src/shared/related-graph';
import { FakeAtlassian } from '../support/fake-atlassian';
import { createTestDatabase, TIDB_URL, type TestDatabase } from '../support/tidb';

const now = new Date('2026-11-16T09:00:00Z');
const opts = { now: () => now, log: () => {} };
const noGraph = async () => ({ data: null });

describe.skipIf(!TIDB_URL)('the related work diagram against TiDB', () => {
  let db: TestDatabase;
  const atl = new FakeAtlassian();
  const store = memorySettings();
  const queued: ScenarioRunBody[] = [];
  const push = async (body: ScenarioRunBody) => {
    queued.push(body);
  };
  const id = (table: string, column: string, codeColumn: string, code: string) =>
    db.rows<Record<string, string>>(`SELECT ${column} AS id FROM ${table} WHERE ${codeColumn} = ?`, [code]).then((r) => r[0].id);
  let plantId = '';
  const read = (disruptionId: string, viewer: string | null = 'planner-1') =>
    readRelatedGraph(db.execute, atl, noGraph, disruptionId, { cloudId: null, queryKey: null, viewerAccountId: viewer });

  async function record(request: Record<string, unknown>): Promise<string> {
    const result = await recordDisruption(db.execute, { plantId, ...request }, 'planner-1', now, push);
    expect(result.ok).toBe(true);
    await computeScenarios(db.execute, queued[queued.length - 1], opts);
    return (result as { id: string }).id;
  }

  const node = (g: RelatedGraph, kind: GraphNode['kind'], title: string) => {
    const n = g.nodes.find((x) => x.kind === kind && x.title === title);
    if (!n) throw new Error(`no ${kind} ${title} in ${g.nodes.map((x) => `${x.kind} ${x.title}`).join(', ')}`);
    return n;
  };
  const orders = (g: RelatedGraph) => g.nodes.filter((n) => n.lane === 'ORDERS' && n.kind === 'ORDER').map((n) => n.title);
  const into = (g: RelatedGraph, n: GraphNode) => g.edges.filter((e) => e.to === n.id).map((e) => e.label);

  /** What every diagram must hold, whatever the disruption. */
  function wellFormed(g: RelatedGraph) {
    const ids = new Set(g.nodes.map((n) => n.id));
    expect(ids.size).toBe(g.nodes.length);
    for (const e of g.edges) expect(ids.has(e.from) && ids.has(e.to), `${e.from} -> ${e.to}`).toBe(true);
    // What crosses into the Frame passes the Frame's own checks unchanged: no box or link is dropped.
    expect(parseGraph(JSON.parse(JSON.stringify(g)))).toEqual(g);
    expect(g.nodes.filter((n) => n.kind === 'DISRUPTION')).toHaveLength(1);
  }

  let delay = '';
  let machine = '';
  let quality = '';
  let priority = '';
  let tester = '';

  beforeAll(async () => {
    db = await createTestDatabase();
    await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock: () => now });
    plantId = (await db.rows<{ plant_id: string }>('SELECT plant_id FROM core_plant'))[0].plant_id;
    // Policy pages as an admin links them on the admin page (src/confluence/pages.ts).
    await db.execute("UPDATE core_item SET safety_stock_page_id = '9001', safety_stock_page_version = 1 WHERE item_code = ?", ["HSG-200"]);
    await db.execute("UPDATE core_changeover_rule SET policy_page_id = '9002', policy_page_version = 1 WHERE work_center_id = (SELECT work_center_id FROM core_work_center WHERE work_center_code = ?)", ["WC-TEST"]);
    const pol = await id('core_purchase_order_line', 'purchase_order_line_id', 'source_record_id', 'POL-3001');
    const asm02 = await id('core_equipment', 'equipment_id', 'equipment_code', 'ASM-02');
    const hsg = await id('core_item', 'item_id', 'item_code', 'HSG-200');
    const mo1004 = await id('core_production_order', 'production_order_id', 'order_number', 'MO-1004');
    delay = await record({ type: 'MATERIAL_DELAY', purchaseOrderLineId: pol, deltaMinutes: 1_080 });
    machine = await record({ type: 'EQUIPMENT_FAILURE', equipmentId: asm02, windowStart: '2026-12-09 10:00', windowEnd: '2026-12-09 18:00' });
    quality = await record({ type: 'QUALITY_HOLD', itemId: hsg, qty: '30' });
    priority = await record({ type: 'PRIORITY_CHANGE', orderId: mo1004, newPriority: 1 });
    const tst01 = await id('core_equipment', 'equipment_id', 'equipment_code', 'TST-01');
    tester = await record({ type: 'EQUIPMENT_FAILURE', equipmentId: tst01, windowStart: '2026-12-09 12:00', windowEnd: '2026-12-09 16:00' });
  }, 300_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('a late delivery: POL-3001 supplies HSG-200 under its safety stock policy, and the orders that need it, at risk first', async () => {
    const { work, graph } = await read(delay);
    wellFormed(graph);
    expect(work.source).toBe('STORED');
    const line = node(graph, 'PURCHASE_ORDER_LINE', 'POL-3001');
    expect(line.detail).toBe('SUP-CAST, 18 h late');
    expect(into(graph, line)).toEqual(['Delayed']);
    const item = node(graph, 'ITEM', 'HSG-200');
    expect(into(graph, item)).toEqual(['Supplies']);
    expect(node(graph, 'POLICY', 'Safety stock policy').target).toEqual({ type: 'PAGE', pageId: '9001', href: '/wiki/pages/viewpage.action?pageId=9001' });
    // Every order shown needs HSG-200 in the original plan, and opens its own working.
    const shown = orders(graph);
    expect(shown.length).toBeGreaterThan(0);
    const needing = await db.rows<{ order_number: string }>(
      'SELECT DISTINCT po.order_number FROM fact_material_requirement mr JOIN core_production_order po ON po.production_order_id = mr.production_order_id ' +
        "JOIN core_item i ON i.item_id = mr.item_id WHERE i.item_code = 'HSG-200'",
    );
    for (const o of shown) expect(needing.map((r) => r.order_number)).toContain(o);
    const first = graph.nodes.find((n) => n.lane === 'ORDERS' && n.kind === 'ORDER')!;
    expect(first.target).toMatchObject({ type: 'ORDER', orderNumber: first.title });
    // The orders the original plan breaks come first, as on Affected orders.
    const detail = (await getDisruption(db.execute, delay, now))!;
    const atRisk = graph.nodes.filter((n) => n.lane === 'ORDERS' && n.badge === 'At risk').map((n) => n.title);
    expect(atRisk).toEqual(shown.slice(0, atRisk.length));
    for (const o of atRisk) expect(detail.affectedOrders.map((a) => a.orderNumber)).toContain(o);
    // Before a decision: placeholders, and the disruption opens its overview (it has no Jira issue yet).
    expect(node(graph, 'DECISION', 'Decision record').state).toBe('PENDING');
    expect(node(graph, 'DISRUPTION', 'Disruption').target).toEqual({ type: 'SECTION', section: 'OVERVIEW' });
    expect(graph.edges.every((e) => e.source === 'QORREN')).toBe(true);
  });

  it('a machine down: ASM-02, the orders planned on it during the outage, and its box opens the recommended option', async () => {
    const { graph } = await read(machine);
    wellFormed(graph);
    const m = node(graph, 'MACHINE', 'ASM-02');
    expect(into(graph, m)).toEqual(['Down']);
    const detail = (await getDisruption(db.execute, machine, now))!;
    expect(m.target).toEqual({ type: 'TIMELINE', scenarioId: detail.recommendation!.scenarioId });
    // Pump assembly has no changeover rules, so no policy page can be linked to it.
    expect(graph.nodes.some((n) => n.kind === 'POLICY')).toBe(false);
    // ASM-02's operations from 10:00 to 18:00 on Dec 9 (sample-plant/production_order_operation.csv).
    const planned = graph.edges.filter((e) => e.from === m.id && e.label === 'Planned on it').map((e) => graph.nodes.find((n) => n.id === e.to)!.title);
    expect(planned.length).toBeGreaterThan(0);
    for (const o of ['MO-1007']) expect(planned).not.toContain(o);
    const onMachine = await db.rows<{ order_number: string }>(
      'SELECT DISTINCT po.order_number FROM core_production_order_operation op JOIN core_production_order po ON po.production_order_id = op.production_order_id ' +
        "JOIN core_equipment e ON e.equipment_id = op.equipment_id WHERE e.equipment_code = 'ASM-02' AND op.planned_end > '2026-12-09 10:00:00' AND op.planned_start < '2026-12-09 18:00:00'",
    );
    for (const o of planned) expect(onMachine.map((r) => r.order_number)).toContain(o);
  });

  it('a machine whose work center has changeover rules shows the policy page linked to them', async () => {
    const { graph } = await read(tester);
    wellFormed(graph);
    const m = node(graph, 'MACHINE', 'TST-01');
    const policy = node(graph, 'POLICY', 'Changeover rules');
    expect(policy.target).toEqual({ type: 'PAGE', pageId: '9002', href: '/wiki/pages/viewpage.action?pageId=9002' });
    expect(graph.edges.find((e) => e.from === m.id && e.to === policy.id)?.label).toBe('Governed by');
  });

  it("a machine whose work center has a breakdown procedure shows it, cites it first and quotes it to the agent", async () => {
    atl.pages.push({
      id: '65603',
      title: 'Pump assembly breakdown procedure',
      spaceId: '98305',
      version: 2,
      body: '<h2>When a machine stops</h2><p>Call maintenance, then move the waiting jobs to the other assembly cell.</p><h2>Canteen</h2><p>Open from 7 to 3.</p>',
    });
    const setProcedure = (code: string, pageId: string | null) =>
      db.execute('UPDATE core_work_center SET breakdown_page_id = ?, breakdown_page_version = ? WHERE work_center_code = ?', [pageId, pageId ? 2 : null, code]);
    await setProcedure('WC-ASM', '65603');
    try {
      // Pump assembly has no changeover rules, but a breakdown procedure fits any work center.
      const { graph } = await read(machine);
      wellFormed(graph);
      const policy = node(graph, 'POLICY', 'Breakdown procedure');
      expect(policy.target).toEqual({ type: 'PAGE', pageId: '65603', href: '/wiki/pages/viewpage.action?pageId=65603' });
      expect(graph.edges.find((e) => e.from === node(graph, 'MACHINE', 'ASM-02').id && e.to === policy.id)?.label).toBe('Governed by');

      // The decision record cites it first, and the agent reads it first, as excerpts that mention the breakdown.
      const scenarioId = (await getDisruption(db.execute, machine, now))!.recommendation!.scenarioId;
      expect((await policyPagesFor(db.execute, machine, scenarioId))[0]).toEqual({ label: 'Breakdown procedure of WC-ASM', pageId: '65603', version: 2 });
      const read65603 = await readPolicyExcerpts(db.execute, atl, machine, scenarioId, () => {});
      expect(read65603.excerpts[0]).toMatchObject({ pageId: '65603', linkedTo: 'Breakdown procedure of WC-ASM', heading: 'When a machine stops' });
      expect(read65603.excerpts.map((x) => x.text).join(' ')).not.toContain('Canteen');

      // A work center with both: the breakdown procedure governs its machine, not the changeover page.
      expect(node((await read(tester)).graph, 'POLICY', 'Changeover rules').target).toMatchObject({ pageId: '9002' });
      await setProcedure('WC-TEST', '65603');
      expect(node((await read(tester)).graph, 'POLICY', 'Breakdown procedure').target).toMatchObject({ pageId: '65603' });
    } finally {
      await setProcedure('WC-ASM', null);
      await setProcedure('WC-TEST', null);
    }
  });

  it('a quality hold: HSG-200 with what is held, and the orders that need it', async () => {
    const { graph } = await read(quality);
    wellFormed(graph);
    const item = node(graph, 'ITEM', 'HSG-200');
    expect(item.detail).toBe('30 on quality hold');
    expect(into(graph, item)).toEqual(['On hold']);
    expect(orders(graph).length).toBeGreaterThan(0);
    for (const n of graph.nodes.filter((x) => x.lane === 'ORDERS' && x.kind === 'ORDER')) expect(into(graph, n)).toContain('Needed by');
  });

  it('a priority change: MO-1004 opens its own working, and only orders that start later in the option are pushed back', async () => {
    const { graph } = await read(priority);
    wellFormed(graph);
    const o = node(graph, 'ORDER', 'MO-1004');
    expect(o.lane).toBe('PLANT');
    expect(o.detail).toBe('To priority 1');
    expect(o.target).toMatchObject({ type: 'ORDER', orderNumber: 'MO-1004' });
    const pushed = graph.edges.filter((e) => e.from === o.id).map((e) => graph.nodes.find((n) => n.id === e.to)!.title);
    expect(pushed).not.toContain('MO-1004');
    const detail = (await getDisruption(db.execute, priority, now))!;
    for (const number of pushed) {
      const later = await db.rows<{ n: number }>(
        'SELECT COUNT(*) AS n FROM schedule_operation so JOIN core_production_order po ON po.production_order_id = so.production_order_id ' +
          'WHERE so.scenario_id = ? AND po.order_number = ? AND so.scheduled_start > so.baseline_start',
        [detail.recommendation!.scenarioId, number],
      );
      expect(Number(later[0].n), number).toBeGreaterThan(0);
    }
  });

  it('after the decision: the record, who decided, and the action issues in Jira with their assignees', async () => {
    const detail = (await getDisruption(db.execute, delay, now))!;
    const chosen = detail.recommendation!.scenarioId;
    const decided = await decide(db.execute, { disruptionId: delay, scenarioId: chosen, verdict: 'APPROVE', rationale: 'As recommended.' }, 'planner-1', now);
    expect(decided).toMatchObject({ ok: true });
    const decisionId = (decided as { id: string }).id;
    expect((await runJiraSetup(atl, store, { projectKey: 'QRN', projectName: 'Qorren' }, 'admin-1', now)).ok).toBe(true);
    const proposals = (await getActionProposals(db.execute, store, decisionId))!;
    atl.people.set('buyer-7', 'Ana Reyes');
    const owners = proposals.actions.map((_, i) => (i === 0 ? 'buyer-7' : null));
    const confirmed = await confirmActions(db.execute, atl, store, { decisionId, actions: proposals.actions.map((x, i) => ({ key: x.key, ownerId: owners[i], dueDate: null })) }, 'planner-1', now, () => 0);
    expect(confirmed.ok).toBe(true);

    const { work, graph } = await read(delay);
    wellFormed(graph);
    expect(work.items.length).toBeGreaterThan(0);
    const decision = node(graph, 'DECISION', 'Decision');
    expect(decision).toMatchObject({ state: 'DONE', target: { type: 'SECTION', section: 'APPROVAL' } });
    expect(node(graph, 'PERSON', 'You').target).toEqual({ type: 'PROFILE', accountId: 'planner-1', href: '/jira/people/planner-1' });
    // Seen by someone else, the approver's box says Planner.
    expect(node((await read(delay, 'someone-else')).graph, 'PERSON', 'Planner')).toBeDefined();
    const issues = graph.nodes.filter((n) => n.kind === 'ISSUE' && n.state === 'DONE');
    expect(issues.length).toBe(Math.min(proposals.actions.length, 3));
    for (const i of issues) expect(i.target).toEqual({ type: 'ISSUE', key: i.title, href: `/browse/${i.title}` });
    const ana = node(graph, 'PERSON', 'Ana Reyes');
    expect(ana.target).toEqual({ type: 'PROFILE', accountId: 'buyer-7', href: '/jira/people/buyer-7' });
    expect(graph.edges.find((e) => e.to === ana.id)?.label).toBe('Assignee');
    expect(graph.nodes.some((n) => n.id === 'pending:actions')).toBe(false);
    // The disruption now has its Jira issue, and opens it.
    const disruption = graph.nodes.find((n) => n.kind === 'DISRUPTION')!;
    expect(disruption.target).toMatchObject({ type: 'ISSUE', key: disruption.title });
  }, 180_000);

  it('says the disruption is gone for an unknown ID, with an empty diagram', async () => {
    expect(await read('no-such-disruption')).toEqual({ work: { source: 'STORED', message: 'That disruption no longer exists.', items: [] }, graph: { nodes: [], edges: [], graphRead: false } });
  });
});
