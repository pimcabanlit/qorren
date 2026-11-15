// Formatting for the plant screens, shared so it is unit tested: quantities from DECIMAL strings, and
// UTC times shown in the plant's time zone.

import { RAW_TABLE_LABELS, type RawTableName } from './data';

/** `20.0000` → `20`, `1.2360` → `1.236`. Works on the text, so no float rounding. */
export function formatQty(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A stored UTC time (`YYYY-MM-DD HH:MM:SS`) as `Dec 10, 2026, 06:00` in `timeZone`. Falls back to UTC
 * (and says so) when the zone is unknown or not given.
 */
export function formatPlantTime(utc: string | undefined, timeZone?: string): string {
  if (!utc) return '';
  const ms = Date.parse(`${utc.slice(0, 19).replace(' ', 'T')}Z`);
  if (Number.isNaN(ms)) return utc;
  const zone = timeZone && isTimeZone(timeZone) ? timeZone : undefined;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone ?? 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  const text = `${MONTHS[Number(get('month')) - 1]} ${Number(get('day'))}, ${get('year')}, ${get('hour')}:${get('minute')}`;
  return zone ? text : `${text} UTC`;
}

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    // An unknown zone throws a RangeError; that is the answer.
    return false;
  }
}

/** `raw_production_order` → `Production orders`; an unknown name is shown as it is. */
export function tableLabel(table: string): string {
  return (RAW_TABLE_LABELS as Record<string, string>)[table as RawTableName] ?? table;
}
