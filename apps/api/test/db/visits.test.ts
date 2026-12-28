// Visits, orders and invoices against Postgres (P1-08a). REQ-ORD-01 to 05,
// REQ-ORD-07, REQ-PRV-02, REQ-PRV-03, REQ-PAT-08, REQ-CAT-05, SEC-B-15.
// Synthetic people only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HEADERS, type getVisit, type ResponseOf, type RoleKey } from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { REQUEST_FORMS_PER_DAY } from '../../src/routes/request-forms.js';
import {
  headerSessions,
  MemoryStorage,
  MFA_AGE_HEADER,
  send,
  testIdentity,
  testPictures,
  WEB_ORIGIN,
} from '../helpers.js';

let db: Database;
let ownerDb: Database;
let app: FastifyInstance;
const storage = new MemoryStorage();

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

type Row = Record<string, unknown>;
async function asOwner(lab: string, query: SQL): Promise<Row[]> {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-setup' };
  return ((await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] }).rows;
}

async function newLab(status = 'active'): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Test Lab A', ${status}::app.tenant_status)`,
  );
  return id;
}
async function join(lab: string, ...roles: RoleKey[]): Promise<string> {
  const id = randomUUID();
  await asOwner(
    lab,
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${`person-${id.slice(0, 8)}@example.test`}, 'Test User 1', now())`,
  );
  const [m] = await asOwner(
    lab,
    sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${id}) RETURNING id`,
  );
  for (const role of roles) {
    await asOwner(
      lab,
      sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
          VALUES (${lab}, ${String(m?.['id'])}, ${role}::app.role_key)`,
    );
  }
  return id;
}

const call = (
  user: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
  key?: string,
): Promise<LightMyRequestResponse> =>
  send(app, {
    method,
    url: `/api/v1${url}`,
    user,
    ...(payload ? { payload } : {}),
    headers: { [MFA_AGE_HEADER]: '0', ...(key ? { [HEADERS.idempotencyKey]: key } : {}) },
  });
const code = (r: LightMyRequestResponse): string => r.json<{ code: string }>().code;
const newKey = (): string => `test-key-${randomUUID()}`;

beforeAll(async () => {
  db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  app = buildApp({
    database: db,
    identity: testIdentity(db),
    storage,
    pictures: testPictures,
    authenticator: headerSessions,
    webOrigins: [WEB_ORIGIN],
    logLevel: 'silent',
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await db.close();
  await ownerDb.close();
});

type Visit = ResponseOf<typeof getVisit>;
const pointers = (r: LightMyRequestResponse) =>
  r.json<{ errors: { pointer: string; code: string }[] }>().errors.map((e) => [e.pointer, e.code]);

async function setUp(zone = 'Africa/Nairobi') {
  const lab = await newLab();
  await asOwner(lab, sql`UPDATE app.tenants SET timezone = ${zone} WHERE id = ${lab}`);
  const desk = await join(lab, 'receptionist');
  await asOwner(
    lab,
    sql`INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
          provider_line, how_long, your_rights, updated_by, published_at, published_by)
        VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about results', 'x', 'x', ${desk}, now(),
          ${desk})`,
  );
  const one = async (query: SQL): Promise<string> => String((await asOwner(lab, query))[0]?.['id']);
  const addPatient = (number: string, born = '1990-01-01') =>
    one(sql`INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date,
              birth_estimated, sex, phone, residence, privacy_notice_id, registered_by)
            SELECT ${lab}, ${number}, ${`Test Patient ${number}`}, ${born}, false, 'other',
                   '+254700000000', 'Test Town', n.id, ${desk} FROM app.privacy_notices n
            RETURNING id`);
  const addProvider = (name: string, active = true) =>
    one(sql`INSERT INTO app.providers (tenant_id, name, kind, terms_days, created_by,
              deactivated_at, deactivated_by, deactivation_reason) VALUES (${lab}, ${name}, 'clinic', 30, ${desk},
              ${active ? null : new Date().toISOString()}, ${active ? null : desk},
              ${active ? null : 'Synthetic reason'}) RETURNING id`);
  const category = await one(
    sql`INSERT INTO app.test_categories (tenant_id, name, sort_order)
        VALUES (${lab}, 'Synthetic', 1) RETURNING id`,
  );
  const setPrice = (id: string, price: string) =>
    asOwner(
      lab,
      sql`INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
          SELECT ${lab}, ${id}, count(*) + 1, ${price}, ${desk} FROM app.catalog_prices
           WHERE catalog_item_id = ${id}`,
    );
  const addTest = async (
    name: string,
    price: string | null = '100.00',
    { active = true, tests = [] as string[] } = {},
  ) => {
    const id = await one(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, kind, category_id, created_by,
            deactivated_at)
          VALUES (${lab}, ${name}, ${`Synthetic ${name}`}, ${tests.length > 0 ? 'package' : 'number'},
            ${category}, ${desk}, ${active ? null : new Date().toISOString()}) RETURNING id`,
    );
    for (const [i, test] of tests.entries()) {
      await asOwner(
        lab,
        sql`INSERT INTO app.panel_components (tenant_id, panel_id, component_id, sort_order)
            VALUES (${lab}, ${id}, ${test}, ${i + 1})`,
      );
    }
    if (price !== null) await setPrice(id, price);
    return id;
  };
  const patientId = await addPatient('TST-0001');
  const itemId = await addTest('TST-1', '1500.50');
  const line = (id: string, ...tests: string[]) => ({
    itemId: id,
    specimens: (tests.length > 0 ? tests : [id]).map((testId) => ({ testId, specimen: 'Serum' })),
  });
  const PLAN = {
    patientId,
    bookingId: null as string | null,
    requester: { kind: 'self' } as object,
    collected: { date: '2026-01-02', time: '08:15' },
    payment: { mode: 'cash' } as object,
    items: [line(itemId)],
    expectedTotal: '1500.50',
  };
  const order = (body: object = {}, key = newKey(), as = desk) =>
    call(as, 'POST', `/labs/${lab}/visits`, { ...PLAN, ...body }, key);
  const get = async (id: string, as = desk): Promise<Visit> => {
    const r = await call(as, 'GET', `/labs/${lab}/visits/${id}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Visit>();
  };
  const add = async (body: object = {}): Promise<Visit> => {
    const r = await order(body);
    expect(r.statusCode, r.body).toBe(201);
    return get(r.json<{ id: string }>().id);
  };
  const book = async (patient = patientId): Promise<string> => {
    const plan = { patientId: patient, date: '2099-01-31', time: '09:30', tests: [], notes: null };
    const r = await call(desk, 'POST', `/labs/${lab}/bookings`, plan, newKey());
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  /** How many rows the lab has in each table an order writes to. */
  const saved = async () => {
    const [r] = await asOwner(
      lab,
      sql`SELECT (SELECT count(*) FROM app.visits)::int AS visits,
                 (SELECT count(*) FROM app.orders)::int AS orders,
                 (SELECT count(*) FROM app.order_tests)::int AS tests,
                 (SELECT count(*) FROM app.invoices)::int AS invoices,
                 (SELECT count(*) FROM app.invoice_lines)::int AS lines,
                 (SELECT count(*) FROM app.tenant_counters)::int AS counters`,
    );
    return r;
  };
  // prettier-ignore
  return { lab, desk, patientId, itemId, addPatient, addProvider, addTest, setPrice, line, order, get, add, book, saved };
}
const NOTHING = { visits: 0, orders: 0, tests: 0, invoices: 0, lines: 0, counters: 0 };

describe('confirming an order (REQ-ORD-04)', () => {
  it('opens a visit with its orders and a pending invoice', async () => {
    const { add, addTest, line, patientId, itemId, saved } = await setUp();
    const [a, b] = [await addTest('TST-2'), await addTest('TST-3', null)];
    const pack = await addTest('PKG-1', '2000.00', { tests: [b, a] });
    const visit = await add({ items: [line(pack, a, b), line(itemId)], expectedTotal: '3500.50' });
    const year = new Date(Date.now() + 3 * 3_600_000).getUTCFullYear();
    expect(visit).toMatchObject({
      visitNumber: `VIS-${String(year)}-0001`,
      patient: { id: patientId, patientNumber: 'TST-0001', fullName: 'Test Patient TST-0001' },
      bookingId: null,
      openedBy: 'Test User 1',
      collected: { date: '2026-01-02', time: '08:15' },
      requester: null,
      billTo: null,
      invoice: { invoiceNumber: `INV-${String(year)}-0001`, status: 'pending', total: '3500.50' },
    });
    // One line for the package, and its tests for the bench in its own order (REQ-ORD-03).
    expect(
      visit.orders.map((o) => [o.code, o.isPackage, o.price, o.tests.map((t) => t.code)]),
    ).toEqual([
      ['PKG-1', true, '2000.00', ['TST-3', 'TST-2']],
      ['TST-1', false, '1500.50', ['TST-1']],
    ]);
    expect(await saved()).toEqual({ visits: 1, orders: 2, tests: 3, invoices: 1, lines: 2, counters: 2 }); // prettier-ignore
    // D-29.
    const { issueDate, dueDate } = visit.invoice;
    expect(Date.parse(dueDate ?? '') - Date.parse(issueDate)).toBe(7 * 86_400_000);
    expect((await add()).visitNumber).toBe(`VIS-${String(year)}-0002`);
  });

  it('keeps the test as it was, whatever the catalogue says later (REQ-CAT-05)', async () => {
    const { lab, add, get, itemId, setPrice } = await setUp();
    await asOwner(
      lab,
      sql`INSERT INTO app.reference_ranges
            (tenant_id, catalog_item_id, from_months, low, high, decimals, sort_order)
          VALUES (${lab}, ${itemId}, 0, 4.0, 11.5, 1, 1)`,
    );
    const before = await add();
    await asOwner(
      lab,
      sql`UPDATE app.catalog_items SET name = 'Renamed', unit = 'x' WHERE id = ${itemId}`,
    );
    await setPrice(itemId, '9.00');
    expect(await get(before.id)).toEqual(before);
    const [kept] = await asOwner(lab, sql`SELECT snapshot FROM app.order_tests`);
    expect(kept?.['snapshot']).toMatchObject({
      code: 'TST-1',
      name: 'Synthetic TST-1',
      kind: 'number',
      unit: null,
      ranges: [{ sex: null, fromMonths: 0, toMonths: null, low: '4.0', high: '11.5' }],
    });
  });

  it('makes one visit for one key, even at the same moment (REQ-ORD-05)', async () => {
    const { lab, order, saved } = await setUp();
    const key = newKey();
    const answers = await Promise.all([order({}, key), order({}, key), order({}, key)]);
    expect(answers.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(answers.map((r) => r.json<{ id: string }>().id)).size).toBe(1);
    expect(await saved()).toMatchObject({ visits: 1, invoices: 1 });
    const kept = await asOwner(
      lab,
      sql`SELECT to_jsonb(k)::text AS row FROM app.idempotency_keys k`,
    );
    expect(JSON.stringify(kept)).not.toContain('Test Patient');
  });

  it('gives every visit its own number when many are saved together', async () => {
    const { order, get } = await setUp();
    const answers = await Promise.all(Array.from({ length: 6 }, () => order()));
    const all = await Promise.all(answers.map((r) => get(r.json<{ id: string }>().id)));
    const last = (n: string) => Number(n.slice(-4));
    expect(all.map((v) => last(v.visitNumber)).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(all.map((v) => last(v.invoice.invoiceNumber)).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('saves nothing when a price or a package changed since (REQ-ORD-07)', async () => {
    const { order, addTest, setPrice, line, itemId, saved } = await setUp();
    const [a, b] = [await addTest('TST-2'), await addTest('TST-3')];
    const pack = await addTest('PKG-1', '100.00', { tests: [a, b] });
    await setPrice(itemId, '1600.00');
    for (const body of [
      {},
      { items: [line(pack, a)], expectedTotal: '100.00' },
      { items: [line(pack, a, b, itemId)], expectedTotal: '100.00' },
      { items: [line(pack, a, a)], expectedTotal: '100.00' },
      { items: [line(itemId, a)], expectedTotal: '1600.00' },
    ]) {
      const r = await order(body);
      expect([r.statusCode, code(r)]).toEqual([409, 'ORDER_CHANGED']);
    }
    expect(await saved()).toEqual(NOTHING);
  });

  it('takes active tests with a price, each once. A price of zero is fine', async () => {
    const { order, add, addTest, line, itemId, saved } = await setUp();
    const other = await setUp();
    const items = [
      itemId,
      itemId,
      await addTest('TST-2', null),
      await addTest('TST-3', '1.00', { active: false }),
      other.itemId,
    ];
    expect(pointers(await order({ items: items.map((id) => line(id)) }))).toEqual([
      ['/body/items/1', 'twice'],
      ['/body/items/2', 'no_price'],
      ['/body/items/3', 'not_active'],
      ['/body/items/4', 'not_active'],
    ]);
    expect(await saved()).toEqual(NOTHING);
    const free = await addTest('TST-4', '0.00');
    expect((await add({ items: [line(free)], expectedTotal: '0.00' })).invoice.total).toBe('0.00');
  });

  it('spells a known specimen the way the lab does', async () => {
    const { add, itemId } = await setUp();
    const items = [{ itemId, specimens: [{ testId: itemId, specimen: 'sERUM' }] }];
    expect((await add({ items })).orders[0]?.tests[0]?.specimen).toBe('Serum');
  });

  it.each(['Africa/Nairobi', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
    "counts days as the lab's own in %s",
    async (zone) => {
      const { lab, add, order } = await setUp(zone);
      const [r] = await asOwner(
        lab,
        sql`SELECT to_char(now() AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS day,
                   to_char(now() AT TIME ZONE ${zone}, 'HH24:MI') AS time,
                   to_char((now() + interval '1 day') AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS next`,
      );
      const now = { date: r?.['day'], time: r?.['time'] };
      const visit = await add({ collected: now });
      expect(visit.collected).toEqual(now);
      expect(visit.invoice.issueDate).toBe(now.date);
      const late = await order({ collected: { ...now, date: r?.['next'] } });
      expect(pointers(late)).toEqual([['/body/collected', 'future']]);
    },
  );

  it('refuses a sample from before the patient was born', async () => {
    const { addPatient, order, saved } = await setUp();
    const patientId = await addPatient('TST-0002', '2026-01-03');
    const r = await order({ patientId });
    expect(pointers(r)).toEqual([['/body/collected', 'before_birth']]);
    // The numbers it had taken are free again.
    expect(await saved()).toEqual(NOTHING);
  });

  it('is for registered, active patients of this lab only', async () => {
    const { lab, desk, order, patientId } = await setUp();
    const other = await setUp();
    for (const id of [randomUUID(), other.patientId]) {
      expect(pointers(await order({ patientId: id }))).toEqual([['/body/patientId', 'unknown']]);
    }
    const url = `/labs/${lab}/patients/${patientId}/deactivate`;
    expect((await call(desk, 'POST', url, { reason: 'mistake' })).statusCode).toBe(200);
    expect(code(await order())).toBe('PATIENT_DEACTIVATED');
  });

  it.each([
    ['an empty cart', { items: [] }],
    ['a price from the browser', { items: [{ itemId: randomUUID(), specimens: [], price: '1' }] }],
    ['no specimen', { items: [{ itemId: randomUUID(), specimens: [] }] }],
    ['credit without a provider', { payment: { mode: 'credit' } }],
    ['a member number on cash', { payment: { mode: 'cash', memberNumber: '1' } }],
    ['hidden characters', { requester: { kind: 'person', name: 'a\u202Eb', facility: null } }],
    ['a typed name left empty', { requester: { kind: 'person', name: ' ', facility: null } }],
  ])('refuses %s', async (_, body) => {
    const { order } = await setUp();
    expect((await order(body)).statusCode).toBe(400);
  });

  it('lets the roles with orders.create order, and nobody else', async () => {
    const { lab, order } = await setUp();
    const may = { receptionist: 201, lab_manager: 201, finance_officer: 403, auditor: 403 };
    for (const [role, status] of Object.entries(may)) {
      const r = await order({}, newKey(), await join(lab, role as RoleKey));
      expect(r.statusCode, role).toBe(status);
    }
  });
});

describe('who asked and who pays (REQ-PRV-02, REQ-PRV-03)', () => {
  it('bills a credit visit to the provider, with no due date yet', async () => {
    const { add, addProvider } = await setUp();
    const [asks, pays] = [
      await addProvider('Test Provider 1'),
      await addProvider('Test Provider 2'),
    ];
    const visit = await add({
      requester: { kind: 'provider', providerId: asks, facility: 'Test Clinic' },
      payment: { mode: 'credit', providerId: pays, memberNumber: 'M-1', keepFromRequester: true },
    });
    expect(visit.requester).toEqual({
      name: 'Test Provider 1',
      providerId: asks,
      facility: 'Test Clinic',
    });
    expect(visit.billTo).toEqual({
      providerId: pays,
      name: 'Test Provider 2',
      kind: 'clinic',
      memberNumber: 'M-1',
      keepFromRequester: true,
    });
    expect(visit.invoice).toMatchObject({ status: 'pending', dueDate: null });
  });

  it('never lets who asked decide who pays', async () => {
    const { add, addProvider } = await setUp();
    const providerId = await addProvider('Test Provider 1');
    const sent = await add({ requester: { kind: 'provider', providerId, facility: null } });
    expect(sent.billTo).toBeNull();
    const typed = await add({
      requester: { kind: 'person', name: 'Test Doctor', facility: null },
      payment: { mode: 'credit', providerId, memberNumber: null, keepFromRequester: false },
    });
    expect(typed.requester).toEqual({ name: 'Test Doctor', providerId: null, facility: null });
    expect(typed.billTo?.providerId).toBe(providerId);
  });

  it('takes active providers of this lab only, and a wish only about a provider', async () => {
    const { order, addProvider, saved } = await setUp();
    const other = await setUp();
    const off = await addProvider('Test Provider 1', false);
    const foreign = await other.addProvider('Test Provider 2');
    const r = await order({
      requester: { kind: 'provider', providerId: foreign, facility: null },
      payment: { mode: 'credit', providerId: off, memberNumber: null, keepFromRequester: false },
    });
    expect(pointers(r).sort()).toEqual([
      ['/body/payment/providerId', 'not_active'],
      ['/body/requester/providerId', 'not_active'],
    ]);
    const wish = await order({
      payment: {
        mode: 'credit',
        providerId: await addProvider('Test Provider 3'),
        memberNumber: null,
        keepFromRequester: true,
      },
    });
    expect(pointers(wish)).toEqual([['/body/payment/keepFromRequester', 'no_provider']]);
    expect(await saved()).toEqual(NOTHING);
  });
});

describe('from a booking (REQ-PAT-08)', () => {
  it('opens one visit from an arrived booking, and the booking knows it', async () => {
    const { lab, desk, order, get, book } = await setUp();
    const bookingId = await book();
    expect(code(await order({ bookingId }))).toBe('VISIT_BOOKING_CONFLICT');
    const url = `/labs/${lab}/bookings/${bookingId}/arrive`;
    expect((await call(desk, 'POST', url, {})).json<{ visitId: null }>().visitId).toBeNull();
    // Two people confirm it at once.
    const both = await Promise.all([order({ bookingId }), order({ bookingId })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const made = both.find((r) => r.statusCode === 201)?.json<{ id: string }>().id ?? '';
    expect(code(both[both[0].statusCode === 409 ? 0 : 1])).toBe('VISIT_BOOKING_CONFLICT');
    expect((await get(made)).bookingId).toBe(bookingId);
    const day = await call(desk, 'GET', `/labs/${lab}/bookings?from=2099-01-31&to=2099-01-31`);
    expect(day.json<{ data: { status: string; visitId: string }[] }>().data[0]).toMatchObject({
      status: 'arrived',
      visitId: made,
    });
  });

  it("refuses another patient's booking", async () => {
    const { order, book, addPatient } = await setUp();
    const bookingId = await book(await addPatient('TST-0002'));
    expect(pointers(await order({ bookingId }))).toEqual([['/body/bookingId', 'unknown']]);
  });
});

describe('looking at visits', () => {
  it("lists one patient's, latest first, and records every look (SEC-B-15)", async () => {
    const { lab, desk, patientId, add, addPatient } = await setUp();
    const [first, second] = [await add(), await add()];
    await add({ patientId: await addPatient('TST-0002') });
    const url = (id: string) => `/labs/${lab}/patients/${id}/visits`;
    const r = await call(desk, 'GET', url(patientId));
    expect(r.json<{ data: Visit[] }>().data).toEqual([second, first]);
    expect((await call(desk, 'GET', url(randomUUID()))).statusCode).toBe(404);
    const looks = await asOwner(
      lab,
      sql`SELECT entity_type, entity_id, actor_user_id FROM audit.audit_events
           WHERE action = 'read.list_patient_visits'`,
    );
    expect(looks).toEqual([{ entity_type: 'patient', entity_id: patientId, actor_user_id: desk }]);
    const [one] = await asOwner(
      lab,
      sql`SELECT entity_type, entity_id FROM audit.audit_events WHERE action = 'read.get_visit'
           ORDER BY seq LIMIT 1`,
    );
    expect(one).toEqual({ entity_type: 'visit', entity_id: first.id });
  });
});

describe('cancelling an order (REQ-ORD-06, D-114)', () => {
  const reason = 'Synthetic reason';
  const cancel = (lab: string, user: string, id: string | undefined, why = reason) =>
    call(user, 'POST', `/labs/${lab}/orders/${id ?? ''}/cancel`, { reason: why });
  /** A package of two tests for 2000.00, and a test for 1500.50. */
  const withOrders = async () => {
    const lab = await setUp();
    const [a, b] = [await lab.addTest('TST-2'), await lab.addTest('TST-3')];
    const pack = await lab.addTest('PKG-1', '2000.00', { tests: [a, b] });
    const items = [lab.line(pack, a, b), lab.line(lab.itemId)];
    const visit = await lab.add({ items, expectedTotal: '3500.50' });
    const technician = await join(lab.lab, 'lab_technician');
    return { ...lab, visit, technician, ids: visit.orders.map((o) => o.id) };
  };

  it('takes it off the invoice and keeps it on the visit. The last cancels the invoice', async () => {
    const { lab, visit, technician, ids, get } = await withOrders();
    expect(visit.orders.map((o) => o.cancelled)).toEqual([null, null]);
    expect((await cancel(lab, technician, ids[0])).statusCode).toBe(204);
    const one = await get(visit.id);
    expect(one.orders[0]).toEqual({
      ...visit.orders[0],
      cancelled: { at: expect.any(String) as string, by: 'Test User 1', reason },
    });
    expect(one.orders[1]).toEqual(visit.orders[1]);
    expect(one.invoice).toEqual({ ...visit.invoice, total: '1500.50' });
    const again = await cancel(lab, technician, ids[0]);
    expect([again.statusCode, code(again)]).toEqual([409, 'ORDER_STATE_CONFLICT']);
    expect((await cancel(lab, technician, ids[1], 'Another reason')).statusCode).toBe(204);
    const none = await get(visit.id);
    expect(none.invoice).toEqual({ ...visit.invoice, status: 'cancelled', total: '0.00' });
    expect((await get(visit.id)).orders).toHaveLength(2);
    const [invoice] = await asOwner(lab, sql`SELECT cancel_reason, cancelled_by FROM app.invoices`);
    expect(invoice).toEqual({ cancel_reason: 'Another reason', cancelled_by: technician });
    const kept = await asOwner(
      lab,
      sql`SELECT DISTINCT entity_type, actor_user_id FROM audit.audit_events
           WHERE entity_type LIKE '%order%' OR entity_type LIKE '%invoice%'`,
    );
    expect(JSON.stringify(kept)).toContain(technician);
  });

  it('keeps the total right when both are cancelled at the same moment', async () => {
    const { lab, visit, technician, ids, get } = await withOrders();
    const both = await Promise.all(ids.map((id) => cancel(lab, technician, id)));
    expect(both.map((r) => r.statusCode)).toEqual([204, 204]);
    expect((await get(visit.id)).invoice).toMatchObject({ status: 'cancelled', total: '0.00' });
    const same = await withOrders();
    const twice = await Promise.all([0, 0].map((i) => cancel(same.lab, same.technician, same.ids[i]))); // prettier-ignore
    expect(twice.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect((await same.get(same.visit.id)).invoice.total).toBe('1500.50');
  });

  it('is refused once anything is paid. An invoice that is sent or overdue is fine', async () => {
    const { lab, technician, visit } = await withOrders();
    // Payments come with P1-12, so the owner writes an invoice in that state.
    const inState = async (status: string): Promise<string> => {
      const [v, o, n] = [randomUUID(), randomUUID(), randomUUID()];
      await asOwner(
        lab,
        sql`INSERT INTO app.visits (id, tenant_id, visit_number, patient_id, opened_by, collected_at,
              payment_mode) SELECT ${v}, tenant_id, ${v}, patient_id, opened_by, collected_at, 'cash'
              FROM app.visits WHERE id = ${visit.id}`,
      );
      await asOwner(
        lab,
        sql`INSERT INTO app.orders (id, tenant_id, visit_id, catalog_item_id, code, name, is_package,
              sort_order) SELECT ${o}, tenant_id, ${v}, catalog_item_id, code, name, is_package, 1
              FROM app.orders WHERE visit_id = ${visit.id} AND NOT is_package`,
      );
      await asOwner(
        lab,
        sql`INSERT INTO app.invoices (id, tenant_id, invoice_number, visit_id, payment_mode, status,
              issue_date, due_date, total, created_by)
            VALUES (${n}, ${lab}, ${n}, ${v}, 'cash', ${status}, '2026-01-02', '2026-01-09', 10,
              ${technician})`,
      );
      await asOwner(
        lab,
        sql`INSERT INTO app.invoice_lines (tenant_id, invoice_id, order_id, code, description,
              list_price, price, sort_order) VALUES (${lab}, ${n}, ${o}, 'TST-1', 'x', 10, 10, 1)`,
      );
      return o;
    };
    for (const status of ['partially_paid', 'paid']) {
      const r = await cancel(lab, technician, await inState(status));
      expect([r.statusCode, code(r)], status).toEqual([409, 'ORDER_PAID']);
    }
    for (const status of ['sent', 'overdue']) {
      expect((await cancel(lab, technician, await inState(status))).statusCode, status).toBe(204);
    }
    const left = await asOwner(
      lab,
      sql`SELECT status, total::text AS total FROM app.invoices WHERE visit_id <> ${visit.id}
           ORDER BY status`,
    );
    expect(left.map((r) => [r['status'], r['total']])).toEqual([
      ['cancelled', '0.00'],
      ['cancelled', '0.00'],
      ['paid', '10.00'],
      ['partially_paid', '10.00'],
    ]);
  });

  it('needs orders.cancel, a reason, and an order. A test in a package is not one', async () => {
    const { lab, desk, visit, technician, ids, get } = await withOrders();
    const finance = await join(lab, 'finance_officer');
    for (const as of [desk, finance]) {
      expect((await cancel(lab, as, ids[0])).statusCode).toBe(403);
    }
    for (const why of ['', '  x  ', 'x'.repeat(201)]) {
      expect((await cancel(lab, technician, ids[0], why)).statusCode).toBe(400);
    }
    for (const id of [randomUUID(), visit.orders[0]?.tests[0]?.id]) {
      expect((await cancel(lab, technician, id)).statusCode).toBe(404);
    }
    expect(await get(visit.id)).toEqual(visit);
  });

  it('is held to it by the database, whatever the API does', async () => {
    const { lab, ids, technician } = await withOrders();
    const as = (query: SQL) =>
      db.withTenant({ tenantId: lab, userId: technician, requestId: 'test-app' }, (tx) =>
        tx.execute(query),
      );
    const gone = sql`cancelled_at = now(), cancelled_by = app.current_user_id(), cancel_reason = 'Synthetic'`; // prettier-ignore
    const refuses = (query: SQL, constraint: string) =>
      expect(as(query), constraint).rejects.toMatchObject({ cause: { constraint } });
    // An order alone, without its invoice.
    await expect(
      as(sql`UPDATE app.orders SET ${gone} WHERE id = ${ids[0] ?? ''}`),
    ).rejects.toThrow();
    expect((await asOwner(lab, sql`SELECT 1 FROM app.orders WHERE cancelled_at IS NOT NULL`))).toEqual([]); // prettier-ignore
    await refuses(sql`UPDATE app.orders SET cancelled_at = now()`, 'orders_cancelled');
    await refuses(sql`UPDATE app.orders SET cancel_reason = NULL`, 'orders_step');
    await refuses(sql`UPDATE app.invoices SET total = 1`, 'invoices_total_of_lines');
    await refuses(sql`UPDATE app.invoices SET status = 'paid'`, 'invoices_step');
    await refuses(sql`UPDATE app.invoices SET status = 'cancelled'`, 'invoices_cancelled');
    expect((await cancel(lab, technician, ids[0])).statusCode).toBe(204);
    expect((await cancel(lab, technician, ids[1])).statusCode).toBe(204);
    // Never back.
    await refuses(sql`UPDATE app.orders SET cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL`, 'orders_step'); // prettier-ignore
    await refuses(sql`UPDATE app.invoices SET cancel_reason = 'Another'`, 'invoices_step');
  });
});

describe('the photo of a request form (D-105, SEC-B-33)', () => {
  /** A drawn page. Never a real form (D-45). */
  const photo = async (ink = '#101018'): Promise<string> => {
    const mark = sharp({ create: { width: 300, height: 60, channels: 3, background: ink } });
    const page = sharp({ create: { width: 800, height: 600, channels: 3, background: '#ffffff' } });
    const bytes = await page
      .composite([{ input: await mark.png().toBuffer(), left: 40, top: 40 }])
      .withExif({ IFD0: { Copyright: 'synthetic-secret' } })
      .jpeg()
      .toBuffer();
    return bytes.toString('base64');
  };
  const withVisit = async () => {
    const lab = await setUp();
    const visit = await lab.add();
    const url = `/labs/${lab.lab}/visits/${visit.id}/request-form`;
    const put = (image: string, as = lab.desk, to = url) => call(as, 'PUT', to, { image });
    return { ...lab, visit, url, put };
  };

  it('is made new, kept with the visit, and every look is recorded (SEC-B-15)', async () => {
    const { lab, desk, visit, url, put, get } = await withVisit();
    expect(visit.requestForm).toBeNull();
    expect((await call(desk, 'GET', url)).statusCode).toBe(404);
    const sent = await photo();
    expect((await put(sent)).statusCode).toBe(204);
    expect((await get(visit.id)).requestForm).toEqual({
      addedAt: expect.any(String) as string,
      addedBy: 'Test User 1',
    });
    const seen = await call(desk, 'GET', url);
    expect(seen.headers['cache-control']).toContain('no-store');
    const [head = '', body = ''] = seen.json<{ image: string }>().image.split(',');
    expect(head).toBe('data:image/jpeg;base64');
    const kept = Buffer.from(body, 'base64');
    expect(body).not.toBe(sent);
    expect(kept.includes('synthetic-secret')).toBe(false);
    expect((await sharp(kept).metadata()).width).toBe(800);
    const looks = await asOwner(
      lab,
      sql`SELECT entity_type, entity_id, actor_user_id FROM audit.audit_events
           WHERE action = 'read.get_request_form'`,
    );
    expect(looks).toEqual([{ entity_type: 'visit', entity_id: visit.id, actor_user_id: desk }]);
  });

  it('is replaced or taken off, and nothing is deleted', async () => {
    const { lab, desk, visit, url, put, get } = await withVisit();
    await put(await photo());
    const first = (await call(desk, 'GET', url)).body;
    await put(await photo('#a01010'));
    const second = (await call(desk, 'GET', url)).body;
    expect(second).not.toBe(first);
    // Two at once leave one form and no error.
    const both = await Promise.all([put(await photo('#10a010')), put(await photo('#1010a0'))]);
    expect(both.map((r) => r.statusCode)).toEqual([204, 204]);
    expect((await call(desk, 'DELETE', url)).statusCode).toBe(204);
    expect((await call(desk, 'DELETE', url)).statusCode).toBe(204);
    expect((await get(visit.id)).requestForm).toBeNull();
    expect((await call(desk, 'GET', url)).statusCode).toBe(404);
    const [rows] = await asOwner(
      lab,
      sql`SELECT count(*)::int AS n, count(ended_at)::int AS ended,
                 (SELECT count(*)::int FROM app.files WHERE kind = 'request_form') AS files
            FROM app.visit_request_forms`,
    );
    expect(rows).toEqual({ n: 4, ended: 4, files: 4 });
  });

  it('is for who orders or reads results: not Finance, and nobody at another lab', async () => {
    const { lab, desk, visit, url, put } = await withVisit();
    const image = await photo();
    await put(image);
    const finance = await join(lab, 'finance_officer');
    const seen = await call(finance, 'GET', `/labs/${lab}/visits/${visit.id}`);
    expect(seen.json<Visit>().requestForm).not.toBeNull();
    expect((await call(finance, 'GET', url)).statusCode).toBe(404);
    const auditor = await join(lab, 'auditor');
    expect((await call(auditor, 'GET', url)).statusCode).toBe(200);
    for (const as of [finance, auditor]) {
      expect((await put(image, as)).statusCode).toBe(403);
      expect((await call(as, 'DELETE', url)).statusCode).toBe(403);
    }
    // The visit of one lab, asked for through another.
    const other = await setUp();
    const across = `/labs/${other.lab}/visits/${visit.id}/request-form`;
    expect((await call(other.desk, 'GET', across)).statusCode).toBe(404);
    expect((await put(image, other.desk, across)).statusCode).toBe(404);
    expect((await call(other.desk, 'DELETE', across)).statusCode).toBe(404);
    expect((await call(other.desk, 'GET', url)).statusCode).toBe(404);
    // And never as a file with a link.
    const [file] = await asOwner(lab, sql`SELECT id FROM app.files WHERE kind = 'request_form'`);
    const link = await call(desk, 'GET', `/labs/${lab}/files/${String(file?.['id'])}/download`);
    expect(link.statusCode).toBe(404);
  });

  it('takes a photo only, and so many a day', async () => {
    const { lab, desk, url, put } = await withVisit();
    const pdf = Buffer.from('%PDF-1.7 synthetic').toString('base64');
    expect(pointers(await put(pdf))).toEqual([['/body/image', 'not_an_image']]);
    const empty = sharp({ create: { width: 800, height: 600, channels: 3, background: '#fff' } });
    const blank = (await empty.jpeg().toBuffer()).toString('base64');
    expect(pointers(await put(blank))).toEqual([['/body/image', 'blank']]);
    expect((await call(desk, 'GET', url)).statusCode).toBe(404);
    await asOwner(
      lab,
      sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256, uploaded_by)
          SELECT ${lab}, 'request_form',
                 'tenants/' || ${lab}::text || '/request_form/2026/12/' || gen_random_uuid() || '.jpg',
                 'image/jpeg', 1, repeat('0', 64), ${desk}
            FROM generate_series(1, ${REQUEST_FORMS_PER_DAY}::int)`,
    );
    const r = await put(await photo());
    expect([r.statusCode, code(r)]).toEqual([429, 'RATE_LIMITED']);
  });

  it('ends once, and the API can neither move nor delete a row', async () => {
    const { lab, put } = await withVisit();
    await put(await photo());
    const as = (query: SQL) =>
      db.withTenant({ tenantId: lab, userId: randomUUID(), requestId: 'test-app' }, (tx) =>
        tx.execute(query),
      );
    await expect(as(sql`DELETE FROM app.visit_request_forms`)).rejects.toMatchObject({ cause: { code: '42501' } }); // prettier-ignore
    for (const query of [
      sql`UPDATE app.visit_request_forms SET added_by = gen_random_uuid(), ended_at = now()`,
      sql`UPDATE app.visit_request_forms SET created_at = now()`,
    ]) {
      await expect(as(query)).rejects.toMatchObject({ cause: { code: '42501' } }); // prettier-ignore
    }
  });

  describe('erasing one of another patient (D-116, SEC-C-78)', () => {
    const REASON = { reason: 'Belongs to another patient' };
    const withForm = async () => {
      const at = await withVisit();
      const admin = await join(at.lab, 'lab_admin');
      expect((await at.put(await photo())).statusCode).toBe(204);
      const list = async () =>
        (await call(admin, 'GET', `${at.url}s`)).json<{ data: { id: string; removedAt: string | null; erased: { by: string; reason: string } | null }[] }>().data; // prettier-ignore
      const erase = (id: string, as = admin, lab = at.lab, body: object = REASON) =>
        call(as, 'POST', `/labs/${lab}/request-forms/${id}/erase`, body);
      const [form] = await list();
      return { ...at, admin, list, erase, form: String(form?.id) };
    };
    it('takes it off at once, keeps who and why, and lists the picture for the job', async () => {
      const { lab, desk, admin, visit, url, get, list, erase, form } = await withForm();
      expect((await erase(form)).statusCode).toBe(204);
      expect((await get(visit.id)).requestForm).toBeNull();
      expect((await call(desk, 'GET', url)).statusCode).toBe(404);
      const [gone] = await list();
      expect(gone).toMatchObject({ id: form, erased: REASON });
      expect(gone?.erased?.by).toEqual(expect.any(String));
      // Again, after a lost answer: the first reason stays.
      expect((await erase(form, admin, lab, { reason: 'Another reason' })).statusCode).toBe(204);
      expect((await list())[0]?.erased?.reason).toBe(REASON.reason);
      // The picture itself waits for the worker's job (apps/worker/test/db/erase.test.ts).
      const [row] = await asOwner(lab, sql`SELECT erased_by, picture_deleted_at FROM app.visit_request_forms`); // prettier-ignore
      expect(row).toEqual({ erased_by: admin, picture_deleted_at: null });
      const events = await asOwner(
        lab,
        sql`SELECT actor_user_id, changes::text AS changes FROM audit.audit_events
             WHERE entity_type = 'visit_request_forms' AND action LIKE '%update%' ORDER BY seq`,
      );
      expect(events.map((e) => e['actor_user_id'])).toEqual([admin]);
      expect(String(events[0]?.['changes'])).toContain('erase_reason');
      expect(JSON.stringify(events)).not.toMatch(/base64|storage_key|sha256/);
    });

    it('also erases one that was only taken off, and leaves the next one alone', async () => {
      const { visit, desk, url, put, get, list, erase, form } = await withForm();
      await call(desk, 'DELETE', url);
      await put(await photo('#a01010'));
      const before = (await list()).find((f) => f.id === form)?.removedAt;
      expect((await erase(form)).statusCode).toBe(204);
      const forms = await list();
      expect(forms.map((f) => f.erased !== null)).toEqual([false, true]);
      expect(forms[1]?.removedAt).toBe(before);
      expect((await get(visit.id)).requestForm).not.toBeNull();
      expect((await call(desk, 'GET', url)).statusCode).toBe(200);
    });

    it('is for a Lab Admin of this lab, with a fresh code and a reason', async () => {
      const { lab, admin, url, list, erase, form } = await withForm();
      for (const role of [
        'lab_manager',
        'pathologist',
        'lab_technician',
        'receptionist',
        'finance_officer',
        'auditor',
      ] as const) {
        const as = await join(lab, role);
        expect((await erase(form, as)).statusCode, role).toBe(403);
        expect((await call(as, 'GET', `${url}s`)).statusCode, role).toBe(403);
      }
      const stale = await send(app, {
        method: 'POST',
        url: `/api/v1/labs/${lab}/request-forms/${form}/erase`,
        user: admin,
        payload: REASON,
        headers: { [MFA_AGE_HEADER]: '3600' },
      });
      expect(code(stale)).toBe('MFA_REQUIRED');
      expect(pointers(await erase(form, admin, lab, { reason: 'x' }))[0]?.[0]).toBe('/body/reason');
      const other = await setUp();
      const boss = await join(other.lab, 'lab_admin');
      expect((await erase(form, boss, other.lab)).statusCode).toBe(404);
      expect((await list())[0]?.erased).toBeNull();
    });

    it('holds in the database: once, and the API can not say the picture is gone', async () => {
      const { lab, admin, visit, erase, form } = await withForm();
      const as = (query: SQL) =>
        db.withTenant({ tenantId: lab, userId: admin, requestId: 'test-app' }, (tx) =>
          tx.execute(query),
        );
      const refused = { cause: { constraint: 'visit_request_forms_step' } };
      const set = (what: SQL) => sql`UPDATE app.visit_request_forms SET ${what} WHERE id = ${form}`;
      const whole = sql`ended_at = now(), erased_at = now(), erased_by = gen_random_uuid(), erase_reason = 'Synthetic'`;
      expect((await erase(form)).statusCode).toBe(204);
      for (const what of [
        whole,
        sql`erase_reason = 'Another'`,
        sql`erased_at = NULL, erased_by = NULL, erase_reason = NULL`,
        sql`picture_deleted_at = now()`,
        sql`ended_at = NULL`,
      ]) {
        await expect(as(set(what))).rejects.toMatchObject(refused);
      }
      // Only a request form can be one (security/44), and each on one visit.
      const [logo] = await asOwner(
        lab,
        sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256)
            VALUES (${lab}, 'logo', 'tenants/' || ${lab}::text || '/logo/2030/01/' || gen_random_uuid() || '.png',
              'image/png', 1, repeat('0', 64)) RETURNING id`,
      );
      const add = (file: SQL) =>
        as(sql`INSERT INTO app.visit_request_forms (tenant_id, visit_id, file_id, added_by, ended_at)
               VALUES (${lab}, ${visit.id}, ${file}, ${admin}, now())`);
      await expect(add(sql`${logo?.['id']}`)).rejects.toMatchObject({ cause: { constraint: 'visit_request_forms_kind' } }); // prettier-ignore
      await expect(add(sql`(SELECT file_id FROM app.visit_request_forms WHERE id = ${form})`)).rejects.toMatchObject({ cause: { constraint: 'visit_request_forms_file_once' } }); // prettier-ignore
    });
  });
});

describe('the rules in the database', () => {
  const app_ = (lab: string, query: SQL) =>
    db.withTenant({ tenantId: lab, userId: randomUUID(), requestId: 'test-app' }, (tx) =>
      tx.execute(query),
    );

  it('lets the API change or delete none of it', async () => {
    const { lab, add } = await setUp();
    await add();
    for (const table of ['visits', 'orders', 'order_tests', 'invoices', 'invoice_lines']) {
      const name = sql.identifier(table);
      for (const query of [sql`UPDATE app.${name} SET id = id`, sql`DELETE FROM app.${name}`]) {
        await expect(app_(lab, query), table).rejects.toMatchObject({ cause: { code: '42501' } });
      }
    }
  });

  it.each([
    ['visits_patient_active', { off: true }],
    ['visits_provider_active', { payment_mode: 'credit', bill: 'inactive' }],
    ['visits_payment', { payment_mode: 'credit' }],
    ['visits_payment', { bill: 'active' }],
    ['visits_withhold', { payment_mode: 'credit', bill: 'active', withhold: true }],
    ['visits_requested_by', { facility: 'Test Clinic' }],
    ['visits_collected', { collected: '2099-01-01' }],
  ])('refuses a visit that breaks %s', async (constraint, given) => {
    const { lab, patientId, addProvider } = await setUp();
    const v = { off: false, payment_mode: 'cash', bill: '', withhold: false, facility: null, collected: '2026-01-02', ...given }; // prettier-ignore
    const bill = v.bill === '' ? null : await addProvider('Test Provider 1', v.bill === 'active');
    if (v.off) {
      await asOwner(
        lab,
        sql`UPDATE app.patients SET deactivated_at = now(), deactivated_by = registered_by,
              deactivation_reason = 'mistake'`,
      );
    }
    const add = app_(
      lab,
      sql`INSERT INTO app.visits (tenant_id, visit_number, patient_id, opened_by, collected_at,
            payment_mode, bill_to_provider_id, withhold_from_provider, facility)
          VALUES (${lab}, 'TST-1', ${patientId}, ${randomUUID()}, ${v.collected}, ${v.payment_mode},
            ${bill}, ${v.withhold}, ${v.facility})`,
    );
    await expect(add).rejects.toMatchObject({ cause: { constraint } });
  });
});
