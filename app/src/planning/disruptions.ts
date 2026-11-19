// Recording a disruption from the planner's form: checks every value and every ID against this
// installation's core data, then writes the effect and the disruption, and starts the engine run.
//
// Forge SQL has no transactions, so each statement is safe on its own and the parent row is the marker
// that makes the rest visible: the effect is written first and the disruption row last, so a half
// written disruption is never listed. The numbers in an effect come from the planner's form, never from
// a model, and the account comes from the Forge context, never from the request.

import { formatDecimal, fromSql, type Decimal4 } from '../data/decimal';
import { insertRows, select, type Execute } from '../data/db';
import { newId } from '../data/ids';
import { sqlTime, toMinutes } from '../engine/time';
import type { Effect, Minutes } from '../engine/types';
import { DISRUPTION_TYPES, type DisruptionType, type RecordDisruptionRequest, type SaveResult } from '../shared/planning';
import { formatWindow } from '../shared/format';
import { createScenarioSet, type PushScenarioRun } from './scenarios';
import { nowText, optText, parseId, parsePositiveQty, parseTime, parseWhole, text, timeText, type Row } from './values';

/** One effect as stored, with the codes the screens and titles show. */
export interface StoredEffect {
  effectId: string;
  effect: Effect;
  /** "POL-3001 (HSG-200) 1,080 minutes late". */
  text: string;
}

const MAX_DELAY_MINUTES = 60 * 24 * 60; // 60 days, either way
const MAX_DESCRIPTION = 2_000;
const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,30}-[1-9]\d{0,9}$/;

type Checked = {
  plantId: string;
  type: DisruptionType;
  effect: Effect;
  affected: { entityType: string; entityId: string };
  targetEntityType: string;
  startTime: Minutes | null;
  expectedResolution: Minutes | null;
  jiraIssueKey: string | null;
  description: string | null;
};

const refuse = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** Checks the form. Every ID must exist in this installation, in the chosen plant. */
export async function checkDisruption(execute: Execute, input: unknown): Promise<Checked | { ok: false; message: string }> {
  const r = (typeof input === 'object' && input !== null ? input : {}) as Partial<RecordDisruptionRequest>;
  const plantId = parseId(r.plantId);
  if (!plantId || (await select<Row>(execute, 'SELECT plant_id FROM core_plant WHERE plant_id = ?', [plantId])).length === 0) {
    return refuse('Choose a plant.');
  }
  const type = DISRUPTION_TYPES.find((t) => t === r.type);
  if (!type) return refuse('Choose what happened.');

  const jiraIssueKey = r.jiraIssueKey === undefined || r.jiraIssueKey === '' ? null : typeof r.jiraIssueKey === 'string' ? r.jiraIssueKey.trim().toUpperCase() : '';
  if (jiraIssueKey !== null && !JIRA_KEY.test(jiraIssueKey)) return refuse('The Jira issue key should look like OPS-123.');
  const description = typeof r.description === 'string' && r.description.trim() !== '' ? r.description.trim() : null;
  if (description !== null && description.length > MAX_DESCRIPTION) return refuse(`Keep the description under ${MAX_DESCRIPTION.toLocaleString('en-US')} characters.`);

  const common = { plantId, type, jiraIssueKey, description };
  switch (type) {
    case 'MATERIAL_DELAY': {
      const id = parseId(r.purchaseOrderLineId);
      const found = id
        ? await select<Row>(
            execute,
            "SELECT purchase_order_line_id FROM core_purchase_order_line WHERE purchase_order_line_id = ? AND plant_id = ? AND status IN ('OPEN', 'PARTIALLY_RECEIVED')",
            [id, plantId],
          )
        : [];
      if (!id || found.length === 0) return refuse('Choose the purchase order line that is late.');
      const delta = parseWhole(r.deltaMinutes, -MAX_DELAY_MINUTES, MAX_DELAY_MINUTES);
      if (delta === undefined || delta === 0) return refuse('Enter the delay in whole minutes (negative if it arrives early), up to 60 days.');
      return {
        ...common,
        effect: { type: 'DELAY_RECEIPT', purchaseOrderLineId: id, deltaMinutes: delta },
        affected: { entityType: 'PURCHASE_ORDER_LINE', entityId: id },
        targetEntityType: 'PURCHASE_ORDER_LINE',
        startTime: null,
        expectedResolution: null,
      };
    }
    case 'EQUIPMENT_FAILURE': {
      const id = parseId(r.equipmentId);
      const found = id ? await select<Row>(execute, 'SELECT equipment_id FROM core_equipment WHERE equipment_id = ? AND plant_id = ?', [id, plantId]) : [];
      if (!id || found.length === 0) return refuse('Choose the machine that is down.');
      const start = parseTime(r.windowStart);
      if (start === undefined) return refuse('Enter when the machine went down.');
      const end = r.windowEnd === undefined || r.windowEnd === '' ? null : parseTime(r.windowEnd);
      if (end === undefined) return refuse('Enter when the machine is expected back, or leave it empty.');
      if (end !== null && end <= start) return refuse('The machine must be back after it went down.');
      return {
        ...common,
        effect: { type: 'EQUIPMENT_UNAVAILABLE', equipmentId: id, start, end },
        affected: { entityType: 'EQUIPMENT', entityId: id },
        targetEntityType: 'EQUIPMENT',
        startTime: start,
        expectedResolution: end,
      };
    }
    case 'QUALITY_HOLD': {
      const id = parseId(r.itemId);
      const found = id ? await select<Row>(execute, 'SELECT item_id FROM core_item WHERE item_id = ?', [id]) : [];
      if (!id || found.length === 0) return refuse('Choose the item on hold.');
      const qty = parsePositiveQty(r.qty);
      if (qty === undefined) return refuse('Enter the quantity on hold, a number above 0 with at most 4 decimal places.');
      return {
        ...common,
        effect: { type: 'QUALITY_BLOCK', itemId: id, qty, locationId: null },
        affected: { entityType: 'ITEM', entityId: id },
        targetEntityType: 'ITEM',
        startTime: null,
        expectedResolution: null,
      };
    }
    case 'PRIORITY_CHANGE': {
      const id = parseId(r.orderId);
      const found = id
        ? await select<Row>(execute, 'SELECT production_order_id FROM core_production_order WHERE production_order_id = ? AND plant_id = ?', [id, plantId])
        : [];
      if (!id || found.length === 0) return refuse('Choose the production order.');
      const priority = parseWhole(r.newPriority, 1, 99);
      if (priority === undefined) return refuse('Enter the new priority, a whole number from 1 (highest) to 99.');
      return {
        ...common,
        effect: { type: 'PRIORITY_CHANGE', orderId: id, newPriority: priority },
        affected: { entityType: 'ORDER', entityId: id },
        targetEntityType: 'PRODUCTION_ORDER',
        startTime: null,
        expectedResolution: null,
      };
    }
  }
}

