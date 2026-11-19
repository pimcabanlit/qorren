// Phase 4, task 3: what the Jira issue panel shows. The issue key comes from the panel's Forge context
// (never from the request); system_integration_mapping says whether it is a disruption's or an
// action's issue. A disruption recorded with a key typed by hand (before Qorren created issues) is
// found by operational_disruption.jira_issue_key. Anything else gets the empty state.

import { select, type Execute } from '../data/db';
import type { DecisionView, IssuePanelData } from '../shared/integrations';
import { ACTION_FIELDS, actionView } from './decisions';
import { readAgentActivity } from '../rovo/steps';
import { getDisruption } from './read';
import { optText, text, type Row } from './values';

/** The panel is narrow: it lists the first few affected orders and counts the rest. */
const AFFECTED_SHOWN = 5;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,30}-[1-9]\d{0,9}$/;

export async function readIssuePanel(execute: Execute, issueKey: unknown, now: Date): Promise<IssuePanelData> {
  if (typeof issueKey !== 'string' || !ISSUE_KEY.test(issueKey)) return { state: 'NOT_LINKED' };
  const mapped = await select<Row>(
    execute,
    "SELECT entity_type, internal_id FROM system_integration_mapping WHERE entity_type IN ('ACTION', 'DISRUPTION') AND target_system = 'JIRA' AND source_system = 'JIRA' " +
      'AND external_id = ? ORDER BY entity_type, created_at DESC, mapping_id LIMIT 2',
    [issueKey],
  );
  const asAction = mapped.find((m) => text(m.entity_type) === 'ACTION');
  let disruptionId = optText(mapped.find((m) => text(m.entity_type) === 'DISRUPTION')?.internal_id);
  let action: Row | undefined;
  if (asAction) {
    [action] = await select<Row>(execute, `SELECT ${ACTION_FIELDS} FROM action_record WHERE action_id = ?`, [text(asAction.internal_id)]);
    if (action) {
      const [owner] = await select<Row>(
        execute,
        'SELECT s.trigger_reference_id FROM decision_record d JOIN schedule_scenario s ON s.scenario_id = d.scenario_id WHERE d.decision_id = ?',
        [text(action.decision_id)],
      );
      disruptionId = optText(owner?.trigger_reference_id);
    }
  }
  if (!disruptionId) {
    const [typed] = await select<Row>(execute, 'SELECT disruption_id FROM operational_disruption WHERE jira_issue_key = ? ORDER BY created_at DESC, disruption_id LIMIT 1', [issueKey]);
    disruptionId = optText(typed?.disruption_id);
  }
  if (!disruptionId) return { state: 'NOT_LINKED' };
  const detail = await getDisruption(execute, disruptionId, now);
  if (!detail) return { state: 'NOT_LINKED' };

  const approvals = detail.decisions.filter((d) => d.status !== 'REJECTED');
  const decision: DecisionView | null = action
    ? (detail.decisions.find((d) => d.decisionId === text(action!.decision_id)) ?? null)
    : (approvals[0] ?? detail.decisions[0] ?? null);
  const decidedCard = decision && decision.status !== 'REJECTED' ? detail.scenarios.find((s) => s.scenarioId === decision.scenarioId) : undefined;
  const recommendedCard = detail.recommendation ? detail.scenarios.find((s) => s.scenarioId === detail.recommendation!.scenarioId) : undefined;
  const card = decidedCard ?? recommendedCard;
  const original = detail.scenarios.find((s) => s.type === 'DISRUPTION');
  return {
    state: 'LINKED',
    role: action ? 'ACTION' : 'DISRUPTION',
    timezone: detail.timezone,
    disruption: { disruptionId: detail.disruptionId, type: detail.type, title: detail.title, status: detail.status, issueKey: detail.jiraIssueKey, createdAt: detail.createdAt },
    action: action ? actionView(action, detail.timezone) : null,
    decision,
    scenario: card ? { name: card.name, feasible: card.feasible, kpis: card.kpis, originalKpis: original?.feasible ? original.kpis : [], recommended: card === recommendedCard && !decidedCard } : null,
    recommendation: detail.recommendation?.description ?? null,
    affectedOrders: detail.affectedOrders.slice(0, AFFECTED_SHOWN),
    affectedTotal: detail.affectedOrders.length,
    agent: await readAgentActivity(execute, detail.disruptionId),
  };
}
