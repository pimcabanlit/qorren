// Builds parsed rows from CSV text, the way the import does, for unit tests.

import { parseFile, type ParsedFile, type ParsedRow } from '../../src/data/parse-file';
import { rawTableSpec } from '../../src/data/tables';
import type { RawTableName } from '../../src/shared/data';

export const csv = (...lines: string[]): string => `${lines.join('\n')}\n`;

export function parsed(table: RawTableName, ...lines: string[]): ParsedFile {
  return parseFile(rawTableSpec(table), csv(...lines));
}

/** The stored rows of a file whose rows must all parse. */
export function rows(table: RawTableName, ...lines: string[]): ParsedRow[] {
  const file = parsed(table, ...lines);
  if (file.fileError || file.issues.length > 0) {
    throw new Error(`Fixture does not parse: ${file.fileError ?? file.issues.map((i) => i.description).join('; ')}`);
  }
  return file.rows;
}

export const row = (table: RawTableName, header: string, line: string): ParsedRow => rows(table, header, line)[0];