const EFFECT_COLUMNS = [
  'effect_id', 'disruption_id', 'plant_id', 'effect_type', 'target_entity_type', 'target_entity_id', 'delta_minutes', 'window_start',
  'window_end', 'qty', 'location_id', 'new_priority', 'status', 'created_by', 'created_at',
] as const;

const DISRUPTION_COLUMNS = [
  'disruption_id', 'plant_id', 'disruption_type', 'source_system', 'source_record_id', 'jira_issue_key', 'affected_entity_type',
  'affected_entity_id', 'start_time', 'expected_resolution', 'description', 'status', 'created_by', 'created_at',
] as const;

export function effectTarget(effect: Effect): string {
  switch (effect.type) {
    case 'DELAY_RECEIPT':
      return effect.purchaseOrderLineId;
    case 'EQUIPMENT_UNAVAILABLE':
      return effect.equipmentId;
    case 'QUALITY_BLOCK':
      return effect.itemId;
    case 'PRIORITY_CHANGE':
      return effect.orderId;
  }
}

/** Records the disruption and queues its scenarios. */
export async function recordDisruption(
  execute: Execute,
  input: unknown,
  accountId: string | null,
  now: Date,
  push: PushScenarioRun,
): Promise<SaveResult> {
  if (!accountId) return refuse('Qorren could not tell who you are. Reload the page and try again.');
  const checked = await checkDisruption(execute, input);
  if ('ok' in checked) return checked;

  const disruptionId = newId();
  const effectId = newId();
  const at = nowText(now);
  const e = checked.effect;
  await insertRows(execute, 'disruption_effect', EFFECT_COLUMNS, [
    [
      effectId,
      disruptionId,
      checked.plantId,
      e.type,
      checked.targetEntityType,
      effectTarget(e),
      e.type === 'DELAY_RECEIPT' ? e.deltaMinutes : null,
      e.type === 'EQUIPMENT_UNAVAILABLE' ? sqlTime(e.start) : null,
      e.type === 'EQUIPMENT_UNAVAILABLE' && e.end !== null ? sqlTime(e.end) : null,
      e.type === 'QUALITY_BLOCK' ? formatDecimal(e.qty) : null,
      null,
      e.type === 'PRIORITY_CHANGE' ? e.newPriority : null,
      'ACTIVE',
      accountId,
      at,
    ],
  ]);
  // The disruption row last: it makes the effect part of something listed.
  await insertRows(execute, 'operational_disruption', DISRUPTION_COLUMNS, [
    [
      disruptionId,
      checked.plantId,
      checked.type,
      'MANUAL',
      null,
      checked.jiraIssueKey,
      checked.affected.entityType,
      checked.affected.entityId,
      checked.startTime !== null ? sqlTime(checked.startTime) : at,
      checked.expectedResolution !== null ? sqlTime(checked.expectedResolution) : null,
      checked.description,
      'OPEN',
      accountId,
      at,
    ],
  ]);
  await createScenarioSet(execute, { disruptionId, plantId: checked.plantId, effectIds: [effectId], accountId, now }, push);
  return { ok: true, id: disruptionId };
}

