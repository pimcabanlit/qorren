// Raw-to-core for one import batch: runs the validation rules on the batch's stored raw rows, then
// plans the core rows to upsert and the source-ID mappings to record. Pure apart from the reads
// through `CoreReader`, so the rules are unit tested without a database (test/transform.test.ts).
//
// - Row rules (rules.ts) reject or flag single rows.
// - Reference rules check that every source ID a row refers to resolves to a promoted core row,
//   through system_integration_mapping, and the cross-row facts the data dictionary lists.
// - Batch rule: two rows with the same business key in one batch; the later ones are rejected. A
//   core row's ID is derived from its business key (ids.ts), so this is "two rows, one core ID".
// - Structure rules: a BOM cycle rejects the BOMs on it; a repeated operation number rejects the
//   routing.
//
// Only `ACTIVE` BOM and routing versions whose validity covers the import date are promoted. Lines of
// other versions are accepted (nothing is wrong with them) but stay in raw only.

import { formatDecimal, fromSql, maxDecimal, ZERO } from './decimal';
import { stableId } from './ids';
import { quoteValue, rowError, rowWarning, type IssueType, type QualityIssue } from './issues';
import type { ParsedRow } from './parse-file';
import type { CoreReader, MappedEntity, RawHeader } from './reader';
import { availableNotNegative, rowRules } from './rules';
import { VERSION_STATUS, type RawTableSpec } from './tables';
import type { CellValue } from './values';

export interface TransformInput {
  spec: RawTableSpec;
  sourceSystem: string;
  batchId: string;
  rows: ParsedRow[];
  /** Rows dropped by the file check because their source_record_id repeated. */
  duplicates: ParsedRow[];
  /** UTC date of the import (`YYYY-MM-DD`): which BOM and routing versions are current. */
  asOfDate: string;
  /** UTC time written to `transformed_at`. */
  transformedAt: string;
}

export interface CoreWrite {
  table: string;
  columns: readonly string[];
  /** Columns updated when the row's unique key already exists. */
  upsert: readonly string[];
  rows: CellValue[][];
}

export interface MappingWrite {
  entity: MappedEntity;
  externalId: string;
  internalId: string;
}

export interface TransformResult {
  issues: QualityIssue[];
  /** Source record IDs of rejected rows. */
  rejected: Set<string>;
  core: CoreWrite[];
  mappings: MappingWrite[];
  /** Routing operations that now have machines listed: their defaulted machine rows are removed. */
  clearDefaultedMachines: string[];
}

const STANDARD_CORE = ['source_system', 'source_record_id', 'import_batch_id', 'transformed_at'] as const;

/** Prefix of source_record_id on rows the transform made up itself (data dictionary: DEFAULTED). */
export const DEFAULTED_PREFIX = 'DEFAULTED|';

class BatchCheck {
  readonly issues: QualityIssue[] = [];
  readonly rejected = new Set<string>();

  constructor(readonly input: TransformInput) {}

  error(row: ParsedRow, type: IssueType, field: string | undefined, message: string): void {
    this.issues.push(rowError(type, { line: row.line, sourceRecordId: row.sourceRecordId }, field, message));
    this.rejected.add(row.sourceRecordId);
  }

  warn(row: ParsedRow, type: IssueType, field: string | undefined, message: string): void {
    this.issues.push(rowWarning(type, { line: row.line, sourceRecordId: row.sourceRecordId }, field, message));
  }

  ok(row: ParsedRow): boolean {
    return !this.rejected.has(row.sourceRecordId);
  }

  live(): ParsedRow[] {
    return this.input.rows.filter((r) => this.ok(r));
  }

  std(row: ParsedRow): CellValue[] {
    return [this.input.sourceSystem, row.sourceRecordId, this.input.batchId, this.input.transformedAt];
  }

  /**
   * Gives each live row its core ID and rejects later rows that share one: the same business key
   * twice in one batch.
   */
  claim(idOf: (row: ParsedRow) => string | undefined, keyText: (row: ParsedRow) => string): Map<string, string> {
    const ids = new Map<string, string>();
    const firstLine = new Map<string, number>();
    for (const row of this.live()) {
      const id = idOf(row);
      if (id === undefined) continue;
      const first = firstLine.get(id);
      if (first !== undefined) {
        this.error(row, 'DUPLICATE', undefined, `${keyText(row)} already appears on line ${first} of this file; only the first is kept.`);
        continue;
      }
      firstLine.set(id, row.line);
      ids.set(row.sourceRecordId, id);
    }
    return ids;
  }
}

const text = (v: CellValue): string => String(v);

interface RefLabel {
  /** "plant", "item": what the ID should name. */
  noun: string;
  /** "plants", "items": the file to import first. */
  file: string;
}

