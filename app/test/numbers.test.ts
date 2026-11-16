// The number check (src/rovo/numbers.ts): which numbers a text states, and whether each is among the
// numbers Qorren's actions returned. The same rules mark a saved summary, warn in the next brief and
// score a test-set answer.

import { describe, expect, it } from 'vitest';
import { AllowedNumbers, canonical, checkNumbers, numbersIn, numberValues, textsIn } from '../src/rovo/numbers';

const values = (text: string) => numbersIn(text).map((n) => n.value);

describe('numbersIn', () => {
  it('reads quantities, grouped thousands, decimals, percentages, negatives and ranks', () => {
    expect(values('short 7 EA, 1,080 minutes, 2.0000 below, 93.3% on time, drops to -7 EA, ranks 1st, 4,780.')).toEqual(['7', '1080', '2', '93.3', '-7', '1', '4780']);
  });

  it('skips plant codes, IDs and operation numbers', () => {
    expect(values('MO-1002 on ASM-02 needs HSG-200 from POL-3001 (P-200, WC-ASM); op 10 and 20, operations 30, 40; run 5c19... and 8138d66e-b5d1-4085-96fc-8f90bc8b424a')).toEqual([]);
  });

  it('skips run IDs and page IDs, even when they are all digits', () => {
    expect(values('(schedule_kpi, run 2513...) and runs f0e4..., 367b…; run 25139870; page 65601, Safety Stock Policy (page 3768322)')).toEqual([]);
    expect(values('short 7... then 1,080 minutes, run 2513... has 4 orders')).toEqual(['7', '1080', '4']);
  });

  it('skips dates and times in the forms the agent writes them', () => {
    expect(values('on 2026-12-08 14:00 UTC, by 2026-12-09, Dec 9, 2026 at 06:00, December 10, 8 Dec 2026 and Dec 2026')).toEqual([]);
  });

  it("skips a numbered list's markers, not the numbers in its lines", () => {
    expect(values('Options:\n1. B moves 8 operations\n  2) A is 120 minutes late\n### 3. Policies')).toEqual(['8', '120']);
  });

  it('notes hours, days and weeks, and leaves number words alone', () => {
    expect(numbersIn('18 hours late, 2 days, 1 week, two orders').map((n) => [n.value, n.unit])).toEqual([['18', 'HOURS'], ['2', 'DAYS'], ['1', 'WEEKS']]);
  });

  it('splits a list written without spaces', () => {
    expect(values('moved: 10,20')).toEqual(['10', '20']);
    expect(values('values 3,4 and 5')).toEqual(['3', '4', '5']);
  });

  it('gives canonical values', () => {
    expect(canonical('1,080.500')).toBe('1080.5');
    expect(canonical('7.0000')).toBe('7');
    expect(canonical('-0')).toBe('0');
    expect(canonical('007')).toBe('7');
  });
});

describe('AllowedNumbers and checkNumbers', () => {
  const allowed = new AllowedNumbers(['1080', '7.0000', '120', '96.6667', '-5', '2']);

  it('accepts a number, its absolute value, a rounding of a decimal, and hours or days of allowed minutes', () => {
    for (const t of ['1,080', '7', '-7', '120', '96.7', '97', '5', '18 hours', '2 hours', '0.75 days', '0.5 days', '96.66']) {
      const [token] = numbersIn(t);
      expect(allowed.has(token), t).toBe(t !== '0.5 days' && t !== '96.66');
    }
  });

  it('marks only the numbers no action returned, once each, and keeps the text whole', () => {
    const text = 'MO-1002 is short 7 and 999 minutes late; 999 again, B moves 8.';
    const result = checkNumbers(text, allowed);
    expect(result.unchecked).toEqual(['999', '8']);
    expect(result.checked).toBe(1);
    expect(result.segments.map((s) => s.text).join('')).toBe(text);
    expect(result.segments.filter((s) => s.unchecked).map((s) => s.text)).toEqual(['999', '999', '8']);
  });

  it('reads the numbers out of an answer: strings and numbers inside items, keys left out', () => {
    expect(numberValues(textsIn({ order: 'MO-1002', priority: 1, kpis: { 'Late orders': '2 COUNT' }, problems: ['MO-1014 finishes 2,235 minutes after its due date (2026-12-12 22:00 UTC).'] }))).toEqual(['1', '2', '2235']);
  });
});
