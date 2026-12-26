import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ageFrom, phoneNumber } from './patients.js';
import { defineRoute } from './routes.js';

describe('phoneNumber() (REQ-PAT-01)', () => {
  it.each([
    ['0700 000 001', '+254700000001'],
    ['0100-000-001', '+254100000001'],
    ['254700000001', '+254700000001'],
    ['+254 (700) 000 001', '+254700000001'],
    ['+44 7700 900000', '+447700900000'],
  ])('%s is %s', (typed, saved) => {
    expect(phoneNumber(typed)).toBe(saved);
  });
  it.each([
    '',
    '12345',
    '700000001',
    '020 000 0000',
    '+254 20 0000000',
    '07000000011',
    '+0700000001',
    'x',
  ])(
    // prettier-ignore
    'refuses "%s"',
    (typed) => {
      expect(phoneNumber(typed)).toBeNull();
    },
  );
});

describe('ageFrom() (REQ-PAT-01, D-47)', () => {
  it('shows months until two years', () => {
    expect([0, 8, 23, 24, 25, 419].map((m) => ageFrom(m, false)).map((a) => `${String(a.value)} ${a.unit}`)).toEqual(['0 months', '8 months', '23 months', '2 years', '2 years', '34 years']); // prettier-ignore
  });
});

describe('contracts that read by POST or record a look', () => {
  const base = {
    id: 'syntheticRoute',
    path: '/labs/:labId/synthetic',
    summary: 'Synthetic.',
    access: { kind: 'lab', permission: 'patients.read' },
    response: z.null(),
  } as const;
  it('allows each only where it means something', () => {
    expect(() => defineRoute({ ...base, method: 'POST', reads: true })).not.toThrow();
    expect(() => defineRoute({ ...base, method: 'PUT', reads: true })).toThrow(/reads/);
    expect(() => defineRoute({ ...base, method: 'POST', reads: true, idempotent: true })).toThrow(
      /reads/,
    );
    expect(() => defineRoute({ ...base, method: 'POST', recordsItself: true })).toThrow(
      /recordsItself/,
    );
    expect(() => defineRoute({ ...base, method: 'POST', recordsView: true })).toThrow(
      /recordsView/,
    );
  });
});
