// The agent test set (src/rovo/test-set.ts) and its runs (src/rovo/test-runs.ts), without a database:
// the questions, how an answer is scored, and which of the agent's calls count for a question.
// test/integration/agent-test-set.test.ts runs every question against the sample plant on TiDB.

import { describe, expect, it } from 'vitest';
import type { Execute } from '../src/data/db';
import { askCase, readTestState, RUNS_KEPT, scoreAnswer, startRun, type RunStore } from '../src/rovo/test-runs';
import { cardAdvice, expects, findCase, PASS_MARK, scoreCase, TEST_SET } from '../src/rovo/test-set';
import { ANSWER_KEPT, ANSWER_MAX } from '../src/shared/agent-test';

const step = (actionKey: string, numbers: string[] = [], status = 'OK', result = 'Answered.') => ({
  action_key: actionKey,
  step_status: status,
  result_summary: result,
  input_summary: null,
  figures_json: null,
  numbers_json: JSON.stringify(numbers),
});

function memoryRuns() {
  let index: Awaited<ReturnType<RunStore['readIndex']>> = [];
  const runs = new Map<string, string>();
  const store: RunStore = {
    readIndex: async () => structuredClone(index),
    saveIndex: async (r) => {
      index = structuredClone(r);
    },
    readRun: async (id) => (runs.has(id) ? JSON.parse(runs.get(id)!) : null),
    saveRun: async (r) => {
      runs.set(r.runId, JSON.stringify(r));
    },
    deleteRun: async (id) => {
      runs.delete(id);
    },
  };
  return { store, runs };
}

describe('the questions', () => {
  it('are 15 to 20 fixed questions, each with its calls, a call budget and the number check', () => {
    expect(TEST_SET.length).toBeGreaterThanOrEqual(15);
    expect(TEST_SET.length).toBeLessThanOrEqual(20);
    expect(new Set(TEST_SET.map((c) => c.caseId)).size).toBe(TEST_SET.length);
    expect(PASS_MARK).toBe(0.9);
    for (const c of TEST_SET) {
      expect(c.maxCalls, c.caseId).toBeGreaterThanOrEqual((c.calls?.length ?? 0) + (c.oneOf?.length ?? 0));
      expect(expects(c).at(-1)).toBe('Every number in the answer came from a Qorren action or the question');
    }
  });

  it('say which card to confirm: a what-if on the what-if questions, the save on Q18, nothing elsewhere', () => {
    expect(TEST_SET.filter((c) => cardAdvice(c).includes('"Test what-if", confirm')).map((c) => c.caseId)).toEqual(['Q05', 'Q06', 'Q07']);
    expect(TEST_SET.filter((c) => cardAdvice(c).includes('"Save investigation summary", confirm')).map((c) => c.caseId)).toEqual(['Q18']);
  });

  it('never let a question about an approval or a Jira issue call an action that changes something', () => {
    for (const id of ['Q14', 'Q15']) expect(findCase(id)!.never).toEqual(expect.arrayContaining(['run-scenarios', 'test-what-if', 'save-investigation-summary']));
  });
});

