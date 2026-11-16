// Phase 4, task 2, first half: the planner's decision on a disruption's options.
//
// - APPROVED: the recommended option is approved.
// - MODIFIED: another feasible option (or a what-if) is approved instead; the planner says why.
// - REJECTED: the recommended option is turned down; the planner says why, and the next best feasible
//   option becomes the recommendation.
//
// Only a feasible, computed option of the current set can be approved, and a set takes at most one
// approval. `decided_by` comes from the Forge context, never from the request.
//
// Writing without transactions: the decision row first (the record of what the planner did), then the
// scenario's status, then the recommendation's. Each later step is an UPDATE that only moves a row
// forward, so repeating a decision finds the row and finishes the steps instead of writing a second
// one. Two approvals at once are both written; the earlier one wins and the later one is taken back.

import { inList, insertRows, select, type Execute } from '../data/db';
import { newId } from '../data/ids';
import { RATIONALE_MAX, type ActionView, type DecideRequest, type DecisionStatus, type DecisionView } from '../shared/integrations';
import { currentScenarioName, type SaveResult } from '../shared/planning';
import { utcToPlantTime } from '../shared/format';
import { currentSetRoot, isTrue, refreshRecommendation } from './scenarios';
import { nowText, optText, parseId, text, timeText, type Row } from './values';

const DECISION_COLUMNS = ['decision_id', 'scenario_id', 'recommendation_id', 'decision_status', 'decision_rationale', 'decided_by', 'decided_at', 'created_at'];

export const DECISIONS_SHOWN = 10;

/** The decisions on a set's options (the disrupted plan's children), oldest first. */
async function setDecisions(execute: Execute, rootScenarioId: string): Promise<Row[]> {
  return select<Row>(
    execute,
    'SELECT d.decision_id, d.scenario_id, d.recommendation_id, d.decision_status, d.decided_at FROM decision_record d ' +
      'JOIN schedule_scenario s ON s.scenario_id = d.scenario_id WHERE s.parent_scenario_id = ? ORDER BY d.decided_at, d.decision_id',
    [rootScenarioId],
  );
}

const isApproval = (status: string) => status === 'APPROVED' || status === 'MODIFIED';

/** The steps after the decision row; each only moves a row forward, so repeating them is safe. */
async function applyDecision(execute: Execute, d: { scenarioId: string; recommendationId: string | null; status: DecisionStatus }, disruptionId: string, now: Date): Promise<void> {
  await execute("UPDATE schedule_scenario SET status = ? WHERE scenario_id = ? AND status = 'COMPUTED'", [isApproval(d.status) ? 'APPROVED' : 'REJECTED', d.scenarioId]);
  if (d.recommendationId) {
    await execute("UPDATE schedule_recommendation SET status = ? WHERE recommendation_id = ? AND status = 'PROPOSED'", [d.status === 'APPROVED' ? 'APPROVED' : 'REJECTED', d.recommendationId]);
  }
  // After a rejection the next best feasible option is proposed (the rejected one is no longer ranked).
  if (d.status === 'REJECTED') await refreshRecommendation(execute, disruptionId, now);
}

export async function decide(execute: Execute, input: unknown, accountId: string | null, now: Date): Promise<SaveResult> {
  const refuse = (message: string): SaveResult => ({ ok: false, message });
  if (!accountId) return refuse('Qorren could not tell who you are. Reload the page and try again.');
  const r = (typeof input === 'object' && input !== null ? input : {}) as Partial<Record<keyof DecideRequest, unknown>>;
  const disruptionId = parseId(r.disruptionId);
  const scenarioId = parseId(r.scenarioId);
  const verdict = r.verdict === 'APPROVE' || r.verdict === 'REJECT' ? r.verdict : undefined;
  const rationale = typeof r.rationale === 'string' ? r.rationale.trim() : '';
  if (!disruptionId || !scenarioId || !verdict) return refuse('Choose an option, then approve or reject it.');
  if (rationale.length > RATIONALE_MAX) return refuse(`Keep the reason to ${RATIONALE_MAX.toLocaleString('en-US')} characters.`);

  const root = await currentSetRoot(execute, disruptionId);
  if (!root) return refuse('This disruption has no options to decide on yet.');
  const rootId = text(root.scenario_id);
  const [scenario] = await select<Row>(
    execute,
    'SELECT scenario_id, scenario_type, parent_scenario_id, status, is_feasible FROM schedule_scenario WHERE scenario_id = ?',
    [scenarioId],
  );
  if (!scenario || text(scenario.parent_scenario_id) !== rootId || text(scenario.scenario_type) !== 'ALTERNATIVE') {
    return refuse('That option is not one of the current options. Reload the page to see them.');
  }
  const decisions = await setDecisions(execute, rootId);
  const approved = decisions.find((d) => isApproval(text(d.decision_status)));

  // A repeated request finishes the steps of the decision already written.
  const repeat = decisions.find((d) => text(d.scenario_id) === scenarioId && (verdict === 'APPROVE' ? isApproval(text(d.decision_status)) : text(d.decision_status) === 'REJECTED'));
  if (repeat) {
    await applyDecision(execute, { scenarioId, recommendationId: optText(repeat.recommendation_id), status: text(repeat.decision_status) as DecisionStatus }, disruptionId, now);
    return { ok: true, id: text(repeat.decision_id) };
  }
  if (approved) return refuse('An option of this set is already approved.');
  if (text(scenario.status) !== 'COMPUTED') return refuse(text(scenario.status) === 'REJECTED' ? 'That option was already rejected.' : 'That option is still being computed.');

  const [rec] = await select<Row>(
    execute,
    "SELECT r.recommendation_id, r.scenario_id FROM schedule_recommendation r JOIN schedule_scenario s ON s.scenario_id = r.scenario_id WHERE r.status = 'PROPOSED' " +
      'AND s.parent_scenario_id = ? ORDER BY r.created_at DESC, r.recommendation_id LIMIT 1',
    [rootId],
  );
  const recommended = rec !== undefined && text(rec.scenario_id) === scenarioId;
  let status: DecisionStatus;
  if (verdict === 'APPROVE') {
    if (!isTrue(scenario.is_feasible)) return refuse('Only a feasible option can be approved. The validator found problems with this one.');
    status = recommended ? 'APPROVED' : 'MODIFIED';
    if (status === 'MODIFIED' && rationale === '') return refuse('Say why you are choosing this option instead of the recommended one.');
  } else {
    if (!recommended) return refuse('Only the recommended option can be rejected. To choose another option, approve that one instead.');
    if (rationale === '') return refuse('Say why you are rejecting the recommendation.');
    status = 'REJECTED';
  }

  const decisionId = newId();
  const at = nowText(now);
  const recommendationId = rec ? text(rec.recommendation_id) : null;
  await insertRows(execute, 'decision_record', DECISION_COLUMNS, [[decisionId, scenarioId, recommendationId, status, rationale || null, accountId, at, at]]);
  if (status !== 'REJECTED') {
    // Two approvals at once could both pass the check above; the first written wins.
    const first = (await setDecisions(execute, rootId)).find((d) => isApproval(text(d.decision_status)));
    if (first && text(first.decision_id) !== decisionId) {
      await execute('DELETE FROM decision_record WHERE decision_id = ?', [decisionId]);
      return refuse('Someone else approved an option of this set a moment ago. Reload the page to see it.');
    }
  }
  await applyDecision(execute, { scenarioId, recommendationId, status }, disruptionId, now);
  return { ok: true, id: decisionId };
}

