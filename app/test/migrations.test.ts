import { describe, expect, it } from 'vitest';
import { DATA_DICTIONARY_VERSION, MIGRATIONS } from '../src/db/migrations';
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

const dictionary = loadDataDictionary();
const byName = new Map(dictionary.map((t) => [t.name, t]));
const sortKeys = (keys: string[][]) => keys.map((k) => k.join(',')).sort();

describe('schema migrations', () => {
  it('create the 58 tables the data dictionary lists, one migration per table', () => {
    expect(dictionary).toHaveLength(58);
    expect(MIGRATIONS).toHaveLength(58);
    expect(MIGRATIONS.map((m) => m.table).sort()).toEqual(dictionary.map((t) => t.name).sort());
  });

  it('follow the data dictionary version the code says it implements', () => {
    const markdown = readFileSync(DATA_DICTIONARY_PATH, 'utf8');
    expect(markdown.split('\n')[0]).toBe(`# Qorren MVP SQL Data Dictionary v${DATA_DICTIONARY_VERSION}`);
  });

  it('have unique, numbered names in order', () => {
    MIGRATIONS.forEach((m, i) => {
      expect(m.name).toBe(`v${String(i + 1).padStart(3, '0')}_create_${m.table}`);
    });
  });

  it('are single, idempotent statements without foreign keys or AUTO_INCREMENT', () => {
    for (const m of MIGRATIONS) {
      expect(m.statement.startsWith(`CREATE TABLE IF NOT EXISTS ${m.table} (`)).toBe(true);
      expect(m.statement).not.toContain(';');
      expect(m.statement).not.toMatch(/FOREIGN KEY|REFERENCES|AUTO_INCREMENT|\bJSON\b/i);
    }
  });

  it('keep index names within the 64-character MySQL limit and unique per table', () => {
    for (const m of MIGRATIONS) {
      const names = [...m.statement.matchAll(/\bKEY (\w+) \(/g)].map((x) => x[1]);
      expect(new Set(names).size).toBe(names.length);
      for (const n of names) expect(n.length).toBeLessThanOrEqual(64);
    }
  });

  describe.each(MIGRATIONS.map((m) => [m.table, m] as const))('%s', (table, migration) => {
    const actual = parseCreateTable(migration.statement);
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
