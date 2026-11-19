// Reads for the Disruptions page. Every list is bounded and every query has an ORDER BY. Figures are
// shown only for COMPUTED scenarios: a scenario still COMPUTING (or killed halfway) shows its state and
// nothing else. The ranking is worked out here, at read time, with the engine's own rule.

import { inList, select, type Execute } from '../data/db';
import { formatDecimal } from '../data/decimal';
import { KPI_NAMES, KPI_UNITS } from '../engine/types';
import {
  currentRecommendationText,
  currentScenarioName,
  STALLED_AFTER_MINUTES,
  VIOLATIONS_SHOWN,
  WHAT_IF_LIMITS,
  type AffectedOrder,
  type DisruptionDetail,
  type DisruptionFormOptions,
  type DisruptionList,
  type DisruptionListItem,
  type DisruptionType,
  type ScenarioCard,
  type ScenarioState,
  type WhatIfOptions,
} from '../shared/planning';
import { readDecisions } from './decisions';
import { readEffects } from './disruptions';
import { changeFromRow, changeText, currentSetRoot, isComputed, isTrue, latestRun, rankableSet } from './scenarios';
import { optText, parseId, text, timeText, type Row } from './values';
import type { Change } from '../engine/types';

export const DISRUPTIONS_SHOWN = 50;
/** The list reads at most this many order violations, and orders in batches of this many. */
const LIST_ERRORS_READ = 5_000;
const ORDER_BATCH = 500;
/** How far up a chain of orders the affected-order rule follows (affectedOrderProblems). */
const CHAIN_DEPTH = 20;

/**
 * The orders named, and the orders each one feeds, up the chain: exactly what the affected-order rule
 * needs, so the list's counts agree with the disruption's own table however many orders the plant has.
 */
async function readOrderChains(execute: Execute, ids: string[]): Promise<Map<string, { number: string; parentId: string | null }>> {
  const orders = new Map<string, { number: string; parentId: string | null }>();
  let next = [...new Set(ids)];
  for (let depth = 0; next.length > 0 && depth <= CHAIN_DEPTH; depth += 1) {
    const parents = new Set<string>();
    for (let i = 0; i < next.length; i += ORDER_BATCH) {
      const batch = next.slice(i, i + ORDER_BATCH);
      const rows = await select<Row>(
        execute,
        `SELECT production_order_id, order_number, parent_production_order_id FROM core_production_order WHERE production_order_id IN (${inList(batch.length)}) ORDER BY production_order_id LIMIT ${ORDER_BATCH}`,
        batch,
      );
      for (const o of rows) {
        const parentId = optText(o.parent_production_order_id);
        orders.set(text(o.production_order_id), { number: text(o.order_number), parentId });
        if (parentId) parents.add(parentId);
      }
    }
    next = [...parents].filter((id) => !orders.has(id));
  }
  return orders;
}

/** A scenario's state for the screens; COMPUTING too long is STALLED. */
export function scenarioState(status: string, createdAt: string, now: Date): ScenarioState {
  if (isComputed(status)) return 'COMPUTED';
  if (status === 'FAILED') return 'FAILED';
  const age = now.getTime() - Date.parse(`${createdAt.replace(' ', 'T')}Z`);
  return age > STALLED_AFTER_MINUTES * 60_000 ? 'STALLED' : 'COMPUTING';
}

/** The state of a set as a whole: the disrupted plan and A to D (what-ifs have their own). */
export function setState(states: ScenarioState[]): ScenarioState | null {
  if (states.length === 0) return null;
  if (states.includes('FAILED')) return 'FAILED';
  if (states.includes('STALLED')) return 'STALLED';
  if (states.includes('COMPUTING')) return 'COMPUTING';
  return 'COMPUTED';
}

export function titleOf(effects: string[]): string {
  return effects.length > 0 ? effects.join('; ') : 'No active effects';
}

