// Phase 4, task 2: from an approved decision to Jira issues. The planner sees the action list (code
// built it from the schedule), changes owners and due dates, unticks what isn't needed and confirms;
// only then does Qorren write to Jira, as the planner:
//
// 1. The disruption's issue: the one it was recorded with (checked to exist), or a new issue of the
//    type mapped to the disruption type. Its key is saved on the disruption and in
//    system_integration_mapping.
// 2. An action_record row per confirmed action (stable IDs, so confirming again finds them).
// 3. Per action without an issue yet: find it by its link property (a run that stopped after Jira
//    created it), or create it; link it to the disruption issue ("Relates"); then save its key in the
//    row and the mapping. The key is saved last, so a run that stops halfway is finished by the next.
//
// A resolver has 25 seconds. Creation stops starting new issues after BUDGET_MS and says how many are
// left; confirming again creates the rest. Nothing is written for a rejected decision.

import { failureText, rethrowAuth, type Atlassian } from '../atlassian/client';
import type { IssueRole, SettingsStore } from '../atlassian/settings';
import { insertRows, select, type Execute } from '../data/db';
import { newId } from '../data/ids';
import { createFields, createIssue, findByRecord, isLinked, issueExists, issueStatuses, linkIssues, relatesLinkType } from '../jira/issues';
import { ISSUE_ROLE_LABELS, MAX_ACTIONS, type ActionProposals, type ConfirmActionsResult, type DecisionView } from '../shared/integrations';
import type { DisruptionType } from '../shared/planning';
import { draftActions, dueToUtc, proposeActions, readDecisionContext, savedActions, actionIdOf, type DecisionContext } from './actions';
import { actionDescription } from './decisions';
import { nowText, optText, type Row } from './values';

export const BUDGET_MS = 18_000;

/** The Jira issue type for a disruption of each type. */
export const DISRUPTION_ROLE: Record<DisruptionType, IssueRole> = {
  MATERIAL_DELAY: 'MATERIAL_SHORTAGE',
  EQUIPMENT_FAILURE: 'EQUIPMENT_DOWNTIME',
  QUALITY_HOLD: 'QUALITY_HOLD',
  PRIORITY_CHANGE: 'PRODUCTION_DISRUPTION',
};

const MAPPING_COLUMNS = ['mapping_id', 'entity_type', 'internal_id', 'target_system', 'source_system', 'external_id', 'external_version', 'created_at'];

export async function saveJiraMapping(execute: Execute, entityType: 'DISRUPTION' | 'ACTION', internalId: string, key: string, now: Date): Promise<void> {
  await insertRows(execute, 'system_integration_mapping', MAPPING_COLUMNS, [[newId(), entityType, internalId, 'JIRA', 'JIRA', key, null, nowText(now)]], ['internal_id']);
}

const isApproved = (ctx: DecisionContext) => ctx.status === 'APPROVED' || ctx.status === 'MODIFIED';

export async function getActionProposals(execute: Execute, store: SettingsStore, decisionId: unknown): Promise<ActionProposals | null> {
  const ctx = await readDecisionContext(execute, decisionId);
  if (!ctx || !isApproved(ctx)) return null;
  const settings = await store.readJira();
  return {
    decisionId: ctx.decisionId,
    jiraReady: settings !== null,
    projectKey: settings?.projectKey ?? null,
    disruptionIssue: { key: ctx.disruptionIssueKey, summary: ctx.disruptionTitle, typeName: ISSUE_ROLE_LABELS[DISRUPTION_ROLE[ctx.disruptionType]] },
    actions: await proposeActions(execute, ctx),
  };
}

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

interface Requested {
  key: string;
  ownerId: string | null;
  dueDate: string | null;
}

