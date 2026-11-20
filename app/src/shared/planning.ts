// The contract between the disruption resolvers and the Disruptions page of the global page. Imported by
// both the backend (src/resolvers.ts, src/planning) and the UI Kit frontend, so a mismatch fails the
// type check. Quantities travel as DECIMAL strings and times as UTC `YYYY-MM-DD HH:MM:SS` text.

import type { OptionTimeline } from './timeline';
import type { FigureWorking, OrderImpact } from './working';
import type { ActionProposals, ActionView, ConfirmActionsRequest, ConfirmActionsResult, DecideRequest, DecisionStatus, DecisionView } from './integrations';
import type { RelatedWorkView } from './related-graph';

export const DISRUPTION_TYPES = ['MATERIAL_DELAY', 'EQUIPMENT_FAILURE', 'QUALITY_HOLD', 'PRIORITY_CHANGE'] as const;
export type DisruptionType = (typeof DISRUPTION_TYPES)[number];

export const DISRUPTION_TYPE_LABELS: Record<DisruptionType, string> = {
  MATERIAL_DELAY: 'A delivery is late',
  EQUIPMENT_FAILURE: 'A machine is down',
  QUALITY_HOLD: 'Stock is on quality hold',
  PRIORITY_CHANGE: 'An order changes priority',
};

export const CHANGE_TYPES = ['ASSIGN_EQUIPMENT', 'NOT_BEFORE', 'PLACE_BEFORE'] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export const CHANGE_TYPE_LABELS: Record<ChangeType, string> = {
  ASSIGN_EQUIPMENT: 'Run it on another machine',
  NOT_BEFORE: 'Start it no earlier than',
  PLACE_BEFORE: 'Run it before another operation',
};

/** An option letter that older sets put before an option's name: "B · " before Nov 16, "Option B · " until Nov 19. */
const OPTION_LETTER = /^(?:Option )?[A-D] · /;

/**
 * A scenario's name as Qorren writes it today. Names are stored with each scenario. Sets computed before
 * Nov 16 called the plan with only the disruption applied "Disrupted plan", and older sets put a letter
 * before each option's name ("B · Earliest due date first", then "Option B · Earliest due date first").
 * Reads show those with today's names: "Original plan" and "Earliest due date first".
 */
export function currentScenarioName(stored: string): string {
  if (stored === 'Disrupted plan') return 'Original plan';
  return stored.replace(OPTION_LETTER, '');
}

/**
 * A recommendation's text, with the names of older sets brought up to date (see currentScenarioName).
 * Sets computed before Nov 16 also ended "The original plan cannot run as it is: 1 error, 1 warning.";
 * that is shown in plain words. The kinds of problem weren't stored with it, so they aren't named.
 * Sets computed before 0.5.1 sent the planner to "Options", the section now called Scenario Analysis.
 * The text is written when the best option changes, so a what-if that computes later without beating it
 * leaves the stored count of feasible options behind: given the set's count now, the text says that.
 */
export function currentRecommendationText(stored: string, feasibleCount?: number): string {
  const counted =
    feasibleCount === undefined || feasibleCount < 1
      ? stored
      : stored.replace(
          /It ranks first of [\d,]+ feasible options\. |It is the only feasible option\. /,
          feasibleCount === 1 ? 'It is the only feasible option. ' : `It ranks first of ${feasibleCount.toLocaleString('en-US')} feasible options. `,
        );
  return counted
    .replace(OPTION_LETTER, '')
    .replace(/\bThe disrupted plan\b/g, 'The original plan')
    .replace(/The original plan cannot run as it is: ([\d,]+) errors?(?:, ([\d,]+) warnings?)?\./, (_, errors: string, warnings?: string) => {
      const n = (v: string, one: string, many: string) => `${v} ${v === '1' ? one : many}`;
      return (
        `Keeping the original plan is not an option: it breaks ${n(errors, 'rule', 'rules')}, so it can't run.` +
        (warnings ? ` It also has ${n(warnings, 'smaller problem', 'smaller problems')}.` : '') +
        ' The details are under the original plan in Scenario Analysis.'
      );
    })
    .replace(/The details are under the original plan in Options\./, 'The details are under the original plan in Scenario Analysis.');
}

