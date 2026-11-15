// Small helpers shared by the planning layer: reading values back from Forge SQL rows and checking
// values that arrive from the screens.

import { formatDecimal, parseDecimal, type Decimal4 } from '../data/decimal';
import { sqlTime, toMinutes } from '../engine/time';
import type { Minutes } from '../engine/types';

export type Row = Record<string, unknown>;

export const text = (v: unknown): string => String(v ?? '');
export const optText = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

/** A DATETIME as Forge SQL returns it (`YYYY-MM-DD HH:MM:SS`), or a Date from a driver. */
export function timeText(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 19).replace('T', ' ');
  return text(v).slice(0, 19).replace('T', ' ');
}

export const optTimeText = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : timeText(v));

/** `YYYY-MM-DD HH:MM:SS` for a JavaScript date, as stored. */
export function nowText(now: Date): string {
  return now.toISOString().slice(0, 19).replace('T', ' ');
}

/** A UTC time from a screen, `YYYY-MM-DD HH:MM` (seconds allowed), as minutes; undefined if not a real time. */
export function parseTime(value: unknown): Minutes | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(value)) return undefined;
  const minutes = toMinutes(value);
  // Date.UTC rolls 2026-02-30 over into March; a real time formats back to itself.
  return sqlTime(minutes).slice(0, 16) === value.replace('T', ' ').slice(0, 16) ? minutes : undefined;
}

/** A positive quantity from a screen with at most 4 decimal places that fits DECIMAL(18,4). */
export function parsePositiveQty(value: unknown): Decimal4 | undefined {
  if (typeof value !== 'string') return undefined;
  const qty = parseDecimal(value.trim());
  if (qty === undefined || qty <= 0n || qty >= 10n ** 18n) return undefined;
  return qty;
}

export const qtyText = (qty: Decimal4): string => formatDecimal(qty);

/** Whole number in [min, max], or undefined. */
export function parseWhole(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** An ID from a screen: a non-empty string of at most 64 characters, or undefined. */
export function parseId(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value.length <= 64 ? value : undefined;
}
