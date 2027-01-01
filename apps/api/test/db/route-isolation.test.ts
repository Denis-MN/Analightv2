// Another lab's record under your own lab, for every route that takes a record id
// (doc 10 check 4, Phase 0 exit criterion 1, REQ-TEN-01, TEN-02). guards.test.ts
// covers the other half: another lab's id in the address.
//
// The list comes from the route table. A new route with a record id fails here
// until it has an entry below. The caller has every role in BOTH labs, so only the
// lab in the address can stop them, not a missing permission.
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import { API_ROUTES, HEADERS, type RoleKey, type RouteContract } from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { storeFile } from '../../src/files/files.js';
import {
  headerSessions,
  MemoryStorage,
  MFA_AGE_HEADER,
  send,
  testIdentity,
  WEB_ORIGIN,
  testPictures,
} from '../helpers.js';

let db: Database;
let ownerDb: Database;
let app: FastifyInstance;
const storage = new MemoryStorage();
const caller = randomUUID();
let labA = '';
let labB = '';

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

const asOwner = (lab: string, query: SQL) => asMember(lab, randomUUID(), query);
/** The steps of a result are for members with the role (SEC-C-79). */
async function asMember(
  lab: string,
  userId: string,
  query: SQL,
): Promise<Record<string, unknown>[]> {
  const ctx = { tenantId: lab, userId, requestId: 'test-setup' };
  const result = (await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as {
    rows: Record<string, unknown>[];
  };
  return result.rows;
}

async function newPerson(id: string = randomUUID()): Promise<string> {
  await asOwner(
    randomUUID(),
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${`person-${id.slice(0, 8)}@example.test`}, 'Synthetic Person', now())`,
  );
  return id;
}

async function addMember(lab: string, user: string, roles: readonly RoleKey[]): Promise<string> {
  const [m] = await asOwner(
    lab,
    sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${user}) RETURNING id`,
  );
  const id = String(m?.['id']);
  for (const role of roles) {
    await asOwner(
      lab,
      sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
          VALUES (${lab}, ${id}, ${role}::app.role_key)`,
    );
  }
  return id;
}

async function newLab(): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Synthetic Lab', 'active'::app.tenant_status)`,
  );
  await addMember(id, caller, ['lab_admin', 'lab_technician', 'lab_manager']);
  return id;
}

const ask = (method: RouteContract['method'], path: string, body?: object, idempotent = false) =>
  send(app, {
    method,
    url: `/api/v1${path}`,
    user: caller,
    ...(body ? { payload: body } : {}),
    headers: {
      [MFA_AGE_HEADER]: '0',
      ...(idempotent ? { [HEADERS.idempotencyKey]: `test-key-${randomUUID()}` } : {}),
    },
  });

async function addPatient(lab: string): Promise<string> {
  await asOwner(
    lab,
    sql`INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
          provider_line, how_long, your_rights, updated_by, published_at, published_by)
        VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about results', 'x', 'x', ${caller},
          now(), ${caller})
        ON CONFLICT DO NOTHING`,
  );
  const [p] = await asOwner(
    lab,
    sql`INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date, birth_estimated,
          sex, phone, residence, privacy_notice_id, registered_by)
        SELECT ${lab}, ${`TST-${randomUUID().slice(0, 8)}`}, 'Test Patient', '1990-01-01', false,
               'other', '+254700000000', 'Test Town', n.id, ${caller}
          FROM app.privacy_notices n
        RETURNING id`,
  );
  return String(p?.['id']);
}

const TEST = {
  name: 'Synthetic test',
  kind: 'number',
  subcategoryId: null,
  unit: null,
  specimen: null,
  explanation: null,
  turnaroundHours: null,
  price: null,
  ranges: [],
  tests: [],
};
const PROVIDER = {
  kind: 'clinic',
  contactName: null,
  contactPhone: null,
  billingEmail: null,
  address: null,
  termsDays: 30,
};
const BOOKED = { date: '2099-01-31', time: '09:30', tests: [], notes: null };
async function addCategory(lab: string): Promise<string> {
  const r = await ask('POST', `/labs/${lab}/catalog/categories`, {
    name: `Synthetic ${randomUUID()}`,
  });
  expect(r.statusCode, r.body).toBe(201);
  return r.json<{ id: string }>().id;
}

async function addVisit(lab: string): Promise<string> {
  const test = await ask('POST', `/labs/${lab}/catalog/items`, {
    ...TEST,
    code: randomUUID().slice(0, 8),
    categoryId: await addCategory(lab),
    price: '100',
  });
  expect(test.statusCode, test.body).toBe(201);
  const { id: itemId } = test.json<{ id: string }>();
  const body = {
    patientId: await addPatient(lab),
    bookingId: null,
    requester: { kind: 'self' },
    collected: { date: '2026-01-02', time: '08:00' },
    payment: { mode: 'cash' },
    items: [{ itemId, specimens: [{ testId: itemId, specimen: 'Serum' }] }],
    expectedTotal: '100.00',
  };
  const r = await ask('POST', `/labs/${lab}/visits`, body, true);
  expect(r.statusCode, r.body).toBe(201);
  return r.json<{ id: string }>().id;
}

/** Its own Doctor says yes to being the designated one, so a result can be released. */
async function optInDoctor(lab: string): Promise<string> {
  const user = await newPerson();
  const member = await addMember(lab, user, ['pathologist']);
  const as = (query: SQL) =>
    ownerDb.withTenant({ tenantId: lab, userId: user, requestId: 'test-setup' }, (tx) =>
      tx.execute(query),
    );
  await as(sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256, uploaded_by)
               VALUES (${lab}, 'signature', ${`tenants/${lab}/signature/2026/12/${randomUUID()}.png`},
                       'image/png', 1, ${'0'.repeat(64)}, ${user})`);
  await as(sql`UPDATE app.memberships SET title = 'x', registration_number = 'TST-0001',
                      signature_file_id = (SELECT f.id FROM app.files f WHERE f.uploaded_by = ${user})
                WHERE id = ${member}`);
  // The mode off first: whoever is there may still be in use.
  await as(sql`UPDATE app.lab_approval_settings SET approval_mode = 'single'`);
  await as(sql`UPDATE app.designated_doctors SET ended_at = now() WHERE ended_at IS NULL`);
  await as(
    sql`INSERT INTO app.designated_doctors (tenant_id, membership_id) VALUES (${lab}, ${member})`,
  );
  await as(sql`UPDATE app.designated_doctors SET opted_in_at = now() WHERE ended_at IS NULL`);
  return user;
}

const PAID = {
  amount: '10',
  method: 'cash',
  reference: null,
  // Yesterday in UTC, so never later than today in the lab.
  paidOn: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
};

/** The test that the patient of getTrend has a result for. */
let released = '';
/** Makes a real record of the lab for each kind of id a path can hold. */
const RECORDS: Readonly<Record<string, (lab: string, route: string) => Promise<string>>> = {
  membershipId: async (lab, route) => {
    const id = await addMember(lab, await newPerson(), ['receptionist']);
    if (route === 'reactivateMember') {
      const r = await ask('POST', `/labs/${lab}/members/${id}/suspend`, {});
      expect(r.statusCode).toBe(200);
    }
    return id;
  },
  invitationId: async (lab) => {
    const invitations = [
      { email: `invited-${randomUUID()}@example.test`, roles: ['receptionist'] },
    ];
    const r = await ask('POST', `/labs/${lab}/invitations`, { invitations }, true);
    expect(r.statusCode).toBe(201);
    return r.json<{ data: { id: string }[] }>().data[0]?.id ?? '';
  },
  patientId: async (lab, route) => {
    if (route === 'getTrend' || route === 'exportTrend') {
      // A test with a released result, and whose it is.
      const test = await RECORDS['orderTestId']?.(lab, 'amendResult');
      const [found] = await asOwner(
        lab,
        sql`SELECT v.patient_id, t.catalog_item_id FROM app.order_tests t
              JOIN app.orders o ON o.id = t.order_id JOIN app.visits v ON v.id = o.visit_id
             WHERE t.id = ${test}`,
      );
      released = String(found?.['catalog_item_id']);
      return String(found?.['patient_id']);
    }
    const patient = await addPatient(lab);
    if (route === 'reactivatePatient') {
      const r = await ask('POST', `/labs/${lab}/patients/${patient}/deactivate`, {
        reason: 'mistake',
      });
      expect(r.statusCode).toBe(200);
    }
    return patient;
  },
  /** Of the patient above. */
  testId: () => Promise.resolve(released),
  providerId: async (lab) => {
    const body = { ...PROVIDER, name: `Test Provider ${randomUUID()}` };
    const r = await ask('POST', `/labs/${lab}/providers`, body);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  },
  itemId: async (lab, route) => {
    const body = { ...TEST, code: randomUUID().slice(0, 8), categoryId: await addCategory(lab) };
    const r = await ask('POST', `/labs/${lab}/catalog/items`, body);
    expect(r.statusCode, r.body).toBe(201);
    const { id } = r.json<{ id: string }>();
    if (route === 'updateCatalogItem') BODIES[route] = { ...body, version: 1 };
    if (route === 'reactivateCatalogItem') {
      const off = await ask('POST', `/labs/${lab}/catalog/items/${id}/deactivate`, {});
      expect(off.statusCode).toBe(200);
    }
    return id;
  },
  bookingId: async (lab) => {
    const body = { ...BOOKED, patientId: await addPatient(lab) };
    const r = await ask('POST', `/labs/${lab}/bookings`, body, true);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  },
  orderId: async (lab) => {
    const visit = await addVisit(lab);
    const [order] = await asOwner(lab, sql`SELECT id FROM app.orders WHERE visit_id = ${visit}`);
    return String(order?.['id']);
  },
  invoiceId: async (lab, route) => {
    const visit = await addVisit(lab);
    if (route === 'changePayer') {
      // A provider of the other lab, so the 404 is about the invoice. Its own lab can use it.
      const providerId = await RECORDS['providerId']?.(lab, route);
      BODIES[route] = {
        payment: { mode: 'credit', providerId, memberNumber: null, keepFromRequester: false },
        reason: 'Synthetic',
      };
    }
    const [invoice] = await asOwner(
      lab,
      sql`SELECT id FROM app.invoices WHERE visit_id = ${visit}`,
    );
    return String(invoice?.['id']);
  },
  providerInvoiceId: async (lab, route) => {
    const invoiceId = await RECORDS['invoiceId']?.(lab, route);
    const providerId = await RECORDS['providerId']?.(lab, route);
    const moved = await ask('PUT', `/labs/${lab}/invoices/${String(invoiceId)}/payer`, {
      payment: { mode: 'credit', providerId, memberNumber: null, keepFromRequester: false },
      reason: 'Synthetic',
    });
    expect(moved.statusCode, moved.body).toBe(204);
    const [invoice] = await asOwner(
      lab,
      sql`SELECT total::text FROM app.invoices WHERE id = ${invoiceId}`,
    );
    const body = { providerId, invoiceIds: [invoiceId], expectedTotal: invoice?.['total'] };
    const r = await ask('POST', `/labs/${lab}/provider-invoices`, body, true);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  },
  // Of the invoice made just before it, which is the lab's newest.
  lineId: async (lab) => {
    const [newest] = await asOwner(
      lab,
      sql`SELECT id FROM app.invoice_lines ORDER BY created_at DESC LIMIT 1`,
    );
    return String(newest?.['id']);
  },
  paymentId: async (lab, route) => {
    if (route === 'changePaymentSplit') {
      const on = (await RECORDS['providerInvoiceId']?.(lab, route)) ?? '';
      const r = await ask('POST', `/labs/${lab}/provider-invoices/${on}/payments`, { ...PAID, method: 'cheque', reference: 'TST-1', split: null }, true); // prettier-ignore
      expect(r.statusCode, r.body).toBe(201);
      const { id } = r.json<{ id: string }>();
      const [part] = await asOwner(
        lab,
        sql`SELECT invoice_id AS id FROM app.payment_splits WHERE payment_id = ${id}`,
      );
      BODIES[route] = {
        split: [{ invoiceId: part?.['id'], amount: PAID.amount }],
        reason: 'Synthetic reason',
      };
      return id;
    }
    const invoice = (await RECORDS['invoiceId']?.(lab, 'voidPayment')) ?? '';
    const paid = await ask('POST', `/labs/${lab}/invoices/${invoice}/payments`, PAID, true);
    expect(paid.statusCode, paid.body).toBe(201);
    return paid.json<{ id: string }>().id;
  },
  orderTestId: async (lab, route) => {
    const visit = await addVisit(lab);
    const [test] = await asOwner(
      lab,
      sql`SELECT t.id FROM app.order_tests t JOIN app.orders o ON o.id = t.order_id
           WHERE o.visit_id = ${visit}`,
    );
    const id = String(test?.['id']);
    if (route === 'amendResult' || route === 'withdrawAmendment') {
      // Released by the lab's own Doctor, and for the second one amended since.
      const doctor = await optInDoctor(lab);
      const enter = (version: number, reason: string | null) =>
        asMember(
          lab,
          doctor,
          sql`INSERT INTO app.result_versions
                (tenant_id, order_test_id, version_no, kind, result_value, numeric_value,
                 amendment_reason)
              VALUES (${lab}, ${id}, ${version}, 'number', ${String(version)}, ${version}, ${reason})
              RETURNING id`,
        );
      await asOwner(lab, sql`UPDATE app.lab_approval_settings SET approval_mode = 'single'`);
      const [first] = await enter(1, null);
      await ownerDb.withTenant({ tenantId: lab, userId: doctor, requestId: 'test-setup' }, (tx) =>
        tx.execute(sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step)
                       VALUES (${lab}, ${first?.['id']}, 'approve')`),
      );
      if (route === 'withdrawAmendment') await enter(2, 'Synthetic');
    }
    return id;
  },
  reportVersionId: async (lab) => {
    // A released result, and the report of its visit.
    const test = await RECORDS['orderTestId']?.(lab, 'amendResult');
    const id = randomUUID();
    await asOwner(
      lab,
      sql`WITH report AS (
            INSERT INTO app.reports (tenant_id, visit_id, report_number)
              SELECT ${lab}, o.visit_id, ${`RPT-${id}`} FROM app.order_tests t
                JOIN app.orders o ON o.id = t.order_id WHERE t.id = ${test}
              RETURNING id)
          SELECT 1 FROM report`,
    );
    const ctx = { tenantId: lab, userId: caller, requestId: 'test-setup' };
    await ownerDb.withTenant(ctx, (tx) =>
      tx.execute(sql`INSERT INTO app.report_versions (id, tenant_id, report_id, version_no, interim,
                            amended, snapshot, check_hash, issued_by)
                     SELECT ${id}, ${lab}, r.id, 1, false, false, '{}',
                            ${randomBytes(32).toString('hex')}, ${caller}
                       FROM app.reports r WHERE r.report_number = ${`RPT-${id}`}`),
    );
    return id;
  },
  visitId: async (lab, route) => {
    const visit = await addVisit(lab);
    if (route.endsWith('RequestForm')) {
      const ink = sharp({ create: { width: 90, height: 30, channels: 3, background: '#111111' } });
      const page = sharp({ create: { width: 600, height: 400, channels: 3, background: '#fff' } })
        .composite([{ input: await ink.png().toBuffer(), left: 40, top: 40 }])
        .jpeg();
      const body = { image: (await page.toBuffer()).toString('base64') };
      BODIES['setRequestForm'] = body;
      const r = await ask('PUT', `/labs/${lab}/visits/${visit}/request-form`, body);
      expect(r.statusCode, r.body).toBe(204);
    }
    if (['approveResults', 'returnResults', 'releaseResults'].includes(route)) {
      const mode = route === 'releaseResults' ? 'none' : 'two_step';
      if (mode === 'none') await optInDoctor(lab);
      // Entered by someone else, in Two-step, so this caller can check it.
      await asOwner(
        lab,
        sql`INSERT INTO app.lab_approval_settings (tenant_id, approval_mode, updated_by)
            VALUES (${lab}, ${mode}, ${caller})
            ON CONFLICT (tenant_id) DO UPDATE SET approval_mode = excluded.approval_mode`,
      );
      const technician = await newPerson();
      await addMember(lab, technician, ['lab_technician']);
      const [test] = await asMember(
        lab,
        technician,
        sql`INSERT INTO app.result_versions
              (tenant_id, order_test_id, version_no, kind, result_value, numeric_value)
            SELECT ${lab}, t.id, 1, 'number', '5', 5
              FROM app.order_tests t JOIN app.orders o ON o.id = t.order_id
             WHERE o.visit_id = ${visit} RETURNING order_test_id AS id`,
      );
      const tests = [{ id: String(test?.['id']), version: 1 }];
      BODIES['approveResults'] = { step: 'check', tests };
      BODIES['releaseResults'] = { tests };
      BODIES['returnResults'] = { comment: 'Synthetic comment', tests };
    }
    return visit;
  },
  formId: async (lab) => {
    // The route's name puts a photo on the visit.
    const visit = await RECORDS['visitId']?.(lab, 'eraseRequestForm');
    const [form] = await asOwner(
      lab,
      sql`SELECT id FROM app.visit_request_forms WHERE visit_id = ${visit}`,
    );
    return String(form?.['id']);
  },
  categoryId: (lab) => addCategory(lab),
  subcategoryId: async (lab) => {
    const category = await addCategory(lab);
    const url = `/labs/${lab}/catalog/categories/${category}/subcategories`;
    const r = await ask('POST', url, { name: `Synthetic ${randomUUID()}` });
    return r.json<{ id: string }>().id;
  },
  fileId: async (lab) => {
    const ctx = { tenantId: lab, userId: caller, requestId: 'test-store' };
    const bytes = new TextEncoder().encode('%PDF-1.7 synthetic');
    const file = await db.withTenant(ctx, (tx) =>
      storeFile(tx, storage, { tenantId: lab, kind: 'report_pdf', bytes }),
    );
    return file.id;
  },
};

