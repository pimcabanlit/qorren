// One status vocabulary for every Qorren screen, so a colour means the same thing everywhere, as in Jira:
// green for feasible, approved and done; red for infeasible, failed, high risk and rejected rows; amber for
// what needs a decision, medium risk and warnings; blue for work in progress; grey for the rest. Purple
// (discovery) is kept for Rovo's work only.

import React from 'react';
import { Lozenge } from '@forge/react';
import type { DisruptionListItem, ScenarioState } from '../../shared/planning';

export type Appearance = 'neutral' | 'success' | 'danger' | 'warning' | 'information' | 'discovery';

export interface Status {
  text: string;
  appearance: Appearance;
  isBold?: boolean;
}

export const StatusLozenge = ({ status }: { status: Status }) => (
  <Lozenge appearance={status.appearance} isBold={status.isBold}>
    {status.text}
  </Lozenge>
);

export const SCENARIO_STATE: Record<ScenarioState, Status> = {
  COMPUTING: { text: 'Computing', appearance: 'information' },
  COMPUTED: { text: 'Computed', appearance: 'success' },
  FAILED: { text: 'Failed', appearance: 'danger' },
  STALLED: { text: 'Stalled', appearance: 'warning' },
};

export const NOT_COMPUTED: Status = { text: 'Not computed', appearance: 'neutral' };

/** A disruption's one status: how far its options are, then whether one is approved. */
export function disruptionStatus(d: Pick<DisruptionListItem, 'state' | 'approved' | 'recommended'>): Status {
  if (d.state === null) return NOT_COMPUTED;
  if (d.state !== 'COMPUTED') return SCENARIO_STATE[d.state];
  if (d.approved) return { text: 'Approved', appearance: 'success' };
  if (d.recommended) return { text: 'Needs decision', appearance: 'warning' };
  return { text: 'No feasible option', appearance: 'danger' };
}

/** The filter on the disruptions list: every status a disruption can have. */
export const DISRUPTION_STATUSES = ['Needs decision', 'Computing', 'Approved', 'No feasible option', 'Failed', 'Stalled', 'Not computed'] as const;

/** An order's risk in the original plan. */
export const RISK: Record<string, Status> = {
  HIGH: { text: 'High', appearance: 'danger' },
  MEDIUM: { text: 'Medium', appearance: 'warning' },
  LOW: { text: 'Low', appearance: 'neutral' },
  NONE: { text: 'None', appearance: 'success' },
};

/** A follow-up action, by its last known Jira status category. */
export const ACTION_STATUS: Record<string, Status> = {
  OPEN: { text: 'Open', appearance: 'neutral' },
  IN_PROGRESS: { text: 'In progress', appearance: 'information' },
  COMPLETED: { text: 'Done', appearance: 'success' },
  CANCELLED: { text: 'Cancelled', appearance: 'neutral' },
};

export const actionStatus = (status: string): Status => ACTION_STATUS[status] ?? { text: status, appearance: 'neutral' };

export const ORDER_STATUS: Record<string, Appearance> = {
  RELEASED: 'neutral',
  IN_PROGRESS: 'information',
  COMPLETED: 'success',
  CANCELLED: 'neutral',
};

export const BATCH_STATUS: Record<string, Appearance> = {
  COMPLETED: 'success',
  PROCESSING: 'information',
  PENDING: 'neutral',
  FAILED: 'danger',
};

/** A validator's or an import's finding. */
export const severityStatus = (severity: 'ERROR' | 'WARNING', error = 'Error'): Status =>
  severity === 'ERROR' ? { text: error, appearance: 'danger' } : { text: 'Warning', appearance: 'warning' };

/** `IN_PROGRESS` → `In progress`. */
export const words = (status: string) => status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');
