// The validator: checks a finished schedule against the five hard constraints, separately from the
// scheduler, and records every violation. A scenario is feasible only when this finds no ERROR. It
// recomputes what it needs (durations, changeovers, material allocation) from the plant data and the
// schedule itself; it never trusts what the scheduler says it did.
//
// Hard constraints (an ERROR makes the scenario infeasible), data dictionary, Calculations:
//   1. MATERIAL: no operation starts before all its components are allocated (no stockout).
//   2. CAPACITY: no machine runs two operations at once or is loaded beyond its available time; an
//      operation is at least its setup, changeover and run time; every operation is placed.
//   3. CALENDAR / DOWNTIME: nothing runs outside a working shift, during downtime or during an
//      EQUIPMENT_UNAVAILABLE window (an operation paused by a breakdown runs only either side of its
//      pause), and nothing is moved before the disruption struck: an operation that had started by
//      then keeps its machine and start, and no other starts before then.
//   4. SEQUENCE: nothing starts before its predecessor in the order has finished plus its transfer
//      time, and no parent order starts before its child orders have.
//   5. EQUIPMENT: every operation runs on a machine listed for it.
// Soft constraints (WARNING, scored): safety stock breaches and finishing after the due date.

import { changeoverMinutes, shiftCapacity, workingBlocks, workingShifts } from './calendar';
import { isSchedulable, type Explosion } from './explosion';
import { allocate, project, type TimedNeeds } from './material';
import type { ScenarioView } from './overlay';
import { qtyText, runMinutes, UNIT } from './qty';
import { minutesText, runOverlap, runSpans, timeText } from './time';
import type { Change, Minutes, Operation, Order, ScheduledOperation, Violation } from './types';