function parseRequested(input: unknown): { decisionId: unknown; actions: Requested[] } | string {
  const r = (typeof input === 'object' && input !== null ? input : {}) as { decisionId?: unknown; actions?: unknown };
  if (!Array.isArray(r.actions) || r.actions.length === 0) return 'Choose at least one action to create.';
  if (r.actions.length > MAX_ACTIONS) return `At most ${MAX_ACTIONS} actions at a time.`;
  const out: Requested[] = [];
  for (const a of r.actions as Array<Record<string, unknown>>) {
    const key = typeof a?.key === 'string' && a.key.length <= 300 ? a.key : undefined;
    const ownerId = a?.ownerId === null || a?.ownerId === undefined || a?.ownerId === '' ? null : typeof a.ownerId === 'string' && ACCOUNT_ID.test(a.ownerId) ? a.ownerId : undefined;
    const dueDate = a?.dueDate === null || a?.dueDate === undefined || a?.dueDate === '' ? null : typeof a.dueDate === 'string' && DATE.test(a.dueDate) ? a.dueDate : undefined;
    if (!key || ownerId === undefined || dueDate === undefined) return 'One of the actions has an owner or a due date Qorren could not read.';
    if (out.some((x) => x.key === key)) return 'The same action is listed twice.';
    out.push({ key, ownerId, dueDate });
  }
  return { decisionId: r.decisionId, actions: out };
}

export async function confirmActions(
  execute: Execute,
  atl: Atlassian,
  store: SettingsStore,
  input: unknown,
  accountId: string | null,
  now: Date,
  elapsed: () => number,
): Promise<ConfirmActionsResult> {
  const refuse = (message: string, created: string[] = []): ConfirmActionsResult => ({ ok: false, message, created });
  if (!accountId) return refuse('Qorren could not tell who you are. Reload the page and try again.');
  const parsed = parseRequested(input);
  if (typeof parsed === 'string') return refuse(parsed);
  const ctx = await readDecisionContext(execute, parsed.decisionId);
  if (!ctx) return refuse('That decision was not found. Reload the page.');
  if (!isApproved(ctx)) return refuse('Actions are created only for an approved option.');
  const settings = await store.readJira();
  if (!settings) return refuse('Qorren has no Jira project yet. A Jira admin sets one up in Jira settings > Apps > Qorren admin.');

  const drafts = new Map((await draftActions(execute, ctx)).map((d) => [d.key, d]));
  for (const a of parsed.actions) if (!drafts.has(a.key)) return refuse('The action list changed. Reload the page and confirm again.');
  const dueOf = (a: Requested) => (a.dueDate ? dueToUtc(a.dueDate, ctx.timezone) : null);
  if (parsed.actions.some((a) => dueOf(a) === undefined)) return refuse('One of the due dates is not a real date.');

  const created: string[] = [];
  try {
    // 1. The disruption's issue.
    let disruptionKey = ctx.disruptionIssueKey;
    if (disruptionKey) {
      if (!(await issueExists(atl, disruptionKey))) return refuse(`The disruption's issue ${disruptionKey} was not found in Jira, or you can't see it.`);
    } else {
      disruptionKey = await findByRecord(atl, settings.projectKey, ctx.disruptionId);
      if (!disruptionKey) {
        const typeId = settings.issueTypes[DISRUPTION_ROLE[ctx.disruptionType]];
        disruptionKey = await createIssue(
          atl,
          {
            projectId: settings.projectId,
            issueTypeId: typeId,
            summary: ctx.disruptionTitle,
            description: `${ctx.disruptionTitle}.\n\nRecorded in Qorren. The options, the decision (${ctx.scenarioName}) and the follow-up actions are in Jira > Apps > Qorren, and in the Qorren panel on this issue.`,
            link: { kind: 'DISRUPTION', recordId: ctx.disruptionId },
          },
          new Set(),
        );
        created.push(disruptionKey);
      }
      await execute('UPDATE operational_disruption SET jira_issue_key = ? WHERE disruption_id = ? AND jira_issue_key IS NULL', [disruptionKey, ctx.disruptionId]);
      const [d] = await select<Row>(execute, 'SELECT jira_issue_key FROM operational_disruption WHERE disruption_id = ?', [ctx.disruptionId]);
      disruptionKey = optText(d?.jira_issue_key) ?? disruptionKey;
    }
    await saveJiraMapping(execute, 'DISRUPTION', ctx.disruptionId, disruptionKey, now);

    // 2. The action rows.
    const at = nowText(now);
    const saved = await savedActions(execute, ctx.decisionId);
    const fresh: unknown[][] = [];
    for (const a of parsed.actions) {
      const id = actionIdOf(ctx.decisionId, a.key);
      const row = saved.get(id);
      if (!row) {
        const d = drafts.get(a.key)!;
        fresh.push([id, ctx.decisionId, d.type, actionDescription(d.summary, d.description), a.ownerId, dueOf(a), null, 'OPEN', at, at]);
      } else if (!optText(row.jira_issue_key)) {
        await execute('UPDATE action_record SET owner_id = ?, due_date = ?, updated_at = ? WHERE action_id = ? AND jira_issue_key IS NULL', [a.ownerId, dueOf(a), at, id]);
      }
    }
    await insertRows(
      execute,
      'action_record',
      ['action_id', 'decision_id', 'action_type', 'action_description', 'owner_id', 'due_date', 'jira_issue_key', 'action_status', 'created_at', 'updated_at'],
      fresh,
    );

    // 3. The action issues.
    const rows = await savedActions(execute, ctx.decisionId);
    const todo = parsed.actions.map((a) => ({ a, id: actionIdOf(ctx.decisionId, a.key) })).filter(({ id }) => !optText(rows.get(id)?.jira_issue_key));
    const typeId = settings.issueTypes.OPERATIONAL_ACTION;
    const allowed = todo.length > 0 ? await createFields(atl, settings.projectId, typeId) : new Set<string>();
    const linkType = todo.length > 0 ? await relatesLinkType(atl) : 'Relates';
    let left = 0;
    for (const { a, id } of todo) {
      if (elapsed() > BUDGET_MS) {
        left += 1;
        continue;
      }
      const d = drafts.get(a.key)!;
      let key = await findByRecord(atl, settings.projectKey, id);
      if (key) {
        if (!(await isLinked(atl, key, disruptionKey))) await linkIssues(atl, linkType, key, disruptionKey);
      } else {
        key = await createIssue(
          atl,
          {
            projectId: settings.projectId,
            issueTypeId: typeId,
            summary: d.summary,
            description: `${d.description}\n\nFrom the Qorren decision on ${disruptionKey}: ${ctx.scenarioName}.`,
            dueDate: a.dueDate,
            assignee: a.ownerId,
            link: { kind: 'ACTION', recordId: id },
          },
          allowed,
        );
        await linkIssues(atl, linkType, key, disruptionKey);
      }
      await execute('UPDATE action_record SET jira_issue_key = ?, updated_at = ? WHERE action_id = ? AND jira_issue_key IS NULL', [key, nowText(now), id]);
      await saveJiraMapping(execute, 'ACTION', id, key, now);
      created.push(key);
    }
    if (left > 0) return { ok: false, message: `Created ${created.length} issue${created.length === 1 ? '' : 's'} so far. ${left} more to go: confirm again to create the rest.`, created };
    const done = parsed.actions.length - todo.length;
    return {
      ok: true,
      message:
        created.length === 0
          ? 'Every confirmed action already has its Jira issue. Nothing new was created.'
          : `Created ${created.join(', ')}, linked to ${disruptionKey}.${done > 0 ? ` ${done} already had an issue.` : ''}`,
      created,
    };
  } catch (error) {
    rethrowAuth(error);
    console.error(`[qorren-actions] Creating Jira issues stopped: ${error instanceof Error ? error.message : String(error)}`);
    const sofar = created.length > 0 ? ` Created ${created.join(', ')} before it stopped; confirming again continues from there.` : '';
    return refuse(`${failureText('create the issues', error)}${sofar}`, created);
  }
}

