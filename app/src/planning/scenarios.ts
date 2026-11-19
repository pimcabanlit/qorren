// Scenario sets and their engine runs.
//
// A disruption gets a set of five scenarios: the disrupted plan (the existing plan with the effects, not
// rescheduled) and one alternative per strategy, labelled A to D. A what-if (a MANUAL alternative) joins
// the set later. Every alternative and what-if names the disrupted plan as its parent, so "the current
// set" is the newest disrupted plan that is not SUPERSEDED, with its children.
//
// Writing without transactions (data dictionary, "Writing without transactions"):
// - Creating: the links to the effects first, then the scenario rows in one statement (status
//   COMPUTING), then the job is queued. If the push fails, the scenarios are marked FAILED.
// - Computing (the queue consumer): per scenario, anything a killed attempt left behind is cleared,
//   a calculation run is opened, the figures are written in multi-row inserts, and the run is marked
//   COMPLETED. Only then does one UPDATE mark the job's scenarios COMPUTED, with is_feasible from the
//   validator. The screens show figures only for COMPUTED scenarios, so a run killed halfway leaves
//   nothing visible, and the platform's retry computes it again from the start.

import { formatDecimal, fromSql } from '../data/decimal';
import { inList, insertRows, select, type Execute } from '../data/db';
import { newId } from '../data/ids';
import { DATA_DICTIONARY_VERSION } from '../db/migrations';
import { computeScenario, ENGINE_VERSION, operationStatuses } from '../engine/engine';
import { rank, recommend, type Rankable } from '../engine/ranking';
import { sqlTime } from '../engine/time';
import { AUTO_STRATEGIES, KPI_NAMES, KPI_UNITS, type AutoStrategy, type ConstraintType, type Change, type Effect, type Kpis, type ScenarioResult, type ScenarioSpec, type Severity, type Strategy } from '../engine/types';
import { formatPlantTime } from '../shared/format';
import { CHANGE_TYPES, currentScenarioName, STALLED_AFTER_MINUTES, WHAT_IF_LIMITS, type SaveResult, type WhatIfChangeInput } from '../shared/planning';
import { readEffects } from './disruptions';
import { buildPlantModel, readCoreRows } from './model';
import { nowText, optText, parseId, parseTime, text, timeText, type Row } from './values';

export interface ScenarioRunBody {
  disruptionId: string;
  scenarioIds: string[];
}

export type PushScenarioRun = (body: ScenarioRunBody) => Promise<void>;

export const SCENARIO_NAMES: Record<AutoStrategy | 'DISRUPTION', string> = {
  DISRUPTION: 'Original plan',
  KEEP_SEQUENCE: 'Option A · Keep the sequence',
  EARLIEST_DUE_DATE: 'Option B · Earliest due date first',
  PRIORITY_FIRST: 'Option C · Highest priority first',
  REASSIGN_EQUIPMENT: 'Option D · Move to other machines',
};

const SCENARIO_COLUMNS = [
  'scenario_id', 'plant_id', 'scenario_name', 'scenario_type', 'parent_scenario_id', 'strategy', 'trigger_type', 'trigger_reference_id',
  'planning_start', 'planning_end', 'objective_weights_json', 'status', 'is_feasible', 'created_by', 'created_at',
] as const;

/** The plant's horizon as the engine will see it (same rule as buildPlantModel). */
async function readHorizon(execute: Execute, plantId: string): Promise<{ start: string; end: string }> {
  const [stock] = await select<Row>(execute, 'SELECT MAX(as_of_time) AS t FROM core_inventory_position WHERE plant_id = ?', [plantId]);
  const [shifts] = await select<Row>(execute, 'SELECT MIN(shift_start) AS first_start, MAX(shift_end) AS last_end FROM core_work_calendar WHERE plant_id = ?', [plantId]);
  const start = optText(stock?.t) ? timeText(stock.t) : optText(shifts?.first_start) ? timeText(shifts.first_start) : '1970-01-01 00:00:00';
  const lastEnd = optText(shifts?.last_end) ? timeText(shifts.last_end) : start;
  return { start, end: lastEnd > start ? lastEnd : start };
}