/** At most this many changes in one what-if, and what-ifs per disruption (data dictionary). */
export const WHAT_IF_LIMITS = { changes: 3, perDisruption: 20 } as const;

/** What the disruption form offers, for one plant. */
export interface DisruptionFormOptions {
  plant: { plantId: string; name: string; timezone: string; planningStart: string; planningEnd: string } | null;
  purchaseLines: Array<{ id: string; code: string; itemCode: string; openQty: string; uom: string; expected: string; supplier: string | null }>;
  machines: Array<{ id: string; code: string; name: string; workCenterCode: string; active: boolean }>;
  /** Items with stock at the planning start. */
  items: Array<{ id: string; code: string; name: string; uom: string; available: string }>;
  orders: Array<{ id: string; number: string; itemCode: string; due: string; priority: number }>;
}

/** The form as sent. Which fields are needed depends on `type`; times are UTC. */
export interface RecordDisruptionRequest {
  plantId: string;
  type: DisruptionType;
  purchaseOrderLineId?: string;
  deltaMinutes?: number;
  equipmentId?: string;
  windowStart?: string;
  /** Empty: unavailable to the end of the planning horizon. */
  windowEnd?: string;
  itemId?: string;
  qty?: string;
  orderId?: string;
  newPriority?: number;
  jiraIssueKey?: string;
  description?: string;
}

export type SaveResult = { ok: true; id: string } | { ok: false; message: string };

/** COMPUTING for longer than this is shown as stalled, with "Compute again". */
export const STALLED_AFTER_MINUTES = 20;

export type ScenarioState = 'COMPUTING' | 'COMPUTED' | 'FAILED' | 'STALLED';

export interface DisruptionListItem {
  disruptionId: string;
  type: DisruptionType;
  /** Built by code, such as "POL-3001 (HSG-200) 1,080 minutes late". */
  title: string;
  status: string;
  jiraIssueKey: string | null;
  createdAt: string;
  /** The current set of scenarios as a whole; null before any. */
  state: ScenarioState | null;
  /** The approved option of the current set, by name; null until one is approved. */
  approved: string | null;
  /** The recommended option of the current set, by name; null while computing or when none is feasible. */
  recommended: string | null;
  /** How many orders break in the original plan, or wait for one that does; null until it is computed. */
  affectedOrders: number | null;
}

export interface DisruptionList {
  plants: Array<{ plantId: string; name: string; timezone: string }>;
  disruptions: DisruptionListItem[];
  truncated: boolean;
  /** Orders affected in the original plan of a disruption with no approved option yet, each counted once. */
  ordersAtRisk: number;
}

/** The overview page's other reads: open follow-up actions, recent decisions and data quality. */
export interface HomeView {
  plant: { name: string; timezone: string } | null;
  /** Actions not yet done or cancelled, by their last known Jira status; the first few. */
  openActions: Array<ActionView & { disruptionId: string; disruptionTitle: string }>;
  openActionCount: number;
  /** Newest first. */
  recentDecisions: Array<{ decisionId: string; disruptionId: string; disruptionTitle: string; scenarioName: string; status: DecisionStatus; decidedBy: string; decidedAt: string }>;
  /** Over the latest imports, as on the imports page. */
  dataQuality: { errors: number; warnings: number; lastImport: string | null };
}

export interface ViolationLine {
  severity: 'ERROR' | 'WARNING';
  constraintType: string;
  description: string;
}

export interface KpiValue {
  name: string;
  value: string;
  unit: string;
}