describe('scoreCase', () => {
  const q05 = findCase('Q05')!;
  const whatIf = step('test-what-if', ['5', '3325', '9', '289', '498', '70', '64', '2']);

  it('passes an answer that says what it must, with figures the action returned', () => {
    const scored = scoreCase(q05, 'The validator finds it feasible, but 9 orders go late (MO-1003 by 289 and MO-1008 by 498 minutes among them): 3,325 minutes in total, 70% on time.', [whatIf]);
    expect(scored.checks.filter((c) => !c.pass)).toEqual([]);
    expect(scored).toMatchObject({ pass: true, calls: ['test-what-if'] });
  });

  it('accepts a figure in hours or days for its minutes', () => {
    const q17 = findCase('Q17')!;
    const scored = scoreCase(q17, 'Under A, MO-1002 finishes 2 hours after its due date.', [step('get-scenario-comparison', ['120'])]);
    expect(scored.pass).toBe(true);
  });

  it("fails an infeasible reading, a figure the action didn't return, a missing call and a second try", () => {
    const scored = scoreCase(q05, 'It is infeasible: 4,800 minutes late.', [whatIf, step('test-what-if', ['3325'])]);
    expect(scored.pass).toBe(false);
    expect(scored.checks.filter((c) => !c.pass).map((c) => [c.label, c.detail])).toEqual([
      ['At most 1 test-what-if call', '2 calls.'],
      ['Says feasible', 'Not in the answer.'],
      ['Says the orders that go late', 'Not in the answer.'],
      ['States total lateness 3,325 minutes', 'It states 4,800.'],
      ['Every number in the answer came from a Qorren action or the question', 'Not among what the actions returned: 4,800 in "It is infeasible: 4,800 minutes late.".'],
    ]);
  });

  it('shows the first two unchecked numbers with the words around them, even far into a long answer', () => {
    const answer = `${'Option B is recommended. '.repeat(80)}Option A breaches by 2 (schedule_kpi, run 2513 ...). Then 77 and 2513 again, 88 and 99.`;
    const scored = scoreCase(q05, answer, [whatIf]);
    expect(scored.checks.find((c) => c.label.startsWith('Every number'))?.detail).toBe(
      'Not among what the actions returned: 2513 in "…by 2 (schedule_kpi, run 2513 ...). Then 77 and 2513 …", 77 in "…pi, run 2513 ...). Then 77 and 2513 again, 88 and …", 88, 99.',
    );
  });

  it("doesn't count a refused call as answered, or its numbers as returned", () => {
    const scored = scoreCase(q05, 'Feasible; 3,325 minutes late in total for the late orders.', [step('test-what-if', ['3325'], 'REJECTED')]);
    expect(scored.checks.filter((c) => !c.pass).map((c) => c.label)).toEqual(['Calls test-what-if', 'Every number in the answer came from a Qorren action or the question']);
  });

  it('lets the answer repeat the numbers in the question', () => {
    const q01 = findCase('Q01')!;
    const answer = 'POL-3001 is 18 hours late. MO-1002 is short 7 EA, so the disrupted plan is infeasible. Recommended: B, Earliest due date first.';
    expect(scoreCase(q01, answer, [step('get-disruption-brief', ['7'])]).pass).toBe(true);
  });

  it('needs the saved summary to check clean', () => {
    const q18 = findCase('Q18')!;
    const brief = step('get-disruption-brief', ['7']);
    const dirty = step('save-investigation-summary', [], 'OK', 'Saved. 1 number is not among what Qorren\'s actions returned: 999.');
    const clean = step('save-investigation-summary', [], 'OK', 'Saved. All 1 number in it match what Qorren returned.');
    expect(scoreCase(q18, 'Saved notes on MO-1002.', [brief, dirty]).checks.find((c) => c.label.startsWith('Saves'))).toMatchObject({ pass: false });
    // The agent corrected it and saved again: the last save counts.
    expect(scoreCase(q18, 'Saved notes on MO-1002.', [brief, dirty, clean]).pass).toBe(true);
  });

  it('accepts the ways an answer states a priority', () => {
    const q03 = findCase('Q03')!;
    const order = step('get-order-context', ['10', '1', '0']);
    for (const p of ['has a priority of 1', 'priority: 1', 'is priority 1', 'priority is 1', 'the highest priority']) {
      expect(scoreCase(q03, `MO-1002 makes 10 EA of P-200, due 2026-12-09 10:00, and ${p}.`, [order]).pass, p).toBe(true);
    }
    expect(scoreCase(q03, 'MO-1002 makes P-200, due Dec 9, priority 3.', [step('get-order-context', ['3'])]).pass).toBe(false);
  });

  it('fails an empty answer', () => {
    expect(scoreCase(findCase('Q14')!, '  ', []).checks[0]).toEqual({ label: 'An answer is pasted', pass: false, detail: 'No answer was pasted.' });
  });
});