const LABELS: Record<MappedEntity, RefLabel> = {
  PLANT: { noun: 'plant', file: 'plants' },
  PRODUCTION_LINE: { noun: 'production line', file: 'production lines' },
  WORK_CENTER: { noun: 'work center', file: 'work centers' },
  EQUIPMENT: { noun: 'machine', file: 'machines' },
  ITEM: { noun: 'item', file: 'items' },
  ROUTING_OPERATION: { noun: 'routing operation', file: 'routing operations' },
  CUSTOMER_ORDER_LINE: { noun: 'customer order line', file: 'customer order lines' },
  PRODUCTION_ORDER: { noun: 'production order', file: 'production orders' },
  PURCHASE_ORDER_LINE: { noun: 'purchase order line', file: 'purchase order lines' },
};

/**
 * Rule: every source ID reference resolves to a promoted core row. Returns, per source record ID of
 * the row, the internal ID the column refers to. An empty optional column is skipped.
 */
async function resolveColumn(
  b: BatchCheck,
  reader: CoreReader,
  entity: MappedEntity,
  column: string,
): Promise<Map<string, string>> {
  const rows = b.input.rows.filter((r) => r.values[column] !== null);
  const found = await reader.resolve(entity, [...new Set(rows.map((r) => text(r.values[column])))]);
  const label = LABELS[entity];
  const result = new Map<string, string>();
  for (const row of rows) {
    const value = text(row.values[column]);
    const resolution = found.get(value);
    if (!resolution) {
      b.error(row, 'INVALID_REFERENCE', column, `${column} ${quoteValue(value)} is not a known ${label.noun}. Import the ${label.file} first, or correct the ID.`);
    } else if ('ambiguous' in resolution) {
      b.error(row, 'INVALID_REFERENCE', column, `${column} ${quoteValue(value)} matches ${label.noun}s from more than one source system.`);
    } else {
      result.set(row.sourceRecordId, resolution.id);
    }
  }
  return result;
}

/** A BOM or routing header, checked again as it was last imported, and whether it is current. */
interface HeaderInfo {
  internalId: string;
  itemId: string;
  version: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  current: boolean;
}

/**
 * Resolves the header a BOM component or routing operation belongs to. The header has no core table,
 * so its latest imported version is read from raw and checked with the same rules as at its import.
 */
async function resolveHeaders(
  b: BatchCheck,
  reader: CoreReader,
  kind: 'BOM' | 'ROUTING',
  column: string,
): Promise<Map<string, HeaderInfo>> {
  const table = kind === 'BOM' ? 'raw_bom_header' : 'raw_routing_header';
  const noun = kind === 'BOM' ? 'BOM header' : 'routing header';
  const ids = [...new Set(b.input.rows.map((r) => text(r.values[column])))];
  const headers = await reader.latestHeaders(table, ids);
  const items = await reader.resolve('ITEM', [...new Set([...headers.values()].map((h) => h.itemSourceId))]);

  const info = new Map<string, HeaderInfo | null>();
  for (const [id, header] of headers) info.set(id, headerInfo(kind, header, items.get(header.itemSourceId), b.input.asOfDate));

  const result = new Map<string, HeaderInfo>();
  for (const row of b.input.rows) {
    const id = text(row.values[column]);
    const header = info.get(id);
    if (header === undefined) {
      b.error(row, 'INVALID_REFERENCE', column, `${column} ${quoteValue(id)} is not a known ${noun}. Import the ${noun}s first, or correct the ID.`);
    } else if (header === null) {
      b.error(row, 'INVALID_REFERENCE', column, `${noun} ${quoteValue(id)} was rejected when it was imported; see that file's issues.`);
    } else {
      result.set(row.sourceRecordId, header);
    }
  }
  return result;
}

function headerInfo(
  kind: 'BOM' | 'ROUTING',
  header: RawHeader,
  item: { id: string } | { ambiguous: true } | undefined,
  asOfDate: string,
): HeaderInfo | null {
  if (!item || 'ambiguous' in item) return null;
  if (!(VERSION_STATUS as readonly string[]).includes(header.status)) return null;
  if (header.effectiveTo !== null && header.effectiveTo <= header.effectiveFrom) return null;
  return {
    internalId: stableId(kind, item.id, header.version),
    itemId: item.id,
    version: header.version,
    effectiveFrom: header.effectiveFrom,
    effectiveTo: header.effectiveTo,
    current:
      header.status === 'ACTIVE' &&
      header.effectiveFrom <= asOfDate &&
      (header.effectiveTo === null || asOfDate < header.effectiveTo),
  };
}

function mappingsFor(b: BatchCheck, entity: MappedEntity, ids: Map<string, string>): MappingWrite[] {
  return b.live().flatMap((row) => {
    const internalId = ids.get(row.sourceRecordId);
    return internalId ? [{ entity, externalId: row.sourceRecordId, internalId }] : [];
  });
}

/**
 * Links to Confluence policy pages, set from the admin page (src/confluence/pages.ts). An import writes
 * them empty on a new row and never overwrites them, so re-importing items or changeover rules keeps
 * the links.
 */
const PAGE_LINK_COLUMNS = new Set(['safety_stock_page_id', 'safety_stock_page_version', 'policy_page_id', 'policy_page_version']);

function write(table: string, pk: string, columns: string[], rows: CellValue[][]): CoreWrite {
  const all = [pk, ...columns, ...STANDARD_CORE];
  return { table, columns: all, upsert: all.filter((c) => c !== pk && !PAGE_LINK_COLUMNS.has(c)), rows };
}

