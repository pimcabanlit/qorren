// The CSV format of every raw table: one file per table, a header row naming the columns, then one
// record per row. The columns, types and lists follow docs/data-dictionary.md exactly, and
// test/data-tables.test.ts checks them against it.
//
// Besides the table's own columns a file may have `source_record_id` (the source's own ID for the
// record) and `source_updated_at`. Without `source_record_id`, the importer joins the table's
// natural key columns with `|`. Four tables have no natural key made of their own columns, so their
// files must have `source_record_id`. Any other column is kept in `row_payload` and not mapped.

import type { RawTableName } from '../shared/data';

export type ColumnType =
  | { kind: 'text'; max: number }
  | { kind: 'char'; length: number }
  | { kind: 'int' }
  | { kind: 'decimal'; precision: number; scale: number }
  | { kind: 'date' }
  | { kind: 'datetime' }
  | { kind: 'bool' };

export interface ColumnSpec {
  name: string;
  /** The SQL type as the data dictionary writes it, such as `VARCHAR(64)` or `DECIMAL(18,4)`. */
  sql: string;
  type: ColumnType;
  required: boolean;
  /** For status and type columns: the values the data dictionary lists. Checked by raw-to-core. */
  values?: readonly string[];
}

export interface RawTableSpec {
  table: RawTableName;
  /** Columns after the standard raw columns, in data dictionary order. */
  columns: readonly ColumnSpec[];
  /** Columns joined with `|` when a file has no `source_record_id`; null when it must have one. */
  naturalKey: readonly string[] | null;
}

function typeOf(sql: string): ColumnType {
  let m: RegExpExecArray | null;
  if ((m = /^VARCHAR\((\d+)\)$/.exec(sql))) return { kind: 'text', max: Number(m[1]) };
  if ((m = /^CHAR\((\d+)\)$/.exec(sql))) return { kind: 'char', length: Number(m[1]) };
  if ((m = /^DECIMAL\((\d+),(\d+)\)$/.exec(sql))) return { kind: 'decimal', precision: Number(m[1]), scale: Number(m[2]) };
  if (sql === 'TEXT') return { kind: 'text', max: 65_535 };
  if (sql === 'INT') return { kind: 'int' };
  if (sql === 'DATE') return { kind: 'date' };
  if (sql === 'DATETIME') return { kind: 'datetime' };
  if (sql === 'BOOLEAN') return { kind: 'bool' };
  throw new Error(`Unknown SQL type ${sql}`);
}

/** `col('name', 'VARCHAR(64)', true)`: a column, required when the dictionary says "Null? No". */
function col(name: string, sql: string, required: boolean, values?: readonly string[]): ColumnSpec {
  return { name, sql, type: typeOf(sql), required, values };
}