/**
 * The affected orders of an original plan: every order with an ERROR, then every order it feeds (up the
 * parent links), since a parent can't start before its child finishes. The order IDs in the order found,
 * each with what breaks. Shared by the list's counts and the disruption's table, so the two agree.
 */
export function affectedOrderProblems(errors: Array<{ orderId: string; description: string }>, orders: Map<string, { number: string; parentId: string | null }>): Map<string, string> {
  const problem = new Map<string, string>();
  for (const e of errors) if (!problem.has(e.orderId)) problem.set(e.orderId, e.description);
  for (const [orderId] of [...problem]) {
    let parentId = orders.get(orderId)?.parentId ?? null;
    for (let depth = 0; parentId && depth < 20; depth += 1) {
      if (!problem.has(parentId)) problem.set(parentId, `Waits for ${orders.get(orderId)?.number ?? ''}, which is affected.`);
      parentId = orders.get(parentId)?.parentId ?? null;
    }
  }
  for (const id of [...problem.keys()]) if (!orders.has(id)) problem.delete(id);
  return problem;
}

export async function listDisruptions(execute: Execute, now: Date): Promise<DisruptionList> {
  const plants = await select<Row>(execute, 'SELECT plant_id, plant_name, timezone FROM core_plant ORDER BY plant_name, plant_id LIMIT 20');
  const rows = await select<Row>(
    execute,
    'SELECT disruption_id, disruption_type, status, jira_issue_key, created_at FROM operational_disruption ' +
      `ORDER BY created_at DESC, disruption_id DESC LIMIT ${DISRUPTIONS_SHOWN + 1}`,
  );
  const shown = rows.slice(0, DISRUPTIONS_SHOWN);
  const ids = shown.map((r) => text(r.disruption_id));
  const effects = await readEffects(execute, ids);
  const scenarios = ids.length
    ? await select<Row>(
        execute,
        'SELECT scenario_id, trigger_reference_id, plant_id, scenario_name, scenario_type, parent_scenario_id, strategy, status, created_at FROM schedule_scenario ' +
          `WHERE trigger_reference_id IN (${inList(ids.length)}) AND status <> 'SUPERSEDED' ORDER BY trigger_reference_id, created_at, scenario_id`,
        ids,
      )
    : [];

  // Each disruption's current set: its newest original plan, options A to D, and the planner's what-ifs.
  const sets = new Map(
    ids.map((id) => {
      const mine = scenarios.filter((s) => text(s.trigger_reference_id) === id);
      const root = [...mine].reverse().find((s) => text(s.scenario_type) === 'DISRUPTION');
      const all = root ? mine.filter((s) => s === root || text(s.parent_scenario_id) === text(root.scenario_id)) : [];
      return [id, { root, all, options: all.filter((s) => text(s.strategy) !== 'MANUAL') }] as const;
    }),
  );
  const computedRoots = [...sets.values()].map((s) => s.root).filter((r): r is Row => !!r && isComputed(text(r.status)));
  const rootIds = computedRoots.map((r) => text(r.scenario_id));

  // The recommendation of each set, and the affected orders of each original plan (the same rule as the disruption's table).
  const recommendations = rootIds.length
    ? await select<Row>(
        execute,
        "SELECT s.parent_scenario_id, s.scenario_name FROM schedule_recommendation r JOIN schedule_scenario s ON s.scenario_id = r.scenario_id WHERE r.status = 'PROPOSED' " +
          `AND s.parent_scenario_id IN (${inList(rootIds.length)}) ORDER BY r.created_at DESC, r.recommendation_id`,
        rootIds,
      )
    : [];
  const errors = rootIds.length
    ? await select<Row>(
        execute,
        "SELECT scenario_id, affected_entity_id, description FROM schedule_constraint_violation WHERE severity = 'ERROR' AND affected_entity_type = 'ORDER' " +
          `AND scenario_id IN (${inList(rootIds.length)}) ORDER BY scenario_id, affected_entity_id, constraint_type, description, violation_id LIMIT ${LIST_ERRORS_READ}`,
        rootIds,
      )
    : [];
  const orders = await readOrderChains(
    execute,
    errors.map((e) => text(e.affected_entity_id)),
  );

  const affectedIds = new Map<string, string[]>();
  for (const root of computedRoots) {
    const sid = text(root.scenario_id);
    const mine = errors.filter((e) => text(e.scenario_id) === sid).map((e) => ({ orderId: text(e.affected_entity_id), description: text(e.description) }));
    affectedIds.set(sid, [...affectedOrderProblems(mine, orders).keys()]);
  }

  const disruptions: DisruptionListItem[] = shown.map((r) => {
    const id = text(r.disruption_id);
    const { root, all, options } = sets.get(id)!;
    const approved = all.find((s) => text(s.status) === 'APPROVED');
    const rec = root ? recommendations.find((x) => text(x.parent_scenario_id) === text(root.scenario_id)) : undefined;
    const affected = root ? affectedIds.get(text(root.scenario_id)) : undefined;
    return {
      disruptionId: id,
      type: text(r.disruption_type) as DisruptionType,
      title: titleOf((effects.get(id) ?? []).map((e) => e.text)),
      status: text(r.status),
      jiraIssueKey: optText(r.jira_issue_key),
      createdAt: timeText(r.created_at),
      state: setState(options.map((s) => scenarioState(text(s.status), timeText(s.created_at), now))),
      approved: approved ? currentScenarioName(text(approved.scenario_name)) : null,
      recommended: rec ? currentScenarioName(text(rec.scenario_name)) : null,
      affectedOrders: affected ? affected.length : null,
    };
  });

  // Orders at risk: affected in the original plan of a disruption not decided yet, each counted once.
  const atRisk = new Set<string>();
  for (const d of disruptions) {
    const root = sets.get(d.disruptionId)!.root;
    if (!d.approved && root) for (const o of affectedIds.get(text(root.scenario_id)) ?? []) atRisk.add(o);
  }

  return {
    plants: plants.map((p) => ({ plantId: text(p.plant_id), name: text(p.plant_name), timezone: text(p.timezone) || 'UTC' })),
    disruptions,
    truncated: rows.length > DISRUPTIONS_SHOWN,
    ordersAtRisk: atRisk.size,
  };
}

