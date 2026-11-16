// Finding the disruption an agent action is about. The agent may pass what the planner said: Qorren's
// disruption ID, a Jira issue key (the disruption's issue, or one of its action issues), or a code from
// the plant (a purchase order line such as POL-3001, a machine, an item or an order number), which
// means the newest open disruption on it. With no input, the Jira issue the planner is viewing (from
// the action's context, set by Rovo, not by the model) is used. Every value is checked against this
// installation's rows; nothing the model passes is trusted as an ID.

import { select, type Execute } from '../data/db';
import { optText, parseId, text, type Row } from '../planning/values';

export interface DisruptionRef {
  disruptionId: string;
  plantId: string;
  timezone: string;
  type: string;
  jiraIssueKey: string | null;
}

export type Resolved = { ok: true; d: DisruptionRef } | { ok: false; message: string };

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,30}-[1-9]\d{0,9}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;

async function byId(execute: Execute, id: string): Promise<DisruptionRef | null> {
  const [d] = await select<Row>(
    execute,
    'SELECT d.disruption_id, d.plant_id, d.disruption_type, d.jira_issue_key, p.timezone FROM operational_disruption d LEFT JOIN core_plant p ON p.plant_id = d.plant_id WHERE d.disruption_id = ?',
    [id],
  );
  return d
    ? { disruptionId: text(d.disruption_id), plantId: text(d.plant_id), timezone: text(d.timezone) || 'UTC', type: text(d.disruption_type), jiraIssueKey: optText(d.jira_issue_key) }
    : null;
}

async function byIssueKey(execute: Execute, key: string): Promise<string | null> {
  const [typed] = await select<Row>(execute, 'SELECT disruption_id FROM operational_disruption WHERE jira_issue_key = ? ORDER BY created_at DESC, disruption_id DESC LIMIT 1', [key]);
  if (typed) return text(typed.disruption_id);
  const [mapped] = await select<Row>(
    execute,
    "SELECT entity_type, internal_id FROM system_integration_mapping WHERE entity_type IN ('DISRUPTION', 'ACTION') AND target_system = 'JIRA' AND source_system = 'JIRA' " +
      'AND external_id = ? ORDER BY entity_type DESC, created_at DESC, mapping_id LIMIT 1',
    [key],
  );
  if (!mapped) return null;
  if (text(mapped.entity_type) === 'DISRUPTION') return text(mapped.internal_id);
  const [owner] = await select<Row>(
    execute,
    'SELECT s.trigger_reference_id FROM action_record a JOIN decision_record d ON d.decision_id = a.decision_id JOIN schedule_scenario s ON s.scenario_id = d.scenario_id WHERE a.action_id = ?',
    [text(mapped.internal_id)],
  );
  return optText(owner?.trigger_reference_id);
}

/** The newest disruption with an active effect on the line, machine, item or order with this code. */
async function byCode(execute: Execute, code: string): Promise<string | null> {
  const [row] = await select<Row>(
    execute,
    'SELECT d.disruption_id FROM operational_disruption d JOIN disruption_effect e ON e.disruption_id = d.disruption_id ' +
      "LEFT JOIN core_purchase_order_line pl ON e.effect_type = 'DELAY_RECEIPT' AND pl.purchase_order_line_id = e.target_entity_id " +
      "LEFT JOIN core_equipment eq ON e.effect_type = 'EQUIPMENT_UNAVAILABLE' AND eq.equipment_id = e.target_entity_id " +
      "LEFT JOIN core_item it ON e.effect_type = 'QUALITY_BLOCK' AND it.item_id = e.target_entity_id " +
      "LEFT JOIN core_production_order po ON e.effect_type = 'PRIORITY_CHANGE' AND po.production_order_id = e.target_entity_id " +
      "WHERE e.status = 'ACTIVE' AND (pl.source_record_id = ? OR eq.equipment_code = ? OR it.item_code = ? OR po.order_number = ?) " +
      "ORDER BY CASE WHEN d.status = 'OPEN' THEN 0 ELSE 1 END, d.created_at DESC, d.disruption_id DESC LIMIT 1",
    [code, code, code, code],
  );
  return optText(row?.disruption_id);
}

/** The disruption named by `input`, or by the viewed issue when `input` is empty. */
export async function resolveDisruption(execute: Execute, input: unknown, contextIssueKey: unknown): Promise<Resolved> {
  const raw = typeof input === 'string' ? input.trim() : typeof input === 'number' ? String(input) : '';
  const fromContext = typeof contextIssueKey === 'string' && ISSUE_KEY.test(contextIssueKey) ? contextIssueKey : null;
  const missing = (what: string): Resolved => ({
    ok: false,
    message: `Qorren has no disruption for ${what}. Ask the planner which disruption they mean, or, if it isn't recorded yet, use propose-disruption to prepare the form. If you need to know how late it is, ask without suggesting a figure.`,
  });
  if (raw === '') {
    if (!fromContext) return { ok: false, message: 'Say which disruption: its Jira issue key, or the purchase order line, machine, item or order it is about.' };
    const id = await byIssueKey(execute, fromContext);
    const d = id ? await byId(execute, id) : null;
    return d ? { ok: true, d } : missing(`the issue being viewed (${fromContext})`);
  }
  const id = parseId(raw);
  if (id) {
    const direct = await byId(execute, id);
    if (direct) return { ok: true, d: direct };
  }
  const upper = raw.toUpperCase();
  if (ISSUE_KEY.test(upper)) {
    const fromKey = await byIssueKey(execute, upper);
    const d = fromKey ? await byId(execute, fromKey) : null;
    if (d) return { ok: true, d };
  }
  if (CODE.test(raw)) {
    const fromCode = (await byCode(execute, raw)) ?? (upper !== raw ? await byCode(execute, upper) : null);
    const d = fromCode ? await byId(execute, fromCode) : null;
    if (d) return { ok: true, d };
  }
  return missing(`"${raw.slice(0, 64)}"`);
}