// --- One transform per raw table -------------------------------------------------------------------

type Transform = (b: BatchCheck, reader: CoreReader) => Promise<Omit<TransformResult, 'issues' | 'rejected'>>;

const none = { clearDefaultedMachines: [] as string[] };

const plants: Transform = async (b) => {
  const ids = b.claim((r) => stableId('PLANT', b.input.sourceSystem, r.sourceRecordId), (r) => `Plant ${r.sourceRecordId}`);
  const rows = b.live().map((r) => [ids.get(r.sourceRecordId)!, r.values.plant_name, r.values.timezone, r.values.country_code, r.values.status, ...b.std(r)]);
  return {
    core: [write('core_plant', 'plant_id', ['plant_name', 'timezone', 'country_code', 'status'], rows)],
    mappings: mappingsFor(b, 'PLANT', ids),
    ...none,
  };
};

const productionLines: Transform = async (b, reader) => {
  const plant = await resolveColumn(b, reader, 'PLANT', 'plant_id');
  const ids = b.claim(
    (r) => (plant.has(r.sourceRecordId) ? stableId('PRODUCTION_LINE', plant.get(r.sourceRecordId)!, text(r.values.line_code)) : undefined),
    (r) => `Production line ${r.values.line_code} in plant ${r.values.plant_id}`,
  );
  const rows = b.live().map((r) => [ids.get(r.sourceRecordId)!, plant.get(r.sourceRecordId)!, r.values.line_code, r.values.line_name, r.values.status, ...b.std(r)]);
  return {
    core: [write('core_production_line', 'line_id', ['plant_id', 'line_code', 'line_name', 'status'], rows)],
    mappings: mappingsFor(b, 'PRODUCTION_LINE', ids),
    ...none,
  };
};

const workCenters: Transform = async (b, reader) => {
  const line = await resolveColumn(b, reader, 'PRODUCTION_LINE', 'line_id');
  const plantOfLine = await reader.linePlants([...new Set(line.values())]);
  const plantOf = (r: ParsedRow) => plantOfLine.get(line.get(r.sourceRecordId) ?? '');
  const ids = b.claim(
    (r) => (plantOf(r) ? stableId('WORK_CENTER', plantOf(r)!, text(r.values.work_center_code)) : undefined),
    (r) => `Work center ${r.values.work_center_code}`,
  );
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, plantOf(r)!, line.get(r.sourceRecordId)!, r.values.work_center_code, r.values.work_center_name,
    r.values.capacity_uom, r.values.status, ...b.std(r),
  ]);
  return {
    core: [write('core_work_center', 'work_center_id', ['plant_id', 'line_id', 'work_center_code', 'work_center_name', 'capacity_uom', 'status'], rows)],
    mappings: mappingsFor(b, 'WORK_CENTER', ids),
    ...none,
  };
};

const equipment: Transform = async (b, reader) => {
  const wc = await resolveColumn(b, reader, 'WORK_CENTER', 'work_center_id');
  const plantOfWc = await reader.workCenterPlants([...new Set(wc.values())]);
  const plantOf = (r: ParsedRow) => plantOfWc.get(wc.get(r.sourceRecordId) ?? '');
  const ids = b.claim(
    (r) => (plantOf(r) ? stableId('EQUIPMENT', plantOf(r)!, text(r.values.equipment_code)) : undefined),
    (r) => `Machine ${r.values.equipment_code}`,
  );
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, plantOf(r)!, wc.get(r.sourceRecordId)!, r.values.equipment_code, r.values.equipment_name,
    r.values.equipment_type, r.values.nominal_capacity, r.values.capacity_uom, r.values.status, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_equipment',
        'equipment_id',
        ['plant_id', 'work_center_id', 'equipment_code', 'equipment_name', 'equipment_type', 'nominal_capacity', 'capacity_uom', 'status'],
        rows,
      ),
    ],
    mappings: mappingsFor(b, 'EQUIPMENT', ids),
    ...none,
  };
};

const workCalendar: Transform = async (b, reader) => {
  const plant = await resolveColumn(b, reader, 'PLANT', 'plant_id');
  const ids = b.claim(
    (r) => (plant.has(r.sourceRecordId) ? stableId('WORK_CALENDAR', plant.get(r.sourceRecordId)!, text(r.values.work_date), text(r.values.shift_code)) : undefined),
    (r) => `Shift ${r.values.shift_code} on ${r.values.work_date}`,
  );
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, plant.get(r.sourceRecordId)!, r.values.work_date, r.values.shift_code, r.values.shift_start,
    r.values.shift_end, r.values.break_minutes, r.values.available_minutes, r.values.is_working_day, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_work_calendar',
        'calendar_entry_id',
        ['plant_id', 'work_date', 'shift_code', 'shift_start', 'shift_end', 'break_minutes', 'available_minutes', 'is_working_day'],
        rows,
      ),
    ],
    mappings: [],
    ...none,
  };
};

