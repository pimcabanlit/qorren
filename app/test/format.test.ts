// Formatting for the plant screens (src/shared/format.ts).

import { describe, expect, it } from 'vitest';
import { formatKpi, formatPlantTime, formatWindow, formatQty, kpiLabel, plantTimeToUtc, tableLabel, utcToPlantTime } from '../src/shared/format';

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

  it('says a window in plain words: one day, across days, with no end, in the plant zone', () => {
    expect(formatWindow('2026-12-09 10:00:00', '2026-12-09 18:00:00', 'UTC')).toBe('Dec 9, 2026, 10 AM to 6 PM');
    expect(formatWindow('2026-11-16 11:20:00', '2026-12-08 18:00:00', 'UTC')).toBe('Nov 16, 2026, 11:20 AM to Dec 8, 2026, 6 PM');
    expect(formatWindow('2026-12-09 00:00:00', null, 'UTC')).toBe('from Dec 9, 2026, 12 AM, until further notice');
    expect(formatWindow('2026-12-09 02:00:00', '2026-12-09 10:00:00', 'Asia/Manila')).toBe('Dec 9, 2026, 10 AM to 6 PM');
    expect(formatWindow('2026-12-09 10:00:00', '2026-12-09 12:30:00')).toBe('Dec 9, 2026, 10 AM to 12:30 PM UTC');
  });

  it('names a raw table the way the screens do', () => {
    expect(tableLabel('raw_production_order')).toBe('Production orders');
    expect(tableLabel('something_else')).toBe('something_else');
  });

  it('turns a plant wall-clock time into the UTC text the resolvers take', () => {
    expect(plantTimeToUtc('2026-12-09', '06:30', 'Asia/Manila')).toBe('2026-12-08 22:30');
    expect(plantTimeToUtc('2026-12-09', '06:30', 'UTC')).toBe('2026-12-09 06:30');
    expect(plantTimeToUtc('2026-12-09', '06:30')).toBe('2026-12-09 06:30');
    expect(plantTimeToUtc('2026-07-01', '12:00', 'America/New_York')).toBe('2026-07-01 16:00');
    expect(plantTimeToUtc('2026-12-01', '12:00', 'America/New_York')).toBe('2026-12-01 17:00');
  });

  it('refuses an impossible date or time', () => {
    expect(plantTimeToUtc('2026-02-30', '06:00', 'UTC')).toBeUndefined();
    expect(plantTimeToUtc('2026-12-09', '25:00', 'UTC')).toBeUndefined();
    expect(plantTimeToUtc('', '06:00', 'UTC')).toBeUndefined();
  });

  it('names and formats a KPI', () => {
    expect(kpiLabel('LATE_ORDERS')).toBe('Late orders');
    expect(kpiLabel('SOMETHING')).toBe('SOMETHING');
    expect(formatKpi('1920.0000', 'MINUTES')).toBe('1,920 min');
    expect(formatKpi('50.0000', 'PERCENT')).toBe('50%');
    expect(formatKpi('96.6667', 'PERCENT')).toBe('96.7%');
    expect(formatKpi('2.0000', 'QTY')).toBe('2');
    expect(formatKpi('1234.5000', 'COUNT')).toBe('1,234.5');
  });

  it("shows a stored UTC time as the plant's date and time for the pickers", () => {
    expect(utcToPlantTime('2026-12-08 22:30:00', 'Asia/Manila')).toEqual({ date: '2026-12-09', time: '06:30' });
    expect(utcToPlantTime('2026-12-08 22:30:00')).toEqual({ date: '2026-12-08', time: '22:30' });
    expect(utcToPlantTime('later', 'UTC')).toBeUndefined();
  });
});
