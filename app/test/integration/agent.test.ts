// Phase 4 tasks 5 to 7 against a real TiDB and a fake Jira: the Rovo actions on the sample plant, the
// way the agent would call them, through the same wrapper Forge calls (src/rovo/handlers.ts).
//
// Task 5, done when: "POL-3001 is 18 hours late, which orders are affected and what are our options?" is
// answerable from the actions' figures alone, each with its evidence, and "move MO-1001 to the second
// assembly machine" runs as a what-if the validator judges, every call a logged step. Task 6: related
// work with the graph not set up, unavailable, and answering. Task 7: deciding one POL-3001 delay makes a
// second SUP-CAST delay list it first, with strategy, rationale and action status; empty before.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/setup/record', async () => ({ readSetupRecord: async () => ({ schemaVersion: (await import('../../src/db/migrate')).LATEST_MIGRATION }) }));

const { memorySettings } = await import('../../src/atlassian/settings');
const { runDataJob } = await import('../../src/data/job');
const { runJiraSetup } = await import('../../src/jira/setup');
const { confirmActions, getActionProposals } = await import('../../src/planning/confirm-actions');
const { decide } = await import('../../src/planning/decisions');
const { recordDisruption } = await import('../../src/planning/disruptions');
const { getDisruption } = await import('../../src/planning/read');
const { computeScenarios } = await import('../../src/planning/scenarios');
const { findSimilarDecisions } = await import('../../src/planning/similar');
const { readRelatedWork } = await import('../../src/graph/related');
const { SAMPLE_PLANT_FILES } = await import('../../src/sample/files.generated');
const { BRIEF_BUDGET } = await import('../../src/rovo/brief');
const handlers = await import('../../src/rovo/handlers');
const { runAction } = handlers;
const agent = await import('../../src/rovo/agent');
const { getDisruptionBrief } = await import('../../src/rovo/brief');
const { readAgentActivity } = await import('../../src/rovo/steps');
const { proposeDisruption } = await import('../../src/rovo/propose');
const { testWhatIf } = await import('../../src/rovo/what-if');
const { draftFromUrl } = await import('../../src/shared/planning');
const { FakeAtlassian } = await import('../support/fake-atlassian');
const { createTestDatabase, TIDB_URL } = await import('../support/tidb');

type ScenarioRunBody = import('../../src/planning/scenarios').ScenarioRunBody;
type ActionResponse = import('../../src/rovo/respond').ActionResponse;
type Run = Parameters<typeof runAction>[1];

const now = new Date('2026-11-16T09:00:00Z');
const opts = { now: () => now, log: () => {} };
const ctx = { principal: { accountId: 'planner-1' } };

