// Ranking, the recommendation text, the KPI edge cases, risk levels and the engine version.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeScenario, ENGINE_VERSION, operationStatuses } from '../../src/engine/engine';
import { units } from '../../src/engine/qty';
import { rank, recommend, type Rankable } from '../../src/engine/ranking';
import { KPI_NAMES, type Kpis } from '../../src/engine/types';
import { toMinutes } from '../../src/engine/time';
import { BREAKDOWN_ASM_02, sampleModel } from '../support/sample-model';
import { DELAY_POL_3001, workedExample } from '../support/worked-example';

const kpis = (over: Partial<Record<keyof Kpis, number>>): Kpis =>
  Object.fromEntries(KPI_NAMES.map((k) => [k, units(over[k] ?? 0)])) as Kpis;
const option = (scenarioId: string, strategy: Rankable['strategy'], over: Partial<Record<keyof Kpis, number>>, feasible = true): Rankable => ({
  scenarioId,
  name: scenarioId,
  strategy,
  feasible,
  kpis: kpis(over),
});

describe('ranking', () => {
  it('leaves out infeasible scenarios and orders by late orders, lateness, breach, moves, changeover', () => {
    const ranked = rank([
      option('s1', 'KEEP_SEQUENCE', { LATE_ORDERS: 1 }),
      option('s2', 'EARLIEST_DUE_DATE', { LATE_ORDERS: 0, TOTAL_LATENESS: 0, OPS_MOVED: 5 }),
      option('s3', 'PRIORITY_FIRST', { LATE_ORDERS: 0, OPS_MOVED: 2 }),
      option('s4', 'REASSIGN_EQUIPMENT', {}, false),
      option('s5', 'MANUAL', { LATE_ORDERS: 0, OPS_MOVED: 2, CHANGEOVER_TIME: 10 }),
    ]);
    expect(ranked.map((r) => r.scenarioId)).toEqual(['s3', 's5', 's2', 's1']);
  });

  it('breaks a full tie by strategy A to D, then what-ifs, then scenario ID', () => {
    const ranked = rank([option('z', 'MANUAL', {}), option('y', 'PRIORITY_FIRST', {}), option('x', 'EARLIEST_DUE_DATE', {}), option('a', 'MANUAL', {})]);
    expect(ranked.map((r) => r.scenarioId)).toEqual(['x', 'y', 'a', 'z']);
  });

  it('writes the recommendation from the KPIs, against the original plan', () => {
    const best = option('b', 'EARLIEST_DUE_DATE', { LATE_ORDERS: 0, OPS_MOVED: 2 });
    const rec = recommend([best, option('a', 'KEEP_SEQUENCE', { LATE_ORDERS: 1 })], { kpis: kpis({ LATE_ORDERS: 1 }), problems: [{ severity: 'WARNING', constraintType: 'DUE_DATE', count: 1 }] })!;
    expect(rec.type).toBe('RESCHEDULE');
    expect(rec.description).toBe(
      'b is the best feasible option: 0 late orders, 0 minutes of total lateness, 0 below safety stock, 2 operations moved. It ranks first of 2 feasible options. ' +
        'The original plan has 1 late order, 0 minutes of total lateness, 0 below safety stock, 0 operations moved.',
    );
    expect(rec.expectedImpact.LATE_ORDERS).toEqual({ value: '0', parent: '1', change: '-1' });
    expect(rec.expectedImpact.OPS_MOVED).toEqual({ value: '2', parent: '0', change: '+2' });
    expect(recommend([option('d', 'REASSIGN_EQUIPMENT', {})], { kpis: kpis({}), problems: [] })!.type).toBe('REALLOCATE');
    expect(recommend([], { kpis: kpis({}), problems: [] })).toBeNull();
  });

  it('says in plain words what stops an infeasible original plan, whose KPIs can look fine', () => {
    const rec = recommend([option('b', 'EARLIEST_DUE_DATE', {})], {
      kpis: kpis({}),
      problems: [
        { severity: 'ERROR', constraintType: 'MATERIAL', count: 1 },
        { severity: 'WARNING', constraintType: 'SAFETY_STOCK', count: 1 },
      ],
    })!;
    expect(rec.description).toMatch(
      /It is the only feasible option\. Keeping the original plan is not an option: it can't run, because 1 material shortage stops work from starting\. It would also leave 1 component below safety stock\. The details are under the original plan in Scenario Analysis\.$/,
    );
  });

  it('names each kind of broken rule, and counts more than one in plural', () => {
    const rec = recommend([option('b', 'EARLIEST_DUE_DATE', {})], {
      kpis: kpis({}),
      problems: [
        { severity: 'ERROR', constraintType: 'DOWNTIME', count: 2 },
        { severity: 'ERROR', constraintType: 'MATERIAL', count: 3 },
        { severity: 'ERROR', constraintType: 'CAPACITY', count: 1 },
        { severity: 'WARNING', constraintType: 'DUE_DATE', count: 4 },
        { severity: 'WARNING', constraintType: 'EQUIPMENT', count: 1 },
      ],
    })!;
    expect(rec.description).toContain(
      "because 3 material shortages stop work from starting, 2 operations are planned while their machine is down and 1 operation doesn't fit the machine time available. " +
        'It would also leave 4 orders late and 1 other problem.',
    );
  });

  it('gives the figures, not the problems, of an original plan that can run', () => {
    const rec = recommend([option('b', 'EARLIEST_DUE_DATE', {})], { kpis: kpis({}), problems: [{ severity: 'WARNING', constraintType: 'DUE_DATE', count: 1 }] })!;
    expect(rec.description).toMatch(/The original plan has 0 late orders, /);
  });
});