const items: Transform = async (b) => {
  const ids = b.claim((r) => stableId('ITEM', text(r.values.item_code)), (r) => `Item ${r.values.item_code}`);
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, r.values.item_code, r.values.item_name, r.values.item_type, r.values.item_category, r.values.base_uom,
    r.values.lead_time_days,
    // An empty safety stock means 0. standard_cost stays in raw: core_item has no column for it. The
    // safety stock page link is set from Confluence, never by an import (PAGE_LINK_COLUMNS).
    r.values.safety_stock_qty ?? formatDecimal(ZERO), null, null, r.values.status, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_item',
        'item_id',
        ['item_code', 'item_name', 'item_type', 'item_category', 'base_uom', 'lead_time_days', 'safety_stock_qty', 'safety_stock_page_id', 'safety_stock_page_version', 'status'],
        rows,
      ),
    ],
    mappings: mappingsFor(b, 'ITEM', ids),
    ...none,
  };
};

/** BOM and routing headers have no core table: they are checked, and their lines use them later. */
function headers(itemColumn: string, kind: 'BOM' | 'ROUTING'): Transform {
  return async (b, reader) => {
    const item = await resolveColumn(b, reader, 'ITEM', itemColumn);
    b.claim(
      (r) => (item.has(r.sourceRecordId) ? stableId(kind, item.get(r.sourceRecordId)!, text(r.values.version)) : undefined),
      (r) => `Version ${r.values.version} of ${r.values[itemColumn]}`,
    );
    return { core: [], mappings: [], ...none };
  };
}

const bomComponents: Transform = async (b, reader) => {
  const header = await resolveHeaders(b, reader, 'BOM', 'bom_id');
  const component = await resolveColumn(b, reader, 'ITEM', 'component_item_id');
  const ids = b.claim(
    (r) => (header.has(r.sourceRecordId) ? stableId('BOM_COMPONENT', header.get(r.sourceRecordId)!.internalId, text(r.values.sequence_no)) : undefined),
    (r) => `Line ${r.values.sequence_no} of BOM ${r.values.bom_id}`,
  );

  // Structure rule: a BOM cycle. The graph is every current BOM in core, with the BOMs in this
  // batch replacing their earlier copies, plus this batch's current lines.
  const batchBoms = new Set([...header.values()].filter((h) => h.current).map((h) => h.internalId));
  const edges = (await reader.currentBomEdges(b.input.asOfDate)).filter((e) => !batchBoms.has(e.bomId));
  for (const row of b.live()) {
    const h = header.get(row.sourceRecordId)!;
    const c = component.get(row.sourceRecordId);
    if (h.current && c) edges.push({ bomId: h.internalId, parentItemId: h.itemId, componentItemId: c });
  }
  const cycles = findCycles(edges, batchBoms);
  if (cycles.size > 0) {
    const codes = await reader.itemCodes([...new Set([...cycles.values()].flat())]);
    for (const row of b.live()) {
      const h = header.get(row.sourceRecordId)!;
      const path = cycles.get(h.internalId);
      if (!path) continue;
      const named = path.map((id) => codes.get(id) ?? id).join(' → ');
      b.error(row, 'CYCLE', 'component_item_id', `BOM ${row.values.bom_id} is part of a cycle (${named}): an item can't require itself. The whole BOM is rejected.`);
    }
  }

  const rows = b
    .live()
    .filter((r) => header.get(r.sourceRecordId)!.current)
    .map((r) => {
      const h = header.get(r.sourceRecordId)!;
      return [
        ids.get(r.sourceRecordId)!, h.internalId, h.version, h.itemId, component.get(r.sourceRecordId)!, r.values.quantity_per,
        r.values.scrap_factor, r.values.sequence_no, h.effectiveFrom, h.effectiveTo, ...b.std(r),
      ];
    });
  return {
    core: [
      write(
        'core_bom_component',
        'bom_component_id',
        ['bom_id', 'bom_version', 'parent_item_id', 'component_item_id', 'quantity_per', 'scrap_factor', 'sequence_no', 'effective_from', 'effective_to'],
        rows,
      ),
    ],
    mappings: [],
    ...none,
  };
};

/**
 * For each BOM in `start`, the cycle through its parent item, if there is one: the item path from the
 * parent back to itself. Depth-first, visiting components in a fixed order so messages are stable.
 */
export function findCycles(edges: { bomId: string; parentItemId: string; componentItemId: string }[], start: Set<string>): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const e of edges) children.set(e.parentItemId, [...(children.get(e.parentItemId) ?? []), e.componentItemId]);
  for (const list of children.values()) list.sort();
  const parentOfBom = new Map(edges.map((e) => [e.bomId, e.parentItemId]));

  const result = new Map<string, string[]>();
  for (const bomId of [...start].sort()) {
    const root = parentOfBom.get(bomId);
    if (root === undefined) continue;
    const path = pathBack(root, root, children, new Set());
    if (path) result.set(bomId, [root, ...path]);
  }
  return result;
}