export function validate(
  view: ScenarioView,
  explosion: Explosion,
  schedule: ScheduledOperation[],
  changes: Change[] = [],
  frozenUntil: Minutes = view.model.planningStart,
): Violation[] {
  const { model } = view;
  const violations: Violation[] = [];
  const orders = new Map(model.orders.map((o) => [o.id, o]));
  const operations = new Map(model.operations.map((o) => [o.id, o]));
  const itemCode = (id: string) => model.items.get(id)?.code ?? id;
  const machineCode = (id: string | null) => (id ? (model.machines.get(id)?.code ?? id) : 'no machine');
  const opLabel = (op: Operation | undefined, fallbackId: string) => {
    if (!op) return `operation ${fallbackId}`;
    const order = orders.get(op.orderId);
    const routing = model.routingOperations.get(op.routingOperationId);
    return `${order?.number ?? op.orderId} operation ${op.sequenceNo}${routing ? ` (${routing.code})` : ''}`;
  };
  const error = (v: Omit<Violation, 'severity'>) => violations.push({ ...v, severity: 'ERROR' });
  const warn = (v: Omit<Violation, 'severity'>) => violations.push({ ...v, severity: 'WARNING' });

  // Every operation of the scheduling queue must be in the schedule exactly once.
  const queue = model.orders.filter(isSchedulable);
  const expected = new Set(model.operations.filter((o) => orders.has(o.orderId) && isSchedulable(orders.get(o.orderId)!) && o.status !== 'COMPLETED').map((o) => o.id));
  const seen = new Map<string, ScheduledOperation>();
  for (const s of schedule) {
    const op = operations.get(s.operationId);
    if (!expected.has(s.operationId) || seen.has(s.operationId)) {
      error({
        constraintType: 'CAPACITY',
        entityType: 'ORDER',
        entityId: s.orderId,
        operationId: s.operationId,
        description: `${opLabel(op, s.operationId)} appears in the schedule ${seen.has(s.operationId) ? 'more than once' : 'but is not in the scheduling queue'}.`,
      });
      continue;
    }
    seen.set(s.operationId, s);
  }
  for (const id of [...expected].sort()) {
    if (seen.has(id)) continue;
    const op = operations.get(id)!;
    error({ constraintType: 'CAPACITY', entityType: 'ORDER', entityId: op.orderId, operationId: id, description: `${opLabel(op, id)} is missing from the schedule.` });
  }

  const placed = [...seen.values()].filter((s) => s.placed && s.equipmentId !== null);
  const unplaced: ScheduledOperation[] = [];
  const blocks = workingBlocks(model.shifts);

  // Per operation: placed at all, on an allowed machine, inside working time, clear of downtime.
  for (const s of seen.values()) {
    const op = operations.get(s.operationId)!;
    const label = opLabel(op, s.operationId);
    if (!s.placed || s.equipmentId === null) {
      // Classified once material is allocated (below): MATERIAL when the order's components never
      // arrive in enough quantity within the horizon, EQUIPMENT when no machine is listed, else CAPACITY.
      unplaced.push(s);
      continue;
    }
    const machine = model.machines.get(s.equipmentId);
    const capable = (model.capable.get(op.routingOperationId) ?? []).find((c) => c.equipmentId === s.equipmentId);
    if (!machine || !capable) {
      error({
        constraintType: 'EQUIPMENT',
        entityType: 'ORDER',
        entityId: s.orderId,
        operationId: s.operationId,
        description: `${label} is on ${machineCode(s.equipmentId)}, which is not listed as able to run it.`,
      });
    } else if (!machine.active) {
      error({
        constraintType: 'EQUIPMENT',
        entityType: 'ORDER',
        entityId: s.orderId,
        operationId: s.operationId,
        description: `${label} is on ${machine.code}, which is not active.`,
      });
    }
    if (s.start < model.planningStart || s.end > model.planningEnd) {
      error({
        constraintType: 'CALENDAR',
        entityType: 'ORDER',
        entityId: s.orderId,
        operationId: s.operationId,
        description: `${label} runs ${timeText(s.start)} to ${timeText(s.end)}, outside the planning horizon (${timeText(model.planningStart)} to ${timeText(model.planningEnd)}).`,
      });
    } else if (s.end > s.start && !runSpans(s).every(([a, b]) => b <= a || blocks.some(([bs, be]) => a >= bs && b <= be))) {
      error({
        constraintType: 'CALENDAR',
        entityType: 'ORDER',
        entityId: s.orderId,
        operationId: s.operationId,
        description: `${label} runs ${timeText(s.start)} to ${timeText(s.end)}, outside working shifts.`,
      });
    }
    const down = (view.downWindows.get(s.equipmentId) ?? []).reduce((sum, [ws, we]) => sum + runOverlap(s, ws, we), 0);
    if (down > 0) {
      error({
        constraintType: 'DOWNTIME',
        entityType: 'ORDER',
        entityId: s.orderId,
        operationId: s.operationId,
        minutes: down,
        description: `${label} runs ${minutesText(down)} while ${machineCode(s.equipmentId)} is down or unavailable.`,
      });
    }
  }

  // What happened before the disruption struck can't change: work that had started stays where it was
  // (it may pause on its machine), and nothing else starts before then.
  if (frozenUntil > model.planningStart) {
    for (const s of seen.values()) {
      const op = operations.get(s.operationId)!;
      const label = opLabel(op, s.operationId);
      const started = op.baselineStart !== null && op.baselineEquipmentId !== null && op.baselineStart < frozenUntil;
      if (started && !(s.placed && s.start === op.baselineStart && s.equipmentId === op.baselineEquipmentId)) {
        error({
          constraintType: 'CALENDAR',
          entityType: 'ORDER',
          entityId: s.orderId,
          operationId: s.operationId,
          description: `${label} had started on ${machineCode(op.baselineEquipmentId)} at ${timeText(op.baselineStart!)}, before the disruption at ${timeText(frozenUntil)}, so it can't be moved.`,
        });
      } else if (!started && s.placed && s.start < frozenUntil) {
        error({
          constraintType: 'CALENDAR',
          entityType: 'ORDER',
          entityId: s.orderId,
          operationId: s.operationId,
          minutes: frozenUntil - s.start,
          description: `${label} starts at ${timeText(s.start)}, before the disruption at ${timeText(frozenUntil)}, when the plan can no longer change.`,
        });
      }
      if (s.pause && !started) {
        error({
          constraintType: 'CALENDAR',
          entityType: 'ORDER',
          entityId: s.orderId,
          operationId: s.operationId,
          description: `${label} pauses, but only an operation that had started when the disruption struck can pause.`,
        });
      }
    }
  } else {
    for (const s of seen.values()) {
      if (!s.pause) continue;
      error({
        constraintType: 'CALENDAR',
        entityType: 'ORDER',
        entityId: s.orderId,
        operationId: s.operationId,
        description: `${opLabel(operations.get(s.operationId), s.operationId)} pauses, but only an operation that had started when the disruption struck can pause.`,
      });
    }
  }

  // Per machine: no two operations at once, enough time for each, and no shift loaded beyond capacity.
  const shifts = workingShifts(model.shifts);
  const byMachine = new Map<string, ScheduledOperation[]>();
  for (const s of placed) byMachine.set(s.equipmentId!, [...(byMachine.get(s.equipmentId!) ?? []), s]);
  for (const [equipmentId, list] of [...byMachine.entries()].sort(([a], [b]) => machineCode(a).localeCompare(machineCode(b)))) {
    list.sort((a, b) => a.start - b.start || a.end - b.end || a.operationId.localeCompare(b.operationId));
    const machine = model.machines.get(equipmentId);
    let previousCategory: string | null | undefined;
    // The earlier operation that runs latest: any later start before its end is an overlap.
    let latest: ScheduledOperation | undefined;
    list.forEach((s) => {
      const op = operations.get(s.operationId)!;
      const order = orders.get(s.orderId)!;
      const routing = model.routingOperations.get(op.routingOperationId);
      const category = model.items.get(order.itemId)?.category ?? null;
      if (routing) {
        const efficiency = (model.capable.get(op.routingOperationId) ?? []).find((c) => c.equipmentId === equipmentId)?.efficiency ?? UNIT;
        const changeover = changeoverMinutes(view, machine?.workCenterId ?? op.workCenterId, previousCategory, category);
        const needed = routing.setupMinutes + changeover + runMinutes(routing.runMinutesPerUnit, order.remainingQty, efficiency);
        const has = runOverlap(s, s.start, s.end);
        if (has < needed) {
          error({
            constraintType: 'CAPACITY',
            entityType: 'ORDER',
            entityId: s.orderId,
            operationId: s.operationId,
            minutes: needed - has,
            description: `${opLabel(op, s.operationId)} has ${minutesText(has)} on ${machineCode(equipmentId)} but needs ${minutesText(needed)} (setup, changeover and run).`,
          });
        }
      }
      previousCategory = category;
      const prev = latest;
      if (!latest || s.end > latest.end) latest = s;
      if (prev && s.start < prev.end) {
        error({
          constraintType: 'CAPACITY',
          entityType: 'ORDER',
          entityId: s.orderId,
          operationId: s.operationId,
          minutes: Math.min(prev.end, s.end) - s.start,
          description: `${opLabel(op, s.operationId)} overlaps ${opLabel(operations.get(prev.operationId), prev.operationId)} on ${machineCode(equipmentId)} by ${minutesText(Math.min(prev.end, s.end) - s.start)}.`,
        });
      }
    });
    for (const shift of shifts) {
      const load = list.reduce((sum, s) => sum + runOverlap(s, shift.start, shift.end), 0);
      const capacity = shiftCapacity(view, equipmentId, shift);
      if (load > capacity) {
        error({
          constraintType: 'CAPACITY',
          entityType: 'EQUIPMENT',
          entityId: equipmentId,
          minutes: load - capacity,
          description: `${machineCode(equipmentId)} is loaded ${minutesText(load)} in the shift starting ${timeText(shift.start)}, above its ${minutesText(capacity)} available.`,
        });
      }
    }
  }

  // Order of operations, and child orders before their parent.
  const opsOfOrder = new Map<string, ScheduledOperation[]>();
  for (const s of seen.values()) opsOfOrder.set(s.orderId, [...(opsOfOrder.get(s.orderId) ?? []), s]);
  for (const list of opsOfOrder.values()) list.sort((a, b) => operations.get(a.operationId)!.sequenceNo - operations.get(b.operationId)!.sequenceNo);
  const transfer = (s: ScheduledOperation) => model.routingOperations.get(s.routingOperationId)?.transferMinutes ?? 0;
  const sequenceCheck = (before: ScheduledOperation, after: ScheduledOperation) => {
    if (!before.placed || !after.placed) return;
    const earliest = before.end + transfer(before);
    if (after.start < earliest) {
      error({
        constraintType: 'SEQUENCE',
        entityType: 'ORDER',
        entityId: after.orderId,
        operationId: after.operationId,
        minutes: earliest - after.start,
        description: `${opLabel(operations.get(after.operationId), after.operationId)} starts ${minutesText(earliest - after.start)} before ${opLabel(operations.get(before.operationId), before.operationId)} has finished and moved on (${minutesText(transfer(before))} transfer).`,
      });
    }
  };
  for (const list of opsOfOrder.values()) for (let i = 1; i < list.length; i += 1) sequenceCheck(list[i - 1], list[i]);
  for (const child of queue) {
    if (child.parentOrderId === null) continue;
    const childOps = opsOfOrder.get(child.id);
    const parentOps = opsOfOrder.get(child.parentOrderId);
    if (childOps && childOps.length > 0 && parentOps && parentOps.length > 0) sequenceCheck(childOps[childOps.length - 1], parentOps[0]);
  }

  // Material: allocate every placed order's needs at the start of its first operation.
  const timed = materialDemand(view, explosion, seen);
  for (const r of allocate(view, timed)) {
    if (r.shortageQty <= 0n) continue;
    const order = orders.get(r.orderId)!;
    const uom = model.items.get(r.itemId)?.uom ?? '';
    error({
      constraintType: 'MATERIAL',
      entityType: 'ORDER',
      entityId: r.orderId,
      operationId: opsOfOrder.get(r.orderId)?.[0]?.operationId,
      qty: r.shortageQty,
      description: `${order.number} is short ${qtyText(r.shortageQty)} ${uom} of ${itemCode(r.itemId)} at its start (${timeText(r.requiredBy)}): ${qtyText(r.allocatedQty)} of ${qtyText(r.scrapAdjustedQty)} can be allocated.`,
    });
  }

  // Operations not placed. An order's first operation whose components can't all be allocated even at
  // the end of the horizon, after every placed order, is short of material; the rest lack capacity.
  const neverCovered = new Map<string, bigint>();
  const firstOps = new Set<string>();
  for (const order of queue) {
    const first = model.operations.filter((o) => o.orderId === order.id && o.status !== 'COMPLETED').sort((a, b) => a.sequenceNo - b.sequenceNo)[0];
    if (first) firstOps.add(first.id);
  }
  const lateDemand = unplaced
    .filter((s) => firstOps.has(s.operationId))
    .flatMap((s) => {
      const order = orders.get(s.orderId)!;
      const issued = model.operations.some((o) => o.orderId === order.id && o.status === 'COMPLETED');
      const needs = issued ? [] : (explosion.needs.get(order.id) ?? []);
      return needs.length > 0 ? [{ orderId: order.id, orderNumber: order.number, priority: priorityOf(view, order), requiredBy: model.planningEnd, needs }] : [];
    });
  if (lateDemand.length > 0) {
    for (const r of allocate(view, [...timed, ...lateDemand])) {
      if (r.requiredBy === model.planningEnd && lateDemand.some((d) => d.orderId === r.orderId) && r.shortageQty > 0n) {
        neverCovered.set(r.orderId, (neverCovered.get(r.orderId) ?? 0n) + r.shortageQty);
      }
    }
  }
  for (const s of unplaced) {
    const op = operations.get(s.operationId)!;
    const capable = model.capable.get(op.routingOperationId) ?? [];
    const short = firstOps.has(s.operationId) ? neverCovered.get(s.orderId) : undefined;
    error({
      constraintType: capable.length === 0 ? 'EQUIPMENT' : short !== undefined ? 'MATERIAL' : 'CAPACITY',
      entityType: 'ORDER',
      entityId: s.orderId,
      operationId: s.operationId,
      qty: short,
      description: `${opLabel(op, s.operationId)} could not be placed within the planning horizon${s.unplacedReason ? `: ${s.unplacedReason}` : ''}.`,
    });
  }

  // Soft: safety stock and due dates.
  const lowest = new Map<string, { breach: bigint; projected: bigint; time: number }>();
  for (const p of project(view, allocate(view, timed))) {
    const current = lowest.get(p.itemId);
    if (p.safetyBreachQty > 0n && (!current || p.safetyBreachQty > current.breach)) lowest.set(p.itemId, { breach: p.safetyBreachQty, projected: p.projectedQty, time: p.time });
  }
  for (const [itemId, l] of [...lowest.entries()].sort(([a], [b]) => itemCode(a).localeCompare(itemCode(b)))) {
    const item = model.items.get(itemId);
    warn({
      constraintType: 'SAFETY_STOCK',
      entityType: 'ITEM',
      entityId: itemId,
      qty: l.breach,
      description: `${itemCode(itemId)} drops to ${qtyText(l.projected)} ${item?.uom ?? ''} at ${timeText(l.time)}, ${qtyText(l.breach)} below its safety stock of ${qtyText(item?.safetyStock ?? 0n)}.`,
    });
  }
  for (const order of [...queue].sort((a, b) => a.number.localeCompare(b.number))) {
    const list = opsOfOrder.get(order.id);
    const last = list?.[list.length - 1];
    if (!last || !last.placed) continue;
    const late = last.end - order.due;
    if (late > 0) {
      warn({
        constraintType: 'DUE_DATE',
        entityType: 'ORDER',
        entityId: order.id,
        operationId: last.operationId,
        minutes: late,
        description: `${order.number} finishes ${minutesText(late)} after its due date (${timeText(order.due)}).`,
      });
    }
  }

  // What-if changes: say so if one could not be applied as asked.
  for (const c of changes) {
    const s = seen.get(c.operationId);
    const label = opLabel(operations.get(c.operationId), c.operationId);
    const orderId = operations.get(c.operationId)?.orderId ?? c.operationId;
    if (c.type === 'ASSIGN_EQUIPMENT' && !(s?.placed && s.equipmentId === c.equipmentId)) {
      warn({ constraintType: 'EQUIPMENT', entityType: 'ORDER', entityId: orderId, operationId: c.operationId, description: `The change "${label} on ${machineCode(c.equipmentId)}" could not be applied.` });
    }
    if (c.type === 'NOT_BEFORE' && !(s?.placed && s.start >= c.notBefore)) {
      warn({ constraintType: 'SEQUENCE', entityType: 'ORDER', entityId: orderId, operationId: c.operationId, description: `The change "${label} not before ${timeText(c.notBefore)}" could not be applied.` });
    }
    if (c.type === 'PLACE_BEFORE') {
      const other = seen.get(c.beforeOperationId);
      if (!(s?.placed && other?.placed && s.start <= other.start)) {
        warn({
          constraintType: 'SEQUENCE',
          entityType: 'ORDER',
          entityId: orderId,
          operationId: c.operationId,
          description: `The change "${label} before ${opLabel(operations.get(c.beforeOperationId), c.beforeOperationId)}" could not be applied.`,
        });
      }
    }
  }

  return violations;
}

/**
 * Each placed order's material needs, at the start of its first scheduled operation. An order that
 * has completed an operation has had its material issued already, as the scheduler assumes too.
 */
export function materialDemand(view: ScenarioView, explosion: Explosion, schedule: Map<string, ScheduledOperation>): TimedNeeds[] {
  const { model } = view;
  const result: TimedNeeds[] = [];
  for (const order of model.orders.filter(isSchedulable)) {
    const ops = model.operations.filter((o) => o.orderId === order.id).sort((a, b) => a.sequenceNo - b.sequenceNo);
    if (ops.length === 0 || ops.some((o) => o.status === 'COMPLETED')) continue;
    const first = schedule.get(ops[0].id);
    const needs = explosion.needs.get(order.id) ?? [];
    if (!first || !first.placed || needs.length === 0) continue;
    result.push({ orderId: order.id, orderNumber: order.number, priority: priorityOf(view, order), requiredBy: first.start, needs });
  }
  return result;
}

function priorityOf(view: ScenarioView, order: Order): number {
  return view.priority.get(order.id) ?? order.priority;
}
