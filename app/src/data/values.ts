// Turns one CSV text value into the typed value its raw column stores. A value that cannot be stored
// in the column (not a number, not a real date, too long) is reported here, before anything is
// written, because the raw tables are typed and would refuse it.

import { formatDecimal, integerDigits, parseDecimal } from './decimal';
import type { ColumnSpec, ColumnType } from './tables';

/** A typed value: text, a whole number, a decimal string (`12.5000`), a date or datetime string, a boolean. */
export type CellValue = string | number | boolean | null;

export type ParseOutcome = { ok: true; value: CellValue } | { ok: false; reason: string };

const INT_MIN = -2_147_483_648;
const INT_MAX = 2_147_483_647;

function isRealDate(year: number, month: number, day: number): boolean {
  if (year < 1000 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** `2026-12-08`, checked to be a real calendar date. */
export function parseDate(text: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return undefined;
  if (!isRealDate(Number(m[1]), Number(m[2]), Number(m[3]))) return undefined;
  return text;
}

/**
 * A point in time, returned as UTC `YYYY-MM-DD HH:MM:SS`. Accepts `2026-12-08 06:00`,
 * `2026-12-08T06:00:00`, `2026-12-08T06:00:00Z` and `2026-12-08T14:00:00+08:00`. Without a zone the
 * time is taken as UTC, which is how Qorren stores every point in time.
 */
export function parseDateTime(text: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/.exec(text);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s = '00', zone] = m;
  if (!isRealDate(Number(y), Number(mo), Number(d))) return undefined;
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return undefined;
  let ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (zone && zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const [zh, zm] = zone.slice(1).split(':').map(Number);
    if (zh > 14 || zm > 59) return undefined;
    ms -= sign * (zh * 60 + zm) * 60_000;
  }
  return sqlDateTime(ms);
}

/** MySQL DATETIME text for a UTC time in milliseconds. */
export function sqlDateTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** Milliseconds for a stored UTC DATETIME (`YYYY-MM-DD HH:MM:SS`, any fraction ignored). */
export function dateTimeMs(value: string): number {
  return Date.parse(`${value.slice(0, 19).replace(' ', 'T')}Z`);
}

const TRUE_WORDS = new Set(['true', '1', 'yes', 'y']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'n']);

function parseTyped(text: string, type: ColumnType): ParseOutcome {
  switch (type.kind) {
    case 'text':
      if (type.max === 65_535 ? Buffer.byteLength(text, 'utf8') > type.max : [...text].length > type.max) {
        return { ok: false, reason: `is longer than ${type.max} characters` };
      }
      return { ok: true, value: text };
    case 'char':
      if ([...text].length > type.length) return { ok: false, reason: `must be at most ${type.length} characters` };
      return { ok: true, value: text };
    case 'int': {
      if (!/^[+-]?\d+$/.test(text)) return { ok: false, reason: 'is not a whole number' };
      const n = Number(text);
      if (n < INT_MIN || n > INT_MAX) return { ok: false, reason: 'is too large' };
      return { ok: true, value: n };
    }
    case 'decimal': {
      const value = parseDecimal(text, type.scale);
      if (value === undefined) {
        return { ok: false, reason: `is not a number with at most ${type.scale} decimal places` };
      }
      if (integerDigits(value) > type.precision - type.scale) return { ok: false, reason: 'is too large' };
      return { ok: true, value: formatDecimal(value) };
    }
    case 'date': {
      const value = parseDate(text);
      return value ? { ok: true, value } : { ok: false, reason: 'is not a date written as YYYY-MM-DD' };
    }
    case 'datetime': {
      const value = parseDateTime(text);
      return value
        ? { ok: true, value }
        : { ok: false, reason: 'is not a date and time written as YYYY-MM-DD HH:MM (UTC)' };
    }
    case 'bool': {
      const lower = text.toLowerCase();
      if (TRUE_WORDS.has(lower)) return { ok: true, value: true };
      if (FALSE_WORDS.has(lower)) return { ok: true, value: false };
      return { ok: false, reason: 'is not true or false' };
    }
  }
}

/** An empty value is null; a required column's emptiness is reported by the caller. */
export function parseCell(text: string | undefined, column: ColumnSpec): ParseOutcome {
  if (text === undefined || text === '') return { ok: true, value: null };
  return parseTyped(text, column.type);
}

/** The canonical text of a typed value, used to build natural keys the same way for every file. */
export function keyText(value: CellValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}
