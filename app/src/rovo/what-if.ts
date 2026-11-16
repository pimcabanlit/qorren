// test-what-if: the agent proposes, the engine's validator decides. The agent passes up to 3 changes in
// plain words, one per line or separated by ";":
//
//   move MO-1001 to ASM-02                         (op given or found: the one at that machine's work center)
//   move MO-1001 op 20 to ASM-02
//   start MO-1003 op 10 not before 2026-12-09 06:00   (plant time)
//   run MO-1002 op 20 before MO-1001 op 20
//
// Code turns each into a change on a real operation and machine of the plant (createWhatIf checks them
// again and enforces the caps: 3 changes, 20 what-ifs per disruption), creates the MANUAL scenario and
// computes it right here when that is safe (no plant data job running, the disruption's options already
// computed: one what-if took 1.8 s on the dev site), otherwise queues it. The answer is the validator's:
// feasible or not, the problems it found, and the KPIs, beside the best option so far. Whether the
// agent tries again is up to the prompt (at most 3 tries); every try is a logged step.

import { select, type Execute } from '../data/db';
import { getDisruption } from '../planning/read';
import { computeScenarios, createWhatIf, type ScenarioRunBody } from '../planning/scenarios';
import { text, type Row } from '../planning/values';
import { plantTimeToUtc } from '../shared/format';
import { WHAT_IF_LIMITS, type WhatIfChangeInput } from '../shared/planning';
import { comparisonFigures, disruptionOf, notComputed, ok, optionItem, pointer, rejected, type AgentDeps, type Inputs, type Outcome } from './agent';
import type { Figure } from './respond';

export type ParsedChange =
  | { kind: 'MOVE'; order: string; seq: number | null; machine: string }
  | { kind: 'NOT_BEFORE'; order: string; seq: number | null; date: string; time: string }
  | { kind: 'BEFORE'; order: string; seq: number | null; beforeOrder: string; beforeSeq: number | null };

const CODE = '([A-Za-z0-9][A-Za-z0-9._/-]{0,63})';
const OP = '(?:\\s+(?:op(?:eration)?\\s*)?(\\d{1,4}))?';
const MOVE = new RegExp(`^(?:move|assign|put|run)\\s+${CODE}${OP}\\s+(?:to|on|onto)\\s+(?:machine\\s+)?${CODE}$`, 'i');
const NOT_BEFORE = new RegExp(`^(?:start|hold)\\s+${CODE}${OP}\\s+(?:not\\s+before|no\\s+earlier\\s+than|after)\\s+(\\d{4}-\\d{2}-\\d{2})[ T](\\d{2}:\\d{2})$`, 'i');
const BEFORE = new RegExp(`^(?:run|schedule|put|place)\\s+${CODE}${OP}\\s+before\\s+${CODE}${OP}$`, 'i');

/** The changes in words as structured changes, or the first line that can't be read. */
export function parseChanges(input: unknown): { ok: true; changes: ParsedChange[] } | { ok: false; message: string } {
  if (typeof input !== 'string' || input.trim() === '') return { ok: false, message: 'Pass the changes to try, such as "move MO-1001 to ASM-02".' };
  if (input.length > 1_000) return { ok: false, message: 'Keep the changes short: at most 3, one per line.' };
  const lines = input
    .split(/[\n;]+/)
    .map((l) => l.trim().replace(/\s+/g, ' ').replace(/[.]$/, ''))
    .filter((l) => l !== '');
  if (lines.length > WHAT_IF_LIMITS.changes) return { ok: false, message: `A what-if has at most ${WHAT_IF_LIMITS.changes} changes; this has ${lines.length}.` };
  const changes: ParsedChange[] = [];
  for (const line of lines) {
    const seq = (s: string | undefined) => (s === undefined ? null : Number(s));
    let m = NOT_BEFORE.exec(line);
    if (m) {
      changes.push({ kind: 'NOT_BEFORE', order: m[1].toUpperCase(), seq: seq(m[2]), date: m[3], time: m[4] });
      continue;
    }
    m = BEFORE.exec(line);
    if (m) {
      changes.push({ kind: 'BEFORE', order: m[1].toUpperCase(), seq: seq(m[2]), beforeOrder: m[3].toUpperCase(), beforeSeq: seq(m[4]) });
      continue;
    }
    m = MOVE.exec(line);
    if (m) {
      changes.push({ kind: 'MOVE', order: m[1].toUpperCase(), seq: seq(m[2]), machine: m[3].toUpperCase() });
      continue;
    }
    return {
      ok: false,
      message: `Qorren could not read "${line.slice(0, 120)}". Write each change as "move MO-1001 op 20 to ASM-02", "start MO-1001 op 20 not before 2026-12-09 06:00" or "run MO-1002 op 20 before MO-1001 op 20".`,
    };
  }
  return { ok: true, changes };
}

