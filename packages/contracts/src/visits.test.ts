// The order body (P1-08a). REQ-ORD-01, REQ-ORD-02, REQ-PRV-02.
import { describe, expect, it } from 'vitest';
import { CART_MOST, createVisit } from './visits.js';

const ID = '00000000-0000-4000-8000-000000000001';
const ITEM = { itemId: ID, specimens: [{ testId: ID, specimen: 'Serum' }] };
const BODY = {
  patientId: ID,
  bookingId: null,
  requester: { kind: 'self' },
  collected: { date: '2026-01-02', time: '08:15' },
  payment: { mode: 'cash' },
  items: [ITEM],
  expectedTotal: '100.00',
};
const takes = (over: object): boolean => createVisit.body.safeParse({ ...BODY, ...over }).success;

describe('createVisit', () => {
  it('takes a cash visit for a walk-in', () => {
    expect(takes({})).toBe(true);
  });

  it('needs the wish not to share said either way on credit', () => {
    const credit = { mode: 'credit', providerId: ID, memberNumber: null };
    expect(takes({ payment: credit })).toBe(false);
    expect(takes({ payment: { ...credit, keepFromRequester: false } })).toBe(true);
  });

  it('has an end to the cart', () => {
    expect(takes({ items: Array(CART_MOST).fill(ITEM) })).toBe(true);
    expect(takes({ items: Array(CART_MOST + 1).fill(ITEM) })).toBe(false);
  });

  it.each([
    ['a total without cents', { expectedTotal: '100' }],
    ['a loose time', { collected: { date: '2026-01-02', time: '8:15' } }],
    ['a facility with nobody who asked', { requester: { kind: 'self', facility: 'Test Clinic' } }],
    ['a provider on a cash visit', { payment: { mode: 'cash', providerId: ID } }],
    ['an unknown field', { total: '1.00' }],
  ])('refuses %s', (_, over) => {
    expect(takes(over)).toBe(false);
  });
});
