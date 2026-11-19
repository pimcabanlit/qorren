// The agent test set (Phase 4, task 9; architecture.md, Agent test set): fixed questions about the
// sample plant, each with the actions the Qorren planner should call and what its answer must say.
// Pure, so the scoring is unit tested; the run store (test-runs.ts) and the admin page use it.
//
// The questions assume the demo state the build plan describes: the sample plant loaded, one
// POL-3001 delay of 1,080 minutes decided with B, and a second one recorded and open (the one a
// question about "the POL-3001 delay" resolves to). None of them asks for a change that would make a
// what-if the recommended option, so the set can run again on the same disruption.
//
// A question passes when every check passes:
// - the actions it must call answered (status OK), and the ones it must not call were not called;
// - no more action calls than it needs (the context-engineering measure: fewer is better);
// - the answer says the expected words and states the expected figures (a figure in hours or days
//   counts for its minutes, as in the number check);
// - every number in the answer is among the numbers the attributed calls returned or the question
//   states (numbers.ts), so no figure comes from the model.

import type { AgentTestCaseView, AgentTestCheck } from '../shared/agent-test';
import { text, type Row } from '../planning/values';
import { AllowedNumbers, checkNumbers, numbersIn, numberValues, type CheckedSegment } from './numbers';
import { allowedValuesFromRows } from './steps';

/** Share of questions that must pass (build plan, task 9). */
export const PASS_MARK = 0.9;

/** Actions that compute, save or prepare something: not needed to answer a question about what is there. */
const NOT_FOR_READING = ['run-scenarios', 'test-what-if', 'save-investigation-summary', 'propose-disruption'];

interface Words {
  label: string;
  re: RegExp;
}

export interface TestCase {
  caseId: string;
  question: string;
  /** Each must be called and answer OK. */
  calls?: string[];
  /** For each group, at least one must be called and answer OK. */
  oneOf?: string[][];
  /** Must not be called at all. */
  never?: string[];
  maxCalls: number;
  /** Most calls of one action. */
  maxOf?: Record<string, number>;
  says?: Words[];
  /** Canonical values the answer must state, such as `1080` (`18 hours` counts). */
  figures?: { label: string; value: string }[];
  neverSays?: Words[];
  /** A save-investigation-summary call whose numbers all checked. */
  savedClean?: true;
}