interface Operation {
  id: string;
  seq: number;
  label: string;
  workCenterId: string;
}

async function operationsOf(execute: Execute, plantId: string, order: string): Promise<Operation[] | null> {
  const [o] = await select<Row>(execute, 'SELECT production_order_id FROM core_production_order WHERE plant_id = ? AND order_number = ?', [plantId, order]);
  if (!o) return null;
  const rows = await select<Row>(
    execute,
    'SELECT op.order_operation_id, op.sequence_no, op.work_center_id, ro.operation_code, w.work_center_code FROM core_production_order_operation op ' +
      'LEFT JOIN core_routing_operation ro ON ro.routing_operation_id = op.routing_operation_id LEFT JOIN core_work_center w ON w.work_center_id = op.work_center_id ' +
      "WHERE op.production_order_id = ? AND op.status <> 'COMPLETED' ORDER BY op.sequence_no LIMIT 50",
    [text(o.production_order_id)],
  );
  return rows.map((r) => ({
    id: text(r.order_operation_id),
    seq: Number(r.sequence_no),
    label: `${order} op ${text(r.sequence_no)}${r.operation_code ? ` (${text(r.operation_code)} at ${text(r.work_center_code)})` : ''}`,
    workCenterId: text(r.work_center_id),
  }));
}

/** The one operation a change means, or why it can't be told. */
function pickOperation(ops: Operation[] | null, order: string, seq: number | null, workCenterId?: string): Operation | string {
  if (ops === null) return `There is no production order ${order} in this plant.`;
  if (ops.length === 0) return `${order} has no operations still to do.`;
  if (seq !== null) return ops.find((o) => o.seq === seq) ?? `${order} has no open operation ${seq}. Its open operations: ${ops.map((o) => o.label).join(', ')}.`;
  const candidates = workCenterId ? ops.filter((o) => o.workCenterId === workCenterId) : ops;
  if (candidates.length === 1) return candidates[0];
  return `Say which operation of ${order}, such as "${order} op ${ops[0].seq}". Its open operations: ${ops.map((o) => o.label).join(', ')}.`;
}

/** The parsed changes as createWhatIf's changes, on this plant's rows. */
export async function toWhatIfChanges(execute: Execute, plantId: string, timezone: string, parsed: ParsedChange[]): Promise<{ ok: true; changes: WhatIfChangeInput[] } | { ok: false; message: string }> {
  const changes: WhatIfChangeInput[] = [];
  for (const c of parsed) {
    const ops = await operationsOf(execute, plantId, c.order);
    if (c.kind === 'MOVE') {
      const [machine] = await select<Row>(execute, 'SELECT equipment_id, work_center_id FROM core_equipment WHERE plant_id = ? AND equipment_code = ?', [plantId, c.machine]);
      if (!machine) {
        const all = await select<Row>(execute, 'SELECT equipment_code, equipment_name FROM core_equipment WHERE plant_id = ? ORDER BY equipment_code LIMIT 20', [plantId]);
        return { ok: false, message: `There is no machine ${c.machine} in this plant. Its machines: ${all.map((e) => `${text(e.equipment_code)} (${text(e.equipment_name)})`).join(', ')}.` };
      }
      const op = pickOperation(ops, c.order, c.seq, text(machine.work_center_id));
      if (typeof op === 'string') return { ok: false, message: op };
      changes.push({ type: 'ASSIGN_EQUIPMENT', operationId: op.id, equipmentId: text(machine.equipment_id) });
    } else if (c.kind === 'NOT_BEFORE') {
      const op = pickOperation(ops, c.order, c.seq);
      if (typeof op === 'string') return { ok: false, message: op };
      const utc = plantTimeToUtc(c.date, c.time, timezone);
      if (!utc) return { ok: false, message: `${c.date} ${c.time} is not a real date and time.` };
      changes.push({ type: 'NOT_BEFORE', operationId: op.id, notBefore: utc });
    } else {
      const op = pickOperation(ops, c.order, c.seq);
      if (typeof op === 'string') return { ok: false, message: op };
      const before = pickOperation(await operationsOf(execute, plantId, c.beforeOrder), c.beforeOrder, c.beforeSeq);
      if (typeof before === 'string') return { ok: false, message: before };
      changes.push({ type: 'PLACE_BEFORE', operationId: op.id, beforeOperationId: before.id });
    }
  }
  return { ok: true, changes };
}

