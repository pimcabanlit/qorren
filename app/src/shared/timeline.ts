// "Before and after": an option's schedule next to the original plan, machine by machine, over the
// working days around the disruption. Shared by the resolver (src/planning/timeline.ts) and the UI Kit
// frontend. Positions are worked out in code from the stored schedule_operation rows: each width is a
// share of the working time shown (nights and days off are left out), as a CSS percentage string.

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
  | { kind: 'PAUSE'; width: string }
  | { kind: 'DOWN'; width: string };

export interface TimelineRow {
  machine: string;
  segments: TimelineSegment[];
  /** When the machine is down within the days shown; null when it isn't. */
  down: TimelineSegment[] | null;
}

export interface TimelineDay {
  /** `Dec 9, 2026, 6 AM to 10 PM`. */
  label: string;
  width: string;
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
  before: TimelineRow[];
  after: TimelineRow[] | null;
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
