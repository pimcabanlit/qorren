// The contract between the plant data resolvers and the screens: which files can be imported, the
// status of the background import job, and the plant overview. Imported by the backend and the UI Kit
// frontend, so a mismatch between them fails the type check.

export const RAW_TABLE_NAMES = [
  'raw_plant',
  'raw_production_line',
  'raw_work_center',
  'raw_equipment',
  'raw_work_calendar',
  'raw_item',
  'raw_bom_header',
  'raw_bom_component',
  'raw_routing_header',
  'raw_routing_operation',
  'raw_operation_equipment',
  'raw_changeover_rule',
  'raw_customer_order_line',
  'raw_production_order',
  'raw_production_order_operation',
  'raw_inventory_snapshot',
  'raw_purchase_order_line',
  'raw_equipment_downtime',
] as const;

export type RawTableName = (typeof RAW_TABLE_NAMES)[number];

/** What each file holds, in the words the screens use. */
export const RAW_TABLE_LABELS: Record<RawTableName, string> = {
  raw_plant: 'Plants',
  raw_production_line: 'Production lines',
  raw_work_center: 'Work centers',
  raw_equipment: 'Machines',
  raw_work_calendar: 'Shifts',
  raw_item: 'Items',
  raw_bom_header: 'BOM headers',
  raw_bom_component: 'BOM components',
  raw_routing_header: 'Routing headers',
  raw_routing_operation: 'Routing operations',
  raw_operation_equipment: 'Operation machines',
  raw_changeover_rule: 'Changeover rules',
  raw_customer_order_line: 'Customer order lines',
  raw_production_order: 'Production orders',
  raw_production_order_operation: 'Planned operations',
  raw_inventory_snapshot: 'Inventory',
  raw_purchase_order_line: 'Purchase order lines',
  raw_equipment_downtime: 'Machine downtime',
};

/** The largest CSV the admin page accepts: the file travels inside one background job event. */
export const MAX_UPLOAD_BYTES = 90_000;

/** What happened to one file. */
export interface FileImportResult {
  table: RawTableName;
  fileName: string;
  /** IMPORTED: a new batch; SKIPPED: an identical file was imported before; FAILED: see message. */
  outcome: 'IMPORTED' | 'SKIPPED' | 'FAILED';
  batchId?: string;
  received: number;
  accepted: number;
  rejected: number;
  warnings: number;
  /** One line for the admin page, such as why a file failed or was skipped. */
  message?: string;
}

export type DataJobKind = 'SAMPLE_PLANT' | 'CSV_UPLOAD';

/** The plant data job: loading the sample plant or importing an uploaded CSV. */
export interface DataJobStatus {
  state: 'IDLE' | 'QUEUED' | 'RUNNING' | 'FINISHED' | 'FAILED';
  kind?: DataJobKind;
  queuedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Files done so far, while running, and at the end. */
  results: FileImportResult[];
  /** For FAILED: what went wrong, in a short line that is safe to show to an admin. */
  error?: string;
}

export interface StartJobResult {
  /** False when a job is already queued or running, or the request was refused (see message). */
  queued: boolean;
  message?: string;
}

export interface UploadCsvRequest {
  table: RawTableName;
  fileName: string;
  /** The file as the UI Kit file picker gives it: base64, possibly as a data URL. */
  data: string;
}

export interface OverviewOrder {
  orderNumber: string;
  itemCode: string;
  itemName: string;
  /** Decimal strings, never floats. */
  orderQty: string;
  remainingQty: string;
  /** UTC, `YYYY-MM-DD HH:MM:SS`. */
  dueDate: string;
  priority: number;
  status: string;
  parentOrderNumber?: string;
}

export interface OverviewBatch {
  batchId: string;
  table: string;
  fileName?: string;
  sourceType?: string;
  status: string;
  received: number;
  accepted: number;
  rejected: number;
  startedAt?: string;
  completedAt?: string;
}

export interface OverviewIssue {
  issueId: string;
  table: string;
  fileName?: string;
  sourceRecordId?: string;
  fieldName?: string;
  issueType: string;
  severity: 'ERROR' | 'WARNING';
  description: string;
  createdAt: string;
}

export interface PlantOverview {
  plant?: { name: string; timezone: string; plantCount: number };
  counts: { orders: number; items: number; machines: number; workCenters: number; purchaseLines: number };
  /** The scheduling queue first: due date, then priority (1 first), then order number. */
  orders: OverviewOrder[];
  /** The latest batches, newest first. */
  batches: OverviewBatch[];
  /** Issues of the latest batches, errors first. */
  issues: OverviewIssue[];
  issueCounts: { errors: number; warnings: number };
  /** True when the lists were cut to their limits. */
  truncated: { orders: boolean; batches: boolean; issues: boolean };
  job: DataJobStatus;
}