/** Creates the disrupted plan and alternatives A to D, all COMPUTING, and queues their run. */
export async function createScenarioSet(
  execute: Execute,
  args: { disruptionId: string; plantId: string; effectIds: string[]; accountId: string; now: Date },
  push: PushScenarioRun,
): Promise<string[]> {
  const at = nowText(args.now);
  const horizon = await readHorizon(execute, args.plantId);
  const parentId = newId();
  const scenarios: Array<{ id: string; type: string; strategy: string | null; name: string; parent: string | null }> = [
    { id: parentId, type: 'DISRUPTION', strategy: null, name: SCENARIO_NAMES.DISRUPTION, parent: null },
    ...AUTO_STRATEGIES.map((s) => ({ id: newId(), type: 'ALTERNATIVE', strategy: s, name: SCENARIO_NAMES[s], parent: parentId })),
  ];
  await insertRows(
    execute,
    'schedule_scenario_effect',
    ['scenario_effect_id', 'scenario_id', 'effect_id', 'created_at'],
    scenarios.flatMap((s) => args.effectIds.map((e) => [newId(), s.id, e, at])),
    ['created_at'],
  );
  // One statement: the whole set appears at once.
  await insertRows(
    execute,
    'schedule_scenario',
    SCENARIO_COLUMNS,
    scenarios.map((s) => [
      s.id, args.plantId, s.name, s.type, s.parent, s.strategy, 'DISRUPTION', args.disruptionId, horizon.start, horizon.end, null, 'COMPUTING', null,
      args.accountId, at,
    ]),
  );
  const ids = scenarios.map((s) => s.id);
  // Earlier sets of this disruption, what-ifs included, are replaced by this one.
  await execute(
    `UPDATE schedule_scenario SET status = 'SUPERSEDED' WHERE trigger_reference_id = ? AND status IN ('COMPUTING', 'COMPUTED', 'FAILED') AND scenario_id NOT IN (${inList(ids.length)})`,
    [args.disruptionId, ...ids],
  );
  await execute(
    "UPDATE schedule_recommendation SET status = 'SUPERSEDED' WHERE status = 'PROPOSED' AND scenario_id IN " +
      `(SELECT scenario_id FROM schedule_scenario WHERE trigger_reference_id = ? AND status = 'SUPERSEDED')`,
    [args.disruptionId],
  );
  await queueOrFail(execute, push, { disruptionId: args.disruptionId, scenarioIds: ids });
  return ids;
}

async function queueOrFail(execute: Execute, push: PushScenarioRun, body: ScenarioRunBody): Promise<void> {
  try {
    await push(body);
  } catch (error) {
    await execute(`UPDATE schedule_scenario SET status = 'FAILED' WHERE status = 'COMPUTING' AND scenario_id IN (${inList(body.scenarioIds.length)})`, body.scenarioIds);
    throw error;
  }
}

/** The newest disrupted plan of a disruption that is not superseded: the root of its current set. */
export async function currentSetRoot(execute: Execute, disruptionId: string): Promise<Row | undefined> {
  const [root] = await select<Row>(
    execute,
    "SELECT scenario_id, plant_id, status, created_at FROM schedule_scenario WHERE trigger_reference_id = ? AND scenario_type = 'DISRUPTION' " +
      "AND status <> 'SUPERSEDED' ORDER BY created_at DESC, scenario_id DESC LIMIT 1",
    [disruptionId],
  );
  return root;
}

/** Computes the disruption's scenarios again, as a new set. */
export async function recomputeDisruption(execute: Execute, disruptionId: unknown, accountId: string | null, now: Date, push: PushScenarioRun): Promise<SaveResult> {
  const id = parseId(disruptionId);
  if (!accountId) return { ok: false, message: 'Qorren could not tell who you are. Reload the page and try again.' };
  const [d] = id ? await select<Row>(execute, 'SELECT disruption_id, plant_id FROM operational_disruption WHERE disruption_id = ?', [id]) : [];
  if (!id || !d) return { ok: false, message: 'That disruption no longer exists.' };
  // A set still computing (and not yet stalled) finishes by itself; a second set would only queue the same work.
  const root = await currentSetRoot(execute, id);
  if (root) {
    const [busy] = await select<Row>(
      execute,
      "SELECT COUNT(*) AS n FROM schedule_scenario WHERE (scenario_id = ? OR (parent_scenario_id = ? AND strategy <> 'MANUAL')) AND status = 'COMPUTING' AND created_at > ?",
      [text(root.scenario_id), text(root.scenario_id), nowText(new Date(now.getTime() - STALLED_AFTER_MINUTES * 60_000))],
    );
    if (Number(busy?.n ?? 0) > 0) return { ok: false, message: 'Its options are still being worked out. Wait for them to finish, or until they show as stalled.' };
  }
  const effects = (await readEffects(execute, [id])).get(id) ?? [];
  await createScenarioSet(execute, { disruptionId: id, plantId: text(d.plant_id), effectIds: effects.map((e) => e.effectId), accountId, now }, push);
  return { ok: true, id };
}

const CHANGE_COLUMNS = [
  'scenario_change_id', 'scenario_id', 'plant_id', 'change_type', 'order_operation_id', 'equipment_id', 'not_before', 'before_order_operation_id',
  'requested_via', 'created_by', 'created_at',
] as const;

/** Operations of a plant by ID, with words for them: `MO-1001 op 10 (ASM)`. */
async function operationLabels(execute: Execute, plantId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await select<Row>(
    execute,
    'SELECT op.order_operation_id, po.order_number, op.sequence_no, ro.operation_code FROM core_production_order_operation op ' +
      'JOIN core_production_order po ON po.production_order_id = op.production_order_id ' +
      'LEFT JOIN core_routing_operation ro ON ro.routing_operation_id = op.routing_operation_id ' +
      `WHERE po.plant_id = ? AND op.order_operation_id IN (${inList(ids.length)}) ORDER BY op.order_operation_id`,
    [plantId, ...ids],
  );
  return new Map(rows.map((r) => [text(r.order_operation_id), `${text(r.order_number)} op ${text(r.sequence_no)}${r.operation_code ? ` (${text(r.operation_code)})` : ''}`]));
}

