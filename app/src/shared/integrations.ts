// The contract between the Jira and Confluence resolvers and the screens that use them: the admin
// page's Jira project and Confluence sections, the decision and action screens of the Disruptions page,
// and the Jira issue panel. Imported by both the backend and the UI Kit frontend.

import type { AffectedOrder, AgentActivity, DisruptionType, KpiValue } from './planning';

export const ISSUE_ROLE_LABELS = {
  PRODUCTION_DISRUPTION: 'Production Disruption',
  MATERIAL_SHORTAGE: 'Material Shortage',
  EQUIPMENT_DOWNTIME: 'Equipment Downtime',
  QUALITY_HOLD: 'Quality Hold',
  OPERATIONAL_ACTION: 'Operational Action',
} as const;
export type IssueRoleKey = keyof typeof ISSUE_ROLE_LABELS;

/** A write's outcome, in a sentence for the screen. */
export type ActionResult = { ok: true; message: string } | { ok: false; message: string };

/* --- Admin page: Jira project --------------------------------------------------------------------- */

export interface JiraSetupStatus {
  /** False until a Jira admin accepts this version's permissions (an upgrade is pending). */
  scopesGranted: boolean;
  project: {
    key: string;
    name: string;
    how: 'CREATED' | 'MAPPED';
    issueTypes: Array<{ role: IssueRoleKey; id: string; name: string }>;
  } | null;
}

export interface JiraSetupRequest {
  projectKey: string;
  projectName: string;
}

/** What "Create" would do, read before the admin confirms. */
export type JiraSetupPreview =
  | {
      ok: true;
      projectKey: string;
      projectName: string;
      projectExists: boolean;
      /** Issue types and the scheme, each to create or already there. */
      steps: Array<{ what: string; exists: boolean }>;
      /** Nothing to create: confirming only saves the mapping. */
      nothingToCreate: boolean;
    }
  | { ok: false; message: string };

export interface JiraProjectList {
  projects: Array<{ id: string; key: string; name: string }>;
  truncated: boolean;
}

export interface ProjectIssueTypes {
  issueTypes: Array<{ id: string; name: string }>;
  /** A type whose name matches the role's, or null. */
  suggested: Record<IssueRoleKey, string | null>;
}

export interface MapProjectRequest {
  projectKey: string;
  issueTypes: Record<IssueRoleKey, string>;
}

/* --- Admin page: Confluence ----------------------------------------------------------------------- */

export const POLICY_KINDS = ['SAFETY_STOCK', 'CHANGEOVER', 'BREAKDOWN'] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

export interface ConfluenceSetupStatus {
  /** The app is also installed in Confluence on this site. When false, every Confluence option is hidden. */
  connected: boolean;
  scopesGranted: boolean;
  space: { id: string; key: string; name: string } | null;
  /** Policy pages linked to rows, grouped by page. */
  policies: Array<{ kind: PolicyKind; pageId: string; title: string | null; version: number | null; rows: number; target: string }>;
}

export interface ConfluenceSpaceList {
  spaces: Array<{ id: string; key: string; name: string }>;
  truncated: boolean;
}

export interface ConfluencePageList {
  pages: Array<{ id: string; title: string }>;
  truncated: boolean;
}

/**
 * What a policy page can document: items with a safety stock, one work center's changeover rules, or
 * one work center's breakdown procedure (any work center, with or without changeover rules).
 */
export interface PolicyTargets {
  items: Array<{ id: string; code: string; name: string; safetyStock: string }>;
  /** Every work center; `rules` is how many changeover rules it has (0 for none). */
  workCenters: Array<{ id: string; code: string; name: string; rules: number }>;
}

export interface LinkPolicyRequest {
  pageId: string;
  kind: PolicyKind;
  /** SAFETY_STOCK: item IDs (empty means every item with a safety stock). CHANGEOVER and BREAKDOWN: one work center ID. */
  targetIds: string[];
}

