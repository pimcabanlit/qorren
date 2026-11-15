// What-ifs (MANUAL scenarios): the KEEP_SEQUENCE schedule with a planner's changes as extra rules, judged
// by the same validator. A change that breaks a hard constraint is applied anyway, so the scenario
// comes back infeasible with the violation that says why.

import { describe, expect, it } from 'vitest';
import { computeScenario } from '../../src/engine/engine';
import { toMinutes } from '../../src/engine/time';
import type { Change, Effect, PlantModel } from '../../src/engine/types';
import { sampleModel } from '../support/sample-model';
import { DELAY_POL_3001 } from '../support/worked-example';

const model = sampleModel();
const effects: Effect[] = [DELAY_POL_3001];
const run = (changes: Change[], extra: Effect[] = [], m: PlantModel = model) => computeScenario(m, { kind: 'MANUAL', effects: [...effects, ...extra], changes });
const errorsOf = (r: ReturnType<typeof run>) => r.violations.filter((v) => v.severity === 'ERROR');
const opOf = (r: ReturnType<typeof run>, id: string) => r.operations.find((s) => s.operationId === id)!;

describe('what-if (MANUAL)', () => {
  it('comes back infeasible with an EQUIPMENT error for a machine that cannot run the operation', () => {
    const r = run([{ type: 'ASSIGN_EQUIPMENT', operationId: 'MO-1001|10', equipmentId: 'TST-01' }]);
    expect(r.feasible).toBe(false);
    expect(errorsOf(r).some((v) => v.constraintType === 'EQUIPMENT' && v.operationId === 'MO-1001|10')).toBe(true);
    expect(opOf(r, 'MO-1001|10').equipmentId).toBe('TST-01');
  });

  it('comes back infeasible with a CAPACITY error for a machine unavailable for the rest of the horizon', () => {
    const outage: Effect = { type: 'EQUIPMENT_UNAVAILABLE', equipmentId: 'ASM-02', start: model.planningStart, end: null };
    const r = run([{ type: 'ASSIGN_EQUIPMENT', operationId: 'MO-1001|10', equipmentId: 'ASM-02' }], [outage]);
    expect(r.feasible).toBe(false);
    expect(errorsOf(r).some((v) => v.constraintType === 'CAPACITY' && v.operationId === 'MO-1001|10')).toBe(true);
  });

  it('comes back infeasible with an EQUIPMENT or CAPACITY error for an inactive machine', () => {
    const machines = new Map(model.machines);
    machines.set('ASM-02', { ...machines.get('ASM-02')!, active: false });
    const r = run([{ type: 'ASSIGN_EQUIPMENT', operationId: 'MO-1001|10', equipmentId: 'ASM-02' }], [], { ...model, machines });
    expect(r.feasible).toBe(false);
    expect(errorsOf(r).some((v) => (v.constraintType === 'CAPACITY' || v.constraintType === 'EQUIPMENT') && v.operationId === 'MO-1001|10')).toBe(true);
  });

  it('is feasible with KPIs for a change that works: MO-1002 before MO-1001 on ASM-01', () => {
    const r = run([{ type: 'PLACE_BEFORE', operationId: 'MO-1002|10', beforeOperationId: 'MO-1001|10' }]);
    expect(errorsOf(r)).toEqual([]);
    expect(r.feasible).toBe(true);
    expect(opOf(r, 'MO-1002|10').start).toBeLessThan(opOf(r, 'MO-1001|10').start);
    expect(r.kpis.LATE_ORDERS).toBe(0n);
    expect(r.violations.some((v) => /could not be applied/.test(v.description))).toBe(false);
  });

  it('moves an operation to an alternative machine when asked', () => {
    const r = run([{ type: 'ASSIGN_EQUIPMENT', operationId: 'MO-1002|10', equipmentId: 'ASM-02' }]);
    expect(r.feasible).toBe(true);
    expect(opOf(r, 'MO-1002|10').equipmentId).toBe('ASM-02');
    // 30 × 10 ÷ 0.8 = 375 run minutes on the slower machine, 435 with its setup.
    expect(opOf(r, 'MO-1002|10').runMinutes).toBe(375);
  });

  it('holds an operation back with NOT_BEFORE', () => {
    const notBefore = toMinutes('2026-12-10 06:00');
    const r = run([{ type: 'NOT_BEFORE', operationId: 'MO-1002|10', notBefore }]);
    expect(opOf(r, 'MO-1002|10').start).toBeGreaterThanOrEqual(notBefore);
    expect(r.feasible).toBe(true);
    expect(r.kpis.LATE_ORDERS).toBe(10_000n);
  });

  it('warns when a change cannot be honoured', () => {
    // MO-1003's test can't run before its own assembly.
    const r = run([{ type: 'PLACE_BEFORE', operationId: 'MO-1003|20', beforeOperationId: 'MO-1003|10' }]);
    expect(r.violations.some((v) => v.severity === 'WARNING' && /could not be applied/.test(v.description))).toBe(true);
  });
});
