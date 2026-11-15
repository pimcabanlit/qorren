// The data dictionary's worked example, figure by figure: the requirements (21 and 10), the stockout of
// 7 at 12-08 14:00 and the safety breach of 2, and alternatives A and B with their KPIs. Run on the
// worked example's own plant and on the sample plant, which holds the same example.

import { describe, expect, it } from 'vitest';
import { parseDecimal } from '../../src/data/decimal';
import { computeScenario } from '../../src/engine/engine';
import { rank } from '../../src/engine/ranking';
import { toMinutes } from '../../src/engine/time';
import { AUTO_STRATEGIES, type PlantModel, type ScenarioResult } from '../../src/engine/types';
import { sampleModel } from '../support/sample-model';
import { DELAY_POL_3001, workedExample } from '../support/worked-example';

const q = (text: string) => parseDecimal(text)!;
const at = (text: string) => toMinutes(text);
const opOf = (r: ScenarioResult, orderNumber: string, model: PlantModel) => {
  const order = model.orders.find((o) => o.number === orderNumber)!;
  return r.operations.find((s) => s.orderId === order.id)!;
};

describe('worked example: an 18-hour supplier delay', () => {
  const model = workedExample();
  const effects = [DELAY_POL_3001];

  it('starts the horizon at the stock count and ends it with the last shift', () => {
    expect(model.planningStart).toBe(at('2026-12-08 06:00'));
    expect(model.planningEnd).toBe(at('2026-12-10 22:00'));
  });

  it('baseline: requirements 21 and 10, 3 left at 06:00 (a breach of 2), feasible', () => {
    const r = computeScenario(model, { kind: 'BASELINE' });
    expect(r.requirements.map((x) => [x.orderId, x.scrapAdjustedQty])).toEqual([
      ['MO-1001', q('21')],
      ['MO-1002', q('10')],
    ]);
    expect(r.projection.map((p) => [p.time, p.projectedQty, p.safetyBreachQty])).toEqual([
      [at('2026-12-08 06:00'), q('3'), q('2')],
      [at('2026-12-08 08:00'), q('43'), 0n],
      [at('2026-12-08 14:00'), q('33'), 0n],
    ]);
    expect(r.feasible).toBe(true);
  });

  it('disruption: MO-1002 is short 7 at 12-08 14:00, a MATERIAL error, so the plan is infeasible', () => {
    const r = computeScenario(model, { kind: 'DISRUPTION', effects });
    expect(r.projection.map((p) => [p.time, p.openingQty, p.incomingQty, p.demandQty, p.projectedQty, p.stockoutQty, p.safetyBreachQty])).toEqual([
      [at('2026-12-08 06:00'), q('24'), 0n, q('21'), q('3'), 0n, q('2')],
      [at('2026-12-08 14:00'), q('3'), 0n, q('10'), q('-7'), q('7'), q('5')],
      [at('2026-12-09 02:00'), q('-7'), q('40'), 0n, q('33'), 0n, 0n],
    ]);
    const mo1002 = r.requirements.find((x) => x.orderId === 'MO-1002')!;
    expect([mo1002.scrapAdjustedQty, mo1002.allocatedQty, mo1002.shortageQty, mo1002.requiredBy]).toEqual([q('10'), q('3'), q('7'), at('2026-12-08 14:00')]);
    expect(r.violations.filter((v) => v.severity === 'ERROR').map((v) => [v.constraintType, v.entityId, v.qty])).toEqual([['MATERIAL', 'MO-1002', q('7')]]);
    expect(r.feasible).toBe(false);
    expect(r.deliveryRisk.find((x) => x.orderId === 'MO-1002')!.materialRisk).toBe('HIGH');
  });

  it('A (KEEP_SEQUENCE) pushes MO-1002 to 12-09 06:00, with the KPIs of the data dictionary', () => {
    const r = computeScenario(model, { kind: 'ALTERNATIVE', strategy: 'KEEP_SEQUENCE', effects });
    expect([opOf(r, 'MO-1001', model).start, opOf(r, 'MO-1001', model).end]).toEqual([at('2026-12-08 06:00'), at('2026-12-08 14:00')]);
    expect([opOf(r, 'MO-1002', model).start, opOf(r, 'MO-1002', model).end]).toEqual([at('2026-12-09 06:00'), at('2026-12-09 12:00')]);
    expect(r.feasible).toBe(true);
    expect(r.kpis.ON_TIME_RATE).toBe(q('50'));
    expect(r.kpis.TOTAL_LATENESS).toBe(q('120'));
    expect(r.kpis.LATE_ORDERS).toBe(q('1'));
    expect(r.kpis.SAFETY_BREACH_QTY).toBe(q('2'));
    expect(r.kpis.OPS_MOVED).toBe(q('1'));
    expect(r.kpis.START_SHIFT_MINUTES).toBe(q('960'));
  });

  it('B (EARLIEST_DUE_DATE) swaps the two orders, with the KPIs of the data dictionary', () => {
    const r = computeScenario(model, { kind: 'ALTERNATIVE', strategy: 'EARLIEST_DUE_DATE', effects });
    expect([opOf(r, 'MO-1002', model).start, opOf(r, 'MO-1002', model).end]).toEqual([at('2026-12-08 06:00'), at('2026-12-08 12:00')]);
    expect([opOf(r, 'MO-1001', model).start, opOf(r, 'MO-1001', model).end]).toEqual([at('2026-12-09 06:00'), at('2026-12-09 14:00')]);
    expect(r.feasible).toBe(true);
    expect(r.kpis.ON_TIME_RATE).toBe(q('100'));
    expect(r.kpis.TOTAL_LATENESS).toBe(0n);
    expect(r.kpis.SAFETY_BREACH_QTY).toBe(0n);
    expect(r.kpis.OPS_MOVED).toBe(q('2'));
    expect(r.kpis.START_SHIFT_MINUTES).toBe(q('1920'));
    // 14 left after MO-1002, then 54 after the receipt.
    expect(r.projection.map((p) => p.projectedQty)).toEqual([q('14'), q('54'), q('33')]);
  });

  it('ranks B first', () => {
    const ranked = rank(
      AUTO_STRATEGIES.map((strategy) => {
        const r = computeScenario(model, { kind: 'ALTERNATIVE', strategy, effects });
        return { scenarioId: strategy, name: strategy, strategy, feasible: r.feasible, kpis: r.kpis };
      }),
    );
    expect(ranked[0].strategy).toBe('EARLIEST_DUE_DATE');
  });
});

