// A throwaway database on a local TiDB (the engine behind Forge SQL) for the integration tests. They
// run only when QORREN_TIDB_URL is set, for example:
//   docker run -d --name tidb -p 4000:4000 pingcap/tidb:v8.5.0
//   QORREN_TIDB_URL=mysql://root@127.0.0.1:4000 npm test
// CI sets it in the "App integration (TiDB)" job, with TiDB as a service container.

import { randomUUID } from 'node:crypto';
import { createConnection, type Connection } from 'mysql2/promise';
import type { Execute } from '../../src/data/db';
import { MIGRATIONS } from '../../src/db/migrations';

export const TIDB_URL = process.env.QORREN_TIDB_URL;

export interface TestDatabase {
  execute: Execute;
  /** Plain query, for assertions. */
  rows: <T = Record<string, unknown>>(query: string, params?: unknown[]) => Promise<T[]>;
  /** Number of statements run through `execute`. */
  statements: () => number;
  drop: () => Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  if (!TIDB_URL) throw new Error('QORREN_TIDB_URL is not set');
  const name = `qorren_it_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = await createConnection(TIDB_URL);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  // dateStrings: DATE and DATETIME come back as text, as Forge SQL returns them; DECIMAL is text too.
  const connection: Connection = await createConnection({ uri: TIDB_URL, database: name, dateStrings: true, timezone: 'Z' });
  for (const m of MIGRATIONS) await connection.query(m.statement);
  let count = 0;
  const execute: Execute = async (query, params) => {
    count += 1;
    const [rows] = await connection.execute(query, params as never[]);
    return { rows };
  };
  return {
    execute,
    rows: async (query, params = []) => (await connection.query(query, params))[0] as never,
    statements: () => count,
    drop: async () => {
      await connection.query(`DROP DATABASE ${name}`);
      await connection.end();
    },
  };
}
