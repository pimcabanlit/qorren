// "Before and after" (src/planning/timeline.ts): the layout is worked out in code. Built here from the
// engine's own result for the demo breakdown (ASM-02 down Dec 9, 10:00 to 18:00), as the resolver
// builds it from the stored rows, and from small hand-made plans.

import { describe, expect, it } from 'vitest';
import { computeScenario, operationStatuses } from '../src/engine/engine';
import { sqlTime } from '../src/engine/time';
import type { ScenarioResult } from '../src/engine/types';
import { buildTimeline, durationText, workingBlocks, type TimelineInput, type TimelineOp } from '../src/planning/timeline';
import { tabText, type OptionTimeline, type TimelineRow, type TimelineSegment } from '../src/shared/timeline';
import { BREAKDOWN_ASM_02, sampleModel } from './support/sample-model';

const model = sampleModel();
const effects = [BREAKDOWN_ASM_02];
const original = computeScenario(model, { kind: 'DISRUPTION', effects });

function ops(r: ScenarioResult): TimelineOp[] {
  const status = operationStatuses(r);
  return r.operations.map((s) => ({
    key: s.operationId,
    orderNumber: s.orderId,
    operation: s.operationId.replace('|', ' op '),
    machine: s.equipmentId ? model.machines.get(s.equipmentId)!.code : null,
    start: sqlTime(s.start),
    end: sqlTime(s.end),
    placed: s.placed,
    pausedAt: s.pause ? sqlTime(s.pause.start) : null,
    resumedAt: s.pause ? sqlTime(s.pause.end) : null,
    status: status.get(s.operationId)!,
  }));
}

function input(option: ScenarioResult | null, name: string): TimelineInput {
  return {
    scenarioName: name,
    isOriginal: option === null,
    timezone: 'UTC',
    planningStart: sqlTime(model.planningStart),
    planningEnd: sqlTime(model.planningEnd),
    shifts: model.shifts.filter((s) => s.working).map((s) => ({ start: sqlTime(s.start), end: sqlTime(s.end) })),
    original: ops(original),
    option: option && ops(option),
    down: [{ machine: 'ASM-02', start: '2026-12-09 10:00:00', end: '2026-12-09 18:00:00' }],
    late: new Map(option ? option.deliveryRisk.filter((d) => d.latenessMinutes > 0).map((d) => [d.orderId, d.latenessMinutes]) : []),
    calculationRunId: 'run-1',
  };
}

const share = (segments: TimelineSegment[]) => segments.reduce((sum, s) => sum + Number(s.width.replace('%', '')), 0);
const bars = (row: TimelineRow) => row.segments.flatMap((s) => (s.kind === 'BAR' ? [s.bar] : []));
const rowOf = (rows: TimelineRow[], machine: string) => rows.find((r) => r.machine === machine)!;

