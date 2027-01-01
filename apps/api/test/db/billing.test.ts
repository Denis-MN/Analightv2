// One patient invoice against Postgres (P1-12a). REQ-FIN-02, REQ-FIN-04 to 07,
// REQ-PRV-04, REQ-ACC-16, SEC-B-15. Synthetic people only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  PATIENTS_SHOWN_PER_HOUR,
  type downloadInvoice,
  type getMoneyCheck,
  type getInvoice,
  type getVisit,
  type ResponseOf,
  type searchInvoices,
} from '@labflow/contracts';
import { moneyCheck, patients } from '@labflow/db';
import {
  asOwner,
  call,
  code,
  daysAgo,
  db,
  join,
  newLab,
  pointers,
  setUp,
  useBench,
} from './bench.js';

useBench();

type Invoice = ResponseOf<typeof getInvoice>;
const reason = 'Synthetic reason';
const key = (): string => `test-key-${randomUUID()}`;

/** As if the invoice was made that many days ago. Only a move may set a due date (0039). */
async function backdate(lab: string, id: string, days: number): Promise<void> {
  const rule = (on: SQL) => asOwner(lab, sql`ALTER TABLE app.invoices ${on} TRIGGER invoice_payer`);
  await rule(sql`DISABLE`);
  try {
    await asOwner(
      lab,
      sql`UPDATE app.invoices SET issue_date = issue_date - ${days}::int,
                 due_date = due_date - ${days}::int WHERE id = ${id}`,
    );
  } finally {
    await rule(sql`ENABLE`);
  }
}

