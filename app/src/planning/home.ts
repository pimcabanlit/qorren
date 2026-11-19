// The global page's Overview: what needs the planner today, besides the disruptions list (read.ts). Open
// follow-up actions by their last known Jira status, the latest decisions, and the data quality of the
// latest imports. Every list is bounded and every query has an ORDER BY.

import { inList, select, type Execute } from '../data/db';
import { OVERVIEW_LIMITS } from '../data/overview';
import type { DecisionStatus } from '../shared/integrations';
import { currentScenarioName, type HomeView } from '../shared/planning';
import { ACTION_FIELDS, actionView } from './decisions';
import { readEffects } from './disruptions';
import { titleOf } from './read';
import { optTimeText, text, timeText, type Row } from './values';

export const HOME_LIMITS = { actions: 5, decisions: 5 } as const;

const OPEN = "a.action_status IN ('OPEN', 'IN_PROGRESS')";

export async function readHome(execute: Execute): Promise<HomeView> {
  const [plant] = await select<Row>(execute, 'SELECT plant_name, timezone FROM core_plant ORDER BY plant_name, plant_id LIMIT 1');
  const timezone = plant ? text(plant.timezone) || 'UTC' : 'UTC';

  const actionFields = ACTION_FIELDS.split(', ')
    .map((f) => `a.${f}`)
    .join(', ');
  const actions = await select<Row>(
    execute,
    `SELECT ${actionFields}, s.trigger_reference_id FROM action_record a JOIN decision_record d ON d.decision_id = a.decision_id ` +
      `JOIN schedule_scenario s ON s.scenario_id = d.scenario_id WHERE ${OPEN} ` +
      `ORDER BY CASE WHEN a.due_date IS NULL THEN 1 ELSE 0 END, a.due_date, a.created_at, a.action_id LIMIT ${HOME_LIMITS.actions}`,
  );
  // Counted with the same joins as the list, so the count never includes an action the list can't show.
  const [actionCount] = await select<Row>(
    execute,
    'SELECT COUNT(*) AS n FROM action_record a JOIN decision_record d ON d.decision_id = a.decision_id ' +
      `JOIN schedule_scenario s ON s.scenario_id = d.scenario_id WHERE ${OPEN}`,
  );

  const decisions = await select<Row>(
    execute,
    'SELECT d.decision_id, d.decision_status, d.decided_by, d.decided_at, s.scenario_name, s.trigger_reference_id FROM decision_record d ' +
      `JOIN schedule_scenario s ON s.scenario_id = d.scenario_id ORDER BY d.decided_at DESC, d.decision_id DESC LIMIT ${HOME_LIMITS.decisions}`,
  );

  const disruptionIds = [...new Set([...actions, ...decisions].map((r) => text(r.trigger_reference_id)))];
  const effects = await readEffects(execute, disruptionIds);
  const title = (id: string) => titleOf((effects.get(id) ?? []).map((e) => e.text));

  // Data quality over the same imports as the imports page: the latest batches.
  const batches = await select<Row>(
    execute,
    `SELECT import_batch_id, completed_at, started_at FROM system_import_batch ORDER BY started_at DESC, import_batch_id LIMIT ${OVERVIEW_LIMITS.batches}`,
  );
  const batchIds = batches.map((b) => text(b.import_batch_id));
  const [quality] = batchIds.length
    ? await select<Row>(
        execute,
        "SELECT SUM(CASE WHEN severity = 'ERROR' THEN 1 ELSE 0 END) AS errors, SUM(CASE WHEN severity = 'WARNING' THEN 1 ELSE 0 END) AS warnings " +
          `FROM system_data_quality_issue WHERE import_batch_id IN (${inList(batchIds.length)})`,
        batchIds,
      )
    : [];
  const last = batches[0];

  return {
    plant: plant ? { name: text(plant.plant_name), timezone } : null,
    openActions: actions.map((a) => ({ ...actionView(a, timezone), disruptionId: text(a.trigger_reference_id), disruptionTitle: title(text(a.trigger_reference_id)) })),
    openActionCount: Number(actionCount?.n ?? 0),
    recentDecisions: decisions.map((d) => ({
      decisionId: text(d.decision_id),
      disruptionId: text(d.trigger_reference_id),
      disruptionTitle: title(text(d.trigger_reference_id)),
      scenarioName: currentScenarioName(text(d.scenario_name)),
      status: text(d.decision_status) as DecisionStatus,
      decidedBy: text(d.decided_by),
      decidedAt: timeText(d.decided_at),
    })),
    dataQuality: {
      errors: Number(quality?.errors ?? 0),
      warnings: Number(quality?.warnings ?? 0),
      lastImport: last ? (optTimeText(last.completed_at) ?? optTimeText(last.started_at)) : null,
    },
  };
}