/**
 * Brings the actions' status in line with their Jira issues (status category, and "won't do" style
 * resolutions as CANCELLED). A failure leaves the stored status; the user's consent error is rethrown.
 */
export async function syncActionStatuses(execute: Execute, atl: Atlassian, decisions: DecisionView[], now: Date): Promise<DecisionView[]> {
  const keys = decisions.flatMap((d) => d.actions.flatMap((a) => (a.jiraIssueKey ? [a.jiraIssueKey] : [])));
  if (keys.length === 0) return decisions;
  let statuses: Map<string, string>;
  try {
    statuses = await issueStatuses(atl, keys);
  } catch (error) {
    rethrowAuth(error);
    console.error(`[qorren-actions] Could not read the action issues' status: ${error instanceof Error ? error.message : String(error)}`);
    return decisions;
  }
  const out: DecisionView[] = [];
  for (const d of decisions) {
    const actions = [];
    for (const a of d.actions) {
      const status = a.jiraIssueKey ? statuses.get(a.jiraIssueKey) : undefined;
      if (status && status !== a.status) {
        await execute('UPDATE action_record SET action_status = ?, updated_at = ? WHERE action_id = ?', [status, nowText(now), a.actionId]);
        actions.push({ ...a, status });
      } else actions.push(a);
    }
    out.push({ ...d, actions });
  }
  return out;
}

