// Who never sees a result (doc 04 §4.3, security/17 §1, REQ-ACC-23, D-80, D-84, D-85).
//
// For each role without results.read, alone, together, and with every extra
// permission it can be given: call every route it can reach, in a lab that has
// results, and fail if a result shows up in an answer.
//
// The routes come from the route table and the result tables from the database.
// A new one of either fails here until it has an entry below, so the test grows
// with the product.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADDON_PERMISSIONS,
  API_ROUTES,
  HEADERS,
  permissionsOf,
  refusedAddon,
  RESULT_FIELD,
  type RoleKey,
  type RouteContract,
} from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { storeFile } from '../../src/files/files.js';
import {
  headerSessions,
  MemoryStorage,
  MFA_AGE_HEADER,
  send,
  testIdentity,
  testPictures,
  WEB_ORIGIN,
} from '../helpers.js';

/** Stands for a result value. Put it in every result field that is seeded. */
const RESULT = 'synthetic-result-value';

/** One seeder for each table that holds results, by table name. */
const RESULT_TABLES: Readonly<Record<string, (lab: string) => Promise<void>>> = {
  // On another test of the visit these roles open, as words, so it can be found.
  result_versions: async (id) => {
    // In Two-step, so the next two tables can have a row about it.
    await asOwner(
      sql`INSERT INTO app.lab_approval_settings (tenant_id, approval_mode, updated_by)
          VALUES (${id}, 'two_step', ${id})`,
    );
    await asOwner(
      sql`WITH item AS (
            INSERT INTO app.catalog_items (tenant_id, code, name, kind, category_id, created_by)
            SELECT ${id}, 'TST-2', 'Synthetic words', 'text', c.id, ${id}
              FROM app.test_categories c
            RETURNING id),
          test AS (
            INSERT INTO app.order_tests
                  (tenant_id, order_id, catalog_item_id, snapshot, specimen, sort_order)
            SELECT ${id}, o.id, item.id,
                   '{"code": "TST-2", "name": "Synthetic words", "kind": "text", "ranges": []}',
                   'Serum', 2
              FROM app.orders o, item WHERE o.visit_id = ${visitId}
            RETURNING id)
          SELECT id FROM test`,
    );
    await asRole(
      'lab_technician',
      sql`INSERT INTO app.result_versions
            (tenant_id, order_test_id, version_no, kind, result_value, note, entered_by)
          SELECT ${id}, t.id, 1, 'text', ${RESULT}, ${RESULT}, ${id}
            FROM app.order_tests t WHERE t.snapshot->>'kind' = 'text'`,
    );
  },
  result_approvals: async (id) => {
    const userId = await join(['lab_manager'], []);
    await asOwner(
      sql`UPDATE app.memberships SET display_name = ${RESULT} WHERE user_id = ${userId}`,
    );
    await ownerDb.withTenant({ tenantId: id, userId, requestId: 'test-setup' }, (tx) =>
      tx.execute(
        sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step)
            SELECT ${id}, r.id, 'check' FROM app.result_versions r`,
      ),
    );
  },
  result_returns: async (id) => {
    // It is checked by now, so it waits for a Doctor.
    await asRole(
      'pathologist',
      sql`INSERT INTO app.result_returns (tenant_id, result_version_id, comment)
          SELECT ${id}, r.id, ${RESULT} FROM app.result_versions r`,
    );
  },
  // Released by a Doctor, amended, and the amendment taken back.
  result_withdrawals: async (id) => {
    const userId = await join(['pathologist'], []);
    const as = (query: SQL) =>
      ownerDb.withTenant({ tenantId: id, userId, requestId: 'test-setup' }, (tx) =>
        tx.execute(query),
      );
    const enter = (version: number, reason: string | null) =>
      as(sql`INSERT INTO app.result_versions
               (tenant_id, order_test_id, version_no, kind, result_value, note, amendment_reason)
             SELECT ${id}, t.id, ${version}, 'text', ${`${RESULT} ${String(version)}`}, ${RESULT},
                    ${reason}
               FROM app.order_tests t WHERE t.snapshot->>'kind' = 'text'`);
    await as(sql`UPDATE app.lab_approval_settings SET approval_mode = 'single'`);
    await as(sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256, uploaded_by)
                 VALUES (${id}, 'signature', ${`tenants/${id}/signature/2026/12/${randomUUID()}.png`},
                         'image/png', 1, ${'0'.repeat(64)}, ${userId})`);
    await as(sql`UPDATE app.memberships SET title = ${RESULT}, registration_number = 'TST-0001',
                        signature_file_id = (SELECT f.id FROM app.files f WHERE f.uploaded_by = ${userId})
                  WHERE user_id = ${userId}`);
    await enter(2, null);
    await as(sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step)
                 SELECT ${id}, r.id, 'approve' FROM app.result_versions r WHERE r.version_no = 2`);
    await enter(3, RESULT);
    await as(sql`INSERT INTO app.result_withdrawals (tenant_id, result_version_id)
                 SELECT ${id}, r.id FROM app.result_versions r WHERE r.version_no = 3`);
  },
};

/**
 * About results, but nobody's result, so every role reads them. Security agreed
 * (security/39). A table goes here only after a Security review.
 */
const NOT_RESULT_DATA = ['reference_ranges'];

/** What each route is called with. Never needs more than a path or a valid body. */
interface Sample {
  readonly params?: Readonly<Record<string, string>>;
  readonly body?: object;
  readonly query?: string;
  /** What these roles get. Default: 2xx. */
  readonly status?: number;
}
const SAMPLES: Readonly<Record<string, () => readonly Sample[]>> = {
  labContext: () => [{}],
  myAddons: () => [{}],
  patientFormInfo: () => [{}],
  searchPatients: () => [{ body: {} }, { body: { term: 'Test' } }],
  findSimilarPatients: () => [{ body: { phone: '+254700000000' } }],
  registerPatient: () => [
    {
      body: {
        fullName: 'Test Patient',
        sex: 'other',
        birth: { kind: 'date', date: '1990-01-01' },
        phone: '0700 000 000',
        email: null,
        residence: 'Test Town',
        nextOfKin: null,
        identity: null,
        usualPayer: null,
        privacyNotice: 1,
      },
    },
  ],
  getPatient: () => [{ params: { patientId } }],
  updatePatient: () => [{ params: { patientId }, body: { version: 99 }, status: 409 }],
  // Deactivated once, by whoever comes first. No answer holds a result either way.
  deactivatePatient: () => [
    { params: { patientId: randomUUID() }, body: { reason: 'mistake' }, status: 404 },
  ],
  listProviders: () => [{}],
  listUsualProviders: () => [{}],
  getProvider: () => [{ params: { providerId } }],
  createProvider: () => [
    {
      body: {
        name: `Test Provider ${randomUUID()}`,
        kind: 'clinic',
        contactName: null,
        contactPhone: null,
        billingEmail: null,
        address: null,
        termsDays: 30,
      },
    },
  ],
  updateProvider: () => [
    { params: { providerId }, body: { version: 99, termsDays: 60 }, status: 409 },
  ],
  getCatalog: () => [{}],
  getCatalogItem: () => [{ params: { itemId } }],
  // The extra permission is for prices. A stale version changes none.
  setCatalogPrice: () => [{ params: { itemId }, body: { version: 99, price: '1' }, status: 409 }],
  // Every booking stays scheduled, because the next role is asked the same things.
  listBookings: () => [{ query: '?from=2030-01-01&to=2030-01-07' }],
  listPatientBookings: () => [{ params: { patientId } }],
  createBooking: () => [
    { body: { patientId, date: '2030-01-02', time: '09:30', tests: [itemId], notes: null } },
  ],
  createVisit: () => [
    {
      body: {
        patientId,
        bookingId: null,
        requester: { kind: 'self' },
        collected: { date: '2026-01-02', time: '08:00' },
        payment: { mode: 'cash' },
        items: [{ itemId, specimens: [{ testId: itemId, specimen: 'Serum' }] }],
        expectedTotal: '100.00',
      },
    },
  ],
  getVisit: () => [{ params: { visitId } }],
  listPatientVisits: () => [{ params: { patientId } }],
  listPatientTests: () => [{ params: { patientId } }],
  exportTrend: () => [
    { params: { patientId, testId: itemId }, body: { format: 'png', from: null }, status: 404 },
  ],
  getTrend: () => [{ params: { patientId, testId: itemId }, status: 404 }],
  getMoneyCheck: () => [{}],
  getInvoice: () => [{ params: { invoiceId } }],
  downloadInvoice: () => [{ params: { invoiceId }, body: { use: 'save' } }],
  searchInvoices: () => [{ body: {} }, { body: { term: 'Test' } }],
  // The next role is asked the same things, so the invoice stays open.
  setLinePrice: () => [
    { params: { invoiceId, lineId: randomUUID() }, body: { price: '1', reason: 'Synthetic' }, status: 404 },
  ], // prettier-ignore
  setDiscount: () => [{ params: { invoiceId }, body: { discount: null } }],
  // Refused: the patient pays already. Nothing moves, so the next role asks the same.
  changePayer: () => [
    {
      params: { invoiceId },
      body: { payment: { mode: 'cash' }, reason: 'Synthetic' },
      status: 400,
    },
  ],
  recordPayment: () => [
    {
      params: { invoiceId },
      body: { amount: '9999', method: 'cash', reference: null, paidOn: '2026-01-02' },
      status: 400,
    },
  ],
  voidPayment: () => [
    { params: { paymentId: randomUUID() }, body: { reason: 'Synthetic reason' }, status: 404 },
  ],
  cancelInvoice: () => [
    { params: { invoiceId: randomUUID() }, body: { reason: 'Synthetic reason' }, status: 404 },
  ],
  getFinanceOverview: () => [{}],
  getDashboard: () => [{}],
  getBenchOverview: () => [{}],
  getDashboardLists: () => [{}],
  getWaitingApprovals: () => [{}],
  getNotifications: () => [{}],
  exportInvoices: () => [{ body: {} }],
  exportActivity: () => [{ body: { from: '2030-01-01', to: '2030-01-31', views: true } }],
  readNotifications: () => [
    { body: { upTo: [{ kind: 'sent_back', at: '2030-01-01T00:00:00.000Z' }] } },
  ],
  searchActivity: () => [{ body: { from: '2030-01-01', to: '2030-01-31', views: true } }],
  getProviderBalances: () => [{}],
  listAllProviderInvoices: () => [{}],
  getProviderActivity: () => [{ params: { providerId }, query: '?from=2030-01-01&to=2030-01-31' }],
  listProviderPatients: () => [{ params: { providerId }, query: '?from=2030-01-01&to=2030-01-31' }],
  listBillable: () => [{ params: { providerId } }],
  listProviderInvoices: () => [{ params: { providerId } }],
  createProviderInvoice: () => [
    {
      body: { providerId, invoiceIds: [randomUUID()], expectedTotal: '1.00' },
      status: 409,
    },
  ],
  // With a visit on it: provider-invoices.test.ts looks at each field.
  getProviderInvoice: () => [{ params: { providerInvoiceId: randomUUID() }, status: 404 }],
  sendProviderInvoice: () => [{ params: { providerInvoiceId: randomUUID() }, status: 404 }],
  downloadProviderInvoice: () => [
    { params: { providerInvoiceId: randomUUID() }, body: { use: 'save' }, status: 404 },
  ],
  recordProviderPayment: () => [
    {
      params: { providerInvoiceId: randomUUID() },
      body: {
        amount: '1',
        method: 'cheque',
        reference: 'TST-1',
        paidOn: '2026-01-02',
        split: null,
      },
      status: 404,
    },
  ],
  changePaymentSplit: () => [
    {
      params: { paymentId: randomUUID() },
      body: { split: [{ invoiceId: randomUUID(), amount: '1' }], reason: 'Synthetic' },
      status: 404,
    },
  ],
  cancelProviderInvoice: () => [
    { params: { providerInvoiceId: randomUUID() }, body: { reason: 'Synthetic reason' }, status: 404 },
  ], // prettier-ignore
  // Tested with a form on the visit in visits.test.ts. It holds no result.
  getRequestForm: () => [{ params: { visitId }, status: 404 }],
  setRequestForm: () => [{ params: { visitId }, body: { image: 'AAAA' }, status: 400 }],
  removeRequestForm: () => [{ params: { visitId } }],
  updateBooking: () => [
    {
      params: { bookingId },
      body: { version: 99, date: '2030-01-02', time: '09:30', tests: [], notes: null },
      status: 409,
    },
  ],
  arriveBooking: () => [{ params: { bookingId: randomUUID() }, body: {}, status: 404 }],
  cancelBooking: () => [
    { params: { bookingId: randomUUID() }, body: { reason: 'Synthetic reason' }, status: 404 },
  ],
  downloadFile: () => [
    // The report holds results, so to these roles it doesn't exist.
    { params: { fileId: reportFile }, status: 404 },
    { params: { fileId: invoiceFile } },
  ],
  getMySignature: () => [{}],
  setMySignature: () => [{ body: { image: 'AAAA' }, status: 400 }],
  removeMySignature: () => [{}],
  // Tells them only whether the lab asks them to be its designated Doctor.
  getMyResponsibility: () => [{}],
  withdrawAsDoctor: () => [{ status: 409 }],
  leaveLab: () => [{ body: {} }],
};
/** Ends the membership, so it goes last. */
const LAST = 'leaveLab';

const CASES: readonly (readonly RoleKey[])[] = [
  ['finance_officer'],
  ['receptionist'],
  ['finance_officer', 'receptionist'],
];

let db: Database;
let ownerDb: Database;
let app: FastifyInstance;
const storage = new MemoryStorage();
const lab = randomUUID();
let patientId = '';
let itemId = '';
let providerId = '';
let bookingId = '';
let visitId = '';
let invoiceId = '';
let reportFile = '';
let invoiceFile = '';

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

async function asOwner(query: SQL): Promise<Record<string, unknown>[]> {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-setup' };
  const result = (await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as {
    rows: Record<string, unknown>[];
  };
  return result.rows;
}

/** Only someone with the role may take a step of a result (SEC-C-79). */
async function asRole(role: RoleKey, query: SQL): Promise<void> {
  const ctx = { tenantId: lab, userId: await join([role], []), requestId: 'test-setup' };
  await ownerDb.withTenant(ctx, (tx) => tx.execute(query));
}

async function join(roles: readonly RoleKey[], extra: readonly string[]): Promise<string> {
  const user = randomUUID();
  await asOwner(
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${user}, ${`person-${user.slice(0, 8)}@example.test`}, 'Synthetic Person', now())`,
  );
  const [m] = await asOwner(
    sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${user}) RETURNING id`,
  );
  const id = String(m?.['id']);
  for (const role of roles) {
    await asOwner(
      sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
          VALUES (${lab}, ${id}, ${role}::app.role_key)`,
    );
  }
  for (const permission of extra) {
    await asOwner(
      sql`INSERT INTO app.membership_permission_grants
            (tenant_id, membership_id, permission, reason, granted_by)
          VALUES (${lab}, ${id}, ${permission}, 'Synthetic reason', ${randomUUID()})`,
    );
  }
  return user;
}

