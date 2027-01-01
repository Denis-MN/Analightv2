// One invoice to a provider for many credit visits, and what is paid on it (P1-13a, b).
// REQ-PRV-04 to 06, REQ-FIN-05, REQ-FIN-06, SEC-B-38,
// REQ-ACC-23, D-02, SEC-C-77. Synthetic people only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  PATIENTS_SHOWN_PER_HOUR,
  type getInvoice,
  type getMoneyCheck,
  type downloadProviderInvoice,
  type getFinanceOverview,
  type getProviderActivity,
  type getProviderBalances,
  type getProviderInvoice,
  type getVisit,
  type listBillable,
  type listProviderPatients,
  type listAllProviderInvoices,
  type listProviderInvoices,
  type ResponseOf,
  type searchInvoices,
  type unlockInvoiceLink,
} from '@labflow/contracts';
import { patients } from '@labflow/db';
import {
  asOwner,
  call,
  code,
  daysAgo,
  db,
  identity,
  join,
  pointers,
  setUp,
  useBench,
  visit,
} from './bench.js';

useBench();

type Visit = ResponseOf<typeof listBillable>['data'][number];
const reason = 'Synthetic reason';
const key = (): string => `test-key-${randomUUID()}`;
const answer = (r: LightMyRequestResponse) => [r.statusCode, code(r)];

/** A lab with Finance, a provider who pays in 45 days, and credit visits of 100.00 each. */
async function withProvider() {
  const lab = await setUp();
  const finance = await join(lab.lab, 'finance_officer');
  const addProvider = async (name: string): Promise<string> => {
    const [row] = await asOwner(
      lab.lab,
      sql`INSERT INTO app.providers (tenant_id, name, kind, terms_days, created_by)
          VALUES (${lab.lab}, ${name}, 'clinic', 45, ${finance}) RETURNING id`,
    );
    return String(row?.['id']);
  };
  const providerId = await addProvider('Test Provider 1');
  const visitOf = async (id: string) =>
    (await lab.get(`visits/${id}`)).json<ResponseOf<typeof getVisit>>();
  /** The visit's invoice. days: as if it was made that many days ago. */
  const visit = async (days = 0, provider = providerId) => {
    const body = {
      patientId: lab.patientId,
      bookingId: null,
      requester: { kind: 'self' },
      collected: { date: '2026-01-02', time: '08:15' },
      payment: { mode: 'credit', providerId: provider, memberNumber: 'TST-1', keepFromRequester: false }, // prettier-ignore
      items: [{ itemId: lab.itemId, specimens: [{ testId: lab.itemId, specimen: 'Serum' }] }],
      expectedTotal: '100.00',
    };
    const r = await call(lab.desk, 'POST', `/labs/${lab.lab}/visits`, body, key());
    expect(r.statusCode, r.body).toBe(201);
    const visitId = r.json<{ id: string }>().id;
    const v = await visitOf(visitId);
    if (days > 0) {
      await asOwner(
        lab.lab,
        sql`UPDATE app.invoices SET issue_date = issue_date - ${days}::int WHERE id = ${v.invoice.id}`,
      );
    }
    return { visitId, invoiceId: v.invoice.id, orderId: v.orders[0]?.id ?? '' };
  };
  const at = (path: string) => `/labs/${lab.lab}/${path}`;
  const billable = async (query = '', provider = providerId) => {
    const r = await call(finance, 'GET', at(`providers/${provider}/billable${query}`));
    expect(r.statusCode, r.body).toBe(200);
    return r.json<ResponseOf<typeof listBillable>>();
  };
  const create = (invoiceIds: string[], more: object = {}, as = finance, sent = key()) =>
    call(as, 'POST', at('provider-invoices'), {
      providerId,
      invoiceIds,
      expectedTotal: `${String(invoiceIds.length * 100)}.00`,
      ...more,
    }, sent); // prettier-ignore
  const created = async (invoiceIds: string[], more: object = {}): Promise<string> => {
    const r = await create(invoiceIds, more);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  const get = async (id: string) => {
    const r = await call(finance, 'GET', at(`provider-invoices/${id}`));
    expect(r.statusCode, r.body).toBe(200);
    return r.json<ResponseOf<typeof getProviderInvoice>>();
  };
  const cancel = (id: string, as = finance, mfaAge = 0) =>
    call(as, 'POST', at(`provider-invoices/${id}/cancel`), { reason }, undefined, mfaAge);
  /** As if it was issued that many days ago. It is due 45 days after. */
  const age = async (id: string, days: number) => {
    const rules = (on: SQL) => asOwner(lab.lab, sql`ALTER TABLE app.provider_invoices ${on} TRIGGER USER`); // prettier-ignore
    await rules(sql`DISABLE`);
    try {
      await asOwner(lab.lab, sql`UPDATE app.provider_invoices SET issue_date = issue_date - ${days}::int, due_date = due_date - ${days}::int WHERE id = ${id}`); // prettier-ignore
    } finally {
      await rules(sql`ENABLE`);
    }
  };
  /** As the API's own role. */
  const as = (query: SQL) =>
    db.withTenant({ tenantId: lab.lab, userId: finance, requestId: 'test-app' }, (tx) =>
      tx.execute(query),
    );
  return { ...lab, finance, providerId, addProvider, visitOf, visit, at, billable, create, created, get, cancel, age, as }; // prettier-ignore
}
const ids = (visits: readonly Visit[]) => visits.map((v) => v.invoiceId);
/** The rule that refused, wherever drizzle put it. */
const rule = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
  } catch (error) {
    return (error as { cause?: { constraint?: string } }).cause?.constraint ?? error;
  }
  return 'allowed';
};

describe('visits to bill (REQ-PRV-05)', () => {
  it('are the credit visits of this provider, in those days, oldest first', async () => {
    const t = await withProvider();
    const today = await t.visit();
    const old = await t.visit(40);
    const other = await t.addProvider('Test Provider 2');
    await t.visit(0, other);
    await t.order([t.itemId]);

    const all = await t.billable();
    expect(ids(all.data)).toEqual([old.invoiceId, today.invoiceId]);
    expect(all.more).toBe(false);
    expect(all.data[0]).toMatchObject({
      date: daysAgo(40),
      visit: { id: old.visitId },
      patient: { id: t.patientId, patientNumber: 'TST-0001' },
      memberNumber: 'TST-1',
      tests: [{ listPrice: '100.00', price: '100.00' }],
      discount: '0.00',
      total: '100.00',
    });
    expect(ids((await t.billable(`?from=${daysAgo(40)}&to=${daysAgo(40)}`)).data)).toEqual([
      old.invoiceId,
    ]);
    expect((await t.billable(`?from=${daysAgo(39)}&to=${daysAgo(1)}`)).data).toEqual([]);
    const looks = await asOwner(
      t.lab,
      sql`SELECT entity_id FROM audit.audit_events WHERE action = 'read.list_billable'`,
    );
    expect(looks).toHaveLength(3);
    expect(looks[0]).toEqual({ entity_id: t.providerId });
  });

  it('leave out what is cancelled or owes nothing', async () => {
    const t = await withProvider();
    const [gone, free] = [await t.visit(), await t.visit()];
    const url = (v: { invoiceId: string }) => t.at(`invoices/${v.invoiceId}`);
    await call(t.finance, 'POST', `${url(gone)}/cancel`, { reason });
    await call(t.finance, 'PUT', `${url(free)}/discount`, {
      discount: { kind: 'percent', value: '100', label: 'Synthetic' },
    });
    expect((await t.billable()).data).toEqual([]);
    expect(answer(await t.create([gone.invoiceId]))).toEqual([409, 'BILLABLE_CHANGED']);
    expect(answer(await t.create([free.invoiceId], { expectedTotal: '0.00' }))).toEqual([
      409,
      'BILLABLE_CHANGED',
    ]);
  });
});

