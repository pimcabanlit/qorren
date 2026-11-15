// Reads docs/data-dictionary.md into a plain description of every table, so tests can check the
// migrations against the data contract. The dictionary is the source of truth: if this parser and
// the document disagree about a table, the test fails and someone has to look.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface DictColumn {
  name: string;
  type: string;
  nullable: boolean;
}

export interface DictTable {
  name: string;
  columns: DictColumn[];
  primaryKey: string[];
  uniqueKeys: string[][];
  indexes: string[][];
}

export const DATA_DICTIONARY_PATH = fileURLToPath(
  new URL('../../../docs/data-dictionary.md', import.meta.url),
);

const TABLE_PREFIX = /^(raw|core|fact|schedule|system)_|^(operational_disruption|disruption_effect|decision_record|action_record)$/;

// Splits a Markdown table row on pipes that are not escaped as `\|`.
function cells(row: string): string[] {
  const parts = row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/);
  return parts.map((p) => p.trim());
}

function unquote(cell: string): string {
  return cell.replace(/`/g, '').trim();
}

function columnList(text: string): string[] {
  return text
    .replace(/[()`]/g, '')
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

interface RawTableBlock {
  header: string[];
  rows: string[][];
}

// Reads the Markdown table that starts at or after `start`; returns it and the line after it.
function readTable(lines: string[], start: number): { table: RawTableBlock; next: number } {
  let i = start;
  while (i < lines.length && !lines[i].trim().startsWith('|')) i += 1;
  const header = cells(lines[i]);
  i += 2; // skip the header and the --- separator
  const rows: string[][] = [];
  while (i < lines.length && lines[i].trim().startsWith('|')) {
    rows.push(cells(lines[i]));
    i += 1;
  }
  return { table: { header, rows }, next: i };
}

function columnsFromTable(table: RawTableBlock): { columns: DictColumn[]; primaryKey: string[] } {
  const col = table.header.indexOf('Column');
  const type = table.header.indexOf('SQL type');
  const nul = table.header.indexOf('Null?');
  const key = table.header.indexOf('Key');
  if (col < 0 || type < 0 || nul < 0) {
    throw new Error(`Unexpected table header: ${table.header.join(' | ')}`);
  }
  const columns: DictColumn[] = [];
  const primaryKey: string[] = [];
  for (const row of table.rows) {
    const name = unquote(row[col]);
    columns.push({ name, type: row[type].toUpperCase(), nullable: row[nul] === 'Yes' });
    if (key >= 0 && /\bPK\b/.test(row[key])) primaryKey.push(name);
  }
  return { columns, primaryKey };
}

export function parseDataDictionary(markdown: string): DictTable[] {
  const lines = markdown.split('\n');
  const tables = new Map<string, DictTable>();
  let standardRaw: DictColumn[] = [];
  let standardCore: DictColumn[] = [];
  const standardFact: DictColumn[] = [];
  let indexTable: RawTableBlock | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (line.startsWith('**Standard raw columns.**')) {
      const { table, next } = readTable(lines, i + 1);
      standardRaw = columnsFromTable(table).columns;
      i = next;
      continue;
    }
    if (line.startsWith('**Standard core columns.**')) {
      const { table, next } = readTable(lines, i + 1);
      standardCore = columnsFromTable(table).columns;
      i = next;
      continue;
    }
    if (line.includes('**Standard fact columns**')) {
      // The fact columns are written inline, as `name TYPE NOT NULL`, in the paragraph.
      let paragraph = '';
      for (let j = i; j < lines.length && lines[j].trim() !== ''; j += 1) paragraph += ` ${lines[j]}`;
      for (const m of paragraph.matchAll(/`(\w+) ([A-Z]+(?:\(\d+(?:,\d+)?\))?)( NOT NULL)?`/g)) {
        standardFact.push({ name: m[1], type: m[2], nullable: !m[3] });
      }
      continue;
    }
    if (line.startsWith('## Indexes and unique keys')) {
      indexTable = readTable(lines, i + 1).table;
      continue;
    }

    const heading = /^\*\*([a-z_]+)\.?\*\*/.exec(line);
    if (!heading || !TABLE_PREFIX.test(heading[1])) continue;
    const name = heading[1];

    // The heading paragraph can run over several lines and may name a unique key.
    let paragraph = '';
    let j = i;
    for (; j < lines.length && lines[j].trim() !== '' && !lines[j].startsWith('|'); j += 1) {
      paragraph += ` ${lines[j]}`;
    }
    const uniqueKeys: string[][] = [];
    const uk = /UK: `(\([^`]+\))`/.exec(paragraph);
    if (uk) uniqueKeys.push(columnList(uk[1]));

    const { table, next } = readTable(lines, j);
    const own = columnsFromTable(table);
    let columns = own.columns;
    let primaryKey = own.primaryKey;
    if (name.startsWith('raw_')) {
      columns = [...standardRaw, ...own.columns];
      primaryKey = ['raw_row_id'];
      uniqueKeys.push(['import_batch_id', 'source_record_id']);
    } else if (name.startsWith('core_')) {
      columns = [...own.columns, ...standardCore];
    } else if (name.startsWith('fact_')) {
      columns = [...own.columns, ...standardFact];
    }
    tables.set(name, { name, columns, primaryKey, uniqueKeys, indexes: [] });
    i = next;
  }

  if (!indexTable) throw new Error('No "Indexes and unique keys" table found');
  for (const row of indexTable.rows) {
    const target = unquote(row[0]);
    if (target === 'every raw table') continue; // added with the raw standard columns above
    const table = tables.get(target);
    if (!table) throw new Error(`Index table names unknown table ${target}`);
    for (const part of row[1].split(';')) {
      const m = /^(UNIQUE|INDEX) `(\([^`]+\))`$/.exec(part.trim());
      if (!m) throw new Error(`Cannot read index "${part}" for ${target}`);
      const cols = columnList(m[2]);
      const list = m[1] === 'UNIQUE' ? table.uniqueKeys : table.indexes;
      if (!list.some((existing) => existing.join() === cols.join())) list.push(cols);
    }
  }

  return [...tables.values()];
}

export function loadDataDictionary(): DictTable[] {
  return parseDataDictionary(readFileSync(DATA_DICTIONARY_PATH, 'utf8'));
}
