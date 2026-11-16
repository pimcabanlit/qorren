// Phase 4, task 7: memory of similar past decisions (data dictionary, "Similar past decisions").
//
// Code, not the model, decides which past decisions are like an open disruption. Candidates are the
// other disruptions of the same plant with an approved option (APPROVED or MODIFIED). Each is scored
// by its closest effect:
//
//   3  the same effect type on the same target: the same purchase order line, machine, item or order
//   2  the same effect type on a target that shares the supplier or the item (a late receipt), the
//      work center (a machine down) or the item (a priority change)
//   1  the same disruption type only
//
// and listed highest score first, then newest decision first, at most 5. Each result carries what was
// decided as it was then: the approved scenario (computed scenarios never change, so its KPIs are the
// figures the planner saw), the rationale, the follow-up actions with their last known status, and the
// decision record page. No outcome is invented: open actions are counted and shown as open.

import { inList, select, type Execute } from '../data/db';
import { formatDecimal } from '../data/decimal';
import { KPI_NAMES, KPI_UNITS, type Effect } from '../engine/types';
import type { DisruptionType, SimilarDecision } from '../shared/planning';
import { decisionViews } from './decisions';
import { effectTarget, readEffects, type StoredEffect } from './disruptions';
import { readKpis } from './scenarios';
import { optText, parseId, text, type Row } from './values';

export const SIMILAR_SHOWN = 5;
/** Decisions looked at, newest first: enough for a plant's history in the MVP, and bounded. */
const CANDIDATES_READ = 200;

/** What an effect's target shares with others, read once for the effects being compared. */
export interface EffectFacts {
  type: Effect['type'];
  target: string;
  /** Codes for the match text: the line, machine, item or order itself. */
  targetCode: string;
  supplier: string | null;
  itemId: string | null;
  itemCode: string | null;
  workCenterId: string | null;
  workCenterCode: string | null;
}

async function readFacts(execute: Execute, effects: StoredEffect[]): Promise<Map<string, EffectFacts>> {
  const ids = (type: Effect['type']) => [...new Set(effects.filter((e) => e.effect.type === type).map((e) => effectTarget(e.effect)))];
  const lines = ids('DELAY_RECEIPT');
  const machines = ids('EQUIPMENT_UNAVAILABLE');
  const items = ids('QUALITY_BLOCK');
  const orders = ids('PRIORITY_CHANGE');
  const lineRows = lines.length
    ? await select<Row>(
        execute,
        'SELECT pl.purchase_order_line_id AS id, pl.source_record_id AS code, pl.supplier_id, pl.item_id, i.item_code FROM core_purchase_order_line pl ' +
          `LEFT JOIN core_item i ON i.item_id = pl.item_id WHERE pl.purchase_order_line_id IN (${inList(lines.length)}) ORDER BY pl.purchase_order_line_id`,
        lines,
      )
    : [];
  const machineRows = machines.length
    ? await select<Row>(
        execute,
        'SELECT e.equipment_id AS id, e.equipment_code AS code, e.work_center_id, w.work_center_code FROM core_equipment e ' +
          `LEFT JOIN core_work_center w ON w.work_center_id = e.work_center_id WHERE e.equipment_id IN (${inList(machines.length)}) ORDER BY e.equipment_id`,
        machines,
      )
    : [];
  const itemRows = items.length
    ? await select<Row>(execute, `SELECT item_id AS id, item_code AS code FROM core_item WHERE item_id IN (${inList(items.length)}) ORDER BY item_id`, items)
    : [];
  const orderRows = orders.length
    ? await select<Row>(
        execute,
        'SELECT po.production_order_id AS id, po.order_number AS code, po.item_id, i.item_code FROM core_production_order po ' +
          `LEFT JOIN core_item i ON i.item_id = po.item_id WHERE po.production_order_id IN (${inList(orders.length)}) ORDER BY po.production_order_id`,
        orders,
      )
    : [];
  const out = new Map<string, EffectFacts>();
  const base = (type: Effect['type'], r: Row): EffectFacts => ({
    type,
    target: text(r.id),
    targetCode: text(r.code),
    supplier: null,
    itemId: null,
    itemCode: null,
    workCenterId: null,
    workCenterCode: null,
  });
  for (const r of lineRows) out.set(`DELAY_RECEIPT:${text(r.id)}`, { ...base('DELAY_RECEIPT', r), supplier: optText(r.supplier_id), itemId: optText(r.item_id), itemCode: optText(r.item_code) });
  for (const r of machineRows) {
    out.set(`EQUIPMENT_UNAVAILABLE:${text(r.id)}`, { ...base('EQUIPMENT_UNAVAILABLE', r), workCenterId: optText(r.work_center_id), workCenterCode: optText(r.work_center_code) });
  }
  for (const r of itemRows) out.set(`QUALITY_BLOCK:${text(r.id)}`, { ...base('QUALITY_BLOCK', r), itemId: text(r.id), itemCode: text(r.code) });
  for (const r of orderRows) out.set(`PRIORITY_CHANGE:${text(r.id)}`, { ...base('PRIORITY_CHANGE', r), itemId: optText(r.item_id), itemCode: optText(r.item_code) });
  return out;
}

const TARGET_WORDS: Record<Effect['type'], string> = {
  DELAY_RECEIPT: 'purchase order line',
  EQUIPMENT_UNAVAILABLE: 'machine',
  QUALITY_BLOCK: 'item',
  PRIORITY_CHANGE: 'order',
};

