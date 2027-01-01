// Old rows in, new rows out (REQ-MIG-02 to 06, 12, 13). Pure: the same rows always give the same
// answer, so a rehearsal can be run again. Nothing is dropped in silence: what needs a person is
// in `review`, by record id only.
import type { Legacy, LegacyOrder } from './legacy.js';
import {
  cents,
  dayOf,
  invoiceNumber,
  modeOf,
  patientNumber,
  plainText,
  providerKey,
  resultState,
  roleOf,
  sexOf,
  storageKey,
  type Sex,
} from './rules.js';

export const REVIEW = {
  role_disagrees: 'The profile and the membership have another role',
  role_missing: 'No membership for this profile',
  gender_unknown_word: 'A gender nobody has mapped yet',
  patient_number_odd: 'A patient number outside the present series',
  order_without_patient: 'An order whose patient is missing',
  order_without_invoice: 'An order on no invoice',
  result_without_order: 'A result whose order is missing',
  visit_many_invoices: 'A visit with more than one invoice',
  visit_split_invoice: 'An invoice over more than one visit',
  visit_near_another: 'A visit within 5 minutes of another of the same patient',
  report_without_visit: 'A report that matches no visit, or more than one',
  report_file_odd: 'A report whose file address has no key',
  invoice_number_odd: 'An invoice number in another form',
  invoice_without_patient: 'An invoice whose patient is missing',
  invoice_total_differs: 'The total is not the items less the discount',
  invoice_overpaid: 'More was paid than the total',
  invoice_status_differs: 'The status does not fit what was paid',
  invoice_rounded: 'An amount with more than 2 decimals',
  credit_without_provider: 'A credit invoice without the name of an insurer',
  item_without_invoice: 'An item whose invoice is missing',
  item_without_order: 'An item whose order is missing',
} as const;
export type ReviewKind = keyof typeof REVIEW;

export interface Migrated {
  readonly members: readonly { readonly userId: string; readonly role: string; readonly active: boolean }[]; // prettier-ignore
  readonly patients: readonly {
    readonly id: string;
    readonly number: string;
    readonly name: string;
    readonly sex: Sex;
  }[];
  readonly visits: readonly {
    /** The id of its first order, so a second run makes the same visit. */
    readonly id: string;
    readonly patientId: string;
    readonly at: string;
    readonly orderIds: readonly string[];
  }[];
  readonly results: readonly {
    readonly id: string;
    readonly orderId: string;
    /** 1 is the oldest. The highest is the one that counts (L1). */
    readonly version: number;
    readonly current: boolean;
    readonly state: 'released' | 'entered';
    readonly notes: string | null;
  }[];
  readonly reports: readonly {
    readonly id: string;
    readonly visitId: string | null;
    readonly key: string | null;
    readonly remarks: string | null;
  }[];
  readonly providers: readonly { readonly key: string; readonly name: string }[];
  readonly invoices: readonly {
    readonly id: string;
    readonly number: string;
    readonly day: string;
    readonly mode: 'cash' | 'credit';
    readonly providerKey: string | null;
    readonly total: bigint;
    readonly discount: bigint;
    readonly legacyStatus: string;
    readonly notes: string | null;
  }[];
  readonly lines: readonly {
    readonly id: string;
    readonly invoiceId: string;
    readonly amount: bigint;
  }[];
  /** One for each invoice that had money paid. */
  readonly payments: readonly {
    readonly invoiceId: string;
    readonly day: string;
    readonly amount: bigint;
  }[];
  readonly counters: {
    readonly nextPatient: number;
    /** The next number of each year that has invoices. */
    readonly nextInvoice: Readonly<Record<string, number>>;
  };
  /** How many texts lost markup (MA-04). */
  readonly textsChanged: number;
  readonly review: Readonly<Record<ReviewKind, readonly string[]>>;
}

/** Past this a number is from before the reset of December 2025 (architecture/17 §3, A8). */
const SERIES_ENDS = 9999;
const NEAR_MS = 5 * 60_000;
const minuteOf = (at: string): string => new Date(at).toISOString().slice(0, 16);
const byTime = <T extends { readonly id: string }>(at: (row: T) => string) => (a: T, b: T) =>
  Date.parse(at(a)) - Date.parse(at(b)) || (a.id < b.id ? -1 : 1); // prettier-ignore
