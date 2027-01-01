// A whole run on a made-up lab (P1-16). REQ-MIG-02 to 07, 12, 13.
import { describe, expect, it } from 'vitest';
import { packText, reconcile } from '../src/reconcile.js';
import { makeLegacy, NOW } from '../src/synthetic.js';
import { REVIEW, transform, type Migrated } from '../src/transform.js';

const { legacy, planted } = makeLegacy();
const done = transform(legacy, NOW);

describe('the run', () => {
  it('finds every planted oddity, and nothing else', () => {
    const want = Object.fromEntries(
      Object.keys(REVIEW).map((k) => [k, [...(planted[k as keyof typeof REVIEW] ?? [])].sort()]),
    );
    expect(Object.values(want).every((ids) => ids.length > 0)).toBe(true);
    expect(done.review).toEqual(want);
  });

  it('gives the same answer again, in whatever order the rows come (repeatable)', () => {
    const turned = transform(
      { ...legacy, orders: [...legacy.orders].reverse(), results: [...legacy.results].reverse() },
      NOW,
    );
    expect(turned.visits).toEqual(done.visits);
    const sorted = (m: Migrated) => [...m.results].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(sorted(turned)).toEqual(sorted(done));
  });

  it('puts each order in exactly one visit (REQ-MIG-06)', () => {
    const all = done.visits.flatMap((v) => v.orderIds);
    expect(all.length).toBe(legacy.orders.length);
    expect(new Set(all).size).toBe(all.length);
  });

  it('keeps every row of an edited result, with the newest as the one that counts (L1)', () => {
    const edited = done.results.filter((r) => r.version === 2);
    expect(edited).toHaveLength(1);
    const both = done.results.filter((r) => r.orderId === edited[0]?.orderId);
    expect(both.map((r) => [r.version, r.current])).toEqual([[1, false], [2, true]]); // prettier-ignore
    expect(edited[0]?.notes).toBe('WBC < 4 checked');
  });

  it('carries on counting after the highest number (D-11)', () => {
    expect(done.counters).toEqual({
      nextPatient: 205,
      nextInvoice: { '2029': 413, '2030': legacy.invoices.length + 1 },
    });
  });

  it('makes one provider for one insurer, and leaves no markup (REQ-MIG-12, REQ-MIG-13)', () => {
    expect(done.providers.map((p) => p.key).sort()).toEqual(['test insurer a', 'test insurer b']);
    expect(done.textsChanged).toBe(3);
    const texts = JSON.stringify([done.patients, done.results, done.reports, done.invoices], (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)); // prettier-ignore
    expect(texts).not.toMatch(/<\/?[a-z]/i);
  });

  it('never makes someone active who was off in either place', () => {
    expect(done.members.map((m) => m.active)).toEqual([true, true, true, false, false]);
  });
});

describe('the reconciliation', () => {
  const pack = reconcile(legacy, done);

  it('is the same to the cent, for each day (REQ-MIG-07)', () => {
    expect(pack.checks.filter((c) => !c.same)).toEqual([]);
    expect(pack.days).toEqual([]);
    expect(pack.daysChecked).toBeGreaterThan(120);
    expect(pack.reconciles).toBe(true);
  });

  const PARTS = ['patients', 'visits', 'results', 'reports', 'invoices', 'lines', 'payments', 'members'] as const; // prettier-ignore
  it.each(PARTS)('sees one missing row of %s', (key) => {
    expect(reconcile(legacy, { ...done, [key]: done[key].slice(1) }).reconciles).toBe(false);
  });

  it('sees one cent, and money on another day', () => {
    const [first, ...rest] = done.payments;
    if (!first) throw new Error('no payments');
    const cent = reconcile(legacy, { ...done, payments: [{ ...first, amount: first.amount + 1n }, ...rest] }); // prettier-ignore
    expect(cent.days).toHaveLength(1);
    expect(packText(cent)).toContain('This is a no-go');
    const moved = reconcile(legacy, { ...done, payments: [{ ...first, day: '2031-01-01' }, ...rest] }); // prettier-ignore
    // The sum is the same. Only the days tell.
    expect(moved.checks.every((c) => c.same)).toBe(true);
    expect(moved.reconciles).toBe(false);
  });

  it('sees a changed number', () => {
    const patients = done.patients.map((p, n) => (n === 0 ? { ...p, number: 'ANL-9999' } : p));
    expect(reconcile(legacy, { ...done, patients }).reconciles).toBe(false);
  });

  it('has counts and totals only: no id, name or number of anyone (security/06 §2)', () => {
    const text = packText(pack) + JSON.stringify(pack);
    expect(text).not.toMatch(/Test Patient|Test Insurer|ANL-\d|INV-\d|[0-9a-f]{8}-[0-9a-f]{4}/);
  });
});