/** A what-if change in words, as the comparison shows it. */
export function changeText(c: Change, ops: Map<string, string>, machines: Map<string, string>, timezone: string): string {
  const op = ops.get(c.operationId) ?? c.operationId;
  switch (c.type) {
    case 'ASSIGN_EQUIPMENT':
      return `${op} on ${machines.get(c.equipmentId) ?? c.equipmentId}`;
    case 'NOT_BEFORE':
      return `${op} not before ${formatPlantTime(sqlTime(c.notBefore), timezone)}`;
    case 'PLACE_BEFORE':
      return `${op} before ${ops.get(c.beforeOperationId) ?? c.beforeOperationId}`;
  }
}

/**
 * Creates a what-if: the KEEP_SEQUENCE schedule with up to 3 changes, in the disruption's current set.
 * Every ID is checked to exist in the plant; whether the change works is left to the validator.
 */
export async function createWhatIf(
  execute: Execute,
  input: unknown,
  accountId: string | null,
  requestedVia: 'QORREN_UI' | 'ROVO_AGENT',
  now: Date,
  push: PushScenarioRun,
): Promise<SaveResult> {
  const refuse = (message: string): SaveResult => ({ ok: false, message });
  if (!accountId) return refuse('Qorren could not tell who you are. Reload the page and try again.');
  const r = (typeof input === 'object' && input !== null ? input : {}) as { disruptionId?: unknown; changes?: unknown };
  const disruptionId = parseId(r.disruptionId);
  const root = disruptionId ? await currentSetRoot(execute, disruptionId) : undefined;
  if (!disruptionId || !root) return refuse('That disruption has no scenarios to start from. Compute it again first.');
  if (await setIsDecided(execute, text(root.scenario_id))) return refuse('An option of this set is already approved. Compute the disruption again to explore new options.');
  const plantId = text(root.plant_id);

  const raw = Array.isArray(r.changes) ? (r.changes as Partial<WhatIfChangeInput>[]) : [];
  if (raw.length === 0) return refuse('Add at least one change.');
  if (raw.length > WHAT_IF_LIMITS.changes) return refuse(`A what-if can have at most ${WHAT_IF_LIMITS.changes} changes.`);

  const opIds = [...new Set(raw.flatMap((c) => [parseId(c.operationId), parseId(c.beforeOperationId)]).filter((x): x is string => x !== undefined))];
  const ops = await operationLabels(execute, plantId, opIds);
  const machineRows = await select<Row>(execute, 'SELECT equipment_id, equipment_code FROM core_equipment WHERE plant_id = ? ORDER BY equipment_code', [plantId]);
  const machines = new Map(machineRows.map((m) => [text(m.equipment_id), text(m.equipment_code)]));

  const changes: Change[] = [];
  for (const [i, c] of raw.entries()) {
    const n = `Change ${i + 1}`;
    const operationId = parseId(c.operationId);
    const type = CHANGE_TYPES.find((t) => t === c.type);
    if (!type) return refuse(`${n}: choose what to change.`);
    if (!operationId || !ops.has(operationId)) return refuse(`${n}: choose an operation of this plant.`);
    if (changes.some((x) => x.type === type && x.operationId === operationId)) return refuse(`${n}: the same change twice for one operation.`);
    if (type === 'ASSIGN_EQUIPMENT') {
      const equipmentId = parseId(c.equipmentId);
      if (!equipmentId || !machines.has(equipmentId)) return refuse(`${n}: choose a machine of this plant.`);
      changes.push({ type, operationId, equipmentId });
    } else if (type === 'NOT_BEFORE') {
      const notBefore = parseTime(c.notBefore);
      if (notBefore === undefined) return refuse(`${n}: enter the earliest start as a date and time.`);
      changes.push({ type, operationId, notBefore });
    } else {
      const beforeOperationId = parseId(c.beforeOperationId);
      if (!beforeOperationId || !ops.has(beforeOperationId) || beforeOperationId === operationId) return refuse(`${n}: choose another operation of this plant.`);
      changes.push({ type, operationId, beforeOperationId });
    }
  }

  const counted = async () =>
    select<Row>(
      execute,
      "SELECT scenario_id FROM schedule_scenario WHERE trigger_reference_id = ? AND strategy = 'MANUAL' ORDER BY created_at, scenario_id",
      [disruptionId],
    );
  const before = await counted();
  if (before.length >= WHAT_IF_LIMITS.perDisruption) return refuse(`This disruption already has ${WHAT_IF_LIMITS.perDisruption} what-ifs, the most it can have.`);

  const [plant] = await select<Row>(execute, 'SELECT timezone FROM core_plant WHERE plant_id = ?', [plantId]);
  const words = changes.map((c) => changeText(c, ops, machines, text(plant?.timezone) || 'UTC'));
  const name = `What-if ${before.length + 1} · ${words.join('; ')}`.slice(0, 150);
  const scenarioId = newId();
  const at = nowText(now);
  const effects = (await readEffects(execute, [disruptionId])).get(disruptionId) ?? [];
  const horizon = await readHorizon(execute, plantId);

  await insertRows(
    execute,
    'schedule_scenario_change',
    CHANGE_COLUMNS,
    changes.map((c) => [
      newId(), scenarioId, plantId, c.type, c.operationId, c.type === 'ASSIGN_EQUIPMENT' ? c.equipmentId : null,
      c.type === 'NOT_BEFORE' ? sqlTime(c.notBefore) : null, c.type === 'PLACE_BEFORE' ? c.beforeOperationId : null, requestedVia, accountId, at,
    ]),
  );
  await insertRows(execute, 'schedule_scenario_effect', ['scenario_effect_id', 'scenario_id', 'effect_id', 'created_at'], effects.map((e) => [newId(), scenarioId, e.effectId, at]));
  await insertRows(execute, 'schedule_scenario', SCENARIO_COLUMNS, [
    [scenarioId, plantId, name, 'ALTERNATIVE', text(root.scenario_id), 'MANUAL', requestedVia === 'ROVO_AGENT' ? 'AGENT' : 'MANUAL', disruptionId, horizon.start, horizon.end, null, 'COMPUTING', null, accountId, at],
  ]);
  // Two requests at once could both pass the count above; the later one is taken back.
  const position = (await counted()).findIndex((s) => text(s.scenario_id) === scenarioId);
  if (position >= WHAT_IF_LIMITS.perDisruption) {
    await execute('DELETE FROM schedule_scenario WHERE scenario_id = ?', [scenarioId]);
    return refuse(`This disruption already has ${WHAT_IF_LIMITS.perDisruption} what-ifs, the most it can have.`);
  }
  await queueOrFail(execute, push, { disruptionId, scenarioIds: [scenarioId] });
  return { ok: true, id: scenarioId };
}

