import { describe, expect, it } from 'vitest';
import { API_ROUTES } from './api.js';
import { createCatalogItem, rangeFor, rangeProblems, type TestRange } from './catalog.js';
import { ADDON_PERMISSIONS, ROLE_KEYS, ROLE_PERMISSIONS } from './roles.js';

const range = (r: Partial<TestRange> = {}): TestRange => ({
  sex: null,
  fromMonths: 0,
  toMonths: null,
  low: '1',
  high: '2',
  veryLow: null,
  veryHigh: null,
  ...r,
});
const problems = (...ranges: TestRange[]) => Object.fromEntries(rangeProblems(ranges));

describe('rangeProblems() (REQ-CAT-02)', () => {
  it('takes bands that touch, and the same ages for each sex', () => {
    expect(
      problems(
        range({ toMonths: 144 }),
        range({ fromMonths: 144 }),
        range({ sex: 'female' }),
        range({ sex: 'male' }),
      ),
    ).toEqual({});
  });
  it('finds two for one age and sex, whichever comes first', () => {
    const child = range({ toMonths: 144 });
    const from = range({ fromMonths: 143 });
    expect(problems(child, from)).toEqual({ 1: 'overlap' });
    expect(problems(from, child)).toEqual({ 1: 'overlap' });
    expect(problems(range(), range())).toEqual({ 1: 'overlap' });
  });
  it.each([
    [{ fromMonths: 12, toMonths: 12 }, 'age_order'],
    [{ low: null, high: null }, 'no_limits'],
    [{ low: '2', high: '2.0' }, 'limit_order'],
    // As numbers, not as words.
    [{ low: '9', high: '10' }, undefined],
    [{ veryLow: '1.1' }, 'limit_order'],
    [{ veryHigh: '1.9' }, 'limit_order'],
    [{ low: null, veryLow: '3' }, 'limit_order'],
    [{ high: null, veryHigh: '1' }, 'limit_order'],
    [{ low: null }, undefined],
    [{ veryLow: '1', veryHigh: '2' }, undefined],
  ] as const)('%o: %s', (r, problem) => {
    expect(problems(range(r))[0]).toBe(problem);
  });
});

describe('rangeFor() (REQ-LAB-03, D-64)', () => {
  const child = range({ toMonths: 144 });
  const adult = range({ fromMonths: 144 });
  const woman = range({ sex: 'female', fromMonths: 144 });
  const all = [child, adult, woman];
  it.each([
    ['female', 143, child],
    ['female', 144, woman],
    ['male', 144, adult],
    ['other', 144, adult],
  ] as const)('%s at %d months', (sex, months, expected) => {
    expect(rangeFor(all, sex, months)).toBe(expected);
  });
  it('is null when nothing fits, so there is no flag', () => {
    expect(rangeFor([woman], 'other', 300)).toBeNull();
    expect(rangeFor([woman], 'female', 10)).toBeNull();
  });
});

describe('prices', () => {
  const price = createCatalogItem.body.shape.price;
  it.each([
    ['1500', '1500.00'],
    ['1500.5', '1500.50'],
    ['0', '0.00'],
    ['007', '7.00'],
    ['9999999999.99', '9999999999.99'],
  ])('%s is kept as %s', (typed, kept) => {
    expect(price.parse(typed)).toBe(kept);
  });
  it.each(['', '-1', '1,500', '1.234', '1e3', '12345678901', ' 1'])('refuses "%s"', (typed) => {
    expect(price.safeParse(typed).success).toBe(false);
  });
});

describe('who changes the catalogue (REQ-ACC-24)', () => {
  it('gives the extra permission the price and nothing else', () => {
    const open = (permission: string) =>
      API_ROUTES.filter((r) => r.access.kind === 'lab' && r.access.permission === permission);
    expect(open('catalog.manage').map((r) => r.id)).toEqual(['setCatalogPrice']);
    expect(open('catalog.edit').length).toBeGreaterThan(5);
    expect(ADDON_PERMISSIONS).not.toContain('catalog.edit');
    expect(ROLE_KEYS.filter((r) => ROLE_PERMISSIONS[r].includes('catalog.edit'))).toEqual([
      'lab_admin',
    ]);
  });
});