export async function getDisruption(execute: Execute, disruptionId: unknown, now: Date): Promise<DisruptionDetail | null> {
  const id = parseId(disruptionId);
  if (!id) return null;
  const [d] = await select<Row>(
    execute,
    'SELECT d.disruption_id, d.plant_id, d.disruption_type, d.jira_issue_key, d.description, d.status, d.created_at, p.timezone ' +
      'FROM operational_disruption d LEFT JOIN core_plant p ON p.plant_id = d.plant_id WHERE d.disruption_id = ?',
    [id],
  );
  if (!d) return null;
  const timezone = text(d.timezone) || 'UTC';
  const effects = ((await readEffects(execute, [id])).get(id) ?? []).map((e) => e.text);
  const { root, scenarios, ranked, kpis } = await rankableSet(execute, id);
  const rankOf = new Map(ranked.map((r, i) => [r.scenarioId, i + 1]));
  const computedIds = scenarios.filter((s) => isComputed(text(s.status))).map((s) => text(s.scenario_id));

  // Violations of computed scenarios: counts, and the first few lines (errors first).
  const counts = computedIds.length
    ? await select<Row>(
        execute,
        `SELECT scenario_id, severity, COUNT(*) AS n FROM schedule_constraint_violation WHERE scenario_id IN (${inList(computedIds.length)}) GROUP BY scenario_id, severity ORDER BY scenario_id, severity`,
        computedIds,
      )
    : [];
  const lines = new Map<string, Row[]>();
  for (const sid of computedIds) {
    lines.set(
      sid,
      await select<Row>(
        execute,
        'SELECT severity, constraint_type, description FROM schedule_constraint_violation WHERE scenario_id = ? ' +
          `ORDER BY severity, constraint_type, description, violation_id LIMIT ${VIOLATIONS_SHOWN}`,
        [sid],
      ),
    );
  }

  // What-if changes in words.
  const manualIds = scenarios.filter((s) => text(s.strategy) === 'MANUAL').map((s) => text(s.scenario_id));
  const changeRows = manualIds.length
    ? await select<Row>(
        execute,
        'SELECT scenario_id, change_type, order_operation_id, equipment_id, not_before, before_order_operation_id FROM schedule_scenario_change ' +
          `WHERE scenario_id IN (${inList(manualIds.length)}) ORDER BY scenario_id, created_at, scenario_change_id`,
        manualIds,
      )
    : [];
  const changes = new Map<string, Change[]>();
  for (const r of changeRows) {
    const c = changeFromRow(r);
    if (c) changes.set(text(r.scenario_id), [...(changes.get(text(r.scenario_id)) ?? []), c]);
  }
  const opIds = [...new Set([...changes.values()].flat().flatMap((c) => [c.operationId, ...(c.type === 'PLACE_BEFORE' ? [c.beforeOperationId] : [])]))];
  const opLabels = await operationLabelMap(execute, opIds);
  const machines = new Map(
    (await select<Row>(execute, 'SELECT equipment_id, equipment_code FROM core_equipment WHERE plant_id = ? ORDER BY equipment_code', [text(d.plant_id)])).map((m) => [
      text(m.equipment_id),
      text(m.equipment_code),
    ]),
  );

  const cards: ScenarioCard[] = scenarios.map((s) => {
    const sid = text(s.scenario_id);
    const state = scenarioState(text(s.status), timeText(s.created_at), now);
    const k = state === 'COMPUTED' ? kpis.get(sid) : undefined;
    const count = (sev: string) => Number(counts.find((c) => text(c.scenario_id) === sid && text(c.severity) === sev)?.n ?? 0);
    return {
      scenarioId: sid,
      name: currentScenarioName(text(s.scenario_name)),
      type: text(s.scenario_type),
      strategy: optText(s.strategy),
      state,
      feasible: state === 'COMPUTED' ? isTrue(s.is_feasible) : null,
      rank: rankOf.get(sid) ?? null,
      kpis: k ? KPI_NAMES.map((name) => ({ name, value: formatDecimal(k.kpis[name]), unit: KPI_UNITS[name] })) : [],
      errorCount: count('ERROR'),
      warningCount: count('WARNING'),
      violations: (lines.get(sid) ?? []).map((v) => ({ severity: text(v.severity) as 'ERROR' | 'WARNING', constraintType: text(v.constraint_type), description: text(v.description) })),
      changes: (changes.get(sid) ?? []).map((c) => changeText(c, opLabels, machines, timezone)),
      createdAt: timeText(s.created_at),
      decision: text(s.status) === 'APPROVED' || text(s.status) === 'REJECTED' ? (text(s.status) as 'APPROVED' | 'REJECTED') : null,
    };
  });
  // The disrupted plan, then the ranked options best first, then the rest in the order made.
  const order = (c: ScenarioCard) => (c.type === 'DISRUPTION' ? -1 : c.rank ?? 1_000);
  cards.sort((a, b) => order(a) - order(b));

  const [rec] = root
    ? await select<Row>(
        execute,
        "SELECT r.scenario_id, r.description FROM schedule_recommendation r JOIN schedule_scenario s ON s.scenario_id = r.scenario_id WHERE r.status = 'PROPOSED' " +
          'AND s.parent_scenario_id = ? ORDER BY r.created_at DESC, r.recommendation_id LIMIT 1',
        [text(root.scenario_id)],
      )
    : [];
  const [whatIfs] = await select<Row>(execute, "SELECT COUNT(*) AS n FROM schedule_scenario WHERE trigger_reference_id = ? AND strategy = 'MANUAL'", [id]);
  const rootCard = cards.find((c) => c.type === 'DISRUPTION');

  return {
    disruptionId: id,
    plantId: text(d.plant_id),
    timezone,
    type: text(d.disruption_type) as DisruptionType,
    title: titleOf(effects),
    effects,
    description: optText(d.description),
    jiraIssueKey: optText(d.jira_issue_key),
    status: text(d.status),
    createdAt: timeText(d.created_at),
    state: setState(cards.filter((c) => c.strategy !== 'MANUAL').map((c) => c.state)),
    scenarios: cards,
    affectedOrders: root && rootCard?.state === 'COMPUTED' ? await affectedOrders(execute, text(root.scenario_id)) : [],
    recommendation: rec ? { scenarioId: text(rec.scenario_id), description: currentRecommendationText(text(rec.description), ranked.length) } : null,
    whatIfsUsed: Math.min(Number(whatIfs?.n ?? 0), WHAT_IF_LIMITS.perDisruption),
    decided: cards.some((c) => c.decision === 'APPROVED'),
    decisions: await readDecisions(execute, id, timezone),
    confluence: false,
  };
}

