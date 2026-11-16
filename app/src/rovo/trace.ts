// Where each number in the agent's saved summary came from (the "Where each number came from" list on the
// agent's work). The number check (numbers.ts) says whether a number is among what Qorren's actions
// returned; this says which step returned it, and, when it was one of the step's figures, which figure.
// Pure, so it is unit tested; steps.ts reads the steps.
//
// A number can match several steps and several figures: "1" is a priority, a rank and a count at once.
// So the figure shown is the best match by value first; then by the words of its clause (the summary
// text between commas, colons or brackets around the number) against the figure's name ("priority 1"
// → the priority figure, "0 late orders" → late orders); then by the words of its sentence against what
// the figure is about ("Option B (Earliest due date first) ... 0 late orders" → option B's); then the
// newest step. When no figure matches, the newest step whose answer or input holds the number is shown.
// This is a pointer for a reader to check, not a proof of what the agent meant: the screen says so.

import { figureLabel } from '../shared/format';
import type { AgentNumberSource } from '../shared/planning';
import { AllowedNumbers, numbersIn, numberValues, type NumberToken } from './numbers';
import type { Figure } from './respond';

/** The most numbers traced for one summary; the rest are counted. */
export const SOURCES_MAX = 60;
/** Characters of the summary shown before and after each number. */
const SHOWN_BEFORE = 36;
const SHOWN_AFTER = 24;
/** Words of the number's clause read on each side of it. */
const CLAUSE_WORDS = 4;

/** One step the agent was given numbers by, as steps.ts reads it from system_agent_step. */
export interface EvidenceStep {
  stepId: string;
  actionKey: string;
  createdAt: string;
  figures: Figure[];
  /** Every number in the step's full answer (numbers_json). */
  numbers: string[];
  resultSummary: string;
  inputSummary: string | null;
}

/** Words that say nothing about which figure is meant. */
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'its', 'this', 'that', 'from', 'are', 'was', 'but', 'all', 'not', 'has', 'have', 'option', 'options', 'run', 'runs', 'plan']);

/** The lower-case words of a text that can tell figures apart, three letters or more. */
export function significantWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

/** "rank" and "ranks" or "ranked", "minute" and "minutes": the same word give or take an ending. */
export function sameWord(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.startsWith(short) && long.length - short.length <= 2;
}

/** How many of a figure's own words appear among the words near a number, each counted once. */
const countShared = (own: string[], near: string[]) => [...new Set(own)].filter((w) => near.some((n) => sameWord(n, w))).length;

/** The words that name a figure: its name, its label and, for minutes, the units a summary may give them in ("18 hours"). */
const nameWords = (f: Figure) => significantWords(`${f.figure.replace(/_/g, ' ')} ${figureLabel(f.figure)} ${f.unit === 'MINUTES' ? 'minutes hours days weeks' : ''}`);

/** How well a figure fits a number: its name against the number's clause, then what it is about against its sentence. */
export function figureScore(f: Figure, near: { clause: string[]; sentence: string[] }): [number, number] {
  return [countShared(nameWords(f), near.clause), countShared(significantWords(f.about ?? ''), near.sentence)];
}

const better = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

/** A comma between two digits is part of a number ("1,080"), not the end of a clause. */
const isClauseBreak = (text: string, i: number) =>
  /[;:()\n]/.test(text[i]) || (text[i] === ',' && !(/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''))) || isSentenceBreak(text, i);
/** A full stop, question or exclamation mark before a space or the end, or a line break. */
const isSentenceBreak = (text: string, i: number) => text[i] === '\n' || (/[.!?]/.test(text[i]) && (i + 1 >= text.length || /\s/.test(text[i + 1])));

/** The text from just after the last break before `start` to just before the first break at or after `end`. */
function around(text: string, start: number, end: number, isBreak: (t: string, i: number) => boolean): [string, string] {
  let from = start;
  while (from > 0 && !isBreak(text, from - 1)) from -= 1;
  let to = end;
  while (to < text.length && !isBreak(text, to)) to += 1;
  return [text.slice(from, start), text.slice(end, to)];
}

