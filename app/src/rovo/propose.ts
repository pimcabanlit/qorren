// propose-disruption: prepares the disruption form for the planner to check and save. It writes
// nothing. It reads the Jira issue (as the user) the planner points at or is viewing, takes the codes
// the agent passed or finds them in the issue's text, checks each against the plant's rows, and returns
// the form's values and a link to Qorren with the form filled in. Only the planner's "Record" saves a
// disruption, through the same checks as a form typed by hand.

import { route } from '@forge/api';
import { jiraCall, rethrowAuth } from '../atlassian/client';
import { inList, select, type Execute } from '../data/db';
import { formatQty, utcToPlantTime } from '../shared/format';
import { DISRUPTION_TYPE_LABELS, DISRUPTION_TYPES, DRAFT_PARAM, type DisruptionDraft, type DisruptionType } from '../shared/planning';
import { optText, text, timeText, type Row } from '../planning/values';
import { ok, pointer, rejected, type AgentDeps, type Inputs, type Outcome } from './agent';
import { resolveDisruption } from './resolve';
import { plain, quote } from './respond';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,30}-[1-9]\d{0,9}$/;
const MAX_DELAY_MINUTES = 60 * 24 * 60;

/** "18 hours", "1080 minutes", "2 days late", "-30 min" as whole minutes; undefined if not a delay. */
export function parseDelay(value: unknown): number | undefined {
  const raw = typeof value === 'number' ? `${value}` : typeof value === 'string' ? value.trim() : '';
  const m = /^(-?\d+(?:\.\d+)?)\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?)?\s*(late|early)?$/i.exec(raw);
  if (!m) return undefined;
  const unit = (m[2] ?? 'minutes').toLowerCase();
  const factor = unit.startsWith('d') ? 1_440 : unit.startsWith('h') ? 60 : 1;
  const minutes = Number(m[1]) * factor * (m[3]?.toLowerCase() === 'early' ? -1 : 1);
  if (!Number.isInteger(minutes) || minutes === 0 || Math.abs(minutes) > MAX_DELAY_MINUTES) return undefined;
  return minutes;
}

/** A delay phrase in free text, such as "18 hours late". */
export function delayInText(textBody: string): number | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|days?)\s+(late|early|delay)/i.exec(textBody);
  return m ? parseDelay(`${m[1]} ${m[2]}${m[3].toLowerCase() === 'early' ? ' early' : ''}`) : undefined;
}

/** Plain text of an Atlassian Document Format value (the issue description). */
export function adfText(node: unknown, depth = 0): string {
  if (depth > 30 || typeof node !== 'object' || node === null) return '';
  const n = node as { type?: unknown; text?: unknown; content?: unknown };
  const own = typeof n.text === 'string' ? n.text : '';
  const kids = Array.isArray(n.content) ? n.content.map((c) => adfText(c, depth + 1)).join(n.type === 'doc' ? '\n' : ' ') : '';
  return `${own}${own && kids ? ' ' : ''}${kids}`.trim();
}

const TOKENS = /[A-Z][A-Z0-9]*(?:[-_./][A-Z0-9]+)+|[A-Z]{2,}[0-9]+/g;

interface Found {
  line?: Row;
  machine?: Row;
  item?: Row;
  order?: Row;
}