/** The disruption's active effects in the order they were recorded, with codes for the screens. */
export async function readEffects(execute: Execute, disruptionIds: string[]): Promise<Map<string, StoredEffect[]>> {
  const result = new Map<string, StoredEffect[]>();
  if (disruptionIds.length === 0) return result;
  const rows = await select<Row>(
    execute,
    'SELECT e.effect_id, e.disruption_id, e.effect_type, e.target_entity_id, e.delta_minutes, e.window_start, e.window_end, e.qty, e.location_id, e.new_priority, ' +
      'pl.source_record_id AS pol_code, pi.item_code AS pol_item_code, eq.equipment_code, it.item_code, po.order_number, p.timezone ' +
      'FROM disruption_effect e ' +
      'LEFT JOIN operational_disruption d ON d.disruption_id = e.disruption_id LEFT JOIN core_plant p ON p.plant_id = d.plant_id ' +
      'LEFT JOIN core_purchase_order_line pl ON e.effect_type = ? AND pl.purchase_order_line_id = e.target_entity_id ' +
      'LEFT JOIN core_item pi ON pi.item_id = pl.item_id ' +
      'LEFT JOIN core_equipment eq ON e.effect_type = ? AND eq.equipment_id = e.target_entity_id ' +
      'LEFT JOIN core_item it ON e.effect_type = ? AND it.item_id = e.target_entity_id ' +
      'LEFT JOIN core_production_order po ON e.effect_type = ? AND po.production_order_id = e.target_entity_id ' +
      `WHERE e.status = 'ACTIVE' AND e.disruption_id IN (${disruptionIds.map(() => '?').join(', ')}) ` +
      'ORDER BY e.disruption_id, e.created_at, e.effect_id',
    ['DELAY_RECEIPT', 'EQUIPMENT_UNAVAILABLE', 'QUALITY_BLOCK', 'PRIORITY_CHANGE', ...disruptionIds],
  );
  for (const r of rows) {
    const stored = toStoredEffect(r);
    if (!stored) continue;
    const id = text(r.disruption_id);
    result.set(id, [...(result.get(id) ?? []), stored]);
  }
  return result;
}

function toStoredEffect(r: Row): StoredEffect | null {
  const target = text(r.target_entity_id);
  const effectId = text(r.effect_id);
  switch (text(r.effect_type)) {
    case 'DELAY_RECEIPT': {
      const delta = Number(r.delta_minutes);
      const code = `${optText(r.pol_code) ?? target}${r.pol_item_code ? ` (${text(r.pol_item_code)})` : ''}`;
      const amount = `${Math.abs(delta).toLocaleString('en-US')} minute${Math.abs(delta) === 1 ? '' : 's'}`;
      return { effectId, effect: { type: 'DELAY_RECEIPT', purchaseOrderLineId: target, deltaMinutes: delta }, text: `${code} ${amount} ${delta >= 0 ? 'late' : 'early'}` };
    }
    case 'EQUIPMENT_UNAVAILABLE': {
      const start = toMinutesText(r.window_start);
      const end = r.window_end === null || r.window_end === undefined ? null : toMinutesText(r.window_end);
      const code = optText(r.equipment_code) ?? target;
      const window = formatWindow(timeText(r.window_start), end === null ? null : timeText(r.window_end), optText(r.timezone) ?? 'UTC');
      return {
        effectId,
        effect: { type: 'EQUIPMENT_UNAVAILABLE', equipmentId: target, start, end },
        text: `${code} down ${window}`,
      };
    }
    case 'QUALITY_BLOCK': {
      const qty: Decimal4 = fromSql(r.qty);
      return {
        effectId,
        effect: { type: 'QUALITY_BLOCK', itemId: target, qty, locationId: optText(r.location_id) },
        text: `${formatDecimal(qty).replace(/\.?0+$/, '')} of ${optText(r.item_code) ?? target} on quality hold`,
      };
    }
    case 'PRIORITY_CHANGE': {
      const priority = Number(r.new_priority);
      return { effectId, effect: { type: 'PRIORITY_CHANGE', orderId: target, newPriority: priority }, text: `${optText(r.order_number) ?? target} to priority ${priority}` };
    }
    default:
      return null;
  }
}

function toMinutesText(v: unknown): Minutes {
  return toMinutes(timeText(v));
}