function pathBack(node: string, target: string, children: Map<string, string[]>, seen: Set<string>): string[] | undefined {
  for (const next of children.get(node) ?? []) {
    if (next === target) return [target];
    if (seen.has(next)) continue;
    seen.add(next);
    const rest = pathBack(next, target, children, seen);
    if (rest) return [next, ...rest];
  }
  return undefined;
}

const routingOperations: Transform = async (b, reader) => {
  const header = await resolveHeaders(b, reader, 'ROUTING', 'routing_id');
  const wc = await resolveColumn(b, reader, 'WORK_CENTER', 'work_center_id');

  // Structure rule: two operations with the same number in one routing reject the whole routing. A
  // repeat can reach here as a dropped duplicate (same source ID) or as a second source ID.
  const linesBySeq = new Map<string, Map<string, number[]>>();
  for (const row of [...b.input.rows, ...b.input.duplicates].sort((x, y) => x.line - y.line)) {
    const routing = text(row.values.routing_id);
    const seqs = linesBySeq.get(routing) ?? new Map<string, number[]>();
    seqs.set(text(row.values.sequence_no), [...(seqs.get(text(row.values.sequence_no)) ?? []), row.line]);
    linesBySeq.set(routing, seqs);
  }
  const firstRepeat = new Map<string, { seq: string; lines: number[] }>();
  for (const [routing, seqs] of linesBySeq) {
    const repeat = [...seqs].find(([, lines]) => lines.length > 1);
    if (repeat) firstRepeat.set(routing, { seq: repeat[0], lines: repeat[1] });
  }
  for (const row of b.input.rows) {
    const repeat = firstRepeat.get(text(row.values.routing_id));
    if (!repeat) continue;
    b.error(
      row,
      'DUPLICATE',
      'sequence_no',
      `routing ${row.values.routing_id} has two operations numbered ${repeat.seq} (lines ${repeat.lines.join(' and ')}), so the whole routing is rejected.`,
    );
  }

  const ids = b.claim(
    (r) => (header.has(r.sourceRecordId) ? stableId('ROUTING_OPERATION', header.get(r.sourceRecordId)!.internalId, text(r.values.sequence_no)) : undefined),
    (r) => `Operation ${r.values.sequence_no} of routing ${r.values.routing_id}`,
  );
  const current = b.live().filter((r) => header.get(r.sourceRecordId)!.current);
  const rows = current.map((r) => {
    const h = header.get(r.sourceRecordId)!;
    return [
      ids.get(r.sourceRecordId)!, h.internalId, h.itemId, r.values.operation_code, r.values.operation_name, r.values.sequence_no,
      wc.get(r.sourceRecordId)!, r.values.setup_minutes, r.values.run_minutes_per_unit, r.values.queue_minutes, r.values.transfer_minutes,
      ...b.std(r),
    ];
  });
  const promoted = new Map([...ids].filter(([sourceId]) => current.some((r) => r.sourceRecordId === sourceId)));
  return {
    core: [
      write(
        'core_routing_operation',
        'routing_operation_id',
        ['routing_id', 'item_id', 'operation_code', 'operation_name', 'sequence_no', 'work_center_id', 'setup_minutes', 'run_minutes_per_unit', 'queue_minutes', 'transfer_minutes'],
        rows,
      ),
    ],
    mappings: mappingsFor(b, 'ROUTING_OPERATION', promoted),
    ...none,
  };
};

const operationEquipment: Transform = async (b, reader) => {
  const op = await resolveColumn(b, reader, 'ROUTING_OPERATION', 'routing_operation_id');
  const eq = await resolveColumn(b, reader, 'EQUIPMENT', 'equipment_id');
  const ops = await reader.routingOperations([...new Set(op.values())]);
  const machines = await reader.equipment([...new Set(eq.values())]);

  // Rule: the machine belongs to the operation's work center.
  for (const row of b.live()) {
    const o = ops.get(op.get(row.sourceRecordId)!);
    const m = machines.get(eq.get(row.sourceRecordId)!);
    if (!o || !m) {
      b.error(row, 'INVALID_REFERENCE', !o ? 'routing_operation_id' : 'equipment_id', 'the operation or machine is no longer in core. Import it again.');
    } else if (o.workCenterId !== m.workCenterId) {
      b.error(row, 'INVALID_REFERENCE', 'equipment_id', `machine ${m.code} is not in the work center that runs operation ${row.values.routing_operation_id}.`);
    }
  }

  const ids = b.claim(
    (r) => stableId('OPERATION_EQUIPMENT', op.get(r.sourceRecordId)!, eq.get(r.sourceRecordId)!),
    (r) => `Machine ${r.values.equipment_id} for operation ${r.values.routing_operation_id}`,
  );
  const rows = b.live().map((r) => [ids.get(r.sourceRecordId)!, op.get(r.sourceRecordId)!, eq.get(r.sourceRecordId)!, r.values.is_primary, r.values.efficiency_factor, ...b.std(r)]);
  return {
    core: [write('core_operation_equipment', 'operation_equipment_id', ['routing_operation_id', 'equipment_id', 'is_primary', 'efficiency_factor'], rows)],
    mappings: [],
    clearDefaultedMachines: [...new Set(b.live().map((r) => op.get(r.sourceRecordId)!))],
  };
};