/** The score of one effect against another, and why, or null when they don't match at 2 or 3. */
export function scoreEffects(a: EffectFacts, b: EffectFacts): { score: 2 | 3; match: string } | null {
  if (a.type !== b.type) return null;
  if (a.target === b.target) return { score: 3, match: `Same ${TARGET_WORDS[a.type]} (${a.targetCode})` };
  switch (a.type) {
    case 'DELAY_RECEIPT':
      if (a.supplier !== null && a.supplier === b.supplier) return { score: 2, match: `Same supplier (${a.supplier})` };
      if (a.itemId !== null && a.itemId === b.itemId) return { score: 2, match: `Same item (${a.itemCode ?? a.itemId})` };
      return null;
    case 'EQUIPMENT_UNAVAILABLE':
      return a.workCenterId !== null && a.workCenterId === b.workCenterId ? { score: 2, match: `Same work center (${a.workCenterCode ?? a.workCenterId})` } : null;
    case 'PRIORITY_CHANGE':
      return a.itemId !== null && a.itemId === b.itemId ? { score: 2, match: `Same item (${a.itemCode ?? a.itemId})` } : null;
    case 'QUALITY_BLOCK':
      // An item is its own target, so a different item shares nothing at this level.
      return null;
  }
}

const factsOf = (facts: Map<string, EffectFacts>, e: StoredEffect) => facts.get(`${e.effect.type}:${effectTarget(e.effect)}`);

/** Up to 5 past decisions like this disruption, scored in code. Empty for an unknown disruption. */
export async function findSimilarDecisions(execute: Execute, disruptionId: unknown): Promise<SimilarDecision[]> {
  const id = parseId(disruptionId);
  if (!id) return [];
  const [d] = await select<Row>(
    execute,
    'SELECT d.disruption_id, d.plant_id, d.disruption_type, p.timezone FROM operational_disruption d LEFT JOIN core_plant p ON p.plant_id = d.plant_id WHERE d.disruption_id = ?',
    [id],
  );
  if (!d) return [];
  const plantId = text(d.plant_id);
  const timezone = text(d.timezone) || 'UTC';

  // The newest approval of each other disruption in the plant.
  const decided = await select<Row>(
    execute,
    'SELECT dr.decision_id, dr.scenario_id, dr.decision_status, dr.decision_rationale, dr.decided_by, dr.decided_at, s.scenario_name, s.strategy, s.trigger_reference_id ' +
      'FROM decision_record dr JOIN schedule_scenario s ON s.scenario_id = dr.scenario_id ' +
      "WHERE s.plant_id = ? AND dr.decision_status IN ('APPROVED', 'MODIFIED') AND s.trigger_reference_id <> ? " +
      `ORDER BY dr.decided_at DESC, dr.decision_id DESC LIMIT ${CANDIDATES_READ}`,
    [plantId, id],
  );
  const latest = new Map<string, Row>();
  for (const r of decided) if (!latest.has(text(r.trigger_reference_id))) latest.set(text(r.trigger_reference_id), r);
  if (latest.size === 0) return [];

  const candidateIds = [...latest.keys()];
  const disruptions = await select<Row>(
    execute,
    `SELECT disruption_id, disruption_type, jira_issue_key FROM operational_disruption WHERE plant_id = ? AND disruption_id IN (${inList(candidateIds.length)}) ORDER BY disruption_id`,
    [plantId, ...candidateIds],
  );
  const effects = await readEffects(execute, [id, ...candidateIds]);
  const mine = effects.get(id) ?? [];
  const facts = await readFacts(execute, [...effects.values()].flat());

  const scored: Array<{ row: Row; decision: Row; score: 1 | 2 | 3; match: string; title: string }> = [];
  for (const row of disruptions) {
    const other = effects.get(text(row.disruption_id)) ?? [];
    let best: { score: 1 | 2 | 3; match: string } | null = text(row.disruption_type) === text(d.disruption_type) ? { score: 1, match: 'Same kind of disruption' } : null;
    for (const a of mine) {
      for (const b of other) {
        const fa = factsOf(facts, a);
        const fb = factsOf(facts, b);
        const s = fa && fb ? scoreEffects(fa, fb) : null;
        if (s && (!best || s.score > best.score)) best = s;
      }
    }
    if (!best) continue;
    scored.push({ row, decision: latest.get(text(row.disruption_id))!, ...best, title: other.length > 0 ? other.map((e) => e.text).join('; ') : 'No active effects' });
  }
  scored.sort(
    (x, y) =>
      y.score - x.score ||
      text(y.decision.decided_at).localeCompare(text(x.decision.decided_at)) ||
      text(y.decision.decision_id).localeCompare(text(x.decision.decision_id)),
  );
  const shown = scored.slice(0, SIMILAR_SHOWN);
  if (shown.length === 0) return [];

  const views = await decisionViews(execute, shown.map((s) => s.decision), timezone);
  const kpis = await readKpis(execute, shown.map((s) => text(s.decision.scenario_id)));
  return shown.map((s, i) => {
    const view = views[i];
    const k = kpis.get(text(s.decision.scenario_id));
    return {
      disruptionId: text(s.row.disruption_id),
      type: text(s.row.disruption_type) as DisruptionType,
      title: s.title,
      jiraIssueKey: optText(s.row.jira_issue_key),
      score: s.score,
      match: s.match,
      strategy: optText(s.decision.strategy),
      kpis: k ? KPI_NAMES.map((name) => ({ name, value: formatDecimal(k.kpis[name]), unit: KPI_UNITS[name], kpiId: k.ids.get(name) ?? null })) : [],
      openActions: view.actions.filter((a) => a.status !== 'COMPLETED' && a.status !== 'CANCELLED').length,
      decision: view,
    };
  });
}
