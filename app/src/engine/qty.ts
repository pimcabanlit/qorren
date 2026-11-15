// Exact arithmetic on Decimal4 quantities (BigInt counts of 1/10,000), for the engine. Products of two
// DECIMAL(18,4) values have 8 decimal places; the engine rounds requirements UP to 4 places, so a
// requirement is never understated, and rounds percentages half up.

import { formatDecimal, type Decimal4 } from '../data/decimal';

export const UNIT: Decimal4 = 10_000n;

/** Whole units as a Decimal4: 3 → 3.0000. */
export function units(n: number): Decimal4 {
  return BigInt(n) * UNIT;
}

/** ceil(n / d) for n ≥ 0 and d > 0. */
export function ceilDiv(n: bigint, d: bigint): bigint {
  if (n <= 0n) return n / d;
  return (n + d - 1n) / d;
}

/** a × b, rounded up to 4 decimal places. Both are non-negative quantities. */
export function mulUp(a: Decimal4, b: Decimal4): Decimal4 {
  return ceilDiv(a * b, UNIT);
}

/** qty × quantity per × (1 + scrap), rounded up to 4 decimal places. */
export function withScrap(qty: Decimal4, quantityPer: Decimal4, scrapFactor: Decimal4): Decimal4 {
  return ceilDiv(qty * quantityPer * (UNIT + scrapFactor), UNIT * UNIT);
}

/**
 * Run minutes: ceil(run minutes per unit × quantity ÷ efficiency), in whole minutes. An efficiency of
 * 0 or less can't come from core (the import rejects it); it is treated as 1 so the engine never
 * divides by zero.
 */
export function runMinutes(perUnit: Decimal4, qty: Decimal4, efficiency: Decimal4): number {
  const eff = efficiency > 0n ? efficiency : UNIT;
  const minutes = ceilDiv(perUnit * qty, eff * UNIT);
  return Number(minutes > 0n ? minutes : 0n);
}

/** part ÷ whole × 100 as a Decimal4, half up; 0 when whole is 0. */
export function percent(part: number | bigint, whole: number | bigint): Decimal4 {
  const p = BigInt(part);
  const w = BigInt(whole);
  if (w === 0n) return 0n;
  // part × 100 × 10,000 ÷ whole, rounded half up (both are non-negative here).
  return (p * 100n * UNIT * 2n + w) / (2n * w);
}

export function minQty(a: Decimal4, b: Decimal4): Decimal4 {
  return a < b ? a : b;
}

export function maxQty(a: Decimal4, b: Decimal4): Decimal4 {
  return a > b ? a : b;
}

export function sumQty(values: Iterable<Decimal4>): Decimal4 {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

/** `7.0000` → `7`, `24.7200` → `24.72`, for messages. */
export function qtyText(value: Decimal4): string {
  return formatDecimal(value).replace(/\.?0+$/, '');
}