describe('before and after', () => {
  const optionD = computeScenario(model, { kind: 'ALTERNATIVE', strategy: 'REASSIGN_EQUIPMENT', effects });
  const d: OptionTimeline = buildTimeline(input(optionD, 'Option D · Move to other machines'));
  const [dec9] = d.days;

  it('shows the three working days from the breakdown, one per tab, each 6 AM to 10 PM', () => {
    expect(d.days.map((x) => [x.label, x.tab])).toEqual([
      ['Dec 9, 2026, 6 AM to 10 PM', 'Dec 9'],
      ['Dec 10, 2026, 6 AM to 10 PM', 'Dec 10'],
      ['Dec 11, 2026, 6 AM to 10 PM', 'Dec 11'],
    ]);
    expect(tabText(dec9, false)).toBe(`Dec 9 · ${dec9.changed} changes`);
    expect(d.days.reduce((sum, x) => sum + x.changed, 0) + d.changesOutside).toBe(39);
  });

  it('shows the machines where something changes, with the broken one and its downtime', () => {
    expect(d.machines).toEqual(['ASM-01', 'ASM-02', 'TST-01']);
    for (const day of d.days) {
      expect(day.before.map((r) => r.machine)).toEqual(d.machines);
      expect(day.after!.map((r) => r.machine)).toEqual(d.machines);
    }
    expect(rowOf(dec9.after!, 'ASM-02').down!.map((s) => [s.kind, s.width])).toEqual([
      ['GAP', '25.000%'],
      ['DOWN', '50.000%'],
      ['GAP', '25.000%'],
    ]);
    expect(rowOf(dec9.after!, 'ASM-01').down).toBeNull();
    expect(rowOf(d.days[1].after!, 'ASM-02').down).toBeNull();
  });

  it('fills every row of every day exactly, with no overlaps', () => {
    for (const day of d.days) for (const r of [...day.before, ...day.after!]) expect(Math.abs(share(r.segments) - 100), `${day.tab} ${r.machine}`).toBeLessThan(0.01);
  });

  it('gives every job of half an hour or more its order number', () => {
    const unlabelled = d.days.flatMap((day) => [...day.before, ...day.after!].flatMap((r) => r.segments.filter((s) => s.kind === 'BAR' && !s.showLabel)));
    // Only MO-1003's 27 minutes before the pause; the pause band itself says "1003 paused".
    expect(unlabelled.map((s) => (s.kind === 'BAR' ? s.bar.label : ''))).toEqual(['1003']);
  });

  it("outlines the original plan's jobs that clash with the breakdown", () => {
    const clash = bars(rowOf(dec9.before, 'ASM-02')).filter((b) => b.state === 'CLASH').map((b) => b.label);
    expect(clash).toEqual(['1003', '1009', '1008', '1004', '1011']);
  });

  it('shows MO-1003 paused for the repair, the moved jobs, and the late order', () => {
    const asm02 = rowOf(dec9.after!, 'ASM-02');
    expect(asm02.segments.map((s) => s.kind).slice(0, 5)).toEqual(['BAR', 'BAR', 'PAUSE', 'BAR', 'BAR']);
    expect(asm02.segments[2]).toMatchObject({ kind: 'PAUSE', label: '1003', width: '50.000%' });
    const mo1003 = bars(asm02).find((b) => b.label === '1003')!;
    expect(mo1003).toMatchObject({ state: 'PAUSED', late: true });
    expect(d.changes.find((c) => c.operation === 'MO-1003 op 10')).toEqual({
      operation: 'MO-1003 op 10',
      before: 'ASM-02, Dec 9, 2026, 8:37 AM to 10:27 AM',
      after: 'ASM-02, Dec 9, 2026, 8:37 AM to 6:27 PM',
      note: 'Paused Dec 9, 2026, 10 AM to 6 PM for the repair; MO-1003 finishes 35 min late',
    });
    expect(d.changes.find((c) => c.operation === 'MO-1009 op 10')).toMatchObject({ before: 'ASM-02, Dec 9, 2026, 10:27 AM to 12:15 PM', after: 'ASM-01, Dec 9, 2026, 12:55 PM to 2:35 PM' });
    expect(d.changes).toHaveLength(25);
    expect(d.moreChanges).toBe(14);
    expect(d.downtime).toEqual(['ASM-02 down Dec 9, 2026, 10 AM to 6 PM']);
    expect(bars(rowOf(dec9.after!, 'ASM-01')).filter((b) => b.state === 'MOVED').map((b) => b.label)).toEqual(expect.arrayContaining(['1009', '1008']));
    expect(d.summary).toBe('38 operations move to another machine or time, and 1 operation pauses for the repair. Late: MO-1003 by 35 min.');
  });

  it('shows the original plan alone when it is the one selected', () => {
    const o = buildTimeline(input(null, 'Original plan'));
    expect(o.isOriginal).toBe(true);
    expect(o.days.every((x) => x.after === null)).toBe(true);
    expect(tabText(o.days[0], true)).toBe('Dec 9');
    expect(o.summary).toBe("5 operations can't run as planned once the disruption is applied (outlined in red).");
    expect(o.machines).toEqual(['ASM-02']);
  });

  it('counts the changes it cannot show', () => {
    expect(d.changesOutside).toBeGreaterThan(0);
    expect(d.machinesLeftOut).toBe(0);
  });
});

describe('timeline helpers', () => {
  it('joins back-to-back shifts into one working day', () => {
    expect(
      workingBlocks([
        { start: '2026-12-09 14:00:00', end: '2026-12-09 22:00:00' },
        { start: '2026-12-09 06:00:00', end: '2026-12-09 14:00:00' },
        { start: '2026-12-10 06:00:00', end: '2026-12-10 14:00:00' },
      ]).length,
    ).toBe(2);
  });

  it('says a duration in hours and minutes', () => {
    expect([durationText(35), durationText(60), durationText(185)]).toEqual(['35 min', '1 h', '3 h 5 min']);
  });

  it('says nothing moves and nothing is late when the option keeps the plan', () => {
    const plan: TimelineOp[] = [
      { key: 'a', orderNumber: 'MO-1', operation: 'MO-1 op 10', machine: 'M1', start: '2026-12-09 06:00:00', end: '2026-12-09 08:00:00', placed: true, pausedAt: null, resumedAt: null, status: 'FEASIBLE' },
    ];
    const t = buildTimeline({
      scenarioName: 'Option A · Keep the sequence',
      isOriginal: false,
      timezone: 'UTC',
      planningStart: '2026-12-09 06:00:00',
      planningEnd: '2026-12-09 22:00:00',
      shifts: [{ start: '2026-12-09 06:00:00', end: '2026-12-09 22:00:00' }],
      original: plan,
      option: plan,
      down: [],
      late: new Map(),
      calculationRunId: null,
    });
    expect(t.summary).toBe('Nothing moves. No order finishes late.');
    expect(t.machines).toEqual([]);
  });
});