/* ------------------------------------------------------------------------------------------------ */
/* The engine run, inside the queue consumer.                                                        */
/* ------------------------------------------------------------------------------------------------ */

interface ScenarioToCompute {
  scenarioId: string;
  plantId: string;
  type: string;
  strategy: string | null;
}

/** Which raw table's latest COMPLETED batch stands for each input type of a scenario. */
const INPUT_TABLES: Record<string, string> = {
  INVENTORY: 'raw_inventory_snapshot',
  ORDERS: 'raw_production_order',
  CAPACITY: 'raw_work_calendar',
  ROUTING: 'raw_routing_operation',
  BOM: 'raw_bom_component',
  SUPPLY: 'raw_purchase_order_line',
};

export interface ComputeOptions {
  now: () => Date;
  log: (line: string) => void;
}

/** Computes the job's scenarios that are still COMPUTING; returns how many it computed. */
export async function computeScenarios(execute: Execute, body: ScenarioRunBody, opts: ComputeOptions): Promise<number> {
  const ids = body.scenarioIds.filter((id) => parseId(id) !== undefined);
  if (ids.length === 0) return 0;
  const rows = await select<Row>(
    execute,
    `SELECT scenario_id, plant_id, scenario_type, strategy, status FROM schedule_scenario WHERE scenario_id IN (${inList(ids.length)}) ORDER BY created_at, scenario_id`,
    ids,
  );
  const todo: ScenarioToCompute[] = rows
    .filter((r) => text(r.status) === 'COMPUTING')
    .map((r) => ({ scenarioId: text(r.scenario_id), plantId: text(r.plant_id), type: text(r.scenario_type), strategy: optText(r.strategy) }));
  if (todo.length > 0) {
    const plantId = todo[0].plantId;
    const core = await readCoreRows(execute, plantId);
    if (!core) throw new Error(`Plant ${plantId} is not in core`);
    const model = buildPlantModel(core);
    const effects = await scenarioEffects(execute, todo.map((s) => s.scenarioId));
    const changes = await scenarioChanges(execute, todo.map((s) => s.scenarioId));
    const inputs = await latestInputs(execute);
    const feasible = new Map<string, boolean>();
    for (const s of todo) {
      const started = Date.now();
      const spec = specOf(s, effects.get(s.scenarioId) ?? [], changes.get(s.scenarioId) ?? []);
      const result = computeScenario(model, spec);
      await writeScenario(execute, s, model.plantId, result, inputs, opts.now());
      feasible.set(s.scenarioId, result.feasible);
      opts.log(`Scenario ${s.type} ${s.strategy ?? ''} computed in ${Date.now() - started} ms: ${result.feasible ? 'feasible' : 'infeasible'}, ${result.operations.length} operations`);
    }
    // The marker: the job's scenarios become visible together, with the validator's verdict.
    const list = [...feasible.keys()];
    await execute(
      `UPDATE schedule_scenario SET status = 'COMPUTED', is_feasible = CASE ${list.map(() => 'WHEN scenario_id = ? THEN ?').join(' ')} END, ` +
        `planning_start = ?, planning_end = ? WHERE status = 'COMPUTING' AND scenario_id IN (${inList(list.length)})`,
      [...list.flatMap((id) => [id, feasible.get(id)! ? 1 : 0]), sqlTime(model.planningStart), sqlTime(model.planningEnd), ...list],
    );
  }
  await refreshRecommendation(execute, body.disruptionId, opts.now());
  return todo.length;
}

