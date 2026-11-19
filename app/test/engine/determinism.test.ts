// Determinism and a property test (build plan, Phase 3 "Determinism").
// - Every strategy run twice on the sample plant gives byte-for-byte the same output.
// - 200 seeded random disruptions: every scenario computes without an error, the validator's verdict is
//   the scenario's, and every schedule called feasible also passes a second, much simpler checker
//   written here, so a validator bug can't hide a broken schedule.

import { describe, expect, it } from 'vitest';
import { workingBlocks } from '../../src/engine/calendar';
import { computeScenario, freezeTime } from '../../src/engine/engine';
import { explode } from '../../src/engine/explosion';
import { applyEffects } from '../../src/engine/overlay';
import { units } from '../../src/engine/qty';
import { AUTO_STRATEGIES, type Effect, type PlantModel, type ScenarioResult, type ScenarioSpec } from '../../src/engine/types';
import { validate } from '../../src/engine/validator';
import { sampleModel } from '../support/sample-model';

const json = (value: unknown) => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Map ? [...v.entries()] : v));

describe('determinism', () => {
  const effects: Effect[] = [{ type: 'DELAY_RECEIPT', purchaseOrderLineId: 'POL-3001', deltaMinutes: 1_080 }];
  const specs: ScenarioSpec[] = [
    { kind: 'BASELINE' },
    { kind: 'DISRUPTION', effects },
    ...AUTO_STRATEGIES.map((strategy): ScenarioSpec => ({ kind: 'ALTERNATIVE', strategy, effects })),
    { kind: 'MANUAL', effects, changes: [{ type: 'PLACE_BEFORE', operationId: 'MO-1002|10', beforeOperationId: 'MO-1001|10' }] },
  ];

  it.each(specs.map((s) => [s.kind === 'ALTERNATIVE' ? s.strategy : s.kind, s] as const))('%s gives the same output twice, from separately built models', (_name, spec) => {
    const first = json(computeScenario(sampleModel(), spec));
    const second = json(computeScenario(sampleModel(), spec));
    expect(second).toBe(first);
  });
});

/** mulberry32: a small seeded generator, so a failure can be replayed from its seed. */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(list: T[]): T => list[int(0, list.length - 1)];
  return { int, pick };
}

function randomEffects(model: PlantModel, seed: number): Effect[] {
  const r = generator(seed);
  const effects: Effect[] = [];
  const machines = [...model.machines.keys()].sort();
  const stocked = [...new Set(model.stock.filter((s) => s.available > 0n).map((s) => s.itemId))].sort();
  for (let i = r.int(1, 3); i > 0; i -= 1) {
    switch (r.int(0, 3)) {
      case 0:
        effects.push({ type: 'DELAY_RECEIPT', purchaseOrderLineId: r.pick(model.receipts).purchaseOrderLineId, deltaMinutes: r.int(-2_880, 5_760) });
        break;
      case 1: {
        const start = r.int(model.planningStart, model.planningEnd - 60);
        effects.push({ type: 'EQUIPMENT_UNAVAILABLE', equipmentId: r.pick(machines), start, end: r.int(0, 4) === 0 ? null : start + r.int(60, 4_320) });
        break;
      }
      case 2:
        effects.push({ type: 'QUALITY_BLOCK', itemId: r.pick(stocked), qty: units(r.int(1, 60)), locationId: null });
        break;
      default:
        effects.push({ type: 'PRIORITY_CHANGE', orderId: r.pick(model.orders).id, newPriority: r.int(1, 5) });
    }
  }
  return effects;
}