export interface ScenarioCard {
  scenarioId: string;
  name: string;
  /** DISRUPTION (the original plan, with only the disruption applied) or ALTERNATIVE (including what-ifs). */
  type: string;
  strategy: string | null;
  state: ScenarioState;
  feasible: boolean | null;
  /** 1 for the best feasible option; null when not ranked (infeasible, or not computed). */
  rank: number | null;
  kpis: KpiValue[];
  errorCount: number;
  warningCount: number;
  /** Errors first, at most VIOLATIONS_SHOWN. */
  violations: ViolationLine[];
  /** For a what-if: the planner's changes in words. */
  changes: string[];
  createdAt: string;
  /** Set once the planner approved or rejected this option. */
  decision: 'APPROVED' | 'REJECTED' | null;
}

export const VIOLATIONS_SHOWN = 20;

export interface AffectedOrder {
  /** For "show the working" (getOrderImpact). */
  productionOrderId: string;
  orderNumber: string;
  itemCode: string;
  due: string;
  priority: number;
  /** What breaks in the original plan, or what it depends on (for an order fed by one that breaks). */
  problem: string;
  /** The worst of its material, capacity and delivery risk in the original plan. */
  risk: string | null;
  /** What the risk is based on: each of the three levels, and the reason the engine wrote. */
  riskBasis: { material: string; capacity: string; delivery: string; reason: string } | null;
}

export interface DisruptionDetail {
  disruptionId: string;
  plantId: string;
  timezone: string;
  type: DisruptionType;
  title: string;
  effects: string[];
  description: string | null;
  jiraIssueKey: string | null;
  status: string;
  createdAt: string;
  state: ScenarioState | null;
  /** The original plan first, then the ranked options, then the rest. */
  scenarios: ScenarioCard[];
  affectedOrders: AffectedOrder[];
  recommendation: { scenarioId: string; description: string } | null;
  whatIfsUsed: number;
  /** An option of the current set is approved: no more decisions or what-ifs on this set. */
  decided: boolean;
  /** Newest first, across every set of options (Phase 4). */
  decisions: DecisionView[];
  /** Confluence is connected and a Qorren space is chosen: decision record pages can be written. */
  confluence: boolean;
}

/** What "Try a change" offers: the plant's operations still to schedule, and its machines. */
export interface WhatIfOptions {
  operations: Array<{ id: string; label: string; workCenterCode: string }>;
  machines: Array<{ id: string; code: string; workCenterCode: string; active: boolean }>;
}

export interface WhatIfChangeInput {
  type: ChangeType;
  operationId: string;
  equipmentId?: string;
  /** UTC. */
  notBefore?: string;
  beforeOperationId?: string;
}

export interface WhatIfRequest {
  disruptionId: string;
  changes: WhatIfChangeInput[];
}

/** One past decision like the open disruption, scored in code (data dictionary, "Similar past decisions"). */
export interface SimilarDecision {
  disruptionId: string;
  type: DisruptionType;
  title: string;
  jiraIssueKey: string | null;
  /** 3: same target; 2: shares the supplier, work center or item; 1: same kind of disruption only. */
  score: 1 | 2 | 3;
  /** Why it matched, such as "Same supplier (SUP-CAST)". */
  match: string;
  /** The approved option's strategy (MANUAL for a what-if). */
  strategy: string | null;
  /** The approved option's KPIs, as they were when it was decided; kpiId is the schedule_kpi row. */
  kpis: Array<KpiValue & { kpiId: string | null }>;
  /** Actions not yet completed or cancelled, by their last known Jira status. */
  openActions: number;
  /** The approval, its rationale, actions and decision record page. */
  decision: DecisionView;
}

/** A Jira issue or Confluence page related to a disruption. */
export interface RelatedItem {
  kind: 'ISSUE' | 'PAGE';
  /** Issue key, or page ID. */
  id: string;
  /** Issue summary, or page title; null when the graph didn't return it. */
  title: string | null;
  /** A link inside the site, or the graph's web URL. */
  href: string | null;
  /** How Qorren knows: the disruption issue it was found from in the graph, or a stored Qorren link. */
  via: string;
}

