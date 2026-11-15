// Exact decimal arithmetic for quantities, without floats. Forge SQL returns DECIMAL columns as
// strings, and the data dictionary says quantities are never turned into JavaScript numbers for
// arithmetic. Values are held as BigInt counts of 1/10,000 (the scale of DECIMAL(18,4)), which is all
// the import needs: add, subtract, compare and format. The engine (Phase 3) may bring a fuller library.

/** A decimal number with 4 decimal places, as a count of ten-thousandths. */
export type Decimal4 = bigint;

const SCALE = 4;
const FACTOR = 10n ** BigInt(SCALE);

/**
 * Parses a plain decimal such as `12`, `-0.5` or `3.1416`. Returns undefined for anything else,
 * including exponents, thousands separators and more than `scale` decimal places (never rounded).
 */
export function parseDecimal(text: string, scale = SCALE): Decimal4 | undefined {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text) ?? /^([+-]?)()\.(\d+)$/.exec(text);
  if (!m) return undefined;
  const [, sign, whole] = m;
  let fraction = m[3] ?? '';
  if (fraction.length > scale) return undefined;
  // Beyond 4 places only zeros are allowed (DECIMAL(12,4) read back as more places, for example).
  if (fraction.length > SCALE) {
    if (!/^0*$/.test(fraction.slice(SCALE))) return undefined;
    fraction = fraction.slice(0, SCALE);
  }
  const digits = BigInt((whole || '0') + fraction.padEnd(SCALE, '0'));
  return sign === '-' ? -digits : digits;
}

/** Number of digits before the decimal point, for DECIMAL(p,s) range checks. */
export function integerDigits(value: Decimal4): number {
  const whole = (value < 0n ? -value : value) / FACTOR;
  return whole === 0n ? 0 : whole.toString().length;
}

/** Formats as a DECIMAL string with 4 places, such as `24.0000` or `-7.5000`. */
export function formatDecimal(value: Decimal4): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / FACTOR;
  const fraction = (abs % FACTOR).toString().padStart(SCALE, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/** Reads a DECIMAL value as Forge SQL returns it (a string), or a number from a test double. */
export function fromSql(value: unknown): Decimal4 {
  const text = typeof value === 'number' ? String(value) : String(value ?? '');
  const parsed = parseDecimal(text, 30);
  if (parsed === undefined) throw new Error(`Not a decimal value: ${text}`);
  return parsed;
}

export const ZERO: Decimal4 = 0n;

export function maxDecimal(a: Decimal4, b: Decimal4): Decimal4 {
  return a > b ? a : b;
}