export const ACTIVE_STATUS = ['ACTIVE', 'INACTIVE'] as const;
export const VERSION_STATUS = ['DRAFT', 'ACTIVE', 'OBSOLETE'] as const;
export const ITEM_TYPES = ['FINISHED_GOOD', 'SUBASSEMBLY', 'RAW_MATERIAL', 'PURCHASED_COMPONENT', 'CONSUMABLE'] as const;
export const CUSTOMER_LINE_STATUS = ['OPEN', 'SHIPPED', 'CANCELLED'] as const;
export const ORDER_STATUS = ['RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export const OPERATION_STATUS = ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'COMPLETED'] as const;
export const PURCHASE_LINE_STATUS = ['OPEN', 'PARTIALLY_RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export const DOWNTIME_STATUS = ['OPEN', 'RESOLVED'] as const;

/**
 * Every raw table, in the order a full load imports them: each table only refers to tables before
 * it, so a reference can always be checked against rows already promoted to core.
 */
export const RAW_TABLES: readonly RawTableSpec[] = [
  {
    table: 'raw_plant',
    naturalKey: null,
    columns: [
      col('plant_name', 'VARCHAR(150)', true),
      col('timezone', 'VARCHAR(64)', true),
      col('country_code', 'CHAR(2)', false),
      col('status', 'VARCHAR(32)', true, ACTIVE_STATUS),
    ],
  },
  {
    table: 'raw_production_line',
    naturalKey: ['plant_id', 'line_code'],
    columns: [
      col('plant_id', 'VARCHAR(128)', true),
      col('line_code', 'VARCHAR(64)', true),
      col('line_name', 'VARCHAR(150)', true),
      col('description', 'TEXT', false),
      col('status', 'VARCHAR(32)', true, ACTIVE_STATUS),
    ],
  },
  {
    table: 'raw_work_center',
    naturalKey: ['line_id', 'work_center_code'],
    columns: [
      col('line_id', 'VARCHAR(128)', true),
      col('work_center_code', 'VARCHAR(64)', true),
      col('work_center_name', 'VARCHAR(150)', true),
      col('capacity_uom', 'VARCHAR(32)', true),
      col('status', 'VARCHAR(32)', true, ACTIVE_STATUS),
    ],
  },
  {
    table: 'raw_equipment',
    naturalKey: ['equipment_code'],
    columns: [
      col('work_center_id', 'VARCHAR(128)', true),
      col('equipment_code', 'VARCHAR(64)', true),
      col('equipment_name', 'VARCHAR(150)', true),
      col('equipment_type', 'VARCHAR(64)', false),
      col('nominal_capacity', 'DECIMAL(18,4)', false),
      col('capacity_uom', 'VARCHAR(32)', false),
      col('status', 'VARCHAR(32)', true, ACTIVE_STATUS),
    ],
  },
  {
    table: 'raw_work_calendar',
    naturalKey: ['plant_id', 'work_date', 'shift_code'],
    columns: [
      col('plant_id', 'VARCHAR(128)', true),
      col('work_date', 'DATE', true),
      col('shift_code', 'VARCHAR(32)', true),
      col('shift_start', 'DATETIME', true),
      col('shift_end', 'DATETIME', true),
      col('break_minutes', 'INT', true),
      col('available_minutes', 'INT', true),
      col('is_working_day', 'BOOLEAN', true),
    ],
  },
  {
    table: 'raw_item',
    naturalKey: ['item_code'],
    columns: [
      col('item_code', 'VARCHAR(64)', true),
      col('item_name', 'VARCHAR(150)', true),
      col('item_type', 'VARCHAR(32)', true, ITEM_TYPES),
      col('item_category', 'VARCHAR(64)', false),
      col('base_uom', 'VARCHAR(16)', true),
      col('lead_time_days', 'INT', false),
      col('standard_cost', 'DECIMAL(18,4)', false),
      col('safety_stock_qty', 'DECIMAL(18,4)', false),
      col('status', 'VARCHAR(32)', true, ACTIVE_STATUS),
    ],
  },
  {
    table: 'raw_bom_header',
    naturalKey: ['parent_item_id', 'version'],
    columns: [
      col('parent_item_id', 'VARCHAR(128)', true),
      col('version', 'VARCHAR(32)', true),
      col('effective_from', 'DATE', true),
      col('effective_to', 'DATE', false),
      col('status', 'VARCHAR(32)', true, VERSION_STATUS),
    ],
  },
  {
    table: 'raw_bom_component',
    naturalKey: ['bom_id', 'sequence_no'],
    columns: [
      col('bom_id', 'VARCHAR(128)', true),
      col('component_item_id', 'VARCHAR(128)', true),
      col('quantity_per', 'DECIMAL(18,4)', true),
      col('uom', 'VARCHAR(16)', true),
      col('scrap_factor', 'DECIMAL(9,4)', true),
      col('sequence_no', 'INT', true),
    ],
  },
  {
    table: 'raw_routing_header',
    naturalKey: ['item_id', 'version'],
    columns: [
      col('item_id', 'VARCHAR(128)', true),
      col('version', 'VARCHAR(32)', true),
      col('effective_from', 'DATE', true),
      col('effective_to', 'DATE', false),
      col('status', 'VARCHAR(32)', true, VERSION_STATUS),
    ],
  },
  {
    table: 'raw_routing_operation',
    naturalKey: ['routing_id', 'sequence_no'],
    columns: [
      col('routing_id', 'VARCHAR(128)', true),
      col('operation_code', 'VARCHAR(64)', true),
      col('operation_name', 'VARCHAR(150)', true),
      col('sequence_no', 'INT', true),
      col('work_center_id', 'VARCHAR(128)', true),
      col('setup_minutes', 'INT', true),
      col('run_minutes_per_unit', 'DECIMAL(12,4)', true),
      col('queue_minutes', 'INT', true),
      col('transfer_minutes', 'INT', true),
    ],
  },
  {
    table: 'raw_operation_equipment',
    naturalKey: ['routing_operation_id', 'equipment_id'],
    columns: [
      col('routing_operation_id', 'VARCHAR(128)', true),
      col('equipment_id', 'VARCHAR(128)', true),
      col('is_primary', 'BOOLEAN', true),
      col('efficiency_factor', 'DECIMAL(9,4)', true),
    ],
  },
  {
    table: 'raw_changeover_rule',
    naturalKey: ['work_center_id', 'from_item_category', 'to_item_category'],
    columns: [
      col('work_center_id', 'VARCHAR(128)', true),
      col('from_item_category', 'VARCHAR(64)', true),
      col('to_item_category', 'VARCHAR(64)', true),
      col('changeover_minutes', 'INT', true),
    ],
  },
  {
    table: 'raw_customer_order_line',
    naturalKey: null,
    columns: [
      col('plant_id', 'VARCHAR(128)', true),
      col('customer_order_id', 'VARCHAR(128)', true),
      col('customer_id', 'VARCHAR(128)', false),
      col('item_id', 'VARCHAR(128)', true),
      col('order_qty', 'DECIMAL(18,4)', true),
      col('uom', 'VARCHAR(16)', true),
      col('order_date', 'DATE', true),
      col('requested_delivery_date', 'DATE', true),
      col('promised_date', 'DATE', false),
      col('priority', 'INT', true),
      col('status', 'VARCHAR(32)', true, CUSTOMER_LINE_STATUS),
    ],
  },
  {
    table: 'raw_production_order',
    naturalKey: ['order_number'],
    columns: [
      col('plant_id', 'VARCHAR(128)', true),
      col('order_number', 'VARCHAR(64)', true),
      col('item_id', 'VARCHAR(128)', true),
      col('order_qty', 'DECIMAL(18,4)', true),
      col('completed_qty', 'DECIMAL(18,4)', true),
      col('planned_start', 'DATETIME', false),
      col('planned_end', 'DATETIME', false),
      col('due_date', 'DATETIME', true),
      col('priority', 'INT', true),
      col('status', 'VARCHAR(32)', true, ORDER_STATUS),
      col('parent_order_number', 'VARCHAR(64)', false),
      col('customer_order_line_id', 'VARCHAR(128)', false),
    ],
  },
  {
    table: 'raw_production_order_operation',
    naturalKey: ['order_number', 'sequence_no'],
    columns: [
      col('order_number', 'VARCHAR(64)', true),
      col('routing_operation_id', 'VARCHAR(128)', true),
      col('sequence_no', 'INT', true),
      col('work_center_id', 'VARCHAR(128)', true),
      col('equipment_id', 'VARCHAR(128)', false),
      col('planned_start', 'DATETIME', false),
      col('planned_end', 'DATETIME', false),
      col('status', 'VARCHAR(32)', true, OPERATION_STATUS),
    ],
  },
  {
    table: 'raw_inventory_snapshot',
    naturalKey: ['item_id', 'location_id', 'snapshot_time'],
    columns: [
      col('plant_id', 'VARCHAR(128)', true),
      col('item_id', 'VARCHAR(128)', true),
      col('location_id', 'VARCHAR(64)', true),
      col('on_hand_qty', 'DECIMAL(18,4)', true),
      col('reserved_qty', 'DECIMAL(18,4)', true),
      col('blocked_qty', 'DECIMAL(18,4)', true),
      col('snapshot_time', 'DATETIME', true),
    ],
  },
  {
    table: 'raw_purchase_order_line',
    naturalKey: null,
    columns: [
      col('plant_id', 'VARCHAR(128)', true),
      col('purchase_order_id', 'VARCHAR(128)', true),
      col('supplier_id', 'VARCHAR(128)', false),
      col('item_id', 'VARCHAR(128)', true),
      col('ordered_qty', 'DECIMAL(18,4)', true),
      col('received_qty', 'DECIMAL(18,4)', true),
      col('expected_delivery_date', 'DATETIME', true),
      col('status', 'VARCHAR(32)', true, PURCHASE_LINE_STATUS),
    ],
  },
  {
    table: 'raw_equipment_downtime',
    naturalKey: null,
    columns: [
      col('equipment_id', 'VARCHAR(128)', true),
      col('start_time', 'DATETIME', true),
      col('end_time', 'DATETIME', false),
      col('reason_code', 'VARCHAR(64)', false),
      col('description', 'TEXT', false),
      col('status', 'VARCHAR(32)', true, DOWNTIME_STATUS),
      col('source_jira_issue_key', 'VARCHAR(64)', false),
    ],
  },
];

/** The optional standard columns a file may carry, with their raw column types. */
export const OPTIONAL_STANDARD_COLUMNS: readonly ColumnSpec[] = [
  col('source_record_id', 'VARCHAR(128)', false),
  col('source_updated_at', 'DATETIME', false),
];

const BY_TABLE = new Map(RAW_TABLES.map((spec) => [spec.table, spec]));

export function rawTableSpec(table: RawTableName): RawTableSpec {
  const spec = BY_TABLE.get(table);
  if (!spec) throw new Error(`Unknown raw table ${table}`);
  return spec;
}

export function isRawTableName(value: unknown): value is RawTableName {
  return typeof value === 'string' && BY_TABLE.has(value as RawTableName);
}
