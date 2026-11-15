// Formatting for the plant screens (src/shared/format.ts).

import { describe, expect, it } from 'vitest';
import { formatPlantTime, formatQty, tableLabel } from '../src/shared/format';

describe('formatting', () => {
  it('drops trailing zeros from DECIMAL text without rounding', () => {
    expect(formatQty('20.0000')).toBe('20');
    expect(formatQty('1.2360')).toBe('1.236');
    expect(formatQty('120')).toBe('120');
    expect(formatQty('-7.5000')).toBe('-7.5');
  });

  it("shows a stored UTC time in the plant's time zone", () => {
    expect(formatPlantTime('2026-12-08 22:30:00', 'Asia/Manila')).toBe('Dec 9, 2026, 06:30');
    expect(formatPlantTime('2026-12-08 06:00:00', 'UTC')).toBe('Dec 8, 2026, 06:00');
  });

  it('falls back to UTC, and says so, for a missing or unknown zone', () => {
    expect(formatPlantTime('2026-12-08 06:00:00')).toBe('Dec 8, 2026, 06:00 UTC');
    expect(formatPlantTime('2026-12-08 06:00:00', 'Mars/Base')).toBe('Dec 8, 2026, 06:00 UTC');
    expect(formatPlantTime(undefined, 'UTC')).toBe('');
  });

  it('names a raw table the way the screens do', () => {
    expect(tableLabel('raw_production_order')).toBe('Production orders');
    expect(tableLabel('something_else')).toBe('something_else');
  });
});
