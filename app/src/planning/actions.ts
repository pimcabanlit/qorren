// Phase 4, task 2, second half (the SQL side): the follow-up actions of an approved decision. Code
// works them out from the disruption's effects and the approved option's schedule, so the list the
// planner confirms is the same every time it is read:
//
// - CONTACT_SUPPLIER for each late delivery: confirm the new arrival with the supplier.
// - UPDATE_SCHEDULE for each machine whose operations start at another time (resequenced when their
//   order changes): the floor runs the new sequence.
// - REASSIGN_MACHINE for each pair of machines operations move between.
// - EXPEDITE_ORDER for each order still late in the approved option (the three latest).
//
// At most MAX_ACTIONS, in that order. Each has a stable key, so its action_record row has a stable ID
// (stableId('ACTION', decision, key)) and confirming twice finds the row instead of adding another.

import { inList, select, type Execute } from '../data/db';
import { stableId } from '../data/ids';
import { formatPlantTime, plantTimeToUtc } from '../shared/format';
import { MAX_ACTIONS, type ActionProposal, type ActionType } from '../shared/integrations';
import { currentScenarioName, DISRUPTION_TYPES, type DisruptionType } from '../shared/planning';
import { ACTION_FIELDS, dueDateOf } from './decisions';
import { readEffects } from './disruptions';
import { optText, parseId, text, timeText, type Row } from './values';

/** The decision with what the action list is built from. */
export interface DecisionContext {
  decisionId: string;
  status: string;
  scenarioId: string;
  scenarioName: string;
  disruptionId: string;
  disruptionType: DisruptionType;
  disruptionTitle: string;
  disruptionIssueKey: string | null;
  plantId: string;
  timezone: string;
}

export async function readDecisionContext(execute: Execute, decisionId: unknown): Promise<DecisionContext | null> {
  const id = parseId(decisionId);
  if (!id) return null;
  const [d] = await select<Row>(
    execute,
    'SELECT d.decision_id, d.decision_status, d.scenario_id, s.scenario_name, s.trigger_reference_id, o.disruption_type, o.jira_issue_key, o.plant_id, p.timezone ' +
      'FROM decision_record d JOIN schedule_scenario s ON s.scenario_id = d.scenario_id JOIN operational_disruption o ON o.disruption_id = s.trigger_reference_id ' +
      'LEFT JOIN core_plant p ON p.plant_id = o.plant_id WHERE d.decision_id = ?',
    [id],
  );
  if (!d) return null;
  const disruptionId = text(d.trigger_reference_id);
  const effects = (await readEffects(execute, [disruptionId])).get(disruptionId) ?? [];
  const type = text(d.disruption_type) as DisruptionType;
  return {
    decisionId: id,
    status: text(d.decision_status),
    scenarioId: text(d.scenario_id),
    scenarioName: currentScenarioName(text(d.scenario_name)),
    disruptionId,
    disruptionType: DISRUPTION_TYPES.includes(type) ? type : 'MATERIAL_DELAY',
    disruptionTitle: effects.length > 0 ? effects.map((e) => e.text).join('; ') : 'Production disruption',
    disruptionIssueKey: optText(d.jira_issue_key),
    plantId: text(d.plant_id),
    timezone: text(d.timezone) || 'UTC',
  };
}

export const actionIdOf = (decisionId: string, key: string) => stableId('ACTION', decisionId, key);

/** A proposal before owners, dates and issue keys are merged in, with its due time in UTC. */
interface Draft {
  key: string;
  type: ActionType;
  summary: string;
  description: string;
  dueUtc: string | null;
}

const LINES_SHOWN = 6;
const LATE_SHOWN = 3;

