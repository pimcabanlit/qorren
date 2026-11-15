// Ranking the alternatives of one disruption and writing the recommendation (data dictionary,
// Calculations, "Ranking alternatives"). Only feasible scenarios are ranked: fewest late orders, then
// least total lateness, then least safety breach, then fewest operations moved, then least changeover
// time, then the strategy in the order A to D and then what-ifs, then the scenario ID. Code writes the
// recommendation text from the KPIs; no model does.

import { qtyText } from './qty';
import type { Kpis, KpiName, Strategy } from './types';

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

/** The recommendation for the best feasible scenario, or null when none is feasible. */
export function recommend(ranked: Rankable[], parent: Kpis): Recommendation | null {
  const best = ranked[0];
  if (!best) return null;
  const type: RecommendationType = best.strategy === 'REASSIGN_EQUIPMENT' ? 'REALLOCATE' : 'RESCHEDULE';
  const figures = KPI_WORDS.map(([k, words]) => words(qtyText(best.kpis[k]))).join(', ');
  const before = `${qtyText(parent.LATE_ORDERS)} late order${qtyText(parent.LATE_ORDERS) === '1' ? '' : 's'} in the disrupted plan`;
  const others = ranked.length - 1;
  const description =
    `${best.name} is the best feasible option: ${figures} (against ${before}). ` +
    (others > 0 ? `It ranks first of ${ranked.length} feasible options.` : 'It is the only feasible option.');
  const expectedImpact = Object.fromEntries(
    (Object.keys(best.kpis) as KpiName[]).map((k) => [k, { value: qtyText(best.kpis[k]), parent: qtyText(parent[k]), change: signed(best.kpis[k] - parent[k]) }]),
  ) as Recommendation['expectedImpact'];
  return { scenarioId: best.scenarioId, type, description, expectedImpact };
}

function signed(v: bigint): string {
  return v > 0n ? `+${qtyText(v)}` : qtyText(v);
}