/** Marks the job's scenarios FAILED (out of retries), with their open runs. */
export async function failScenarios(execute: Execute, body: ScenarioRunBody, message: string, now: Date): Promise<void> {
  const ids = body.scenarioIds.filter((id) => parseId(id) !== undefined);
  if (ids.length === 0) return;
  await execute(
    `UPDATE system_calculation_run SET run_status = 'FAILED', completed_at = ?, error_message = ? WHERE run_status = 'RUNNING' AND scenario_id IN (${inList(ids.length)})`,
    [nowText(now), message.slice(0, 1_000), ...ids],
  );
  await execute(`UPDATE schedule_scenario SET status = 'FAILED' WHERE status = 'COMPUTING' AND scenario_id IN (${inList(ids.length)})`, ids);
}

function specOf(s: ScenarioToCompute, effects: Effect[], changes: Change[]): ScenarioSpec {
  if (s.type === 'DISRUPTION') return { kind: 'DISRUPTION', effects };
  if (s.strategy === 'MANUAL') return { kind: 'MANUAL', effects, changes };
  const strategy = AUTO_STRATEGIES.find((x) => x === s.strategy);
  if (!strategy) throw new Error(`Scenario ${s.scenarioId} has an unknown strategy ${String(s.strategy)}`);
  return { kind: 'ALTERNATIVE', strategy, effects };
}

async function scenarioEffects(execute: Execute, scenarioIds: string[]): Promise<Map<string, Effect[]>> {
  const links = await select<Row>(
    execute,
    `SELECT se.scenario_id, e.disruption_id, e.effect_id FROM schedule_scenario_effect se JOIN disruption_effect e ON e.effect_id = se.effect_id ` +
      `WHERE se.scenario_id IN (${inList(scenarioIds.length)}) ORDER BY se.scenario_id, e.created_at, e.effect_id`,
    scenarioIds,
  );
  const stored = await readEffects(execute, [...new Set(links.map((l) => text(l.disruption_id)))]);
  const byEffect = new Map([...stored.values()].flat().map((e) => [e.effectId, e.effect]));
  const result = new Map<string, Effect[]>();
  for (const l of links) {
    const effect = byEffect.get(text(l.effect_id));
    // A withdrawn effect no longer applies.
    if (effect) result.set(text(l.scenario_id), [...(result.get(text(l.scenario_id)) ?? []), effect]);
  }
  return result;
}

async function scenarioChanges(execute: Execute, scenarioIds: string[]): Promise<Map<string, Change[]>> {
  const rows = await select<Row>(
    execute,
    'SELECT scenario_id, change_type, order_operation_id, equipment_id, not_before, before_order_operation_id FROM schedule_scenario_change ' +
      `WHERE scenario_id IN (${inList(scenarioIds.length)}) ORDER BY scenario_id, created_at, scenario_change_id`,
    scenarioIds,
  );
  const result = new Map<string, Change[]>();
  for (const r of rows) {
    const c = changeFromRow(r);
    if (c) result.set(text(r.scenario_id), [...(result.get(text(r.scenario_id)) ?? []), c]);
  }
  return result;
}

export function changeFromRow(r: Row): Change | null {
  const operationId = text(r.order_operation_id);
  switch (text(r.change_type)) {
    case 'ASSIGN_EQUIPMENT':
      return { type: 'ASSIGN_EQUIPMENT', operationId, equipmentId: text(r.equipment_id) };
    case 'NOT_BEFORE': {
      const t = parseTime(timeText(r.not_before));
      return t === undefined ? null : { type: 'NOT_BEFORE', operationId, notBefore: t };
    }
    case 'PLACE_BEFORE':
      return { type: 'PLACE_BEFORE', operationId, beforeOperationId: text(r.before_order_operation_id) };
    default:
      return null;
  }
}

/** The latest COMPLETED import batch of each input type. */
async function latestInputs(execute: Execute): Promise<Array<[string, string]>> {
  const result: Array<[string, string]> = [];
  for (const [inputType, table] of Object.entries(INPUT_TABLES)) {
    const [row] = await select<Row>(
      execute,
      "SELECT import_batch_id FROM system_import_batch WHERE entity_type = ? AND batch_status = 'COMPLETED' ORDER BY completed_at DESC, import_batch_id DESC LIMIT 1",
      [table],
    );
    if (row) result.push([inputType, text(row.import_batch_id)]);
  }
  return result;
}

