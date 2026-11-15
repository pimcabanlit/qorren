// Rovo actions: the functions the Qorren agent can call. Phase 1 spike: one read-only action, to show
// that a Forge agent on qorren-dev answers and calls the app. Actions only read; anything that would
// change Jira or Confluence waits for a planner's approval in later phases (architecture.md).

import { MIGRATIONS } from '../db/migrations';
import { LATEST_MIGRATION, listExistingTables } from '../db/migrate';
import { readSetupRecord } from '../setup/record';
import { computeSetupStatus } from '../setup/status';

const log = (line: string) => console.log(`[qorren-rovo] ${line}`);

/** Action `get-qorren-setup-status`: a short summary the agent can repeat to the user. */
export async function getSetupStatusAction(): Promise<string> {
  log('Action get-qorren-setup-status called');
  const record = await readSetupRecord();
  const tables = record.schemaVersion === LATEST_MIGRATION ? [] : await listExistingTables(log);
  const status = computeSetupStatus(MIGRATIONS.map((m) => m.table), LATEST_MIGRATION, tables, record);
  switch (status.state) {
    case 'READY':
      return `Qorren is set up on this site: all ${status.tablesTotal} tables are ready. No plant data is loaded yet.`;
    case 'FAILED':
      return `Qorren setup did not finish (${status.tablesReady} of ${status.tablesTotal} tables). A Jira admin can run it again from Jira settings > Apps > Qorren admin. Error: ${status.error ?? 'unknown'}`;
    default:
      return `Qorren is still setting up: ${status.tablesReady} of ${status.tablesTotal} tables are ready.`;
  }
}
