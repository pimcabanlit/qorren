// The validator is separate from the scheduler and trusts nothing it is given. These tests take the
// sample plant's baseline schedule (which the validator passes) and break it by hand, one hard
// constraint at a time; each break must come back as an ERROR of the right type.

import { describe, expect, it } from 'vitest';
import { explode } from '../../src/engine/explosion';
import { applyEffects } from '../../src/engine/overlay';
import { schedule } from '../../src/engine/scheduler';
import { toMinutes } from '../../src/engine/time';
import type { Effect, ScheduledOperation } from '../../src/engine/types';
import { validate } from '../../src/engine/validator';
import { BREAKDOWN_ASM_02, sampleModel } from '../support/sample-model';
import { DELAY_POL_3001 } from '../support/worked-example';

const model = sampleModel();
const explosion = explode(model);
const baselineView = applyEffects(model, []);
const baseline = schedule(baselineView, explosion, { kind: 'FIXED' });

/** The baseline schedule with one operation changed. */
function withChange(operationId: string, change: Partial<ScheduledOperation>): ScheduledOperation[] {
  const found = baseline.find((s) => s.operationId === operationId);
  if (!found) throw new Error(`No operation ${operationId}`);
  return baseline.map((s) => (s.operationId === operationId ? { ...s, ...change } : { ...s }));
}

function errors(schedule: ScheduledOperation[], effects: Effect[] = []) {
  return validate(applyEffects(model, effects), explosion, schedule).filter((v) => v.severity === 'ERROR');
}

const op = (id: string) => baseline.find((s) => s.operationId === id)!;
const at = toMinutes;

describe('validator', () => {
  it('passes the baseline plan', () => {
    expect(errors(baseline)).toEqual([]);
  });

  it('catches two operations at once on a machine (CAPACITY)', () => {
    // MO-1002 moved onto MO-1001's slot on ASM-01, both 12-08 from 06:00.
    const mo1002 = op('MO-1002|10');
    const start = at('2026-12-08 06:00');
    const found = errors(withChange('MO-1002|10', { start, end: start + (mo1002.end - mo1002.start) }));
    expect(found.some((v) => v.constraintType === 'CAPACITY' && /MO-100[12] operation 10 \(ASM\) overlaps MO-100[12]/.test(v.description))).toBe(true);
  });

  it('catches an operation that starts before the one before it has finished (SEQUENCE)', () => {
    // MO-1003's test on TST-01 moved to start while its assembly is still running.
    const assembly = op('MO-1003|10');
    const test = op('MO-1003|20');
    const start = assembly.start + 30;
    const found = errors(withChange('MO-1003|20', { start, end: start + (test.end - test.start) }));
    expect(found.some((v) => v.constraintType === 'SEQUENCE' && v.operationId === 'MO-1003|20')).toBe(true);
  });

  it('catches an operation during downtime (DOWNTIME)', () => {
    // ASM-02 breaks down on Dec 9 from 10:00 to 18:00; MO-1009's assembly is planned there from 10:27 to 12:15.
    const found = errors(baseline, [BREAKDOWN_ASM_02]);
    expect(found.some((v) => v.constraintType === 'DOWNTIME' && v.operationId === 'MO-1009|10' && v.minutes === 108)).toBe(true);
  });

  it('catches an operation that starts before its material is there (MATERIAL)', () => {
    // The baseline times with POL-3001 18 hours late: MO-1002 starts with 3 of its 10 castings.
    const found = errors(baseline, [DELAY_POL_3001]);
    expect(found.map((v) => [v.constraintType, v.entityId, v.qty])).toEqual([['MATERIAL', 'MO-1002', 70_000n]]);
  });

  it('catches an operation that starts before its material is there, moved by hand (MATERIAL)', () => {
    // MO-1001 moved to 12-08 14:00 and MO-1002 to 06:00 is fine; MO-1002 moved to 12-08 00:00 is outside
    // working time; so move the HSG-300 order before POL-3002 arrives instead.
    const order = model.orders.find((o) => (explosion.needs.get(o.id) ?? []).some((n) => n.itemId === 'HSG-300'))!;
    const first = model.operations.filter((o) => o.orderId === order.id).sort((a, b) => a.sequenceNo - b.sequenceNo)[0];
    const s = op(first.id);
    const start = at('2026-12-08 22:00') - (s.end - s.start); // the end of Dec 8, before 12-09 00:00
    const found = errors(withChange(first.id, { start, end: start + (s.end - s.start) }));
    expect(found.some((v) => v.constraintType === 'MATERIAL' && v.entityId === order.id)).toBe(true);
  });

  it('catches an operation on a machine not listed for it (EQUIPMENT)', () => {
    const found = errors(withChange('MO-1001|10', { equipmentId: 'TST-01' }));
    expect(found.some((v) => v.constraintType === 'EQUIPMENT' && v.operationId === 'MO-1001|10')).toBe(true);
  });

  it('catches an operation outside working time (CALENDAR)', () => {
    const s = op('MO-1001|10');
    const start = at('2026-12-08 00:00');
    expect(errors(withChange('MO-1001|10', { start, end: start + (s.end - s.start) })).some((v) => v.constraintType === 'CALENDAR')).toBe(true);
  });

  it('catches an operation shorter than its setup, changeover and run time (CAPACITY)', () => {
    const s = op('MO-1001|10');
    expect(errors(withChange('MO-1001|10', { end: s.end - 60 })).some((v) => v.constraintType === 'CAPACITY' && v.minutes === 60)).toBe(true);
  });

  it('catches a missing, a duplicated and an unplaced operation', () => {
    expect(errors(baseline.filter((s) => s.operationId !== 'MO-1001|10')).some((v) => /missing from the schedule/.test(v.description))).toBe(true);
    expect(errors([...baseline, { ...op('MO-1001|10') }]).some((v) => /more than once/.test(v.description))).toBe(true);
    const unplaced = withChange('MO-1001|10', { placed: false, equipmentId: null, start: model.planningEnd, end: model.planningEnd });
    expect(errors(unplaced).some((v) => v.constraintType === 'CAPACITY' && v.operationId === 'MO-1001|10')).toBe(true);
  });

  it('catches a parent order that starts before its child order has finished (SEQUENCE)', () => {
    const child = model.orders.find((o) => o.parentOrderId !== null)!;
    const parentFirst = model.operations.filter((o) => o.orderId === child.parentOrderId).sort((a, b) => a.sequenceNo - b.sequenceNo)[0];
    const childLast = model.operations.filter((o) => o.orderId === child.id).sort((a, b) => b.sequenceNo - a.sequenceNo)[0];
    const s = op(parentFirst.id);
    const start = op(childLast.id).end - 10;
    const found = errors(withChange(parentFirst.id, { start, end: start + (s.end - s.start) }));
    expect(found.some((v) => v.constraintType === 'SEQUENCE' && v.operationId === parentFirst.id)).toBe(true);
  });
});
