// Imports one CSV file into one raw table, then promotes its valid rows to core. Forge SQL has no
// transactions, so every step is safe on its own and the batch is marked COMPLETED last:
//
// 1. An identical file (same table, same SHA-256) is skipped once a COMPLETED import of it rejected no
//    rows. While every import of it rejected rows, the file is imported again as a new batch: the rows
//    may have failed only because a file they refer to was missing then. A batch for the same file left
//    PROCESSING by a failed attempt is marked FAILED first, so the retry starts clean.
// 2. The file is parsed. A file that can't be read at all gets a FAILED batch and one issue.
// 3. The batch is inserted as PROCESSING, then the stored rows are inserted into the raw table.
// 4. raw-to-core runs the validation rules (transform.ts) and plans the core rows.
// 5. Core rows are upserted by their unique key, then the source-ID mappings, then the issues.
// 6. The batch gets its counts and COMPLETED.
//
// If a step fails the batch stays PROCESSING and is never read as complete: raw-to-core only reads
// headers from COMPLETED batches, and the overview shows the batch as not finished. Core rows written
// before the failure carry deterministic IDs (ids.ts), so the retry upserts the same rows.

import { insertRows, inList, select, chunkKeys, type Execute } from './db';
import { newId, sha256Hex, stableId } from './ids';
import type { QualityIssue } from './issues';
import { parseFile, type ParsedFile, type ParsedRow } from './parse-file';
import { SqlCoreReader } from './reader';
import { rawTableSpec, type RawTableSpec } from './tables';
import { DEFAULTED_PREFIX, transformBatch, type TransformResult } from './transform';
import { sqlDateTime, type CellValue } from './values';
import type { FileImportResult, RawTableName } from '../shared/data';

export type SourceSystem = 'SAMPLE' | 'CSV';

export interface ImportFileRequest {
  table: RawTableName;
  fileName: string;
  text: string;
  sourceSystem: SourceSystem;
  /** Atlassian account ID of whoever asked for the import, when known. */
  startedBy: string | null;
}

/** Where a batch's rows came from: one row per source type. */
const SOURCE_NAMES: Record<SourceSystem, string> = {
  SAMPLE: 'Sample plant (bundled with Qorren)',
  CSV: 'CSV upload (admin page)',
};

const RAW_STANDARD_COLUMNS = [
  'raw_row_id',
  'import_batch_id',
  'source_system',
  'source_record_id',
  'source_updated_at',
  'ingested_at',
  'row_payload',
] as const;

/** Forge SQL takes 1 and 0 for BOOLEAN columns. */
function sqlValue(value: CellValue): CellValue {
  return typeof value === 'boolean' ? (value ? 1 : 0) : value;
}

/** The data source row for a source type, created on first use. Its ID is derived, so a retry finds it. */
export async function ensureDataSource(execute: Execute, sourceSystem: SourceSystem, now: string): Promise<string> {
  const id = stableId('DATA_SOURCE', sourceSystem);
  await execute(
    'INSERT INTO system_data_source (data_source_id, source_name, source_type, connection_status, created_at) ' +
      "VALUES (?, ?, ?, 'ACTIVE', ?) ON DUPLICATE KEY UPDATE source_name = VALUES(source_name)",
    [id, SOURCE_NAMES[sourceSystem], sourceSystem, now],
  );
  return id;
}

interface PriorBatch {
  import_batch_id: string;
  batch_status: string;
  completed_at: string | null;
  records_rejected: number | string;
}

async function insertBatch(
  execute: Execute,
  batch: { id: string; dataSourceId: string; request: ImportFileRequest; hash: string; status: string; now: string },
): Promise<void> {
  await execute(
    'INSERT INTO system_import_batch (import_batch_id, data_source_id, file_name, file_object_key, content_hash, entity_type, ' +
      'records_received, records_accepted, records_rejected, batch_status, started_at, completed_at, started_by) ' +
      'VALUES (?, ?, ?, NULL, ?, ?, 0, 0, 0, ?, ?, NULL, ?)',
    [
      batch.id,
      batch.dataSourceId,
      batch.request.fileName.slice(0, 255),
      batch.hash,
      batch.request.table,
      batch.status,
      batch.now,
      batch.request.startedBy,
    ],
  );
}

