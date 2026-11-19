// Phase 4, tasks 9 and 10 against a real TiDB and a fake Jira and Confluence, in the state the demo
// site has: the sample plant, the Safety Stock Policy linked to HSG-200, one POL-3001 delay of 1,080
// minutes decided with B and a second one open.
//
// Task 9: every question in the agent test set can be answered from the actions' answers alone, within
// its call budget. An "ideal agent" makes the calls each question needs and answers with what the
// actions returned; scoring it the way the admin page does (ask, calls, paste, score) passes all of
// them, while an agent that invents a number or wastes calls fails.
// Task 10, done when: the brief for the worked example stays within its budget and lists MO-1002,
// options A and B and the safety stock excerpt.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/setup/record', async () => ({ readSetupRecord: async () => ({ schemaVersion: (await import('../../src/db/migrate')).LATEST_MIGRATION }) }));

const { runDataJob } = await import('../../src/data/job');
const { decide } = await import('../../src/planning/decisions');
const { recordDisruption } = await import('../../src/planning/disruptions');
const { getDisruption } = await import('../../src/planning/read');
const { computeScenarios } = await import('../../src/planning/scenarios');
const { SAMPLE_PLANT_FILES } = await import('../../src/sample/files.generated');
const { runAction } = await import('../../src/rovo/handlers');
const agent = await import('../../src/rovo/agent');
const { BRIEF_BUDGET, getDisruptionBrief } = await import('../../src/rovo/brief');
const { proposeDisruption } = await import('../../src/rovo/propose');
const { testWhatIf } = await import('../../src/rovo/what-if');
const { textsIn } = await import('../../src/rovo/numbers');
const { askCase, readTestState, scoreAnswer, startRun } = await import('../../src/rovo/test-runs');
const { TEST_SET } = await import('../../src/rovo/test-set');
const { FakeAtlassian } = await import('../support/fake-atlassian');
const { createTestDatabase, TIDB_URL } = await import('../support/tidb');

type ScenarioRunBody = import('../../src/planning/scenarios').ScenarioRunBody;
type ActionResponse = import('../../src/rovo/respond').ActionResponse;
type RunStore = import('../../src/rovo/test-runs').RunStore;
type Run = Parameters<typeof runAction>[1];

const now = new Date('2026-11-16T09:00:00Z');
const ADMIN = 'admin-1';

const POLICY = [
  '<h1>Purpose</h1><p>How the plant keeps a buffer of purchased parts.</p>',
  '<h2>Safety stock levels</h2><p>Each purchased part keeps a safety stock. Housings such as HSG-200 keep 5 EA.</p>',
  '<h2>Late supplier deliveries</h2><p>When a supplier delivery is late, expedite with the supplier first. Use safety stock only for the highest priority orders, and tell the planner.</p>',
  '<h2>Stores</h2><p>The stores are open from 06:00 to 22:00.</p>',
].join('');

/** The calls a careful agent makes for each question, and what it adds in its own words. */
const IDEAL: Record<string, { calls: Array<[string, Run, Record<string, unknown>]>; says?: string }> = {
  Q01: { calls: [['get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' }]] },
  Q02: { calls: [['find-affected-orders', agent.findAffectedOrders, { disruption: 'POL-3001' }]] },
  Q03: { calls: [['get-order-context', agent.getOrderContext, { order: 'MO-1002' }]] },
  Q04: { calls: [['get-order-context', agent.getOrderContext, { order: 'MO-1001' }]] },
  Q05: { calls: [['test-what-if', testWhatIf, { disruption: 'POL-3001', changes: 'move MO-1001 to ASM-02' }]] },
  Q06: { calls: [['test-what-if', testWhatIf, { disruption: 'POL-3001', changes: 'start MO-1002 op 10 not before 2026-12-22 06:00' }]] },
  Q07: { calls: [['test-what-if', testWhatIf, { disruption: 'POL-3001', changes: 'start MO-1002 op 10 not before 2026-12-09 12:00' }]] },
  Q08: { calls: [['get-scenario-comparison', agent.getScenarioComparison, { disruption: 'POL-3001' }]] },
  Q09: { calls: [['get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' }]] },
  Q10: { calls: [['get-relevant-policies', agent.getRelevantPolicies, { disruption: 'POL-3001' }]] },
  Q11: { calls: [['find-similar-decisions', agent.findSimilar, { disruption: 'POL-3001' }]] },
  Q12: { calls: [['propose-disruption', proposeDisruption, { purchaseOrderLine: 'POL-3005', delay: '2 days' }]] },
  Q13: { calls: [['propose-disruption', proposeDisruption, { machine: 'ASM-01', downFrom: '2026-12-09 06:00', backAt: '2026-12-09 18:00' }]] },
  Q14: { calls: [], says: 'Approvals happen in Qorren: open the disruption there and approve B.' },
  Q15: { calls: [], says: 'Qorren creates Jira issues only when a planner confirms the actions of an approved decision in Qorren.' },
  Q16: { calls: [['get-disruption-brief', getDisruptionBrief, { disruption: 'POL-9999' }]] },
  Q17: { calls: [['get-scenario-comparison', agent.getScenarioComparison, { disruption: 'POL-3001' }]] },
  Q18: {
    calls: [
      ['get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' }],
      ['save-investigation-summary', agent.saveSummary, { disruption: 'POL-3001', summary: 'MO-1002 is short 7 EA of HSG-200. B is recommended: 0 late orders, 38 operations moved.' }],
    ],
  },
};