const FACT_TABLES = ['fact_bom_explosion', 'fact_material_requirement', 'fact_material_projection', 'fact_work_center_capacity', 'fact_equipment_capacity', 'fact_order_delivery_risk'] as const;

/**
 * Clears what an earlier, killed attempt left for a scenario that is still COMPUTING: its runs (even one
 * that completed before the attempt died before the scenario was marked) and their rows.
 */
async function clearLeftovers(execute: Execute, scenarioId: string, now: Date): Promise<void> {
  const runs = await select<Row>(
    execute,
    "SELECT calculation_run_id FROM system_calculation_run WHERE scenario_id = ? AND run_status IN ('RUNNING', 'COMPLETED') ORDER BY calculation_run_id",
    [scenarioId],
  );
  const runIds = runs.map((r) => text(r.calculation_run_id));
  if (runIds.length > 0) {
    for (const table of FACT_TABLES) await execute(`DELETE FROM ${table} WHERE calculation_run_id IN (${inList(runIds.length)})`, runIds);
    await execute(
      `UPDATE system_calculation_run SET run_status = 'FAILED', completed_at = ?, error_message = ? WHERE calculation_run_id IN (${inList(runIds.length)})`,
      [nowText(now), 'Stopped before it finished; computed again.', ...runIds],
    );
  }
  for (const table of ['schedule_operation', 'schedule_constraint_violation', 'schedule_kpi']) await execute(`DELETE FROM ${table} WHERE scenario_id = ?`, [scenarioId]);
}

const t = (m: number) => sqlTime(m);
const q = (v: bigint) => formatDecimal(v);

async function writeScenario(execute: Execute, s: ScenarioToCompute, plantId: string, r: ScenarioResult, inputs: Array<[string, string]>, now: Date): Promise<void> {
  await clearLeftovers(execute, s.scenarioId, now);
  const at = nowText(now);
  const runId = newId();
  await insertRows(
    execute,
    'system_calculation_run',
    ['calculation_run_id', 'calculation_type', 'scenario_id', 'calculation_version', 'input_snapshot_reference', 'run_status', 'started_at', 'completed_at', 'error_message'],
    [[runId, 'SCHEDULING', s.scenarioId, ENGINE_VERSION, null, 'RUNNING', at, null, null]],
  );
  const fact = (row: unknown[]) => [newId(), ...row, runId, at];
  await insertRows(
    execute,
    'fact_bom_explosion',
    ['explosion_id', 'production_order_id', 'parent_item_id', 'component_item_id', 'bom_id', 'level_no', 'required_qty', 'uom', 'covered_by_order_id', 'calculation_run_id', 'calculated_at'],
    r.explosion.map((e) => fact([e.orderId, e.parentItemId, e.componentItemId, e.bomId, e.level, q(e.requiredQty), e.uom, e.coveredByOrderId])),
  );
  await insertRows(
    execute,
    'fact_material_requirement',
    ['requirement_id', 'production_order_id', 'item_id', 'gross_requirement_qty', 'scrap_adjusted_qty', 'allocated_qty', 'available_qty', 'shortage_qty', 'required_by_time', 'calculation_run_id', 'calculated_at'],
    r.requirements.map((x) => fact([x.orderId, x.itemId, q(x.grossQty), q(x.scrapAdjustedQty), q(x.allocatedQty), q(x.availableQty), q(x.shortageQty), t(x.requiredBy)])),
  );
  await insertRows(
    execute,
    'fact_material_projection',
    ['projection_id', 'item_id', 'plant_id', 'location_id', 'bucket_start', 'opening_qty', 'incoming_qty', 'demand_qty', 'projected_qty', 'safety_stock_qty', 'stockout_qty', 'safety_breach_qty', 'calculation_run_id', 'calculated_at'],
    r.projection.map((p) => fact([p.itemId, plantId, null, t(p.time), q(p.openingQty), q(p.incomingQty), q(p.demandQty), q(p.projectedQty), q(p.safetyStockQty), q(p.stockoutQty), q(p.safetyBreachQty)])),
  );
  await insertRows(
    execute,
    'fact_work_center_capacity',
    ['capacity_id', 'work_center_id', 'shift_start', 'shift_end', 'available_minutes', 'planned_load_minutes', 'remaining_minutes', 'utilization_pct', 'calculation_run_id', 'calculated_at'],
    r.workCenterCapacity.map((w) => fact([w.workCenterId, t(w.shiftStart), t(w.shiftEnd), w.availableMinutes, w.loadMinutes, w.remainingMinutes, q(w.utilizationPct)])),
  );
  await insertRows(
    execute,
    'fact_equipment_capacity',
    ['equipment_capacity_id', 'equipment_id', 'shift_start', 'shift_end', 'scheduled_minutes', 'downtime_minutes', 'available_minutes', 'planned_load_minutes', 'utilization_pct', 'calculation_run_id', 'calculated_at'],
    r.equipmentCapacity.map((m) => fact([m.equipmentId, t(m.shiftStart), t(m.shiftEnd), m.scheduledMinutes, m.downtimeMinutes, m.availableMinutes, m.loadMinutes, q(m.utilizationPct)])),
  );
  await insertRows(
    execute,
    'fact_order_delivery_risk',
    ['delivery_risk_id', 'production_order_id', 'expected_completion', 'due_date', 'lateness_minutes', 'material_risk', 'capacity_risk', 'delivery_risk', 'risk_reason', 'calculation_run_id', 'calculated_at'],
    r.deliveryRisk.map((d) => fact([d.orderId, d.expectedCompletion === null ? null : t(d.expectedCompletion), t(d.due), d.latenessMinutes, d.materialRisk, d.capacityRisk, d.deliveryRisk, d.reason || null])),
  );
  const statuses = operationStatuses(r);
  await insertRows(
    execute,
    'schedule_operation',
    [
      'schedule_operation_id', 'scenario_id', 'production_order_id', 'routing_operation_id', 'work_center_id', 'equipment_id', 'sequence_no', 'scheduled_start', 'scheduled_end',
      'setup_minutes', 'changeover_minutes', 'run_minutes', 'baseline_start', 'baseline_equipment_id', 'operation_status', 'created_at', 'paused_at', 'resumed_at',
    ],
    r.operations.map((o) => [
      newId(), s.scenarioId, o.orderId, o.routingOperationId, o.workCenterId, o.equipmentId, o.machineSequence, t(o.start), t(o.end), o.setupMinutes, o.changeoverMinutes, o.runMinutes,
      o.baselineStart === null ? null : t(o.baselineStart), o.baselineEquipmentId, statuses.get(o.operationId)!, at,
      o.pause ? t(o.pause.start) : null, o.pause ? t(o.pause.end) : null,
    ]),
  );
  await insertRows(
    execute,
    'schedule_constraint_violation',
    ['violation_id', 'scenario_id', 'constraint_type', 'affected_entity_type', 'affected_entity_id', 'severity', 'violation_minutes', 'violation_qty', 'description', 'created_at'],
    r.violations.map((v) => [newId(), s.scenarioId, v.constraintType, v.entityType, v.entityId, v.severity, v.minutes ?? null, v.qty === undefined ? null : q(v.qty), v.description, at]),
  );
  await insertRows(
    execute,
    'schedule_kpi',
    ['schedule_kpi_id', 'scenario_id', 'kpi_name', 'kpi_value', 'unit', 'calculated_at'],
    KPI_NAMES.map((k) => [newId(), s.scenarioId, k, q(r.kpis[k]), KPI_UNITS[k], at]),
    ['kpi_value', 'unit', 'calculated_at'],
  );
  await insertRows(
    execute,
    'schedule_scenario_input',
    ['scenario_input_id', 'scenario_id', 'input_type', 'source_snapshot_id', 'data_version', 'created_at'],
    inputs.map(([type, batch]) => [newId(), s.scenarioId, type, batch, DATA_DICTIONARY_VERSION, at]),
    ['source_snapshot_id', 'data_version', 'created_at'],
  );
  await execute("UPDATE system_calculation_run SET run_status = 'COMPLETED', completed_at = ? WHERE calculation_run_id = ?", [nowText(now), runId]);
}

