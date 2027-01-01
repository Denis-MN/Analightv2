// A made-up old lab (D-45, D-73). Every name, number and amount here is invented. Each oddity
// that architecture/17 tells us to expect is planted once, so the tests know what must be found.
import type { Legacy, LegacyInvoice, LegacyItem, LegacyOrder, LegacyResult } from './legacy.js';
import type { ReviewKind } from './transform.js';

/** The moment the made-up migration runs. */
export const NOW = '2030-06-30T12:00:00.000Z';

const id = (kind: number, n: number): string =>
  `${kind.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
/** The same numbers every time. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % sides;
  };
}
const two = (cents: number): string => (cents / 100).toFixed(2);

export interface Synthetic {
  readonly legacy: Legacy;
  /** What was planted, by kind: the ids that must come up for review. */
  readonly planted: Readonly<Partial<Record<ReviewKind, readonly string[]>>>;
}

export function makeLegacy(patientCount = 200, seed = 7): Synthetic {
  const roll = dice(seed);
  const start = Date.parse('2030-01-02T05:00:00.000Z');
  const orders: LegacyOrder[] = [];
  const results: LegacyResult[] = [];
  const reports: Legacy['reports'][number][] = [];
  const invoices: LegacyInvoice[] = [];
  const items: LegacyItem[] = [];
  const patients = Array.from({ length: patientCount }, (_, n) => ({
    id: id(1, n),
    patient_id: `ANL-${String(n + 1).padStart(4, '0')}`,
    full_name: `Test Patient ${String(n + 1)}`,
    gender: ['male', 'Female', 'M', 'f ', 'Other', ''][roll(6)] ?? '',
    insurance_provider: ['Test Insurer A', ' test  insurer a', 'Test Insurer B'][roll(3)] ?? null,
  }));

  const visit = (
    patient: number,
    at: number,
    plan: {
      readonly paid?: 'all' | 'some' | 'none';
      readonly type?: LegacyInvoice['invoice_type'];
      readonly report?: boolean;
    } = {},
  ) => {
    const n = invoices.length;
    const when = (ms: number): string => new Date(at + ms).toISOString();
    const own = Array.from({ length: 1 + roll(3) }, (_, k) => {
      const order = {
        id: id(2, orders.length),
        patient_id: id(1, patient),
        ordered_at: when(k * 400),
      };
      orders.push(order);
      results.push({
        id: id(3, results.length),
        test_order_id: order.id,
        entered_at: when(3_600_000),
        notes: null,
      });
      items.push({
        id: id(5, items.length),
        invoice_id: id(4, n),
        test_order_id: order.id,
        price: two(5_000 + roll(40) * 2_550),
        is_category_item: false,
      });
      return order;
    });
    const sum = items
      .filter((i) => i.invoice_id === id(4, n))
      .reduce((s, i) => s + Math.round(Number(i.price) * 100), 0);
    const discount = roll(4) === 0 ? 1_000 : 0;
    const total = sum - discount;
    const paid = { all: total, some: 1_500, none: 0 }[plan.paid ?? 'all'];
    invoices.push({
      id: id(4, n),
      invoice_number: `INV-2030-${String(n + 1).padStart(4, '0')}`,
      patient_id: id(1, patient),
      invoice_type: plan.type ?? 'cash',
      ordered_at: when(0),
      total_amount: two(total),
      amount_paid: two(paid),
      discount_amount: discount === 0 ? null : two(discount),
      status: paid === 0 ? 'pending' : paid === total ? 'paid' : 'partially_paid',
      notes: null,
    });
    if (plan.report ?? true) {
      const report = id(6, reports.length);
      reports.push({
        id: report,
        patient_id: id(1, patient),
        collection_date: when(0),
        report_url: `${id(0, 1)}/${report}.pdf`,
        remarks: null,
      });
    }
    return { orders: own, invoice: n };
  };
  const day = 86_400_000;
  // The plain part: one visit for each patient, late evenings too, so days in Kenya matter.
  patients.forEach((_, n) => {
    visit(n, start + (n % 120) * day + roll(17) * 3_600_000 + roll(60) * 60_000, {
      paid: (['all', 'all', 'some', 'none'] as const)[roll(4)] ?? 'all',
      type: (['cash', 'cash', 'insurance', 'corporate'] as const)[roll(4)] ?? 'cash',
    });
  });

  // From here on, one of each oddity. Each on a day of its own.
  const planted: Partial<Record<ReviewKind, string[]>> = {};
  const plant = (kind: ReviewKind, ...ids: string[]): void => {
    (planted[kind] ??= []).push(...ids);
  };
  let quiet = start + 130 * day;
  const next = (): number => (quiet += day);
  const change = (n: number, to: Partial<LegacyInvoice>): string => {
    const invoice = invoices[n];
    if (!invoice) throw new Error('no such invoice');
    invoices[n] = { ...invoice, ...to };
    return invoice.id;
  };
  const addPatient = (to: Partial<Legacy['patients'][number]>): number => {
    const n = patients.length;
    patients.push({
      id: id(1, n),
      patient_id: `ANL-${String(n + 1).padStart(4, '0')}`,
      full_name: `Test Patient ${String(n + 1)}`,
      gender: 'female',
      insurance_provider: null,
      ...to,
    });
    return n;
  };

  plant('gender_unknown_word', id(1, addPatient({ gender: 'not stated' })));
  plant('patient_number_odd', id(1, addPatient({ patient_id: 'ANL-10042' })));
  addPatient({ full_name: '<b>Test</b> Patient &amp; Co' });

  // Two rows for one order: an edit that added instead of changing (L1).
  const edited = visit(0, next(), { report: false }).orders[0];
  if (edited) results.push({ id: id(3, results.length), test_order_id: edited.id, entered_at: new Date(quiet + 7_200_000).toISOString(), notes: 'WBC < 4 <script>alert(1)</script><i>checked</i>' }); // prettier-ignore

  // A panel: its tests are shown, not charged.
  const panel = visit(1, next());
  const inPanel = {
    id: id(2, orders.length),
    patient_id: id(1, 1),
    ordered_at: new Date(quiet).toISOString(),
  };
  orders.push(inPanel);
  items.push({
    id: id(5, items.length),
    invoice_id: id(4, panel.invoice),
    test_order_id: inPanel.id,
    price: '900.00',
    is_category_item: true,
  });

  // Saved in five steps, and one failed (G16).
  const lost = {
    id: id(2, orders.length),
    patient_id: id(1, 2),
    ordered_at: new Date(next()).toISOString(),
  };
  orders.push(lost);
  plant('order_without_invoice', lost.id);

  const first = visit(3, next(), { report: false });
  const close = visit(3, quiet + 3 * 60_000, { report: false });
  plant('visit_near_another', close.orders[0]?.id ?? '');
  const both = id(6, reports.length);
  reports.push({
    id: both,
    patient_id: id(1, 3),
    collection_date: new Date(quiet).toISOString(),
    report_url: `https://old.example.test/storage/v1/object/sign/reports/${id(0, 1)}/a%20b.pdf?token=x`,
    remarks: null,
  });
  plant('report_without_visit', both);

  // An item of one visit on the invoice of another.
  const strayOrder = first.orders[0];
  const far = visit(3, next(), { report: false });
  if (strayOrder) {
    items.push({
      id: id(5, items.length),
      invoice_id: id(4, far.invoice),
      test_order_id: strayOrder.id,
      price: '0',
      is_category_item: false,
    });
    plant('visit_split_invoice', id(4, far.invoice));
    plant('visit_many_invoices', strayOrder.id);
  }

  const noFile = visit(4, next());
  const report = reports.at(-1);
  if (report) {
    reports[reports.length - 1] = { ...report, report_url: 'https://old.example.test/elsewhere/a.pdf', remarks: 'Fine<br>See &lt;b&gt;note&lt;/b&gt;' }; // prettier-ignore
    plant('report_file_odd', report.id);
  }
  change(noFile.invoice, { notes: 'Plain words, 3 > 2' });

  plant('invoice_number_odd', change(visit(5, next()).invoice, { invoice_number: 'X-77' }));
  plant(
    'invoice_total_differs',
    change(visit(6, next(), { paid: 'none' }).invoice, { total_amount: '123.45' }),
  );
  const over = change(visit(7, next()).invoice, { amount_paid: '999999.00' });
  plant('invoice_overpaid', over);
  plant(
    'invoice_status_differs',
    change(visit(8, next(), { paid: 'none' }).invoice, { status: 'paid' }),
  );
  const uneven = visit(9, next(), { paid: 'none' });
  const thin = invoices[uneven.invoice];
  if (thin)
    plant('invoice_rounded', change(uneven.invoice, { total_amount: `${thin.total_amount}4` }));
  plant(
    'credit_without_provider',
    change(visit(addPatient({}), next(), { paid: 'none' }).invoice, { invoice_type: 'insurance' }),
  );
  // The highest number of the year before.
  change(visit(10, next()).invoice, { invoice_number: 'INV-2029-0412' });

  // Rows that point at nothing.
  const noPatient = {
    id: id(2, orders.length),
    patient_id: id(1, 999_999),
    ordered_at: new Date(next()).toISOString(),
  };
  orders.push(noPatient);
  plant('order_without_patient', noPatient.id);
  plant('order_without_invoice', noPatient.id);
  const noOrder = id(3, results.length);
  results.push({
    id: noOrder,
    test_order_id: id(2, 999_999),
    entered_at: new Date(quiet).toISOString(),
    notes: null,
  });
  plant('result_without_order', noOrder);
  plant(
    'invoice_without_patient',
    change(visit(11, next(), { report: false }).invoice, { patient_id: id(1, 999_999) }),
  );
  const stray = id(5, items.length);
  items.push({
    id: stray,
    invoice_id: id(4, 999_999),
    test_order_id: id(2, 999_999),
    price: '50.00',
    is_category_item: false,
  });
  plant('item_without_invoice', stray);
  plant('item_without_order', stray);

  const person = (
    n: number,
    role: Legacy['profiles'][number]['role'],
    is_active: boolean | null = true,
  ) => ({ id: id(7, n), role, is_active });
  const profiles = [
    person(0, 'super_admin'),
    person(1, 'doctor', null),
    person(2, 'lab_technician'),
    person(3, 'finance_admin', false),
    person(4, 'doctor'),
  ];
  const memberships = profiles.slice(0, 4).map((p) => ({
    user_id: p.id,
    role: p.id === id(7, 1) ? ('lab_technician' as const) : p.role,
    is_active: true,
  }));
  plant('role_disagrees', id(7, 1));
  plant('role_missing', id(7, 4));

  return {
    legacy: { profiles, memberships, patients, orders, results, reports, invoices, items },
    planted,
  };
}
