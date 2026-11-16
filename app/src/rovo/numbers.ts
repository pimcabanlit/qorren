// The number check (data dictionary, Evidence references): which numbers a text states, and whether
// each one is among the numbers Qorren's actions gave the agent. Pure, so it is unit tested, and the
// same rules run on a saved agent summary, on the agent's notes in the next brief and on a test-set
// answer.
//
// What counts as a number: quantities, counts, minutes, percentages, ranks ("1st"). What does not:
// plant codes and IDs (MO-1002, POL-3001, ASM-02, run 5c19..., run 2513..., page 65601), operation numbers ("op 20"), dates and
// times (2026-12-08 14:00, Dec 8, 06:00), a numbered list's markers ("1.") and number words ("two").
// A number is checked when it is one of the allowed numbers, its absolute value is, it is an allowed
// value rounded to fewer decimals (96.7 for 96.6667), or it is in hours, days or weeks and its minutes
// are allowed ("18 hours" for 1,080).

const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?';

/** Spans that hold digits but are not figures: dates, times, operation numbers, versions. */
const NOT_FIGURES: RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s?UTC|Z)?)?/g,
  /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?(?:AM|PM|am|pm))?/g,
  new RegExp(`\\b${MONTH}\\s\\d{1,2}(?!\\d)(?:st|nd|rd|th)?(?:,?\\s\\d{4})?`, 'g'),
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s${MONTH}(?:,?\\s\\d{4})?`, 'g'),
  new RegExp(`\\b${MONTH}\\s\\d{4}\\b`, 'g'),
  /\b(?:ops?|operations?)\.?\s+\d+(?:(?:\s*,\s*|\s+(?:and|&|or)\s+)(?:op\s+)?\d+)*/gi,
  /\bversion\s+\d+|\bv\d+(?:\.\d+)*\b/gi,
  /\bwhat-if\s+\d+/gi,
  /\bUTC[+-]\d{1,2}(?::\d{2})?/g,
  // Run IDs and Confluence page IDs, which may be all digits: "run 2513...", "runs f0e4..., 367b…",
  // "run 25139870", "page 65601".
  /\b[0-9a-f]{4,}(?:-[0-9a-f]+)*(?:\.{2,}|…)/gi,
  /\bruns?\s+(?:ID\s+)?[0-9a-f]{6,}\b/gi,
  /\bpages?\s+(?:ID\s+)?\d{4,}\b/gi,
  // A numbered list's markers ("1. MO-1002", "2) Option B"), as chat answers write them.
  /^[ \t>#*_-]*\d{1,2}[.)](?=\s)/gm,
];

const NUMBER = /-?\d[\d,]*(?:\.\d+)?/g;
const GROUPED = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const ORDINAL = /^(?:st|nd|rd|th)\b/;

export interface NumberToken {
  /** As written, such as `1,080` or `-7`. */
  raw: string;
  /** Canonical: no grouping commas, no trailing zeros (`1080`, `96.667`, `-7`). */
  value: string;
  start: number;
  end: number;
  /** What follows the number, for hours and days. */
  unit: 'HOURS' | 'DAYS' | 'WEEKS' | null;
}

/** `1,080.500` → `1080.5`; `7.0000` → `7`; `-0` → `0`. */
export function canonical(raw: string): string {
  let s = raw.replace(/,/g, '');
  if (s.includes('.')) s = s.replace(/\.?0+$/, '');
  if (s === '-0' || s === '') s = '0';
  return s.replace(/^(-?)0+(?=\d)/, '$1');
}

function masked(text: string): string {
  let out = text;
  for (const re of NOT_FIGURES) out = out.replace(re, (m) => ' '.repeat(m.length));
  return out;
}

/** The numbers a text states, in order. */
export function numbersIn(text: string): NumberToken[] {
  const source = masked(text);
  const tokens: NumberToken[] = [];
  for (const m of source.matchAll(NUMBER)) {
    let raw = m[0];
    const start = m.index ?? 0;
    // A hyphen after a letter or digit is part of a code (MO-1002, ASM-02), not a minus sign.
    if (raw.startsWith('-') && start > 0 && /[A-Za-z0-9_]/.test(source[start - 1])) continue;
    if (start > 0 && /[A-Za-z0-9_#.]/.test(source[start - 1])) continue;
    raw = raw.replace(/,+$/, '');
    if (raw.includes(',') && !GROUPED.test(raw)) {
      // "3,4" or "10,20": a list, not a grouped number. Take the first part; the rest match again below.
      raw = raw.split(',')[0];
    }
    const end = start + raw.length;
    const after = source.slice(end);
    if (/^[A-Za-z]/.test(after) && !ORDINAL.test(after)) continue;
    if (/^-[A-Za-z0-9]/.test(after)) continue;
    if (raw === '-' || raw === '') continue;
    const unit = /^\s*(?:hours?|hrs?|h)\b/i.test(after) ? 'HOURS' : /^\s*days?\b/i.test(after) ? 'DAYS' : /^\s*weeks?\b/i.test(after) ? 'WEEKS' : null;
    tokens.push({ raw, value: canonical(raw), start, end, unit });
  }
  // A list such as "10,20" left its later parts out above; pick them up.
  return dedupeByStart([...tokens, ...listTails(source, tokens)]);
}

function listTails(source: string, tokens: NumberToken[]): NumberToken[] {
  const out: NumberToken[] = [];
  for (const t of tokens) {
    let i = t.end;
    while (source[i] === ',' && /\d/.test(source[i + 1] ?? '')) {
      const m = /^\d+(?:\.\d+)?/.exec(source.slice(i + 1));
      if (!m) break;
      const start = i + 1;
      out.push({ raw: m[0], value: canonical(m[0]), start, end: start + m[0].length, unit: null });
      i = start + m[0].length;
    }
  }
  return out;
}

function dedupeByStart(tokens: NumberToken[]): NumberToken[] {
  const seen = new Set<number>();
  return tokens.filter((t) => (seen.has(t.start) ? false : (seen.add(t.start), true))).sort((a, b) => a.start - b.start);
}

/** Every canonical number in some texts, for the allowed set. */
export function numberValues(texts: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const n of numbersIn(t)) out.add(n.value);
  return [...out];
}

/** The strings and numbers anywhere inside a value (an action's items), keys left out. */
export function textsIn(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8) return out;
  if (typeof value === 'string') out.push(value);
  else if (typeof value === 'number' && Number.isFinite(value)) out.push(String(value));
  else if (Array.isArray(value)) for (const v of value) textsIn(v, out, depth + 1);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) textsIn(v, out, depth + 1);
  return out;
}

export class AllowedNumbers {
  private readonly exact: Set<string>;
  private readonly decimals: number[];

  constructor(values: Iterable<string>) {
    this.exact = new Set<string>();
    this.decimals = [];
    for (const v of values) {
      const c = canonical(v.replace(/^-/, ''));
      if (!/^\d+(?:\.\d+)?$/.test(c)) continue;
      this.exact.add(c);
      if (c.includes('.')) this.decimals.push(Number(c));
    }
  }

  get size(): number {
    return this.exact.size;
  }

  has(token: Pick<NumberToken, 'value' | 'unit'>): boolean {
    const abs = token.value.replace(/^-/, '');
    if (this.exact.has(abs)) return true;
    const n = Number(abs);
    if (!Number.isFinite(n)) return false;
    const factor = token.unit === 'HOURS' ? 60 : token.unit === 'DAYS' ? 1_440 : token.unit === 'WEEKS' ? 10_080 : null;
    if (factor !== null && this.exact.has(canonical(String(Math.round(n * factor * 1e6) / 1e6)))) return true;
    // A rounding of an allowed value: 96.7 or 97 for 96.6667.
    const places = abs.includes('.') ? abs.split('.')[1].length : 0;
    return this.decimals.some((v) => Number(v.toFixed(places)) === n);
  }
}

export interface CheckedSegment {
  text: string;
  /** Set on a number that is not among the allowed numbers. */
  unchecked?: true;
}

export interface CheckedText {
  segments: CheckedSegment[];
  /** Numbers found among the allowed ones. */
  checked: number;
  /** Numbers that are not, as written, in order of appearance (each once). */
  unchecked: string[];
}

/** Splits a text at the numbers it states and marks the ones that are not allowed. */
export function checkNumbers(text: string, allowed: AllowedNumbers): CheckedText {
  const segments: CheckedSegment[] = [];
  const unchecked: string[] = [];
  let checked = 0;
  let at = 0;
  for (const t of numbersIn(text)) {
    if (allowed.has(t)) {
      checked += 1;
      continue;
    }
    if (t.start > at) segments.push({ text: text.slice(at, t.start) });
    segments.push({ text: text.slice(t.start, t.end), unchecked: true });
    if (!unchecked.includes(t.raw)) unchecked.push(t.raw);
    at = t.end;
  }
  if (at < text.length) segments.push({ text: text.slice(at) });
  return { segments, checked, unchecked };
}
