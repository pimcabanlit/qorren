// "Before and after" for one option: its schedule next to the original plan, machine by machine, over
// the working days around the disruption (src/shared/timeline.ts is the contract). Read from the stored
// schedule_operation rows of both plans; buildTimeline is pure, so the layout is unit tested.

import { select, type Execute } from '../data/db';
import { toMinutes } from '../engine/time';
import type { Minutes } from '../engine/types';
import { formatWindow } from '../shared/format';
import { currentScenarioName } from '../shared/planning';
import {
  TIMELINE_CHANGES,
  TIMELINE_DAYS,
  TIMELINE_MACHINES,
  type OptionTimeline,
  type TimelineBar,
  type TimelineBarState,
  type TimelineChange,
  type TimelineDay,
  type TimelineRow,
  type TimelineSegment,
} from '../shared/timeline';
import { isComputed, latestRun } from './scenarios';
import { OPERATION_COLUMNS, OPERATION_JOINS, operationName } from './working';
import { optText, optTimeText, parseId, text, timeText, type Row } from './values';

/** More rows than this in one plan, and the view is not drawn. */
const READ_CAP = 5_000;
/**
 * A bar narrower than this share of its day (percent) shows no label, so no order number is cut off. In
 * Jira's x-large modal one day's track is about 850 px wide, and a four-digit label needs about 28 px.
 */
const LABEL_MIN_PERCENT = 3.5;

export interface TimelineOp {
  /** The order and its routing step, the same in both plans. */
  key: string;
  orderNumber: string;
  operation: string;
  machine: string | null;
  start: string;
  end: string;
  placed: boolean;
  pausedAt: string | null;
  resumedAt: string | null;
  /** FEASIBLE or INFEASIBLE, as the engine stored it. */
  status: string;
}

export interface TimelineInput {
  scenarioName: string;
  isOriginal: boolean;
  timezone: string;
  planningStart: string;
  /** Working shifts of the plant over the horizon. */
  shifts: Array<{ start: string; end: string }>;
  original: TimelineOp[];
  option: TimelineOp[] | null;
  /** The disruption's machine windows; a null end runs to the horizon end. */
  down: Array<{ machine: string; start: string; end: string | null }>;
  /** Orders that finish late in the option, with their lateness in minutes. */
  late: Map<string, number>;
  planningEnd: string;
  calculationRunId: string | null;
}

type Block = [Minutes, Minutes];