/** A visit of two tests for 100.00 each, and Finance. */
async function billed(mode: 'cash' | 'credit' = 'cash') {
  const lab = await setUp();
  const finance = await join(lab.lab, 'finance_officer');
  const second = await lab.addTest('TST-2');
  const [provider] = await asOwner(
    lab.lab,
    sql`INSERT INTO app.providers (tenant_id, name, kind, terms_days, created_by)
        VALUES (${lab.lab}, 'Test Provider 1', 'clinic', 30, ${finance}) RETURNING id`,
  );
  const providerId = String(provider?.['id']);
  const creditVisit = async (): Promise<string> => {
    const body = {
      patientId: lab.patientId,
      bookingId: null,
      requester: { kind: 'self' },
      collected: { date: '2026-01-02', time: '08:15' },
      payment: { mode: 'credit', providerId, memberNumber: 'TST-0001', keepFromRequester: false },
      items: [lab.itemId, second].map((itemId) => ({
        itemId,
        specimens: [{ testId: itemId, specimen: 'Serum' }],
      })),
      expectedTotal: '200.00',
    };
    const r = await call(lab.desk, 'POST', `/labs/${lab.lab}/visits`, body, key());
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  const visitId = mode === 'cash' ? await lab.order([lab.itemId, second]) : await creditVisit();
  const invoiceOf = async (id: string): Promise<string> =>
    (await lab.get(`visits/${id}`)).json<ResponseOf<typeof getVisit>>().invoice.id;
  const visit = async () =>
    (await lab.get(`visits/${visitId}`)).json<ResponseOf<typeof getVisit>>();
  const { invoice, orders } = await visit();
  const url = `/labs/${lab.lab}/invoices/${invoice.id}`;
  const get = async (as = finance): Promise<Invoice> => {
    const r = await call(as, 'GET', url);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Invoice>();
  };
  const lines = (await get()).lines.map((l) => l.id);
  const price = (line: number, to: string, as = finance, mfaAge = 0) =>
    call(as, 'PUT', `${url}/lines/${lines[line] ?? ''}/price`, { price: to, reason }, undefined, mfaAge); // prettier-ignore
  const discount = (to: object | null, as = finance, mfaAge = 0) =>
    call(as, 'PUT', `${url}/discount`, { discount: to }, undefined, mfaAge);
  const pay = (amount: string, more: object = {}, as = lab.desk, sent = key()) =>
    call(as, 'POST', `${url}/payments`, { amount, method: 'cash', reference: null, paidOn: daysAgo(0), ...more }, sent); // prettier-ignore
  const paid = async (amount: string, more: object = {}): Promise<string> => {
    const r = await pay(amount, more);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  const voids = (id: string, as = finance, mfaAge = 0) =>
    call(as, 'POST', `/labs/${lab.lab}/payments/${id}/void`, { reason }, undefined, mfaAge);
  const cancel = (as = finance, why = reason, mfaAge = 0) =>
    call(as, 'POST', `${url}/cancel`, { reason: why }, undefined, mfaAge);
  const cancelOrder = (order: number) =>
    call(lab.technician, 'POST', `/labs/${lab.lab}/orders/${orders[order]?.id ?? ''}/cancel`, { reason }); // prettier-ignore
  /** As the API's own role. */
  const as = (query: SQL) =>
    db.withTenant({ tenantId: lab.lab, userId: finance, requestId: 'test-app' }, (tx) =>
      tx.execute(query),
    );
  /** Moves the invoice back, as if it was made that many days ago. */
  const age = (days: number) => backdate(lab.lab, invoice.id, days);
  const move = (payment: object, as = finance, why = reason) =>
    call(as, 'PUT', `${url}/payer`, { payment, reason: why });
  const toCredit = (more: object = {}) =>
    ({ mode: 'credit', providerId, memberNumber: null, keepFromRequester: false, ...more }); // prettier-ignore
  // prettier-ignore
  return { ...lab, finance, providerId, visitId, visit, invoice, url, get, move, toCredit, price, discount, pay, paid, voids, cancel, cancelOrder, as, age, creditVisit, invoiceOf };
}
const answer = (r: LightMyRequestResponse) => [r.statusCode, code(r)];

describe('an invoice (REQ-FIN-02)', () => {
  it('says what was ordered, by category, and what is owed. Every look is recorded', async () => {
    const { lab, finance, get, visitId, patientId, invoice } = await billed();
    const n = await get();
    expect(n).toMatchObject({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      status: 'pending',
      visit: { id: visitId },
      patient: { id: patientId, patientNumber: 'TST-0001' },
      billTo: null,
      issueDate: daysAgo(0),
      dueDate: daysAgo(-7),
      subtotal: '200.00',
      discount: null,
      total: '200.00',
      paid: '0.00',
      balance: '200.00',
      payments: [],
      cancelled: null,
      today: daysAgo(0),
    });
    expect(n.lines).toEqual(
      ['TST-1', 'TST-2'].map((c) => ({
        id: expect.any(String) as string,
        category: 'Synthetic',
        code: c,
        name: `Synthetic ${c}`,
        isPackage: false,
        listPrice: '100.00',
        price: '100.00',
        changed: null,
        cancelled: false,
      })),
    );
    const [look] = await asOwner(
      lab,
      sql`SELECT entity_type, entity_id, actor_user_id FROM audit.audit_events
           WHERE action = 'read.get_invoice' ORDER BY seq LIMIT 1`,
    );
    expect(look).toEqual({
      entity_type: 'invoice',
      entity_id: invoice.id,
      actor_user_id: finance,
    });
  });

  it('names the provider that pays a credit visit, which has no due date here', async () => {
    const { get, providerId } = await billed('credit');
    expect(await get()).toMatchObject({
      billTo: {
        providerId,
        name: 'Test Provider 1',
        kind: 'clinic',
        memberNumber: 'TST-0001',
      },
      dueDate: null,
      status: 'pending',
    });
  });

  it('is overdue the day after its due date, until all of it is paid', async () => {
    const { get, visit, age, paid } = await billed();
    await age(7);
    expect(await get()).toMatchObject({ status: 'pending', dueDate: daysAgo(0) });
    await age(1);
    expect((await get()).status).toBe('overdue');
    expect((await visit()).invoice.status).toBe('overdue');
    await paid('50');
    expect((await get()).status).toBe('overdue');
    await paid('150');
    expect((await get()).status).toBe('paid');
  });
});

describe('prices and discounts (REQ-FIN-04, REQ-PRV-04)', () => {
  it('change this invoice only, and say who and why', async () => {
    const { lab, finance, itemId, get, price, discount } = await billed('credit');
    expect((await price(0, '80.5')).statusCode).toBe(204);
    const one = await get();
    expect(one).toMatchObject({ subtotal: '180.50', total: '180.50', balance: '180.50' });
    expect(one.lines[0]).toMatchObject({
      listPrice: '100.00',
      price: '80.50',
      changed: { by: 'Test User 1', reason },
    });
    expect(one.lines[1]?.changed).toBeNull();
    const prices = await asOwner(
      lab,
      sql`SELECT amount::text AS amount FROM app.catalog_prices WHERE catalog_item_id = ${itemId}`,
    );
    expect(prices).toEqual([{ amount: '100.00' }]);

    const five = { kind: 'percent', value: '5', label: 'Synthetic loyalty' };
    expect((await discount(five)).statusCode).toBe(204);
    // 9.025, to the cent.
    expect(await get()).toMatchObject({
      subtotal: '180.50',
      discount: { ...five, value: '5.00', amount: '9.03', by: 'Test User 1' },
      total: '171.47',
    });
    // It follows the price.
    await price(0, '100');
    expect(await get()).toMatchObject({ discount: { amount: '10.00' }, total: '190.00' });
    expect((await get()).lines[0]?.changed).toBeNull();
    await discount(null);
    expect(await get()).toMatchObject({ discount: null, total: '200.00' });

    // Before and after, in the activity log.
    const [log] = await asOwner(
      lab,
      sql`SELECT changes->'price' AS price, actor_user_id FROM audit.audit_events
           WHERE entity_type = 'invoice_lines' AND action = 'update' ORDER BY seq LIMIT 1`,
    );
    expect(log).toEqual({ price: [100, 80.5], actor_user_id: finance });
  });

  it('never make the total less than 0. Nothing owed is paid', async () => {
    const { get, discount, price, cancelOrder } = await billed();
    await discount({ kind: 'amount', value: '500', label: 'Synthetic gift' });
    expect(await get()).toMatchObject({
      discount: { value: '500.00', amount: '200.00' },
      total: '0.00',
      status: 'paid',
    });
    // Nothing was paid, so an order can still go.
    expect((await cancelOrder(0)).statusCode).toBe(204);
    expect(await get()).toMatchObject({ subtotal: '100.00', total: '0.00' });
    expect(answer(await price(0, '1'))).toEqual([409, 'INVOICE_STATE_CONFLICT']);
    await discount(null);
    expect((await price(1, '0')).statusCode).toBe(204);
    expect(await get()).toMatchObject({ total: '0.00', discount: null });
  });

  it('need a fresh code when nothing is left to pay, however that is done', async () => {
    const { finance, get, discount, price } = await billed();
    const old = 16 * 60;
    const percent = (value: string) => ({ kind: 'percent', value, label: 'Synthetic gift' });
    const before = await get();
    const refused = [401, 'MFA_REQUIRED'];
    expect(answer(await discount(percent('100'), finance, old))).toEqual(refused);
    const all = { kind: 'amount', value: '200', label: 'Synthetic gift' };
    expect(answer(await discount(all, finance, old))).toEqual(refused);
    // Refused, so nothing of it stays.
    expect(await get()).toEqual(before);
    // One price of 0 leaves the other. The second leaves nothing.
    expect((await price(0, '0', finance, old)).statusCode).toBe(204);
    expect(answer(await price(1, '0', finance, old))).toEqual(refused);
    expect((await get()).total).toBe('100.00');
    // Anything less than all of it needs the permission and a reason only.
    expect((await discount(percent('99'), finance, old)).statusCode).toBe(204);
    expect((await discount(null, finance, old)).statusCode).toBe(204);
    expect((await discount(percent('100'))).statusCode).toBe(204);
    expect((await get()).total).toBe('0.00');
  });

  it('refuse what makes no sense, and anyone who may not', async () => {
    const { lab, desk, technician, get, price, discount, url } = await billed();
    const before = await get();
    for (const to of ['-1', '1.234', '', 'x', '123456789']) {
      expect((await price(0, to)).statusCode, to).toBe(400);
    }
    for (const to of [
      { kind: 'percent', value: '101', label: 'Synthetic' },
      { kind: 'percent', value: '0', label: 'Synthetic' },
      { kind: 'amount', value: '0.00', label: 'Synthetic' },
      { kind: 'amount', value: '5', label: ' ' },
    ]) {
      expect((await discount(to)).statusCode, JSON.stringify(to)).toBe(400);
    }
    const manager = await join(lab, 'lab_manager');
    for (const as of [desk, technician, manager]) {
      expect((await price(0, '1', as)).statusCode).toBe(403);
      expect((await discount(null, as)).statusCode).toBe(403);
    }
    // A line of another invoice.
    const other = await billed();
    const theirs = (await other.get()).lines[0]?.id ?? '';
    const finance = await join(lab, 'finance_officer');
    const crossed = await call(finance, 'PUT', `${url}/lines/${theirs}/price`, { price: '1', reason }); // prettier-ignore
    expect(crossed.statusCode).toBe(404);
    expect(await get()).toEqual(before);
  });
});

describe('payments (REQ-FIN-05)', () => {
  it('two parts make it paid. An order or a price can no longer change', async () => {
    const { get, visit, paid, price, discount, cancelOrder, cancel } = await billed();
    await paid('50');
    expect(await get()).toMatchObject({ status: 'partially_paid', paid: '50.00', balance: '150.00' }); // prettier-ignore
    expect((await visit()).invoice).toMatchObject({ status: 'partially_paid', paid: '50.00' });
    expect(answer(await price(0, '1'))).toEqual([409, 'INVOICE_PAID']);
    expect(answer(await discount(null))).toEqual([409, 'INVOICE_PAID']);
    expect(answer(await cancel())).toEqual([409, 'INVOICE_PAID']);
    expect(answer(await cancelOrder(0))).toEqual([409, 'ORDER_PAID']);
    await paid('150.00', { method: 'mpesa', reference: 'tst0000001', paidOn: daysAgo(1) });
    const n = await get();
    expect(n).toMatchObject({ status: 'paid', paid: '200.00', balance: '0.00' });
    expect(n.payments[1]).toEqual({
      id: expect.any(String) as string,
      amount: '150.00',
      method: 'mpesa',
      reference: 'TST0000001',
      paidOn: daysAgo(1),
      recordedAt: expect.any(String) as string,
      recordedBy: 'Test User 1',
      voided: null,
    });
  });

  it('never take more than is owed, also from two people at once', async () => {
    const { get, pay } = await billed();
    const more = await pay('200.01');
    expect([more.statusCode, pointers(more)]).toEqual([400, [['/body/amount', 'over_balance']]]);
    const both = await Promise.all([pay('200'), pay('200')]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 400]);
    expect(await get()).toMatchObject({ paid: '200.00', balance: '0.00' });
  });

  it('are saved once, however often the same one is sent', async () => {
    const { get, pay, desk } = await billed();
    const same = key();
    const [one, two] = [await pay('20', {}, desk, same), await pay('20', {}, desk, same)];
    expect(two.json()).toEqual(one.json());
    expect((await get()).payments).toHaveLength(1);
  });

  it('take an M-Pesa code once in a lab. Voided, it is free again', async () => {
    const { lab, desk, get, pay, paid, voids, order, visit, url, invoice } = await billed();
    const mpesa = { method: 'mpesa', reference: 'TST0000001' };
    const first = await paid('10', mpesa);
    const onOther = async () => {
      const { id } = (await call(desk, 'GET', `/labs/${lab}/visits/${await order()}`)).json<
        ResponseOf<typeof getVisit>
      >().invoice;
      return call(desk, 'POST', `${url.replace(invoice.id, id)}/payments`, { amount: '10', ...mpesa, reference: 'tst0000001', paidOn: daysAgo(0) }, key()); // prettier-ignore
    };
    for (const r of [await pay('10', mpesa), await onOther()]) {
      expect([r.statusCode, pointers(r)]).toEqual([400, [['/body/reference', 'used']]]);
      // Which invoice, never whose (security/54).
      expect(r.body).toContain(`already on ${invoice.invoiceNumber}.`);
      expect(r.body).not.toContain('Test Patient');
    }
    // Another method may have the same number, and another lab the same code.
    await paid('10', { method: 'card', reference: 'TST0000001' });
    await (await billed()).paid('10', mpesa);
    expect((await voids(first)).statusCode).toBe(204);
    expect((await onOther()).statusCode).toBe(201);
    expect((await get()).paid).toBe('10.00');
    expect((await visit()).invoice.paid).toBe('10.00');
  });

  it('refuse a wrong day, a missing code, and anyone who may not', async () => {
    const { lab, technician, get, pay } = await billed();
    for (const paidOn of [daysAgo(-1), daysAgo(32)]) {
      const r = await pay('10', { paidOn });
      expect([r.statusCode, pointers(r)], paidOn).toEqual([400, [['/body/paidOn', 'not_that_day']]]); // prettier-ignore
    }
    for (const more of [
      { method: 'mpesa' },
      { method: 'mpesa', reference: 'short' },
      { method: 'insurance' },
      { reference: 'x'.repeat(61) },
    ]) {
      expect((await pay('10', more)).statusCode, JSON.stringify(more)).toBe(400);
    }
    for (const amount of ['0', '0.00', '-5']) {
      expect((await pay(amount)).statusCode, amount).toBe(400);
    }
    for (const as of [technician, await join(lab, 'lab_manager'), await join(lab, 'auditor')]) {
      expect((await pay('10', {}, as)).statusCode).toBe(403);
    }
    expect((await get()).payments).toEqual([]);
  });

  it('are not for a credit visit or a cancelled invoice', async () => {
    const credit = await billed('credit');
    expect(answer(await credit.pay('10'))).toEqual([409, 'INVOICE_ON_CREDIT']);
    const cash = await billed();
    await cash.cancel();
    expect(answer(await cash.pay('10'))).toEqual([409, 'INVOICE_STATE_CONFLICT']);
  });
});

describe('voiding a payment (REQ-FIN-06)', () => {
  it('keeps it in the history, and the invoice owes it again. Once', async () => {
    const { get, paid, voids, price } = await billed();
    const id = await paid('200');
    const both = await Promise.all([voids(id), voids(id)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect(answer(await voids(id))).toEqual([409, 'PAYMENT_VOIDED']);
    const n = await get();
    expect(n).toMatchObject({ status: 'pending', paid: '0.00', balance: '200.00' });
    expect(n.payments).toMatchObject([
      { id, amount: '200.00', voided: { by: 'Test User 1', reason } },
    ]);
    expect((await price(0, '1')).statusCode).toBe(204);
  });

  it('needs a fresh code, a reason and the permission', async () => {
    const { lab, desk, finance, get, paid, voids } = await billed();
    const id = await paid('200');
    expect(answer(await voids(id, finance, 16 * 60))).toEqual([401, 'MFA_REQUIRED']);
    expect((await voids(id, desk)).statusCode).toBe(403);
    const short = await call(finance, 'POST', `/labs/${lab}/payments/${id}/void`, { reason: 'x' });
    expect(short.statusCode).toBe(400);
    expect((await voids(randomUUID())).statusCode).toBe(404);
    expect((await get()).status).toBe('paid');
  });
});

describe('cancelling an invoice (REQ-FIN-07)', () => {
  it('needs a reason, keeps the orders, and is for good', async () => {
    const { lab, desk, get, visit, cancel, price, discount, cancelOrder } = await billed();
    expect((await cancel(undefined, ' ')).statusCode).toBe(400);
    expect((await cancel(desk)).statusCode).toBe(403);
    expect(answer(await cancel(undefined, undefined, 16 * 60))).toEqual([401, 'MFA_REQUIRED']);
    expect((await cancel()).statusCode).toBe(204);
    const n = await get();
    expect(n).toMatchObject({
      status: 'cancelled',
      total: '200.00',
      cancelled: { by: 'Test User 1', reason },
    });
    expect((await visit()).orders.map((o) => o.cancelled)).toEqual([null, null]);
    for (const r of [await cancel(), await price(0, '1'), await discount(null)]) {
      expect(answer(r)).toEqual([409, 'INVOICE_STATE_CONFLICT']);
    }
    // The bench can still cancel an order. The invoice stays as Finance left it.
    expect((await cancelOrder(0)).statusCode).toBe(204);
    expect((await visit()).orders[0]?.cancelled).toMatchObject({ reason });
    const after = await get();
    expect(after).toEqual({
      ...n,
      lines: n.lines.map((l, i) => ({ ...l, cancelled: i === 0 })),
    });
    expect((await asOwner(lab, sql`SELECT 1 FROM app.invoices WHERE cancelled_at IS NULL`))).toEqual([]); // prettier-ignore
  });
});

describe('who pays for the visit (REQ-PRV-02)', () => {
  it('moves from cash to a provider and back, and says who did it and why', async () => {
    const t = await billed();
    await t.age(3);
    expect((await t.move(t.toCredit({ memberNumber: 'TST-9' }))).statusCode).toBe(204);
    expect(await t.get()).toMatchObject({
      status: 'pending',
      billTo: { providerId: t.providerId, name: 'Test Provider 1', memberNumber: 'TST-9' },
      dueDate: null,
      total: '200.00',
      payerChanged: { by: 'Test User 1', reason, from: null },
    });
    expect((await t.visit()).billTo).toMatchObject({ providerId: t.providerId });
    expect(answer(await t.pay('10'))).toEqual([409, 'INVOICE_ON_CREDIT']);

    expect((await t.move({ mode: 'cash' })).statusCode).toBe(204);
    // Due 7 days from now, not from the day it was made.
    expect(await t.get()).toMatchObject({
      billTo: null,
      issueDate: daysAgo(3),
      dueDate: daysAgo(-7),
      payerChanged: { from: 'Test Provider 1' },
    });
    await t.paid('200');
    expect((await t.get()).status).toBe('paid');
  });

  it('moves to another provider, or corrects the member number', async () => {
    const t = await billed('credit');
    const [other] = await asOwner(
      t.lab,
      sql`INSERT INTO app.providers (tenant_id, name, kind, terms_days, created_by)
          VALUES (${t.lab}, 'Test Provider 2', 'insurance', 30, ${t.finance}) RETURNING id`,
    );
    const second = t.toCredit({ providerId: String(other?.['id']) });
    expect((await t.move(second)).statusCode).toBe(204);
    expect((await t.move({ ...second, memberNumber: 'TST-2' })).statusCode).toBe(204);
    expect((await t.get()).billTo).toMatchObject({
      name: 'Test Provider 2',
      memberNumber: 'TST-2',
    });
    const moves = await asOwner(
      t.lab,
      sql`SELECT number, from_member_number AS was FROM app.visit_payer_changes ORDER BY number`,
    );
    expect(moves).toEqual([
      { number: 1, was: 'TST-0001' },
      { number: 2, was: null },
    ]);
  });

  it('stands once anything is paid, and once the invoice is cancelled', async () => {
    const t = await billed();
    const payment = await t.paid('10');
    expect(answer(await t.move(t.toCredit()))).toEqual([409, 'INVOICE_PAID']);
    await t.voids(payment);
    expect((await t.cancel()).statusCode).toBe(204);
    expect(answer(await t.move(t.toCredit()))).toEqual([409, 'INVOICE_STATE_CONFLICT']);
    expect((await t.visit()).billTo).toBeNull();
  });

  it("refuses no change, an inactive provider and another lab's", async () => {
    const t = await billed();
    const same = await t.move({ mode: 'cash' });
    expect([same.statusCode, pointers(same)]).toEqual([400, [['/body/payment', 'same']]]);
    const elsewhere = await billed();
    const theirs = await t.move(t.toCredit({ providerId: elsewhere.providerId }));
    expect([theirs.statusCode, pointers(theirs)]).toEqual([
      400,
      [['/body/payment/providerId', 'not_active']],
    ]);
    await asOwner(
      t.lab,
      sql`UPDATE app.providers SET deactivated_at = now(), deactivated_by = ${t.finance},
                 deactivation_reason = 'Synthetic' WHERE id = ${t.providerId}`,
    );
    const gone = await t.move(t.toCredit());
    expect([gone.statusCode, pointers(gone)]).toEqual([
      400,
      [['/body/payment/providerId', 'not_active']],
    ]);
    expect((await t.move(t.toCredit(), t.finance, 'no')).statusCode).toBe(400);
  });

  it('is for people who may adjust an invoice, not for the front desk', async () => {
    const t = await billed();
    for (const who of [t.desk, t.technician, await join(t.lab, 'auditor')]) {
      expect((await t.move(t.toCredit(), who)).statusCode).toBe(403);
    }
    const admin = await join(t.lab, 'lab_admin');
    expect((await t.move(t.toCredit(), admin)).statusCode).toBe(204);
  });

  it('keeps a wish not to share with the provider who asked, whoever pays (D-87)', async () => {
    const t = await billed();
    const none = await t.move(t.toCredit({ keepFromRequester: true }));
    expect([none.statusCode, pointers(none)]).toEqual([
      400,
      [['/body/payment/keepFromRequester', 'no_provider']],
    ]);
    // The test lab orders for the patient's own account, so the requester is put in by hand.
    await asOwner(
      t.lab,
      sql`UPDATE app.visits SET requested_by = 'Test Provider 1',
                 requested_by_provider_id = ${t.providerId} WHERE id = ${t.visitId}`,
    );
    expect((await t.get()).requester).toEqual({ name: 'Test Provider 1', keptFrom: false });
    expect((await t.move(t.toCredit({ keepFromRequester: true }))).statusCode).toBe(204);
    expect((await t.move({ mode: 'cash' })).statusCode).toBe(204);
    expect((await t.get()).requester?.keptFrom).toBe(true);
    expect((await t.move(t.toCredit())).statusCode).toBe(204);
    expect((await t.visit()).billTo?.keepFromRequester).toBe(true);
  });

  it('and a payment at the same moment never both happen', async () => {
    for (let i = 0; i < 4; i++) {
      const t = await billed();
      const [moved, paid] = await Promise.all([t.move(t.toCredit()), t.pay('10')]);
      expect([moved.statusCode === 204, paid.statusCode === 201].filter(Boolean)).toHaveLength(1);
      const n = await t.get();
      expect(n.billTo === null).toBe(paid.statusCode === 201);
      expect(n.paid).toBe(paid.statusCode === 201 ? '10.00' : '0.00');
    }
  });

  it('only changes through a move that is written down', async () => {
    const t = await billed('credit');
    const before = [await t.get(), await t.visit()];
    await t.as(sql`UPDATE app.invoices SET payment_mode = 'cash', bill_to_provider_id = NULL,
                          due_date = '2030-01-01'`);
    await t.as(sql`UPDATE app.visits SET payment_mode = 'cash', bill_to_provider_id = NULL,
                          provider_member_number = NULL`);
    expect([await t.get(), await t.visit()]).toEqual(before);
    // What it was before is the database's to say.
    await expect(
      t.as(sql`INSERT INTO app.visit_payer_changes (tenant_id, visit_id, number, payment_mode,
                 due_date, from_member_number, reason, made_by)
               VALUES (app.current_tenant_id(), ${t.visitId}, 7, 'cash', current_date + 7, 'TST-9',
                 'Synthetic', app.current_user_id())`),
    ).rejects.toMatchObject({ cause: { constraint: 'visit_payer_changes_from' } });
    await t.as(sql`INSERT INTO app.visit_payer_changes (tenant_id, visit_id, number, payment_mode,
                     due_date, from_provider_id, reason, made_by)
                   VALUES (app.current_tenant_id(), ${t.visitId}, 7, 'cash', current_date + 7, NULL,
                     'Synthetic', ${randomUUID()})`);
    const [row] = await asOwner(
      t.lab,
      sql`SELECT number, from_provider_id, made_by FROM app.visit_payer_changes`,
    );
    expect(row).toEqual({ number: 1, from_provider_id: t.providerId, made_by: t.finance });
    for (const change of [
      sql`UPDATE app.visit_payer_changes SET reason = 'Another'`,
      sql`DELETE FROM app.visit_payer_changes`,
    ]) {
      await expect(t.as(change)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });
});

describe('the database, whatever the API does', () => {
  it('works every sum out itself', async () => {
    const { get, as, paid, invoice, order } = await billed();
    const before = await get();
    await order();
    await as(sql`UPDATE app.invoices SET total = 1`);
    await as(sql`UPDATE app.invoice_lines SET price = 1`);
    expect(await get()).toEqual(before);
    const refuses = (query: SQL, constraint: string) =>
      expect(as(query), constraint).rejects.toMatchObject({ cause: { constraint } });
    // The line of one invoice, on the other.
    await refuses(sql`INSERT INTO app.invoice_adjustments (tenant_id, invoice_id, invoice_line_id, number, kind, value, reason, made_by)
      SELECT tenant_id, ${invoice.id}, id, 9, 'price', 1, 'Synthetic', app.current_user_id()
        FROM app.invoice_lines WHERE invoice_id <> ${invoice.id}`, 'invoice_adjustments_own_line'); // prettier-ignore
    // Sent only once there is a PDF to hand out (D-46).
    await refuses(sql`UPDATE app.invoices SET sent_at = now()`, 'invoices_sent_document');
    await paid('50');
    for (const change of [
      sql`UPDATE app.invoices SET amount_paid = 200`,
      sql`UPDATE app.invoices SET discount = 200`,
      sql`UPDATE app.invoice_lines SET list_price = 1`,
      sql`UPDATE app.payments SET amount = 200`,
      sql`UPDATE app.invoice_adjustments SET value = 1`,
      sql`DELETE FROM app.payments`,
      sql`DELETE FROM app.invoice_adjustments`,
    ]) {
      await expect(as(change)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    await refuses(sql`INSERT INTO app.invoice_adjustments (tenant_id, invoice_id, number, kind, value, reason, made_by)
      VALUES (app.current_tenant_id(), ${invoice.id}, 9, 'discount_amount', 10, 'Synthetic', app.current_user_id())`, 'invoices_paid_total'); // prettier-ignore
    await refuses(sql`UPDATE app.invoices SET cancelled_at = now(), cancelled_by = app.current_user_id(), cancel_reason = 'Synthetic'`, 'invoices_cancelled_unpaid'); // prettier-ignore
    const gone = sql`UPDATE app.payments SET voided_at = '2020-01-01', voided_by = ${randomUUID()}, void_reason = 'Synthetic'`; // prettier-ignore
    await as(gone);
    // Who and when come from the database.
    expect((await get()).payments[0]?.voided).toMatchObject({ by: 'Test User 1' });
    expect((await get()).payments[0]?.voided?.at.slice(0, 4)).not.toBe('2020');
    await refuses(gone, 'payments_step');
    await refuses(sql`UPDATE app.payments SET voided_at = NULL, voided_by = NULL, void_reason = NULL`, 'payments_step'); // prettier-ignore
  });
});

describe('the invoice list (REQ-FIN-01, REQ-FIN-03, security/54)', () => {
  type Found = ResponseOf<typeof searchInvoices>;
  type Bench = Awaited<ReturnType<typeof billed>>;
  const search = async (t: Bench, body: object = {}, by = t.finance): Promise<Found> => {
    const r = await call(by, 'POST', `/labs/${t.lab}/invoices/search`, body);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Found>();
  };
  const looks = async (lab: string) =>
    (
      await asOwner(
        lab,
        sql`SELECT changes FROM audit.audit_events WHERE action = 'read.search_invoices'
             ORDER BY seq`,
      )
    ).map((e) => e['changes']);

  /** Paid in part, overdue, cancelled, and one on credit. */
  async function four() {
    const t = await billed();
    await t.paid('50');
    const another = async () => t.invoiceOf(await t.order());
    const overdue = await another();
    await backdate(t.lab, overdue, 40);
    const cancelled = await another();
    const gone = await call(t.finance, 'POST', `/labs/${t.lab}/invoices/${cancelled}/cancel`, { reason }); // prettier-ignore
    expect(gone.statusCode, gone.body).toBe(204);
    const credit = await t.invoiceOf(await t.creditVisit());
    return { t, part: t.invoice.id, overdue, cancelled, credit };
  }

  it('adds up everything that matches, and nothing that is cancelled', async () => {
    const { t, part, overdue, cancelled, credit } = await four();
    const all = await search(t);
    expect(all.total).toBe(4);
    // Newest first. The one from 40 days ago is last.
    expect(all.data.map((n) => n.id)).toEqual([credit, cancelled, part, overdue]);
    expect(all.data.map((n) => [n.status, n.total, n.balance])).toEqual([
      ['pending', '200.00', '200.00'],
      ['cancelled', '100.00', '0.00'],
      ['partially_paid', '200.00', '150.00'],
      ['overdue', '100.00', '100.00'],
    ]);
    expect(all.data[0]?.billTo).toEqual({ providerId: t.providerId, name: 'Test Provider 1' });
    expect(all.data[2]).toMatchObject({
      invoiceNumber: t.invoice.invoiceNumber,
      patient: { id: t.patientId, patientNumber: 'TST-0001' },
      billTo: null,
      issueDate: daysAgo(0),
    });
    expect(all.sums).toEqual({
      invoiced: '500.00',
      collected: '50.00',
      owedByPatients: '250.00',
      overdue: 1,
      onCredit: '200.00',
      creditVisits: 1,
    });
    // Each status alone. Its sums are of what it lists.
    for (const { id, status, total, balance } of all.data) {
      const only = await search(t, { status });
      expect(only.data.map((n) => n.id)).toEqual([id]);
      expect(only.sums.invoiced).toBe(status === 'cancelled' ? '0.00' : total);
      expect([only.sums.owedByPatients, only.sums.onCredit]).toContain(balance);
    }
    // Another page has the same sums.
    expect(await search(t, { page: 2 })).toEqual({ ...all, data: [], page: 2 });
  });

  it('finds by number, name, patient ID, payment, provider and day', async () => {
    const { t, overdue, credit } = await four();
    const found = async (body: object) => (await search(t, body)).total;
    const [p] = await asOwner(t.lab, sql`SELECT full_name FROM app.patients WHERE id = ${t.patientId}`); // prettier-ignore
    expect(await found({ term: t.invoice.invoiceNumber.toLowerCase() })).toBe(1);
    expect(await found({ term: 'tst-0001' })).toBe(4);
    expect(await found({ term: String(p?.['full_name']).toLowerCase() })).toBe(4);
    // Letters that mean something to a database are only letters.
    for (const term of ['nobody at all', '%', '_', "' OR true --"]) {
      expect(await found({ term }), term).toBe(0);
    }
    expect(await found({ payment: 'cash' })).toBe(3);
    expect((await search(t, { payment: 'credit' })).data.map((n) => n.id)).toEqual([credit]);
    expect(await found({ providerId: t.providerId })).toBe(1);
    expect(await found({ providerId: randomUUID() })).toBe(0);
    for (const period of ['day', 'week', 'month']) {
      expect(await found({ issued: { kind: 'this', period } }), period).toBe(3);
    }
    const back = daysAgo(40);
    const then = await search(t, { issued: { kind: 'between', from: back, to: back } });
    expect(then.data.map((n) => n.id)).toEqual([overdue]);
  });

  it('is for this lab and its billing roles, and recorded without the words', async () => {
    const t = await billed();
    const other = await newLab();
    const stranger = await join(other, 'lab_admin');
    const away = await call(stranger, 'POST', `/labs/${t.lab}/invoices/search`, {});
    expect(away.statusCode).toBe(404);
    const theirs = await call(stranger, 'POST', `/labs/${other}/invoices/search`, {});
    expect(theirs.json()).toMatchObject({ data: [], total: 0, sums: { invoiced: '0.00' } });
    const wrong = await call(t.finance, 'POST', `/labs/${t.lab}/invoices/search`, { q: 'x' });
    expect(wrong.statusCode).toBe(400);
    expect(await looks(t.lab)).toEqual([]);
    await search(t, { term: 'Zebra', payment: 'cash' });
    await search(t, {}, t.desk);
    const filters = { status: null, payment: null, providerId: null, issued: null, page: 1 };
    expect(await looks(t.lab)).toEqual([
      { shown: 0, total: 0, patients: [], filters: { ...filters, payment: 'cash' } },
      { shown: 1, total: 1, patients: [t.patientId], filters },
    ]);
  });

  it('counts toward the same hourly limit as the patient search (SEC-C-71)', async () => {
    const t = await billed();
    await db.withTenant({ tenantId: t.lab, userId: t.finance, requestId: 'test' }, (tx) =>
      patients.recordSearch(tx, t.lab, PATIENTS_SHOWN_PER_HOUR - 1, 5000),
    );
    expect((await search(t)).total).toBe(1);
    for (const what of ['invoices', 'patients']) {
      const r = await call(t.finance, 'POST', `/labs/${t.lab}/${what}/search`, {});
      expect(answer(r), what).toEqual([429, 'PATIENT_SEARCH_LIMIT']);
    }
  });

  it('opens in a suspended lab, which can still read', async () => {
    const t = await billed();
    const admin = await join(t.lab, 'lab_admin');
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'suspended'`);
    expect((await search(t, {}, admin)).total).toBe(1);
  });
});

describe('the invoice PDF (REQ-FIN-08, D-02, D-46)', () => {
  type Pdf = ResponseOf<typeof downloadInvoice>;
  async function printed(mode: 'cash' | 'credit' = 'cash') {
    const t = await billed(mode);
    const ask = async (as = t.desk): Promise<Pdf> => {
      const r = await call(as, 'POST', `${t.url}/pdf`, { use: 'save' });
      expect(r.statusCode, r.body).toBe(200);
      return r.json<Pdf>();
    };
    const documents = () =>
      asOwner(t.lab, sql`SELECT id, number, snapshot, made_by, file_id FROM app.invoice_documents ORDER BY number`); // prettier-ignore
    const says = async () => (await documents()).at(-1)?.['snapshot'] as Record<string, unknown>;
    /** What the worker does, as nobody. */
    const made = async (): Promise<string> => {
      const id = String((await documents()).at(-1)?.['id']);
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
        await asOwner(
          t.lab,
          sql`UPDATE app.invoice_documents SET file_id = ${file} WHERE id = ${id}`,
        );
      } finally {
        await rules(sql`ENABLE`);
      }
      return file;
    };
    return { ...t, ask, documents, says, made };
  }

  it('is made once for what the invoice says, and again when that changes', async () => {
    const t = await printed();
    expect(await t.ask()).toEqual({ state: 'preparing' });
    expect(await t.ask()).toEqual({ state: 'preparing' });
    expect(await t.documents()).toMatchObject([{ number: 1, made_by: t.desk, file_id: null }]);
    const jobs = await asOwner(t.lab, sql`SELECT ref_id, sealed FROM app.outbox WHERE topic = 'invoice.render'`); // prettier-ignore
    expect(jobs).toEqual([{ ref_id: (await t.documents())[0]?.['id'], sealed: null }]);
    const first = await t.made();
    const ready = await t.ask();
    expect(ready).toMatchObject({ state: 'ready', url: expect.stringContaining(first) as string });
    expect(await t.ask()).toMatchObject({ url: expect.stringContaining(first) as string });
    expect(await t.documents()).toHaveLength(1);

    await t.paid('50.00');
    expect(await t.ask()).toEqual({ state: 'preparing' });
    const second = await t.made();
    expect(await t.ask()).toMatchObject({ url: expect.stringContaining(second) as string });
    expect((await t.documents()).map((d) => d['number'])).toEqual([1, 2]);
    const reads = await asOwner(t.lab, sql`SELECT entity_id FROM audit.audit_events WHERE action = 'read.file_link' ORDER BY id`); // prettier-ignore
    expect(reads.map((r) => r['entity_id'])).toEqual([first, first, second]);
  });

  it('says what the invoice says, with no result and no staff name (REQ-ACC-23)', async () => {
    const t = await printed();
    await asOwner(
      t.lab,
      sql`INSERT INTO app.lab_payment_settings (tenant_id, mpesa_kind, mpesa_number, mpesa_reference, updated_by)
          VALUES (${t.lab}, 'paybill', '00000', 'patient_id', ${t.finance})`,
    );
    expect((await t.price(0, '80.00')).statusCode).toBe(204);
    expect((await t.discount({ kind: 'percent', value: '10', label: 'Synthetic' })).statusCode).toBe(204); // prettier-ignore
    const wrong = await t.paid('20.00');
    await t.paid('30.00', { method: 'mpesa', reference: 'TEST000001' });
    expect((await t.voids(wrong)).statusCode).toBe(204);
    await t.ask();
    const says = await t.says();
    const n = await t.get();
    expect(says).toMatchObject({
      number: n.invoiceNumber,
      status: 'partially_paid',
      patient: { number: 'TST-0001' },
      billedTo: null,
      lines: [
        { code: 'TST-1', listPrice: '100.00', price: '80.00' },
        { code: 'TST-2', listPrice: '100.00', price: '100.00' },
      ],
      subtotal: n.subtotal,
      discount: { kind: 'percent', value: '10.00', label: 'Synthetic', amount: '18.00' },
      total: '162.00',
      paid: '30.00',
      balance: '132.00',
      howToPay: { mpesa: { kind: 'paybill', number: '00000', account: 'TST-0001' }, bank: null },
      cancelled: null,
    });
    // The history on paper is the recorded one, exactly.
    expect(says['payments']).toMatchObject(
      n.payments.map((p) => ({ method: p.method, reference: p.reference, amount: p.amount, voided: p.voided?.reason ?? null })), // prettier-ignore
    );
    const text = JSON.stringify(says);
    expect(text).not.toMatch(/result|abnormal|interpretation|reference_?range|critical/i);
    expect(text).not.toContain('Test User');
  });

  it('makes a pending invoice sent when the desk hands it out, once', async () => {
    const t = await printed();
    await t.ask();
    await t.made();
    // Being made is not handed out yet. Nor is a look by someone who takes no payments.
    await t.ask(t.technician);
    expect((await t.get()).status).toBe('pending');
    await t.ask();
    expect((await t.get()).status).toBe('sent');
    const at = async () => (await asOwner(t.lab, sql`SELECT sent_at FROM app.invoices`))[0];
    const first = await at();
    await t.ask();
    expect(await at()).toEqual(first);
    // Already in someone's hands, so the paper says the same.
    expect(await t.documents()).toHaveLength(1);
    // Never taken back, whoever asks.
    await t.as(sql`UPDATE app.invoices SET sent_at = NULL`);
    expect(await at()).toEqual(first);
  });

  it('of a cancelled invoice can still be had, and says so', async () => {
    const t = await printed();
    expect((await t.cancel()).statusCode).toBe(204);
    await t.ask();
    await t.made();
    expect((await t.ask()).state).toBe('ready');
    expect(await t.says()).toMatchObject({ status: 'cancelled', cancelled: { reason } });
    expect((await t.get()).status).toBe('cancelled');
  });

  it('tells a credit patient who pays', async () => {
    const t = await printed('credit');
    await t.ask();
    expect(await t.says()).toMatchObject({ billedTo: { name: 'Test Provider 1', memberNumber: 'TST-0001' } }); // prettier-ignore
  });

  it('is only for a verified lab, its billing roles and its own invoices', async () => {
    const t = await printed();
    const other = await printed();
    const admin = await join(t.lab, 'lab_admin');
    expect((await call(t.desk, 'POST', `/labs/${t.lab}/invoices/${other.invoice.id}/pdf`, { use: 'save' })).statusCode).toBe(404); // prettier-ignore
    expect((await call(other.desk, 'POST', `${t.url}/pdf`, { use: 'save' })).statusCode).toBe(404);
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'pending_review' WHERE id = ${t.lab}`);
    expect(answer(await call(t.desk, 'POST', `${t.url}/pdf`, { use: 'save' }))).toEqual([
      403,
      'LAB_NOT_VERIFIED',
    ]);
    await asOwner(t.lab, sql`UPDATE app.tenants SET status = 'suspended' WHERE id = ${t.lab}`);
    expect(answer(await call(admin, 'POST', `${t.url}/pdf`, { use: 'save' }))).toEqual([
      403,
      'LAB_READ_ONLY',
    ]);
    expect(await t.documents()).toEqual([]);
  });

  it('is written by the database and never changes', async () => {
    const t = await printed();
    await t.as(
      sql`INSERT INTO app.invoice_documents (tenant_id, invoice_id, number, snapshot, made_by)
          VALUES (${t.lab}, ${t.invoice.id}, 9, '{"total": "1.00"}', ${t.desk})`,
    );
    expect(await t.documents()).toMatchObject([{ number: 1, made_by: t.finance, snapshot: { total: '200.00' } }]); // prettier-ignore
    const file = await t.made();
    await expect(t.as(sql`UPDATE app.invoice_documents SET snapshot = '{}'`)).rejects.toThrow();
    await expect(t.as(sql`DELETE FROM app.invoice_documents`)).rejects.toThrow();
    // Nor does a person swap the file.
    await expect(t.as(sql`UPDATE app.invoice_documents SET file_id = ${file}`)).rejects.toMatchObject({ cause: { constraint: 'invoice_documents_fixed' } }); // prettier-ignore
  });
});

describe('the daily money check (D-125, SEC-C-82, D-128)', () => {
  type Check = ResponseOf<typeof getMoneyCheck>;
  async function checked(mode: 'cash' | 'credit' = 'cash') {
    const t = await billed(mode);
    const admin = await join(t.lab, 'lab_admin');
    const ask = (as = admin, query = '') => call(as, 'GET', `/labs/${t.lab}/money-check${query}`);
    const check = async (query = ''): Promise<Check> => {
      const r = await ask(admin, query);
      expect(r.statusCode, r.body).toBe(200);
      return r.json<Check>();
    };
    /** kind, count and total of what there is. */
    const sums = async () =>
      (await check()).kinds.filter((k) => k.count > 0).map((k) => [k.kind, k.count, k.total]);
    return { ...t, admin, ask, check, sums };
  }

  it('is all zeros on a quiet day', async () => {
    const t = await checked();
    await t.paid('50');
    const none = { count: 0, total: '0.00', by: [] };
    expect(await t.check()).toEqual({
      day: daysAgo(0),
      today: daysAgo(0),
      count: 0,
      total: '0.00',
      kinds: [
        'voided_payment',
        'written_off',
        'cancelled_order',
        'moved_to_credit',
        'large_discount',
        'changed_split',
      ].map((kind) => ({ kind, ...none })),
    });
  });

  it('adds up each kind, and says who, never which patient, test or why', async () => {
    const t = await checked();
    for (const amount of ['50', '30.50']) {
      expect((await t.voids(await t.paid(amount))).statusCode).toBe(204);
    }
    expect((await t.cancelOrder(0)).statusCode).toBe(204);
    expect((await t.move(t.toCredit())).statusCode).toBe(204);
    const r = await t.ask();
    const found = r.json<Check>();
    expect(found).toMatchObject({ count: 4, total: '280.50' });
    expect(found.kinds.map((k) => [k.kind, k.count, k.total, k.by.length])).toEqual([
      ['voided_payment', 2, '80.50', 1],
      ['written_off', 0, '0.00', 0],
      ['cancelled_order', 1, '100.00', 1],
      ['moved_to_credit', 1, '100.00', 1],
      ['large_discount', 0, '0.00', 0],
      ['changed_split', 0, '0.00', 0],
    ]);
    expect(r.body).not.toMatch(/Test Patient|TST-|INV-|Synthetic/);
  });

  it('counts a cancelled invoice as written off, and its orders later add nothing', async () => {
    const t = await checked();
    expect((await t.cancel()).statusCode).toBe(204);
    expect(await t.sums()).toEqual([['written_off', 1, '200.00']]);
    expect((await t.cancelOrder(0)).statusCode).toBe(204);
    expect(await t.sums()).toEqual([
      ['written_off', 1, '200.00'],
      ['cancelled_order', 1, '0.00'],
    ]);
  });

  it('counts the last order as cancelled, not as a write off too', async () => {
    const t = await checked();
    await t.cancelOrder(0);
    await t.cancelOrder(1);
    expect((await t.get()).cancelled).not.toBeNull();
    expect(await t.sums()).toEqual([['cancelled_order', 2, '200.00']]);
  });

  it('counts a discount that leaves nothing to pay, once, with what it was worth', async () => {
    const t = await checked();
    await t.discount({ kind: 'percent', value: '50', label: 'Synthetic' });
    await t.discount({ kind: 'percent', value: '100', label: 'Synthetic' });
    expect(await t.sums()).toEqual([['written_off', 1, '200.00']]);
    // Cancelled after that, it is still worth what it was.
    await t.cancel();
    expect(await t.sums()).toEqual([['written_off', 1, '200.00']]);
  });

  it('counts half or more off an invoice as a large discount, by discount or by price', async () => {
    const t = await checked();
    await t.discount({ kind: 'percent', value: '49.99', label: 'Synthetic' });
    expect(await t.sums()).toEqual([]);
    await t.discount({ kind: 'percent', value: '50', label: 'Synthetic' });
    expect(await t.sums()).toEqual([['large_discount', 1, '100.00']]);
    await t.discount(null);
    await t.price(0, '1');
    expect(await t.sums()).toEqual([]);
    await t.price(1, '50');
    expect(await t.sums()).toEqual([['large_discount', 1, '149.00']]);
  });

  it('a large discount alone is no reason for the email. A write off is', async () => {
    const t = await checked();
    const days = async (value: string) => {
      await t.discount({ kind: 'percent', value, label: 'Synthetic' });
      await asOwner(
        t.lab,
        sql`UPDATE app.invoice_adjustments SET made_at = now() - interval '1 day'`,
      );
      const me = { tenantId: t.lab, userId: t.finance, requestId: 'test-app' };
      return db.withTenant(me, (tx) => moneyCheck.moneyDaysToTell(tx));
    };
    expect(await days('90')).toEqual([]);
    expect(await days('100')).toEqual([daysAgo(1)]);
  });

  it('leaves out a move to cash, and from one provider to another', async () => {
    const t = await checked('credit');
    expect((await t.move({ mode: 'cash' })).statusCode).toBe(204);
    expect(await t.sums()).toEqual([]);
  });

  it('is for one day, this lab and its Lab Admins only', async () => {
    const t = await checked();
    await t.cancel();
    expect((await t.check(`?from=${daysAgo(1)}`)).count).toBe(0);
    expect((await t.check(`?from=${daysAgo(0)}`)).count).toBe(1);
    expect((await t.ask(t.admin, '?from=nothing')).statusCode).toBe(400);
    for (const as of [t.desk, t.finance, t.technician]) {
      expect((await t.ask(as)).statusCode).toBe(403);
    }
    const other = await checked();
    expect((await other.check()).count).toBe(0);
    expect((await t.ask(other.admin)).statusCode).toBe(404);
  });

  it('never marks a day as told before it is over, nor twice, nor changes the mark', async () => {
    const t = await checked();
    const tell = (day: string) =>
      t.as(sql`INSERT INTO app.daily_money_emails (tenant_id, day) VALUES (${t.lab}, ${day})`);
    await expect(tell(daysAgo(0))).rejects.toMatchObject({
      cause: { constraint: 'daily_money_emails_over' },
    });
    await tell(daysAgo(1));
    await expect(tell(daysAgo(1))).rejects.toThrow();
    for (const query of [
      sql`UPDATE app.daily_money_emails SET day = day - 1`,
      sql`DELETE FROM app.daily_money_emails`,
    ]) {
      await expect(t.as(query)).rejects.toThrow();
    }
  });
});
