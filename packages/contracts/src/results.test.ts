import { describe, expect, it } from 'vitest';
import { flagOf, isCritical, numberResult } from './results.js';

describe('numberResult() (REQ-LAB-02)', () => {
  it.each([
    ['4', '4'],
    [' 4.0 ', '4.0'],
    ['04.50', '4.50'],
    ['0.5', '0.5'],
    ['00', '0'],
    ['-0.0', '0.0'],
    ['-1.25', '-1.25'],
    ['123456789012.123456', '123456789012.123456'],
  ])('%j is kept as %s', (typed, kept) => {
    expect(numberResult(typed)).toBe(kept);
  });
  it.each(['', '.5', '4.', '4,5', '1e3', '+4', '<4', '4 5', '4.1234567', '1234567890123', 'NaN'])(
    '%j is refused',
    (typed) => {
      expect(numberResult(typed)).toBeNull();
    },
  );
});

describe('flagOf() (REQ-LAB-02)', () => {
  const range = {
    sex: null,
    fromMonths: 0,
    toMonths: null,
    veryLow: '2.0',
    low: '4.0',
    high: '11.5',
    veryHigh: '30',
  };
  it.each([
    ['1.999999', 'critical_low'],
    ['2', 'low'],
    ['3.999999', 'low'],
    ['4', 'normal'],
    ['11.50', 'normal'],
    ['11.500001', 'high'],
    ['30.0', 'high'],
    ['30.000001', 'critical_high'],
    ['-5', 'critical_low'],
  ])('%s is %s', (value, flag) => {
    expect(flagOf(value, range)).toBe(flag);
  });
  it('knows only the limits there are', () => {
    const upTo = { ...range, veryLow: null, low: null, veryHigh: null };
    expect(flagOf('-999', upTo)).toBe('normal');
    expect(flagOf('999', upTo)).toBe('high');
  });
  it('is right below zero, and where a float is not', () => {
    const cold = { ...range, veryLow: null, low: '-2.5', high: '-0.5', veryHigh: null };
    expect(flagOf('-2.6', cold)).toBe('low');
    expect(flagOf('-1', cold)).toBe('normal');
    expect(flagOf('0', cold)).toBe('high');
    const big = { ...range, veryLow: null, low: null, high: '123456789012.123456', veryHigh: null };
    expect(flagOf('123456789012.123457', big)).toBe('high');
  });
  it('asks to check only beyond the critical limits', () => {
    expect((['critical_low', 'low', 'normal', 'high', 'critical_high', null] as const).filter(isCritical)).toEqual(['critical_low', 'critical_high']); // prettier-ignore
  });
});
