// The row-level validation rules of docs/data-dictionary.md ("Validation rules"), one function per
// rule, so each has its own unit test. Each returns the issues it finds for one row; an ERROR rejects
// the row, a WARNING promotes it and flags it. The reference and structure rules need other rows and
// live in transform.ts.

import { fromSql } from './decimal';
import { quoteValue, rowError, rowWarning, type QualityIssue } from './issues';
import type { ParsedRow } from './parse-file';
import type { RawTableSpec } from './tables';
import { dateTimeMs } from './values';

const where = (row: ParsedRow) => ({ line: row.line, sourceRecordId: row.sourceRecordId });

/** Rule: status and type values are in their lists (and a plant's time zone is a real IANA zone). */
export function valuesInLists(spec: RawTableSpec, row: ParsedRow): QualityIssue[] {
  const issues: QualityIssue[] = [];
  for (const column of spec.columns) {
    const value = row.values[column.name];
    if (!column.values || value === null) continue;
    if (!column.values.includes(String(value))) {
      issues.push(
        rowError('INVALID_VALUE', where(row), column.name, `${column.name} ${quoteValue(value)} is not one of ${column.values.join(', ')}.`),
      );
    }
  }
  if (spec.table === 'raw_plant' && row.values.timezone !== null && !isTimeZone(String(row.values.timezone))) {
    issues.push(
      rowError('INVALID_VALUE', where(row), 'timezone', `timezone ${quoteValue(row.values.timezone)} is not an IANA time zone such as Asia/Manila or UTC.`),
    );
  }
  return issues;
}

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    // Intl throws a RangeError for an unknown zone; that is the answer, not a failure.
    return false;
  }
}

/** Quantity and cost columns: never negative. */
const QUANTITY_COLUMNS: Partial<Record<RawTableSpec['table'], readonly string[]>> = {
  raw_equipment: ['nominal_capacity'],
  raw_item: ['standard_cost', 'safety_stock_qty'],
  raw_bom_component: ['quantity_per'],
  raw_customer_order_line: ['order_qty'],
  raw_production_order: ['order_qty', 'completed_qty'],
  raw_inventory_snapshot: ['on_hand_qty', 'reserved_qty', 'blocked_qty'],
  raw_purchase_order_line: ['ordered_qty', 'received_qty'],
};

/** Duration columns (minutes, days): never negative. */
const DURATION_COLUMNS: Partial<Record<RawTableSpec['table'], readonly string[]>> = {
  raw_work_calendar: ['break_minutes', 'available_minutes'],
  raw_item: ['lead_time_days'],
  raw_routing_operation: ['setup_minutes', 'run_minutes_per_unit', 'queue_minutes', 'transfer_minutes'],
  raw_changeover_rule: ['changeover_minutes'],
};

function negative(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  return typeof value === 'number' ? value < 0 : fromSql(value) < 0n;
}

/** Rule: quantities are zero or more. */
export function quantitiesNotNegative(spec: RawTableSpec, row: ParsedRow): QualityIssue[] {
  return (QUANTITY_COLUMNS[spec.table] ?? [])
    .filter((name) => negative(row.values[name]))
    .map((name) => rowError('INVALID_VALUE', where(row), name, `${name} is ${row.values[name]}; a quantity can't be negative.`));
}

/** Rule: durations are zero or more. */
export function durationsNotNegative(spec: RawTableSpec, row: ParsedRow): QualityIssue[] {
  return (DURATION_COLUMNS[spec.table] ?? [])
    .filter((name) => negative(row.values[name]))
    .map((name) => rowError('INVALID_VALUE', where(row), name, `${name} is ${row.values[name]}; a duration can't be negative.`));
}

/** Rule: `scrap_factor` is a fraction from 0 to less than 1 (0.05 is 5%). */
export function scrapFactorInRange(row: ParsedRow): QualityIssue[] {
  const value = row.values.scrap_factor;
  if (value === null || value === undefined) return [];
  const scrap = fromSql(value);
  if (scrap >= 0n && scrap < 10_000n) return [];
  return [
    rowError('INVALID_VALUE', where(row), 'scrap_factor', `scrap_factor is ${value}; it must be a fraction from 0 to less than 1 (0.05 means 5%).`),
  ];
}