describe('a provider invoice (REQ-PRV-05)', () => {
  it('takes the next PRV number, and is due by the terms', async () => {
    const t = await withProvider();
    const [a, b, later] = [await t.visit(20), await t.visit(3), await t.visit()];
    const id = await t.created([b.invoiceId, a.invoiceId]);
    const n = await t.get(id);
    expect(n).toMatchObject({
      invoiceNumber: `PRV-${daysAgo(0).slice(0, 4)}-0001`,
      status: 'issued',
      provider: { id: t.providerId, name: 'Test Provider 1', kind: 'clinic' },
      periodFrom: daysAgo(20),
      periodTo: daysAgo(3),
      issueDate: daysAgo(0),
      dueDate: daysAgo(-45),
      visits: 2,
      total: '200.00',
      createdBy: 'Test User 1',
      cancelled: null,
    });
    expect(ids(n.items)).toEqual([a.invoiceId, b.invoiceId]);
    // Names, prices and numbers only (REQ-ACC-23).
    expect(Object.keys(n.items[0] ?? {}).sort()).toEqual(
      ['date', 'discount', 'invoiceId', 'invoiceNumber', 'memberNumber', 'paid', 'patient', 'tests', 'total', 'visit'], // prettier-ignore
    );
    expect(ids((await t.billable()).data)).toEqual([later.invoiceId]);
    expect((await t.get(await t.created([later.invoiceId]))).invoiceNumber).toMatch(/-0002$/);

    const list = await call(t.finance, 'GET', t.at(`providers/${t.providerId}/provider-invoices`));
    const { data } = list.json<ResponseOf<typeof listProviderInvoices>>();
    expect(data.map((p) => [p.visits, p.total])).toEqual([
      [1, '100.00'],
      [2, '200.00'],
    ]);
    expect(list.body).not.toContain('TST-0001');
  });

  it('is overdue the day after its due date', async () => {
    const t = await withProvider();
    const id = await t.created([(await t.visit()).invoiceId]);
    const due = (days: number) =>
      asOwner(
        t.lab,
        sql`UPDATE app.provider_invoices SET issue_date = issue_date - 90,
                   due_date = app.lab_today(tenant_id) - ${days}::int WHERE id = ${id}`,
      );
    await due(0);
    expect((await t.get(id)).status).toBe('issued');
    await due(1);
    expect((await t.get(id)).status).toBe('overdue');
  });

  it('bills a visit once, also when two people press at once', async () => {
    const t = await withProvider();
    const [a, b] = [(await t.visit()).invoiceId, (await t.visit()).invoiceId];
    const both = await Promise.all([t.create([a, b]), t.create([b, a])]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(both.filter((r) => r.statusCode === 409).map(code)).toEqual(['BILLABLE_CHANGED']);
    // The refused one left nothing, so no number is skipped.
    expect(await asOwner(t.lab, sql`SELECT last_value FROM app.tenant_counters
      WHERE kind = 'provider_invoice'`)).toEqual([{ last_value: 1 }]); // prettier-ignore
  });

  it('is saved once, however often the same one is sent', async () => {
    const t = await withProvider();
    const a = (await t.visit()).invoiceId;
    const sent = key();
    const first = await t.create([a], {}, t.finance, sent);
    const again = await t.create([a], {}, t.finance, sent);
    expect(again.json()).toEqual(first.json());
  });

  it("refuses another sum, another provider's visit, and another lab's", async () => {
    const t = await withProvider();
    const a = (await t.visit()).invoiceId;
    const other = await t.addProvider('Test Provider 2');
    const theirs = (await t.visit(0, other)).invoiceId;
    const elsewhere = await withProvider();
    const foreign = (await elsewhere.visit()).invoiceId;
    const changed = [409, 'BILLABLE_CHANGED'];
    expect(answer(await t.create([a], { expectedTotal: '99.00' }))).toEqual(changed);
    expect(answer(await t.create([a, theirs]))).toEqual(changed);
    expect(answer(await t.create([a, foreign]))).toEqual(changed);
    expect((await t.create([a], { providerId: elsewhere.providerId })).statusCode).toBe(404);
    expect((await t.create([])).statusCode).toBe(400);
    expect((await t.create([a, a])).statusCode).toBe(400);
    expect(await asOwner(t.lab, sql`SELECT 1 FROM app.provider_invoices`)).toEqual([]);
  });

  it('is only for a verified lab (D-02)', async () => {
    const t = await withProvider();
    const a = (await t.visit()).invoiceId;
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'pending_review' WHERE id = ${t.lab}`);
    expect(answer(await t.create([a]))).toEqual([403, 'LAB_NOT_VERIFIED']);
  });

  it('is made by Finance and Lab Admins. The front desk may not', async () => {
    const t = await withProvider();
    const a = (await t.visit()).invoiceId;
    const id = await t.created([a]);
    const admin = await join(t.lab, 'lab_admin');
    for (const who of [t.desk, t.technician]) {
      expect((await t.create([a], {}, who)).statusCode).toBe(403);
      expect((await t.cancel(id, who)).statusCode).toBe(403);
      const list = await call(who, 'GET', t.at(`providers/${t.providerId}/billable`));
      expect(list.statusCode).toBe(403);
    }
    expect((await t.cancel(id, admin)).statusCode).toBe(204);
  });
});

describe('a visit on a provider invoice stands (REQ-PRV-04, W-15)', () => {
  it('no price, discount, move, cancelled test or cancelled invoice. Cancelling frees it', async () => {
    const t = await withProvider();
    const v = await t.visit();
    const url = t.at(`invoices/${v.invoiceId}`);
    const invoice = async () =>
      (await call(t.finance, 'GET', url)).json<ResponseOf<typeof getInvoice>>();
    const before = await invoice();
    expect(before.providerInvoice).toBeNull();
    const id = await t.created([v.invoiceId]);
    const number = (await t.get(id)).invoiceNumber;
    expect((await invoice()).providerInvoice).toEqual({ id, invoiceNumber: number });

    const price = () =>
      call(t.finance, 'PUT', `${url}/lines/${before.lines[0]?.id ?? ''}/price`, { price: '90', reason }); // prettier-ignore
    const moves = { payment: { mode: 'cash' }, reason };
    const billed = [409, 'INVOICE_BILLED'];
    expect(answer(await price())).toEqual(billed);
    expect(answer(await call(t.finance, 'PUT', `${url}/discount`, {
      discount: { kind: 'percent', value: '5', label: 'Synthetic' },
    }))).toEqual(billed); // prettier-ignore
    expect(answer(await call(t.finance, 'PUT', `${url}/payer`, moves))).toEqual(billed);
    expect(answer(await call(t.finance, 'POST', `${url}/cancel`, { reason }))).toEqual(billed);
    const order = t.at(`orders/${v.orderId}/cancel`);
    expect(answer(await call(t.technician, 'POST', order, { reason }))).toEqual(billed);
    expect(await invoice()).toEqual({ ...before, providerInvoice: { id, invoiceNumber: number } });

    expect(answer(await t.cancel(id, t.finance, 16 * 60))).toEqual([401, 'MFA_REQUIRED']);
    expect((await t.cancel(id)).statusCode).toBe(204);
    expect(answer(await t.cancel(id))).toEqual([409, 'INVOICE_STATE_CONFLICT']);
    expect(await t.get(id)).toMatchObject({
      status: 'cancelled',
      total: '100.00',
      visits: 1,
      cancelled: { by: 'Test User 1', reason },
    });
    expect((await invoice()).providerInvoice).toBeNull();
    expect((await price()).statusCode).toBe(204);
    expect((await t.billable()).data.map((b) => b.total)).toEqual(['90.00']);
    expect((await t.create([v.invoiceId], { expectedTotal: '90.00' })).statusCode).toBe(201);
    // The cancelled one still says what it said.
    expect((await t.get(id)).total).toBe('100.00');
  });

  it('billing it and moving it at the same moment never both happen', async () => {
    const t = await withProvider();
    for (let i = 0; i < 4; i++) {
      const v = await t.visit();
      const move = { payment: { mode: 'cash' }, reason };
      const [made, moved] = await Promise.all([
        t.create([v.invoiceId]),
        call(t.finance, 'PUT', t.at(`invoices/${v.invoiceId}/payer`), move),
      ]);
      expect([made.statusCode, moved.statusCode].sort()).toSatisfy(
        (s: number[]) => s.join() === '201,409' || s.join() === '204,409',
      );
    }
  });

  it('is in the list of every provider, and in the invoice list while it is live (W-14)', async () => {
    const t = await withProvider();
    const other = await t.addProvider('Test Provider 2');
    const [a, b] = [await t.visit(), await t.visit(0, other)];
    const first = await t.created([a.invoiceId]);
    const second = await t.created([b.invoiceId], { providerId: other });
    const all = async (as = t.finance) => call(as, 'GET', t.at('provider-invoices'));
    const { data, more } = (await all()).json<ResponseOf<typeof listAllProviderInvoices>>();
    expect(more).toBe(false);
    expect(data.map((p) => [p.id, p.provider])).toEqual([
      [second, { id: other, name: 'Test Provider 2' }],
      [first, { id: t.providerId, name: 'Test Provider 1' }],
    ]);
    expect((await all(await join(t.lab, 'pathologist'))).statusCode).toBe(403);
    const on = async () => {
      const r = await call(t.finance, 'POST', t.at('invoices/search'), { providerId: other });
      return r.json<ResponseOf<typeof searchInvoices>>().data.map((n) => n.providerInvoice);
    };
    expect(await on()).toEqual([{ id: second, invoiceNumber: data[0]?.invoiceNumber }]);
    expect((await t.cancel(second)).statusCode).toBe(204);
    expect(await on()).toEqual([null]);
  });

  it('no longer counts as credit to bill in the invoice list', async () => {
    const t = await withProvider();
    const [a] = [await t.visit(), await t.visit()];
    await t.created([a.invoiceId]);
    const r = await call(t.finance, 'POST', t.at('invoices/search'), {});
    expect(r.json<ResponseOf<typeof searchInvoices>>().sums).toMatchObject({
      invoiced: '200.00',
      onCredit: '100.00',
      creditVisits: 1,
    });
  });
});

describe('what a provider pays (REQ-PRV-06, REQ-FIN-05, REQ-FIN-06)', () => {
  /** Three visits of 100.00 on one provider invoice, oldest first. */
  async function owed() {
    const t = await withProvider();
    const visits: string[] = [];
    for (const days of [9, 5, 1]) visits.push((await t.visit(days)).invoiceId);
    const id = await t.created(visits);
    const pay = (amount: string, more: object = {}, as = t.finance, sent = key()) =>
      call(as, 'POST', t.at(`provider-invoices/${id}/payments`), { amount, method: 'cheque', reference: 'TST-1', paidOn: daysAgo(0), split: null, ...more }, sent); // prettier-ignore
    const paid = async (amount: string, more: object = {}): Promise<string> => {
      const r = await pay(amount, more);
      expect(r.statusCode, r.body).toBe(201);
      return r.json<{ id: string }>().id;
    };
    const resplit = (payment: string, split: object[], as = t.finance, mfaAge = 0, why = reason) =>
      call(as, 'PUT', t.at(`payments/${payment}/split`), { split, reason: why }, undefined, mfaAge);
    const voids = (payment: string) =>
      call(t.finance, 'POST', t.at(`payments/${payment}/void`), { reason });
    const now = () => t.get(id);
    /** What is paid on each visit. */
    const shares = async () => (await now()).items.map((i) => i.paid);
    const part = (visit: number, amount: string) => ({ invoiceId: visits[visit] ?? '', amount });
    const patientInvoice = async (visit: number) =>
      (await call(t.finance, 'GET', t.at(`invoices/${visits[visit] ?? ''}`))).json<
        ResponseOf<typeof getInvoice>
      >();
    return { ...t, id, visits, pay, paid, resplit, voids, now, shares, part, patientInvoice };
  }
  const field = (r: LightMyRequestResponse) => [r.statusCode, pointers(r)];

  it('a part fills the oldest first. The rest makes all of it paid', async () => {
    const t = await owed();
    await t.paid('150.50', { reference: 'TST-77' });
    expect(await t.now()).toMatchObject({
      status: 'partially_paid',
      total: '300.00',
      paid: '150.50',
      balance: '149.50',
      payments: [
        {
          amount: '150.50',
          method: 'cheque',
          reference: 'TST-77',
          paidOn: daysAgo(0),
          recordedBy: 'Test User 1',
          voided: null,
          split: [t.part(0, '100.00'), t.part(1, '50.50')],
          splitChanged: null,
        },
      ],
    });
    expect(await t.shares()).toEqual(['100.00', '50.50', '0.00']);
    expect(await t.patientInvoice(0)).toMatchObject({ status: 'paid', balance: '0.00' });
    expect(await t.patientInvoice(1)).toMatchObject({
      status: 'partially_paid',
      paid: '50.50',
      payments: [],
      providerPayments: [
        {
          amount: '50.50',
          method: 'cheque',
          reference: 'TST-77',
          by: 'Test User 1',
          splitChangedBy: null,
        },
      ],
    });
    await t.paid('149.50');
    expect(await t.now()).toMatchObject({ status: 'paid', balance: '0.00' });
    expect(await t.shares()).toEqual(['100.00', '100.00', '100.00']);
  });

  it('can be split by hand, and again later with a reason and a fresh code (SEC-B-38)', async () => {
    const t = await owed();
    const payment = await t.paid('120', { split: [t.part(2, '100'), t.part(0, '20')] });
    expect(await t.shares()).toEqual(['20.00', '0.00', '100.00']);
    const other = [t.part(1, '60'), t.part(2, '60')];
    expect(answer(await t.resplit(payment, other, t.finance, 16 * 60))).toEqual([401, 'MFA_REQUIRED']); // prettier-ignore
    expect((await t.resplit(payment, other, t.finance, 0, '')).statusCode).toBe(400);
    expect((await t.resplit(payment, other, t.desk)).statusCode).toBe(403);
    expect(await t.shares()).toEqual(['20.00', '0.00', '100.00']);
    expect((await t.resplit(payment, other)).statusCode).toBe(204);
    expect(await t.shares()).toEqual(['0.00', '60.00', '60.00']);
    expect((await t.now()).payments[0]).toMatchObject({
      split: [t.part(1, '60.00'), t.part(2, '60.00')],
      splitChanged: { by: 'Test User 1', reason },
    });
    expect(await t.patientInvoice(0)).toMatchObject({ paid: '0.00', providerPayments: [] });
    expect(await t.patientInvoice(1)).toMatchObject({
      providerPayments: [{ by: 'Test User 1', splitChangedBy: 'Test User 1' }],
    });
    // A Lab Admin sees it on the daily money card. It is no reason for the email.
    const admin = await join(t.lab, 'lab_admin');
    const check = (await call(admin, 'GET', t.at('money-check'))).json<
      ResponseOf<typeof getMoneyCheck>
    >();
    expect(check.kinds.filter((k) => k.count > 0)).toEqual([
      { kind: 'changed_split', count: 1, total: '120.00', by: ['Test User 1'] },
    ]);
    // What it was stays.
    const kept = await asOwner(t.lab, sql`SELECT round, count(*)::int AS parts, bool_or(live) AS live
      FROM app.payment_splits GROUP BY round ORDER BY round`); // prettier-ignore
    expect(kept).toEqual([
      { round: 1, parts: 2, live: false },
      { round: 2, parts: 2, live: true },
    ]);
  });

  it('refuses a split that is not the payment, gives a visit too much, or goes elsewhere', async () => {
    const t = await owed();
    const split = (...parts: object[]) => ({ split: parts });
    const refused = (why: string) => [400, [['/body/split', why]]];
    expect(field(await t.pay('50', split(t.part(0, '49.99'))))).toEqual(refused('sum'));
    expect(field(await t.pay('101', split(t.part(0, '101'))))).toEqual(refused('over'));
    const later = (await t.visit()).invoiceId;
    const elsewhere = (await (await withProvider()).visit()).invoiceId;
    expect(field(await t.pay('5', split({ invoiceId: later, amount: '5' })))).toEqual(
      refused('elsewhere'),
    );
    expect(field(await t.pay('5', split({ invoiceId: elsewhere, amount: '5' })))).toEqual(
      refused('sum'),
    );
    expect((await t.pay('5', split(t.part(0, '2'), t.part(0, '3')))).statusCode).toBe(400);
    const payment = await t.paid('50');
    expect(field(await t.resplit(payment, [t.part(0, '51')]))).toEqual(refused('sum'));
    expect(field(await t.resplit(payment, [{ invoiceId: later, amount: '50' }]))).toEqual(
      refused('elsewhere'),
    );
    expect(await t.shares()).toEqual(['50.00', '0.00', '0.00']);
    expect((await t.now()).payments).toHaveLength(1);
  });

  it('never takes more than is owed, also from two people at once', async () => {
    const t = await owed();
    expect(field(await t.pay('300.01'))).toEqual([400, [['/body/amount', 'over_balance']]]);
    const both = await Promise.all([t.pay('200'), t.pay('200', { reference: 'TST-2' })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 400]);
    expect((await t.now()).paid).toBe('200.00');
    const sent = key();
    const first = await t.pay('10', {}, t.finance, sent);
    expect((await t.pay('10', {}, t.finance, sent)).json()).toEqual(first.json());
    expect((await t.now()).paid).toBe('210.00');
  });

  it('a void undoes the split on every visit, and frees the M-Pesa code', async () => {
    const t = await owed();
    const code1 = { method: 'mpesa', reference: 'tst0000001' };
    const payment = await t.paid('250', code1);
    expect(field(await t.pay('10', code1))).toEqual([400, [['/body/reference', 'used']]]);
    // Also for a patient who pays cash.
    const cash = await t.order([t.itemId]);
    const made = (await t.visitOf(cash)).invoice;
    const invoiceId = made.id;
    const own = (sent = key()) =>
      call(t.desk, 'POST', t.at(`invoices/${invoiceId}/payments`), { amount: '10', method: 'mpesa', reference: 'TST0000001', paidOn: daysAgo(0) }, sent); // prettier-ignore
    const used = await own();
    expect(field(used)).toEqual([400, [['/body/reference', 'used']]]);
    expect(used.body).toContain('PRV-');

    expect(answer(await t.cancel(t.id))).toEqual([409, 'INVOICE_PAID']);
    expect((await t.voids(payment)).statusCode).toBe(204);
    expect(answer(await t.voids(payment))).toEqual([409, 'PAYMENT_VOIDED']);
    expect(await t.shares()).toEqual(['0.00', '0.00', '0.00']);
    expect(await t.now()).toMatchObject({
      status: 'issued',
      paid: '0.00',
      payments: [{ voided: { by: 'Test User 1', reason }, split: [{}, {}, {}] }],
    });
    expect(answer(await t.resplit(payment, [t.part(0, '100'), t.part(1, '100'), t.part(2, '50')]))).toEqual([409, 'PAYMENT_VOIDED']); // prettier-ignore
    expect((await own()).statusCode).toBe(201);
    expect((await t.cancel(t.id)).statusCode).toBe(204);
    expect(answer(await t.pay('10'))).toEqual([409, 'INVOICE_STATE_CONFLICT']);
  });

  it('needs a number, a day and a way providers pay. Not for the front desk', async () => {
    const t = await owed();
    for (const bad of [
      { reference: '' },
      { reference: null },
      { method: 'cash' },
      { method: 'mpesa', reference: 'no' },
      { paidOn: daysAgo(-1) },
      { paidOn: daysAgo(32) },
    ]) {
      expect((await t.pay('10', bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await t.pay('0')).statusCode).toBe(400);
    expect((await t.pay('10', {}, t.desk)).statusCode).toBe(403);
    expect((await t.now()).payments).toEqual([]);
  });

  it('paying, splitting again and voiding at the same moment never lose money', async () => {
    const t = await owed();
    const payment = await t.paid('100');
    for (let i = 0; i < 3; i++) {
      await Promise.all([
        t.pay('10', { reference: `TST-${String(i)}` }),
        t.resplit(payment, [t.part(i, '50'), t.part((i + 1) % 3, '50')]),
      ]);
    }
    const [v, s] = await Promise.all([
      t.voids(payment),
      t.resplit(payment, [t.part(0, '40'), t.part(1, '60')]),
    ]);
    expect(v.statusCode).toBe(204);
    expect([204, 409]).toContain(s.statusCode);
    const n = await t.now();
    const live = n.payments.filter((p) => !p.voided);
    const cents = (all: readonly string[]) =>
      all.reduce((a, b) => a + Math.round(Number(b) * 100), 0);
    expect(cents(n.items.map((i) => i.paid))).toBe(cents([n.paid]));
    expect(cents(live.map((p) => p.amount))).toBe(cents([n.paid]));
  });

  it('the database keeps the sums, whatever it is told', async () => {
    const t = await owed();
    const payment = await t.paid('100');
    await t.as(sql`UPDATE app.provider_invoices SET total = 1`);
    await t.as(sql`UPDATE app.payment_splits SET live = false`);
    expect(await t.shares()).toEqual(['100.00', '0.00', '0.00']);
    const alone = sql`INSERT INTO app.payments (tenant_id, provider_invoice_id, amount, method,
        reference, paid_on, recorded_by)
      VALUES (app.current_tenant_id(), ${t.id}, 10, 'bank', 'TST-3', current_date, ${t.finance})`;
    expect(await rule(t.as(alone))).toBe('payment_splits_add_up');
    const onBoth = sql`INSERT INTO app.payments (tenant_id, invoice_id, provider_invoice_id, amount,
        method, reference, paid_on, recorded_by)
      VALUES (app.current_tenant_id(), ${t.visits[0]}, ${t.id}, 10, 'bank', 'TST-3', current_date,
        ${t.finance})`;
    expect(await rule(t.as(onBoth))).toBe('payments_on_one');
    const why = sql`INSERT INTO app.payment_splits (tenant_id, payment_id, invoice_id, amount, round,
        made_by)
      VALUES (app.current_tenant_id(), ${payment}, ${t.visits[1]}, 100, 1, ${t.finance})`;
    expect(await rule(t.as(why))).toBe('payment_splits_why');
    for (const no of [
      sql`UPDATE app.payment_splits SET amount = 1`,
      sql`UPDATE app.provider_invoices SET amount_paid = 1`,
      sql`DELETE FROM app.payment_splits`,
    ]) {
      await expect(t.as(no)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });
});

describe('its PDF (P1-13d, REQ-PRV-05, REQ-FIN-08)', () => {
  async function printed() {
    const t = await withProvider();
    const [a, b] = [await t.visit(5), await t.visit()];
    const id = await t.created([a.invoiceId, b.invoiceId]);
    const url = t.at(`provider-invoices/${id}/pdf`);
    const ask = async (as = t.finance) => {
      const r = await call(as, 'POST', url, { use: 'save' });
      expect(r.statusCode, r.body).toBe(200);
      return r.json<ResponseOf<typeof downloadProviderInvoice>>();
    };
    const documents = () =>
      asOwner(t.lab, sql`SELECT id, number, invoice_id, provider_invoice_id, snapshot, made_by FROM app.invoice_documents ORDER BY number`); // prettier-ignore
    const says = async () => (await documents()).at(-1)?.['snapshot'] as Record<string, unknown>;
    /** What the worker does, as nobody. */
    const made = async (): Promise<string> => {
      const file = randomUUID();
      const rules = (on: SQL) =>
        asOwner(t.lab, sql`ALTER TABLE app.invoice_documents ${on} TRIGGER invoice_document_rules`);
      await asOwner(
        t.lab,
        sql`INSERT INTO app.files (id, tenant_id, kind, storage_key, mime_type, size_bytes, sha256,
                storage_version)
            VALUES (${file}, ${t.lab}, 'invoice_pdf',
                    ${`tenants/${t.lab}/invoice_pdf/2030/01/${file}.pdf`}, 'application/pdf', 1,
                    ${'0'.repeat(64)}, 'v-1')`,
      );
      await rules(sql`DISABLE`);
      try {
        await asOwner(t.lab, sql`UPDATE app.invoice_documents SET file_id = ${file} WHERE file_id IS NULL`); // prettier-ignore
      } finally {
        await rules(sql`ENABLE`);
      }
      return file;
    };
    const pay = (reference: string) =>
      call(t.finance, 'POST', t.at(`provider-invoices/${id}/payments`), { amount: '150', method: 'cheque', reference, paidOn: daysAgo(0), split: null }, key()); // prettier-ignore
    return { ...t, a, b, id, url, ask, documents, says, made, pay };
  }

  it('is made once for what the invoice says, and again when that changes', async () => {
    const t = await printed();
    expect(await t.ask()).toEqual({ state: 'preparing' });
    expect(await t.ask()).toEqual({ state: 'preparing' });
    expect(await t.documents()).toMatchObject([
      { number: 1, invoice_id: null, provider_invoice_id: t.id, made_by: t.finance },
    ]);
    const jobs = await asOwner(t.lab, sql`SELECT ref_id, sealed FROM app.outbox WHERE topic = 'invoice.render'`); // prettier-ignore
    expect(jobs).toEqual([{ ref_id: (await t.documents())[0]?.['id'], sealed: null }]);
    const first = await t.made();
    expect(await t.ask()).toMatchObject({ state: 'ready', url: expect.stringContaining(first) as string }); // prettier-ignore
    expect(await t.documents()).toHaveLength(1);

    expect((await t.pay('TST-1')).statusCode).toBe(201);
    expect(await t.ask()).toEqual({ state: 'preparing' });
    const second = await t.made();
    expect(await t.ask()).toMatchObject({ url: expect.stringContaining(second) as string });
    expect((await t.documents()).map((d) => d['number'])).toEqual([1, 2]);
    const reads = await asOwner(t.lab, sql`SELECT entity_id FROM audit.audit_events WHERE action = 'read.file_link' ORDER BY id`); // prettier-ignore
    expect(reads.map((r) => r['entity_id'])).toEqual([first, second]);
  });

  it('says what the invoice says, with no result and no staff name (REQ-ACC-23)', async () => {
    const t = await printed();
    await asOwner(
      t.lab,
      sql`INSERT INTO app.lab_payment_settings (tenant_id, mpesa_kind, mpesa_number, mpesa_reference, updated_by)
          VALUES (${t.lab}, 'paybill', '00000', 'patient_id', ${t.finance})`,
    );
    expect((await t.pay('TST-1')).statusCode).toBe(201);
    await t.ask();
    const [says, n] = [await t.says(), await t.get(t.id)];
    expect(says).toMatchObject({
      for: 'provider',
      number: n.invoiceNumber,
      status: 'partially_paid',
      provider: { name: 'Test Provider 1', kind: 'clinic', contact: null, email: null },
      visits: [
        { patientNumber: 'TST-0001', memberNumber: 'TST-1', discount: '0.00', total: '100.00', tests: [{ listPrice: '100.00', price: '100.00' }] },
        { total: '100.00' },
      ],
      total: n.total,
      paid: '150.00',
      balance: '50.00',
      payments: [{ method: 'cheque', reference: 'TST-1', amount: '150.00', voided: null }],
      // Never a patient's number as the reference of a payment for many of them.
      howToPay: { mpesa: { kind: 'paybill', number: '00000', account: n.invoiceNumber }, bank: null },
      cancelled: null,
    }); // prettier-ignore
    const text = JSON.stringify(says);
    expect(text).not.toMatch(/result|abnormal|interpretation|reference_?range|critical/i);
    expect(text).not.toContain('Test User');
  });

  it('of a cancelled one can still be had, and says so', async () => {
    const t = await printed();
    expect((await t.cancel(t.id)).statusCode).toBe(204);
    await t.ask();
    await t.made();
    expect((await t.ask()).state).toBe('ready');
    expect(await t.says()).toMatchObject({
      status: 'cancelled',
      cancelled: { reason },
      visits: [{ total: '100.00' }, { total: '100.00' }],
    });
  });

  it('is only for a verified lab and its own invoices (D-02)', async () => {
    const [t, other] = [await printed(), await printed()];
    const body = { use: 'save' };
    const theirs = t.at(`provider-invoices/${other.id}/pdf`);
    expect((await call(t.finance, 'POST', theirs, body)).statusCode).toBe(404);
    expect((await call(other.finance, 'POST', t.url, body)).statusCode).toBe(404);
    const is = (status: string) =>
      asOwner(t.lab, sql`UPDATE app.tenants SET status = ${status} WHERE id = ${t.lab}`);
    await is('pending_review');
    expect(answer(await call(t.finance, 'POST', t.url, body))).toEqual([403, 'LAB_NOT_VERIFIED']);
    await is('suspended');
    const admin = await join(t.lab, 'lab_admin');
    expect(answer(await call(admin, 'POST', t.url, body))).toEqual([403, 'LAB_READ_ONLY']);
    expect(await t.documents()).toEqual([]);
  });

  it('counts its patients like opening it does (SEC-C-71)', async () => {
    const t = await printed();
    const last = await t.created([(await t.visit()).invoiceId]);
    const full = (left: number) =>
      db.withTenant({ tenantId: t.lab, userId: t.finance, requestId: 'test' }, (tx) =>
        patients.recordSearch(tx, t.lab, PATIENTS_SHOWN_PER_HOUR - left, 5000),
      );
    await full(1);
    // Once for the hour, however often it is asked for.
    await t.ask();
    await t.ask();
    await t.get(t.id);
    const r = await call(t.finance, 'POST', t.at(`provider-invoices/${last}/pdf`), { use: 'save' });
    expect(answer(r)).toEqual([429, 'PATIENT_SEARCH_LIMIT']);
    expect(await t.documents()).toHaveLength(1);
  });

  it('is written by the database, for one invoice only, and never changes', async () => {
    const t = await printed();
    const add = (invoice: string | null, provider: string | null) =>
      t.as(sql`INSERT INTO app.invoice_documents (tenant_id, invoice_id, provider_invoice_id, number, snapshot, made_by)
               VALUES (${t.lab}, ${invoice}, ${provider}, 9, '{"total": "1.00"}', ${t.desk})`);
    expect(await rule(add(t.a.invoiceId, t.id))).toBe('invoice_documents_of_one');
    expect(await rule(add(null, null))).toBe('invoice_documents_of_something');
    await add(null, t.id);
    expect(await t.documents()).toMatchObject([
      { number: 1, made_by: t.finance, snapshot: { total: '200.00' } },
    ]);
    const other = await t.created([(await t.visit()).invoiceId]);
    for (const no of [
      sql`UPDATE app.invoice_documents SET provider_invoice_id = ${other}`,
      sql`UPDATE app.invoice_documents SET snapshot = '{}'`,
      sql`DELETE FROM app.invoice_documents`,
    ]) {
      await expect(t.as(no)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });
});

describe('the Finance overview (P1-15a, REQ-DSH-02)', () => {
  async function opened() {
    const t = await withProvider();
    const overview = async (as = t.finance) => {
      const r = await call(as, 'GET', t.at('analytics/finance'));
      expect(r.statusCode, r.body).toBe(200);
      return r.json<ResponseOf<typeof getFinanceOverview>>();
    };
    const pay = async (path: string, amount: string, days: number, more: object) => {
      const r = await call(t.finance, 'POST', t.at(`${path}/payments`), {
        amount, method: 'cash', reference: null, paidOn: daysAgo(days), ...more,
      }, key()); // prettier-ignore
      expect(r.statusCode, r.body).toBe(201);
      return r.json<{ id: string }>().id;
    };
    /** A cash visit of 100.00, its invoice as if it was made that many days ago. */
    const cash = async (days = 0): Promise<string> => {
      const v = await t.visitOf(await t.order([t.itemId]));
      const rule = (on: SQL) => asOwner(t.lab, sql`ALTER TABLE app.invoices ${on} TRIGGER invoice_payer`); // prettier-ignore
      await rule(sql`DISABLE`);
      try {
        await asOwner(t.lab, sql`UPDATE app.invoices SET issue_date = issue_date - ${days}::int, due_date = due_date - ${days}::int WHERE id = ${v.invoice.id}`); // prettier-ignore
      } finally {
        await rule(sql`ENABLE`);
      }
      return v.invoice.id;
    };
    return { ...t, overview, pay, cash };
  }

  it('is all zeros in a new lab', async () => {
    const t = await opened();
    const now = await t.overview();
    expect(now).toMatchObject({
      today: daysAgo(0),
      collected: { today: '0.00', paymentsToday: 0, week: '0.00', weekChange: null },
      patients: { owed: '0.00', invoices: 0 },
      providers: { owed: '0.00', overdueInvoices: 0 },
      notBilled: { total: '0.00', visits: 0, providers: 0 },
      overdue: { invoices: 0, longest: [] },
    });
    expect(now.days).toHaveLength(90);
    expect(now.days[0]?.date).toBe(daysAgo(89));
    expect(now.days[89]).toEqual({ date: daysAgo(0), collected: '0.00' });
    expect(now.periods.map((p) => [p.days, p.collected])).toEqual([[7, '0.00'], [30, '0.00'], [90, '0.00']]); // prettier-ignore
  });

  it('adds up every payment by its day, and no voided one', async () => {
    const t = await opened();
    const [a, b] = [await t.cash(100), await t.cash(100)];
    await t.pay(`invoices/${a}`, '40', 0, {});
    await t.pay(`invoices/${a}`, '10', 6, { method: 'card', reference: 'TST-1' });
    await t.pay(`invoices/${b}`, '5', 7, { method: 'mpesa', reference: 'TST0000001' });
    await t.pay(`invoices/${b}`, '3', 89, {});
    await t.pay(`invoices/${b}`, '2', 90, {});
    const gone = await t.pay(`invoices/${b}`, '50', 0, {});
    expect((await call(t.finance, 'POST', t.at(`payments/${gone}/void`), { reason })).statusCode).toBe(204); // prettier-ignore
    const bill = await t.created([(await t.visit()).invoiceId]);
    await t.pay(`provider-invoices/${bill}`, '30', 0, { method: 'cheque', reference: 'TST-2', split: null }); // prettier-ignore

    const now = await t.overview();
    expect(now.collected).toMatchObject({ today: '70.00', paymentsToday: 2 });
    expect(now.periods).toEqual([
      { days: 7, collected: '80.00', methods: { cash: '40.00', card: '10.00', mpesa: '0.00', bank: '30.00' } },
      { days: 30, collected: '85.00', methods: { cash: '40.00', card: '10.00', mpesa: '5.00', bank: '30.00' } },
      { days: 90, collected: '88.00', methods: { cash: '43.00', card: '10.00', mpesa: '5.00', bank: '30.00' } },
    ]); // prettier-ignore
    expect(now.days.filter((d) => d.collected !== '0.00')).toEqual([
      { date: daysAgo(89), collected: '3.00' },
      { date: daysAgo(7), collected: '5.00' },
      { date: daysAgo(6), collected: '10.00' },
      { date: daysAgo(0), collected: '70.00' },
    ]);
    // The week starts on Monday, and is held against the same days of the one before.
    const monday = (new Date(`${daysAgo(0)}T00:00:00Z`).getUTCDay() + 6) % 7;
    const week = monday === 6 ? 80 : 70;
    const before = 5; // A week ago to the day.
    expect(now.collected.week).toBe(`${String(week)}.00`);
    expect(now.collected.weekChange).toBe(Math.round(((week - before) * 100) / before));
  });

  it('owes what the lists say, and has the longest overdue first', async () => {
    const t = await opened();
    await t.cash();
    const [late, later] = [await t.cash(60), await t.cash(70)];
    await t.pay(`invoices/${later}`, '25', 0, {});
    const paid = await t.cash(80);
    await t.pay(`invoices/${paid}`, '100', 0, {});
    await call(t.finance, 'POST', t.at(`invoices/${await t.cash(90)}/cancel`), { reason });
    const other = await t.addProvider('Test Provider 2');
    await t.visit();
    await t.visit(0, other);
    const bill = await t.created([(await t.visit()).invoiceId]);
    await t.age(bill, 200);

    const now = await t.overview();
    const list = await call(t.finance, 'POST', t.at('invoices/search'), {
      term: '', status: null, payment: null, providerId: null, issued: null, page: 1,
    }); // prettier-ignore
    expect(list.statusCode, list.body).toBe(200);
    const { sums } = list.json<ResponseOf<typeof searchInvoices>>();
    expect(now.patients).toEqual({ owed: sums.owedByPatients, invoices: 3 });
    expect(now.patients.owed).toBe('275.00');
    expect(now.notBilled).toEqual({ total: '200.00', visits: 2, providers: 2 });
    expect(now.notBilled.total).toBe(sums.onCredit);
    expect(now.providers).toEqual({ owed: '100.00', overdueInvoices: 1 });
    expect(now.overdue.invoices).toBe(sums.overdue + 1);
    expect(now.overdue.longest.map((o) => [o.kind, o.id, o.owedBy, o.balance])).toEqual([
      ['provider', bill, 'Test Provider 1', '100.00'],
      ['patient', later, 'TST-0001', '75.00'],
      ['patient', late, 'TST-0001', '100.00'],
    ]);
    expect(now.overdue.longest[0]).toMatchObject({ providerId: t.providerId, daysOverdue: 155 });
    // Ids and sums only (REQ-ACC-23, SEC-B-06).
    const [person] = await asOwner(t.lab, sql`SELECT full_name FROM app.patients`);
    expect(JSON.stringify(now)).not.toContain(String(person?.['full_name']));
  });

  it('names no provider to someone who may not see them, and is closed to the rest', async () => {
    const t = await opened();
    const tech = await join(t.lab, 'lab_technician');
    expect((await call(tech, 'GET', t.at('analytics/finance'))).statusCode).toBe(403);
    await t.cash(60);
    const bill = await t.created([(await t.visit()).invoiceId]);
    await t.age(bill, 200);
    await asOwner(
      t.lab,
      sql`INSERT INTO app.membership_permission_grants
            (tenant_id, membership_id, permission, reason, granted_by)
          SELECT tenant_id, id, 'analytics.financial', ${reason}, ${t.finance}
            FROM app.memberships WHERE user_id = ${tech}`,
    );
    expect((await t.overview(tech)).overdue.longest).toMatchObject([
      { kind: 'provider', id: bill, owedBy: null, providerId: null },
      { kind: 'patient', owedBy: 'TST-0001' },
    ]);
    const other = await withProvider();
    expect((await call(other.finance, 'GET', t.at('analytics/finance'))).statusCode).toBe(404);
  });
});

describe('what providers owe and did (P1-13g, REQ-PRV-07)', () => {
  async function busy() {
    const t = await withProvider();
    const pay = (id: string, amount: string, paidOn = daysAgo(0)) =>
      call(t.finance, 'POST', t.at(`provider-invoices/${id}/payments`), {
        amount, method: 'cheque', reference: `TST-${randomUUID().slice(0, 8)}`, paidOn, split: null,
      }, key()); // prettier-ignore
    const activity = async (from: number, to = 0, as = t.finance) => {
      const r = await call(as, 'GET', t.at(`providers/${t.providerId}/activity?from=${daysAgo(from)}&to=${daysAgo(to)}`)); // prettier-ignore
      expect(r.statusCode, r.body).toBe(200);
      return r.json<ResponseOf<typeof getProviderActivity>>();
    };
    const balances = async () =>
      (await call(t.finance, 'GET', t.at('provider-balances'))).json<
        ResponseOf<typeof getProviderBalances>
      >();
    return { ...t, pay, activity, balances };
  }

  it('adds up to the invoices and the payments of the period', async () => {
    const t = await busy();
    expect(await t.balances()).toEqual({
      owed: '0.00', overdue: '0.00', overdueProviders: 0, notBilled: '0.00', notBilledVisits: 0,
      collectedThisMonth: '0.00', providers: [],
    }); // prettier-ignore
    const [a, b] = [await t.visit(), await t.visit(), await t.visit(), await t.visit(400)];
    const id = await t.created([a.invoiceId, b.invoiceId]);
    expect((await t.pay(id, '30')).statusCode).toBe(201);
    const voided = (await t.pay(id, '50')).json<{ id: string }>().id;
    expect((await call(t.finance, 'POST', t.at(`payments/${voided}/void`), { reason })).statusCode).toBe(204); // prettier-ignore

    const now = await t.activity(0);
    expect(now).toMatchObject({
      today: daysAgo(0), patients: 1, visits: 3, pending: '170.00', overdue: '0.00',
      collected: '30.00', notBilled: '100.00', notBilledVisits: 1,
      months: [{ month: daysAgo(0).slice(0, 7), collected: '30.00' }],
    }); // prettier-ignore
    // The same as the invoice and the list of visits to bill say (W-34, rules).
    expect((await t.get(id)).balance).toBe(now.pending);
    expect((await t.billable(`?from=${daysAgo(0)}`)).data).toHaveLength(now.notBilledVisits);
    const year = await t.activity(400);
    expect(year).toMatchObject({ visits: 4, notBilled: '200.00', notBilledVisits: 2 });
    expect(year.months.length).toBeGreaterThanOrEqual(13);
    expect(year.months.filter((m) => m.collected !== '0.00')).toHaveLength(1);
    expect(await t.activity(300, 200)).toMatchObject({ patients: 0, visits: 0, pending: '0.00', collected: '0.00', notBilled: '0.00' }); // prettier-ignore

    expect(await t.balances()).toEqual({
      owed: '170.00', overdue: '0.00', overdueProviders: 0, notBilled: '200.00', notBilledVisits: 2,
      collectedThisMonth: '30.00',
      providers: [{ providerId: t.providerId, patientsThisMonth: 1, owed: '170.00', overdue: '0.00' }],
    }); // prettier-ignore
  });

  it('puts every invoice in one row of the aging, by days past its due date', async () => {
    const t = await busy();
    // Due after 45 days: the last day it is on time, and both ends of each row.
    for (const days of [0, 45, 46, 75, 76, 105, 106, 135, 136, 500]) {
      await t.age(await t.created([(await t.visit()).invoiceId]), days);
    }
    const gone = await t.created([(await t.visit()).invoiceId]);
    expect((await t.cancel(gone)).statusCode).toBe(204);
    const all = await t.activity(0);
    expect(all.aging).toEqual({
      notDue: '200.00', late1To30: '200.00', late31To60: '200.00', late61To90: '200.00',
      lateOver90: '200.00',
    }); // prettier-ignore
    // Aging is as of today. The tile is about the period.
    expect(all.pending).toBe('100.00');
    expect(await t.balances()).toMatchObject({ owed: '1000.00', overdue: '800.00', overdueProviders: 1 }); // prettier-ignore
  });

  it('is for whoever reads the money, of its own lab, and never names a patient', async () => {
    const t = await busy();
    await t.visit();
    const tech = await join(t.lab, 'lab_technician');
    const url = t.at(`providers/${t.providerId}/activity`);
    const days = `?from=${daysAgo(30)}&to=${daysAgo(0)}`;
    for (const path of [url + days, t.at('provider-balances')]) {
      expect((await call(tech, 'GET', path)).statusCode).toBe(403);
      expect((await call(t.finance, 'GET', path)).body).not.toMatch(/Patient|TST-/);
    }
    for (const wrong of [
      '',
      `?from=${daysAgo(0)}&to=${daysAgo(1)}`,
      '?from=2020-01-01&to=2030-01-01',
    ]) {
      expect((await call(t.finance, 'GET', url + wrong)).statusCode).toBe(400);
    }
    const other = await busy();
    expect((await call(other.finance, 'GET', other.at(`providers/${t.providerId}/activity${days}`))).statusCode).toBe(404); // prettier-ignore
    expect((await other.balances()).providers).toEqual([]);
  });
});

describe('sending it to the provider (P1-13e, D-120, security/50)', () => {
  const TO = 'billing@example.test';
  let last = 0;
  /** Each test comes from addresses of its own: 10 requests a minute each. */
  const newIp = () => `198.51.100.${String((last = (last % 250) + 1))}`;
  const gone = [404, 'NOT_FOUND'];

  async function sendable() {
    const t = await withProvider();
    await asOwner(t.lab, sql`UPDATE app.providers SET billing_email = ${TO}`);
    /** An invoice with its PDF made. */
    const ready = async () => {
      const id = await t.created([(await t.visit()).invoiceId]);
      const url = t.at(`provider-invoices/${id}`);
      expect((await call(t.finance, 'POST', `${url}/send`)).json()).toEqual({ state: 'preparing' });
      const file = randomUUID();
      await asOwner(
        t.lab,
        sql`INSERT INTO app.files (id, tenant_id, kind, storage_key, mime_type, size_bytes, sha256,
                storage_version)
            VALUES (${file}, ${t.lab}, 'invoice_pdf',
                    ${`tenants/${t.lab}/invoice_pdf/2030/01/${file}.pdf`}, 'application/pdf', 1,
                    ${'0'.repeat(64)}, 'v-1')`,
      );
      const rules = (on: SQL) =>
        asOwner(t.lab, sql`ALTER TABLE app.invoice_documents ${on} TRIGGER invoice_document_rules`);
      await rules(sql`DISABLE`);
      try {
        await asOwner(t.lab, sql`UPDATE app.invoice_documents SET file_id = ${file} WHERE file_id IS NULL`); // prettier-ignore
      } finally {
        await rules(sql`ENABLE`);
      }
      return { id, url, file };
    };
    const sends = async (url: string, as = t.finance) => call(as, 'POST', `${url}/send`);
    /** Sent, and the token in the email. */
    const token = async (url: string): Promise<string> => {
      const from = identity.email.sent.length;
      const r = await sends(url);
      expect(r.json(), r.body).toMatchObject({ state: 'sent', to: TO });
      const mail = identity.email.sent.slice(from).find((m) => m.kind === 'provider_invoice_link');
      return new URL(mail?.link ?? '').hash.slice(1);
    };
    const links = () =>
      asOwner(t.lab, sql`SELECT * FROM app.provider_invoice_links ORDER BY sent_at`);
    /** As if it all happened that long ago. */
    const later = async (by: string) => {
      const rules = (on: SQL) =>
        asOwner(t.lab, sql`ALTER TABLE app.provider_invoice_links ${on} TRIGGER provider_invoice_link_use`); // prettier-ignore
      await rules(sql`DISABLE`);
      try {
        await asOwner(
          t.lab,
          sql`UPDATE app.provider_invoice_links SET sent_at = sent_at - ${by}::interval,
                expires_at = expires_at - ${by}::interval, code_sent_at = code_sent_at - ${by}::interval,
                opened_at = opened_at - ${by}::interval,
                grant_expires_at = grant_expires_at - ${by}::interval`,
        );
      } finally {
        await rules(sql`ENABLE`);
      }
    };
    return { ...t, ready, sends, token, links, later };
  }
  /** The page, with nobody signed in. */
  const visitor = (token: string, ip = newIp()) => {
    const post = (path: string, more: object = {}) =>
      visit('POST', `/provider-invoice-link${path}`, { token, ...more }, ip);
    const codeNow = () => {
      const mail = identity.email.last('provider_invoice_code');
      if (mail?.kind !== 'provider_invoice_code') throw new Error('no code was sent');
      return mail;
    };
    return {
      look: () => post(''),
      ask: () => post('/code'),
      open: (code: string) => post('/open', { code }),
      again: (grant: string) => post('/download', { grant }),
      codeNow,
    };
  };
  const notThis = (code: string) => (code === '000000' ? '000001' : '000000');

  it('emails that it is ready, and the code opens it once (REQ-PRV-05)', async () => {
    const t = await sendable();
    const { id, url, file } = await t.ready();
    expect((await t.get(id)).sent).toBeNull();
    const token = await t.token(url);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const mail = identity.email.last('provider_invoice_link');
    expect(mail).toMatchObject({
      to: TO,
      labName: 'Test Lab A',
      providerName: 'Test Provider 1',
      invoiceNumber: (await t.get(id)).invoiceNumber,
      period: [daysAgo(0), daysAgo(0)],
    });
    // No patient, no sum and no count (security/50 answer 3).
    expect(JSON.stringify(mail)).not.toMatch(/Patient|TST-|100\.00|visits/);
    expect((await t.get(id)).sent).toMatchObject({ to: TO, by: 'Test User 1', live: true, openedAt: null, ended: null }); // prettier-ignore

    const page = visitor(token);
    expect((await page.look()).json()).toEqual({
      laboratory: 'Test Lab A',
      until: (await t.get(id)).sent?.until,
      codesLeft: 3,
    });
    // Looking sends nothing and uses nothing, however often a mail scanner does it.
    expect((await t.links())[0]).toMatchObject({ code_sends: 0, opened_at: null });
    expect((await page.open('123456')).json()).toEqual({ state: 'expired' });
    expect((await page.ask()).json()).toEqual({ sent: true, codesLeft: 2, waitSeconds: 60 });
    const code = page.codeNow();
    expect(code).toMatchObject({ to: TO, code: expect.stringMatching(/^\d{6}$/) as string });
    expect((await page.open(notThis(code.code))).json()).toEqual({ state: 'wrong', triesLeft: 4 });
    const opened = (await page.open(code.code)).json<ResponseOf<typeof unlockInvoiceLink>>();
    expect(opened).toMatchObject({
      state: 'open',
      laboratory: 'Test Lab A',
      url: expect.stringContaining(file) as string,
      downloadsLeft: 4,
    });
    expect((await t.get(id)).sent).toMatchObject({ live: false, openedAt: expect.any(String) as string, ended: null }); // prettier-ignore
    const reads = await asOwner(t.lab, sql`SELECT actor_user_id, entity_id FROM audit.audit_events WHERE action = 'read.file_link'`); // prettier-ignore
    expect(reads).toEqual([{ actor_user_id: null, entity_id: file }]);
    // Neither the token nor the code is kept, and not in the log either.
    const kept = JSON.stringify([
      await t.links(),
      await asOwner(t.lab, sql`SELECT changes FROM audit.audit_events`),
    ]);
    expect(kept).not.toContain(token);
    expect(kept).not.toContain(`"${code.code}"`);
  });

  it('downloads again from the same page, 5 times in all, for 15 minutes', async () => {
    const t = await sendable();
    const opens = async () => {
      const page = visitor(await t.token((await t.ready()).url));
      await page.ask();
      const r = (await page.open(page.codeNow().code)).json<ResponseOf<typeof unlockInvoiceLink>>();
      if (r.state !== 'open') throw new Error(r.state);
      return { ...page, grant: r.grant };
    };
    const one = await opens();
    expect(answer(await one.again('x'.repeat(43)))).toEqual(gone);
    for (const left of [3, 2, 1, 0]) {
      expect((await one.again(one.grant)).json()).toMatchObject({ downloadsLeft: left });
    }
    expect(answer(await one.again(one.grant))).toEqual(gone);
    const two = await opens();
    // One page's grant is nothing on another link.
    expect(answer(await two.again(one.grant))).toEqual(gone);
    expect((await two.again(two.grant)).statusCode).toBe(200);
    await t.later('15 minutes');
    expect(answer(await two.again(two.grant))).toEqual(gone);
  });

  it('gives every link that is over the same answer, as for one that never was', async () => {
    const t = await sendable();
    const { url } = await t.ready();
    const replaced = await t.token(url);
    const used = await t.token(url);
    const page = visitor(used);
    await page.ask();
    await page.open(page.codeNow().code);
    const old = await t.token((await t.ready()).url);
    await t.later('48 hours');
    const answers = new Set<string>();
    for (const token of [replaced, used, old, 'A'.repeat(43), 'short', '']) {
      const at = visitor(token);
      for (const r of [
        await at.look(),
        await at.ask(),
        await at.open('123456'),
        await at.again('x'),
      ]) {
        // All but the address asked for and the number of the request.
        const body = Object.entries(r.json<object>()).filter(
          ([key]) => key !== 'requestId' && key !== 'instance',
        );
        answers.add(JSON.stringify([r.statusCode, body]));
      }
    }
    expect([...answers]).toHaveLength(1);
    expect([...answers][0]).toContain('404');
    expect([...answers][0]).not.toContain('Test Lab');
  });

  it('5 wrong codes end it, also when they come at once', async () => {
    const t = await sendable();
    const { id, url } = await t.ready();
    const token = await t.token(url);
    const page = visitor(token);
    await page.ask();
    const { code } = page.codeNow();
    const many = await Promise.all(
      Array.from({ length: 9 }, () => visitor(token).open(notThis(code))),
    );
    const left = many.filter((r) => r.statusCode === 200).map((r) => r.json<{ triesLeft: number }>().triesLeft); // prettier-ignore
    expect(left.sort()).toEqual([0, 1, 2, 3, 4]);
    expect(many.filter((r) => r.statusCode === 404)).toHaveLength(4);
    expect(answer(await page.open(code))).toEqual(gone);
    expect((await t.get(id)).sent).toMatchObject({ live: false, ended: 'tries' });
  });

  it('sends 3 codes, a minute apart, and only the last one works, for 10 minutes', async () => {
    const t = await sendable();
    const page = visitor(await t.token((await t.ready()).url));
    await page.ask();
    const first = page.codeNow().code;
    const from = identity.email.sent.length;
    const soon = (await page.ask()).json<{ sent: boolean; waitSeconds: number }>();
    expect(soon).toMatchObject({ sent: false, codesLeft: 2 });
    expect(soon.waitSeconds).toBeGreaterThan(50);
    expect(identity.email.sent).toHaveLength(from);
    await t.later('10 minutes');
    expect((await page.open(first)).json()).toEqual({ state: 'expired' });
    await page.ask();
    const second = page.codeNow().code;
    await t.later('1 minute');
    expect((await page.ask()).json()).toMatchObject({ sent: true, codesLeft: 0 });
    const third = page.codeNow().code;
    if (second !== third) {
      expect((await page.open(second)).json()).toMatchObject({ state: 'wrong' });
    }
    await t.later('1 minute');
    expect((await page.ask()).json()).toMatchObject({ sent: false, codesLeft: 0 });
    expect((await page.open(third)).json()).toMatchObject({ state: 'open' });
  });

  it('ends when the invoice, the address, the provider or the lab changes', async () => {
    for (const [why, change] of [
      ['cancelled', (t: Sendable, id: string) => t.cancel(id)],
      ['email_changed', (t: Sendable) => t.as(sql`UPDATE app.providers SET billing_email = 'other@example.test'`)], // prettier-ignore
      ['provider_inactive', (t: Sendable) => t.as(sql`UPDATE app.providers SET deactivated_at = now(), deactivated_by = app.current_user_id(), deactivation_reason = 'Synthetic'`)], // prettier-ignore
      [null, (t: Sendable) => asOwner(t.lab, sql`UPDATE app.tenants SET status = 'suspended'`)],
    ] as const) {
      const t = await sendable();
      const { id, url } = await t.ready();
      const page = visitor(await t.token(url));
      await page.ask();
      const { code } = page.codeNow();
      await change(t, id);
      expect(answer(await page.open(code)), String(why)).toEqual(gone);
      expect((await t.links())[0]?.['ended_why']).toBe(why);
    }
  });
  type Sendable = Awaited<ReturnType<typeof sendable>>;

  it('is for whoever makes provider invoices, in a verified lab, to an address', async () => {
    const t = await sendable();
    const { id, url } = await t.ready();
    expect((await t.sends(url, t.desk)).statusCode).toBe(403);
    const other = await sendable();
    expect((await t.sends(other.at(`provider-invoices/${id}`), other.finance)).statusCode).toBe(
      404,
    );
    await asOwner(t.lab, sql`UPDATE app.providers SET billing_email = NULL`);
    // The address is printed on the PDF, so there is a new one to make first.
    expect((await t.sends(url)).json()).toEqual({ state: 'preparing' });
    await asOwner(t.lab, sql`UPDATE app.providers SET billing_email = ${TO}`);
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'pending_review' WHERE id = ${t.lab}`);
    expect(answer(await t.sends(url))).toEqual([403, 'LAB_NOT_VERIFIED']);
    expect(await t.links()).toEqual([]);
  });

  it('goes out 5 times an hour at most for one provider, and one link works', async () => {
    const t = await sendable();
    const [a, b] = [await t.ready(), await t.ready()];
    for (const url of [a.url, b.url, a.url, a.url, b.url]) await t.token(url);
    const r = await t.sends(a.url);
    expect(answer(r)).toEqual([429, 'RATE_LIMITED']);
    expect(r.headers['retry-after']).toBe('3600');
    const live = (await t.links()).filter((l) => l['ended_at'] === null);
    expect(live.map((l) => l['provider_invoice_id']).sort()).toEqual([a.id, b.id].sort());
    await t.later('1 hour');
    expect((await t.sends(a.url)).statusCode).toBe(200);
  });

  it('counts every request from one address', async () => {
    const page = visitor('A'.repeat(43));
    for (let i = 0; i < 10; i++) expect((await page.look()).statusCode).toBe(404);
    expect(answer(await page.look())).toEqual([429, 'RATE_LIMITED']);
  });

  it('the database keeps the rules, whatever the API says', async () => {
    const t = await sendable();
    const { id, url, file } = await t.ready();
    const hash = (c: string) => c.repeat(64);
    const [other] = [await t.ready()];
    const add = (invoice: string, pdf: string, digest: string) =>
      t.as(sql`INSERT INTO app.provider_invoice_links (tenant_id, provider_invoice_id, document_id, sent_to, sent_by, expires_at, token_hash)
        SELECT ${t.lab}, ${invoice}, d.id, 'thief@example.test', ${t.desk}, '2099-01-01', ${digest}
          FROM app.invoice_documents d WHERE d.file_id = ${pdf}`);
    expect(await rule(add(other.id, file, hash('a')))).toBe('provider_invoice_links_document');
    await add(id, file, hash('b').replace(/^b{32}/, randomUUID().replaceAll('-', '')));
    const [made] = await t.links();
    expect(made).toMatchObject({ sent_to: TO, sent_by: t.finance });
    expect(Date.parse(String(made?.['expires_at']))).toBeLessThan(Date.now() + 49 * 3_600_000);
    const set = (to: SQL) =>
      t.as(sql`UPDATE app.provider_invoice_links SET ${to} WHERE id = ${String(made?.['id'])}`);
    const grant = sql`opened_at = now(), grant_hash = ${hash('c')}, grant_expires_at = '2099-01-01', downloads = 1`; // prettier-ignore
    expect(await rule(set(grant))).toBe('provider_invoice_links_code_first');
    await set(sql`code_hash = ${hash('d')}, code_sends = 1`);
    expect(await rule(set(grant))).toBe('provider_invoice_links_code_first');
    expect(await rule(set(sql`code_sends = 2`))).toBe('provider_invoice_links_code_wait');
    await set(sql`code_tries = 1`);
    expect(await rule(set(sql`code_tries = 0`))).toBe('provider_invoice_links_over');
    await set(grant);
    expect(Date.parse(String((await t.links())[0]?.['grant_expires_at']))).toBeLessThan(Date.now() + 16 * 60_000); // prettier-ignore
    await expect(set(sql`sent_to = 'thief@example.test'`)).rejects.toMatchObject({ cause: { code: '42501' } }); // prettier-ignore
    await expect(t.as(sql`DELETE FROM app.provider_invoice_links`)).rejects.toMatchObject({ cause: { code: '42501' } }); // prettier-ignore
    await expect(t.as(sql`SELECT * FROM identity.provider_invoice_links`)).rejects.toMatchObject({ cause: { code: '42501' } }); // prettier-ignore
    expect((await t.sends(url)).statusCode).toBe(200);
    expect(await rule(set(sql`downloads = 2`))).toBe('provider_invoice_links_over');
  });
});