/** Result fields and values anywhere in an answer. */
function leaks(answer: unknown, path = ''): string[] {
  if (typeof answer === 'string') return answer.includes(RESULT) ? [path] : [];
  if (typeof answer !== 'object' || answer === null) return [];
  return Object.entries(answer).flatMap(([key, value]) => [
    ...(RESULT_FIELD.test(key) ? [`${path}/${key}`] : []),
    ...leaks(value, `${path}/${key}`),
  ]);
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
  await asOwner(
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${lab}, ${`lab-${lab.slice(0, 8)}`}, 'Test Lab A', 'active'::app.tenant_status)`,
  );
  await asOwner(
    sql`INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
          provider_line, how_long, your_rights, updated_by, published_at, published_by)
        VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about who hears', 'x', 'x', ${lab}, now(), ${lab})`,
  );
  await asOwner(
    sql`INSERT INTO app.lab_numbering_settings (tenant_id, patient_prefix, updated_by)
        VALUES (${lab}, 'SEPAR', ${lab})`,
  );
  const [p] = await asOwner(
    sql`INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date, birth_estimated,
          sex, phone, residence, privacy_notice_id, registered_by)
        SELECT ${lab}, 'SEPAR-9999', 'Test Patient', '1990-01-01', false, 'other', '+254700000000',
               'Test Town', n.id, ${lab} FROM app.privacy_notices n
        RETURNING id`,
  );
  patientId = String(p?.['id']);
  const [pv] = await asOwner(
    sql`INSERT INTO app.providers (tenant_id, name, kind, terms_days, created_by)
        VALUES (${lab}, 'Test Provider', 'clinic', 30, ${lab}) RETURNING id`,
  );
  providerId = String(pv?.['id']);
  const [c] = await asOwner(
    sql`INSERT INTO app.test_categories (tenant_id, name, sort_order)
        VALUES (${lab}, 'Synthetic', 1) RETURNING id`,
  );
  const [i] = await asOwner(
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, kind, category_id, created_by)
        VALUES (${lab}, 'TST-1', 'Synthetic test', 'number', ${String(c?.['id'])}, ${lab})
        RETURNING id`,
  );
  itemId = String(i?.['id']);
  await asOwner(
    sql`INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
        VALUES (${lab}, ${itemId}, 1, 100, ${lab})`,
  );
  const [b] = await asOwner(
    sql`INSERT INTO app.bookings (tenant_id, patient_id, scheduled_at, notes, booked_by)
        VALUES (${lab}, ${patientId}, '2030-01-02T06:00:00Z', 'Synthetic note', ${lab})
        RETURNING id`,
  );
  bookingId = String(b?.['id']);
  await asOwner(
    sql`INSERT INTO app.reference_ranges
          (tenant_id, catalog_item_id, from_months, low, high, decimals, sort_order)
        VALUES (${lab}, ${itemId}, 0, 1, 2, 0, 1)`,
  );
  const store = (kind: 'report_pdf' | 'invoice_pdf') =>
    db.withTenant({ tenantId: lab, userId: randomUUID(), requestId: 'test-store' }, (tx) =>
      storeFile(tx, storage, {
        tenantId: lab,
        kind,
        bytes: new TextEncoder().encode(`%PDF-1.7 ${RESULT}`),
      }),
    );
  reportFile = (await store('report_pdf')).id;
  invoiceFile = (await store('invoice_pdf')).id;
  const ordered = await send(app, {
    method: 'POST',
    url: `/api/v1/labs/${lab}/visits`,
    user: await join(['receptionist'], []),
    payload: SAMPLES['createVisit']?.()[0]?.body ?? {},
    headers: { [HEADERS.idempotencyKey]: `test-key-${randomUUID()}` },
  });
  expect(ordered.statusCode, ordered.body).toBe(201);
  visitId = ordered.json<{ id: string }>().id;
  const [n] = await asOwner(sql`SELECT id FROM app.invoices WHERE visit_id = ${visitId}`);
  invoiceId = String(n?.['id']);
  for (const seed of Object.values(RESULT_TABLES)) await seed(lab);
});
afterAll(async () => {
  await app.close();
  await db.close();
  await ownerDb.close();
});

describe('roles that never see results', () => {
  it('has every table that holds results', async () => {
    const found = await asOwner(
      sql`SELECT DISTINCT c.relname AS name FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'app'
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           WHERE c.relkind IN ('r', 'p') AND (c.relname ~ 'result|range' OR a.attname ~ 'result')
           ORDER BY 1`,
    );
    expect(
      found.map((r) => r['name']),
      'add a seeder to RESULT_TABLES',
    ).toEqual([...Object.keys(RESULT_TABLES), ...NOT_RESULT_DATA].sort());
  });

  it('covers every role without results.read', () => {
    const all = Object.fromEntries(CASES.flat().map((r) => [r, true]));
    for (const role of [
      'lab_admin',
      'lab_manager',
      'pathologist',
      'lab_technician',
      'finance_officer',
      'receptionist',
      'auditor',
    ] as const) {
      // prettier-ignore
      expect(permissionsOf([role]).has('results.read'), role).toBe(all[role] !== true);
    }
  });

  it('would notice a result, by its name or its value', () => {
    expect(leaks({ data: [{ resultValue: 1 }] })).toEqual(['/data/0/resultValue']);
    expect(leaks({ data: [{ note: `is ${RESULT}` }] })).toEqual(['/data/0/note']);
    expect(leaks({ data: [{ note: 'x' }] })).toEqual([]);
  });

  const cases = CASES.flatMap((roles) => [
    { roles, extra: [] as readonly string[] },
    { roles, extra: ADDON_PERMISSIONS.filter((p) => !permissionsOf(roles).has(p) && !refusedAddon(roles, p)) }, // prettier-ignore
  ]).map((c) => ({ ...c, name: `${c.roles.join(' + ')}${c.extra.length > 0 ? ', every extra' : ''}` })); // prettier-ignore

  it.each(cases)('$name: no route answers with a result', async ({ roles, extra }) => {
    const user = await join(roles, extra);
    const may = new Set<string>([...permissionsOf(roles), ...extra]);
    const reachable = API_ROUTES.filter(
      (r: RouteContract) => r.access.kind === 'lab' && may.has(r.access.permission),
    ).sort((a, b) => Number(a.id === LAST) - Number(b.id === LAST));
    expect(reachable.length).toBeGreaterThan(5);
    for (const route of reachable) {
      const samples = SAMPLES[route.id];
      if (!samples) throw new Error(`${route.id}: say in SAMPLES how these roles call it`);
      for (const { params = {}, body, query = '', status } of samples()) {
        const path = route.path.replace(/:([A-Za-z]+)/g, (_, p: string) =>
          p === 'labId' ? lab : (params[p] ?? ''),
        );
        const r = await send(app, {
          method: route.method,
          url: `/api/v1${path}${query}`,
          user,
          ...(body ? { payload: body } : {}),
          headers: {
            [MFA_AGE_HEADER]: '0',
            ...('idempotent' in route && route.idempotent
              ? { [HEADERS.idempotencyKey]: `test-key-${randomUUID()}` }
              : {}),
          },
        });
        if (status) expect(r.statusCode, `${route.id} ${r.body}`).toBe(status);
        else expect(r.statusCode, `${route.id} ${r.body}`).toBeLessThan(300);
        expect(r.body === '' ? [] : leaks(r.json()), route.id).toEqual([]);
      }
    }
  });
});
