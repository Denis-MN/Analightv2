import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ageFrom, phoneNumber } from './patients.js';
import { API_ROUTES } from './api.js';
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
  // SEC-C-70: these run in a suspended lab, so they may write nothing but audit
  // events. A new one needs a Security review first.
  it('only these POST routes count as reads', () => {
    const marked = API_ROUTES.filter((r) => r.reads);
    expect(marked.map((r) => r.id)).toEqual([
      'searchPatients',
      'findSimilarPatients',
      // P1-12c, approved by Security before it was built (security/54).
      'searchInvoices',
      // P1-11d, approved by Security before it was built (security/52).
      // P1-15d, approved by Security before it was built (security/68).
      'searchActivity',
      'searchReports',
    ]);
    // Security (39, 40): only these write their own audit event, with counts.
    expect(API_ROUTES.filter((r) => r.recordsItself).map((r) => r.id)).toEqual([
      'searchPatients',
      'listBookings',
      'searchInvoices',
      // P1-15c, approved by Security before they were built (security/68).
      'getDashboardLists',
      'getWaitingApprovals',
      'searchActivity',
      // P1-09a, asked of Security: counts like the bookings.
      'listWorklist',
      // P1-10a, asked of Security: the same for the approval queue.
      'listApprovals',
      'searchReports',
    ]);
  });

  it('allows each only where it means something', () => {
    expect(() => defineRoute({ ...base, method: 'POST', reads: true })).not.toThrow();
    expect(() => defineRoute({ ...base, method: 'PUT', reads: true })).toThrow(/reads/);
    expect(() => defineRoute({ ...base, method: 'POST', reads: true, idempotent: true })).toThrow(
      /reads/,
    );
    expect(() => defineRoute({ ...base, method: 'POST', recordsItself: true })).toThrow(
      /recordsItself/,
    );
    expect(() => defineRoute({ ...base, method: 'GET', recordsItself: true })).not.toThrow();
    expect(() =>
      defineRoute({ ...base, method: 'GET', recordsItself: true, recordsView: true }),
    ).toThrow(/recordsItself/);
    expect(() => defineRoute({ ...base, method: 'POST', recordsView: true })).toThrow(
      /recordsView/,
    );
  });
});
