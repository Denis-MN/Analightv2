// Is everything there, to the cent (REQ-MIG-02, REQ-MIG-07)? Counts and totals only: no name, no
// number of a patient and no id, so the pack may leave the rehearsal environment (security/06 §2).
//
// It adds up the old rows by itself, not with what transform() worked out on the way. A mistake
// there must show here.
import type { Legacy } from './legacy.js';
import { cents, dayOf, money } from './rules.js';
import { REVIEW, type Migrated, type ReviewKind } from './transform.js';

export interface Check {
  readonly what: string;
  readonly before: string;
  readonly after: string;
  readonly same: boolean;
}
export interface Pack {
  /** Every check is the same. Not a go: a person still looks at the review lists. */
  readonly reconciles: boolean;
  readonly checks: readonly Check[];
  /** Days whose money differs. Empty when it reconciles. */
  readonly days: readonly Check[];
  readonly daysChecked: number;
  readonly review: readonly { readonly kind: ReviewKind; readonly count: number }[];
  readonly textsChanged: number;
}

const check = (what: string, before: string | number, after: string | number): Check => ({
  what,
  before: String(before),
  after: String(after),
  same: String(before) === String(after),
});
const sameSet = (before: readonly string[], after: readonly string[]): number => {
  const there = new Set(after);
  return before.filter((v) => there.has(v)).length;
};

export function reconcile(old: Legacy, now: Migrated): Pack {
  const days = new Map<string, [bigint, bigint, bigint, bigint, bigint, bigint]>();
  const add = (day: string, column: 0 | 1 | 2 | 3 | 4 | 5, amount: bigint): void => {
    const row = days.get(day) ?? [0n, 0n, 0n, 0n, 0n, 0n];
    row[column] += amount;
    days.set(day, row);
  };
  for (const n of old.invoices) {
    const day = dayOf(n.ordered_at);
    add(day, 0, cents(n.total_amount).cents);
    add(day, 1, cents(n.amount_paid).cents);
    add(day, 2, cents(n.discount_amount ?? '0').cents);
  }
  for (const n of now.invoices) {
    add(n.day, 3, n.total);
    add(n.day, 5, n.discount);
  }
  for (const p of now.payments) add(p.day, 4, p.amount);

  const sums = [0n, 0n, 0n, 0n, 0n, 0n] as [bigint, bigint, bigint, bigint, bigint, bigint];
  const odd: Check[] = [];
  for (const [day, row] of [...days].sort(([a], [b]) => (a < b ? -1 : 1))) {
    row.forEach((v, n) => {
      sums[n as 0] += v;
    });
    const each = [
      check(`${day} charged`, money(row[0]), money(row[3])),
      check(`${day} paid`, money(row[1]), money(row[4])),
      check(`${day} discount`, money(row[2]), money(row[5])),
    ];
    odd.push(...each.filter((c) => !c.same));
  }

  const inVisits = now.visits.flatMap((v) => v.orderIds);
  const ordersWithResult = new Set(old.results.map((r) => r.test_order_id)).size;
  const charged = old.items.filter((i) => !i.is_category_item);
  const invoiceIds = new Set(old.invoices.map((n) => n.id));
  const checks = [
    check('People', old.profiles.length, now.members.length),
    check('Patients', old.patients.length, now.patients.length),
    check('Patient numbers kept', old.patients.length, sameSet(old.patients.map((p) => `${p.id} ${p.patient_id}`), now.patients.map((p) => `${p.id} ${p.number}`))), // prettier-ignore
    check('Orders in a visit', old.orders.length, inVisits.length),
    check('Orders in exactly one visit', old.orders.length, new Set(inVisits).size),
    check('Results', old.results.length, now.results.length),
    check('Orders with one current result', ordersWithResult, now.results.filter((r) => r.current).length), // prettier-ignore
    check('Reports', old.reports.length, now.reports.length),
    check('Invoices', old.invoices.length, now.invoices.length),
    check('Invoice numbers kept', old.invoices.length, sameSet(old.invoices.map((n) => `${n.id} ${n.invoice_number}`), now.invoices.map((n) => `${n.id} ${n.number}`))), // prettier-ignore
    check('Invoice lines', charged.filter((i) => invoiceIds.has(i.invoice_id)).length, now.lines.length), // prettier-ignore
    check('Charged', money(sums[0]), money(sums[3])),
    check('Paid', money(sums[1]), money(sums[4])),
    check('Discounts', money(sums[2]), money(sums[5])),
  ];
  return {
    reconciles: checks.every((c) => c.same) && odd.length === 0,
    checks,
    days: odd,
    daysChecked: days.size,
    review: (Object.keys(REVIEW) as ReviewKind[]).map((kind) => ({
      kind,
      count: now.review[kind].length,
    })),
    textsChanged: now.textsChanged,
  };
}

/** For people, in Markdown. */
export function packText(pack: Pack): string {
  const row = (c: Check): string =>
    `| ${c.what} | ${c.before} | ${c.after} | ${c.same ? 'Same' : '**Differs**'} |`;
  const table = (rows: readonly Check[]): string[] => [
    '| What | Before | After | |',
    '|---|---|---|---|',
    ...rows.map(row),
  ];
  return [
    '# Reconciliation',
    '',
    pack.reconciles
      ? 'Everything is there, to the cent.'
      : '**Something differs. This is a no-go.**',
    '',
    ...table(pack.checks),
    '',
    `Money was compared for each of ${String(pack.daysChecked)} days. ${pack.days.length === 0 ? 'No day differs.' : 'These differ:'}`,
    ...(pack.days.length === 0 ? [] : ['', ...table(pack.days)]),
    '',
    '## For a person to look at',
    '',
    '| What | How many |',
    '|---|---|',
    ...pack.review.map((r) => `| ${REVIEW[r.kind]} | ${String(r.count)} |`),
    '',
    `Texts that lost markup: ${String(pack.textsChanged)}.`,
    '',
  ].join('\n');
}