/** The action list, built from SQL alone. */
export async function draftActions(execute: Execute, ctx: DecisionContext): Promise<Draft[]> {
  const zone = ctx.timezone;
  const at = (utc: string) => formatPlantTime(utc, zone);
  const option = ctx.scenarioName;
  const drafts: Draft[] = [];

  // Late deliveries.
  const effects = (await readEffects(execute, [ctx.disruptionId])).get(ctx.disruptionId) ?? [];
  const delays = effects.flatMap((e) => (e.effect.type === 'DELAY_RECEIPT' && e.effect.deltaMinutes > 0 ? [{ ...e.effect, text: e.text }] : []));
  if (delays.length > 0) {
    const lines = await select<Row>(
      execute,
      'SELECT pl.purchase_order_line_id, pl.source_record_id, pl.purchase_order_id, pl.supplier_id, pl.open_qty, pl.expected_delivery_date, i.item_code, i.base_uom ' +
        `FROM core_purchase_order_line pl JOIN core_item i ON i.item_id = pl.item_id WHERE pl.purchase_order_line_id IN (${inList(delays.length)}) ORDER BY pl.source_record_id`,
      delays.map((d) => d.purchaseOrderLineId),
    );
    for (const delay of delays) {
      const line = lines.find((l) => text(l.purchase_order_line_id) === delay.purchaseOrderLineId);
      if (!line) continue;
      const expected = timeText(line.expected_delivery_date);
      const newTime = new Date(Date.parse(`${expected.replace(' ', 'T')}Z`) + delay.deltaMinutes * 60_000).toISOString().slice(0, 19).replace('T', ' ');
      const supplier = optText(line.supplier_id);
      drafts.push({
        key: `CONTACT_SUPPLIER:${delay.purchaseOrderLineId}`,
        type: 'CONTACT_SUPPLIER',
        summary: `Confirm the new arrival of ${text(line.source_record_id)} (${text(line.item_code)})${supplier ? ` with ${supplier}` : ''}`,
        description:
          `${delay.text}. It was expected ${at(expected)}; ${option} plans on ${at(newTime)}. ` +
          `Confirm that time with ${supplier ?? 'the supplier'} for purchase order ${text(line.purchase_order_id)} ` +
          `(${text(line.open_qty).replace(/\.?0+$/, '')} ${text(line.base_uom)} open), and tell planning if it moves again.`,
        dueUtc: expected,
      });
    }
  }

  // Operations that start at another time or on another machine than in the existing plan.
  const ops = await select<Row>(
    execute,
    'SELECT so.equipment_id, so.baseline_equipment_id, so.scheduled_start, so.baseline_start, po.order_number, ro.operation_code, ro.sequence_no, ' +
      'e.equipment_code, be.equipment_code AS baseline_code FROM schedule_operation so ' +
      'JOIN core_production_order po ON po.production_order_id = so.production_order_id ' +
      'LEFT JOIN core_routing_operation ro ON ro.routing_operation_id = so.routing_operation_id ' +
      'LEFT JOIN core_equipment e ON e.equipment_id = so.equipment_id LEFT JOIN core_equipment be ON be.equipment_id = so.baseline_equipment_id ' +
      'WHERE so.scenario_id = ? AND so.baseline_start IS NOT NULL AND (so.scheduled_start <> so.baseline_start OR NOT (so.equipment_id <=> so.baseline_equipment_id)) ' +
      'ORDER BY e.equipment_code, so.scheduled_start, po.order_number, so.schedule_operation_id LIMIT 500',
    [ctx.scenarioId],
  );
  const label = (o: Row) => `${text(o.order_number)}${o.sequence_no !== null && o.sequence_no !== undefined ? ` op ${text(o.sequence_no)}` : ''}${o.operation_code ? ` (${text(o.operation_code)})` : ''}`;
  const earliest = (rows: Row[]) => rows.map((o) => [timeText(o.scheduled_start), timeText(o.baseline_start)]).flat().sort()[0] ?? null;
  const more = (n: number) => (n > LINES_SHOWN ? ` And ${n - LINES_SHOWN} more.` : '');
  const moved = ops.filter((o) => optText(o.baseline_equipment_id) !== null && text(o.baseline_equipment_id) !== text(o.equipment_id));
  const shifted = ops.filter((o) => !moved.includes(o));

  const byMachine = new Map<string, Row[]>();
  for (const o of shifted) byMachine.set(text(o.equipment_id), [...(byMachine.get(text(o.equipment_id)) ?? []), o]);
  for (const [machineId, rows] of byMachine) {
    const code = optText(rows[0].equipment_code) ?? 'the machine';
    const before = [...rows].sort((a, b) => timeText(a.baseline_start).localeCompare(timeText(b.baseline_start))).map(label);
    const after = rows.map(label);
    const resequenced = before.some((l, i) => l !== after[i]);
    const n = rows.length;
    drafts.push({
      key: `UPDATE_SCHEDULE:${machineId}`,
      type: 'UPDATE_SCHEDULE',
      summary: `${resequenced ? 'Resequence' : 'Reschedule'} ${code}: ${n} operation${n === 1 ? '' : 's'} ${resequenced ? 'change order' : 'move'}`,
      description:
        `Run ${code} as planned in ${option}: ` +
        rows.slice(0, LINES_SHOWN).map((o) => `${label(o)} from ${at(timeText(o.scheduled_start))} (was ${at(timeText(o.baseline_start))})`).join('; ') +
        `.${more(n)}`,
      dueUtc: earliest(rows),
    });
  }

  const byPair = new Map<string, Row[]>();
  for (const o of moved) {
    const pair = `${text(o.baseline_equipment_id)}:${text(o.equipment_id)}`;
    byPair.set(pair, [...(byPair.get(pair) ?? []), o]);
  }
  for (const [pair, rows] of byPair) {
    const from = optText(rows[0].baseline_code) ?? 'its machine';
    const to = optText(rows[0].equipment_code) ?? 'another machine';
    const n = rows.length;
    drafts.push({
      key: `REASSIGN_MACHINE:${pair}`,
      type: 'REASSIGN_MACHINE',
      summary: `Move ${n} operation${n === 1 ? '' : 's'} from ${from} to ${to}`,
      description:
        `In ${option} these run on ${to} instead of ${from}: ` +
        rows.slice(0, LINES_SHOWN).map((o) => `${label(o)} from ${at(timeText(o.scheduled_start))}`).join('; ') +
        `.${more(n)} Check tooling and programs on ${to} first.`,
      dueUtc: earliest(rows),
    });
  }

  // Orders still late in the approved option.
  const [run] = await select<Row>(
    execute,
    "SELECT calculation_run_id FROM system_calculation_run WHERE scenario_id = ? AND run_status = 'COMPLETED' ORDER BY completed_at DESC, calculation_run_id LIMIT 1",
    [ctx.scenarioId],
  );
  if (run) {
    const late = await select<Row>(
      execute,
      'SELECT r.production_order_id, r.lateness_minutes, r.due_date, r.expected_completion, po.order_number, i.item_code FROM fact_order_delivery_risk r ' +
        'JOIN core_production_order po ON po.production_order_id = r.production_order_id JOIN core_item i ON i.item_id = po.item_id ' +
        `WHERE r.calculation_run_id = ? AND r.lateness_minutes > 0 ORDER BY r.lateness_minutes DESC, po.order_number LIMIT ${LATE_SHOWN}`,
      [text(run.calculation_run_id)],
    );
    for (const o of late) {
      const minutes = Number(o.lateness_minutes);
      drafts.push({
        key: `EXPEDITE_ORDER:${text(o.production_order_id)}`,
        type: 'EXPEDITE_ORDER',
        summary: `Expedite ${text(o.order_number)} (${text(o.item_code)}): ${minutes.toLocaleString('en-US')} minutes late in ${option.split(' · ')[0]}`,
        description:
          `${text(o.order_number)} is due ${at(timeText(o.due_date))}${optText(o.expected_completion) ? ` and finishes ${at(timeText(o.expected_completion))}` : ''} in ${option}. ` +
          'Find time to bring it forward, or agree a new date with the customer.',
        dueUtc: timeText(o.due_date),
      });
    }
  }
  return drafts.slice(0, MAX_ACTIONS);
}