export interface RelatedWork {
  /** GRAPH: read from Teamwork Graph (plus Qorren's own links); STORED: Qorren's own links only. */
  source: 'GRAPH' | 'STORED';
  /** Set when the graph was not used or could not be read: a plain sentence for the screen. */
  message: string | null;
  items: RelatedItem[];
}

/** The Qorren planner agent (manifest.yml, rovo:agent), for rovo.open. */
export const QORREN_AGENT = { key: 'qorren-agent', name: 'Qorren planner' } as const;

/** The Qorren planner's actions, as the step list names them. */
export const AGENT_ACTION_LABELS: Record<string, string> = {
  'get-disruption-brief': 'Read the brief',
  'find-affected-orders': 'Listed the affected orders',
  'get-scenario-comparison': 'Compared the options',
  'get-order-context': 'Read an order',
  'get-relevant-policies': 'Read the policies',
  'propose-disruption': 'Prepared a disruption form',
  'run-scenarios': 'Computed the options again',
  'find-similar-decisions': 'Looked for similar past decisions',
  'test-what-if': 'Tested a what-if',
  'save-investigation-summary': 'Saved its summary',
};

/** One Qorren planner action call (system_agent_step), for the step list. */
export interface AgentStepView {
  stepId: string;
  actionKey: string;
  accountId: string;
  /** The validated inputs, IDs left out. */
  input: string | null;
  /** What Qorren answered, one line written by code. */
  result: string;
  status: 'OK' | 'REJECTED' | 'ERROR';
  createdAt: string;
}

/** Where one number in the agent's saved summary came from (src/rovo/trace.ts). */
export interface AgentNumberSource {
  /** The number as written, with the words just before and after it in the summary. */
  before: string;
  number: string;
  after: string;
  /** The step that returned it; null when no action did (the number is marked "not checked"). */
  source: {
    stepId: string;
    actionKey: string;
    createdAt: string;
    /**
     * How the step returned it: as one of its figures; in its one-line answer (shown in the step list);
     * elsewhere in its full answer; or in what the agent asked it with.
     */
    via: 'FIGURE' | 'SUMMARY' | 'ANSWER' | 'INPUT';
    /** For `FIGURE`: the figure, as the action returned it. */
    figure: { name: string; value: string; unit: string; about: string | null; table: string; runId: string | null } | null;
  } | null;
}

/** The agent's latest saved summary, split at its numbers; `unchecked` marks a number no action returned. */
export interface AgentSummaryView {
  segments: Array<{ text: string; unchecked?: true }>;
  checked: number;
  unchecked: string[];
  savedBy: string;
  savedAt: string;
  /** Each number in the summary, in order, with where it came from (at most SOURCES_MAX). */
  sources: AgentNumberSource[];
  /** Numbers past SOURCES_MAX, left out of `sources`. */
  sourcesLeftOut: number;
}

export interface AgentActivity {
  summary: AgentSummaryView | null;
  /** Newest first. */
  steps: AgentStepView[];
}

