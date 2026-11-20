// The hints shown when the planner points at a column's name: what each figure means, how options are
// ranked and what feasible means. Shared by Scenario Analysis, Custom Scenario and Final approval.

/** What each figure means, shown when the planner points at a column's name. */
export const KPI_HINTS: Record<string, string> = {
  LATE_ORDERS: 'How many production orders finish after their due date.',
  TOTAL_LATENESS: 'All the minutes late added up, across the late orders.',
  SAFETY_BREACH_QTY: 'How far stock falls below the safety level the plant wants to keep, at its lowest point.',
  OPS_MOVED: 'How many operations change machine or order compared with the original plan. Fewer changes are easier on the shop floor.',
  START_SHIFT_MINUTES: 'All the minutes that operations start earlier or later than in the original plan, added up.',
  ON_TIME_RATE: 'The share of production orders that finish by their due date.',
  UTILIZATION: 'How busy the machines are over the planning horizon.',
  CHANGEOVER_TIME: 'Minutes lost switching machines from one product to another.',
};

export const RANKING_HINT =
  'Only feasible options are ranked. Fewest late orders first, then the least total lateness, then the least stock below safety level, ' +
  'then the fewest operations moved, then the least changeover time. A tie goes to the option listed first.';

export const FEASIBLE_HINT =
  'Feasible: the validator checked every operation and found nothing that breaks a hard rule. No machine runs two operations at once, no ' +
  "operation starts before the one it depends on, none runs on a machine that is down or can't do it, and none starts without its material.";

/** The Rank column's hint: how options are ranked, and what feasible means (an option or what-if may say "Can't run"). */
export const RANK_COLUMN_HINT = `${RANKING_HINT} ${FEASIBLE_HINT}`;
