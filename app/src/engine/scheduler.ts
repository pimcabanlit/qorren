// The scheduler: places every operation of the scheduling queue on a machine, in working time, by a
// strategy. It decides nothing about feasibility; the validator (validator.ts) checks what it built.
//
// How it works (a serial "dispatch" schedule):
// - An operation is ready once the operation before it in its order, and for an order's first
//   operation the last operation of each child order, has been placed.
// - Of the ready operations, the one that can start soonest goes next; of those that can start at the
//   same time, the one with the smallest strategy key. So a machine doesn't wait for a late job while
//   another is ready for it (FIXED keeps the plan's own times). It is placed at the
//   earliest time on its machine that is after everything already placed on that machine, after its
//   predecessors plus their transfer time, inside one block of working time with no downtime, within
//   each shift's capacity, and, for an order's first operation, when all its materials can be taken
//   without leaving any order already placed short.
// - Changeover time is added when the machine switches item category (calendar.ts). An operation's
//   queue time is a wait after the operation before it, on top of that one's transfer time.
//
// Strategies:
// - KEEP_SEQUENCE: baseline machines, baseline order. A job may start earlier than planned when its
//   machine is free and it is ready, so no machine waits for a job stuck behind the disruption.
// - EARLIEST_DUE_DATE: baseline machines, operations by order due date, as early as possible.
// - PRIORITY_FIRST: baseline machines, operations by priority (an order inherits a higher priority
//   from the order it feeds), then due date, as early as possible.
// - REASSIGN_EQUIPMENT: like KEEP_SEQUENCE, but each operation goes to whichever capable machine
//   finishes it first.
// - FIXED (the BASELINE and DISRUPTION scenarios): every operation exactly where the baseline plan has
//   it, with no checks; the validator then shows what no longer works.
// - MANUAL: KEEP_SEQUENCE with the planner's changes as extra rules, and never earlier than the
//   baseline start, so a what-if changes only what the planner asked. A change that breaks a hard
//   constraint is still applied: the validator reports it.
//
// Frozen work (every strategy but FIXED): a rescheduled plan can't change the past. `frozenUntil` is
// when the disruption struck (engine.ts, `freezeTime`). An operation planned to start before then has
// started: it keeps its machine and start time. If its machine goes down while it runs, it pauses there
// and runs its remaining minutes on the same machine once the machine is back (the first block of
// working time long enough for them); if the machine never comes back within the horizon, it is
// rescheduled like the rest. Nothing else may start before `frozenUntil`.

import { changeoverMinutes, machineIntervals, shiftCapacity, workingShifts, type Interval } from './calendar';
import { isSchedulable, type Explosion, type OrderNeed } from './explosion';
import { MaterialBook } from './material';
import type { ScenarioView } from './overlay';
import { runMinutes, UNIT } from './qty';
import { overlap, runOverlap } from './time';
import type { AutoStrategy, Change, Item, Minutes, Operation, Order, RoutingOperation, ScheduledOperation, Shift } from './types';

export type ScheduleMode = { kind: 'FIXED' } | { kind: 'STRATEGY'; strategy: AutoStrategy } | { kind: 'MANUAL'; changes: Change[] };

interface Job {
  op: Operation;
  order: Order;
  routing: RoutingOperation | undefined;
  item: Item | undefined;
  prev: Job | null;
  /** For an order's first operation: the last operation of each child order. */
  childLasts: Job[];
  /** For an order's first operation: the materials the order needs at its start. */
  needs: OrderNeed[];
  result?: ScheduledOperation;
}

interface MachineState {
  intervals: Interval[];
  lastEnd: Minutes;
  /** undefined: nothing placed on it yet in this horizon. */
  lastCategory: string | null | undefined;
}

type Placement = { start: Minutes; setup: number; changeover: number; run: number } | { failed: string };

const MAX_PLACEMENT_STEPS = 1_000;

