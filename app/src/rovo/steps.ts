// The agent step log (data dictionary, system_agent_step): one row per Qorren planner action call, so
// Qorren can show what the agent did and check the numbers in its saved summary against the figures it
// was given. Only Qorren's own action calls are logged; the chat stays in Rovo.
//
// Each step is one INSERT, safe on its own. Rows are kept 90 days: writing a step also removes up to
// CLEANUP_BATCH rows older than that, in one bounded DELETE (no scheduled trigger).

import { insertRows, select, type Execute } from '../data/db';
import { newId } from '../data/ids';
import { nowText, optText, text, timeText, type Row } from '../planning/values';
import type { Figure } from './respond';

export const STEP_RETENTION_DAYS = 90;
const CLEANUP_BATCH = 100;
/** TEXT holds 65,535 bytes; figures past this are left out of the log (the count says so). */
const FIGURES_JSON_MAX = 60_000;
export const AGENT_TEXT_MAX = 4_000;

export type StepStatus = 'OK' | 'REJECTED' | 'ERROR';

export interface Step {
  plantId: string | null;
  disruptionId: string | null;
  accountId: string;
  actionKey: string;
  inputSummary: string | null;
  resultSummary: string;
  figures: Figure[];
  agentText?: string | null;
  status: StepStatus;
}

const COLUMNS = [
  'agent_step_id', 'plant_id', 'disruption_id', 'account_id', 'action_key', 'input_summary', 'result_summary', 'figures_json', 'agent_text', 'step_status',
  'created_at',
] as const;

/** Figures as JSON that fits the column: whole figures only, dropped from the end. */
export function figuresJson(figures: Figure[]): string | null {
  if (figures.length === 0) return null;
  let kept = figures;
  let json = JSON.stringify(kept);
  while (Buffer.byteLength(json, 'utf8') > FIGURES_JSON_MAX && kept.length > 0) {
    kept = kept.slice(0, Math.floor(kept.length * 0.8));
    json = JSON.stringify(kept);
  }
  return json;
}

/** Writes the step, then clears a batch of steps past the retention period. */
export async function logStep(execute: Execute, step: Step, now: Date): Promise<string> {
  const id = newId();
  await insertRows(execute, 'system_agent_step', COLUMNS, [
    [
      id,
      step.plantId,
      step.disruptionId,
      step.accountId.slice(0, 128),
      step.actionKey.slice(0, 64),
      step.inputSummary === null ? null : step.inputSummary.slice(0, 1_000),
      step.resultSummary.slice(0, 1_000),
      figuresJson(step.figures),
      step.agentText ? step.agentText.slice(0, AGENT_TEXT_MAX) : null,
      step.status,
      nowText(now),
    ],
  ]);
  // The clean-up is housekeeping: if it fails, the step is still written and the next one tries again.
  const cutoff = nowText(new Date(now.getTime() - STEP_RETENTION_DAYS * 24 * 3_600_000));
  try {
    await execute(`DELETE FROM system_agent_step WHERE created_at < ? ORDER BY created_at LIMIT ${CLEANUP_BATCH}`, [cutoff]);
  } catch (error) {
    console.error(`[qorren-rovo] Old steps not cleared: ${error instanceof Error ? error.message : String(error)}`);
  }
  return id;
}

export interface AgentNote {
  text: string;
  accountId: string;
  createdAt: string;
}

/** The newest summary the agent saved for a disruption: its notes for the next conversation. */
export async function latestNote(execute: Execute, disruptionId: string): Promise<AgentNote | null> {
  const [row] = await select<Row>(
    execute,
    "SELECT agent_text, account_id, created_at FROM system_agent_step WHERE disruption_id = ? AND action_key = 'save-investigation-summary' AND step_status = 'OK' " +
      'AND agent_text IS NOT NULL ORDER BY created_at DESC, agent_step_id DESC LIMIT 1',
    [disruptionId],
  );
  if (!row || optText(row.agent_text) === null) return null;
  return { text: text(row.agent_text), accountId: text(row.account_id), createdAt: timeText(row.created_at) };
}
