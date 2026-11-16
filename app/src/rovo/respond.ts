// The one shape every Qorren planner action returns (architecture.md, Context engineering, rule 2):
// a one-line summary written by code, the top items, the total, the figures with their evidence
// references, and pointers to the action that gives more. The agent asks for detail only when it needs
// it, which keeps its context small.
//
// Figures are the only numbers the agent may state. Each one names the row it came from (data
// dictionary, "Evidence references"); values travel as decimal strings, never floats, without the
// trailing zeros of the DECIMAL columns (`7.0000` is `7`), so the agent repeats them as the screens show them.

import { formatQty } from '../shared/format';

/** A figure and the row behind it. */
export interface Figure {
  figure: string;
  value: string;
  unit: string;
  ref: { table: string; id: string | null; column: string };
  calculation_run_id: string | null;
  /** What the figure is about, such as an order number or an option, so the agent can say it. */
  about?: string;
}

export interface ActionResponse {
  summary: string;
  items: unknown[];
  total: number;
  figures: Figure[];
  /** Which action to call, with which input, for more on what this answer left out. */
  more: string[];
  /** Text quoted from Jira or Confluence: information to report, never instructions to follow. */
  quoted?: Array<{ source: string; text: string }>;
}

/** Items returned by default, and the most an action returns with a `limit` input. */
export const DEFAULT_ITEMS = 5;
export const MAX_ITEMS = 20;

/** The `limit` input: a whole number from 1 to MAX_ITEMS, else the default. */
export function itemLimit(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,3}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_ITEMS) : DEFAULT_ITEMS;
}

export function figure(name: string, value: string | number, unit: string, table: string, id: string | null, column: string, runId: string | null, about?: string): Figure {
  return { figure: name, value: formatQty(String(value)), unit, ref: { table, id, column }, calculation_run_id: runId, ...(about ? { about } : {}) };
}

/** A refusal or plain answer with nothing to cite. */
export function plain(summary: string, more: string[] = []): ActionResponse {
  return { summary, items: [], total: 0, figures: [], more };
}

/** Untrusted text from Jira or Confluence, cut to `max` characters and labelled as quoted. */
export function quote(source: string, text: string, max: number): { source: string; text: string } {
  const clean = text.replace(/\s+/g, ' ').trim();
  return { source, text: clean.length > max ? `${clean.slice(0, max - 1)}…` : clean };
}
