// The engine's entry point: one scenario in, every figure out. The steps, in order:
//   1. lay the scenario's effects over the plant data (overlay.ts),
//   2. explode the BOMs into each order's material needs (explosion.ts),
//   3. build the schedule by the scenario's strategy (scheduler.ts), keeping what had started before a
//      machine outage struck where it was (`freezeTime`),
//   4. check it against the hard constraints, separately (validator.ts),
//   5. compute the material, capacity and risk figures and the KPIs (material.ts, analytics.ts, kpis.ts).
// The scenario is feasible only when step 4 finds no ERROR. Pure: the same model and spec always give
// the same result, with no IDs, clock or randomness inside.

import { deliveryRisk, DEFAULT_RISK_THRESHOLDS, equipmentCapacity, workCenterCapacity, type RiskThresholds } from './analytics';
import { explode } from './explosion';
import { computeKpis } from './kpis';
import { allocate, project } from './material';
import { applyEffects } from './overlay';
import { schedule, type ScheduleMode } from './scheduler';
import type { Change, Effect, Minutes, PlantModel, ScenarioResult, ScenarioSpec } from './types';
import { materialDemand, validate } from './validator';

/**
 * The engine version, written to system_calculation_run.calculation_version. It equals the app's
 * package.json version (a test checks it); change both whenever the engine's output can change.
 */
export const ENGINE_VERSION = '0.5.0';

export function modeOf(spec: ScenarioSpec): ScheduleMode {
  switch (spec.kind) {
    case 'BASELINE':
    case 'DISRUPTION':
      return { kind: 'FIXED' };
    case 'ALTERNATIVE':
      return { kind: 'STRATEGY', strategy: spec.strategy };
    case 'MANUAL':
      return { kind: 'MANUAL', changes: spec.changes };
  }
}

/**
 * When the disruption struck, so a rescheduled plan can't change what came before: the earliest start
 * of a machine outage among the effects, kept inside the horizon. Other effects (a late delivery, a
 * quality block, a priority change) are known before the plan starts, so nothing is frozen for them.
 */
export function freezeTime(model: PlantModel, effects: Effect[]): Minutes {
  const starts = effects.flatMap((e) => (e.type === 'EQUIPMENT_UNAVAILABLE' ? [e.start] : []));
  if (starts.length === 0) return model.planningStart;
  return Math.min(model.planningEnd, Math.max(model.planningStart, Math.min(...starts)));
}

export function computeScenario(model: PlantModel, spec: ScenarioSpec, thresholds: RiskThresholds = DEFAULT_RISK_THRESHOLDS): ScenarioResult {
  const effects = spec.kind === 'BASELINE' ? [] : spec.effects;
  const changes: Change[] = spec.kind === 'MANUAL' ? spec.changes : [];
  const view = applyEffects(model, effects);
  const explosion = explode(model);
  const frozenUntil = freezeTime(model, effects);
  const operations = schedule(view, explosion, modeOf(spec), frozenUntil);
  const violations = validate(view, explosion, operations, changes, frozenUntil);

  const byOperation = new Map(operations.map((s) => [s.operationId, s]));
  const requirements = allocate(view, materialDemand(view, explosion, byOperation));
  const projection = project(view, requirements);
  const machineRows = equipmentCapacity(view, operations);
  const workCenterRows = workCenterCapacity(view, machineRows);
  const risk = deliveryRisk(view, operations, requirements, projection, machineRows, thresholds);

  return {
    operations,
    violations,
    feasible: !violations.some((v) => v.severity === 'ERROR'),
    kpis: computeKpis(view, operations, projection, machineRows),
    explosion: explosion.rows,
    requirements,
    projection,
    equipmentCapacity: machineRows,
    workCenterCapacity: workCenterRows,
    deliveryRisk: risk,
  };
}

/** An operation's status in schedule_operation: INFEASIBLE when unplaced or named by an ERROR. */
export function operationStatuses(result: ScenarioResult): Map<string, 'FEASIBLE' | 'INFEASIBLE'> {
  const bad = new Set(result.violations.filter((v) => v.severity === 'ERROR' && v.operationId).map((v) => v.operationId!));
  return new Map(result.operations.map((s) => [s.operationId, !s.placed || bad.has(s.operationId) ? 'INFEASIBLE' : 'FEASIBLE']));
}