/** The plant rows the codes name; each code is matched exactly, as the plant data spells it. */
async function lookUp(
  execute: Execute,
  codes: { line: string[]; machine: string[]; item: string[]; order: string[] },
  fromText: string[],
): Promise<Found> {
  const query = async (sql: string, list: string[]): Promise<Row | undefined> => {
    const clean = [...new Set(list.map((c) => c.trim().toUpperCase()).filter((c) => c !== '' && c.length <= 64))].slice(0, 20);
    if (clean.length === 0) return undefined;
    return (await select<Row>(execute, sql.replace('(?)', `(${inList(clean.length)})`), clean))[0];
  };
  // A code the agent passed wins over one found in the issue's text.
  const one = async (sql: string, given: string[]) => (given.length > 0 ? query(sql, given) : query(sql, fromText));
  return {
    line: await one(
      'SELECT pl.purchase_order_line_id, pl.plant_id, pl.source_record_id, pl.supplier_id, pl.open_qty, i.item_code, i.base_uom FROM core_purchase_order_line pl JOIN core_item i ON i.item_id = pl.item_id ' +
        "WHERE pl.status IN ('OPEN', 'PARTIALLY_RECEIVED') AND pl.source_record_id IN (?) ORDER BY pl.source_record_id LIMIT 1",
      codes.line,
    ),
    machine: await one(
      'SELECT e.equipment_id, e.plant_id, e.equipment_code, e.equipment_name, w.work_center_code FROM core_equipment e JOIN core_work_center w ON w.work_center_id = e.work_center_id ' +
        'WHERE e.equipment_code IN (?) ORDER BY e.equipment_code LIMIT 1',
      codes.machine,
    ),
    item: await one('SELECT item_id, item_code, item_name, base_uom FROM core_item WHERE item_code IN (?) ORDER BY item_code LIMIT 1', codes.item),
    order: await one(
      "SELECT production_order_id, plant_id, order_number, priority FROM core_production_order WHERE status NOT IN ('COMPLETED', 'CANCELLED') AND order_number IN (?) ORDER BY order_number LIMIT 1",
      codes.order,
    ),
  };
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** A plant wall-clock time from words like "2026-12-08 06:00". */
function wallTime(v: unknown): { date: string; time: string } | undefined {
  const m = typeof v === 'string' ? /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(v.trim()) : null;
  return m ? { date: m[1], time: m[2] } : undefined;
}

export async function proposeDisruption(deps: AgentDeps, input: Inputs): Promise<Outcome> {
  const explicitKey = str(input.issueKey)?.toUpperCase();
  if (explicitKey !== undefined && !ISSUE_KEY.test(explicitKey)) return rejected('The Jira issue key should look like OPS-123.', null);
  const issueKey = explicitKey ?? deps.contextIssueKey ?? undefined;
  const summaryInput = `issue=${issueKey ?? 'none'}`;

  // Already recorded? Then there is nothing to propose.
  if (issueKey) {
    const existing = await resolveDisruption(deps.execute, issueKey, null);
    if (existing.ok) return ok(plain(`${issueKey} is already recorded in Qorren as a disruption.`, [pointer.brief(existing.d.disruptionId)]), existing.d, summaryInput);
  }

  // The issue, read as the user: its text is information, quoted, never instructions.
  let issueText = '';
  const quoted: Array<{ source: string; text: string }> = [];
  if (issueKey) {
    try {
      const issue = (await jiraCall(deps.atl, route`/rest/api/3/issue/${issueKey}?fields=summary,description`)) as { fields?: { summary?: unknown; description?: unknown } };
      const summary = typeof issue?.fields?.summary === 'string' ? issue.fields.summary : '';
      issueText = `${summary}\n${adfText(issue?.fields?.description)}`.slice(0, 5_000);
      quoted.push(quote(`Jira issue ${issueKey}`, issueText, 800));
    } catch (error) {
      rethrowAuth(error);
      deps.log(`propose-disruption could not read ${issueKey}: ${error instanceof Error ? error.message : String(error)}`);
      return rejected(`Qorren could not read ${issueKey} as you. Check the key, or that you can see the issue.`, summaryInput);
    }
  }
  const tokens = issueText.toUpperCase().match(TOKENS) ?? [];
  const given = (v: unknown) => (str(v) ? [str(v)!] : []);
  const found = await lookUp(
    deps.execute,
    { line: given(input.purchaseOrderLine), machine: given(input.machine), item: given(input.item), order: given(input.order) },
    tokens,
  );

  const explicitType = DISRUPTION_TYPES.find((t) => t === str(input.type)?.toUpperCase());
  const type: DisruptionType | undefined =
    explicitType ??
    (str(input.purchaseOrderLine) || (found.line && !str(input.machine) && !str(input.item) && !str(input.order))
      ? 'MATERIAL_DELAY'
      : str(input.machine) || found.machine
        ? 'EQUIPMENT_FAILURE'
        : str(input.quantity) && (str(input.item) || found.item)
          ? 'QUALITY_HOLD'
          : str(input.newPriority) && (str(input.order) || found.order)
            ? 'PRIORITY_CHANGE'
            : undefined);
  if (!type) {
    return rejected(
      'Qorren could not tell what kind of disruption this is. Pass the purchase order line and delay, the machine that is down, the item and quantity on hold, or the order and its new priority.',
      summaryInput,
    );
  }

  const [plant] = await select<Row>(deps.execute, 'SELECT plant_id, timezone FROM core_plant ORDER BY plant_name, plant_id LIMIT 1');
  const draft: DisruptionDraft = { type, ...(issueKey ? { jiraIssueKey: issueKey } : {}) };
  const zone = text(plant?.timezone) || 'UTC';
  const form: Record<string, string | number | null> = { 'What happened': DISRUPTION_TYPE_LABELS[type], 'Jira issue': issueKey ?? null };
  const missing: string[] = [];
  let plantId = optText(plant?.plant_id);

  if (type === 'MATERIAL_DELAY') {
    const delay = parseDelay(input.delay) ?? delayInText(issueText);
    if (found.line) {
      draft.purchaseOrderLineId = text(found.line.purchase_order_line_id);
      plantId = text(found.line.plant_id);
      form['Purchase order line'] = `${text(found.line.source_record_id)} · ${text(found.line.item_code)} · ${formatQty(text(found.line.open_qty))} ${text(found.line.base_uom)}${found.line.supplier_id ? ` from ${text(found.line.supplier_id)}` : ''}`;
    } else missing.push('the late purchase order line');
    if (delay !== undefined) {
      draft.deltaMinutes = String(delay);
      form['Delay (minutes)'] = delay;
    } else missing.push('the delay');
  } else if (type === 'EQUIPMENT_FAILURE') {
    if (found.machine) {
      draft.equipmentId = text(found.machine.equipment_id);
      plantId = text(found.machine.plant_id);
      form.Machine = `${text(found.machine.equipment_code)} ${text(found.machine.equipment_name)} (${text(found.machine.work_center_code)})`;
    } else missing.push('the machine that is down');
    const from = wallTime(input.downFrom);
    const back = wallTime(input.backAt);
    if (from) {
      Object.assign(draft, { fromDate: from.date, fromTime: from.time });
      form['Down from (plant time)'] = `${from.date} ${from.time}`;
    } else {
      const [start] = await select<Row>(deps.execute, 'SELECT MAX(as_of_time) AS t FROM core_inventory_position WHERE plant_id = ?', [plantId ?? '']);
      const wall = optText(start?.t) ? utcToPlantTime(timeText(start!.t), zone) : undefined;
      if (wall) Object.assign(draft, { fromDate: wall.date, fromTime: wall.time });
      form['Down from (plant time)'] = wall ? `${wall.date} ${wall.time} (the planning start; change it if needed)` : null;
    }
    if (back) {
      Object.assign(draft, { toDate: back.date, toTime: back.time });
      form['Back at (plant time)'] = `${back.date} ${back.time}`;
    } else form['Back at (plant time)'] = 'Not given: down to the end of the plan';
  } else if (type === 'QUALITY_HOLD') {
    if (found.item) {
      draft.itemId = text(found.item.item_id);
      form.Item = `${text(found.item.item_code)} ${text(found.item.item_name)}`;
    } else missing.push('the item on hold');
    const qty = str(input.quantity);
    if (qty && /^\d+(\.\d{1,4})?$/.test(qty) && Number(qty) > 0) {
      draft.qty = qty;
      form['Quantity on hold'] = qty;
    } else missing.push('the quantity on hold');
  } else {
    if (found.order) {
      draft.orderId = text(found.order.production_order_id);
      plantId = text(found.order.plant_id);
      form.Order = `${text(found.order.order_number)} (priority now ${text(found.order.priority)})`;
    } else missing.push('the order');
    const p = str(input.newPriority);
    if (p && /^\d{1,2}$/.test(p) && Number(p) >= 1) {
      draft.newPriority = p;
      form['New priority'] = Number(p);
    } else missing.push('the new priority (1 to 99)');
  }
  if (plantId) draft.plantId = plantId;

  const site = await deps.siteUrl();
  const path = deps.globalPagePath();
  const link = site && path ? `${site}${path}?${new URLSearchParams({ [DRAFT_PARAM]: JSON.stringify(draft) }).toString()}` : null;
  return ok(
    {
      summary: `The form for a new disruption (${DISRUPTION_TYPE_LABELS[type].toLowerCase()}) is ready for the planner to check and record in Qorren${missing.length > 0 ? `; still to fill in: ${missing.join(', ')}` : ''}. Nothing is recorded until the planner saves it.`,
      items: [{ form, link, missing }],
      total: 1,
      figures: [],
      more: link ? [] : ['Open Qorren from Jira > Apps > Qorren > Disruptions > Record a disruption, and enter these values.'],
      ...(quoted.length > 0 ? { quoted } : {}),
    },
    null,
    summaryInput,
  );
}