const changeoverRules: Transform = async (b, reader) => {
  const wc = await resolveColumn(b, reader, 'WORK_CENTER', 'work_center_id');
  const ids = b.claim(
    (r) => (wc.has(r.sourceRecordId) ? stableId('CHANGEOVER_RULE', wc.get(r.sourceRecordId)!, text(r.values.from_item_category), text(r.values.to_item_category)) : undefined),
    (r) => `The changeover from ${r.values.from_item_category} to ${r.values.to_item_category} on ${r.values.work_center_id}`,
  );
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, wc.get(r.sourceRecordId)!, r.values.from_item_category, r.values.to_item_category, r.values.changeover_minutes,
    null, null, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_changeover_rule',
        'changeover_rule_id',
        ['work_center_id', 'from_item_category', 'to_item_category', 'changeover_minutes', 'policy_page_id', 'policy_page_version'],
        rows,
      ),
    ],
    mappings: [],
    ...none,
  };
};

const customerOrderLines: Transform = async (b, reader) => {
  const plant = await resolveColumn(b, reader, 'PLANT', 'plant_id');
  const item = await resolveColumn(b, reader, 'ITEM', 'item_id');
  const ids = b.claim((r) => stableId('CUSTOMER_ORDER_LINE', b.input.sourceSystem, r.sourceRecordId), (r) => `Customer order line ${r.sourceRecordId}`);
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, plant.get(r.sourceRecordId)!, r.values.customer_order_id, r.values.customer_id, item.get(r.sourceRecordId)!,
    r.values.order_qty, r.values.uom, r.values.order_date, r.values.requested_delivery_date, r.values.promised_date, r.values.priority,
    r.values.status, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_customer_order_line',
        'order_line_id',
        ['plant_id', 'customer_order_id', 'customer_id', 'item_id', 'order_qty', 'uom', 'order_date', 'requested_delivery_date', 'promised_date', 'priority', 'status'],
        rows,
      ),
    ],
    mappings: mappingsFor(b, 'CUSTOMER_ORDER_LINE', ids),
    ...none,
  };
};

const productionOrders: Transform = async (b, reader) => {
  const plant = await resolveColumn(b, reader, 'PLANT', 'plant_id');
  const item = await resolveColumn(b, reader, 'ITEM', 'item_id');
  const customerLine = await resolveColumn(b, reader, 'CUSTOMER_ORDER_LINE', 'customer_order_line_id');
  const ids = b.claim(
    (r) => (plant.has(r.sourceRecordId) ? stableId('PRODUCTION_ORDER', plant.get(r.sourceRecordId)!, text(r.values.order_number)) : undefined),
    (r) => `Order ${r.values.order_number}`,
  );

  // Rule: a parent order exists (in core or in this batch, in the same plant), and the child's item
  // is a component somewhere in the parent's BOM. A child of a rejected parent is rejected too, so
  // this repeats until nothing changes.
  const withParent = b.input.rows.filter((r) => r.values.parent_order_number !== null);
  const inCore = await reader.ordersByNumber([...new Set(withParent.map((r) => text(r.values.parent_order_number)))]);
  const edges = await reader.currentBomEdges(b.input.asOfDate);
  const children = new Map<string, Set<string>>();
  for (const e of edges) children.set(e.parentItemId, (children.get(e.parentItemId) ?? new Set()).add(e.componentItemId));
  const below = new Map<string, Set<string>>();
  const inBom = (parentItem: string, childItem: string) => {
    if (!below.has(parentItem)) below.set(parentItem, reachable(children, parentItem));
    return below.get(parentItem)!.has(childItem);
  };

  const checked = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    const byNumber = new Map(b.live().map((r) => [`${plant.get(r.sourceRecordId)}\u001f${text(r.values.order_number)}`, r]));
    for (const row of b.live().filter((r) => r.values.parent_order_number !== null && !checked.has(r.sourceRecordId))) {
      const plantId = plant.get(row.sourceRecordId)!;
      const parentNumber = text(row.values.parent_order_number);
      const parentRow = byNumber.get(`${plantId}\u001f${parentNumber}`);
      const parentItem = parentRow ? item.get(parentRow.sourceRecordId) : inCore.get(parentNumber)?.find((o) => o.plantId === plantId)?.itemId;
      if (parentRow && !b.ok(parentRow)) continue;
      checked.add(row.sourceRecordId);
      if (parentItem === undefined) {
        const rejectedParent = b.input.rows.some((r) => text(r.values.order_number) === parentNumber && !b.ok(r));
        b.error(
          row,
          'INVALID_REFERENCE',
          'parent_order_number',
          rejectedParent
            ? `parent order ${parentNumber} was rejected, so this order is rejected too.`
            : `parent order ${quoteValue(parentNumber)} is not a known production order in this plant.`,
        );
        changed = true;
      } else if (parentNumber === text(row.values.order_number)) {
        b.error(row, 'INVALID_REFERENCE', 'parent_order_number', 'an order can\'t feed itself.');
        changed = true;
      } else if (!inBom(parentItem, item.get(row.sourceRecordId)!)) {
        b.error(
          row,
          'INVALID_REFERENCE',
          'parent_order_number',
          `item ${row.values.item_id} is not a component anywhere in the BOM of parent order ${parentNumber}, so this order can't feed it.`,
        );
        changed = true;
      }
    }
    // A parent rejected after its children were checked: reject them on the next pass.
    for (const row of b.live().filter((r) => checked.has(r.sourceRecordId))) {
      const parentRow = byNumber.get(`${plant.get(row.sourceRecordId)}\u001f${text(row.values.parent_order_number)}`);
      if (parentRow && !b.ok(parentRow)) {
        checked.delete(row.sourceRecordId);
        changed = true;
      }
    }
  }

  const parentId = (r: ParsedRow) =>
    r.values.parent_order_number === null ? null : stableId('PRODUCTION_ORDER', plant.get(r.sourceRecordId)!, text(r.values.parent_order_number));
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, plant.get(r.sourceRecordId)!, r.values.order_number, item.get(r.sourceRecordId)!, r.values.order_qty,
    r.values.completed_qty, formatDecimal(fromSql(r.values.order_qty) - fromSql(r.values.completed_qty)), r.values.planned_start,
    r.values.planned_end, r.values.due_date, r.values.priority, r.values.status, parentId(r), customerLine.get(r.sourceRecordId) ?? null,
    ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_production_order',
        'production_order_id',
        [
          'plant_id', 'order_number', 'item_id', 'order_qty', 'completed_qty', 'remaining_qty', 'planned_start', 'planned_end', 'due_date',
          'priority', 'status', 'parent_production_order_id', 'customer_order_line_id',
        ],
        rows,
      ),
    ],
    mappings: mappingsFor(b, 'PRODUCTION_ORDER', ids),
    ...none,
  };
};