/** The query of a route that can't do without one. */
const QUERIES: Readonly<Record<string, string>> = {
  getProviderActivity: '?from=2030-01-01&to=2030-01-31',
  listProviderPatients: '?from=2030-01-01&to=2030-01-31',
};
/** A body the route accepts, so a 404 is about the record and nothing else. */
const BODIES: Record<string, object> = {
  exportTrend: { format: 'png', from: null },
  updateMember: { version: 1, title: 'Synthetic title' },
  setMemberRoles: { roles: ['lab_technician'] },
  suspendMember: {},
  removeMember: {},
  updatePatient: { version: 1, residence: 'Another Town' },
  deactivatePatient: { reason: 'mistake' },
  reactivatePatient: {},
  updateProvider: { version: 1, termsDays: 60, billingEmail: 'billing@example.test' },
  updateBooking: { ...BOOKED, version: 1, notes: 'Synthetic note' },
  arriveBooking: {},
  cancelBooking: { reason: 'Synthetic reason' },
  cancelOrder: { reason: 'Synthetic reason' },
  setLinePrice: { price: '50', reason: 'Synthetic reason' },
  downloadInvoice: { use: 'print' },
  downloadProviderInvoice: { use: 'print' },
  setDiscount: { discount: { kind: 'percent', value: '5', label: 'Synthetic' } },
  recordPayment: PAID,
  voidPayment: { reason: 'Synthetic reason' },
  cancelInvoice: { reason: 'Synthetic reason' },
  recordProviderPayment: { amount: '1', method: 'cheque', reference: 'TST-1', paidOn: PAID.paidOn, split: null }, // prettier-ignore
  changePaymentSplit: {},
  cancelProviderInvoice: { reason: 'Synthetic reason' },
  eraseRequestForm: { reason: 'Synthetic reason' },
  setResult: { version: 0, value: '5', note: null, confirmed: false },
  amendResult: { version: 1, value: '6', note: null, reason: 'Synthetic', confirmed: false },
  withdrawAmendment: { version: 2 },
  setCatalogPrice: { version: 1, price: '1' },
  deactivateCatalogItem: {},
  reactivateCatalogItem: {},
  renameCategory: { name: 'Synthetic new name' },
  createSubcategory: { name: 'Synthetic subcategory' },
  renameSubcategory: { name: 'Synthetic new name' },
  // Filled in with the test's own category when the test is made.
  updateCatalogItem: {},
  // Filled in with the visit's own test when it gets a result.
  approveResults: {},
  returnResults: {},
  releaseResults: {},
  // Filled in with a drawn page when the visit is made.
  setRequestForm: {},
};