/* --- Disruptions page: decisions and actions ------------------------------------------------------- */

export const ACTION_TYPES = ['CONTACT_SUPPLIER', 'REASSIGN_MACHINE', 'UPDATE_SCHEDULE', 'EXPEDITE_ORDER'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const ACTION_TYPE_LABELS: Record<ActionType, string> = {
  CONTACT_SUPPLIER: 'Contact the supplier',
  REASSIGN_MACHINE: 'Move work to another machine',
  UPDATE_SCHEDULE: 'Update the machine schedule',
  EXPEDITE_ORDER: 'Expedite an order',
};

export type DecisionStatus = 'APPROVED' | 'MODIFIED' | 'REJECTED';

export interface DecideRequest {
  disruptionId: string;
  scenarioId: string;
  verdict: 'APPROVE' | 'REJECT';
  /** Required to approve an option other than the recommended one, and to reject. */
  rationale?: string;
}

export const RATIONALE_MAX = 2_000;

export interface ActionView {
  actionId: string;
  type: ActionType;
  /** The issue summary: the first line of action_description. */
  summary: string;
  /** The rest of action_description. */
  description: string;
  ownerId: string | null;
  /** Plant-local date, YYYY-MM-DD. */
  dueDate: string | null;
  jiraIssueKey: string | null;
  status: string;
}

export interface DecisionView {
  decisionId: string;
  scenarioId: string;
  scenarioName: string;
  status: DecisionStatus;
  rationale: string | null;
  decidedBy: string;
  decidedAt: string;
  actions: ActionView[];
  /** The decision record page, when one was written. */
  page: { id: string; version: number | null; href: string } | null;
}

/** One Jira issue Qorren would create for an approved decision. Built by code from the schedule. */
export interface ActionProposal {
  /** Stable within the decision, such as `UPDATE_SCHEDULE:<machine>`. */
  key: string;
  type: ActionType;
  summary: string;
  description: string;
  /** Plant-local date, YYYY-MM-DD. */
  dueDate: string | null;
  ownerId: string | null;
  /** Already created for this decision. */
  jiraIssueKey: string | null;
}

export interface ActionProposals {
  decisionId: string;
  /** False when the Jira project isn't set up yet: the admin page must do that first. */
  jiraReady: boolean;
  projectKey: string | null;
  /** The disruption's issue: existing, or the one confirming will create. */
  disruptionIssue: { key: string | null; summary: string; typeName: string };
  actions: ActionProposal[];
}

export interface ConfirmActionsRequest {
  decisionId: string;
  actions: Array<{ key: string; ownerId: string | null; dueDate: string | null }>;
}

export const MAX_ACTIONS = 8;

export interface ConfirmActionsResult {
  ok: boolean;
  message: string;
  created: string[];
}

/* --- Jira issue panel ----------------------------------------------------------------------------- */

export type IssuePanelData =
  | { state: 'SETTING_UP' }
  | { state: 'NOT_LINKED' }
  | {
      state: 'LINKED';
      role: 'DISRUPTION' | 'ACTION';
      timezone: string;
      disruption: { disruptionId: string; type: DisruptionType; title: string; status: string; issueKey: string | null; createdAt: string };
      /** The action this issue tracks, when it is an action issue. */
      action: ActionView | null;
      decision: DecisionView | null;
      /** The decided scenario, or else the recommended one, with the original plan's figures to compare. */
      scenario: { name: string; feasible: boolean | null; kpis: KpiValue[]; /** Empty when the original plan can't run: its figures would describe a plan that can't happen. */ originalKpis: KpiValue[]; recommended: boolean } | null;
      recommendation: string | null;
      /** The first few affected orders; `affectedTotal` counts them all. */
      affectedOrders: AffectedOrder[];
      affectedTotal: number;
      /** The agent's checked summary and its steps on the disruption. */
      agent: AgentActivity;
    };
