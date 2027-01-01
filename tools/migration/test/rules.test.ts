// The small rules of the migration (architecture/09 and 17). Made-up values only.
import { describe, expect, it } from 'vitest';
import * as rules from '../src/rules.js';

describe('money (L4, REQ-MIG-07)', () => {
  it.each([
    ['0', 0n, false],
    ['12', 1200n, false],
    ['12.5', 1250n, false],
    ['12.500', 1250n, false],
    ['12.344', 1234n, true],
    ['12.345', 1235n, true],
    ['0.995', 100n, true],
    ['-3.10', -310n, false],
    ['99999999999999999.99', 9999999999999999999n, false],
  ])('%s', (value, cents, rounded) => {
    expect(rules.cents(value)).toEqual({ cents, rounded });
  });
  it('refuses what is no amount, and never says what it was', () => {
    for (const value of ['', 'NaN', '1e5', '1,000', ' 1']) {
      expect(() => rules.cents(value)).toThrow('not an amount of money');
    }
  });
  it('writes it back', () => {
    expect([0n, 5n, 123456n, -310n].map(rules.money)).toEqual(['0.00', '0.05', '1234.56', '-3.10']);
  });
});

describe('text (REQ-MIG-12, MA-04)', () => {
  it.each([
    ['WBC < 4 and > 2', 'WBC < 4 and > 2', false],
    ['a<b', 'a< b', true],
    ['<p>One</p><p>Two</p>', 'One\nTwo', true],
    ['Hi<script>alert(1)</script>', 'Hi', true],
    ['<img src=x onerror=alert(1)>ok', 'ok', true],
    ['&lt;script&gt;alert(1)&lt;/script&gt;ok', 'ok', true],
    ['&amp;lt;b&amp;gt;ok', 'ok', true],
    ['<scr<b>ipt>alert(1)</script>', 'alert(1)', true],
    ['<!-- x -->ok', 'ok', true],
    ['<!-- never closed', '< !-- never closed', true],
    ['&lt;script src=x', '< script src=x', true],
    ['&amp;lt;img src=x onerror=alert(1) ', '< img src=x onerror=alert(1)', true],
    ['</script', '< /script', true],
    ['<?xml', '< ?xml', true],
    ['<SCRIPT >alert(1)</SCRIPT >ok', 'ok', true],
    ['<script>never closed', 'never closed', true],
    ['<br/>ok<svg/onload=alert(1)>', 'ok', true],
    ['Hb<12 and >10', 'Hb<12 and >10', false],
    ['x <y> z', 'x  z', true],
  ])('%s', (value, text, changed) => {
    expect(rules.plainText(value)).toEqual({ text, changed });
  });
});

it('never leaves the start of a tag, whatever is mixed (security/72)', () => {
  const parts = ['<', '&lt;', '&amp;lt;', 'script', '<b>', '</', '!--', '-->', '>', '&gt;', ' ', 'x', '<!--', '?']; // prettier-ignore
  let n = 1;
  const pick = (): string => parts[(n = (n * 48_271) % 2_147_483_647) % parts.length] ?? '';
  for (let k = 0; k < 20_000; k += 1) {
    const { text } = rules.plainText(Array.from({ length: 8 }, pick).join(''));
    expect(text).not.toMatch(/<[a-z/!?]/i);
    // Once more changes nothing.
    expect(rules.plainText(text).text).toBe(text);
  }
});

it('classes a result by its age or its report (D-22, REQ-MIG-04)', () => {
  const now = '2030-06-30T12:00:00.000Z';
  expect(rules.resultState('2030-06-01T12:00:00.000Z', false, now)).toBe('entered');
  expect(rules.resultState('2030-05-31T12:00:00.000Z', false, now)).toBe('entered');
  expect(rules.resultState('2030-05-31T11:59:59.000Z', false, now)).toBe('released');
  expect(rules.resultState('2030-06-29T12:00:00.000Z', true, now)).toBe('released');
});

it('counts a day as Kenya does', () => {
  expect(rules.dayOf('2030-01-31T20:59:59.000Z')).toBe('2030-01-31');
  expect(rules.dayOf('2030-01-31T21:00:00.000Z')).toBe('2030-02-01');
});

it('maps words and roles, and says when nobody decided yet (L12, REQ-MIG-05, REQ-MIG-13)', () => {
  expect(['M', ' male', 'F', 'Other', '', 'x'].map(rules.sexOf)).toEqual(['male', 'male', 'female', 'other', 'unknown', null]); // prettier-ignore
  expect(rules.roleOf('doctor')).toBe('pathologist');
  expect((['cash', 'insurance', 'corporate'] as const).map(rules.modeOf)).toEqual(['cash', 'credit', 'credit']); // prettier-ignore
  expect(rules.providerKey('  Test  Insurer A ')).toBe(rules.providerKey('test insurer a'));
});

it('reads numbers and file addresses (D-11, M4)', () => {
  expect(['ANL-0042', 'ANL-10042', 'anl-1', 'ANL-0042 '].map(rules.patientNumber)).toEqual([42, 10042, null, null]); // prettier-ignore
  expect(rules.invoiceNumber('INV-2030-0042')).toEqual({ year: 2030, number: 42 });
  expect(rules.invoiceNumber('INV-30-42')).toBeNull();
  const key = (v: string) => rules.storageKey(v, 'reports');
  expect(key('lab/a.pdf')).toBe('lab/a.pdf');
  expect(key('https://old.example.test/object/sign/reports/lab/a%20b.pdf?token=x')).toBe('lab/a b.pdf'); // prettier-ignore
  for (const bad of ['', '/etc/x', '../x', 'https://old.example.test/other/a.pdf', 'https://old.example.test/reports/%2e%2e/x', 'https://old.example.test/reports/%zz']) expect(key(bad)).toBeNull(); // prettier-ignore
});