async function operationLabelMap(execute: Execute, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await select<Row>(
    execute,
    'SELECT op.order_operation_id, po.order_number, op.sequence_no, ro.operation_code FROM core_production_order_operation op ' +
      'JOIN core_production_order po ON po.production_order_id = op.production_order_id ' +
      'LEFT JOIN core_routing_operation ro ON ro.routing_operation_id = op.routing_operation_id ' +
      `WHERE op.order_operation_id IN (${inList(ids.length)}) ORDER BY op.order_operation_id`,
    ids,
  );
  return new Map(rows.map((r) => [text(r.order_operation_id), `${text(r.order_number)} op ${text(r.sequence_no)}${r.operation_code ? ` (${text(r.operation_code)})` : ''}`]));
}

/**
 * The affected orders: every order with an ERROR in the disrupted plan, and every order it feeds (up
 * the parent links), since a parent can't start before its child finishes.
 */
export async function affectedOrders(execute: Execute, disruptionScenarioId: string): Promise<AffectedOrder[]> {
  const errors = await select<Row>(
    execute,
    "SELECT affected_entity_id, description FROM schedule_constraint_violation WHERE scenario_id = ? AND severity = 'ERROR' AND affected_entity_type = 'ORDER' " +
      'ORDER BY affected_entity_id, constraint_type, description, violation_id',
    [disruptionScenarioId],
  );
  if (errors.length === 0) return [];
  const orders = await select<Row>(
    execute,
    'SELECT po.production_order_id, po.order_number, po.due_date, po.priority, po.parent_production_order_id, i.item_code FROM core_production_order po ' +
      'JOIN core_item i ON i.item_id = po.item_id JOIN schedule_scenario s ON s.plant_id = po.plant_id WHERE s.scenario_id = ? ORDER BY po.order_number',
    [disruptionScenarioId],
  );
  const byId = new Map(orders.map((o) => [text(o.production_order_id), o]));
  const problem = affectedOrderProblems(
    errors.map((e) => ({ orderId: text(e.affected_entity_id), description: text(e.description) })),
    new Map(orders.map((o) => [text(o.production_order_id), { number: text(o.order_number), parentId: optText(o.parent_production_order_id) }])),
  );
  const runId = await latestRun(execute, disruptionScenarioId);
  const ids = [...problem.keys()];
  const risks = runId && ids.length
    ? await select<Row>(
        execute,
        `SELECT production_order_id, material_risk, capacity_risk, delivery_risk, risk_reason FROM fact_order_delivery_risk WHERE calculation_run_id = ? AND production_order_id IN (${inList(ids.length)}) ORDER BY production_order_id`,
        [runId, ...ids],
      )
    : [];
  return ids
    .map((oid) => {
      const o = byId.get(oid)!;
      return {
        productionOrderId: oid,
        orderNumber: text(o.order_number),
        itemCode: text(o.item_code),
        due: timeText(o.due_date),
        priority: Number(o.priority),
        problem: problem.get(oid)!,
        risk: worstRisk(risks.find((r) => text(r.production_order_id) === oid)),
        riskBasis: riskBasis(risks.find((r) => text(r.production_order_id) === oid)),
      };
    })
    .sort((a, b) => a.due.localeCompare(b.due) || a.orderNumber.localeCompare(b.orderNumber));
}