/** Resolver functions behind the global page's Overview and Disruptions pages. */
export type PlanningResolvers = {
  listDisruptions: () => DisruptionList;
  /** The overview page: open follow-up actions, recent decisions and data quality. */
  getHome: () => HomeView;
  getDisruptionFormOptions: (request: { plantId: string }) => DisruptionFormOptions;
  recordDisruption: (request: RecordDisruptionRequest) => SaveResult;
  getDisruption: (request: { disruptionId: string }) => DisruptionDetail | null;
  /** Computes the disruption's scenarios again: the current set is superseded. */
  recomputeDisruption: (request: { disruptionId: string }) => SaveResult;
  getWhatIfOptions: (request: { disruptionId: string }) => WhatIfOptions;
  createWhatIf: (request: WhatIfRequest) => SaveResult;
  /** Approves or rejects an option (Phase 4). */
  decide: (request: DecideRequest) => SaveResult;
  /** The Jira issues Qorren would create for an approved decision. */
  getActionProposals: (request: { decisionId: string }) => ActionProposals | null;
  /** Creates the confirmed issues in Jira, as the planner. */
  confirmActions: (request: ConfirmActionsRequest) => ConfirmActionsResult;
  /** Reads the action issues' status from Jira; returns the disruption's decisions. */
  syncActions: (request: { disruptionId: string }) => DecisionView[];
  /** Writes an approved decision as a Confluence page, after the planner confirms. */
  writeDecisionPage: (request: { decisionId: string }) => { ok: boolean; message: string; page?: { id: string; href: string } };
  /** Up to 5 past decisions like this disruption, scored in code (Phase 4, task 7). */
  getSimilarDecisions: (request: { disruptionId: string }) => SimilarDecision[];
  /**
   * Related Jira issues and Confluence pages, from Teamwork Graph when it can be read (Phase 4, task 6),
   * as a list and as a diagram with the plant data around the disruption (Phase 4.1).
   */
  getRelatedWork: (request: { disruptionId: string }) => RelatedWorkView;
  /** The agent's checked summary and its steps on this disruption (Phase 4, task 8). */
  getAgentActivity: (request: { disruptionId: string }) => AgentActivity;
  /** Show the working: the rows behind one figure of a computed option or what-if, and the figure added up again. */
  getFigureWorking: (request: { scenarioId: string; kpi: string }) => FigureWorking | null;
  /** Show the working: an affected order's rows in the original plan of the current set. */
  getOrderImpact: (request: { disruptionId: string; orderId: string }) => OrderImpact | null;
  /** Before and after: an option's schedule next to the original plan, machine by machine. */
  getOptionTimeline: (request: { scenarioId: string }) => OptionTimeline | null;
};

/**
 * A disruption form filled in by the agent's propose-disruption action, carried in the global page's
 * URL (`?qorrenDraft=<JSON>`). The planner checks it on the form and saves it; nothing is recorded
 * until then. Times are the plant's wall-clock `YYYY-MM-DD` and `HH:MM`, as the form takes them.
 */
export interface DisruptionDraft {
  plantId?: string;
  type?: DisruptionType;
  purchaseOrderLineId?: string;
  deltaMinutes?: string;
  equipmentId?: string;
  fromDate?: string;
  fromTime?: string;
  toDate?: string;
  toTime?: string;
  itemId?: string;
  qty?: string;
  orderId?: string;
  newPriority?: string;
  jiraIssueKey?: string;
  description?: string;
}

export const DRAFT_PARAM = 'qorrenDraft';
const DRAFT_FIELDS = [
  'plantId', 'purchaseOrderLineId', 'deltaMinutes', 'equipmentId', 'fromDate', 'fromTime', 'toDate', 'toTime', 'itemId', 'qty', 'orderId', 'newPriority',
  'jiraIssueKey', 'description',
] as const;

/** The draft in a page URL, keeping only known fields as short strings; null when there is none. */
export function draftFromUrl(location: unknown): DisruptionDraft | null {
  if (typeof location !== 'string') return null;
  let raw: string | null;
  try {
    raw = new URL(location).searchParams.get(DRAFT_PARAM);
  } catch {
    return null;
  }
  if (!raw || raw.length > 4_000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const source = parsed as Record<string, unknown>;
  const draft: DisruptionDraft = {};
  for (const field of DRAFT_FIELDS) {
    const value = source[field];
    if (typeof value === 'string' && value.length <= (field === 'description' ? 2_000 : 64)) draft[field] = value;
  }
  const type = DISRUPTION_TYPES.find((t) => t === source.type);
  if (type) draft.type = type;
  return Object.keys(draft).length > 0 ? draft : null;
}
