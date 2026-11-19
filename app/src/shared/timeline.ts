// "Before and after": an option's schedule next to the original plan, machine by machine, over the
// working days around the disruption. Shared by the resolver (src/planning/timeline.ts) and the UI Kit
// frontend. Positions are worked out in code from the stored schedule_operation rows: each width is a
// share of one working day (nights and days off are left out), as a CSS percentage string. Each day is
// drawn on its own tab, so that a job of half an hour is still wide enough to carry its order number.

/** At most this many working days (blocks of back-to-back shifts) are shown. */
export const TIMELINE_DAYS = 3;
/** At most this many machines are shown, the ones with changes first. */
export const TIMELINE_MACHINES = 8;

/**
 * How an operation reads against the original plan. SAME: unchanged; MOVED: another machine or time;
 * PAUSED: started before the breakdown, stopped for the repair and carried on after it; CLASH: in the
 * original plan, it can't run as planned (the engine marked it infeasible).
 */
export type TimelineBarState = 'SAME' | 'MOVED' | 'PAUSED' | 'CLASH';

/** At most this many changed operations are listed under the view. */
export const TIMELINE_CHANGES = 25;

export interface TimelineBar {
  /** The order number without its prefix, such as `1003`, for the bar itself. */
  label: string;
  state: TimelineBarState;
  /** Its order finishes after its due date in this plan. */
  late: boolean;
}

export type TimelineSegment =
  | { kind: 'GAP'; width: string }
  | { kind: 'BAR'; width: string; bar: TimelineBar; showLabel: boolean }
  /** A job stopped for the repair; `label` is its order number, written in the band (its running parts can be short). */
  | { kind: 'PAUSE'; width: string; label: string }
  | { kind: 'DOWN'; width: string };

export interface TimelineRow {
  machine: string;
  segments: TimelineSegment[];
  /** When the machine is down within the days shown; null when it isn't. */
  down: TimelineSegment[] | null;
}

/** One working day of the view, shown on its own tab so that bars are wide enough to carry their order number. */
export interface TimelineDay {
  /** `Dec 9, 2026, 6 AM to 10 PM`. */
  label: string;
  /** `Dec 9`, for the tab. */
  tab: string;
  /** One row per machine shown, in the order of `machines`; widths are shares of this day's working time. */
  before: TimelineRow[];
  after: TimelineRow[] | null;
  /** Changed operations drawn on this day. */
  changed: number;
}

/** One operation the option changes, in words, for the list under the view. */
export interface TimelineChange {
  operation: string;
  /** `ASM-02, Dec 9, 2026, 10:27 AM to 12:15 PM`; `Not placed` when it had no place. */
  before: string;
  after: string;
  /** `Paused Dec 9, 2026, 10 AM to 6 PM for the repair`, `MO-1003 finishes 35 min late`, or empty. */
  note: string;
}

export interface OptionTimeline {
  scenarioName: string;
  /** The original plan was selected: there is no "after". */
  isOriginal: boolean;
  timezone: string;
  days: TimelineDay[];
  /** The machines drawn, the same on every day; empty when nothing changes. */
  machines: string[];
  /** In words: what changes and what goes late, such as "13 operations move … Late: MO-1003 by 35 min." */
  summary: string;
  /** The disruption's machine windows in words, such as "ASM-02 down Dec 9, 2026, 10 AM to 6 PM". */
  downtime: string[];
  /** The changed operations, earliest first in the option, at most TIMELINE_CHANGES; moreChanges counts the rest. */
  changes: TimelineChange[];
  moreChanges: number;
  /** Changed operations not in the view (other days, or machines left out). */
  changesOutside: number;
  machinesLeftOut: number;
  source: { calculationRunId: string | null; tables: string[] };
}

/** A day's tab: `Dec 9 · 21 changes`. The original plan alone has no changes to count. */
export function tabText(d: TimelineDay, isOriginal: boolean): string {
  if (isOriginal || d.changed === 0) return d.tab;
  return `${d.tab} · ${d.changed} ${d.changed === 1 ? 'change' : 'changes'}`;
}
