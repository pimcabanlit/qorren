// Ranking the alternatives of one disruption and writing the recommendation (data dictionary,
// Calculations, "Ranking alternatives"). Only feasible scenarios are ranked: fewest late orders, then
// least total lateness, then least safety breach, then fewest operations moved, then least changeover
// time, then the strategy in the order A to D and then what-ifs, then the scenario ID. Code writes the
// recommendation text from the KPIs; no model does.

import { qtyText } from './qty';
import type { ConstraintType, Kpis, KpiName, Severity, Strategy } from './types';

/** What ranking needs to know about one scenario. */
export interface Rankable {
  scenarioId: string;
  name: string;
  strategy: Strategy;
  feasible: boolean;
  kpis: Kpis;
}

const RANK_KPIS: KpiName[] = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED', 'CHANGEOVER_TIME'];
const STRATEGY_ORDER: Strategy[] = ['KEEP_SEQUENCE', 'EARLIEST_DUE_DATE', 'PRIORITY_FIRST', 'REASSIGN_EQUIPMENT', 'MANUAL'];

export function compareScenarios(a: Rankable, b: Rankable): number {
  for (const k of RANK_KPIS) {
    if (a.kpis[k] !== b.kpis[k]) return a.kpis[k] < b.kpis[k] ? -1 : 1;
  }
  const s = STRATEGY_ORDER.indexOf(a.strategy) - STRATEGY_ORDER.indexOf(b.strategy);
  if (s !== 0) return s;
  return a.scenarioId < b.scenarioId ? -1 : a.scenarioId > b.scenarioId ? 1 : 0;
}

/** Feasible scenarios, best first. */
export function rank<T extends Rankable>(scenarios: T[]): T[] {
  return scenarios.filter((s) => s.feasible).sort(compareScenarios);
}

export type RecommendationType = 'RESCHEDULE' | 'REALLOCATE';

export interface Recommendation {
  scenarioId: string;
  type: RecommendationType;
  description: string;
  /** KPI changes against the disrupted plan: value, the disrupted plan's value, and the difference. */
  expectedImpact: Record<KpiName, { value: string; parent: string; change: string }>;
}

const KPI_WORDS: Array<[KpiName, (v: string) => string]> = [
  ['LATE_ORDERS', (v) => `${v} late order${v === '1' ? '' : 's'}`],
  ['TOTAL_LATENESS', (v) => `${v} minutes of total lateness`],
  ['SAFETY_BREACH_QTY', (v) => `${v} below safety stock`],
  ['OPS_MOVED', (v) => `${v} operation${v === '1' ? '' : 's'} moved`],
];

/** The disrupted plan as the recommendation compares with it: its KPIs and the rules it breaks, by kind. */
export interface DisruptedPlan {
  kpis: Kpis;
  problems: Array<{ severity: Severity; constraintType: ConstraintType; count: number }>;
}

/** The recommendation for the best feasible scenario, or null when none is feasible. */
export function recommend(ranked: Rankable[], disrupted: DisruptedPlan): Recommendation | null {
  const best = ranked[0];
  if (!best) return null;
  const parent = disrupted.kpis;
  const type: RecommendationType = best.strategy === 'REASSIGN_EQUIPMENT' ? 'REALLOCATE' : 'RESCHEDULE';
  const figures = figuresOf(best.kpis);
  // An infeasible plan's KPIs can look fine (it keeps every start time), so say what breaks instead.
  const before = disrupted.problems.some((p) => p.severity === 'ERROR') ? whatBreaks(disrupted.problems) : `The original plan has ${figuresOf(parent)}.`;
  const others = ranked.length - 1;
  const description =
    `${best.name} is the best feasible option: ${figures}. ` +
    (others > 0 ? `It ranks first of ${ranked.length} feasible options. ` : 'It is the only feasible option. ') +
    before;
  const expectedImpact = Object.fromEntries(
    (Object.keys(best.kpis) as KpiName[]).map((k) => [k, { value: qtyText(best.kpis[k]), parent: qtyText(parent[k]), change: signed(best.kpis[k] - parent[k]) }]),
  ) as Recommendation['expectedImpact'];
  return { scenarioId: best.scenarioId, type, description, expectedImpact };
}

const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const be = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What stops the original plan from running, and what else it would leave, in plain words. */
function whatBreaks(problems: DisruptedPlan['problems']): string {
  const total = (severity: Severity, type: ConstraintType) =>
    problems.filter((p) => p.severity === severity && p.constraintType === type).reduce((sum, p) => sum + p.count, 0);
  const ops = (n: number, them: string) => `${count(n, 'operation')} ${be(n, 'is', 'are')} planned ${them}`;
  const reasons: string[] = [];
  const known: Array<[ConstraintType, (n: number) => string]> = [
    ['MATERIAL', (n) => `${count(n, 'material shortage')} ${be(n, 'stops', 'stop')} work from starting`],
    ['DOWNTIME', (n) => ops(n, `while ${be(n, 'its', 'their')} machine is down`)],
    ['CAPACITY', (n) => `${count(n, 'operation')} ${be(n, "doesn't", "don't")} fit the machine time available`],
    ['CALENDAR', (n) => ops(n, 'outside working shifts')],
    ['EQUIPMENT', (n) => ops(n, `on a machine that can't run ${be(n, 'it', 'them')}`)],
    ['SEQUENCE', (n) => `${count(n, 'operation')} ${be(n, 'starts', 'start')} before the step before ${be(n, 'it', 'them')} has finished`],
  ];
  for (const [type, words] of known) {
    const n = total('ERROR', type);
    if (n > 0) reasons.push(words(n));
  }
  const other = problems.filter((p) => p.severity === 'ERROR' && !known.some(([t]) => t === p.constraintType)).reduce((sum, p) => sum + p.count, 0);
  if (other > 0) reasons.push(`${count(other, 'other rule')} ${be(other, 'is', 'are')} broken`);
  const also: string[] = [];
  const late = total('WARNING', 'DUE_DATE');
  if (late > 0) also.push(`${count(late, 'order')} late`);
  const low = total('WARNING', 'SAFETY_STOCK');
  if (low > 0) also.push(`${count(low, 'component')} below safety stock`);
  const rest = problems.filter((p) => p.severity === 'WARNING' && p.constraintType !== 'DUE_DATE' && p.constraintType !== 'SAFETY_STOCK').reduce((sum, p) => sum + p.count, 0);
  if (rest > 0) also.push(count(rest, 'other problem'));
  return (
    `Keeping the original plan is not an option: it can't run, because ${listText(reasons)}.` +
    (also.length > 0 ? ` It would also leave ${listText(also)}.` : '') +
    ' The details are under the original plan in Scenario Analysis.'
  );
}

function listText(parts: string[]): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function figuresOf(k: Kpis): string {
  return KPI_WORDS.map(([name, words]) => words(qtyText(k[name]))).join(', ');
}

function signed(v: bigint): string {
  return v > 0n ? `+${qtyText(v)}` : qtyText(v);
}