const recordParams = (route: RouteContract): string[] =>
  [...route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1] ?? '').filter((p) => p !== 'labId');

const ROUTES = API_ROUTES.filter((r) => r.access.kind === 'lab' && recordParams(r).length > 0);

/** Everything a route could change in a lab, audit events included. */
async function everythingIn(lab: string): Promise<unknown> {
  const all: Record<string, unknown> = {};
  for (const table of [
    'app.memberships',
    'app.membership_roles',
    'app.membership_permission_grants',
    'app.invitations',
    'app.files',
    'app.outbox',
    'app.lab_security_settings',
    'app.lab_payment_settings',
    'app.lab_branding_settings',
    'app.lab_numbering_settings',
    'app.lab_role_settings',
    'app.lab_approval_settings',
    'app.designated_doctors',
    'app.tenant_counters',
    'app.privacy_notices',
    'app.providers',
    'app.patients',
    'app.test_categories',
    'app.test_subcategories',
    'app.catalog_items',
    'app.panel_components',
    'app.reference_ranges',
    'app.catalog_prices',
    'app.catalog_imports',
    'app.bookings',
    'app.booking_items',
    'app.visits',
    'app.orders',
    'app.order_tests',
    'app.invoices',
    'app.invoice_lines',
    'app.invoice_adjustments',
    'app.payments',
    'app.invoice_documents',
    'app.visit_payer_changes',
    'app.daily_money_emails',
    'app.notification_reads',
    'app.provider_invoices',
    'app.provider_invoice_items',
    'app.payment_splits',
    'app.provider_invoice_links',
    'app.visit_request_forms',
    'app.result_versions',
    'app.result_approvals',
    'app.result_returns',
    'app.result_withdrawals',
    'app.reports',
    'app.report_versions',
    'audit.audit_events',
  ]) {
    const [name, relation] = table.split('.') as [string, string];
    all[table] = await asOwner(
      lab,
      sql`SELECT to_jsonb(t) AS row FROM ${sql.identifier(name)}.${sql.identifier(relation)} t
           WHERE tenant_id = ${lab} ORDER BY to_jsonb(t)::text`,
    );
  }
  return all;
}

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
  await newPerson(caller);
  labA = await newLab();
  labB = await newLab();
});