function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

export function transform(old: Legacy, now: string): Migrated {
  const review = Object.fromEntries(
    Object.keys(REVIEW).map((k) => [k, new Set<string>()]),
  ) as Record<ReviewKind, Set<string>>;
  let textsChanged = 0;
  const words = (value: string): string => {
    const { text, changed } = plainText(value);
    if (changed) textsChanged += 1;
    return text;
  };
  const maybe = (value: string | null): string | null => (value === null ? null : words(value));

  // People. What the old app showed someone came from the profile, so that role goes first, and
  // every disagreement is for the lab to sign (REQ-MIG-05).
  const memberships = new Map(old.memberships.map((m) => [m.user_id, m]));
  const members = old.profiles.map((p) => {
    const own = memberships.get(p.id);
    if (!own) review.role_missing.add(p.id);
    else if (own.role !== p.role) review.role_disagrees.add(p.id);
    return {
      userId: p.id,
      role: roleOf(p.role),
      active: (p.is_active ?? true) && (own?.is_active ?? false),
    };
  });

  const patientIds = new Set(old.patients.map((p) => p.id));
  let lastPatient = 0;
  const patients = old.patients.map((p) => {
    const sex = sexOf(p.gender);
    if (sex === null) review.gender_unknown_word.add(p.id);
    const number = patientNumber(p.patient_id);
    if (number === null || number > SERIES_ENDS) review.patient_number_odd.add(p.id);
    else lastPatient = Math.max(lastPatient, number);
    return { id: p.id, number: p.patient_id, name: words(p.full_name), sex: sex ?? 'unknown' };
  });

  // Visits: the orders of one patient in one minute, as the old screen groups them (REQ-MIG-06).
  const orders = new Map(old.orders.map((o) => [o.id, o]));
  for (const o of old.orders)
    if (!patientIds.has(o.patient_id)) review.order_without_patient.add(o.id);
  const visits = [
    ...groupBy(
      [...old.orders].sort(byTime((o: LegacyOrder) => o.ordered_at)),
      (o) => `${o.patient_id} ${minuteOf(o.ordered_at)}`,
    ).values(),
  ].flatMap((group) => {
    const [first] = group;
    return first
      ? [
          {
            id: first.id,
            patientId: first.patient_id,
            at: first.ordered_at,
            orderIds: group.map((o) => o.id),
          },
        ]
      : [];
  });
  const visitOf = new Map(visits.flatMap((v) => v.orderIds.map((o) => [o, v.id] as const)));
  const visitsOfPatient = groupBy(visits, (v) => v.patientId);
  for (const own of visitsOfPatient.values()) {
    own.forEach((v, n) => {
      const before = own[n - 1];
      if (before && Date.parse(v.at) - Date.parse(before.at) <= NEAR_MS)
        review.visit_near_another.add(v.id);
    });
  }

  // A report belongs to the visit of its patient on the day of collection.
  const reported = new Set<string>();
  const reports = old.reports.map((r) => {
    const match = (visitsOfPatient.get(r.patient_id) ?? []).filter(
      (v) => dayOf(v.at) === dayOf(r.collection_date),
    );
    const visitId = match.length === 1 ? (match[0]?.id ?? null) : null;
    if (visitId === null) review.report_without_visit.add(r.id);
    // Until somebody looks, each visit it may be about counts as reported: closed is the safe side.
    for (const v of match) reported.add(v.id);
    const key = r.report_url === null ? null : storageKey(r.report_url, 'reports');
    if (key === null) review.report_file_odd.add(r.id);
    return { id: r.id, visitId, key, remarks: maybe(r.remarks) };
  });

  const results = [...groupBy(old.results, (r) => r.test_order_id)].flatMap(([orderId, rows]) => {
    if (!orders.has(orderId)) for (const r of rows) review.result_without_order.add(r.id);
    return rows.sort(byTime((r) => r.entered_at)).map((r, n) => ({
      id: r.id,
      orderId,
      version: n + 1,
      current: n === rows.length - 1,
      state: resultState(r.entered_at, reported.has(visitOf.get(orderId) ?? ''), now),
      notes: maybe(r.notes),
    }));
  });

  // Money. What was charged and paid stays as it was. Anything odd is listed, never repaired.
  const invoiceIds = new Set(old.invoices.map((n) => n.id));
  const itemsOf = groupBy(old.items, (i) => i.invoice_id);
  const invoicesOfVisit = new Map<string, Set<string>>();
  const invoiced = new Set<string>();
  for (const i of old.items) {
    if (!invoiceIds.has(i.invoice_id)) review.item_without_invoice.add(i.id);
    const visit = visitOf.get(i.test_order_id);
    if (visit === undefined) {
      review.item_without_order.add(i.id);
      continue;
    }
    if (!invoiceIds.has(i.invoice_id)) continue;
    invoiced.add(i.test_order_id);
    invoicesOfVisit.set(visit, (invoicesOfVisit.get(visit) ?? new Set()).add(i.invoice_id));
  }
  for (const o of old.orders) if (!invoiced.has(o.id)) review.order_without_invoice.add(o.id);
  for (const [visit, own] of invoicesOfVisit)
    if (own.size > 1) review.visit_many_invoices.add(visit);

  const insurerOf = new Map(old.patients.map((p) => [p.id, p.insurance_provider]));
  const providers = new Map<string, string>();
  const nextInvoice: Record<string, number> = {};
  const lines: Migrated['lines'][number][] = [];
  const payments: Migrated['payments'][number][] = [];
  const invoices = old.invoices.map((n) => {
    const amount = (value: string): bigint => {
      const a = cents(value);
      if (a.rounded) review.invoice_rounded.add(n.id);
      return a.cents;
    };
    const total = amount(n.total_amount);
    const paid = amount(n.amount_paid);
    const discount = amount(n.discount_amount ?? '0');
    const items = itemsOf.get(n.id) ?? [];
    let charged = 0n;
    for (const i of items) {
      if (i.is_category_item) continue;
      const price = amount(i.price);
      charged += price;
      lines.push({ id: i.id, invoiceId: n.id, amount: price });
    }
    if (charged - discount !== total) review.invoice_total_differs.add(n.id);
    if (
      new Set(items.map((i) => visitOf.get(i.test_order_id)).filter((v) => v !== undefined)).size >
      1
    )
      review.visit_split_invoice.add(n.id);
    if (!patientIds.has(n.patient_id)) review.invoice_without_patient.add(n.id);
    if (paid > total) review.invoice_overpaid.add(n.id);
    const fits =
      n.status === 'paid'
        ? paid >= total
        : n.status === 'partially_paid'
          ? paid > 0n && paid < total
          : n.status === 'cancelled'
            ? paid === 0n
            : paid === 0n;
    if (!fits) review.invoice_status_differs.add(n.id);
    const day = dayOf(n.ordered_at);
    if (paid !== 0n) payments.push({ invoiceId: n.id, day, amount: paid });
    const number = invoiceNumber(n.invoice_number);
    if (number === null) review.invoice_number_odd.add(n.id);
    else nextInvoice[number.year] = Math.max(nextInvoice[number.year] ?? 1, number.number + 1);
    const mode = modeOf(n.invoice_type);
    let provider: string | null = null;
    if (mode === 'credit') {
      const name = words(insurerOf.get(n.patient_id) ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      if (name === '') review.credit_without_provider.add(n.id);
      else {
        provider = providerKey(name);
        if (!providers.has(provider)) providers.set(provider, name);
      }
    }
    return {
      id: n.id,
      number: n.invoice_number,
      day,
      mode,
      providerKey: provider,
      total,
      discount,
      legacyStatus: n.status,
      notes: maybe(n.notes),
    };
  });

  return {
    members,
    patients,
    visits,
    results,
    reports,
    providers: [...providers].map(([key, name]) => ({ key, name })),
    invoices,
    lines,
    payments,
    counters: { nextPatient: lastPatient + 1, nextInvoice },
    textsChanged,
    review: Object.fromEntries(
      Object.entries(review).map(([k, ids]) => [k, [...ids].sort()]),
    ) as Record<ReviewKind, string[]>,
  };
}