async function finishBatch(
  execute: Execute,
  batchId: string,
  status: 'COMPLETED' | 'FAILED',
  counts: { received: number; accepted: number; rejected: number },
  now: string,
): Promise<void> {
  await execute(
    'UPDATE system_import_batch SET records_received = ?, records_accepted = ?, records_rejected = ?, batch_status = ?, completed_at = ? ' +
      'WHERE import_batch_id = ?',
    [counts.received, counts.accepted, counts.rejected, status, now, batchId],
  );
}

export async function insertIssues(
  execute: Execute,
  batchId: string,
  table: string,
  issues: QualityIssue[],
  now: string,
): Promise<void> {
  await insertRows(
    execute,
    'system_data_quality_issue',
    ['quality_issue_id', 'import_batch_id', 'entity_type', 'source_record_id', 'field_name', 'issue_type', 'severity', 'description', 'created_at'],
    issues.map((i) => [newId(), batchId, table, i.sourceRecordId?.slice(0, 128) ?? null, i.fieldName ?? null, i.issueType, i.severity, i.description, now]),
  );
}

function rawRow(spec: RawTableSpec, batchId: string, sourceSystem: string, row: ParsedRow, now: string): CellValue[] {
  return [
    newId(),
    batchId,
    sourceSystem,
    row.sourceRecordId,
    row.sourceUpdatedAt,
    now,
    JSON.stringify(row.payload),
    ...spec.columns.map((c) => sqlValue(row.values[c.name])),
  ];
}

async function writeCore(execute: Execute, result: TransformResult): Promise<void> {
  // An operation-equipment file replaces the machines Qorren listed for its operations by default.
  for (const chunk of chunkKeys(result.clearDefaultedMachines)) {
    await execute(
      `DELETE FROM core_operation_equipment WHERE source_record_id LIKE ? AND routing_operation_id IN (${inList(chunk.length)})`,
      [`${DEFAULTED_PREFIX}%`, ...chunk],
    );
  }
  for (const write of result.core) {
    await insertRows(execute, write.table, write.columns, write.rows.map((r) => r.map(sqlValue)), write.upsert);
  }
}

export async function writeMappings(
  execute: Execute,
  sourceSystem: string,
  mappings: TransformResult['mappings'],
  now: string,
): Promise<void> {
  await insertRows(
    execute,
    'system_integration_mapping',
    ['mapping_id', 'entity_type', 'internal_id', 'target_system', 'source_system', 'external_id', 'external_version', 'created_at'],
    mappings.map((m) => [stableId('MAPPING', m.entity, 'SOURCE', sourceSystem, m.externalId), m.entity, m.internalId, 'SOURCE', sourceSystem, m.externalId, null, now]),
    ['internal_id'],
  );
}