describe('the limit of patients shown in an hour (SEC-C-71, security/60)', () => {
  const limited = [429, 'PATIENT_SEARCH_LIMIT'];
  type Lab = Awaited<ReturnType<typeof withProvider>>;
  const room = (t: Lab, left: number) =>
    db.withTenant({ tenantId: t.lab, userId: t.finance, requestId: 'test' }, (tx) =>
      patients.recordSearch(tx, t.lab, PATIENTS_SHOWN_PER_HOUR - left, 5000),
    );
  const search = (t: Lab) => call(t.finance, 'POST', t.at('patients/search'), {});

  it('the visits to bill count every patient they show', async () => {
    const t = await withProvider();
    await t.visit();
    await t.visit();
    await room(t, 2);
    // Two visits of one patient.
    expect((await t.billable()).data).toHaveLength(2);
    expect((await t.billable()).data).toHaveLength(2);
    const list = t.at(`providers/${t.providerId}/billable`);
    expect(answer(await call(t.finance, 'GET', list))).toEqual(limited);
    expect(answer(await search(t))).toEqual(limited);
  });

  it('the patients of a provider count, and their sums are those of the period', async () => {
    const t = await withProvider();
    await t.visit();
    await t.visit();
    await t.visit(40);
    await t.visit(0, await t.addProvider('Test Provider 2'));
    const list = (from: number, as = t.finance) =>
      call(as, 'GET', t.at(`providers/${t.providerId}/patients?from=${daysAgo(from)}&to=${daysAgo(0)}`)); // prettier-ignore
    await room(t, 2);
    const month = (await list(30)).json<ResponseOf<typeof listProviderPatients>>();
    expect(month.more).toBe(false);
    expect(month.data).toHaveLength(1);
    const each = Number(month.data[0]?.amount) / 2;
    expect(each).toBeGreaterThan(0);
    expect(month.data[0]?.visits).toBe(2);
    const longer = (await list(60)).json<ResponseOf<typeof listProviderPatients>>().data;
    expect(longer).toMatchObject([{ visits: 3, amount: (each * 3).toFixed(2) }]);
    expect(answer(await list(30))).toEqual(limited);
    expect(answer(await search(t))).toEqual(limited);
    expect((await list(30, await join(t.lab, 'lab_technician'))).statusCode).toBe(403);
  });

  it('a provider invoice counts once an hour. Opening it again is free, another is not', async () => {
    const t = await withProvider();
    const made: string[] = [];
    for (let i = 0; i < 3; i++) made.push(await t.created([(await t.visit()).invoiceId]));
    const [first = '', second = '', third = ''] = made;
    await room(t, 2);
    for (let i = 0; i < 3; i++) await t.get(first);
    await t.get(second);
    // No room left: what was opened stays open, and nothing new does.
    await t.get(first);
    const url = t.at(`provider-invoices/${third}`);
    expect(answer(await call(t.finance, 'GET', url))).toEqual(limited);
    expect(answer(await search(t))).toEqual(limited);
    // It is each person's own.
    expect((await call(await join(t.lab, 'lab_admin'), 'GET', url)).statusCode).toBe(200);
  });
});

