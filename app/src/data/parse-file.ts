// Reads one CSV file for one raw table into the rows that can be stored in that table, and the
// issues found on the way. Pure: no Forge or SQL, so every rule here is unit tested.
//
// What is checked here, before anything is written:
// - the header names every required column (and `source_record_id` when the table needs it);
// - every required value is present, and every value fits its column's type and length;
// - a record's `source_record_id` appears only once in the file (raw keeps one row per record per
//   batch, so a later copy can't be stored; it is reported and dropped).
// Rows that fail are rejected and not stored: the typed raw columns could not hold them. Everything
// about meaning (lists, ranges, references) is checked later by raw-to-core, on stored rows.

import { CsvSyntaxError, parseCsv } from './csv';
import { quoteValue, rowError, type QualityIssue } from './issues';
import { OPTIONAL_STANDARD_COLUMNS, type ColumnSpec, type RawTableSpec } from './tables';
import { keyText, parseCell, type CellValue } from './values';

export interface ParsedRow {
  /** Line in the file where the record starts. */
  line: number;
  sourceRecordId: string;
  sourceUpdatedAt: string | null;
  /** Typed values of the table's own columns; null where the file left a value empty. */
  values: Record<string, CellValue>;
  /** The record as received, header name to text, including columns Qorren does not map. */
  payload: Record<string, string>;
}

export interface ParsedFile {
  /** Set when the whole file is unusable (no header, a required column missing, bad CSV). */
  fileError?: string;
  /** Data records in the file, whether or not they could be stored. */
  received: number;
  /** Rows to write to the raw table. */
  rows: ParsedRow[];
  /** Rows rejected here, by line. */
  rejectedLines: number[];
  /** Later copies of a source_record_id, dropped here; raw-to-core may need them (routing structure). */
  duplicates: ParsedRow[];
  issues: QualityIssue[];
}

const MAX_PAYLOAD_BYTES = 65_535;
/** raw source_record_id is VARCHAR(128). */
const MAX_SOURCE_ID_CHARS = 128;

function emptyResult(fileError: string, received = 0): ParsedFile {
  return { fileError, received, rows: [], rejectedLines: [], duplicates: [], issues: [] };
}

export function parseFile(spec: RawTableSpec, text: string): ParsedFile {
  let records;
  try {
    records = parseCsv(text);
  } catch (error) {
    if (error instanceof CsvSyntaxError) return emptyResult(`The file is not valid CSV: ${error.message}.`);
    throw error;
  }
  if (records.length === 0) return emptyResult('The file is empty. It needs a header row naming the columns.');

  const [headerRecord, ...dataRecords] = records;
  const header = headerRecord.values.map((name) => name.trim().toLowerCase());
  const seenHeader = new Set<string>();
  for (const name of header) {
    if (name === '') return emptyResult('The header row has an empty column name.', dataRecords.length);
    if (seenHeader.has(name)) return emptyResult(`The header names column "${name}" twice.`, dataRecords.length);
    seenHeader.add(name);
  }
  const missing = spec.columns.filter((c) => c.required && !seenHeader.has(c.name)).map((c) => c.name);
  if (spec.naturalKey === null && !seenHeader.has('source_record_id')) missing.unshift('source_record_id');
  if (missing.length > 0) {
    return emptyResult(
      `The header has no column ${missing.map((m) => `"${m}"`).join(', ')}. ` +
        `This file needs: ${requiredHeader(spec).join(', ')}.`,
      dataRecords.length,
    );
  }

  const known = new Map<string, ColumnSpec>();
  for (const c of [...spec.columns, ...OPTIONAL_STANDARD_COLUMNS]) known.set(c.name, c);

  const result: ParsedFile = { received: dataRecords.length, rows: [], rejectedLines: [], duplicates: [], issues: [] };
  const firstLineOf = new Map<string, number>();

  for (const record of dataRecords) {
    const rowIssues: QualityIssue[] = [];
    const payload: Record<string, string> = {};
    header.forEach((name, i) => {
      payload[name] = record.values[i] ?? '';
    });
    const providedId = payload.source_record_id || undefined;
    const where = { line: record.line, sourceRecordId: providedId };

    if (record.values.length !== header.length) {
      result.issues.push(
        rowError(
          'INVALID_VALUE',
          where,
          undefined,
          `has ${record.values.length} values, but the header has ${header.length} columns.`,
        ),
      );
      result.rejectedLines.push(record.line);
      continue;
    }

    const typed: Record<string, CellValue> = {};
    for (const column of [...spec.columns, ...OPTIONAL_STANDARD_COLUMNS]) {
      const text = seenHeader.has(column.name) ? payload[column.name] : undefined;
      const parsed = parseCell(text, column);
      if (!parsed.ok) {
        rowIssues.push(rowError('INVALID_VALUE', where, column.name, `${column.name} ${parsed.reason}: ${quoteValue(text)}.`));
        continue;
      }
      if (parsed.value === null && column.required) {
        rowIssues.push(rowError('MISSING_VALUE', where, column.name, `${column.name} is required but empty.`));
        continue;
      }
      typed[column.name] = parsed.value;
    }

    let sourceRecordId = providedId;
    if (!sourceRecordId && rowIssues.length === 0) {
      if (spec.naturalKey === null) {
        rowIssues.push(rowError('MISSING_VALUE', where, 'source_record_id', 'source_record_id is required but empty.'));
      } else {
        sourceRecordId = spec.naturalKey.map((k) => keyText(typed[k])).join('|');
        if ([...sourceRecordId].length > MAX_SOURCE_ID_CHARS) {
          rowIssues.push(
            rowError(
              'INVALID_VALUE',
              where,
              'source_record_id',
              `the record's key (${spec.naturalKey.join(' | ')}) is longer than ${MAX_SOURCE_ID_CHARS} characters; add a shorter source_record_id column.`,
            ),
          );
          sourceRecordId = undefined;
        }
      }
    }
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
      rowIssues.push(rowError('INVALID_VALUE', where, undefined, 'the row is longer than 64 KB.'));
    }

    if (rowIssues.length > 0 || !sourceRecordId) {
      result.issues.push(...rowIssues);
      result.rejectedLines.push(record.line);
      continue;
    }

    const values: Record<string, CellValue> = {};
    for (const column of spec.columns) values[column.name] = typed[column.name] ?? null;
    const row: ParsedRow = {
      line: record.line,
      sourceRecordId,
      sourceUpdatedAt: (typed.source_updated_at as string | null) ?? null,
      values,
      payload,
    };

    const first = firstLineOf.get(sourceRecordId);
    if (first !== undefined) {
      result.issues.push(
        rowError(
          'DUPLICATE',
          { line: record.line, sourceRecordId },
          'source_record_id',
          `the same record already appears on line ${first}; only the first is kept.`,
        ),
      );
      result.rejectedLines.push(record.line);
      result.duplicates.push(row);
      continue;
    }
    firstLineOf.set(sourceRecordId, record.line);
    result.rows.push(row);
  }
  return result;
}

/** The columns a file for this table must have, in order, for help text and error messages. */
export function requiredHeader(spec: RawTableSpec): string[] {
  const names = spec.columns.filter((c) => c.required).map((c) => c.name);
  return spec.naturalKey === null ? ['source_record_id', ...names] : names;
}