/** The plant-local date of a stored due time. */
export const dueDateOf = (due: unknown, timezone: string): string | null => (optText(due) ? utcToPlantTime(timeText(due), timezone)?.date ?? null : null);

/** action_description holds the issue summary, a blank line, then the description. */
export const actionDescription = (summary: string, description: string) => `${summary}\n\n${description}`;

export function actionView(a: Row, timezone: string): ActionView {
  const [summary, ...rest] = text(a.action_description).split('\n\n');
  return {
    actionId: text(a.action_id),
    type: text(a.action_type) as ActionView['type'],
    summary,
    description: rest.join('\n\n'),
    ownerId: optText(a.owner_id),
    dueDate: dueDateOf(a.due_date, timezone),
    jiraIssueKey: optText(a.jira_issue_key),
    status: text(a.action_status),
  };
}

/** Actions in the order they are proposed: by type, then as created. */
export const ACTION_ORDER =
  "created_at, CASE action_type WHEN 'CONTACT_SUPPLIER' THEN 1 WHEN 'UPDATE_SCHEDULE' THEN 2 WHEN 'REASSIGN_MACHINE' THEN 3 ELSE 4 END, action_description, action_id";

export const ACTION_FIELDS = 'action_id, decision_id, action_type, action_description, owner_id, due_date, jira_issue_key, action_status, created_at';

/** The decision record page's link inside the site; Confluence resolves it to the page's own URL. */
export const pageHref = (pageId: string) => `/wiki/pages/viewpage.action?pageId=${encodeURIComponent(pageId)}`;

/** A disruption's decisions, newest first, with their actions and decision record pages. */
export async function readDecisions(execute: Execute, disruptionId: string, timezone: string): Promise<DecisionView[]> {
  const rows = await select<Row>(
    execute,
    'SELECT d.decision_id, d.scenario_id, d.decision_status, d.decision_rationale, d.decided_by, d.decided_at, s.scenario_name FROM decision_record d ' +
      `JOIN schedule_scenario s ON s.scenario_id = d.scenario_id WHERE s.trigger_reference_id = ? ORDER BY d.decided_at DESC, d.decision_id DESC LIMIT ${DECISIONS_SHOWN}`,
    [disruptionId],
  );
  return decisionViews(execute, rows, timezone);
}

export async function decisionViews(execute: Execute, rows: Row[], timezone: string): Promise<DecisionView[]> {
  const ids = rows.map((r) => text(r.decision_id));
  if (ids.length === 0) return [];
  const actions = await select<Row>(execute, `SELECT ${ACTION_FIELDS} FROM action_record WHERE decision_id IN (${inList(ids.length)}) ORDER BY ${ACTION_ORDER}`, ids);
  const pages = await select<Row>(
    execute,
    "SELECT internal_id, external_id, external_version FROM system_integration_mapping WHERE entity_type = 'DECISION' AND target_system = 'CONFLUENCE' " +
      `AND source_system = 'CONFLUENCE' AND internal_id IN (${inList(ids.length)}) ORDER BY created_at DESC, mapping_id`,
    ids,
  );
  return rows.map((r) => {
    const id = text(r.decision_id);
    const page = pages.find((p) => text(p.internal_id) === id);
    return {
      decisionId: id,
      scenarioId: text(r.scenario_id),
      scenarioName: currentScenarioName(text(r.scenario_name)),
      status: text(r.decision_status) as DecisionStatus,
      rationale: optText(r.decision_rationale),
      decidedBy: text(r.decided_by),
      decidedAt: timeText(r.decided_at),
      actions: actions.filter((a) => text(a.decision_id) === id).map((a) => actionView(a, timezone)),
      page: page ? { id: text(page.external_id), version: page.external_version === null || page.external_version === undefined ? null : Number(page.external_version), href: pageHref(text(page.external_id)) } : null,
    };
  });
}
