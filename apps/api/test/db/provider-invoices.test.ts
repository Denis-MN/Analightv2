// One invoice to a provider for many credit visits (P1-13a). REQ-PRV-04, REQ-PRV-05,
// REQ-ACC-23, D-02, SEC-C-77. Synthetic people only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  PATIENTS_SHOWN_PER_HOUR,
  type getInvoice,
  type getProviderInvoice,
  type getVisit,
  type listBillable,
  type listProviderInvoices,
  type ResponseOf,
  type searchInvoices,
} from '@labflow/contracts';
import { patients } from '@labflow/db';
import { asOwner, call, code, daysAgo, db, join, setUp, useBench } from './bench.js';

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
    const v = (await lab.get(`visits/${visitId}`)).json<ResponseOf<typeof getVisit>>();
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
  const created = async (invoiceIds: string[]): Promise<string> => {
    const r = await create(invoiceIds);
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
  /** As the API's own role. */
  const as = (query: SQL) =>
    db.withTenant({ tenantId: lab.lab, userId: finance, requestId: 'test-app' }, (tx) =>
      tx.execute(query),
    );
  return { ...lab, finance, providerId, addProvider, visit, at, billable, create, created, get, cancel, as }; // prettier-ignore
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
      ['date', 'discount', 'invoiceId', 'invoiceNumber', 'memberNumber', 'patient', 'tests', 'total', 'visit'], // prettier-ignore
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
