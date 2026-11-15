// The import's column specs (src/data/tables.ts) against the data dictionary: every raw table, its
// columns in order, their types and whether they may be empty, and the values allowed in list columns.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RAW_TABLES } from '../../src/data/tables';
import { RAW_TABLE_NAMES } from '../../src/shared/data';
import { DATA_DICTIONARY_PATH, loadDataDictionary } from '../support/data-dictionary';

const STANDARD = ['raw_row_id', 'import_batch_id', 'source_system', 'source_record_id', 'source_updated_at', 'ingested_at', 'row_payload'];
const dictionary = new Map(loadDataDictionary().map((t) => [t.name, t]));
const markdown = readFileSync(DATA_DICTIONARY_PATH, 'utf8');

/** The dictionary's description cell for a raw table's column. */
function description(table: string, column: string): string {
  const start = markdown.indexOf(`**${table}**`);
  const rest = markdown.slice(start + table.length + 4);
  const next = rest.search(/\n(\*\*[a-z_]+\*\*|#)/);
  const section = next < 0 ? rest : rest.slice(0, next);
  const line = section.split('\n').find((l) => l.startsWith(`| \`${column}\` |`));
  if (!line) throw new Error(`No row for ${table}.${column}`);
  return line;
}

describe('raw table specs', () => {
  it('cover the 18 raw tables, in the import order the screens use', () => {
    expect(RAW_TABLES.map((t) => t.table)).toEqual([...RAW_TABLE_NAMES]);
    expect([...dictionary.keys()].filter((n) => n.startsWith('raw_')).sort()).toEqual([...RAW_TABLE_NAMES].sort());
  });

  it.each(RAW_TABLES.map((t) => [t.table, t] as const))('%s matches the data dictionary', (name, spec) => {
    const dict = dictionary.get(name)!;
    expect(dict.columns.slice(0, STANDARD.length).map((c) => c.name)).toEqual(STANDARD);
    const own = dict.columns.slice(STANDARD.length);
    expect(spec.columns.map((c) => ({ name: c.name, type: c.sql, nullable: !c.required }))).toEqual(own);
  });

  it.each(RAW_TABLES.flatMap((t) => t.columns.filter((c) => c.values).map((c) => [t.table, c.name, c.values!] as const)))(
    '%s.%s allows exactly the values the data dictionary lists',
    (table, column, values) => {
      const listed = [...description(table, column).matchAll(/`([A-Z_]+)`/g)].map((m) => m[1]);
      expect([...values].sort()).toEqual([...new Set(listed)].sort());
    },
  );
});
