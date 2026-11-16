// Where each number in the agent's saved summary came from (src/rovo/trace.ts): the step, and the
// figure when the number was one, picked by value, then by the words around it, then the newest step.

import { describe, expect, it } from 'vitest';
import { figureScore, nearWords, sameWord, SOURCES_MAX, traceNumbers, type EvidenceStep } from '../src/rovo/trace';
import { figure } from '../src/rovo/respond';
import { figureLabel } from '../src/shared/format';
import { checkNumbers } from '../src/rovo/numbers';
import { allowedFromRows, evidenceStep } from '../src/rovo/steps';

const B = 'Option B · Earliest due date first';
const C = 'Option C · Highest priority first';
const A = 'Option A · Keep the sequence';
const ORIGINAL = 'Original plan';

const kpis = (about: string, run: string, late: number, lateness: number, breach: number, moved: number, rank: number | null) => [
  figure('LATE_ORDERS', late, 'COUNT', 'schedule_kpi', `k-${run}-1`, 'kpi_value', run, about),
  figure('TOTAL_LATENESS', lateness, 'MINUTES', 'schedule_kpi', `k-${run}-2`, 'kpi_value', run, about),
  figure('SAFETY_BREACH_QTY', breach, 'QUANTITY', 'schedule_kpi', `k-${run}-3`, 'kpi_value', run, about),
  figure('OPS_MOVED', moved, 'COUNT', 'schedule_kpi', `k-${run}-4`, 'kpi_value', run, about),
  ...(rank === null ? [] : [figure('rank', rank, 'RANK', 'schedule_scenario', `s-${run}`, 'rank', run, about)]),
];

/** The brief the agent read for POL-3001 on the sample plant, as its step logs it. */
const brief = (stepId: string, createdAt: string): EvidenceStep => ({
  stepId,
  actionKey: 'get-disruption-brief',
  createdAt,
  figures: [
    figure('priority', 1, 'RANK', 'core_production_order', 'mo-1002', 'priority', null, 'MO-1002'),
    figure('short_qty', '7.0000', 'QUANTITY', 'schedule_constraint_violation', 'v-1', 'violation_qty', '5c19bb90-0000', 'MO-1002'),
    ...kpis(ORIGINAL, '5c19bb90-0000', 0, 0, 5, 0, null),
    figure('error_count', 1, 'COUNT', 'schedule_constraint_violation', 's-orig', 'severity', '5c19bb90-0000', ORIGINAL),
    ...kpis(B, '367b9f90-0000', 0, 0, 0, 8, 1),
    ...kpis(C, '343b3026-0000', 0, 0, 0, 8, 2),
    ...kpis(A, '2513d6c9-0000', 1, 120, 2, 1, 3),
  ],
  numbers: ['1080', '1', '7', '5', '0', '8', '2', '3', '120', '10'],
  resultSummary: 'Brief for POL-3001 (HSG-200) 1,080 minutes late: 1 affected order, 10 feasible options, recommended B · Earliest due date first.',
  inputSummary: null,
});

/** The summary on the demo site that showed "Every number checked (15)". */
const SUMMARY =
  'POL-3001 (HSG-200) is 1,080 minutes late, leaving MO-1002 (priority 1) short 7 EA at its start on 2026-12-08 14:00 (schedule_constraint_violation, run 5c19bb90...). ' +
  'The disrupted plan is infeasible with 1 error and a safety stock breach of 5 (schedule_kpi, run 5c19bb90...). ' +
  'Option B (Earliest due date first) is recommended and ranked 1st: it is feasible with 0 late orders, 0 minutes lateness, and 0 safety stock breach, moving 8 operations (schedule_kpi, run 367b9f90...). ' +
  'Option C ranks 2nd with identical KPIs to B (schedule_kpi, run 343b3026...). ' +
  'Option A (Keep the sequence) ranks 3rd: feasible but results in 1 late order (120 minutes lateness) and a safety stock breach of 2 (schedule_kpi, run 2513d6c9...).';

const described = (s: ReturnType<typeof traceNumbers>['sources'][number]) =>
  s.source === null ? 'none' : s.source.figure ? `${s.source.figure.name} ${s.source.figure.value} ${s.source.figure.about}` : `${s.source.via} ${s.source.actionKey}`;

