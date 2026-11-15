// Times in the engine are whole minutes since the Unix epoch, UTC. These helpers convert to and from
// the `YYYY-MM-DD HH:MM:SS` text Forge SQL uses for DATETIME. They never read the current time: the
// horizon is an input, so the same data always gives the same schedule.

import type { Minutes } from './types';

const MS_PER_MINUTE = 60_000;

/** Minutes for a stored UTC DATETIME (`YYYY-MM-DD HH:MM[:SS]`, also with `T`). Seconds are dropped. */
export function toMinutes(value: string): Minutes {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(value);
  if (!m) throw new Error(`Not a date and time: ${value}`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Math.floor(ms / MS_PER_MINUTE);
}

/** DATETIME text (`YYYY-MM-DD HH:MM:SS`, UTC) for minutes. */
export function sqlTime(minutes: Minutes): string {
  return new Date(minutes * MS_PER_MINUTE).toISOString().slice(0, 19).replace('T', ' ');
}

/** `2026-12-08 14:00 UTC`, for descriptions written by the engine. */
export function timeText(minutes: Minutes): string {
  return `${sqlTime(minutes).slice(0, 16)} UTC`;
}

/** Minutes two half-open intervals [a1, a2) and [b1, b2) share. */
export function overlap(a1: Minutes, a2: Minutes, b1: Minutes, b2: Minutes): number {
  return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
}

/** `1,080 minutes` style number text for messages. */
export function minutesText(n: number): string {
  return `${n.toLocaleString('en-US')} minute${n === 1 ? '' : 's'}`;
}