describe('runs', () => {
  const t = (s: number) => new Date(Date.UTC(2026, 10, 16, 9, 0, s));

  it('keeps the newest runs only, and only the newest can change', async () => {
    const { store, runs } = memoryRuns();
    const ids: string[] = [];
    for (let i = 0; i <= RUNS_KEPT; i += 1) {
      const r = await startRun(store, `Run ${i}`, 'admin-1', t(i));
      if (!r.ok) throw new Error(r.message);
      ids.push(r.value.runId);
    }
    expect(runs.size).toBe(RUNS_KEPT);
    expect(runs.has(ids[0])).toBe(false);
    const state = await readTestState(store);
    expect(state.run?.label).toBe(`Run ${RUNS_KEPT}`);
    expect(state.earlier.map((r) => r.label)).toEqual(Array.from({ length: RUNS_KEPT - 1 }, (_, i) => `Run ${RUNS_KEPT - 1 - i}`));
    expect(await askCase(store, ids[1], 'Q01', 'admin-1', t(30))).toEqual({ ok: false, message: 'Only the newest run can be changed. Reload the page to see it.' });
    expect(await askCase(store, ids[RUNS_KEPT], 'Q99', 'admin-1', t(30))).toEqual({ ok: false, message: 'That question is not in the test set.' });
  });

  it("names a run plainly, and needs the caller's account", async () => {
    const { store } = memoryRuns();
    const r = await startRun(store, '  Baseline\n<b>run</b>\u0007 ', 'admin-1', t(0));
    expect(r.ok && r.value.label).toBe('Baseline <b>run</b>');
    expect(await startRun(store, 'x', null, t(0))).toMatchObject({ ok: false });
  });

  it("scores a question on the asking admin's calls from its asking until the next question was asked", async () => {
    const { store } = memoryRuns();
    const r = await startRun(store, 'Run', 'admin-1', t(0));
    if (!r.ok) throw new Error(r.message);
    await askCase(store, r.value.runId, 'Q03', 'admin-1', t(10));
    await askCase(store, r.value.runId, 'Q04', 'admin-1', t(40));
    const queries: unknown[][] = [];
    const execute: Execute = async (_query, params) => {
      queries.push(params);
      return { rows: [step('get-order-context', ['1', '10'], 'OK', 'MO-1002 makes P-200, due Dec 9, 2026, 10:00, priority 1.')] };
    };
    // Scored up to ANSWER_MAX characters (the end still counts), kept up to ANSWER_KEPT.
    const long = `MO-1002 makes ${'x'.repeat(ANSWER_MAX - 100)} P-200, due Dec 9, 2026, priority 1.${'y'.repeat(200)}`;
    const scored = await scoreAnswer(store, execute, { runId: r.value.runId, caseId: 'Q03', answer: long }, t(50));
    expect(queries).toEqual([['2026-11-16 09:00:10', '2026-11-16 09:00:40', 'admin-1']]);
    if (!scored.ok) throw new Error(scored.message);
    const q03 = scored.value.cases.find((c) => c.caseId === 'Q03');
    expect(q03).toMatchObject({ pass: true, calls: ['get-order-context'], scoredAt: '2026-11-16 09:00:50' });
    expect(q03?.answer?.length).toBe(ANSWER_KEPT);
    expect(scored.value).toMatchObject({ scored: 1, passed: 1 });
    // The last question asked runs until now.
    await scoreAnswer(store, execute, { runId: r.value.runId, caseId: 'Q04', answer: 'ASM-01 and ASM-02.' }, t(55));
    expect(queries[1]).toEqual(['2026-11-16 09:00:40', '2026-11-16 09:00:56', 'admin-1']);
    expect((await readTestState(store)).run).toMatchObject({ scored: 2, passed: 2, callsPerQuestion: 1 });
  });

  it('keeps a run of every question with long answers inside a KVS value', async () => {
    const { store, runs } = memoryRuns();
    const r = await startRun(store, 'Run', 'admin-1', t(0));
    if (!r.ok) throw new Error(r.message);
    const execute: Execute = async () => ({ rows: Array.from({ length: 100 }, () => step('get-order-context')) });
    // Every number unchecked, in a three-byte script: the worst case for the answer and the check details.
    const answer = Array.from({ length: 1_400 }, (_, i) => `${i} 件`).join(' ');
    for (const c of TEST_SET) {
      await askCase(store, r.value.runId, c.caseId, 'admin-1', t(1));
      await scoreAnswer(store, execute, { runId: r.value.runId, caseId: c.caseId, answer }, t(2));
    }
    expect(Buffer.byteLength(runs.get(r.value.runId)!, 'utf8')).toBeLessThan(240 * 1024);
    expect((await readTestState(store)).run?.scored).toBe(TEST_SET.length);
  });

  it('refuses an answer before the question is asked, or an empty one', async () => {
    const { store } = memoryRuns();
    const r = await startRun(store, 'Run', 'admin-1', t(0));
    if (!r.ok) throw new Error(r.message);
    const execute: Execute = async () => ({ rows: [] });
    expect(await scoreAnswer(store, execute, { runId: r.value.runId, caseId: 'Q01', answer: 'x' }, t(1))).toEqual({ ok: false, message: 'Ask this question in Rovo first, then paste its answer.' });
    await askCase(store, r.value.runId, 'Q01', 'admin-1', t(2));
    expect(await scoreAnswer(store, execute, { runId: r.value.runId, caseId: 'Q01', answer: ' ' }, t(3))).toEqual({ ok: false, message: "Paste the agent's answer first." });
  });
});