export async function getDisruptionFormOptions(execute: Execute, plantId: unknown): Promise<DisruptionFormOptions> {
  const id = parseId(plantId);
  const empty: DisruptionFormOptions = { plant: null, purchaseLines: [], machines: [], items: [], orders: [] };
  const [plant] = id ? await select<Row>(execute, 'SELECT plant_id, plant_name, timezone FROM core_plant WHERE plant_id = ?', [id]) : [];
  if (!id || !plant) return empty;
  const [horizon] = await select<Row>(
    execute,
    'SELECT (SELECT MAX(as_of_time) FROM core_inventory_position WHERE plant_id = ?) AS stock_time, ' +
      '(SELECT MIN(shift_start) FROM core_work_calendar WHERE plant_id = ?) AS first_start, (SELECT MAX(shift_end) FROM core_work_calendar WHERE plant_id = ?) AS last_end',
    [id, id, id],
  );
  const purchaseLines = await select<Row>(
    execute,
    'SELECT pl.purchase_order_line_id, pl.source_record_id, pl.supplier_id, pl.open_qty, pl.expected_delivery_date, i.item_code, i.base_uom FROM core_purchase_order_line pl ' +
      "JOIN core_item i ON i.item_id = pl.item_id WHERE pl.plant_id = ? AND pl.status IN ('OPEN', 'PARTIALLY_RECEIVED') ORDER BY pl.expected_delivery_date, pl.source_record_id LIMIT 200",
    [id],
  );
  const machines = await select<Row>(
    execute,
    'SELECT e.equipment_id, e.equipment_code, e.equipment_name, e.status, w.work_center_code FROM core_equipment e JOIN core_work_center w ON w.work_center_id = e.work_center_id ' +
      'WHERE e.plant_id = ? ORDER BY e.equipment_code LIMIT 200',
    [id],
  );
  const items = await select<Row>(
    execute,
    'SELECT i.item_id, i.item_code, i.item_name, i.base_uom, SUM(ip.available_qty) AS available FROM core_inventory_position ip JOIN core_item i ON i.item_id = ip.item_id ' +
      'WHERE ip.plant_id = ? AND ip.as_of_time = (SELECT MAX(l.as_of_time) FROM core_inventory_position l WHERE l.plant_id = ip.plant_id AND l.item_id = ip.item_id AND l.location_id = ip.location_id) ' +
      'GROUP BY i.item_id, i.item_code, i.item_name, i.base_uom HAVING SUM(ip.available_qty) > 0 ORDER BY i.item_code LIMIT 200',
    [id],
  );
  const orders = await select<Row>(
    execute,
    'SELECT po.production_order_id, po.order_number, po.due_date, po.priority, i.item_code FROM core_production_order po JOIN core_item i ON i.item_id = po.item_id ' +
      "WHERE po.plant_id = ? AND po.status NOT IN ('COMPLETED', 'CANCELLED') AND po.remaining_qty > 0 ORDER BY po.order_number LIMIT 200",
    [id],
  );
  const start = optText(horizon?.stock_time) ? timeText(horizon.stock_time) : optText(horizon?.first_start) ? timeText(horizon.first_start) : '';
  return {
    plant: { plantId: id, name: text(plant.plant_name), timezone: text(plant.timezone) || 'UTC', planningStart: start, planningEnd: optText(horizon?.last_end) ? timeText(horizon.last_end) : start },
    purchaseLines: purchaseLines.map((r) => ({
      id: text(r.purchase_order_line_id),
      code: text(r.source_record_id),
      itemCode: text(r.item_code),
      openQty: text(r.open_qty),
      uom: text(r.base_uom),
      expected: timeText(r.expected_delivery_date),
      supplier: optText(r.supplier_id),
    })),
    machines: machines.map((r) => ({ id: text(r.equipment_id), code: text(r.equipment_code), name: text(r.equipment_name), workCenterCode: text(r.work_center_code), active: text(r.status) === 'ACTIVE' })),
    items: items.map((r) => ({ id: text(r.item_id), code: text(r.item_code), name: text(r.item_name), uom: text(r.base_uom), available: text(r.available) })),
    orders: orders.map((r) => ({ id: text(r.production_order_id), number: text(r.order_number), itemCode: text(r.item_code), due: timeText(r.due_date), priority: Number(r.priority) })),
  };
}