/** Rule: `efficiency_factor` is above 0 and at most 2 (1.0 is standard speed). */
export function efficiencyInRange(row: ParsedRow): QualityIssue[] {
  const value = row.values.efficiency_factor;
  if (value === null || value === undefined) return [];
  const efficiency = fromSql(value);
  if (efficiency > 0n && efficiency <= 20_000n) return [];
  return [
    rowError('INVALID_VALUE', where(row), 'efficiency_factor', `efficiency_factor is ${value}; it must be above 0 and at most 2 (1 is standard speed).`),
  ];
}

/** Rule: priority is 1 or more (1 is the highest). */
export function priorityAtLeastOne(row: ParsedRow): QualityIssue[] {
  const value = row.values.priority;
  if (typeof value !== 'number' || value >= 1) return [];
  return [rowError('INVALID_VALUE', where(row), 'priority', `priority is ${value}; it must be 1 or more (1 is the highest).`)];
}

/** Rule: a shift ends after it starts. */
export function shiftEndsAfterStart(row: ParsedRow): QualityIssue[] {
  const start = row.values.shift_start;
  const end = row.values.shift_end;
  if (typeof start !== 'string' || typeof end !== 'string') return [];
  if (dateTimeMs(end) > dateTimeMs(start)) return [];
  return [rowError('INVALID_VALUE', where(row), 'shift_end', `shift_end ${end} is not after shift_start ${start}.`)];
}

/** Rule: a shift's available minutes are at most its length minus its breaks. */
export function availableMinutesFitShift(row: ParsedRow): QualityIssue[] {
  const { shift_start: start, shift_end: end, break_minutes: breaks, available_minutes: available } = row.values;
  if (typeof start !== 'string' || typeof end !== 'string' || typeof breaks !== 'number' || typeof available !== 'number') {
    return [];
  }
  const length = (dateTimeMs(end) - dateTimeMs(start)) / 60_000;
  if (length <= 0 || available <= length - breaks) return [];
  return [
    rowError(
      'INVALID_VALUE',
      where(row),
      'available_minutes',
      `available_minutes is ${available}, more than the shift's ${length} minutes minus ${breaks} minutes of breaks.`,
    ),
  ];
}

/** Rule: a downtime's end, when set, is after its start. */
export function downtimeEndsAfterStart(row: ParsedRow): QualityIssue[] {
  const start = row.values.start_time;
  const end = row.values.end_time;
  if (typeof start !== 'string' || typeof end !== 'string') return [];
  if (dateTimeMs(end) > dateTimeMs(start)) return [];
  return [rowError('INVALID_VALUE', where(row), 'end_time', `end_time ${end} is not after start_time ${start}.`)];
}

/** Rule: a BOM or routing version's `effective_to`, when set, is after its `effective_from`. */
export function validityEndsAfterStart(row: ParsedRow): QualityIssue[] {
  const from = row.values.effective_from;
  const to = row.values.effective_to;
  if (typeof from !== 'string' || typeof to !== 'string' || to > from) return [];
  return [rowError('INVALID_VALUE', where(row), 'effective_to', `effective_to ${to} is not after effective_from ${from}.`)];
}

/** Rule (flag): available stock below zero, because reserved plus blocked is more than on hand. */
export function availableNotNegative(row: ParsedRow, availableQty: bigint): QualityIssue[] {
  if (availableQty >= 0n) return [];
  return [
    rowWarning(
      'INVALID_VALUE',
      where(row),
      'reserved_qty',
      `reserved (${row.values.reserved_qty}) plus blocked (${row.values.blocked_qty}) is more than on hand (${row.values.on_hand_qty}), so available stock is below zero. Promoted as it is.`,
    ),
  ];
}

/** Every row rule that applies to a table, in a fixed order. */
export function rowRules(spec: RawTableSpec, row: ParsedRow): QualityIssue[] {
  const issues = [...valuesInLists(spec, row), ...quantitiesNotNegative(spec, row), ...durationsNotNegative(spec, row)];
  switch (spec.table) {
    case 'raw_bom_component':
      issues.push(...scrapFactorInRange(row));
      break;
    case 'raw_operation_equipment':
      issues.push(...efficiencyInRange(row));
      break;
    case 'raw_customer_order_line':
    case 'raw_production_order':
      issues.push(...priorityAtLeastOne(row));
      break;
    case 'raw_work_calendar':
      issues.push(...shiftEndsAfterStart(row), ...availableMinutesFitShift(row));
      break;
    case 'raw_equipment_downtime':
      issues.push(...downtimeEndsAfterStart(row));
      break;
    case 'raw_bom_header':
    case 'raw_routing_header':
      issues.push(...validityEndsAfterStart(row));
      break;
    default:
      break;
  }
  return issues;
}