describe('the worked example inside the sample plant', () => {
  const model = sampleModel();
  const effects = [DELAY_POL_3001];
  const results = new Map(AUTO_STRATEGIES.map((strategy) => [strategy, computeScenario(model, { kind: 'ALTERNATIVE', strategy, effects })]));

  it('has a feasible baseline plan', () => {
    const r = computeScenario(model, { kind: 'BASELINE' });
    expect(r.violations.filter((v) => v.severity === 'ERROR')).toEqual([]);
    expect(r.kpis.LATE_ORDERS).toBe(0n);
  });

  it('makes the disrupted plan infeasible with MO-1002 short 7 of HSG-200', () => {
    const r = computeScenario(model, { kind: 'DISRUPTION', effects });
    expect(r.violations.filter((v) => v.severity === 'ERROR').map((v) => [v.constraintType, v.entityId, v.qty])).toEqual([['MATERIAL', 'MO-1002', q('7')]]);
  });

  it('places MO-1001 and MO-1002 as in A and B', () => {
    const a = results.get('KEEP_SEQUENCE')!;
    const b = results.get('EARLIEST_DUE_DATE')!;
    expect(opOf(a, 'MO-1002', model).start).toBe(at('2026-12-09 06:00'));
    expect(opOf(b, 'MO-1002', model).start).toBe(at('2026-12-08 06:00'));
    expect(opOf(b, 'MO-1001', model).start).toBe(at('2026-12-09 06:00'));
    expect(a.kpis.TOTAL_LATENESS).toBe(q('120'));
    expect(b.kpis.LATE_ORDERS).toBe(0n);
  });

  it('ranks B first of the four alternatives', () => {
    const ranked = rank([...results.entries()].map(([strategy, r]) => ({ scenarioId: strategy, name: strategy, strategy, feasible: r.feasible, kpis: r.kpis })));
    expect(ranked.map((r) => r.strategy)[0]).toBe('EARLIEST_DUE_DATE');
    expect(ranked).toHaveLength(4);
  });
});