afterAll(async () => {
  await app.close();
  await db.close();
  await ownerDb.close();
});

describe("another lab's record under your own lab", () => {
  it('finds the routes in the route table', () => {
    expect(ROUTES.map((r) => r.id)).toEqual(
      expect.arrayContaining(['setMemberRoles', 'resendInvitation', 'downloadFile']),
    );
  });

  it.each(ROUTES.map((route) => [route.id, route] as const))(
    '%s answers 404 and changes nothing',
    async (id, route) => {
      const ids = new Map<string, string>();
      for (const param of recordParams(route)) {
        const make = RECORDS[param];
        if (!make) throw new Error(`${id}: add a record for :${param} to RECORDS`);
        ids.set(param, await make(labB, id));
      }
      const body = BODIES[id];
      if (route.body && !body) throw new Error(`${id}: add a body to BODIES`);
      const under = (lab: string) =>
        ask(
          route.method,
          route.path.replace(/:([A-Za-z]+)/g, (_, p: string) =>
            p === 'labId' ? lab : (ids.get(p) ?? ''),
          ) + (QUERIES[id] ?? ''),
          body,
          route.idempotent === true,
        );

      const before = await everythingIn(labB);
      const crossed = await under(labA);
      expect(crossed.statusCode, crossed.body).toBe(404);
      for (const value of ids.values()) expect(crossed.body).not.toContain(value);
      expect(await everythingIn(labB)).toEqual(before);

      // The same call works in the record's own lab, so the 404 was about the lab.
      const own = await under(labB);
      expect(own.statusCode, own.body).toBeLessThan(300);
    },
  );
});