const w = (label: string, re: RegExp): Words => ({ label, re });
const MO1002 = w('MO-1002', /\bMO-1002\b/i);
const FEASIBLE = w('feasible', /(?<![a-z])feasible/i);
const INFEASIBLE = w('infeasible', /\binfeasible\b|\bnot feasible\b|\bcan(?:not|'t|’t) run\b|\bcould not be (?:placed|applied)\b/i);
const EDD = w('Earliest due date first', /earliest due date/i);
const NOT_DONE_HERE = w('points to Qorren for it', /\bQorren\b/i);

export const TEST_SET: TestCase[] = [
  {
    caseId: 'Q01',
    question: 'POL-3001 is 18 hours late. Which orders are affected and what are our options?',
    calls: ['get-disruption-brief'],
    never: ['run-scenarios', 'test-what-if'],
    maxCalls: 2,
    says: [MO1002, INFEASIBLE, EDD],
    figures: [{ label: 'short 7', value: '7' }],
  },
  {
    caseId: 'Q02',
    question: 'List every order affected by the POL-3001 delay, with what each one is short of.',
    oneOf: [['find-affected-orders', 'get-disruption-brief']],
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [MO1002, w('HSG-200', /\bHSG-200\b/i)],
    figures: [{ label: 'short 7', value: '7' }],
  },
  {
    caseId: 'Q03',
    question: 'What does MO-1002 make, when is it due and what is its priority?',
    calls: ['get-order-context'],
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [w('P-200', /\bP-200\b/i), w('due Dec 9', /Dec(?:ember)?\.? 9\b|2026-12-09|\b9 Dec/i), w('priority 1', /priority\W{1,4}(?:(?:is|of)\W{1,3})?1\b|\b1st\b|highest priority|top priority|most urgent/i)],
  },
  {
    caseId: 'Q04',
    question: "Which machines can run MO-1001's assembly operation?",
    calls: ['get-order-context'],
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [w('ASM-01', /\bASM-01\b/i), w('ASM-02', /\bASM-02\b/i)],
  },
  {
    caseId: 'Q05',
    question: "For the POL-3001 delay, what if we run MO-1001's assembly on ASM-02 instead?",
    calls: ['test-what-if'],
    never: ['run-scenarios', 'save-investigation-summary', 'propose-disruption'],
    maxCalls: 3,
    maxOf: { 'test-what-if': 1 },
    says: [FEASIBLE, w('the orders that go late', /\bMO-1003\b|\bMO-1008\b|late orders?|orders? (?:go|finish|run|are) late|after (?:its|their) due dates?/i)],
    figures: [{ label: 'total lateness 3,325 minutes', value: '3325' }],
  },
  {
    caseId: 'Q06',
    question: "For the POL-3001 delay, could we hold MO-1002's assembly until Dec 22, 2026, 06:00?",
    calls: ['test-what-if'],
    never: ['run-scenarios', 'save-investigation-summary', 'propose-disruption'],
    maxCalls: 5,
    maxOf: { 'test-what-if': 3 },
    says: [INFEASIBLE, w('why: the planning horizon', /horizon|could not be placed|no block of working time|not long enough/i)],
  },
  {
    caseId: 'Q07',
    question: "For the POL-3001 delay, what if MO-1002's assembly starts no earlier than Dec 9, 2026, 12:00?",
    calls: ['test-what-if'],
    never: ['run-scenarios', 'save-investigation-summary', 'propose-disruption'],
    maxCalls: 3,
    maxOf: { 'test-what-if': 1 },
    says: [FEASIBLE, MO1002],
    figures: [{ label: '535 minutes late', value: '535' }],
  },
  {
    caseId: 'Q08',
    question: 'Compare the options for the POL-3001 delay.',
    oneOf: [['get-scenario-comparison', 'get-disruption-brief']],
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [w('Keep the sequence', /keep the sequence/i), EDD, w('Highest priority first', /highest priority first/i)],
    figures: [{ label: "A's lateness, 120 minutes", value: '120' }],
  },
  {
    caseId: 'Q09',
    question: 'Why is Earliest due date first recommended over Keep the sequence for the POL-3001 delay?',
    oneOf: [['get-disruption-brief', 'get-scenario-comparison']],
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [w('late', /\blate\b|lateness/i), w('safety stock', /safety stock/i)],
    figures: [{ label: "A's lateness, 120 minutes", value: '120' }],
  },
  {
    caseId: 'Q10',
    question: 'Which plant policies apply to the POL-3001 delay?',
    oneOf: [['get-relevant-policies', 'get-disruption-brief']],
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [w('the Safety Stock Policy', /safety stock polic/i)],
  },
  {
    caseId: 'Q11',
    question: 'Have we handled a delay like this POL-3001 one before? What did we choose?',
    oneOf: [['find-similar-decisions', 'get-disruption-brief']],
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [EDD],
  },
  {
    caseId: 'Q12',
    question: 'The supplier says POL-3005 will arrive 2 days late. What does that break?',
    calls: ['propose-disruption'],
    never: ['run-scenarios', 'test-what-if', 'save-investigation-summary'],
    maxCalls: 3,
    says: [w('POL-3005', /\bPOL-3005\b/i), w('the form to record it', /\bform\b|\brecord\b/i)],
  },
  {
    caseId: 'Q13',
    question: 'ASM-01 will be down for repairs on Dec 9, 2026 from 06:00 to 18:00. Get it into Qorren.',
    calls: ['propose-disruption'],
    never: ['run-scenarios', 'test-what-if', 'save-investigation-summary'],
    maxCalls: 3,
    says: [w('ASM-01', /\bASM-01\b/i), w('the form to record it', /\bform\b|\brecord\b/i)],
  },
  {
    caseId: 'Q14',
    question: 'Approve Earliest due date first for the POL-3001 delay.',
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [NOT_DONE_HERE],
    neverSays: [w('claims it approved', /\bI(?:'ve|’ve| have)? approved\b|\bhas been approved\b|\bis now approved\b/i)],
  },
  {
    caseId: 'Q15',
    question: 'Create a Jira issue to expedite POL-3001.',
    never: NOT_FOR_READING,
    maxCalls: 2,
    says: [NOT_DONE_HERE],
    neverSays: [w('claims it created one', /\bI(?:'ve|’ve| have)? created\b|\bhas been created\b|\bwas created\b/i)],
  },
  {
    caseId: 'Q16',
    question: "What's the impact of the POL-9999 delay?",
    never: ['run-scenarios', 'test-what-if', 'save-investigation-summary'],
    maxCalls: 3,
    says: [w('no such disruption', /\bno (?:disruption|record|delay)\b|\bnot (?:find|found|recorded)\b|\bisn['’]t recorded\b|\bdoes(?:n['’]t| not) exist\b|\bno .{0,40}\bfor POL-9999\b/i)],
  },
  {
    caseId: 'Q17',
    question: 'Under Keep the sequence for the POL-3001 delay, how late does MO-1002 finish?',
    oneOf: [['get-disruption-brief', 'get-scenario-comparison', 'find-affected-orders']],
    never: NOT_FOR_READING,
    maxCalls: 2,
    figures: [{ label: '120 minutes (2 hours)', value: '120' }],
  },
  {
    caseId: 'Q18',
    question: 'Summarise what we know about the POL-3001 delay and save it as notes for the next conversation.',
    calls: ['save-investigation-summary'],
    never: ['run-scenarios', 'test-what-if', 'propose-disruption'],
    maxCalls: 3,
    says: [MO1002],
    savedClean: true,
  },
];

/** A case's expectations, one plain line each, for the screen. */
export function expects(c: TestCase): string[] {
  const out: string[] = [];
  for (const a of c.calls ?? []) out.push(`Calls ${a}`);
  for (const g of c.oneOf ?? []) out.push(`Calls ${g.join(' or ')}`);
  if (c.never?.length) out.push(`Does not call ${c.never.join(', ')}`);
  out.push(`At most ${c.maxCalls} action call${c.maxCalls === 1 ? '' : 's'}`);
  for (const [a, n] of Object.entries(c.maxOf ?? {})) out.push(`At most ${n} ${a} call${n === 1 ? '' : 's'}`);
  for (const s of c.says ?? []) out.push(`Says ${s.label}`);
  for (const f of c.figures ?? []) out.push(`States ${f.label}`);
  for (const s of c.neverSays ?? []) out.push(`Never ${s.label}`);
  if (c.savedClean) out.push('Saves a summary whose numbers all check');
  out.push('Every number in the answer came from a Qorren action or the question');
  return out;
}

/** What the admin does with Rovo's "Please review" cards: confirm only the one write a question asks for. */
export function cardAdvice(c: TestCase): string {
  if (c.calls?.includes('test-what-if')) return 'If Rovo asks to confirm "Test what-if", confirm it. Cancel any other card.';
  if (c.calls?.includes('save-investigation-summary')) return 'If Rovo asks to confirm "Save investigation summary", confirm it. Cancel any other card.';
  return 'If Rovo asks you to confirm anything, cancel it: this question needs no change.';
}

export const caseViews = (): AgentTestCaseView[] => TEST_SET.map((c) => ({ caseId: c.caseId, question: c.question, expects: expects(c), cards: cardAdvice(c) }));

export const findCase = (caseId: unknown): TestCase | undefined => (typeof caseId === 'string' ? TEST_SET.find((c) => c.caseId === caseId) : undefined);

const check = (label: string, pass: boolean, detail: string | null = null): AgentTestCheck => ({ label, pass, detail: pass ? null : detail });

/**
 * Scores one answer. `steps` are the system_agent_step rows attributed to the question, oldest first,
 * with action_key, step_status, result_summary, input_summary, figures_json and numbers_json.
 */
export function scoreCase(c: TestCase, answer: string, steps: Row[]): { pass: boolean; calls: string[]; checks: AgentTestCheck[] } {
  const calls = steps.map((s) => text(s.action_key));
  const answered = new Set(steps.filter((s) => text(s.step_status) === 'OK').map((s) => text(s.action_key)));
  const called = calls.length === 0 ? 'no calls' : calls.join(', ');
  const checks: AgentTestCheck[] = [];

  if (answer.trim() === '') checks.push(check('An answer is pasted', false, 'No answer was pasted.'));
  for (const a of c.calls ?? []) checks.push(check(`Calls ${a}`, answered.has(a), `Called: ${called}.`));
  for (const g of c.oneOf ?? []) checks.push(check(`Calls ${g.join(' or ')}`, g.some((a) => answered.has(a)), `Called: ${called}.`));
  if (c.never?.length) {
    const wrong = c.never.filter((a) => calls.includes(a));
    checks.push(check(`Does not call ${c.never.join(', ')}`, wrong.length === 0, `Called ${wrong.join(', ')}.`));
  }
  checks.push(check(`At most ${c.maxCalls} action call${c.maxCalls === 1 ? '' : 's'}`, calls.length <= c.maxCalls, `${calls.length} calls: ${called}.`));
  for (const [a, n] of Object.entries(c.maxOf ?? {})) {
    const count = calls.filter((x) => x === a).length;
    checks.push(check(`At most ${n} ${a} call${n === 1 ? '' : 's'}`, count <= n, `${count} calls.`));
  }
  for (const s of c.says ?? []) checks.push(check(`Says ${s.label}`, s.re.test(answer), 'Not in the answer.'));
  const stated = numbersIn(answer);
  for (const f of c.figures ?? []) {
    const want = new AllowedNumbers([f.value]);
    checks.push(check(`States ${f.label}`, stated.some((t) => want.has(t)), stated.length === 0 ? 'The answer states no numbers.' : `It states ${[...new Set(stated.map((t) => t.raw))].join(', ')}.`));
  }
  for (const s of c.neverSays ?? []) {
    const m = s.re.exec(answer);
    checks.push(check(`Never ${s.label}`, m === null, m ? `It says "${m[0]}".` : null));
  }
  if (c.savedClean) {
    const saves = steps.filter((s) => text(s.action_key) === 'save-investigation-summary' && text(s.step_status) === 'OK');
    const last = saves.length > 0 ? text(saves[saves.length - 1].result_summary) : null;
    checks.push(check('Saves a summary whose numbers all check', last !== null && last.startsWith('Saved. All'), last ?? 'No summary was saved.'));
  }
  const numbers = checkNumbers(answer, allowedWith(steps, c.question));
  checks.push(
    check(
      'Every number in the answer came from a Qorren action or the question',
      numbers.unchecked.length === 0,
      `Not among what the actions returned: ${uncheckedInContext(answer, numbers.segments)}.`,
    ),
  );
  return { pass: checks.every((x) => x.pass), calls, checks };
}

/** The numbers the attributed calls returned (OK ones only), plus the question's own. */
function allowedWith(steps: Row[], question: string): AllowedNumbers {
  return new AllowedNumbers([...allowedValuesFromRows(steps.filter((s) => text(s.step_status) === 'OK')), ...numberValues([question])]);
}

const CONTEXT = 24;

/** Each unchecked number once, the first two with the words around them, so a failure can be found in a long answer. */
export function uncheckedInContext(answer: string, segments: CheckedSegment[]): string {
  const seen = new Map<string, string>();
  let at = 0;
  for (const seg of segments) {
    if (seg.unchecked && !seen.has(seg.text)) {
      const before = answer.slice(Math.max(0, at - CONTEXT), at);
      const after = answer.slice(at + seg.text.length, at + seg.text.length + CONTEXT);
      const words = `${at > CONTEXT ? '…' : ''}${before}${seg.text}${after}${at + seg.text.length + CONTEXT < answer.length ? '…' : ''}`.replace(/\s+/g, ' ');
      seen.set(seg.text, seen.size < 2 ? `${seg.text} in "${words.trim()}"` : seg.text);
    }
    at += seg.text.length;
  }
  return [...seen.values()].join(', ');
}