describe('the database, whatever the API does', () => {
  it('works out the sum and the days, and adds nothing to one that is out', async () => {
    const t = await withProvider();
    const [a, b] = [(await t.visit(5)).invoiceId, (await t.visit()).invoiceId];
    const insert = (provider: string) => sql`
      INSERT INTO app.provider_invoices (tenant_id, invoice_number, provider_id, issue_date,
        due_date, total, created_by)
      VALUES (app.current_tenant_id(), ${`PRV-${randomUUID()}`}, ${provider}, '2020-01-01',
        '2020-01-02', 1, ${randomUUID()}) RETURNING id`;
    expect(await rule(t.as(insert(t.providerId)))).toBe('provider_invoices_not_empty');
    const id = await t.created([a]);
    expect(await rule(t.as(sql`
      INSERT INTO app.provider_invoice_items (tenant_id, provider_invoice_id, invoice_id, amount)
      VALUES (app.current_tenant_id(), ${id}, ${b}, 1)`))).toBe('provider_invoice_items_made_together'); // prettier-ignore
    await t.as(sql`UPDATE app.provider_invoices SET total = 1`);
    await t.as(sql`UPDATE app.provider_invoice_items SET live = false`);
    expect((await t.get(id)).total).toBe('100.00');
    expect((await t.billable()).data).toHaveLength(1);
    for (const no of [
      sql`UPDATE app.provider_invoices SET due_date = '2030-01-01'`,
      sql`UPDATE app.provider_invoice_items SET amount = 1`,
      sql`DELETE FROM app.provider_invoice_items`,
      sql`DELETE FROM app.provider_invoices`,
    ]) {
      await expect(t.as(no)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });

  it('a new patient invoice is the sum of its lines (SEC-C-77)', async () => {
    const t = await withProvider();
    const v = await t.visit();
    // The same visit's invoice again, for another sum, with no lines.
    const more = sql`
      WITH copy AS (
        INSERT INTO app.visits (tenant_id, visit_number, patient_id, opened_by, collected_at,
            requested_by, payment_mode)
          SELECT tenant_id, ${`VIS-${randomUUID()}`}, patient_id, opened_by, collected_at,
                 requested_by, 'cash'
            FROM app.visits WHERE id = ${v.visitId} RETURNING tenant_id, id)
      SELECT id FROM copy`;
    expect(
      await rule(
        db.withTenant({ tenantId: t.lab, userId: t.finance, requestId: 'test-app' }, async (tx) => {
          const { rows } = await tx.execute<{ id: string }>(more);
          await tx.execute(sql`
            INSERT INTO app.invoices (tenant_id, invoice_number, visit_id, payment_mode, issue_date,
                due_date, total, created_by)
            VALUES (app.current_tenant_id(), ${`INV-${randomUUID()}`}, ${rows[0]?.id}, 'cash',
                current_date, current_date + 7, 5, ${t.finance})`);
        }),
      ),
    ).toBe('invoices_add_up');
  });
});
