// The CSV reader, typed values and exact decimals the import is built on.

import { describe, expect, it } from 'vitest';
import { CsvSyntaxError, parseCsv } from '../../src/data/csv';
import { formatDecimal, fromSql, parseDecimal } from '../../src/data/decimal';
import { rawTableSpec } from '../../src/data/tables';
import { parseCell, parseDate, parseDateTime } from '../../src/data/values';

describe('parseCsv', () => {
  it('reads quoted values with commas, quotes and line breaks, and keeps each record\'s first line', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi""\nthere"\nlast,1\n')).toEqual([
      { line: 1, values: ['a', 'b'] },
      { line: 2, values: ['x, y', 'say "hi"\nthere'] },
      { line: 4, values: ['last', '1'] },
    ]);
  });

  it('accepts a byte order mark and CRLF, trims unquoted values and skips blank lines', () => {
    expect(parseCsv('\uFEFFa, b \r\n\r\n 1 ,2\r\n')).toEqual([
      { line: 1, values: ['a', 'b'] },
      { line: 3, values: ['1', '2'] },
    ]);
  });

  it('reports a quote that is never closed, with its line', () => {
    expect(() => parseCsv('a\n"open\n')).toThrow(CsvSyntaxError);
    expect(() => parseCsv('a\nx"y\n')).toThrow(/line 2/);
  });
});

describe('decimals', () => {
  it('parses at most four places exactly and formats them back', () => {
    expect(formatDecimal(parseDecimal('1.236')!)).toBe('1.2360');
    expect(parseDecimal('1.23456')).toBeUndefined();
    expect(parseDecimal('1e3')).toBeUndefined();
    expect(formatDecimal(fromSql('24.000000') - fromSql('21.0000'))).toBe('3.0000');
    expect(formatDecimal(parseDecimal('-.5')!)).toBe('-0.5000');
  });
});

describe('typed values', () => {
  const column = (table: Parameters<typeof rawTableSpec>[0], name: string) => rawTableSpec(table).columns.find((c) => c.name === name)!;

  it('reads date and time with or without a zone and stores it in UTC', () => {
    expect(parseDateTime('2026-12-08 06:00')).toBe('2026-12-08 06:00:00');
    expect(parseDateTime('2026-12-08T14:00:00+08:00')).toBe('2026-12-08 06:00:00');
    expect(parseDateTime('2026-02-30 06:00')).toBeUndefined();
    expect(parseDate('2026-12-08')).toBe('2026-12-08');
    expect(parseDate('08/12/2026')).toBeUndefined();
  });

  it('rejects a value that does not fit its column, with the reason', () => {
    expect(parseCell('abc', column('raw_production_order', 'priority'))).toEqual({ ok: false, reason: 'is not a whole number' });
    expect(parseCell('1234567890123456', column('raw_production_order', 'order_qty'))).toEqual({ ok: false, reason: 'is too large' });
    expect(parseCell('x'.repeat(65), column('raw_production_order', 'order_number'))).toEqual({ ok: false, reason: 'is longer than 64 characters' });
    expect(parseCell('maybe', column('raw_work_calendar', 'is_working_day'))).toEqual({ ok: false, reason: 'is not true or false' });
  });

  it('turns an empty value into null and typed text into stored values', () => {
    expect(parseCell('', column('raw_production_order', 'priority'))).toEqual({ ok: true, value: null });
    expect(parseCell('Yes', column('raw_work_calendar', 'is_working_day'))).toEqual({ ok: true, value: true });
    expect(parseCell('20', column('raw_production_order', 'order_qty'))).toEqual({ ok: true, value: '20.0000' });
  });
});