/** Every item reachable from `root` through BOM lines, at any depth. */
export function reachable(children: Map<string, Set<string>>, root: string): Set<string> {
  const seen = new Set<string>();
  const stack = [root];
  while (stack.length > 0) {
    for (const next of children.get(stack.pop()!) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return seen;
}

const productionOrderOperations: Transform = async (b, reader) => {
  const numbers = [...new Set(b.input.rows.map((r) => text(r.values.order_number)))];
  const orders = await reader.ordersByNumber(numbers);
  const order = new Map<string, { id: string; itemId: string }>();
  for (const row of b.input.rows) {
    const found = orders.get(text(row.values.order_number)) ?? [];
    if (found.length === 0) {
      b.error(row, 'INVALID_REFERENCE', 'order_number', `order_number ${quoteValue(row.values.order_number)} is not a known production order. Import the production orders first, or correct the number.`);
    } else if (found.length > 1) {
      b.error(row, 'INVALID_REFERENCE', 'order_number', `order_number ${quoteValue(row.values.order_number)} exists in more than one plant.`);
    } else {
      order.set(row.sourceRecordId, found[0]);
    }
  }
  const op = await resolveColumn(b, reader, 'ROUTING_OPERATION', 'routing_operation_id');
  const wc = await resolveColumn(b, reader, 'WORK_CENTER', 'work_center_id');
  const eq = await resolveColumn(b, reader, 'EQUIPMENT', 'equipment_id');
  const ops = await reader.routingOperations([...new Set(op.values())]);
  const machines = await reader.equipment([...new Set(eq.values())]);

  // Rules: the routing operation belongs to the order item's current routing, and a machine, when
  // set, is in the operation's work center.
  for (const row of b.live()) {
    const o = ops.get(op.get(row.sourceRecordId)!);
    const machineId = eq.get(row.sourceRecordId);
    const m = machineId === undefined ? undefined : machines.get(machineId);
    if (m && m.workCenterId !== wc.get(row.sourceRecordId)) {
      b.error(row, 'INVALID_REFERENCE', 'equipment_id', `machine ${m.code} is not in work center ${row.values.work_center_id}.`);
    }
    if (!o) {
      b.error(row, 'INVALID_REFERENCE', 'routing_operation_id', 'the routing operation is no longer in core. Import it again.');
    } else if (o.itemId !== order.get(row.sourceRecordId)!.itemId) {
      b.error(
        row,
        'INVALID_REFERENCE',
        'routing_operation_id',
        `routing operation ${row.values.routing_operation_id} is not in the current routing of the item order ${row.values.order_number} makes.`,
      );
    }
  }

  const ids = b.claim(
    (r) => stableId('PRODUCTION_ORDER_OPERATION', order.get(r.sourceRecordId)!.id, text(r.values.sequence_no)),
    (r) => `Operation ${r.values.sequence_no} of order ${r.values.order_number}`,
  );
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, order.get(r.sourceRecordId)!.id, op.get(r.sourceRecordId)!, r.values.sequence_no, wc.get(r.sourceRecordId)!,
    eq.get(r.sourceRecordId) ?? null, r.values.planned_start, r.values.planned_end, r.values.status, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_production_order_operation',
        'order_operation_id',
        ['production_order_id', 'routing_operation_id', 'sequence_no', 'work_center_id', 'equipment_id', 'planned_start', 'planned_end', 'status'],
        rows,
      ),
    ],
    mappings: [],
    ...none,
  };
};

