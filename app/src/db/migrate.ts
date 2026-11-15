// Applies the schema migrations with Forge SQL's migrationRunner, retrying while the per-install
// DDL rate limit (25 statements a minute) catches up. Runs only inside the queue consumer, which may
// run for up to 15 minutes; a resolver (25 seconds) never runs it.

import { migrationRunner, sql } from '@forge/sql';
import { MIGRATIONS } from './migrations';

/** The part of migrationRunner this module uses, so tests can pass a fake. */
export interface RunnerLike {
  run(): Promise<string[]>;
}

export interface ApplyOptions {
  /** Stop retrying at this time (ms since epoch) and throw the last error. */
  deadlineMs: number;
  /** Wait between attempts. A rate-limit window is one minute. */
  retryDelayMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

let enqueued = false;

/** Registers every migration with migrationRunner, once per function instance. */
export function schemaRunner(): RunnerLike {
  if (!enqueued) {
    for (const m of MIGRATIONS) migrationRunner.enqueue(m.name, m.statement);
    enqueued = true;
  }
  return migrationRunner;
}

/** The last migration this version of the app defines: setup is complete once a run reaches it. */
export const LATEST_MIGRATION = MIGRATIONS[MIGRATIONS.length - 1].name;

/**
 * Names of the tables that exist, for the progress shown while setup runs, or null if they can't be
 * read. Uses SHOW TABLES (allowed by the Forge SQL query policy) rather than migrationRunner.list(),
 * which goes through the DDL API and would spend the 25-a-minute DDL allowance the migration needs.
 */
export async function listExistingTables(log: (line: string) => void): Promise<string[] | null> {
  try {
    const result = await sql.executeRaw<Record<string, string>>('SHOW TABLES');
    return result.rows.map((row) => String(Object.values(row)[0]));
  } catch (error) {
    log(`Could not list tables: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * Runs pending migrations until all are applied or the deadline passes. Each attempt resumes where
 * the last stopped, because migrationRunner skips names it has already recorded and every statement
 * is CREATE TABLE IF NOT EXISTS.
 *
 * @returns the names applied by this call
 */
export async function applyMigrations(runner: RunnerLike, opts: ApplyOptions): Promise<string[]> {
  const applied: string[] = [];
  for (let attempt = 1; ; attempt += 1) {
    try {
      applied.push(...(await runner.run()));
      opts.log(`Schema migration finished on attempt ${attempt}: ${applied.length} applied by this run`);
      return applied;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (opts.now() + opts.retryDelayMs >= opts.deadlineMs) {
        opts.log(`Schema migration gave up after attempt ${attempt}: ${message}`);
        throw error;
      }
      opts.log(`Schema migration attempt ${attempt} stopped (${message}); retrying`);
      await opts.sleep(opts.retryDelayMs);
    }
  }
}
