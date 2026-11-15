// Reads the plant overview for the global page: production orders, the latest import batches and their
// quality issues. Every list is bounded (one more row than shown, to tell whether it was cut), and
// every query has an ORDER BY, so the page shows the same thing for the same data.

import { inList, select, type Execute } from './db';
import type { DataJobStatus, OverviewBatch, OverviewIssue, OverviewOrder, PlantOverview } from '../shared/data';

export const OVERVIEW_LIMITS = { orders: 100, batches: 40, issues: 100 } as const;

const text = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));
/** Forge SQL returns DATETIME as `YYYY-MM-DD HH:MM:SS` text; a driver may return a Date. */
const time = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  if (v instanceof Date) return v.toISOString().slice(0, 19).replace('T', ' ');
  return String(v).slice(0, 19).replace('T', ' ');
};

export async function readPlantOverview(execute: Execute, job: DataJobStatus): Promise<PlantOverview> {
  const plants = await select<{ plant_name: string; timezone: string; plant_count: number | string }>(
    execute,
    'SELECT plant_name, timezone, (SELECT COUNT(*) FROM core_plant) AS plant_count FROM core_plant ORDER BY plant_name, plant_id LIMIT 1',
  );
  const [counts] = await select<Record<string, number | string>>(
    execute,
    'SELECT (SELECT COUNT(*) FROM core_production_order) AS orders, (SELECT COUNT(*) FROM core_item) AS items, ' +
      '(SELECT COUNT(*) FROM core_equipment) AS machines, (SELECT COUNT(*) FROM core_work_center) AS work_centers, ' +
      '(SELECT COUNT(*) FROM core_purchase_order_line) AS purchase_lines',
  );

  // The scheduling queue first: open orders by due date, then priority (1 first), then number.
  const orderRows = await select<Record<string, unknown>>(
    execute,
    'SELECT po.order_number, i.item_code, i.item_name, po.order_qty, po.remaining_qty, po.due_date, po.priority, po.status, ' +
      'parent.order_number AS parent_order_number ' +
      'FROM core_production_order po ' +
      'JOIN core_item i ON i.item_id = po.item_id ' +
      'LEFT JOIN core_production_order parent ON parent.production_order_id = po.parent_production_order_id ' +
      "ORDER BY CASE WHEN po.status IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END, po.due_date, po.priority, po.order_number " +
      `LIMIT ${OVERVIEW_LIMITS.orders + 1}`,
  );
  const orders: OverviewOrder[] = orderRows.slice(0, OVERVIEW_LIMITS.orders).map((r) => ({
    orderNumber: String(r.order_number),
    itemCode: String(r.item_code),
    itemName: String(r.item_name),
    orderQty: String(r.order_qty),
    remainingQty: String(r.remaining_qty),
    dueDate: time(r.due_date)!,
    priority: Number(r.priority),
    status: String(r.status),
    parentOrderNumber: text(r.parent_order_number),
  }));

  const batchRows = await select<Record<string, unknown>>(
    execute,
    'SELECT b.import_batch_id, b.entity_type, b.file_name, s.source_type, b.batch_status, b.records_received, b.records_accepted, ' +
      'b.records_rejected, b.started_at, b.completed_at ' +
      'FROM system_import_batch b LEFT JOIN system_data_source s ON s.data_source_id = b.data_source_id ' +
      `ORDER BY b.started_at DESC, b.import_batch_id LIMIT ${OVERVIEW_LIMITS.batches + 1}`,
  );
  const batches: OverviewBatch[] = batchRows.slice(0, OVERVIEW_LIMITS.batches).map((r) => ({
    batchId: String(r.import_batch_id),
    table: String(r.entity_type),
    fileName: text(r.file_name),
    sourceType: text(r.source_type),
    status: String(r.batch_status),
    received: Number(r.records_received),
    accepted: Number(r.records_accepted),
    rejected: Number(r.records_rejected),
    startedAt: time(r.started_at),
    completedAt: time(r.completed_at),
  }));

  // Issues of the batches shown, errors first, newest first.
  const batchIds = batches.map((b) => b.batchId);
  let issues: OverviewIssue[] = [];
  let issueCounts = { errors: 0, warnings: 0 };
  let issuesTruncated = false;
  if (batchIds.length > 0) {
    const fileOf = new Map(batches.map((b) => [b.batchId, b.fileName]));
    const issueRows = await select<Record<string, unknown>>(
      execute,
      'SELECT quality_issue_id, import_batch_id, entity_type, source_record_id, field_name, issue_type, severity, description, created_at ' +
        `FROM system_data_quality_issue WHERE import_batch_id IN (${inList(batchIds.length)}) ` +
        "ORDER BY CASE WHEN severity = 'ERROR' THEN 0 ELSE 1 END, created_at DESC, quality_issue_id " +
        `LIMIT ${OVERVIEW_LIMITS.issues + 1}`,
      batchIds,
    );
    issuesTruncated = issueRows.length > OVERVIEW_LIMITS.issues;
    issues = issueRows.slice(0, OVERVIEW_LIMITS.issues).map((r) => ({
      issueId: String(r.quality_issue_id),
      table: String(r.entity_type),
      fileName: fileOf.get(String(r.import_batch_id)),
      sourceRecordId: text(r.source_record_id),
      fieldName: text(r.field_name),
      issueType: String(r.issue_type),
      severity: r.severity === 'ERROR' ? 'ERROR' : 'WARNING',
      description: String(r.description),
      createdAt: time(r.created_at)!,
    }));
    const [c] = await select<{ errors: number | string | null; warnings: number | string | null }>(
      execute,
      "SELECT SUM(CASE WHEN severity = 'ERROR' THEN 1 ELSE 0 END) AS errors, SUM(CASE WHEN severity = 'WARNING' THEN 1 ELSE 0 END) AS warnings " +
        `FROM system_data_quality_issue WHERE import_batch_id IN (${inList(batchIds.length)})`,
      batchIds,
    );
    issueCounts = { errors: Number(c?.errors ?? 0), warnings: Number(c?.warnings ?? 0) };
  }

  const plant = plants[0];
  return {
    plant: plant ? { name: plant.plant_name, timezone: plant.timezone, plantCount: Number(plant.plant_count) } : undefined,
    counts: {
      orders: Number(counts?.orders ?? 0),
      items: Number(counts?.items ?? 0),
      machines: Number(counts?.machines ?? 0),
      workCenters: Number(counts?.work_centers ?? 0),
      purchaseLines: Number(counts?.purchase_lines ?? 0),
    },
    orders,
    batches,
    issues,
    issueCounts,
    truncated: {
      orders: orderRows.length > OVERVIEW_LIMITS.orders,
      batches: batchRows.length > OVERVIEW_LIMITS.batches,
      issues: issuesTruncated,
    },
    job,
  };
}