/** A second checker, written as plainly as possible: overlaps, machines, working time, downtime, sequence. */
function simpleCheck(model: PlantModel, effects: Effect[], result: ScenarioResult): string[] {
  const problems: string[] = [];
  const view = applyEffects(model, effects);
  const blocks = workingBlocks(model.shifts);
  const ops = new Map(model.operations.map((o) => [o.id, o]));
  // The plan can't change before the first machine outage struck.
  const outages = effects.flatMap((e) => (e.type === 'EQUIPMENT_UNAVAILABLE' ? [e.start] : []));
  const freeze = outages.length > 0 ? Math.min(model.planningEnd, Math.max(model.planningStart, ...[Math.min(...outages)])) : model.planningStart;
  for (const s of result.operations) {
    if (!s.placed || !s.equipmentId) {
      problems.push(`${s.operationId} not placed`);
      continue;
    }
    const op = ops.get(s.operationId)!;
    const started = op.baselineStart !== null && op.baselineEquipmentId !== null && op.baselineStart < freeze;
    if (started && (s.start !== op.baselineStart || s.equipmentId !== op.baselineEquipmentId)) problems.push(`${s.operationId} had started but moved`);
    if (!started && s.start < freeze) problems.push(`${s.operationId} starts before the outage`);
    if (s.pause && !started) problems.push(`${s.operationId} pauses without having started`);
    if (!(model.capable.get(op.routingOperationId) ?? []).some((c) => c.equipmentId === s.equipmentId)) problems.push(`${s.operationId} on ${s.equipmentId}`);
    if (!model.machines.get(s.equipmentId)?.active) problems.push(`${s.operationId} on an inactive machine`);
    if (s.start < model.planningStart || s.end > model.planningEnd) problems.push(`${s.operationId} outside the horizon`);
    // A paused operation runs in two spans, either side of its pause.
    const spans: Array<[number, number]> = s.pause ? [[s.start, s.pause.start], [s.pause.end, s.end]] : [[s.start, s.end]];
    for (const [x, y] of spans) {
      if (!blocks.some(([a, b]) => x >= a && y <= b)) problems.push(`${s.operationId} outside working time`);
      for (const [a, b] of view.downWindows.get(s.equipmentId) ?? []) if (x < b && y > a) problems.push(`${s.operationId} during downtime`);
    }
    if (spans.reduce((sum, [x, y]) => sum + y - x, 0) !== s.setupMinutes + s.changeoverMinutes + s.runMinutes) problems.push(`${s.operationId} duration`);
  }
  const placed = result.operations.filter((s) => s.placed);
  for (const a of placed) {
    for (const b of placed) {
      if (a !== b && a.equipmentId === b.equipmentId && a.start < b.end && b.start < a.end) problems.push(`${a.operationId} overlaps ${b.operationId}`);
    }
  }
  const byOrder = new Map<string, typeof placed>();
  for (const s of placed) byOrder.set(s.orderId, [...(byOrder.get(s.orderId) ?? []), s]);
  for (const list of byOrder.values()) {
    list.sort((x, y) => ops.get(x.operationId)!.sequenceNo - ops.get(y.operationId)!.sequenceNo);
    for (let i = 1; i < list.length; i += 1) {
      const transfer = model.routingOperations.get(list[i - 1].routingOperationId)!.transferMinutes;
      if (list[i].start < list[i - 1].end + transfer) problems.push(`${list[i].operationId} before ${list[i - 1].operationId}`);
    }
  }
  if (result.requirements.some((r) => r.shortageQty > 0n)) problems.push('a material shortage');
  return problems;
}

describe('200 seeded random disruptions', () => {
  const model = sampleModel();
  const explosion = explode(model);
  const SEEDS = Array.from({ length: 200 }, (_, i) => 1_000 + i);
  let feasibleCount = 0;

  it.each(SEEDS)('seed %i: every scenario computes and every feasible schedule is valid', (seed) => {
    const effects = randomEffects(model, seed);
    const specs: ScenarioSpec[] = [{ kind: 'DISRUPTION', effects }, ...AUTO_STRATEGIES.map((strategy): ScenarioSpec => ({ kind: 'ALTERNATIVE', strategy, effects }))];
    for (const spec of specs) {
      const result = computeScenario(model, spec);
      // The validator, run again on the stored output, agrees with the scenario's verdict.
      const again = validate(applyEffects(model, effects), explosion, result.operations, [], freezeTime(model, effects));
      expect(again.some((v) => v.severity === 'ERROR')).toBe(!result.feasible);
      // Every operation of the queue appears once.
      expect(new Set(result.operations.map((s) => s.operationId)).size).toBe(result.operations.length);
      if (spec.kind === 'ALTERNATIVE' && result.feasible) {
        feasibleCount += 1;
        expect(simpleCheck(model, effects, result), `seed ${seed} ${spec.strategy}`).toEqual([]);
      }
      // An infeasible schedule says why.
      if (!result.feasible) expect(result.violations.some((v) => v.severity === 'ERROR')).toBe(true);
    }
  });

  it('finds most alternatives feasible (the property test is not vacuous)', () => {
    expect(feasibleCount).toBeGreaterThan(400);
  });
});