/** The latest completed calculation run of a scenario: the run its stored figures come from; null when none. */
export async function latestRun(execute: Execute, scenarioId: string): Promise<string | null> {
  const [run] = await select<Row>(
    execute,
    "SELECT calculation_run_id FROM system_calculation_run WHERE scenario_id = ? AND run_status = 'COMPLETED' ORDER BY completed_at DESC, calculation_run_id LIMIT 1",
    [scenarioId],
  );
  return run ? text(run.calculation_run_id) : null;
}

/** KPIs of computed scenarios, by scenario. */
export async function readKpis(execute: Execute, scenarioIds: string[]): Promise<Map<string, { kpis: Kpis; ids: Map<string, string> }>> {
  const result = new Map<string, { kpis: Kpis; ids: Map<string, string> }>();
  if (scenarioIds.length === 0) return result;
  const rows = await select<Row>(
    execute,
    `SELECT schedule_kpi_id, scenario_id, kpi_name, kpi_value FROM schedule_kpi WHERE scenario_id IN (${inList(scenarioIds.length)}) ORDER BY scenario_id, kpi_name`,
    scenarioIds,
  );
  for (const r of rows) {
    const id = text(r.scenario_id);
    const entry = result.get(id) ?? { kpis: Object.fromEntries(KPI_NAMES.map((k) => [k, 0n])) as Kpis, ids: new Map<string, string>() };
    const name = KPI_NAMES.find((k) => k === text(r.kpi_name));
    if (name) {
      entry.kpis[name] = fromSql(r.kpi_value);
      entry.ids.set(name, text(r.schedule_kpi_id));
    }
    result.set(id, entry);
  }
  return result;
}