describe('KPIs and risk', () => {
  it('counts an order that cannot be finished as late, never on time', () => {
    const model = workedExample();
    // ASM-01 unavailable for the whole horizon: nothing can be placed.
    const r = computeScenario(model, {
      kind: 'ALTERNATIVE',
      strategy: 'KEEP_SEQUENCE',
      effects: [{ type: 'EQUIPMENT_UNAVAILABLE', equipmentId: 'ASM-01', start: model.planningStart, end: null }],
    });
    expect(r.feasible).toBe(false);
    expect(r.kpis.ON_TIME_RATE).toBe(0n);
    expect(r.kpis.LATE_ORDERS).toBe(units(2));
    expect(r.deliveryRisk.map((d) => [d.orderId, d.expectedCompletion, d.capacityRisk, d.deliveryRisk])).toEqual([
      ['MO-1001', null, 'HIGH', 'HIGH'],
      ['MO-1002', null, 'HIGH', 'HIGH'],
    ]);
    expect([...operationStatuses(r).values()]).toEqual(['INFEASIBLE', 'INFEASIBLE']);
  });

  it('gives delivery risk by slack, material risk by a safety breach, and the reason', () => {
    const model = workedExample();
    const r = computeScenario(model, { kind: 'ALTERNATIVE', strategy: 'KEEP_SEQUENCE', effects: [DELAY_POL_3001] });
    const mo1001 = r.deliveryRisk.find((d) => d.orderId === 'MO-1001')!;
    const mo1002 = r.deliveryRisk.find((d) => d.orderId === 'MO-1002')!;
    // MO-1001 takes HSG-200 down to 3 (safety stock 5) and has 40 hours of slack.
    expect([mo1001.materialRisk, mo1001.deliveryRisk]).toEqual(['MEDIUM', 'NONE']);
    expect(mo1002.deliveryRisk).toBe('HIGH');
    expect(mo1002.latenessMinutes).toBe(120);
    expect(mo1002.reason).toContain('120 minutes late');
  });

  it('reports capacity per machine shift and per work center shift', () => {
    const model = workedExample();
    const r = computeScenario(model, { kind: 'BASELINE' });
    const first = r.equipmentCapacity[0];
    expect([first.equipmentId, first.availableMinutes, first.loadMinutes, first.utilizationPct]).toEqual(['ASM-01', 480, 480, units(100)]);
    expect(r.workCenterCapacity.map((w) => w.loadMinutes)).toEqual([480, 360, 0, 0, 0, 0]);
    expect(r.workCenterCapacity[1].remainingMinutes).toBe(120);
    expect(r.workCenterCapacity[1].utilizationPct).toBe(units(75));
  });

  it('subtracts downtime from a machine shift', () => {
    // The breakdown takes 10:00 to 14:00 from the morning shift and 14:00 to 18:00 from the afternoon one.
    const r = computeScenario(sampleModel(), { kind: 'DISRUPTION', effects: [BREAKDOWN_ASM_02] });
    const dec9 = toMinutes('2026-12-09 00:00:00');
    const asm02 = r.equipmentCapacity.filter((c) => c.equipmentId === 'ASM-02' && c.shiftStart >= dec9).slice(0, 2);
    expect(asm02.map((c) => [c.scheduledMinutes, c.downtimeMinutes, c.availableMinutes])).toEqual([
      [480, 240, 240],
      [480, 240, 240],
    ]);
  });
});

describe('engine version', () => {
  it('equals the app version in package.json', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string };
    expect(ENGINE_VERSION).toBe(pkg.version);
  });
});
