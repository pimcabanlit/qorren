// An in-memory CoreReader for the transform's unit tests: core facts are set up per test as plain maps.

import type { BomEdge, CoreReader, MappedEntity, RawHeader, Resolution } from '../../src/data/reader';

export class FakeCoreReader implements CoreReader {
  readonly mappings = new Map<MappedEntity, Map<string, Resolution>>();
  readonly lines = new Map<string, string>();
  readonly workCenters = new Map<string, string>();
  readonly machines = new Map<string, { workCenterId: string; code: string }>();
  readonly operations = new Map<string, { workCenterId: string; itemId: string }>();
  readonly orders = new Map<string, { id: string; plantId: string; itemId: string }[]>();
  readonly headers = { raw_bom_header: new Map<string, RawHeader>(), raw_routing_header: new Map<string, RawHeader>() };
  readonly edges: BomEdge[] = [];
  readonly codes = new Map<string, string>();

  /** Maps a source ID to an internal ID (the internal ID is the source ID with `id:` in front). */
  map(entity: MappedEntity, ...sourceIds: string[]): this {
    const map = this.mappings.get(entity) ?? new Map<string, Resolution>();
    for (const id of sourceIds) map.set(id, { id: `id:${id}` });
    this.mappings.set(entity, map);
    return this;
  }

  async resolve(entity: MappedEntity, sourceIds: string[]): Promise<Map<string, Resolution>> {
    const map = this.mappings.get(entity) ?? new Map();
    return new Map(sourceIds.filter((id) => map.has(id)).map((id) => [id, map.get(id)!]));
  }
  async linePlants(ids: string[]) {
    return pick(this.lines, ids);
  }
  async workCenterPlants(ids: string[]) {
    return pick(this.workCenters, ids);
  }
  async equipment(ids: string[]) {
    return pick(this.machines, ids);
  }
  async routingOperations(ids: string[]) {
    return pick(this.operations, ids);
  }
  async ordersByNumber(numbers: string[]) {
    return pick(this.orders, numbers);
  }
  async latestHeaders(table: 'raw_bom_header' | 'raw_routing_header', ids: string[]) {
    return pick(this.headers[table], ids);
  }
  async currentBomEdges(): Promise<BomEdge[]> {
    return [...this.edges];
  }
  async itemCodes(ids: string[]) {
    return pick(this.codes, ids);
  }
}

function pick<V>(map: Map<string, V>, keys: string[]): Map<string, V> {
  return new Map(keys.filter((k) => map.has(k)).map((k) => [k, map.get(k)!]));
}