/** Back-to-back shifts as one block of working time: a working day. */
export function workingBlocks(shifts: Array<{ start: string; end: string }>): Block[] {
  const sorted = shifts.map((s): Block => [toMinutes(s.start), toMinutes(s.end)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const blocks: Block[] = [];
  for (const [a, b] of sorted) {
    const last = blocks[blocks.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else blocks.push([a, b]);
  }
  return blocks;
}

/** `35 min`, `3 h 5 min`, `2 h`. */
export function durationText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const short = (orderNumber: string) => orderNumber.replace(/^[A-Z]+-/, '');
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function stateOf(op: TimelineOp, before: TimelineOp | undefined): TimelineBarState {
  if (op.pausedAt && op.resumedAt) return 'PAUSED';
  if (!before) return 'MOVED';
  return before.machine !== op.machine || before.start !== op.start || before.end !== op.end ? 'MOVED' : 'SAME';
}

export function buildTimeline(input: TimelineInput): OptionTimeline {
  const zone = input.timezone;
  const blocksAll = workingBlocks(input.shifts);
  const horizonEnd = toMinutes(input.planningEnd);
  const originalByKey = new Map(input.original.map((o) => [o.key, o]));
  const optionStates = new Map((input.option ?? []).map((o) => [o.key, stateOf(o, originalByKey.get(o.key))]));
  const changed = (input.option ?? []).filter((o) => o.placed && optionStates.get(o.key) !== 'SAME');
  const clashes = input.original.filter((o) => o.placed && o.status === 'INFEASIBLE');

  // The view starts on the working day of the first thing that changes, or of the breakdown.
  const focusTimes = [
    ...input.down.map((d) => toMinutes(d.start)),
    ...changed.flatMap((o) => [toMinutes(o.start), ...(originalByKey.get(o.key)?.placed ? [toMinutes(originalByKey.get(o.key)!.start)] : [])]),
    ...clashes.map((o) => toMinutes(o.start)),
  ];
  const focus = focusTimes.length > 0 ? Math.min(...focusTimes) : toMinutes(input.planningStart);
  const first = Math.max(0, blocksAll.findIndex((b) => b[1] > focus));
  const blocks = blocksAll.slice(first, first + TIMELINE_DAYS);

  /** Working minutes of `within` before `t`. */
  const posIn = (within: Block[], t: Minutes) => within.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(t, b) - a), 0);
  const inBlocks = (within: Block[], s: Minutes, e: Minutes) => posIn(within, e) - posIn(within, s) > 0;
  const inView = (s: Minutes, e: Minutes) => inBlocks(blocks, s, e);

  // The machines to show: where something changes, clashes or breaks down within the days shown.
  const wanted = new Set<string>();
  for (const d of input.down) if (inView(toMinutes(d.start), d.end === null ? horizonEnd : toMinutes(d.end))) wanted.add(d.machine);
  for (const o of clashes) if (o.machine && inView(toMinutes(o.start), toMinutes(o.end))) wanted.add(o.machine);
  for (const o of changed) {
    if (o.machine && inView(toMinutes(o.start), toMinutes(o.end))) wanted.add(o.machine);
    const before = originalByKey.get(o.key);
    if (before?.placed && before.machine && inView(toMinutes(before.start), toMinutes(before.end))) wanted.add(before.machine);
  }
  const machines = [...wanted].sort();
  const shown = machines.slice(0, TIMELINE_MACHINES);

  /** One machine's row on one working day: each width is a share of that day's working time. */
  function row(day: Block, machine: string, ops: TimelineOp[], stateFor: (o: TimelineOp) => TimelineBarState, withLate: boolean): TimelineRow {
    const total = day[1] - day[0];
    const pos = (t: Minutes) => posIn([day], t);
    const pct = (x: number) => `${total > 0 ? ((x / total) * 100).toFixed(3) : '0.000'}%`;
    const pieces: Array<{ a: number; b: number; seg: (w: string, width: number) => TimelineSegment }> = [];
    for (const o of ops) {
      if (!o.placed || o.machine !== machine) continue;
      const bar: TimelineBar = { label: short(o.orderNumber), state: stateFor(o), late: withLate && input.late.has(o.orderNumber) };
      const s = toMinutes(o.start);
      const e = toMinutes(o.end);
      const spans: Array<[Minutes, Minutes, boolean]> =
        o.pausedAt && o.resumedAt ? [[s, toMinutes(o.pausedAt), true], [toMinutes(o.pausedAt), toMinutes(o.resumedAt), false], [toMinutes(o.resumedAt), e, true]] : [[s, e, true]];
      for (const [from, to, running] of spans) {
        pieces.push({
          a: pos(from),
          b: pos(to),
          seg: (w, width) => (running ? { kind: 'BAR', width: w, bar, showLabel: (width / total) * 100 >= LABEL_MIN_PERCENT } : { kind: 'PAUSE', width: w, label: bar.label }),
        });
      }
    }
    pieces.sort((x, y) => x.a - y.a || x.b - y.b);
    const segments: TimelineSegment[] = [];
    let cursor = 0;
    for (const p of pieces) {
      const a = Math.max(p.a, cursor);
      if (p.b <= a) continue;
      if (a > cursor) segments.push({ kind: 'GAP', width: pct(a - cursor) });
      segments.push(p.seg(pct(p.b - a), p.b - a));
      cursor = p.b;
    }
    if (cursor < total) segments.push({ kind: 'GAP', width: pct(total - cursor) });

    const windows = input.down
      .filter((d) => d.machine === machine)
      .map((d) => ({ start: toMinutes(d.start), end: d.end === null ? horizonEnd : toMinutes(d.end) }))
      .filter((d) => inBlocks([day], d.start, d.end));
    let down: TimelineSegment[] | null = null;
    if (windows.length > 0) {
      down = [];
      let at = 0;
      for (const w of windows.sort((x, y) => x.start - y.start)) {
        const a = Math.max(pos(w.start), at);
        const b = pos(w.end);
        if (b <= a) continue;
        if (a > at) down.push({ kind: 'GAP', width: pct(a - at) });
        down.push({ kind: 'DOWN', width: pct(b - a) });
        at = b;
      }
      if (at < total) down.push({ kind: 'GAP', width: pct(total - at) });
    }
    return { machine, segments, down };
  }

  const shownSet = new Set(shown);
  const onShown = (o: TimelineOp, within: Block[]) => Boolean(o.machine && shownSet.has(o.machine) && inBlocks(within, toMinutes(o.start), toMinutes(o.end)));
  const changesOutside = changed.filter((o) => !onShown(o, blocks)).length;
  const days: TimelineDay[] = blocks.map((day) => {
    const label = formatWindow(timeOf(day[0]), timeOf(day[1]), zone);
    return {
      label,
      tab: label.slice(0, label.indexOf(',')),
      before: shown.map((m) => row(day, m, input.original, (o) => (o.status === 'INFEASIBLE' ? 'CLASH' : 'SAME'), false)),
      after: input.option ? shown.map((m) => row(day, m, input.option!, (o) => optionStates.get(o.key) ?? 'SAME', true)) : null,
      changed: changed.filter((o) => onShown(o, [day])).length,
    };
  });

  let summary: string;
  if (input.option) {
    const paused = changed.filter((o) => optionStates.get(o.key) === 'PAUSED').length;
    const moved = changed.length - paused;
    const late = [...input.late.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
    const parts = [
      moved === 0 && paused === 0 ? 'Nothing moves.' : `${plural(moved, 'operation moves', 'operations move')} to another machine or time${paused > 0 ? `, and ${plural(paused, 'operation pauses', 'operations pause')} for the repair` : ''}.`,
      late.length === 0 ? 'No order finishes late.' : `Late: ${late.map(([order, m]) => `${order} by ${durationText(m)}`).join(', ')}.`,
    ];
    summary = parts.join(' ');
  } else {
    summary =
      clashes.length === 0
        ? 'Every operation can still run as planned.'
        : `${plural(clashes.length, "operation can't", "operations can't")} run as planned once the disruption is applied (outlined in red).`;
  }

  const place = (o: TimelineOp | undefined) => (o?.placed ? `${o.machine ?? 'No machine'}, ${formatWindow(o.start, o.end, zone)}` : 'Not placed');
  const listed: TimelineChange[] = [...changed]
    .sort((x, y) => toMinutes(x.start) - toMinutes(y.start) || x.operation.localeCompare(y.operation))
    .map((o) => {
      const late = input.late.get(o.orderNumber);
      const notes = [
        ...(o.pausedAt && o.resumedAt ? [`Paused ${formatWindow(o.pausedAt, o.resumedAt, zone)} for the repair`] : []),
        ...(late ? [`${o.orderNumber} finishes ${durationText(late)} late`] : []),
      ];
      return { operation: o.operation, before: place(originalByKey.get(o.key)), after: place(o), note: notes.join('; ') };
    });

  return {
    scenarioName: input.scenarioName,
    isOriginal: input.isOriginal,
    timezone: zone,
    days,
    machines: shown,
    summary,
    downtime: input.down.map((d) => `${d.machine} down ${formatWindow(d.start, d.end, zone)}`),
    changes: listed.slice(0, TIMELINE_CHANGES),
    moreChanges: Math.max(0, listed.length - TIMELINE_CHANGES),
    changesOutside,
    machinesLeftOut: machines.length - shown.length,
    source: { calculationRunId: input.calculationRunId, tables: ['schedule_operation', 'fact_order_delivery_risk', 'core_work_calendar', 'disruption_effect'] },
  };
}

function timeOf(minutes: Minutes): string {
  return new Date(minutes * 60_000).toISOString().slice(0, 19).replace('T', ' ');
}

function toOp(r: Row): TimelineOp {
  const orderNumber = optText(r.order_number) ?? text(r.production_order_id);
  return {
    key: `${text(r.production_order_id)}|${text(r.op_seq)}`,
    orderNumber,
    operation: operationName(r),
    machine: optText(r.equipment_code) ?? optText(r.equipment_id),
    start: timeText(r.scheduled_start),
    end: timeText(r.scheduled_end),
    placed: Number(r.sequence_no) > 0,
    pausedAt: optTimeText(r.paused_at),
    resumedAt: optTimeText(r.resumed_at),
    status: text(r.operation_status),
  };
}

async function readOps(execute: Execute, scenarioId: string): Promise<TimelineOp[] | null> {
  const rows = await select<Row>(execute, `SELECT ${OPERATION_COLUMNS} ${OPERATION_JOINS}WHERE so.scenario_id = ? ORDER BY so.schedule_operation_id LIMIT ${READ_CAP + 1}`, [scenarioId]);
  return rows.length > READ_CAP ? null : rows.map(toOp);
}

/** The original plan of the set a scenario belongs to: up its parents to the DISRUPTION scenario. */
async function originalOf(execute: Execute, s: Row): Promise<Row | null> {
  let current: Row | undefined = s;
  for (let hops = 0; current && hops < 4; hops += 1) {
    if (text(current.scenario_type) === 'DISRUPTION') return current;
    const parent = optText(current.parent_scenario_id);
    if (!parent) return null;
    [current] = await select<Row>(execute, SCENARIO_SQL, [parent]);
  }
  return null;
}

const SCENARIO_SQL =
  'SELECT s.scenario_id, s.scenario_name, s.scenario_type, s.parent_scenario_id, s.status, s.plant_id, s.planning_start, s.planning_end, p.timezone ' +
  'FROM schedule_scenario s LEFT JOIN core_plant p ON p.plant_id = s.plant_id WHERE s.scenario_id = ?';

export async function getOptionTimeline(execute: Execute, scenarioId: unknown): Promise<OptionTimeline | null> {
  const id = parseId(scenarioId);
  if (!id) return null;
  const [s] = await select<Row>(execute, SCENARIO_SQL, [id]);
  if (!s || !isComputed(text(s.status))) return null;
  const original = await originalOf(execute, s);
  if (!original) return null;
  const isOriginal = text(original.scenario_id) === id;
  const originalId = text(original.scenario_id);

  const [originalOps, optionOps, shifts, down, runId] = await Promise.all([
    readOps(execute, originalId),
    isOriginal ? Promise.resolve(null) : readOps(execute, id),
    select<Row>(
      execute,
      'SELECT shift_start, shift_end FROM core_work_calendar WHERE plant_id = ? AND is_working_day = 1 AND shift_end > ? AND shift_start < ? ' +
        `ORDER BY shift_start LIMIT ${READ_CAP + 1}`,
      [text(s.plant_id), timeText(s.planning_start), timeText(s.planning_end)],
    ),
    select<Row>(
      execute,
      'SELECT e.window_start, e.window_end, e.target_entity_id, eq.equipment_code FROM schedule_scenario_effect se JOIN disruption_effect e ON e.effect_id = se.effect_id ' +
        "LEFT JOIN core_equipment eq ON eq.equipment_id = e.target_entity_id WHERE se.scenario_id = ? AND e.effect_type = 'EQUIPMENT_UNAVAILABLE' ORDER BY e.window_start, e.effect_id",
      [originalId],
    ),
    latestRun(execute, id),
  ]);
  if (!originalOps || (!isOriginal && !optionOps) || shifts.length > READ_CAP) return null;

  const late = new Map<string, number>();
  if (runId && !isOriginal) {
    const rows = await select<Row>(
      execute,
      'SELECT r.lateness_minutes, r.production_order_id, po.order_number FROM fact_order_delivery_risk r LEFT JOIN core_production_order po ON po.production_order_id = r.production_order_id ' +
        `WHERE r.calculation_run_id = ? AND r.lateness_minutes > 0 ORDER BY r.production_order_id LIMIT ${READ_CAP + 1}`,
      [runId],
    );
    for (const r of rows) late.set(optText(r.order_number) ?? text(r.production_order_id), Number(r.lateness_minutes));
  }

  return buildTimeline({
    scenarioName: currentScenarioName(text(s.scenario_name)),
    isOriginal,
    timezone: text(s.timezone) || 'UTC',
    planningStart: timeText(s.planning_start),
    planningEnd: timeText(s.planning_end),
    shifts: shifts.map((r) => ({ start: timeText(r.shift_start), end: timeText(r.shift_end) })),
    original: originalOps,
    option: optionOps,
    down: down.map((r) => ({ machine: optText(r.equipment_code) ?? text(r.target_entity_id), start: timeText(r.window_start), end: optTimeText(r.window_end) })),
    late,
    calculationRunId: runId,
  });
}