describe.skipIf(!TIDB_URL)('the Rovo actions against TiDB', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  const queued: ScenarioRunBody[] = [];
  const push = async (body: ScenarioRunBody) => {
    queued.push(body);
  };
  const atl = new FakeAtlassian();
  const store = memorySettings();
  let plantId = '';
  let first = '';
  let second = '';
  let decisionId = '';
  // A second passes between calls, so the steps list in the order they were made.
  let clock = now.getTime();
  const call = (key: string, run: Run, payload: Record<string, unknown>) =>
    runAction(key, run, payload, ctx, {
      execute: db.execute,
      atl,
      graph: async () => ({ data: null }),
      push,
      now: () => new Date((clock += 1_000)),
      canComputeInline: async () => true,
      confluenceReady: () => false,
      siteUrl: async () => 'https://one-atlas.example.net',
      globalPagePath: () => '/jira/apps/app-1/env-1',
      log: () => {},
    });
  const steps = () => db.rows<Record<string, unknown>>('SELECT action_key, step_status, disruption_id, account_id, figures_json FROM system_agent_step ORDER BY created_at, agent_step_id');
  const record = async (code: string, minutes: number) => {
    const [pol] = await db.rows<{ id: string }>('SELECT purchase_order_line_id AS id FROM core_purchase_order_line WHERE source_record_id = ?', [code]);
    const result = await recordDisruption(db.execute, { plantId, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol.id, deltaMinutes: minutes }, 'planner-1', now, push);
    if (!result.ok) throw new Error(result.message);
    await computeScenarios(db.execute, queued[queued.length - 1], opts);
    return result.id;
  };
  /** Every figure carries a reference to the row and column it came from. */
  const expectEvidence = (r: ActionResponse) => {
    for (const f of r.figures) {
      expect(f.ref.table).toMatch(/^[a-z_]+$/);
      expect(f.ref.id).toBeTruthy();
      expect(f.ref.column).toMatch(/^[a-z_]+$/);
    }
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: 'test-account', clock: () => now });
    plantId = (await db.rows<{ plant_id: string }>('SELECT plant_id FROM core_plant'))[0].plant_id;
  }, 240_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('before anything is recorded: the brief says so, and propose-disruption prepares a form link without writing', async () => {
    const brief = await call('get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' });
    expect(brief.summary).toMatch(/propose-disruption/);
    const proposed = await call('propose-disruption', proposeDisruption, { purchaseOrderLine: 'POL-3001', delay: '18 hours' });
    const item = proposed.items[0] as { link: string; missing: string[] };
    expect(item.missing).toEqual([]);
    const draft = draftFromUrl(item.link)!;
    expect(item.link.startsWith('https://one-atlas.example.net/jira/apps/app-1/env-1?qorrenDraft=')).toBe(true);
    expect(draft).toMatchObject({ plantId, type: 'MATERIAL_DELAY', deltaMinutes: '1080' });
    expect(Number((await db.rows<{ n: number }>('SELECT COUNT(*) AS n FROM operational_disruption'))[0].n)).toBe(0);
  });

  it('on a fresh install there are no similar past decisions', async () => {
    first = await record('POL-3001', 1_080);
    expect(await findSimilarDecisions(db.execute, first)).toEqual([]);
    const similar = await call('find-similar-decisions', agent.findSimilar, { disruption: 'POL-3001' });
    expect(similar.total).toBe(0);
  }, 120_000);

  it('answers "POL-3001 is 18 hours late, which orders are affected and what are our options?" from figures with evidence', async () => {
    const brief = await call('get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' });
    expect(JSON.stringify({ items: brief.items, quoted: brief.quoted }).length).toBeLessThanOrEqual(BRIEF_BUDGET);
    const text = JSON.stringify(brief.items);
    expect(text).toContain('MO-1002');
    expect(text).toContain('Option A · Keep the sequence');
    expect(text).toContain('Option B · Earliest due date first (recommended)');
    expect(brief.figures.length).toBeGreaterThan(0);
    expectEvidence(brief);
    expect(brief.figures.some((f) => f.ref.table === 'schedule_kpi' && f.calculation_run_id)).toBe(true);

    const orders = await call('find-affected-orders', agent.findAffectedOrders, { disruption: 'POL-3001', limit: 20 });
    expect(orders.items.map((o) => (o as { order: string }).order)).toContain('MO-1002');
    expectEvidence(orders);
    expect(orders.figures.some((f) => f.figure === 'shortage_qty' || f.figure === 'short_qty' || f.ref.column === 'violation_qty')).toBe(true);

    const comparison = await call('get-scenario-comparison', agent.getScenarioComparison, { disruption: 'POL-3001' });
    expectEvidence(comparison);
    expect(comparison.summary).toMatch(/Option B · Earliest due date first/);
  });

  it('turns "the second assembly machine" into a code, and tests the what-if with the validator', async () => {
    const order = await call('get-order-context', agent.getOrderContext, { order: 'MO-1001' });
    expect((order.items[0] as { machinesAtItsWorkCenters: string[] }).machinesAtItsWorkCenters).toContain('ASM-02 (Assembly cell 2, WC-ASM)');
    expectEvidence(order);

    const unknown = await call('test-what-if', testWhatIf, { disruption: 'POL-3001', changes: 'move MO-1001 to the second assembly machine' });
    expect(unknown.summary).toMatch(/could not read/);

    const tried = await call('test-what-if', testWhatIf, { disruption: 'POL-3001', changes: 'move MO-1001 to ASM-02' });
    expect(tried.summary).toMatch(/^The validator finds .* (feasible|infeasible)/);
    expect(tried.summary).toMatch(/1 of 20 what-ifs used/);
    expectEvidence(tried);
    const made = await db.rows<Record<string, unknown>>("SELECT strategy, trigger_type, created_by FROM schedule_scenario WHERE strategy = 'MANUAL'");
    expect(made).toEqual([{ strategy: 'MANUAL', trigger_type: 'AGENT', created_by: 'planner-1' }]);
  }, 120_000);

  it('saves a summary that the next brief carries as notes, and logs every call as a step from the context account', async () => {
    const saved = await call('save-investigation-summary', agent.saveSummary, { disruption: 'POL-3001', summary: '`POL-3001 18 hours late; B recommended, no late orders.`' });
    expect(saved.summary).toMatch(/[Ss]aved/);
    const brief = await call('get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' });
    expect(brief.quoted?.some((q) => q.source.startsWith('Agent notes') && q.text.includes('B recommended'))).toBe(true);
    // The backticks the model wrapped it in are dropped.
    expect(brief.quoted?.find((q) => q.source.startsWith('Agent notes'))?.text).toBe('POL-3001 18 hours late; B recommended, no late orders.');

    const logged = await steps();
    expect(logged.map((s) => s.action_key)).toEqual([
      'get-disruption-brief',
      'propose-disruption',
      'find-similar-decisions',
      'get-disruption-brief',
      'find-affected-orders',
      'get-scenario-comparison',
      'get-order-context',
      'test-what-if',
      'test-what-if',
      'save-investigation-summary',
      'get-disruption-brief',
    ]);
    expect(new Set(logged.map((s) => s.account_id))).toEqual(new Set(['planner-1']));
    expect(logged.filter((s) => s.step_status === 'REJECTED').map((s) => s.action_key)).toEqual(['get-disruption-brief', 'test-what-if']);
    expect(logged.filter((s) => s.action_key !== 'get-order-context' && s.action_key !== 'propose-disruption' && s.step_status === 'OK').every((s) => s.disruption_id === first)).toBe(true);
  });

  it('task 8: a summary with a number no action returned is saved, marked on screen and named in the next brief; the steps match the calls', async () => {
    // The what-if's validator message (MO-1014 finishes 2,235 minutes late) is in the numbers logged for its step.
    const [whatIf] = await db.rows<{ numbers_json: string }>("SELECT numbers_json FROM system_agent_step WHERE action_key = 'test-what-if' AND step_status = 'OK'");
    expect(JSON.parse(whatIf.numbers_json)).toEqual(expect.arrayContaining(['2235', '4780']));

    const saved = await call('save-investigation-summary', agent.saveSummary, {
      disruption: 'POL-3001',
      summary: 'MO-1002 is short 7 of HSG-200 (18 hours late delivery). Option A leaves it 120 minutes late; my own estimate was 999.\nMoving MO-1001 to ASM-02 gives 4,780 minutes of lateness.',
    });
    expect(saved.summary).toMatch(/1 number is not among what Qorren's actions returned: 999/);

    const activity = await readAgentActivity(db.execute, first);
    expect(activity.summary).toMatchObject({ unchecked: ['999'], checked: 4, savedBy: 'planner-1' });
    expect(activity.summary!.segments.filter((x) => x.unchecked).map((x) => x.text)).toEqual(['999']);
    expect(activity.summary!.segments.map((x) => x.text).join('')).toContain('my own estimate was 999.');
    // Where each number came from: the step and, for a figure, which one; 999 from none.
    expect(activity.summary!.sources.map((x) => [x.number, x.source?.actionKey ?? null, x.source?.via ?? null, x.source?.figure?.name ?? null, x.source?.figure?.about ?? null])).toEqual([
      ['7', 'get-disruption-brief', 'FIGURE', 'short_qty', 'MO-1002'],
      // "18 hours": the brief's one-line answer says 1,080 minutes.
      ['18', 'get-disruption-brief', 'SUMMARY', null, null],
      ['120', 'get-disruption-brief', 'FIGURE', 'TOTAL_LATENESS', 'Option A · Keep the sequence'],
      ['999', null, null, null, null],
      ['4,780', 'test-what-if', 'FIGURE', 'TOTAL_LATENESS', 'What-if 1 · MO-1001 op 10 (ASM) on ASM-02'],
    ]);
    expect(activity.summary!.sourcesLeftOut).toBe(0);
    // Every source is a step the number check counted, so the checked numbers and the traced ones agree.
    expect(activity.summary!.sources.filter((x) => x.source !== null)).toHaveLength(activity.summary!.checked);
    const onDisruption = (await steps()).filter((x) => x.disruption_id === first).map((x) => x.action_key).reverse();
    expect(activity.steps.map((x) => x.actionKey)).toEqual(onDisruption);
    expect(activity.steps[0]).toMatchObject({ actionKey: 'save-investigation-summary', status: 'OK', accountId: 'planner-1' });
    expect(activity.steps.every((x) => !(x.input ?? '').includes(first))).toBe(true);

    const brief = await call('get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' });
    expect(JSON.stringify(brief.items)).toContain('do not repeat without checking: 999');
    // A corrected summary checks clean, and the step's own reply does not make 999 allowed.
    const fixed = await call('save-investigation-summary', agent.saveSummary, { disruption: 'POL-3001', summary: 'Option A leaves MO-1002 120 minutes late, not 999.' });
    expect(fixed.summary).toMatch(/999/);
    const fixedOk = await call('save-investigation-summary', agent.saveSummary, { disruption: 'POL-3001', summary: 'Option A leaves MO-1002 120 minutes late; B leaves none late.' });
    expect(fixedOk.summary).toMatch(/All 1 number in it match/);
    expect((await readAgentActivity(db.execute, first)).summary).toMatchObject({ unchecked: [], checked: 1 });
  });

  it('related work: the links Qorren keeps, with a plain message while the graph is not set up', async () => {
    const before = await readRelatedWork(db.execute, atl, async () => ({ data: null }), first, { cloudId: null, queryKey: null });
    expect(before).toMatchObject({ source: 'STORED', items: [], message: expect.stringContaining('no Jira issue yet') });
  });

  it('after deciding the first delay, a second delay from the same supplier lists it first, with strategy, rationale and action status', async () => {
    const d = (await getDisruption(db.execute, first, now))!;
    const b = d.recommendation!.scenarioId;
    const a = d.scenarios.find((s) => s.name === 'Option A · Keep the sequence')!.scenarioId;
    const decided = await decide(db.execute, { disruptionId: first, scenarioId: a, verdict: 'APPROVE', rationale: 'Keep ASM-01 as planned; the customer accepts MO-1002 two hours late.' }, 'planner-1', now);
    expect(decided).toMatchObject({ ok: true });
    decisionId = (decided as { id: string }).id;
    expect(b).not.toBe(a);
    expect((await runJiraSetup(atl, store, { projectKey: 'QRN', projectName: 'Qorren' }, 'admin-1', now)).ok).toBe(true);
    const proposals = (await getActionProposals(db.execute, store, decisionId))!;
    const confirmed = await confirmActions(db.execute, atl, store, { decisionId, actions: proposals.actions.map((x) => ({ key: x.key, ownerId: null, dueDate: null })) }, 'planner-1', now, () => 0);
    expect(confirmed.ok).toBe(true);

    second = await record('POL-3002', 600);
    const similar = await findSimilarDecisions(db.execute, second);
    expect(similar[0]).toMatchObject({
      disruptionId: first,
      score: 2,
      match: 'Same supplier (SUP-CAST)',
      strategy: 'KEEP_SEQUENCE',
      decision: { status: 'MODIFIED', rationale: 'Keep ASM-01 as planned; the customer accepts MO-1002 two hours late.' },
    });
    expect(similar[0].decision.actions.length).toBe(proposals.actions.length);
    expect(similar[0].openActions).toBe(proposals.actions.length);
    expect(similar[0].kpis.find((k) => k.name === 'LATE_ORDERS')?.kpiId).toBeTruthy();

    const answer = await call('find-similar-decisions', agent.findSimilar, { disruption: 'POL-3002' });
    expect(answer.total).toBe(1);
    expect(JSON.stringify(answer.items)).toContain('Same supplier (SUP-CAST)');
    expect(answer.summary).toBe('1 similar past decision, closest first: same supplier (SUP-CAST) for the first.');
    expectEvidence(answer);
  }, 180_000);

  it('related work after the actions were created: the disruption and action issues, then what the graph adds', async () => {
    const stored = await readRelatedWork(db.execute, atl, async () => ({ data: null }), first, { cloudId: null, queryKey: null });
    expect(stored.source).toBe('STORED');
    expect(stored.items.map((i) => i.via)).toEqual(['Qorren disruption issue', ...Array(stored.items.length - 1).fill('Qorren action issue')]);
    const cloudId = '0f3c4a8e-1b2c-4d5e-8f90-123456789abc';
    const graph = async () => ({
      data: { customQuery: { edges: [{ node: { columns: [{ value: { __typename: 'CypherQueryResultNode', id: 'ari:cloud:confluence:c:page/777', data: { __typename: 'ConfluencePage', title: 'Supplier SUP-CAST', webUrl: null } } }] } }] } },
    });
    const withGraph = await readRelatedWork(db.execute, atl, graph, first, { cloudId, queryKey: 'qk' });
    expect(withGraph.source).toBe('GRAPH');
    expect(withGraph.items.at(-1)).toMatchObject({ kind: 'PAGE', id: '777', title: 'Supplier SUP-CAST' });
    expect(withGraph.items.filter((i) => i.id === '777')).toHaveLength(1);
  });

  it('refuses what-ifs on a decided disruption and tells the agent what to do instead', async () => {
    const out = await call('test-what-if', testWhatIf, { disruption: first, changes: 'move MO-1001 to ASM-02' });
    expect(out.summary).toMatch(/already approved/);
  });
});
