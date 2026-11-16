import { describe, expect, it } from 'vitest';
import { createsTable, DATA_DICTIONARY_VERSION, MIGRATIONS, TABLES, type Migration } from '../src/db/migrations';
import { loadDataDictionary, type DictTable } from './support/data-dictionary';
import { readFileSync } from 'node:fs';
import { DATA_DICTIONARY_PATH } from './support/data-dictionary';

// Reads one generated CREATE TABLE statement back into the same shape as a data dictionary table.
function parseCreateTable(statement: string): DictTable {
  const header = /^CREATE TABLE IF NOT EXISTS (\w+) \(\n/.exec(statement);
  if (!header) throw new Error(`Not a CREATE TABLE IF NOT EXISTS statement:\n${statement}`);
  const body = statement.slice(header[0].length, statement.lastIndexOf('\n)'));
  const table: DictTable = { name: header[1], columns: [], primaryKey: [], uniqueKeys: [], indexes: [] };
  const cols = (list: string) => list.split(',').map((c) => c.trim());
  for (const raw of body.split(',\n')) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^PRIMARY KEY \(([^)]+)\)$/.exec(line))) table.primaryKey = cols(m[1]);
    else if ((m = /^UNIQUE KEY \w+ \(([^)]+)\)$/.exec(line))) table.uniqueKeys.push(cols(m[1]));
    else if ((m = /^KEY \w+ \(([^)]+)\)$/.exec(line))) table.indexes.push(cols(m[1]));
    else if ((m = /^(\w+) ([A-Z]+(?:\(\d+(?:,\d+)?\))?)( NOT NULL)?$/.exec(line))) {
      table.columns.push({ name: m[1], type: m[2], nullable: !m[3] });
    } else throw new Error(`Unexpected line in ${table.name}: ${line}`);
  }
  return table;
}

/** Reads a `CREATE INDEX IF NOT EXISTS` statement: its table and columns. */
function parseCreateIndex(statement: string): { name: string; table: string; columns: string[] } {
  const m = /^CREATE INDEX IF NOT EXISTS (\w+) ON (\w+) \(([^)]+)\)$/.exec(statement);
  if (!m) throw new Error(`Not a CREATE INDEX IF NOT EXISTS statement:\n${statement}`);
  return { name: m[1], table: m[2], columns: m[3].split(',').map((c) => c.trim()) };
}

/** Reads an `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statement: its table and the column. */
function parseAddColumn(statement: string): { table: string; column: DictTable['columns'][number] } | null {
  const m = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) ([A-Z]+(?:\(\d+(?:,\d+)?\))?)( NOT NULL)?$/.exec(statement);
  return m ? { table: m[1], column: { name: m[2], type: m[3], nullable: !m[4] } } : null;
}

const addsColumn = (m: Migration) => parseAddColumn(m.statement) !== null;
const tableMigrations = MIGRATIONS.filter(createsTable);
const indexMigrations = MIGRATIONS.filter((m) => !createsTable(m) && !addsColumn(m));
const columnMigrations = MIGRATIONS.filter(addsColumn);

/** A table as the migrations leave it: its CREATE TABLE plus every index and column added after. */
function tableAfterMigrations(migration: Migration): DictTable {
  const table = parseCreateTable(migration.statement);
  for (const m of indexMigrations) {
    const index = parseCreateIndex(m.statement);
    if (index.table === table.name) table.indexes.push(index.columns);
  }
  for (const m of columnMigrations) {
    const added = parseAddColumn(m.statement)!;
    if (added.table === table.name) table.columns.push(added.column);
  }
  return table;
}

const dictionary = loadDataDictionary();
const byName = new Map(dictionary.map((t) => [t.name, t]));
const sortKeys = (keys: string[][]) => keys.map((k) => k.join(',')).sort();

describe('schema migrations', () => {
  it('create the 58 tables the data dictionary lists, one migration per table, then add indexes', () => {
    expect(dictionary).toHaveLength(58);
    expect(tableMigrations).toHaveLength(58);
    expect(TABLES).toEqual(tableMigrations.map((m) => m.table));
    expect([...TABLES].sort()).toEqual(dictionary.map((t) => t.name).sort());
    // Every table is created before any index is added.
    expect(MIGRATIONS.slice(0, 58).every(createsTable)).toBe(true);
    for (const m of indexMigrations) expect(TABLES).toContain(parseCreateIndex(m.statement).table);
    for (const m of columnMigrations) expect(TABLES).toContain(parseAddColumn(m.statement)!.table);
  });

  it('follow the data dictionary version the code says it implements', () => {
    const markdown = readFileSync(DATA_DICTIONARY_PATH, 'utf8');
    expect(markdown.split('\n')[0]).toBe(`# Qorren MVP SQL Data Dictionary v${DATA_DICTIONARY_VERSION}`);
  });

  it('have unique, numbered names in order', () => {
    MIGRATIONS.forEach((m, i) => {
      expect(m.name).toBe(`v${String(i + 1).padStart(3, '0')}_${createsTable(m) ? 'create' : addsColumn(m) ? 'alter' : 'index'}_${m.table}`);
    });
  });

  it('are single, idempotent statements without foreign keys or AUTO_INCREMENT', () => {
    for (const m of MIGRATIONS) {
      if (createsTable(m)) expect(m.statement.startsWith(`CREATE TABLE IF NOT EXISTS ${m.table} (`)).toBe(true);
      else if (addsColumn(m)) expect(parseAddColumn(m.statement)!.table).toBe(m.table);
      else expect(parseCreateIndex(m.statement).table).toBe(m.table);
      expect(m.statement).not.toContain(';');
      expect(m.statement).not.toMatch(/FOREIGN KEY|REFERENCES|AUTO_INCREMENT|\bJSON\b/i);
    }
  });

  it('keep index names within the 64-character MySQL limit and unique per table', () => {
    for (const m of tableMigrations) {
      const names = [
        ...[...m.statement.matchAll(/\bKEY (\w+) \(/g)].map((x) => x[1]),
        ...indexMigrations.filter((i) => i.table === m.table).map((i) => parseCreateIndex(i.statement).name),
      ];
      expect(new Set(names).size).toBe(names.length);
      for (const n of names) expect(n.length).toBeLessThanOrEqual(64);
    }
  });

  describe.each(tableMigrations.map((m) => [m.table, m] as const))('%s', (table, migration) => {
    const actual = tableAfterMigrations(migration);
    const expected = byName.get(table)!;

    it('has exactly the columns, types and nullability in the data dictionary', () => {
      const asMap = (t: DictTable) => Object.fromEntries(t.columns.map((c) => [c.name, `${c.type} ${c.nullable ? 'NULL' : 'NOT NULL'}`]));
      expect(asMap(actual)).toEqual(asMap(expected));
      expect(actual.columns).toHaveLength(expected.columns.length);
    });

    it('has the primary key, unique keys and indexes in the data dictionary', () => {
      expect(actual.primaryKey).toEqual(expected.primaryKey);
      expect(sortKeys(actual.uniqueKeys)).toEqual(sortKeys(expected.uniqueKeys));
      expect(sortKeys(actual.indexes)).toEqual(sortKeys(expected.indexes));
    });
  });
});