/** The words that pick a figure for a number: its clause, up to CLAUSE_WORDS on each side, and its sentence. */
export function nearWords(text: string, token: Pick<NumberToken, 'start' | 'end'>): { clause: string[]; sentence: string[] } {
  const [before, after] = around(text, token.start, token.end, isClauseBreak);
  const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w !== '');
  const clause = [...words(before).slice(-CLAUSE_WORDS), ...words(after).slice(0, CLAUSE_WORDS)].join(' ');
  const [sBefore, sAfter] = around(text, token.start, token.end, isSentenceBreak);
  return { clause: significantWords(clause), sentence: significantWords(`${sBefore} ${sAfter}`) };
}

/** A step's numbers, ready to match: its figures, its one-line answer, its full answer and its input. */
interface PreparedStep {
  step: EvidenceStep;
  figures: Array<{ figure: Figure; allowed: AllowedNumbers }>;
  summary: AllowedNumbers;
  answer: AllowedNumbers;
  input: AllowedNumbers;
}

function prepare(step: EvidenceStep): PreparedStep {
  return {
    step,
    figures: step.figures.map((figure) => ({ figure, allowed: new AllowedNumbers([figure.value]) })),
    summary: new AllowedNumbers(numberValues([step.resultSummary])),
    answer: new AllowedNumbers(step.numbers),
    input: new AllowedNumbers(numberValues([step.inputSummary ?? ''])),
  };
}

function shown(text: string, token: NumberToken): Pick<AgentNumberSource, 'before' | 'number' | 'after'> {
  const from = Math.max(0, token.start - SHOWN_BEFORE);
  const to = Math.min(text.length, token.end + SHOWN_AFTER);
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  return {
    before: `${from > 0 ? '…' : ''}${flat(text.slice(from, token.start)).trimStart()}`,
    number: text.slice(token.start, token.end),
    after: `${flat(text.slice(token.end, to)).trimEnd()}${to < text.length ? '…' : ''}`,
  };
}

/** One number's source: the best-matching figure, else the newest step that returned it some other way. */
function sourceOf(text: string, token: NumberToken, steps: PreparedStep[]): AgentNumberSource['source'] {
  const near = nearWords(text, token);
  let best: { step: EvidenceStep; figure: Figure; score: [number, number] } | null = null;
  // Steps are newest first, so on equal scores the newest step's first matching figure is kept.
  for (const p of steps) {
    for (const f of p.figures) {
      if (!f.allowed.has(token)) continue;
      const score = figureScore(f.figure, near);
      if (!best || better(score, best.score)) best = { step: p.step, figure: f.figure, score };
    }
  }
  if (best) {
    const f = best.figure;
    return {
      stepId: best.step.stepId,
      actionKey: best.step.actionKey,
      createdAt: best.step.createdAt,
      via: 'FIGURE',
      figure: { name: f.figure, value: f.value, unit: f.unit, about: f.about ?? null, table: f.ref.table, runId: f.calculation_run_id },
    };
  }
  for (const p of steps) {
    const via = p.summary.has(token) ? 'SUMMARY' : p.answer.has(token) ? 'ANSWER' : p.input.has(token) ? 'INPUT' : null;
    if (via) return { stepId: p.step.stepId, actionKey: p.step.actionKey, createdAt: p.step.createdAt, via, figure: null };
  }
  return null;
}

/**
 * Every number in a summary, in order, with the step that returned it. `steps` are the ones its
 * number check counted (steps.ts, allowedNumbers), newest first.
 */
export function traceNumbers(text: string, steps: EvidenceStep[]): { sources: AgentNumberSource[]; leftOut: number } {
  const tokens = numbersIn(text);
  const prepared = steps.map(prepare);
  return {
    sources: tokens.slice(0, SOURCES_MAX).map((token) => ({ ...shown(text, token), source: sourceOf(text, token, prepared) })),
    leftOut: Math.max(0, tokens.length - SOURCES_MAX),
  };
}
