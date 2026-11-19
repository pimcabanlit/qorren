// The disruption screens' forms as plain values, turned into resolver requests here so the rules are unit
// tested (test/frontend-forms.test.ts). The resolvers check everything again: these checks only give
// the planner a clear message before anything is sent. Times are entered in the plant's time zone.

import { plantTimeToUtc } from '../shared/format';
import type { ActionProposals, ConfirmActionsRequest } from '../shared/integrations';
import {
  WHAT_IF_LIMITS,
  type ChangeType,
  type DisruptionDraft,
  type DisruptionType,
  type RecordDisruptionRequest,
  type WhatIfChangeInput,
} from '../shared/planning';

const WHOLE = /^-?\d+$/;

export type DelayUnit = 'HOURS' | 'MINUTES';

export interface DisruptionForm {
  type?: DisruptionType;
  purchaseOrderLineId?: string;
  /** The delay as typed, in `delayUnit`; the engine always gets minutes. */
  delay: string;
  delayUnit: DelayUnit;
  equipmentId?: string;
  fromDate: string;
  fromTime: string;
  toDate: string;
  toTime: string;
  itemId?: string;
  qty: string;
  orderId?: string;
  newPriority: string;
  jiraIssueKey: string;
  description: string;
}

export const EMPTY_DISRUPTION_FORM: DisruptionForm = {
  delay: '',
  delayUnit: 'HOURS',
  fromDate: '',
  fromTime: '',
  toDate: '',
  toTime: '',
  qty: '',
  newPriority: '',
  jiraIssueKey: '',
  description: '',
};

/**
 * The form with the Rovo agent's draft filled in; the plant is chosen separately, and the resolver checks
 * every value again on save. The draft's delay is in minutes: whole hours are shown as hours.
 */
export function formFromDraft(draft: DisruptionDraft | null | undefined): DisruptionForm {
  if (!draft) return EMPTY_DISRUPTION_FORM;
  const fields: Partial<DisruptionDraft> = { ...draft };
  delete fields.plantId;
  delete fields.deltaMinutes;
  const minutes = draft.deltaMinutes?.trim() ?? '';
  const hours = WHOLE.test(minutes) && Number(minutes) !== 0 && Number(minutes) % 60 === 0;
  return { ...EMPTY_DISRUPTION_FORM, ...fields, delay: hours ? String(Number(minutes) / 60) : minutes, delayUnit: hours || minutes === '' ? 'HOURS' : 'MINUTES' };
}

/** A delay as typed, in whole minutes; undefined when it is not a number, is zero, or is not a whole number of minutes. */
export function delayMinutes(delay: string, unit: DelayUnit): number | undefined {
  const value = delay.trim();
  if (unit === 'MINUTES') return WHOLE.test(value) && Number(value) !== 0 ? Number(value) : undefined;
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) return undefined;
  // Hundredths of an hour, so 1.5 hours is exactly 90 minutes with no float rounding.
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  const minutes = (hundredths * 60) / 100;
  if (!Number.isInteger(minutes) || minutes === 0) return undefined;
  return value.startsWith('-') ? -minutes : minutes;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };


/** The form as a `recordDisruption` request, or the first thing to fix. */
export function disruptionRequest(plantId: string | undefined, form: DisruptionForm, timeZone: string): Checked<RecordDisruptionRequest> {
  if (!plantId) return { ok: false, message: 'Choose a plant.' };
  if (!form.type) return { ok: false, message: 'Choose what happened.' };
  const request: RecordDisruptionRequest = { plantId, type: form.type };
  const jira = form.jiraIssueKey.trim();
  if (jira) request.jiraIssueKey = jira.toUpperCase();
  const description = form.description.trim();
  if (description) request.description = description;

  switch (form.type) {
    case 'MATERIAL_DELAY': {
      if (!form.purchaseOrderLineId) return { ok: false, message: 'Choose the late purchase order line.' };
      const minutes = delayMinutes(form.delay, form.delayUnit);
      if (minutes === undefined) {
        return {
          ok: false,
          message:
            form.delayUnit === 'HOURS'
              ? 'Enter the delay in hours, such as 18 or 1.5, that comes to whole minutes. Use a negative number for an early delivery.'
              : 'Enter the delay in whole minutes, such as 1080. Use a negative number for an early delivery.',
        };
      }
      return { ok: true, value: { ...request, purchaseOrderLineId: form.purchaseOrderLineId, deltaMinutes: minutes } };
    }
    case 'EQUIPMENT_FAILURE': {
      if (!form.equipmentId) return { ok: false, message: 'Choose the machine that is down.' };
      const start = plantTimeToUtc(form.fromDate, form.fromTime, timeZone);
      if (!start) return { ok: false, message: 'Enter the date and time the machine went down.' };
      const value: RecordDisruptionRequest = { ...request, equipmentId: form.equipmentId, windowStart: start };
      if (form.toDate || form.toTime) {
        const end = plantTimeToUtc(form.toDate, form.toTime, timeZone);
        if (!end) return { ok: false, message: 'Enter both a date and a time for when the machine is back, or leave both empty.' };
        if (end <= start) return { ok: false, message: 'The machine must be back after it went down.' };
        value.windowEnd = end;
      }
      return { ok: true, value };
    }
    case 'QUALITY_HOLD': {
      if (!form.itemId) return { ok: false, message: 'Choose the item on hold.' };
      const qty = form.qty.trim();
      if (!/^\d+(\.\d{1,4})?$/.test(qty) || Number(qty) <= 0) return { ok: false, message: 'Enter the quantity on hold, above 0, with at most 4 decimal places.' };
      return { ok: true, value: { ...request, itemId: form.itemId, qty } };
    }
    case 'PRIORITY_CHANGE': {
      if (!form.orderId) return { ok: false, message: 'Choose the order.' };
      const priority = form.newPriority.trim();
      if (!/^\d+$/.test(priority) || Number(priority) < 1 || Number(priority) > 99) return { ok: false, message: 'Enter the new priority, a whole number from 1 (most urgent) to 99.' };
      return { ok: true, value: { ...request, orderId: form.orderId, newPriority: Number(priority) } };
    }
  }
}

