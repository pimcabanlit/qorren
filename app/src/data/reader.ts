// What raw-to-core needs to read from core while it validates a batch: source IDs already mapped to
// internal IDs, and a few attributes of rows already promoted. An interface, so the validation runs
// against Forge SQL in the app and against plain maps in the unit tests.

import { inList, chunkKeys, select, type Execute } from './db';

/** Entities whose source IDs other files refer to, as `system_integration_mapping.entity_type`. */
export type MappedEntity =
  | 'PLANT'
  | 'PRODUCTION_LINE'
  | 'WORK_CENTER'
  | 'EQUIPMENT'
  | 'ITEM'
  | 'ROUTING_OPERATION'
  | 'CUSTOMER_ORDER_LINE'
  | 'PRODUCTION_ORDER'
  | 'PURCHASE_ORDER_LINE';

export type Resolution = { id: string } | { ambiguous: true };

/** A BOM or routing header as it was last imported (the latest completed batch). */
export interface RawHeader {
  sourceSystem: string;
  sourceRecordId: string;
  /** `parent_item_id` for a BOM, `item_id` for a routing: the item's source ID. */
  itemSourceId: string;
  version: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: string;
}

export interface BomEdge {
  bomId: string;
  parentItemId: string;
  componentItemId: string;
}

export interface CoreReader {
  /**
   * Internal IDs for source IDs of one entity. A source ID imported from the same source system wins;
   * otherwise one imported from exactly one other system is used; two or more is ambiguous.
   */
  resolve(entity: MappedEntity, sourceIds: string[]): Promise<Map<string, Resolution>>;
  linePlants(lineIds: string[]): Promise<Map<string, string>>;
  workCenterPlants(workCenterIds: string[]): Promise<Map<string, string>>;
  equipment(ids: string[]): Promise<Map<string, { workCenterId: string; code: string }>>;
  routingOperations(ids: string[]): Promise<Map<string, { workCenterId: string; itemId: string }>>;
  /** Orders by business number: there may be one per plant. */
  ordersByNumber(numbers: string[]): Promise<Map<string, { id: string; plantId: string; itemId: string }[]>>;
  latestHeaders(table: 'raw_bom_header' | 'raw_routing_header', sourceIds: string[]): Promise<Map<string, RawHeader>>;
  /** Components of every BOM in core whose validity covers `asOfDate`. */
  currentBomEdges(asOfDate: string): Promise<BomEdge[]>;
  itemCodes(ids: string[]): Promise<Map<string, string>>;
}

/** Picks the header from the same source system if there is one, else the most recent. */
function preferSource<T extends { sourceSystem: string }>(candidates: T[], sourceSystem: string): T | undefined {
  return candidates.find((c) => c.sourceSystem === sourceSystem) ?? candidates[0];
}

/** Reads core through Forge SQL (or any `Execute`). Every query is bounded by an IN list. */
export class SqlCoreReader implements CoreReader {
  constructor(
    private readonly execute: Execute,
    private readonly sourceSystem: string,
  ) {}

  private async byIds<R>(query: (n: number) => string, ids: string[], extra: unknown[] = []): Promise<R[]> {
    const unique = [...new Set(ids)];
    const rows: R[] = [];
    for (const chunk of chunkKeys(unique)) {
      rows.push(...(await select<R>(this.execute, query(chunk.length), [...extra, ...chunk])));
    }
    return rows;
  }

  async resolve(entity: MappedEntity, sourceIds: string[]): Promise<Map<string, Resolution>> {
    const rows = await this.byIds<{ external_id: string; source_system: string; internal_id: string }>(
      (n) =>
        'SELECT external_id, source_system, internal_id FROM system_integration_mapping ' +
        `WHERE entity_type = ? AND target_system = 'SOURCE' AND external_id IN (${inList(n)}) ` +
        'ORDER BY external_id, source_system',
      sourceIds,
      [entity],
    );
    const grouped = new Map<string, { source_system: string; internal_id: string }[]>();
    for (const row of rows) grouped.set(row.external_id, [...(grouped.get(row.external_id) ?? []), row]);
    const result = new Map<string, Resolution>();
    for (const [externalId, list] of grouped) {
      const same = list.find((r) => r.source_system === this.sourceSystem);
      if (same) {
        result.set(externalId, { id: same.internal_id });
        continue;
      }
      const ids = new Set(list.map((r) => r.internal_id));
      result.set(externalId, ids.size === 1 ? { id: list[0].internal_id } : { ambiguous: true });
    }
    return result;
  }

  async linePlants(lineIds: string[]): Promise<Map<string, string>> {
    const rows = await this.byIds<{ line_id: string; plant_id: string }>(
      (n) => `SELECT line_id, plant_id FROM core_production_line WHERE line_id IN (${inList(n)})`,
      lineIds,
    );
    return new Map(rows.map((r) => [r.line_id, r.plant_id]));
  }