export async function getWhatIfOptions(execute: Execute, disruptionId: unknown): Promise<WhatIfOptions> {
  const id = parseId(disruptionId);
  const root = id ? await currentSetRoot(execute, id) : undefined;
  if (!root) return { operations: [], machines: [] };
  const plantId = text(root.plant_id);
  const ops = await select<Row>(
    execute,
    'SELECT op.order_operation_id, po.order_number, op.sequence_no, ro.operation_code, w.work_center_code, e.equipment_code, op.planned_start ' +
      'FROM core_production_order_operation op JOIN core_production_order po ON po.production_order_id = op.production_order_id ' +
      'LEFT JOIN core_routing_operation ro ON ro.routing_operation_id = op.routing_operation_id ' +
      'LEFT JOIN core_work_center w ON w.work_center_id = op.work_center_id LEFT JOIN core_equipment e ON e.equipment_id = op.equipment_id ' +
      "WHERE po.plant_id = ? AND po.status NOT IN ('COMPLETED', 'CANCELLED') AND po.remaining_qty > 0 AND op.status <> 'COMPLETED' " +
      'ORDER BY po.order_number, op.sequence_no LIMIT 300',
    [plantId],
  );
  const machines = await select<Row>(
    execute,
    'SELECT e.equipment_id, e.equipment_code, e.status, w.work_center_code FROM core_equipment e JOIN core_work_center w ON w.work_center_id = e.work_center_id WHERE e.plant_id = ? ORDER BY e.equipment_code LIMIT 200',
    [plantId],
  );
  return {
    operations: ops.map((r) => ({
      id: text(r.order_operation_id),
      label: `${text(r.order_number)} op ${text(r.sequence_no)}${r.operation_code ? ` (${text(r.operation_code)})` : ''}${r.equipment_code ? ` on ${text(r.equipment_code)}` : ''}`,
      workCenterCode: text(r.work_center_code),
    })),
    machines: machines.map((r) => ({ id: text(r.equipment_id), code: text(r.equipment_code), workCenterCode: text(r.work_center_code), active: text(r.status) === 'ACTIVE' })),
  };
}

const RISK_ORDER = ['NONE', 'LOW', 'MEDIUM', 'HIGH'];

/** The worst of an order's material, capacity and delivery risk. */
function riskBasis(row: Row | undefined): AffectedOrder['riskBasis'] {
  if (!row) return null;
  return { material: text(row.material_risk), capacity: text(row.capacity_risk), delivery: text(row.delivery_risk), reason: optText(row.risk_reason) ?? '' };
}

function worstRisk(row: Row | undefined): string | null {
  if (!row) return null;
  return [row.material_risk, row.capacity_risk, row.delivery_risk].map(text).reduce((a, b) => (RISK_ORDER.indexOf(b) > RISK_ORDER.indexOf(a) ? b : a), 'NONE');
}