export interface ChangeRow {
  type?: ChangeType;
  operationId?: string;
  equipmentId?: string;
  date: string;
  time: string;
  beforeOperationId?: string;
}

export const EMPTY_CHANGE: ChangeRow = { date: '', time: '' };

/** The rows as `createWhatIf` changes, or the first thing to fix. Rows left completely empty are skipped. */
export function whatIfChanges(rows: ChangeRow[], timeZone: string): Checked<WhatIfChangeInput[]> {
  const filled = rows.filter((r) => r.type || r.operationId || r.equipmentId || r.date || r.time || r.beforeOperationId);
  if (filled.length === 0) return { ok: false, message: 'Add a change to try.' };
  if (filled.length > WHAT_IF_LIMITS.changes) return { ok: false, message: `A what-if has at most ${WHAT_IF_LIMITS.changes} changes.` };
  const changes: WhatIfChangeInput[] = [];
  for (const [index, row] of filled.entries()) {
    const n = `Change ${index + 1}`;
    if (!row.type) return { ok: false, message: `${n}: choose what to change.` };
    if (!row.operationId) return { ok: false, message: `${n}: choose the operation.` };
    if (row.type === 'ASSIGN_EQUIPMENT') {
      if (!row.equipmentId) return { ok: false, message: `${n}: choose the machine.` };
      changes.push({ type: row.type, operationId: row.operationId, equipmentId: row.equipmentId });
    } else if (row.type === 'NOT_BEFORE') {
      const notBefore = plantTimeToUtc(row.date, row.time, timeZone);
      if (!notBefore) return { ok: false, message: `${n}: enter the date and time.` };
      changes.push({ type: row.type, operationId: row.operationId, notBefore });
    } else {
      if (!row.beforeOperationId) return { ok: false, message: `${n}: choose the operation it runs before.` };
      if (row.beforeOperationId === row.operationId) return { ok: false, message: `${n}: an operation cannot run before itself.` };
      changes.push({ type: row.type, operationId: row.operationId, beforeOperationId: row.beforeOperationId });
    }
  }
  return { ok: true, value: changes };
}

/** The planner's choice for one proposed Jira action. */
export interface ActionChoice {
  include: boolean;
  ownerId: string | null;
  /** YYYY-MM-DD, plant-local. */
  dueDate: string | null;
}

/**
 * The confirm request: only the actions ticked and not yet created, each by its key with the owner and
 * due date chosen. The resolver rebuilds the text from the schedule, so nothing else is sent.
 */
export function confirmActionsRequest(
  proposals: ActionProposals,
  choices: Record<string, ActionChoice>,
): { ok: true; request: ConfirmActionsRequest } | { ok: false; message: string } {
  const picked = proposals.actions.filter((a) => !a.jiraIssueKey && choices[a.key]?.include);
  if (picked.length === 0) return { ok: false, message: 'Tick at least one action to create.' };
  for (const a of picked) {
    const due = choices[a.key]?.dueDate;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return { ok: false, message: `Enter the due date of "${a.summary}" as a date.` };
  }
  return {
    ok: true,
    request: { decisionId: proposals.decisionId, actions: picked.map((a) => ({ key: a.key, ownerId: choices[a.key]?.ownerId ?? null, dueDate: choices[a.key]?.dueDate ?? null })) },
  };
}