describe('traceNumbers', () => {
  it("traces the demo site's 15 numbers to the brief's figures, telling a priority, a rank and a count apart", () => {
    const { sources, leftOut } = traceNumbers(SUMMARY, [brief('s-new', '2026-11-16 07:43:00')]);
    expect(leftOut).toBe(0);
    expect(sources.map((s) => [s.number, described(s)])).toEqual([
      ['1,080', 'SUMMARY get-disruption-brief'],
      ['1', 'priority 1 MO-1002'],
      ['7', 'short_qty 7 MO-1002'],
      ['1', `error_count 1 ${ORIGINAL}`],
      ['5', `SAFETY_BREACH_QTY 5 ${ORIGINAL}`],
      ['1', `rank 1 ${B}`],
      ['0', `LATE_ORDERS 0 ${B}`],
      ['0', `TOTAL_LATENESS 0 ${B}`],
      ['0', `SAFETY_BREACH_QTY 0 ${B}`],
      ['8', `OPS_MOVED 8 ${B}`],
      ['2', `rank 2 ${C}`],
      ['3', `rank 3 ${A}`],
      ['1', `LATE_ORDERS 1 ${A}`],
      ['120', `TOTAL_LATENESS 120 ${A}`],
      ['2', `SAFETY_BREACH_QTY 2 ${A}`],
    ]);
    expect(sources[0].source).toMatchObject({ stepId: 's-new', createdAt: '2026-11-16 07:43:00', via: 'SUMMARY', figure: null });
    expect(sources[13].source?.figure).toEqual({ name: 'TOTAL_LATENESS', value: '120', unit: 'MINUTES', about: A, table: 'schedule_kpi', runId: '2513d6c9-0000' });
  });

  it('shows the words around each number, cut with an ellipsis, on one line', () => {
    const { sources } = traceNumbers('First line.\nMO-1002 (priority 1) is short 7 EA at its start on the first day of the run.', [brief('s', '2026-11-16 07:43:00')]);
    expect(sources[0]).toMatchObject({ before: 'First line. MO-1002 (priority ', number: '1', after: ') is short 7 EA at its s…' });
    expect(sources[1]).toMatchObject({ before: '…line. MO-1002 (priority 1) is short ', number: '7', after: ' EA at its start on the…' });
  });

  it('takes the newest step when two give the same figure, and a figure over a step that only mentions the number', () => {
    const mention: EvidenceStep = { stepId: 's-mention', actionKey: 'get-scenario-comparison', createdAt: '2026-11-16 07:50:00', figures: [], numbers: ['120'], resultSummary: '8 options.', inputSummary: null };
    const { sources } = traceNumbers('A leaves MO-1002 120 minutes late.', [mention, brief('s-new', '2026-11-16 07:43:00'), brief('s-old', '2026-11-16 07:04:00')]);
    expect(sources[0].source).toMatchObject({ stepId: 's-new', via: 'FIGURE' });
  });

  it("falls back to a step's one-line answer, then its full answer, then its input, newest step first", () => {
    const steps: EvidenceStep[] = [
      { stepId: 's3', actionKey: 'find-affected-orders', createdAt: '2026-11-16 07:03:00', figures: [], numbers: ['42'], resultSummary: '3 affected orders.', inputSummary: 'limit=20' },
      { stepId: 's2', actionKey: 'get-disruption-brief', createdAt: '2026-11-16 07:02:00', figures: [], numbers: [], resultSummary: 'Brief: 42 operations.', inputSummary: null },
    ];
    const { sources } = traceNumbers('3 orders, 42 operations, limit 20, and 999.', steps);
    expect(sources.map((s) => (s.source ? `${s.source.via} ${s.source.stepId}` : 'none'))).toEqual(['SUMMARY s3', 'ANSWER s3', 'INPUT s3', 'none']);
  });

  it('matches hours and days to minutes and a rounding to its decimal, like the number check', () => {
    const steps = [brief('s', '2026-11-16 07:43:00')];
    steps[0].figures.push(figure('ON_TIME_RATE', '96.6667', 'PERCENT', 'schedule_kpi', 'k', 'kpi_value', 'r', A));
    const { sources } = traceNumbers('A is 2 hours late overall, with 96.7% on time.', steps);
    expect(sources.map(described)).toEqual([`TOTAL_LATENESS 120 ${A}`, `ON_TIME_RATE 96.6667 ${A}`]);
  });

  it('finds a step for exactly the numbers the number check accepts, reading the same logged rows', () => {
    const b = brief('s-1', '2026-11-16 07:43:00');
    const rows = [
      { agent_step_id: 's-1', action_key: b.actionKey, created_at: b.createdAt, figures_json: JSON.stringify(b.figures), numbers_json: JSON.stringify(b.numbers), result_summary: b.resultSummary, input_summary: null },
      { agent_step_id: 's-2', action_key: 'test-what-if', created_at: '2026-11-16 07:44:00', figures_json: '[{"figure":"OLD","value":4780}]', numbers_json: 'not json', result_summary: 'What-if 1 feasible.', input_summary: 'limit=12' },
    ];
    const text = `${SUMMARY} Also 4,780 minutes, 12 rows, 18 hours, 0.75 days, 96.7%, 999 and 3,333.`;
    const checked = checkNumbers(text, allowedFromRows(rows));
    const { sources } = traceNumbers(text, rows.map(evidenceStep));
    expect(sources.filter((x) => x.source === null).map((x) => x.number)).toEqual(['96.7', '999', '3,333']);
    expect(checked.unchecked).toEqual(['96.7', '999', '3,333']);
    expect(sources.filter((x) => x.source !== null)).toHaveLength(checked.checked);
    expect(sources.find((x) => x.number === '4,780')?.source).toMatchObject({ stepId: 's-2', via: 'FIGURE', figure: { name: 'OLD', value: '4780', table: '', runId: null, about: null } });
  });

  it(`lists at most ${SOURCES_MAX} numbers and counts the rest`, () => {
    const text = Array.from({ length: SOURCES_MAX + 5 }, (_, i) => `${i} units`).join(', ');
    const { sources, leftOut } = traceNumbers(text, []);
    expect(sources).toHaveLength(SOURCES_MAX);
    expect(leftOut).toBe(5);
    expect(sources.every((s) => s.source === null)).toBe(true);
  });
});

