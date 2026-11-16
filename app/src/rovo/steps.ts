// The agent step log (data dictionary, system_agent_step): one row per Qorren planner action call, so
// Qorren can show what the agent did and check the numbers in its saved summary against the figures it
// was given. Only Qorren's own action calls are logged; the chat stays in Rovo.
//
// Each step is one INSERT, safe on its own. Rows are kept 90 days: writing a step also removes up to
// CLEANUP_BATCH rows older than that, in one bounded DELETE (no scheduled trigger).

import { insertRows, select, type Execute } from '../data/db';
import { newId } from '../data/ids';
import { nowText, optText, text, timeText, type Row } from '../planning/values';
import type { AgentActivity } from '../shared/planning';
import { AllowedNumbers, checkNumbers, numberValues, type CheckedText } from './numbers';
import { changesInWords } from './changes';
import type { Figure } from './respond';
import { traceNumbers, type EvidenceStep } from './trace';

export const STEP_RETENTION_DAYS = 90;
const CLEANUP_BATCH = 100;
/** TEXT holds 65,535 bytes; figures past this are left out of the log (the count says so). */
const FIGURES_JSON_MAX = 60_000;
export const AGENT_TEXT_MAX = 4_000;
/** Numbers kept per step in numbers_json. */
const NUMBERS_MAX = 2_000;
/** A planner's steps that were not about one disruption (such as get-order-context) count toward a
 * summary's check when they came this long before it. */
export const LOOSE_STEP_WINDOW_MS = 2 * 3_600_000;

export type StepStatus = 'OK' | 'REJECTED' | 'ERROR';

export interface Step {
  plantId: string | null;
  disruptionId: string | null;
  accountId: string;
  actionKey: string;
  inputSummary: string | null;
  resultSummary: string;
  figures: Figure[];
  /** Every number in the answer, canonical (numbers.ts). */
  numbers?: string[];
  agentText?: string | null;
  status: StepStatus;
}