/** Imports one file. `clock` gives the time; injected so tests can fix the import date. */
export async function importFile(execute: Execute, request: ImportFileRequest, clock: () => Date = () => new Date()): Promise<FileImportResult> {
  const spec = rawTableSpec(request.table);
  const hash = sha256Hex(request.text);
  const started = clock();
  const now = sqlDateTime(started.getTime());
  const base = { table: request.table, fileName: request.fileName };

  const prior = await select<PriorBatch>(
    execute,
    'SELECT import_batch_id, batch_status, completed_at, records_rejected FROM system_import_batch WHERE entity_type = ? AND content_hash = ? ' +
      'ORDER BY completed_at DESC, import_batch_id LIMIT 50',
    [request.table, hash],
  );
  const done = prior.find((b) => b.batch_status === 'COMPLETED' && Number(b.records_rejected) === 0);
  // Every earlier import of this file rejected rows: import it again, and say so.
  const earlier = prior.find((b) => b.batch_status === 'COMPLETED');
  if (done) {
    return {
      ...base,
      outcome: 'SKIPPED',
      batchId: done.import_batch_id,
      received: 0,
      accepted: 0,
      rejected: 0,
      warnings: 0,
      message: `This exact file was already imported${done.completed_at ? ` on ${String(done.completed_at).slice(0, 16)} UTC` : ''} with no rejected rows, so it was skipped. Change the file to import it again.`,
    };
  }
  // Only one data job runs at a time (the queue's concurrency key), so a PROCESSING batch for this
  // file is left over from an attempt that failed part way.
  for (const stale of prior.filter((b) => b.batch_status === 'PROCESSING' || b.batch_status === 'PENDING')) {
    await execute("UPDATE system_import_batch SET batch_status = 'FAILED', completed_at = ? WHERE import_batch_id = ? AND batch_status IN ('PENDING', 'PROCESSING')", [
      now,
      stale.import_batch_id,
    ]);
  }

  const dataSourceId = await ensureDataSource(execute, request.sourceSystem, now);
  const batchId = newId();
  const parsed = parseFile(spec, request.text);

  if (parsed.fileError) {
    await insertBatch(execute, { id: batchId, dataSourceId, request, hash, status: 'PROCESSING', now });
    await insertIssues(execute, batchId, request.table, [{ issueType: 'INVALID_VALUE', severity: 'ERROR', description: parsed.fileError }], now);
    await finishBatch(execute, batchId, 'FAILED', { received: parsed.received, accepted: 0, rejected: parsed.received }, now);
    return { ...base, outcome: 'FAILED', batchId, received: parsed.received, accepted: 0, rejected: parsed.received, warnings: 0, message: parsed.fileError };
  }

  await insertBatch(execute, { id: batchId, dataSourceId, request, hash, status: 'PROCESSING', now });
  try {
    const result = await loadBatch(execute, request, spec, parsed, batchId, now, clock);
    if (!earlier) return result;
    const rows = (n: number) => `${n} ${n === 1 ? 'row' : 'rows'}`;
    return {
      ...result,
      message: `Imported again: an earlier import of this file rejected ${rows(Number(earlier.records_rejected))}, and this one rejected ${rows(result.rejected)}.`,
    };
  } catch (error) {
    // Best effort: if the database itself is failing this fails too, and the next import of the same
    // file marks the batch FAILED instead (step 1).
    await finishBatch(execute, batchId, 'FAILED', { received: parsed.received, accepted: 0, rejected: 0 }, sqlDateTime(clock().getTime())).catch(
      () => undefined,
    );
    throw error;
  }
}

async function loadBatch(
  execute: Execute,
  request: ImportFileRequest,
  spec: RawTableSpec,
  parsed: ParsedFile,
  batchId: string,
  now: string,
  clock: () => Date,
): Promise<FileImportResult> {
  const base = { table: request.table, fileName: request.fileName };
  await insertRows(
    execute,
    spec.table,
    [...RAW_STANDARD_COLUMNS, ...spec.columns.map((c) => c.name)],
    parsed.rows.map((row) => rawRow(spec, batchId, request.sourceSystem, row, now)),
  );

  const result = await transformBatch(
    {
      spec,
      sourceSystem: request.sourceSystem,
      batchId,
      rows: parsed.rows,
      duplicates: parsed.duplicates,
      asOfDate: now.slice(0, 10),
      transformedAt: now,
    },
    new SqlCoreReader(execute, request.sourceSystem),
  );
  await writeCore(execute, result);
  await writeMappings(execute, request.sourceSystem, result.mappings, now);

  const issues = [...parsed.issues, ...result.issues];
  await insertIssues(execute, batchId, request.table, issues, now);

  // rejectedLines already counts the dropped duplicates.
  const rejected = parsed.rejectedLines.length + parsed.rows.filter((r) => result.rejected.has(r.sourceRecordId)).length;
  const counts = { received: parsed.received, accepted: parsed.received - rejected, rejected };
  await finishBatch(execute, batchId, 'COMPLETED', counts, sqlDateTime(clock().getTime()));
  return { ...base, outcome: 'IMPORTED', batchId, ...counts, warnings: issues.filter((i) => i.severity === 'WARNING').length };
}