describe('the words that pick a figure', () => {
  it("reads the number's clause, not the next clause, and its whole sentence", () => {
    const text = 'Option B (Earliest due date first) is feasible with 0 late orders, 0 minutes lateness, and 0 safety stock breach. A is late.';
    const second = text.indexOf('0 minutes');
    expect(nearWords(text, { start: second, end: second + 1 })).toEqual({
      clause: ['minutes', 'lateness'],
      sentence: ['earliest', 'due', 'date', 'first', 'feasible', 'late', 'orders', 'minutes', 'lateness', 'safety', 'stock', 'breach'],
    });
    const thousands = 'POL-3001 is 1,080 minutes late, so MO-1002 is short.';
    expect(nearWords(thousands, { start: 12, end: 17 }).clause).toEqual(['pol', 'minutes', 'late']);
  });

  it('scores a figure by its name in the clause, then by what it is about in the sentence', () => {
    const lateness = figure('TOTAL_LATENESS', 120, 'MINUTES', 'schedule_kpi', 'k', 'kpi_value', 'r', A);
    expect(figureScore(lateness, { clause: ['minutes', 'lateness'], sentence: ['keep', 'sequence'] })).toEqual([2, 2]);
    expect(figureScore(lateness, { clause: ['safety', 'stock', 'breach'], sentence: [] })).toEqual([0, 0]);
  });

  it('takes a word give or take a short ending as the same word', () => {
    expect([sameWord('rank', 'ranked'), sameWord('minutes', 'minute'), sameWord('breach', 'breaches'), sameWord('late', 'lateness'), sameWord('order', 'ore')]).toEqual([true, true, true, false, false]);
  });

  it('labels figure names in words', () => {
    expect(['LATE_ORDERS', 'short_qty', 'rank', 'error_count', 'delay_minutes', 'X'].map(figureLabel)).toEqual(['Late orders', 'Short', 'Rank', 'Errors', 'Delay minutes', 'X']);
  });
});