/** The planner's list: the drafts with what was saved for them (owner, due date, issue key). */
export async function proposeActions(execute: Execute, ctx: DecisionContext): Promise<ActionProposal[]> {
  const drafts = await draftActions(execute, ctx);
  const saved = await savedActions(execute, ctx.decisionId);
  return drafts.map((d) => {
    const row = saved.get(actionIdOf(ctx.decisionId, d.key));
    return {
      key: d.key,
      type: d.type,
      summary: d.summary,
      description: d.description,
      dueDate: row ? dueDateOf(row.due_date, ctx.timezone) : dueDateOf(d.dueUtc, ctx.timezone),
      ownerId: row ? optText(row.owner_id) : null,
      jiraIssueKey: row ? optText(row.jira_issue_key) : null,
    };
  });
}

export async function savedActions(execute: Execute, decisionId: string): Promise<Map<string, Row>> {
  const rows = await select<Row>(execute, `SELECT ${ACTION_FIELDS} FROM action_record WHERE decision_id = ? ORDER BY created_at, action_id`, [decisionId]);
  return new Map(rows.map((r) => [text(r.action_id), r]));
}

/** A plant-local date from the screen (YYYY-MM-DD) as the UTC time of that day's midnight, for SQL. */
export function dueToUtc(date: string, timezone: string): string | undefined {
  const utc = plantTimeToUtc(date, '00:00', timezone);
  return utc ? `${utc}:00` : undefined;
}