export function schedule(view: ScenarioView, explosion: Explosion, mode: ScheduleMode, frozenUntil: Minutes = view.model.planningStart): ScheduledOperation[] {
  const { model } = view;
  const orders = model.orders.filter(isSchedulable);
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const itemCode = (id: string) => model.items.get(id)?.code ?? id;
  const machineCode = (id: string) => model.machines.get(id)?.code ?? id;

  // Jobs: the operations of each order in sequence. Operations already completed are not scheduled;
  // an order with any completed operation has had its material issued already.
  const jobsByOrder = new Map<string, Job[]>();
  for (const order of [...orders].sort((a, b) => a.number.localeCompare(b.number) || a.id.localeCompare(b.id))) {
    const ops = model.operations.filter((o) => o.orderId === order.id).sort((a, b) => a.sequenceNo - b.sequenceNo || a.id.localeCompare(b.id));
    const started = ops.some((o) => o.status === 'COMPLETED');
    const jobs: Job[] = [];
    for (const op of ops.filter((o) => o.status !== 'COMPLETED')) {
      jobs.push({
        op,
        order,
        routing: model.routingOperations.get(op.routingOperationId),
        item: model.items.get(order.itemId),
        prev: jobs[jobs.length - 1] ?? null,
        childLasts: [],
        needs: jobs.length === 0 && !started ? (explosion.needs.get(order.id) ?? []) : [],
      });
    }
    jobsByOrder.set(order.id, jobs);
  }
  for (const order of orders) {
    if (order.parentOrderId === null || !orderById.has(order.parentOrderId)) continue;
    const childJobs = jobsByOrder.get(order.id) ?? [];
    const parentFirst = jobsByOrder.get(order.parentOrderId)?.[0];
    if (parentFirst && childJobs.length > 0) parentFirst.childLasts.push(childJobs[childJobs.length - 1]);
  }
  const jobs = [...jobsByOrder.values()].flat();
  const jobByOp = new Map(jobs.map((j) => [j.op.id, j]));

  // An order's dispatch priority: its own, or a higher one (lower number) from any order it feeds.
  const inheritedPriority = (order: Order): number => {
    let best = view.priority.get(order.id) ?? order.priority;
    let parentId = order.parentOrderId;
    for (let depth = 0; parentId !== null && depth < 20; depth += 1) {
      const parent = orderById.get(parentId);
      if (!parent) break;
      best = Math.min(best, view.priority.get(parent.id) ?? parent.priority);
      parentId = parent.parentOrderId;
    }
    return best;
  };

  const manual = mode.kind === 'MANUAL' ? mode.changes : [];
  const assigned = new Map(manual.flatMap((c) => (c.type === 'ASSIGN_EQUIPMENT' ? [[c.operationId, c.equipmentId] as const] : [])));
  const notBefore = new Map<string, Minutes>();
  for (const c of manual) if (c.type === 'NOT_BEFORE') notBefore.set(c.operationId, Math.max(notBefore.get(c.operationId) ?? c.notBefore, c.notBefore));
  // PLACE_BEFORE: the later operation waits until the earlier one is placed.
  const mustFollow = new Map<string, string[]>();
  for (const c of manual) if (c.type === 'PLACE_BEFORE') mustFollow.set(c.beforeOperationId, [...(mustFollow.get(c.beforeOperationId) ?? []), c.operationId]);

  const strategy: AutoStrategy | 'FIXED' = mode.kind === 'STRATEGY' ? mode.strategy : mode.kind === 'FIXED' ? 'FIXED' : 'KEEP_SEQUENCE';
  const LAST = Number.MAX_SAFE_INTEGER;
  // A what-if moves nothing earlier than planned except what the planner asked for; the strategies
  // let a free machine take the next ready job rather than stand idle.
  const keepsBaselineStart = mode.kind === 'MANUAL';
  const isFrozen = (j: Job) =>
    strategy !== 'FIXED' && j.op.baselineStart !== null && j.op.baselineEquipmentId !== null && j.op.baselineStart < frozenUntil;
  const key = (j: Job): Array<number | string> => {
    const tail = [j.order.number, j.op.sequenceNo, j.op.id];
    // Work that has started goes first, in its planned order, so nothing takes its place.
    if (isFrozen(j)) return [0, j.op.baselineStart!, ...tail];
    switch (strategy) {
      case 'EARLIEST_DUE_DATE':
        return [1, j.order.due, inheritedPriority(j.order), ...tail];
      case 'PRIORITY_FIRST':
        return [1, inheritedPriority(j.order), j.order.due, ...tail];
      default:
        return [1, j.op.baselineStart ?? LAST, ...tail];
    }
  };
  const compare = (a: Array<number | string>, b: Array<number | string>): number => {
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] === b[i]) continue;
      if (typeof a[i] === 'number' && typeof b[i] === 'number') return (a[i] as number) - (b[i] as number);
      return String(a[i]).localeCompare(String(b[i]));
    }
    return 0;
  };

  // Machines and shift loads.
  const shifts: Shift[] = workingShifts(model.shifts);
  const machines = new Map<string, MachineState>();
  const loads = new Map<string, number[]>();
  const capacities = new Map<string, number[]>();
  const machineState = (id: string): MachineState => {
    let state = machines.get(id);
    if (!state) {
      state = { intervals: machineIntervals(view, id), lastEnd: model.planningStart, lastCategory: undefined };
      machines.set(id, state);
      loads.set(id, shifts.map(() => 0));
      capacities.set(id, shifts.map((s) => shiftCapacity(view, id, s)));
    }
    return state;
  };
  const book = new MaterialBook(view);

  const capableOf = (j: Job) =>
    [...(model.capable.get(j.op.routingOperationId) ?? [])].sort(
      (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || machineCode(a.equipmentId).localeCompare(machineCode(b.equipmentId)),
    );
  const isActive = (id: string) => model.machines.get(id)?.active === true;

  /** Machines to try for a job, best first. */
  const optionsFor = (j: Job): string[] => {
    const forced = assigned.get(j.op.id);
    if (forced) return [forced];
    const capable = capableOf(j).filter((c) => isActive(c.equipmentId)).map((c) => c.equipmentId);
    const baseline = j.op.baselineEquipmentId;
    if (strategy === 'REASSIGN_EQUIPMENT' && capable.length > 0) return capable;
    if (baseline && capable.includes(baseline)) return [baseline];
    if (capable.length > 0) return [capable[0]];
    return baseline ? [baseline] : [];
  };

  const efficiency = (j: Job, equipmentId: string) =>
    model.capable.get(j.op.routingOperationId)?.find((c) => c.equipmentId === equipmentId)?.efficiency ?? UNIT;

  /** The first shift an operation at [start, end) on a machine would overload, or null. */
  const overloadedShift = (equipmentId: string, start: Minutes, end: Minutes): Shift | null => {
    const load = loads.get(equipmentId)!;
    const cap = capacities.get(equipmentId)!;
    for (let k = 0; k < shifts.length; k += 1) {
      const minutes = overlap(start, end, shifts[k].start, shifts[k].end);
      if (minutes > 0 && load[k] + minutes > cap[k]) return shifts[k];
    }
    return null;
  };

  /** The earliest start at or after `from` where `duration` fits in one block of working time. */
  const earliestWindow = (equipmentId: string, from: Minutes, duration: number): Minutes | null => {
    for (const [blockStart, blockEnd] of machineState(equipmentId).intervals) {
      if (blockEnd < from) continue;
      let start = Math.max(from, blockStart);
      while (start + duration <= blockEnd && (duration > 0 || start < blockEnd)) {
        const full = overloadedShift(equipmentId, start, start + duration);
        if (!full) return start;
        start = Math.max(start + 1, full.end);
      }
    }
    return null;
  };

  const durations = (j: Job, equipmentId: string) => {
    const state = machineState(equipmentId);
    const workCenterId = model.machines.get(equipmentId)?.workCenterId ?? j.op.workCenterId;
    return {
      setup: j.routing!.setupMinutes,
      changeover: changeoverMinutes(view, workCenterId, state.lastCategory, j.item?.category ?? null),
      run: runMinutes(j.routing!.runMinutesPerUnit, j.order.remainingQty, efficiency(j, equipmentId)),
    };
  };

  const attempt = (j: Job, equipmentId: string, lowerBound: Minutes): Placement => {
    const d = durations(j, equipmentId);
    const duration = d.setup + d.changeover + d.run;
    let t = Math.max(lowerBound, machineState(equipmentId).lastEnd);
    for (let step = 0; step < MAX_PLACEMENT_STEPS; step += 1) {
      if (j.needs.length > 0) {
        const m = book.earliest(j.needs, t);
        if ('shortItemId' in m) return { failed: `${itemCode(m.shortItemId)} never has enough stock for it within the planning horizon` };
        t = Math.max(t, m.time);
      }
      const w = earliestWindow(equipmentId, t, duration);
      if (w === null) return { failed: `no block of working time on ${machineCode(equipmentId)} is long enough for its ${duration} minutes after it is ready` };
      if (w === t) return { start: t, ...d };
      t = w;
    }
    return { failed: 'no start time could be settled within the planning horizon' };
  };

  const commit = (j: Job, equipmentId: string, p: { start: Minutes; setup: number; changeover: number; run: number }, pause: { start: Minutes; end: Minutes } | null = null) => {
    const end = p.start + p.setup + p.changeover + p.run + (pause ? pause.end - pause.start : 0);
    const state = machineState(equipmentId);
    state.lastEnd = Math.max(state.lastEnd, end);
    state.lastCategory = j.item?.category ?? null;
    const load = loads.get(equipmentId)!;
    shifts.forEach((s, k) => {
      load[k] += runOverlap({ start: p.start, end, pause }, s.start, s.end);
    });
    if (j.needs.length > 0) book.commit(j.needs, p.start);
    j.result = {
      ...base(j),
      equipmentId,
      placed: true,
      start: p.start,
      end,
      setupMinutes: p.setup,
      changeoverMinutes: p.changeover,
      runMinutes: p.run,
      ...(pause ? { pause } : {}),
    };
  };

  /**
   * A started operation where it was planned, pausing if its machine goes down under it. Returns false
   * when it can't finish on that machine within the horizon, so it is rescheduled instead.
   */
  const placeFrozen = (j: Job): boolean => {
    const equipmentId = j.op.baselineEquipmentId!;
    const start = j.op.baselineStart!;
    const d = durations(j, equipmentId);
    const total = d.setup + d.changeover + d.run;
    const block = machineState(equipmentId).intervals.find(([a, b]) => start >= a && start < b);
    // Runs as planned: it fits before its machine stops (or the plan had it outside working time,
    // which the validator reports).
    if (!block || start + total <= block[1]) {
      commit(j, equipmentId, { start, ...d });
      return true;
    }
    const remaining = total - (block[1] - start);
    const resume = earliestWindow(equipmentId, block[1], remaining);
    if (resume === null || resume + remaining > model.planningEnd) return false;
    commit(j, equipmentId, { start, ...d }, { start: block[1], end: resume });
    return true;
  };

  const base = (j: Job): ScheduledOperation => ({
    operationId: j.op.id,
    orderId: j.order.id,
    routingOperationId: j.op.routingOperationId,
    workCenterId: j.op.workCenterId,
    equipmentId: null,
    placed: false,
    start: model.planningEnd,
    end: model.planningEnd,
    setupMinutes: 0,
    changeoverMinutes: 0,
    runMinutes: 0,
    machineSequence: 0,
    baselineStart: j.op.baselineStart,
    baselineEquipmentId: j.op.baselineEquipmentId,
  });

  const unplaced = (j: Job, reason: string, equipmentId: string | null = null) => {
    j.result = { ...base(j), equipmentId, unplacedReason: reason };
  };

  const label = (j: Job) => `${j.order.number} operation ${j.op.sequenceNo}`;

  const place = (j: Job) => {
    if (!j.routing) return unplaced(j, 'its routing operation is not in the plant data');
    // Ready time: after the operation before it and every child order, plus their transfer time.
    const preds = [j.prev, ...j.childLasts].filter((p): p is Job => p !== null);
    const blocked = preds.find((p) => !p.result?.placed);
    if (blocked) return unplaced(j, `${label(blocked)} before it could not be placed`, optionsFor(j)[0] ?? null);
    const queue = j.prev ? j.routing.queueMinutes : 0;
    const ready = Math.max(model.planningStart, ...preds.map((p) => p.result!.end + (p.routing?.transferMinutes ?? 0) + queue));

    if (strategy === 'FIXED' && j.op.baselineStart !== null && j.op.baselineEquipmentId !== null) {
      return commit(j, j.op.baselineEquipmentId, { start: j.op.baselineStart, ...durations(j, j.op.baselineEquipmentId) });
    }
    if (isFrozen(j) && placeFrozen(j)) return;

    const lowerBound = Math.max(
      ready,
      frozenUntil,
      keepsBaselineStart ? (j.op.baselineStart ?? model.planningStart) : model.planningStart,
      notBefore.get(j.op.id) ?? model.planningStart,
    );

    const options = optionsFor(j);
    if (options.length === 0) return unplaced(j, 'no machine is listed as able to run it');
    let best: { equipmentId: string; start: Minutes; setup: number; changeover: number; run: number; rank: number } | undefined;
    let firstFailure: string | undefined;
    options.forEach((equipmentId, rank) => {
      const p = attempt(j, equipmentId, lowerBound);
      if ('failed' in p) {
        firstFailure ??= p.failed;
        return;
      }
      const end = p.start + p.setup + p.changeover + p.run;
      const bestEnd = best ? best.start + best.setup + best.changeover + best.run : Infinity;
      // Earliest finish; on a tie the baseline machine, then the order of `options` (primary, then code).
      const better =
        !best ||
        end < bestEnd ||
        (end === bestEnd && equipmentId === j.op.baselineEquipmentId && best.equipmentId !== j.op.baselineEquipmentId);
      if (better) best = { equipmentId, ...p, rank };
    });
    if (!best) return unplaced(j, firstFailure ?? 'it could not be placed', options[0]);
    commit(j, best.equipmentId, best);
  };

  // Dispatch.
  const pending = new Set(jobs);
  const done = (j: Job | null) => j === null || j.result !== undefined;
  const depsDone = (j: Job) => done(j.prev) && j.childLasts.every(done);
  const followsDone = (j: Job) => (mustFollow.get(j.op.id) ?? []).every((id) => !jobByOp.has(id) || done(jobByOp.get(id)!));
  // When a job could start: after its predecessors and lower bound, when one of its machines is free
  // and in working time, and when its materials are there. An estimate for choosing the next job;
  // placing it settles the exact time.
  const estimate = (j: Job): number => {
    if (isFrozen(j) || strategy === 'FIXED' || !j.routing) return 0;
    const preds = [j.prev, ...j.childLasts].filter((p): p is Job => p !== null);
    if (preds.some((p) => !p.result?.placed)) return 0;
    const queue = j.prev ? j.routing.queueMinutes : 0;
    const lowerBound = Math.max(
      model.planningStart,
      frozenUntil,
      ...preds.map((p) => p.result!.end + (p.routing?.transferMinutes ?? 0) + queue),
      keepsBaselineStart ? (j.op.baselineStart ?? model.planningStart) : model.planningStart,
      notBefore.get(j.op.id) ?? model.planningStart,
    );
    let best = LAST;
    for (const equipmentId of optionsFor(j)) {
      let t: number | null = Math.max(lowerBound, machineState(equipmentId).lastEnd);
      if (j.needs.length > 0) {
        const m = book.earliest(j.needs, t);
        if ('shortItemId' in m) continue;
        t = Math.max(t, m.time);
      }
      t = earliestWindow(equipmentId, t, 0);
      if (t !== null) best = Math.min(best, t);
    }
    return best;
  };
  const pick = (ok: (j: Job) => boolean): Job | undefined => {
    let best: { job: Job; rank: Array<number | string> } | undefined;
    for (const j of pending) {
      if (!ok(j)) continue;
      const k = key(j);
      const rank = [k[0], estimate(j), ...k.slice(1)];
      if (!best || compare(rank, best.rank) < 0) best = { job: j, rank };
    }
    return best?.job;
  };
  while (pending.size > 0) {
    // A PLACE_BEFORE that contradicts the order of operations can't be honoured; it is then dropped
    // for that operation (the validator reports any change that was not applied).
    const next = pick((j) => depsDone(j) && followsDone(j)) ?? pick(depsDone);
    if (!next) {
      // Order links that loop (the import rejects them): nothing left can ever be ready.
      for (const j of pending) unplaced(j, 'its order links form a loop');
      break;
    }
    place(next);
    pending.delete(next);
  }

  // Each machine's sequence in this scenario, by start time.
  const results = jobs.map((j) => j.result!);
  const byMachine = new Map<string, ScheduledOperation[]>();
  for (const r of results) if (r.placed && r.equipmentId) byMachine.set(r.equipmentId, [...(byMachine.get(r.equipmentId) ?? []), r]);
  for (const list of byMachine.values()) {
    list.sort((a, b) => a.start - b.start || a.end - b.end || a.operationId.localeCompare(b.operationId));
    list.forEach((r, i) => {
      r.machineSequence = i + 1;
    });
  }
  return results;
}