const inventory: Transform = async (b, reader) => {
  const plant = await resolveColumn(b, reader, 'PLANT', 'plant_id');
  const item = await resolveColumn(b, reader, 'ITEM', 'item_id');
  const available = (r: ParsedRow) => fromSql(r.values.on_hand_qty) - fromSql(r.values.reserved_qty) - fromSql(r.values.blocked_qty);
  for (const row of b.live()) {
    for (const issue of availableNotNegative(row, available(row))) b.issues.push(issue);
  }
  const ids = b.claim(
    (r) => (item.has(r.sourceRecordId) ? stableId('INVENTORY_POSITION', item.get(r.sourceRecordId)!, text(r.values.location_id), text(r.values.snapshot_time)) : undefined),
    (r) => `The snapshot of ${r.values.item_id} at ${r.values.location_id} at ${r.values.snapshot_time}`,
  );
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, plant.get(r.sourceRecordId)!, item.get(r.sourceRecordId)!, r.values.location_id, r.values.on_hand_qty,
    r.values.reserved_qty, r.values.blocked_qty, formatDecimal(available(r)), r.values.snapshot_time, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_inventory_position',
        'inventory_position_id',
        ['plant_id', 'item_id', 'location_id', 'on_hand_qty', 'reserved_qty', 'blocked_qty', 'available_qty', 'as_of_time'],
        rows,
      ),
    ],
    mappings: [],
    ...none,
  };
};

const purchaseOrderLines: Transform = async (b, reader) => {
  const plant = await resolveColumn(b, reader, 'PLANT', 'plant_id');
  const item = await resolveColumn(b, reader, 'ITEM', 'item_id');
  const ids = b.claim((r) => stableId('PURCHASE_ORDER_LINE', b.input.sourceSystem, r.sourceRecordId), (r) => `Purchase order line ${r.sourceRecordId}`);
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, plant.get(r.sourceRecordId)!, r.values.purchase_order_id, r.values.supplier_id, item.get(r.sourceRecordId)!,
    r.values.ordered_qty, r.values.received_qty, formatDecimal(maxDecimal(ZERO, fromSql(r.values.ordered_qty) - fromSql(r.values.received_qty))),
    r.values.expected_delivery_date, r.values.status, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_purchase_order_line',
        'purchase_order_line_id',
        ['plant_id', 'purchase_order_id', 'supplier_id', 'item_id', 'ordered_qty', 'received_qty', 'open_qty', 'expected_delivery_date', 'status'],
        rows,
      ),
    ],
    mappings: mappingsFor(b, 'PURCHASE_ORDER_LINE', ids),
    ...none,
  };
};

const downtime: Transform = async (b, reader) => {
  const eq = await resolveColumn(b, reader, 'EQUIPMENT', 'equipment_id');
  const ids = b.claim((r) => stableId('EQUIPMENT_DOWNTIME', b.input.sourceSystem, r.sourceRecordId), (r) => `Downtime ${r.sourceRecordId}`);
  const rows = b.live().map((r) => [
    ids.get(r.sourceRecordId)!, eq.get(r.sourceRecordId)!, r.values.start_time, r.values.end_time, r.values.reason_code, r.values.status,
    r.values.source_jira_issue_key, ...b.std(r),
  ]);
  return {
    core: [
      write(
        'core_equipment_downtime',
        'downtime_id',
        ['equipment_id', 'start_time', 'end_time', 'reason_code', 'status', 'source_jira_issue_key'],
        rows,
      ),
    ],
    mappings: [],
    ...none,
  };
};

const TRANSFORMS: Record<RawTableSpec['table'], Transform> = {
  raw_plant: plants,
  raw_production_line: productionLines,
  raw_work_center: workCenters,
  raw_equipment: equipment,
  raw_work_calendar: workCalendar,
  raw_item: items,
  raw_bom_header: headers('parent_item_id', 'BOM'),
  raw_bom_component: bomComponents,
  raw_routing_header: headers('item_id', 'ROUTING'),
  raw_routing_operation: routingOperations,
  raw_operation_equipment: operationEquipment,
  raw_changeover_rule: changeoverRules,
  raw_customer_order_line: customerOrderLines,
  raw_production_order: productionOrders,
  raw_production_order_operation: productionOrderOperations,
  raw_inventory_snapshot: inventory,
  raw_purchase_order_line: purchaseOrderLines,
  raw_equipment_downtime: downtime,
};

/** Validates one batch and plans its core writes. */
export async function transformBatch(input: TransformInput, reader: CoreReader): Promise<TransformResult> {
  const b = new BatchCheck(input);
  for (const row of input.rows) {
    for (const issue of rowRules(input.spec, row)) {
      b.issues.push(issue);
      if (issue.severity === 'ERROR') b.rejected.add(row.sourceRecordId);
    }
  }
  const planned = await TRANSFORMS[input.spec.table](b, reader);
  return { issues: b.issues, rejected: b.rejected, ...planned };
}
