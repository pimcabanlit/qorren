// The one way the import talks to Forge SQL: a function that runs one statement with bound
// parameters. Injected, so the same code runs against Forge SQL in the app and against a local TiDB
// in the integration tests.
//
// Queries are constants. The only parts ever composed are lists of `?` placeholders and column
// names taken from constant specs in this codebase; values are always bound, never written into SQL.

import { sql } from '@forge/sql';

export type Execute = (query: string, params: unknown[]) => Promise<{ rows: unknown }>;

export const forgeExecute: Execute = (query, params) => sql.prepare(query).bindParams(...params).execute();

/** Rows of a SELECT. */
export async function select<T>(execute: Execute, query: string, params: unknown[] = []): Promise<T[]> {
  const { rows } = await execute(query, params);
  return rows as T[];
}

/** `(?, ?, ?), (?, ?, ?)` for a multi-row insert. */
export function placeholders(rowCount: number, columnCount: number): string {
  const row = `(${new Array(columnCount).fill('?').join(', ')})`;
  return new Array(rowCount).fill(row).join(', ');
}

/** `?, ?, ?` for an IN list. */
export function inList(count: number): string {
  return new Array(count).fill('?').join(', ');
}

/** Keeps each statement well under Forge SQL's 1 MiB request limit and the bound-parameter count small. */
const MAX_ROWS_PER_STATEMENT = 100;
const MAX_BYTES_PER_STATEMENT = 512 * 1024;

/** Splits rows into chunks for multi-row statements, by row count and by approximate size. */
export function chunkRows<T extends unknown[]>(rows: T[]): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = row.reduce<number>((sum, v) => sum + (typeof v === 'string' ? Buffer.byteLength(v, 'utf8') + 8 : 16), 0);
    if (current.length > 0 && (current.length >= MAX_ROWS_PER_STATEMENT || bytes + size > MAX_BYTES_PER_STATEMENT)) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Splits a list of keys for `IN (...)` queries. */
export function chunkKeys<T>(keys: T[], size = 200): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < keys.length; i += size) chunks.push(keys.slice(i, i + size));
  return chunks;
}

/**
 * Inserts rows in multi-row statements. With `upsertColumns`, a row whose unique key already exists
 * is updated in place (`ON DUPLICATE KEY UPDATE`, allowed by the Forge SQL query policy, Phase 1).
 */
export async function insertRows(
  execute: Execute,
  table: string,
  columns: readonly string[],
  rows: unknown[][],
  upsertColumns?: readonly string[],
): Promise<void> {
  if (rows.length === 0) return;
  const update =
    upsertColumns && upsertColumns.length > 0
      ? ` ON DUPLICATE KEY UPDATE ${upsertColumns.map((c) => `${c} = VALUES(${c})`).join(', ')}`
      : '';
  for (const chunk of chunkRows(rows)) {
    await execute(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders(chunk.length, columns.length)}${update}`,
      chunk.flat(),
    );
  }
}
