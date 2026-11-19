// The demo breakdown on the sample plant: ASM-02 is down on Dec 9 from 10:00 to 18:00. Work that had
// started before 10:00 stays where it is; MO-1003, assembling on ASM-02 at 10:00, pauses and resumes
// after the repair; no machine that still works sits idle while a job is ready for it.

import { describe, expect, it } from 'vitest';
import { computeScenario, freezeTime } from '../../src/engine/engine';
import { explode } from '../../src/engine/explosion';
import { applyEffects } from '../../src/engine/overlay';
import { rank } from '../../src/engine/ranking';
import { schedule } from '../../src/engine/scheduler';
import { toMinutes } from '../../src/engine/time';
import { AUTO_STRATEGIES, type ScenarioResult } from '../../src/engine/types';
import { validate } from '../../src/engine/validator';
import { BREAKDOWN_ASM_02, sampleModel } from '../support/sample-model';

const at = (text: string) => toMinutes(`${text}:00`);
const model = sampleModel();
const effects = [BREAKDOWN_ASM_02];
const baseline = computeScenario(model, { kind: 'BASELINE' });
const original = computeScenario(model, { kind: 'DISRUPTION', effects });
const options = new Map(AUTO_STRATEGIES.map((strategy) => [strategy, computeScenario(model, { kind: 'ALTERNATIVE', strategy, effects })]));
const late = (r: ScenarioResult) => r.deliveryRisk.filter((d) => d.latenessMinutes > 0).map((d) => [d.orderId, d.latenessMinutes]);

describe('the ASM-02 breakdown on Dec 9', () => {
  it('freezes the plan at the start of the breakdown', () => {
    expect(freezeTime(model, effects)).toBe(at('2026-12-09 10:00'));
    expect(freezeTime(model, [])).toBe(model.planningStart);
  });

  it('makes the original plan unworkable: five jobs on ASM-02 clash with the breakdown', () => {
    const clashes = original.violations.filter((v) => v.severity === 'ERROR' && v.constraintType === 'DOWNTIME').map((v) => v.operationId).sort();
    expect(clashes).toEqual(['MO-1003|10', 'MO-1004|10', 'MO-1008|10', 'MO-1009|10', 'MO-1011|10']);
    expect(original.feasible).toBe(false);
    expect(late(baseline)).toEqual([]);
  });

  it('pauses MO-1003 at 10:00 and resumes it on ASM-02 at 18:00 in every option', () => {
    for (const [strategy, r] of options) {
      const op = r.operations.find((s) => s.operationId === 'MO-1003|10')!;
      expect([op.equipmentId, op.start, op.pause, op.end], strategy).toEqual([
        'ASM-02',
        at('2026-12-09 08:37'),
        { start: at('2026-12-09 10:00'), end: at('2026-12-09 18:00') },
        at('2026-12-09 18:27'),
      ]);
    }
  });

  it('never moves work that started before the breakdown, and starts nothing else before it', () => {
    const before = new Map(baseline.operations.map((s) => [s.operationId, s]));
    const frozen = at('2026-12-09 10:00');
    for (const [strategy, r] of options) {
      for (const op of r.operations) {
        const b = before.get(op.operationId)!;
        if (b.start < frozen) expect([op.operationId, op.equipmentId, op.start], strategy).toEqual([b.operationId, b.equipmentId, b.start]);
        else expect(op.start, `${strategy} ${op.operationId}`).toBeGreaterThanOrEqual(frozen);
      }
    }
  });

  it('gives every option a workable plan and a different result, and ranks D, B, C, A', () => {
    for (const [strategy, r] of options) expect(r.feasible, strategy).toBe(true);
    expect(late(options.get('KEEP_SEQUENCE')!)).toEqual([['MO-1008', 185], ['MO-1009', 20]]);
    expect(late(options.get('EARLIEST_DUE_DATE')!)).toEqual([['MO-1008', 90]]);
    expect(late(options.get('PRIORITY_FIRST')!)).toEqual([['MO-1008', 45], ['MO-1009', 20]]);
    expect(late(options.get('REASSIGN_EQUIPMENT')!)).toEqual([['MO-1003', 35]]);
    const ranked = rank([...options].map(([strategy, r]) => ({ scenarioId: strategy, name: strategy, strategy, feasible: r.feasible, kpis: r.kpis })));
    expect(ranked.map((r) => r.strategy)).toEqual(['REASSIGN_EQUIPMENT', 'EARLIEST_DUE_DATE', 'PRIORITY_FIRST', 'KEEP_SEQUENCE']);
  });

  it('keeps the test stand busy on Dec 9 while ASM-02 is down, in keep the sequence too', () => {
    const r = options.get('KEEP_SEQUENCE')!;
    const day = r.operations
      .filter((s) => s.equipmentId === 'TST-01' && s.start >= at('2026-12-09 06:00') && s.end <= at('2026-12-09 22:00'))
      .sort((a, b) => a.start - b.start);
    expect(day[0].start).toBe(at('2026-12-09 06:00'));
    for (let i = 1; i < day.length; i++) expect(day[i].start, day[i].operationId).toBe(day[i - 1].end);
    expect(day[day.length - 1].end).toBeGreaterThan(at('2026-12-09 21:00'));
  });

  it('moves the waiting ASM-02 jobs to ASM-01 in move to other machines', () => {
    const r = options.get('REASSIGN_EQUIPMENT')!;
    const machine = (id: string) => r.operations.find((s) => s.operationId === id)!.equipmentId;
    expect(['MO-1009|10', 'MO-1008|10', 'MO-1011|10', 'MO-1020|10'].map(machine)).toEqual(['ASM-01', 'ASM-01', 'ASM-01', 'ASM-02']);
  });

  it('rejects a plan that moves started work or pauses work that had not started', () => {
    const view = applyEffects(model, effects);
    const explosion = explode(model);
    const frozen = freezeTime(model, effects);
    const ops = options.get('KEEP_SEQUENCE')!.operations;
    const errors = (changed: typeof ops) => validate(view, explosion, changed, [], frozen).filter((v) => v.severity === 'ERROR');
    expect(errors(ops)).toEqual([]);

    const moved = ops.map((s) => (s.operationId === 'MO-1018|10' ? { ...s, start: s.start + 60, end: s.end + 60 } : s));
    expect(errors(moved).some((v) => v.operationId === 'MO-1018|10' && v.description.includes('had started'))).toBe(true);

    const early = ops.map((s) => (s.operationId === 'MO-1009|10' ? { ...s, start: at('2026-12-09 09:00'), end: at('2026-12-09 10:48') } : s));
    expect(errors(early).some((v) => v.operationId === 'MO-1009|10')).toBe(true);

    const pause = { start: at('2026-12-10 07:00'), end: at('2026-12-10 08:00') };
    const paused = ops.map((s) => (s.operationId === 'MO-1004|10' ? { ...s, pause, end: s.end + 60 } : s));
    expect(errors(paused).some((v) => v.operationId === 'MO-1004|10')).toBe(true);
  });

  it('pauses nothing when there is no breakdown', () => {
    const view = applyEffects(model, []);
    const ops = schedule(view, explode(model), { kind: 'STRATEGY', strategy: 'KEEP_SEQUENCE' });
    expect(ops.filter((s) => s.pause)).toEqual([]);
  });
});
