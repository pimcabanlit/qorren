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

/** The parts of a stored UTC time in `zone`: `Dec 9, 2026` and `10 AM` (or `11:20 AM`). */
function plainParts(utc: string, zone: string): { day: string; time: string } | null {
  const ms = Date.parse(`${utc.slice(0, 19).replace(' ', 'T')}Z`);
  if (Number.isNaN(ms)) return null;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const hour = get('hour');
  const minute = get('minute');
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const time = `${h12}${minute === 0 ? '' : `:${String(minute).padStart(2, '0')}`} ${hour < 12 ? 'AM' : 'PM'}`;
  return { day: `${MONTHS[get('month') - 1]} ${get('day')}, ${get('year')}`, time };
}

/**
 * A window of stored UTC times in plain words, in `timeZone`: `Dec 9, 2026, 10 AM to 6 PM` on one day,
 * `Nov 16, 2026, 11:20 AM to Dec 8, 2026, 6 PM` across days, `from Dec 9, 2026, 10 AM, until further
 * notice` with no end. Says UTC when the zone is unknown or not given.
 */
export function formatWindow(startUtc: string, endUtc: string | null, timeZone?: string): string {
  const zone = timeZone && isTimeZone(timeZone) ? timeZone : undefined;
  const suffix = zone ? '' : ' UTC';
  const start = plainParts(startUtc, zone ?? 'UTC');
  if (!start) return startUtc;
  if (endUtc === null) return `from ${start.day}, ${start.time}${suffix}, until further notice`;
  const end = plainParts(endUtc, zone ?? 'UTC');
  if (!end) return `${start.day}, ${start.time}${suffix}`;
  return end.day === start.day ? `${start.day}, ${start.time} to ${end.time}${suffix}` : `${start.day}, ${start.time} to ${end.day}, ${end.time}${suffix}`;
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

/**
 * A wall-clock time in `timeZone` (`YYYY-MM-DD`, `HH:MM`) as the UTC text the resolvers take
 * (`YYYY-MM-DD HH:MM`); undefined when the date or time is not valid. A time skipped by a daylight
 * saving change moves forward by the gap; an ambiguous one takes the earlier instant.
 */
export function plantTimeToUtc(date: string, time: string, timeZone?: string): string | undefined {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})/.exec(time);
  if (!d || !t) return undefined;
  const wall = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 16) !== `${date}T${t[1]}:${t[2]}`) return undefined;
  const zone = timeZone && isTimeZone(timeZone) ? timeZone : 'UTC';
  // The offset at the guess, then at the corrected instant (two steps settle any zone's rules).
  let utc = wall - offsetMs(wall, zone);
  utc = wall - offsetMs(utc, zone);
  return new Date(utc).toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * A stored UTC time as the plant's wall-clock date and time (`YYYY-MM-DD`, `HH:MM`), the values the
 * date and time pickers take; undefined when the text is not a time.
 */
export function utcToPlantTime(utc: string | undefined, timeZone?: string): { date: string; time: string } | undefined {
  if (!utc) return undefined;
  const ms = Date.parse(`${utc.slice(0, 19).replace(' ', 'T')}Z`);
  if (Number.isNaN(ms)) return undefined;
  const zone = timeZone && isTimeZone(timeZone) ? timeZone : 'UTC';
  const wall = new Date(Math.floor(ms / 60_000) * 60_000 + offsetMs(ms, zone)).toISOString();
  return { date: wall.slice(0, 10), time: wall.slice(11, 16) };
}

/** The UTC instant's wall-clock time in `zone` minus the instant itself, in milliseconds. */
function offsetMs(instant: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return asUtc - Math.floor(instant / 60_000) * 60_000;
}

const KPI_LABELS: Record<string, string> = {
  ON_TIME_RATE: 'Orders on time',
  TOTAL_LATENESS: 'Total lateness',
  LATE_ORDERS: 'Late orders',
  UTILIZATION: 'Machine use',
  CHANGEOVER_TIME: 'Changeover time',
  OPS_MOVED: 'Operations moved',
  START_SHIFT_MINUTES: 'Start times shifted',
  SAFETY_BREACH_QTY: 'Below safety stock',
};

/** `LATE_ORDERS` → `Late orders`. */
export function kpiLabel(name: string): string {
  return KPI_LABELS[name] ?? name;
}

const FIGURE_LABELS: Record<string, string> = {
  priority: 'Priority',
  customer_priority: 'Customer priority',
  lateness_minutes: 'Lateness',
  short_qty: 'Short',
  remaining_qty: 'Quantity to make',
  rank: 'Rank',
  error_count: 'Errors',
  warning_count: 'Warnings',
};

/** The name of a figure an agent action returned, in words: `LATE_ORDERS` → `Late orders`, `short_qty` → `Short`. */
export function figureLabel(name: string): string {
  const known = KPI_LABELS[name] ?? FIGURE_LABELS[name];
  if (known) return known;
  const words = name.replace(/_/g, ' ').trim().toLowerCase();
  return words === '' ? name : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** A KPI value for the screen: `50%`, `96.7%`, `1,920 min`, `2`. Percentages round to one decimal place. */
export function formatKpi(value: string, unit: string): string {
  let qty = formatQty(value);
  if (unit === 'PERCENT' && /^-?\d+(\.\d+)?$/.test(qty)) qty = formatQty((Math.round(Number(qty) * 10) / 10).toFixed(1));
  const [whole, fraction] = qty.split('.');
  const grouped = `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''}`;
  if (unit === 'PERCENT') return `${grouped}%`;
  if (unit === 'MINUTES') return `${grouped} min`;
  return grouped;
}