  async workCenterPlants(workCenterIds: string[]): Promise<Map<string, string>> {
    const rows = await this.byIds<{ work_center_id: string; plant_id: string }>(
      (n) => `SELECT work_center_id, plant_id FROM core_work_center WHERE work_center_id IN (${inList(n)})`,
      workCenterIds,
    );
    return new Map(rows.map((r) => [r.work_center_id, r.plant_id]));
  }

  async equipment(ids: string[]): Promise<Map<string, { workCenterId: string; code: string }>> {
    const rows = await this.byIds<{ equipment_id: string; work_center_id: string; equipment_code: string }>(
      (n) => `SELECT equipment_id, work_center_id, equipment_code FROM core_equipment WHERE equipment_id IN (${inList(n)})`,
      ids,
    );
    return new Map(rows.map((r) => [r.equipment_id, { workCenterId: r.work_center_id, code: r.equipment_code }]));
  }

  async routingOperations(ids: string[]): Promise<Map<string, { workCenterId: string; itemId: string }>> {
    const rows = await this.byIds<{ routing_operation_id: string; work_center_id: string; item_id: string }>(
      (n) =>
        'SELECT routing_operation_id, work_center_id, item_id FROM core_routing_operation ' +
        `WHERE routing_operation_id IN (${inList(n)})`,
      ids,
    );
    return new Map(rows.map((r) => [r.routing_operation_id, { workCenterId: r.work_center_id, itemId: r.item_id }]));
  }

  async ordersByNumber(numbers: string[]): Promise<Map<string, { id: string; plantId: string; itemId: string }[]>> {
    const rows = await this.byIds<{ production_order_id: string; plant_id: string; order_number: string; item_id: string }>(
      (n) =>
        'SELECT production_order_id, plant_id, order_number, item_id FROM core_production_order ' +
        `WHERE order_number IN (${inList(n)}) ORDER BY order_number, plant_id`,
      numbers,
    );
    const result = new Map<string, { id: string; plantId: string; itemId: string }[]>();
    for (const r of rows) {
      result.set(r.order_number, [...(result.get(r.order_number) ?? []), { id: r.production_order_id, plantId: r.plant_id, itemId: r.item_id }]);
    }
    return result;
  }

  async latestHeaders(table: 'raw_bom_header' | 'raw_routing_header', sourceIds: string[]): Promise<Map<string, RawHeader>> {
    // The table name is one of two constants, chosen by the type above, never by input.
    const itemColumn = table === 'raw_bom_header' ? 'parent_item_id' : 'item_id';
    const rows = await this.byIds<{
      source_system: string;
      source_record_id: string;
      item_source_id: string;
      version: string;
      effective_from: string;
      effective_to: string | null;
      status: string;
      completed_at: string;
    }>(
      (n) =>
        `SELECT r.source_system, r.source_record_id, r.${itemColumn} AS item_source_id, r.version, r.effective_from, ` +
        `r.effective_to, r.status, b.completed_at FROM ${table} r ` +
        'JOIN system_import_batch b ON b.import_batch_id = r.import_batch_id ' +
        `WHERE b.batch_status = 'COMPLETED' AND r.source_record_id IN (${inList(n)}) ` +
        'ORDER BY r.source_record_id, b.completed_at DESC, r.ingested_at DESC, r.raw_row_id',
      sourceIds,
    );
    const grouped = new Map<string, RawHeader[]>();
    for (const r of rows) {
      const header: RawHeader = {
        sourceSystem: r.source_system,
        sourceRecordId: r.source_record_id,
        itemSourceId: r.item_source_id,
        version: r.version,
        effectiveFrom: String(r.effective_from).slice(0, 10),
        effectiveTo: r.effective_to === null ? null : String(r.effective_to).slice(0, 10),
        status: r.status,
      };
      grouped.set(r.source_record_id, [...(grouped.get(r.source_record_id) ?? []), header]);
    }
    const result = new Map<string, RawHeader>();
    for (const [id, list] of grouped) {
      const chosen = preferSource(list, this.sourceSystem);
      if (chosen) result.set(id, chosen);
    }
    return result;
  }

  async currentBomEdges(asOfDate: string): Promise<BomEdge[]> {
    // Bounded by the size of the plant's BOMs, which the import itself wrote.
    const rows = await select<{ bom_id: string; parent_item_id: string; component_item_id: string }>(
      this.execute,
      'SELECT bom_id, parent_item_id, component_item_id FROM core_bom_component ' +
        'WHERE effective_from <= ? AND (effective_to IS NULL OR effective_to > ?) ' +
        'ORDER BY bom_id, sequence_no LIMIT 20000',
      [asOfDate, asOfDate],
    );
    return rows.map((r) => ({ bomId: r.bom_id, parentItemId: r.parent_item_id, componentItemId: r.component_item_id }));
  }

  async itemCodes(ids: string[]): Promise<Map<string, string>> {
    const rows = await this.byIds<{ item_id: string; item_code: string }>(
      (n) => `SELECT item_id, item_code FROM core_item WHERE item_id IN (${inList(n)})`,
      ids,
    );
    return new Map(rows.map((r) => [r.item_id, r.item_code]));
  }
}
