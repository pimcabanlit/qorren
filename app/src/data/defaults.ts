// The end-of-job step for the structure rule "an operation with no machine listed": flag it, and list
// every active machine of its work center at standard speed. Runs after all of a job's files, so an
// operation-equipment file later in the same job is seen first. It is self-healing: it looks at every
// routing operation in core that has no machines, so a job that failed before this step is completed
// by the next one. Warnings go to the batch that last set the operation, and only when that batch is
// part of this job, so an operation that still can't be fixed is not reported again on every import.

import { chunkKeys, inList, insertRows, select, type Execute } from './db';
import { stableId } from './ids';
import { insertIssues } from './import-file';
import type { QualityIssue } from './issues';
import { DEFAULTED_PREFIX } from './transform';

/** Bounds one pass; a plant has far fewer routing operations. A larger backlog is finished by later jobs. */
const MAX_OPERATIONS_PER_PASS = 5000;

interface BareOperation {
  routing_operation_id: string;
  source_system: string;
  source_record_id: string;
  work_center_id: string;
  work_center_code: string;
  import_batch_id: string;
}

interface Machine {
  equipment_id: string;
  work_center_id: string;
  equipment_code: string;
}

/** Returns the number of warnings recorded, per batch. */
export async function defaultMachines(execute: Execute, jobBatchIds: ReadonlySet<string>, now: string): Promise<Map<string, number>> {
  const bare = await select<BareOperation>(
    execute,
    'SELECT ro.routing_operation_id, ro.source_system, ro.source_record_id, ro.work_center_id, wc.work_center_code, ro.import_batch_id ' +
      'FROM core_routing_operation ro ' +
      'JOIN core_work_center wc ON wc.work_center_id = ro.work_center_id ' +
      'LEFT JOIN core_operation_equipment oe ON oe.routing_operation_id = ro.routing_operation_id ' +
      'WHERE oe.operation_equipment_id IS NULL ' +
      `ORDER BY ro.routing_operation_id LIMIT ${MAX_OPERATIONS_PER_PASS}`,
  );
  const warnings = new Map<string, number>();
  if (bare.length === 0) return warnings;

  const machines = new Map<string, Machine[]>();
  for (const chunk of chunkKeys([...new Set(bare.map((o) => o.work_center_id))])) {
    const rows = await select<Machine>(
      execute,
      'SELECT equipment_id, work_center_id, equipment_code FROM core_equipment ' +
        `WHERE status = 'ACTIVE' AND work_center_id IN (${inList(chunk.length)}) ORDER BY work_center_id, equipment_code`,
      chunk,
    );
    for (const m of rows) machines.set(m.work_center_id, [...(machines.get(m.work_center_id) ?? []), m]);
  }

  const rows: unknown[][] = [];
  const issuesByBatch = new Map<string, QualityIssue[]>();
  for (const op of bare) {
    const list = machines.get(op.work_center_id) ?? [];
    for (const m of list) {
      rows.push([
        stableId('OPERATION_EQUIPMENT', op.routing_operation_id, m.equipment_id),
        op.routing_operation_id,
        m.equipment_id,
        0,
        '1.0000',
        op.source_system,
        `${DEFAULTED_PREFIX}${op.source_record_id}|${m.equipment_code}`.slice(0, 128),
        op.import_batch_id,
        now,
      ]);
    }
    if (!jobBatchIds.has(op.import_batch_id)) continue;
    const description =
      list.length > 0
        ? `Routing operation ${op.source_record_id} lists no machines, so Qorren lists every active machine of work center ${op.work_center_code} (${list.map((m) => m.equipment_code).join(', ')}) at standard speed. Import machines for operations to set them.`
        : `Routing operation ${op.source_record_id} lists no machines, and work center ${op.work_center_code} has no active machine, so the operation can't be scheduled until one is added.`;
    const issues = issuesByBatch.get(op.import_batch_id) ?? [];
    issues.push({ issueType: 'DEFAULTED', severity: 'WARNING', sourceRecordId: op.source_record_id, fieldName: 'equipment_id', description });
    issuesByBatch.set(op.import_batch_id, issues);
  }

  await insertRows(
    execute,
    'core_operation_equipment',
    ['operation_equipment_id', 'routing_operation_id', 'equipment_id', 'is_primary', 'efficiency_factor', 'source_system', 'source_record_id', 'import_batch_id', 'transformed_at'],
    rows,
    ['is_primary', 'efficiency_factor', 'source_system', 'source_record_id', 'import_batch_id', 'transformed_at'],
  );
  for (const [batchId, issues] of issuesByBatch) {
    await insertIssues(execute, batchId, 'raw_routing_operation', issues, now);
    warnings.set(batchId, issues.length);
  }
  return warnings;
}