/** The scenarios of the current set, as ranking sees them (only COMPUTED ones can be ranked). */
export async function rankableSet(execute: Execute, disruptionId: string): Promise<{ root: Row | undefined; scenarios: Row[]; ranked: Array<Rankable & { kpiIds: Map<string, string> }>; kpis: Map<string, { kpis: Kpis; ids: Map<string, string> }> }> {
  const root = await currentSetRoot(execute, disruptionId);
  if (!root) return { root, scenarios: [], ranked: [], kpis: new Map() };
  const scenarios = await select<Row>(
    execute,
    'SELECT scenario_id, scenario_name, scenario_type, strategy, status, is_feasible, created_at FROM schedule_scenario ' +
      "WHERE (scenario_id = ? OR parent_scenario_id = ?) AND status <> 'SUPERSEDED' ORDER BY created_at, scenario_id",
    [text(root.scenario_id), text(root.scenario_id)],
  );
  const computed = scenarios.filter((s) => isComputed(text(s.status)));
  const kpis = await readKpis(execute, computed.map((s) => text(s.scenario_id)));
  const ranked = rank(
    computed
      // A rejected option keeps its figures on screen but is not ranked again.
      .filter((s) => text(s.scenario_type) === 'ALTERNATIVE' && text(s.status) !== 'REJECTED' && kpis.has(text(s.scenario_id)))
      .map((s) => ({
        scenarioId: text(s.scenario_id),
        name: currentScenarioName(text(s.scenario_name)),
        strategy: text(s.strategy) as Strategy,
        feasible: isTrue(s.is_feasible),
        kpis: kpis.get(text(s.scenario_id))!.kpis,
        kpiIds: kpis.get(text(s.scenario_id))!.ids,
      })),
  );
  return { root, scenarios, ranked, kpis };
}

/** True when an option of the set has been approved: then it takes no more what-ifs or decisions. */
export async function setIsDecided(execute: Execute, rootScenarioId: string): Promise<boolean> {
  const [row] = await select<Row>(execute, "SELECT COUNT(*) AS n FROM schedule_scenario WHERE parent_scenario_id = ? AND status = 'APPROVED'", [rootScenarioId]);
  return Number(row?.n ?? 0) > 0;
}

export const isComputed = (status: string) => status === 'COMPUTED' || status === 'APPROVED' || status === 'REJECTED';
export const isTrue = (v: unknown) => v === true || v === 1 || v === '1';

/**
 * Keeps one PROPOSED recommendation per set, for the best feasible option. Written new when the best
 * changes (a what-if can beat A to D); the old one is superseded after the new one is in.
 */
export async function refreshRecommendation(execute: Execute, disruptionId: string, now: Date): Promise<void> {
  const { root, scenarios, ranked, kpis } = await rankableSet(execute, disruptionId);
  // Once an option is approved the set is decided: a what-if finishing later doesn't propose another.
  if (!root || scenarios.some((s) => text(s.status) === 'APPROVED')) return;
  const parent = kpis.get(text(root.scenario_id));
  const current = await select<Row>(
    execute,
    "SELECT r.recommendation_id, r.scenario_id FROM schedule_recommendation r JOIN schedule_scenario s ON s.scenario_id = r.scenario_id " +
      "WHERE r.status = 'PROPOSED' AND (s.scenario_id = ? OR s.parent_scenario_id = ?) ORDER BY r.created_at DESC, r.recommendation_id",
    [text(root.scenario_id), text(root.scenario_id)],
  );
  const best = ranked[0];
  if (best && current.length === 1 && text(current[0].scenario_id) === best.scenarioId) return;
  let keep: string | null = null;
  if (best && parent) {
    const counts = await select<Row>(
      execute,
      'SELECT severity, constraint_type, COUNT(*) AS n FROM schedule_constraint_violation WHERE scenario_id = ? GROUP BY severity, constraint_type ORDER BY severity, constraint_type',
      [text(root.scenario_id)],
    );
    const problems = counts.map((c) => ({ severity: text(c.severity) as Severity, constraintType: text(c.constraint_type) as ConstraintType, count: Number(c.n) }));
    const rec = recommend(ranked, { kpis: parent.kpis, problems })!;
    keep = newId();
    const evidence = KPI_NAMES.map((k) => ({
      figure: k,
      value: formatDecimal(best.kpis[k]),
      ref: { table: 'schedule_kpi', id: best.kpiIds.get(k) ?? null, column: 'kpi_value' },
      scenario_id: best.scenarioId,
    }));
    await insertRows(
      execute,
      'schedule_recommendation',
      ['recommendation_id', 'scenario_id', 'recommendation_type', 'description', 'expected_impact_json', 'evidence_json', 'status', 'created_at'],
      [[keep, best.scenarioId, rec.type, rec.description, JSON.stringify(rec.expectedImpact), JSON.stringify(evidence), 'PROPOSED', nowText(now)]],
    );
  }
  const stale = current.map((r) => text(r.recommendation_id)).filter((id) => id !== keep);
  if (stale.length > 0) await execute(`UPDATE schedule_recommendation SET status = 'SUPERSEDED' WHERE recommendation_id IN (${inList(stale.length)})`, stale);
}