export async function testWhatIf(deps: AgentDeps, input: Inputs): Promise<Outcome> {
  const found = await disruptionOf(deps, input.disruption);
  if ('refused' in found) return found.refused;
  const { d } = found;
  const parsed = parseChanges(input.changes);
  const summaryBase = `disruption=${d.disruptionId}`;
  if (!parsed.ok) return rejected(parsed.message, summaryBase, d);
  const before = await getDisruption(deps.execute, d.disruptionId, deps.now());
  if (!before) return rejected('That disruption no longer exists.', summaryBase, d);
  const waiting = notComputed(before);
  if (waiting) return rejected(waiting, summaryBase, d);
  if (before.decided) return rejected('An option of this disruption is already approved, so it takes no more what-ifs. Use run-scenarios to start a new set of options.', summaryBase, d);
  const changes = await toWhatIfChanges(deps.execute, d.plantId, d.timezone, parsed.changes);
  const summaryInput = `${summaryBase} changes=${parsed.changes.map((c) => JSON.stringify(c)).join(' ')}`.slice(0, 1_000);
  if (!changes.ok) return rejected(changes.message, summaryInput, d);

  // Compute here only when nothing else is reading or changing the plant data.
  const inline = await deps.canComputeInline();
  let queued = null as ScenarioRunBody | null;
  const created = await createWhatIf(deps.execute, { disruptionId: d.disruptionId, changes: changes.changes }, deps.accountId, 'ROVO_AGENT', deps.now(), async (body) => {
    if (inline) queued = body;
    else await deps.push(body);
  });
  if (!created.ok) return rejected(created.message, summaryInput, d);
  const scenarioId = created.id;
  if (inline && queued) {
    try {
      await computeScenarios(deps.execute, queued, { now: deps.now, log: deps.log });
    } catch (error) {
      // The consumer computes it instead; the platform retries it there.
      deps.log(`Inline what-if failed, queued instead: ${error instanceof Error ? error.message : String(error)}`);
      await deps.push(queued);
    }
  }

  const after = await getDisruption(deps.execute, d.disruptionId, deps.now());
  const card = after?.scenarios.find((s) => s.scenarioId === scenarioId);
  if (!after || !card || card.state !== 'COMPUTED') {
    return ok(
      {
        summary: `The what-if is queued (${card?.name ?? 'new what-if'}). Its result is ready in about a minute; read it with get-scenario-comparison.`,
        items: [{ scenarioId, option: card?.name ?? null, changes: card?.changes ?? [] }],
        total: 1,
        figures: [],
        more: [pointer.comparison(d.disruptionId)],
      },
      d,
      summaryInput,
    );
  }
  const { kpiIds, runs } = await comparisonFigures(deps.execute, after);
  const recommendedId = after.recommendation?.scenarioId ?? null;
  const mine = optionItem(card, recommendedId, kpiIds.get(card.scenarioId), runs.get(card.scenarioId) ?? null, 5);
  const best = after.scenarios.find((s) => s.rank === 1 && s.scenarioId !== scenarioId);
  const other = best ? optionItem(best, recommendedId, kpiIds.get(best.scenarioId), runs.get(best.scenarioId) ?? null, 0) : null;
  const notApplied = card.violations.filter((v) => /could not be applied/.test(v.description)).length;
  const figures: Figure[] = [...mine.figures, ...(other?.figures ?? [])];
  const verdict = card.feasible
    ? `The validator finds ${card.name} feasible${card.rank ? `, ranked ${card.rank}` : ''}${card.scenarioId === recommendedId ? ' and now recommended' : ''}.`
    : `The validator finds ${card.name} infeasible: ${card.errorCount} error${card.errorCount === 1 ? '' : 's'}. Read topProblems before trying a revised change.`;
  return ok(
    {
      summary: `${verdict}${notApplied > 0 ? ` ${notApplied} of its changes could not be applied (see the warnings).` : ''} ${after.whatIfsUsed} of ${WHAT_IF_LIMITS.perDisruption} what-ifs used on this disruption.`,
      items: [mine.item, ...(other ? [{ ...other.item, note: 'The best option so far, for comparison' }] : [])],
      total: other ? 2 : 1,
      figures,
      more: [pointer.comparison(d.disruptionId)],
    },
    d,
    summaryInput,
  );
}