const COLUMNS = [
  'agent_step_id', 'plant_id', 'disruption_id', 'account_id', 'action_key', 'input_summary', 'result_summary', 'figures_json', 'agent_text', 'step_status',
  'created_at', 'numbers_json',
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
      step.numbers && step.numbers.length > 0 ? JSON.stringify(step.numbers.slice(0, NUMBERS_MAX)) : null,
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

/* --- The checked summary and the step list (Phase 4, task 8) ------------------------------------- */

export interface StepView {
  stepId: string;
  actionKey: string;
  accountId: string;
  inputSummary: string | null;
  resultSummary: string;
  status: StepStatus;
  createdAt: string;
}

export interface CheckedNote extends AgentNote, CheckedText {}

const STEP_FIELDS = 'agent_step_id, action_key, account_id, input_summary, result_summary, step_status, created_at';

const stepView = (r: Row): StepView => ({
  stepId: text(r.agent_step_id),
  actionKey: text(r.action_key),
  accountId: text(r.account_id),
  inputSummary: optText(r.input_summary),
  resultSummary: text(r.result_summary),
  status: text(r.step_status) as StepStatus,
  createdAt: timeText(r.created_at),
});

/** The newest steps on a disruption, newest first. */
export async function recentSteps(execute: Execute, disruptionId: string, limit = 25): Promise<StepView[]> {
  const rows = await select<Row>(
    execute,
    `SELECT ${STEP_FIELDS} FROM system_agent_step WHERE disruption_id = ? ORDER BY created_at DESC, agent_step_id DESC LIMIT ${Math.max(1, Math.min(100, Math.floor(limit)))}`,
    [disruptionId],
  );
  return rows.map(stepView);
}

/** The numbers some steps gave the agent: figures, numbers in their answers, and their inputs. */
export function allowedValuesFromRows(rows: Row[]): string[] {
  const values: string[] = [];
  for (const r of rows) {
    values.push(...parseList(r.figures_json).map((f) => (f && typeof f === 'object' && 'value' in f ? String((f as { value: unknown }).value) : '')).filter((v) => v !== ''));
    values.push(...parseList(r.numbers_json).filter((v): v is string => typeof v === 'string'));
    values.push(...numberValues([text(r.result_summary), optText(r.input_summary) ?? '']));
  }
  return values;
}

export const allowedFromRows = (rows: Row[]): AllowedNumbers => new AllowedNumbers(allowedValuesFromRows(rows));

function parseList(value: unknown): unknown[] {
  if (typeof value !== 'string' || value === '') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The steps whose numbers the agent had been given on a disruption up to a moment, newest first: every
 * step on that disruption, and the same planner's steps that were about no disruption (such as an
 * order's context) in the LOOSE_STEP_WINDOW_MS before.
 */
async function evidenceRows(execute: Execute, disruptionId: string, accountId: string, until: string): Promise<Row[]> {
  const from = nowText(new Date(Date.parse(`${until.replace(' ', 'T')}Z`) - LOOSE_STEP_WINDOW_MS));
  return select<Row>(
    execute,
    // A saved summary's own step is left out: its answer repeats the numbers that did not check.
    "SELECT agent_step_id, action_key, created_at, figures_json, numbers_json, result_summary, input_summary FROM system_agent_step WHERE step_status = 'OK' " +
      "AND action_key <> 'save-investigation-summary' AND created_at <= ? AND (disruption_id = ? OR (disruption_id IS NULL AND account_id = ? AND created_at >= ?)) " +
      'ORDER BY created_at DESC, agent_step_id DESC LIMIT 500',
    [until, disruptionId, accountId, from],
  );
}

/** The numbers the agent had been given on a disruption up to a moment (evidenceRows). */
export async function allowedNumbers(execute: Execute, disruptionId: string, accountId: string, until: string): Promise<AllowedNumbers> {
  return allowedFromRows(await evidenceRows(execute, disruptionId, accountId, until));
}

/** A step row as the trace reads it: the same numbers allowedValuesFromRows counts. */
export const evidenceStep = (r: Row): EvidenceStep => ({
  stepId: text(r.agent_step_id),
  actionKey: text(r.action_key),
  createdAt: timeText(r.created_at),
  figures: parseList(r.figures_json).flatMap((f) => (f && typeof f === 'object' && 'value' in f ? [asFigure(f as Record<string, unknown>)] : [])),
  numbers: parseList(r.numbers_json).filter((v): v is string => typeof v === 'string'),
  resultSummary: text(r.result_summary),
  inputSummary: optText(r.input_summary),
});

/** A logged figure, read defensively: the same value allowedValuesFromRows counts, whatever else is missing. */
function asFigure(f: Record<string, unknown>): Figure {
  const ref = f.ref && typeof f.ref === 'object' ? (f.ref as Record<string, unknown>) : {};
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    figure: str(f.figure),
    value: String(f.value),
    unit: str(f.unit),
    ref: { table: str(ref.table), id: typeof ref.id === 'string' ? ref.id : null, column: str(ref.column) },
    calculation_run_id: typeof f.calculation_run_id === 'string' ? f.calculation_run_id : null,
    ...(typeof f.about === 'string' ? { about: f.about } : {}),
  };
}

/** The latest saved summary on a disruption, with every number in it checked, and the steps it was checked against. */
export async function checkedNote(execute: Execute, disruptionId: string): Promise<(CheckedNote & { evidence: Row[] }) | null> {
  const note = await latestNote(execute, disruptionId);
  if (!note) return null;
  const evidence = await evidenceRows(execute, disruptionId, note.accountId, note.createdAt);
  return { ...note, ...checkNumbers(note.text, allowedFromRows(evidence)), evidence };
}

function summaryView(note: CheckedNote & { evidence: Row[] }): NonNullable<AgentActivity['summary']> {
  const traced = traceNumbers(note.text, note.evidence.map(evidenceStep));
  return {
    segments: note.segments,
    checked: note.checked,
    unchecked: note.unchecked,
    savedBy: note.accountId,
    savedAt: note.createdAt,
    sources: traced.sources,
    sourcesLeftOut: traced.leftOut,
  };
}

/** What the disruption screen and the Jira issue panel show of the agent: its checked summary and steps. */
export async function readAgentActivity(execute: Execute, disruptionId: string): Promise<AgentActivity> {
  const [note, steps] = await Promise.all([checkedNote(execute, disruptionId), recentSteps(execute, disruptionId)]);
  return {
    summary: note ? summaryView(note) : null,
    steps: steps.map((s) => ({
      stepId: s.stepId,
      actionKey: s.actionKey,
      accountId: s.accountId,
      // The disruption is the one on screen; its ID adds nothing there.
      input: s.inputSummary ? changesInWords(s.inputSummary.replace(/\bdisruption=\S+\s*/g, '')).trim() || null : null,
      result: s.resultSummary,
      status: s.status,
      createdAt: s.createdAt,
    })),
  };
}

/** One planner's steps in a time window [from, to), oldest first: what the agent test set scores. */
export async function stepsForAccount(execute: Execute, accountId: string, from: string, to: string): Promise<Row[]> {
  return select<Row>(
    execute,
    'SELECT action_key, step_status, result_summary, input_summary, figures_json, numbers_json, created_at FROM system_agent_step ' +
      'WHERE created_at >= ? AND created_at < ? AND account_id = ? ORDER BY created_at, agent_step_id LIMIT 100',
    [from, to, accountId],
  );
}