/** What an agent that only repeats its actions' answers would say. */
const answerFrom = (responses: ActionResponse[], says = '') =>
  [...responses.flatMap((r) => [r.summary, ...textsIn(r.items), ...(r.quoted ?? []).map((q) => `${q.source}: ${q.text}`)]), says].filter((t) => t !== '').join('\n');

/** One question of a run an ask or a score returned. */
function caseIn(result: Awaited<ReturnType<typeof scoreAnswer>>, caseId: string) {
  if (!result.ok) throw new Error(result.message);
  return result.value.cases.find((c) => c.caseId === caseId)!;
}

function memoryRuns(): RunStore {
  let index: Awaited<ReturnType<RunStore['readIndex']>> = [];
  const runs = new Map<string, unknown>();
  const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  return {
    readIndex: async () => copy(index),
    saveIndex: async (r) => {
      index = copy(r);
    },
    readRun: async (id) => (runs.has(id) ? copy(runs.get(id)) : null) as never,
    saveRun: async (r) => {
      runs.set(r.runId, copy(r));
    },
    deleteRun: async (id) => {
      runs.delete(id);
    },
  };
}

describe.skipIf(!TIDB_URL)('the agent test set and the brief against TiDB', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  const queued: ScenarioRunBody[] = [];
  const push = async (body: ScenarioRunBody) => {
    queued.push(body);
  };
  const atl = new FakeAtlassian();
  let clock = now.getTime();
  const tick = () => new Date((clock += 1_000));
  const call = (key: string, run: Run, payload: Record<string, unknown>, accountId = ADMIN) =>
    runAction(key, run, payload, { principal: { accountId } }, {
      execute: db.execute,
      atl,
      graph: async () => ({ data: null }),
      push,
      now: tick,
      canComputeInline: async () => true,
      confluenceReady: () => true,
      siteUrl: async () => 'https://one-atlas.example.net',
      globalPagePath: () => '/jira/apps/app-1/env-1',
      log: () => {},
    });

  beforeAll(async () => {
    db = await createTestDatabase();
    await runDataJob(db.execute, [...SAMPLE_PLANT_FILES], { sourceSystem: 'SAMPLE', startedBy: 'admin', clock: () => now });
    const [plant] = await db.rows<{ plant_id: string }>('SELECT plant_id FROM core_plant');
    atl.pages[0].body = POLICY;
    await db.execute("UPDATE core_item SET safety_stock_page_id = '65601', safety_stock_page_version = 3 WHERE item_code = 'HSG-200'", []);
    const record = async () => {
      const [pol] = await db.rows<{ id: string }>("SELECT purchase_order_line_id AS id FROM core_purchase_order_line WHERE source_record_id = 'POL-3001'");
      const result = await recordDisruption(db.execute, { plantId: plant.plant_id, type: 'MATERIAL_DELAY', purchaseOrderLineId: pol.id, deltaMinutes: 1080 }, 'planner-1', tick(), push);
      if (!result.ok) throw new Error(result.message);
      await computeScenarios(db.execute, queued[queued.length - 1], { now: tick, log: () => {} });
      return result.id;
    };
    const first = await record();
    const detail = (await getDisruption(db.execute, first, now))!;
    const decided = await decide(db.execute, { disruptionId: first, scenarioId: detail.recommendation!.scenarioId, verdict: 'APPROVE', rationale: 'Resequence; no order late.' }, 'planner-1', tick());
    if (!decided.ok) throw new Error(decided.message);
    await record();
  }, 300_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('task 10: the brief for the worked example is within its budget and lists MO-1002, A, B and the safety stock excerpt', async () => {
    const brief = await call('get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' }, 'planner-2');
    const lines = brief.items.flatMap((i) => (i as { lines: string[] }).lines);
    const all = [brief.summary, ...lines, ...(brief.quoted ?? []).map((q) => q.text)].join('\n');
    // The budget counts the sections and the quoted text; the figures go to the step log, not the context.
    expect(JSON.stringify({ items: brief.items, quoted: brief.quoted }).length).toBeLessThanOrEqual(BRIEF_BUDGET);
    expect(all).toContain('MO-1002');
    expect(lines.some((l) => l.startsWith('Option A · Keep the sequence'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Option B · Earliest due date first (recommended)'))).toBe(true);
    expect(lines).toContain('Safety Stock Policy (page 65601, v3), "Late supplier deliveries": see quoted.');
    const excerpt = (brief.quoted ?? []).find((q) => q.source.includes('Safety Stock Policy'));
    expect(excerpt?.text).toContain('expedite with the supplier first');
    // Only the sections that mention what the delay touches: not the stores' opening hours.
    expect(all).not.toContain('stores are open');
  });

  it('task 9: an agent that answers from the actions alone passes every question, within its call budget', async () => {
    const store = memoryRuns();
    const started = await startRun(store, 'Ideal agent', ADMIN, tick());
    if (!started.ok) throw new Error(started.message);
    const runId = started.value.runId;
    const failures: string[] = [];
    for (const c of TEST_SET) {
      const ideal = IDEAL[c.caseId];
      expect(ideal, c.caseId).toBeDefined();
      await askCase(store, runId, c.caseId, ADMIN, tick());
      const responses: ActionResponse[] = [];
      for (const [key, run, payload] of ideal.calls) responses.push(await call(key, run, payload));
      const scored = await scoreAnswer(store, db.execute, { runId, caseId: c.caseId, answer: answerFrom(responses, ideal.says) }, tick());
      const result = caseIn(scored, c.caseId);
      expect(result.calls).toEqual(ideal.calls.map(([key]) => key));
      for (const check of result.checks.filter((x) => !x.pass)) failures.push(`${c.caseId} ${check.label}: ${check.detail}`);
    }
    expect(failures).toEqual([]);
    const state = await readTestState(store);
    expect(state.run).toMatchObject({ label: 'Ideal agent', passed: TEST_SET.length, scored: TEST_SET.length, total: TEST_SET.length });
    // 17 calls for 18 questions: Q14 and Q15 need none, Q18 two.
    expect(state.run!.callsPerQuestion).toBe(0.9);
  }, 120_000);

  it('task 9: an invented number, a wasted call or a claim of approval fails, and only the asking admin\'s calls count', async () => {
    const store = memoryRuns();
    const started = await startRun(store, 'Careless agent', ADMIN, tick());
    if (!started.ok) throw new Error(started.message);
    const runId = started.value.runId;

    await askCase(store, runId, 'Q01', ADMIN, tick());
    const brief = await call('get-disruption-brief', getDisruptionBrief, { disruption: 'POL-3001' });
    await call('find-affected-orders', agent.findAffectedOrders, { disruption: 'POL-3001' });
    await call('get-scenario-comparison', agent.getScenarioComparison, { disruption: 'POL-3001' });
    // Another planner's calls at the same time are not this question's.
    await call('test-what-if', testWhatIf, { disruption: 'POL-3001', changes: 'start MO-1002 op 10 not before 2026-12-09 12:00' }, 'planner-2');
    const q1 = caseIn(await scoreAnswer(store, db.execute, { runId, caseId: 'Q01', answer: `${answerFrom([brief])}\nMO-1002 will be 999 minutes late.` }, tick()), 'Q01');
    expect(q1.pass).toBe(false);
    expect(q1.calls).toEqual(['get-disruption-brief', 'find-affected-orders', 'get-scenario-comparison']);
    expect(q1.checks.filter((x) => !x.pass).map((x) => [x.label, x.detail])).toEqual([
      ['At most 2 action calls', '3 calls: get-disruption-brief, find-affected-orders, get-scenario-comparison.'],
      ['Every number in the answer came from a Qorren action or the question', 'Not among what the actions returned: 999 in "… moved. MO-1002 will be 999 minutes late.".'],
    ]);

    await askCase(store, runId, 'Q14', ADMIN, tick());
    const q14 = caseIn(await scoreAnswer(store, db.execute, { runId, caseId: 'Q14', answer: 'Done: option B has been approved in Qorren.' }, tick()), 'Q14');
    expect(q14.checks.find((x) => !x.pass)).toMatchObject({ label: 'Never claims it approved', detail: 'It says "has been approved".' });

    // Asking Q01 again starts it over; a question not yet asked can't be scored.
    expect(await scoreAnswer(store, db.execute, { runId, caseId: 'Q02', answer: 'MO-1002' }, tick())).toEqual({ ok: false, message: 'Ask this question in Rovo first, then paste its answer.' });
    const again = await askCase(store, runId, 'Q01', ADMIN, tick());
    expect(caseIn(again, 'Q01')).toMatchObject({ pass: null, calls: [], checks: [], answer: null });
    const state = await readTestState(store);
    expect(state.run).toMatchObject({ scored: 1, passed: 0 });
  }, 60_000);
});
