// Working time per machine. Every machine follows its plant's shifts; contiguous working shifts merge
// into one block, so an operation may run from the first shift into the second but never overnight
// into a gap. Downtime and EQUIPMENT_UNAVAILABLE windows are cut out of those blocks. Shared by the
// scheduler (where an operation may go) and the validator and analytics (what is allowed and how much
// capacity each shift has). Pure data helpers: no placement decisions here.

import type { ScenarioView } from './overlay';
import { overlap } from './time';
import type { Minutes, Shift } from './types';

export type Interval = [Minutes, Minutes];

/** Working shifts (is_working_day and some available minutes) in time order. */
export function workingShifts(shifts: Shift[]): Shift[] {
  return shifts.filter((s) => s.working && s.availableMinutes > 0 && s.end > s.start).sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Working shifts merged into blocks where one ends as (or after) the next starts. */
export function workingBlocks(shifts: Shift[]): Interval[] {
  const blocks: Interval[] = [];
  for (const s of workingShifts(shifts)) {
    const last = blocks[blocks.length - 1];
    if (last && s.start <= last[1]) last[1] = Math.max(last[1], s.end);
    else blocks.push([s.start, s.end]);
  }
  return blocks;
}

/** `intervals` minus `cuts` (both sorted, non-overlapping). */
export function subtract(intervals: Interval[], cuts: Interval[]): Interval[] {
  const result: Interval[] = [];
  for (const [start, end] of intervals) {
    let cursor = start;
    for (const [cs, ce] of cuts) {
      if (ce <= cursor || cs >= end) continue;
      if (cs > cursor) result.push([cursor, cs]);
      cursor = Math.max(cursor, ce);
      if (cursor >= end) break;
    }
    if (cursor < end) result.push([cursor, end]);
  }
  return result;
}

/** When a machine can run in this scenario: working blocks, minus its down windows, inside the horizon. */
export function machineIntervals(view: ScenarioView, equipmentId: string): Interval[] {
  const machine = view.model.machines.get(equipmentId);
  if (!machine || !machine.active) return [];
  const { planningStart, planningEnd } = view.model;
  const clipped = workingBlocks(view.model.shifts)
    .map(([s, e]): Interval => [Math.max(s, planningStart), Math.min(e, planningEnd)])
    .filter(([s, e]) => e > s);
  return subtract(clipped, view.downWindows.get(equipmentId) ?? []);
}

/** Minutes of a shift a machine is down (union of its windows). */
export function downMinutes(view: ScenarioView, equipmentId: string, shift: Shift): number {
  return (view.downWindows.get(equipmentId) ?? []).reduce((sum, [s, e]) => sum + overlap(s, e, shift.start, shift.end), 0);
}

/**
 * A machine's capacity in one shift: the shift's available minutes less the minutes it is down
 * (data dictionary, fact_equipment_capacity), and 0 for an inactive machine or a non-working shift.
 */
export function shiftCapacity(view: ScenarioView, equipmentId: string, shift: Shift): number {
  const machine = view.model.machines.get(equipmentId);
  if (!machine || !machine.active || !shift.working) return 0;
  return Math.max(0, shift.availableMinutes - downMinutes(view, equipmentId, shift));
}

/** The changeover rule for a switch, most specific first: (from, to), (from, *), (*, to), (*, *). */
export function changeoverMinutes(
  view: ScenarioView,
  workCenterId: string,
  fromCategory: string | null | undefined,
  toCategory: string | null,
): number {
  // No operation before it on this machine in the horizon, or the same category: no changeover.
  if (fromCategory === undefined || fromCategory === toCategory) return 0;
  const rules = view.model.changeoverRules.filter((r) => r.workCenterId === workCenterId);
  const find = (from: string | null, to: string | null) =>
    from === null || to === null ? undefined : rules.find((r) => r.from === from && r.to === to);
  const rule = find(fromCategory, toCategory) ?? find(fromCategory, '*') ?? find('*', toCategory) ?? find('*', '*');
  return rule?.minutes ?? 0;
}
