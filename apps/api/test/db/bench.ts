// A synthetic lab at work, for the tests of results and approvals. Synthetic people
// only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, expect } from 'vitest';
import {
  HEADERS,
  type getVisitResults,
  type listResultVersions,
  type listWorklist,
  type ResponseOf,
  type RoleKey,
  type setResult,
} from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import {
  headerSessions,
  MemoryStorage,
  MFA_AGE_HEADER,
  send,
  testIdentity,
  testPictures,
  WEB_ORIGIN,
} from '../helpers.js';

export let db: Database;
let ownerDb: Database;
let app: FastifyInstance;
/** Its emails are in `email.sent`. */
export let identity: ReturnType<typeof testIdentity>;
const storage = new MemoryStorage();

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

export type Row = Record<string, unknown>;
export async function asOwner(lab: string, query: SQL): Promise<Row[]> {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-setup' };
  return ((await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] }).rows;
}

export async function newLab(status = 'active'): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Test Lab A', ${status}::app.tenant_status)`,
  );
  return id;
}
export async function join(lab: string, ...roles: RoleKey[]): Promise<string> {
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

export const call = (
  user: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
  key?: string,
  mfaAge = 0,
  /** The address they come from. */
  remoteAddress?: string,
): Promise<LightMyRequestResponse> =>
  send(app, {
    method,
    url: `/api/v1${url}`,
    user,
    ...(remoteAddress ? { remoteAddress } : {}),
    ...(payload ? { payload } : {}),
    headers: {
      [MFA_AGE_HEADER]: String(mfaAge),
      ...(key ? { [HEADERS.idempotencyKey]: key } : {}),
    },
  });
/** From someone who isn't signed in. */
export const visit = (
  method: 'GET' | 'POST',
  url: string,
  payload: object,
  remoteAddress: string,
): Promise<LightMyRequestResponse> =>
  send(app, { method, url: `/api/v1${url}`, payload, remoteAddress });

/** Gives a member what the report prints about whoever approves. */
export async function sign(lab: string, user: string): Promise<void> {
  await ownerDb.withTenant({ tenantId: lab, userId: user, requestId: 'test-setup' }, (tx) =>
    tx.execute(
      sql`INSERT INTO app.files (tenant_id, kind, storage_key, mime_type, size_bytes, sha256,
                                   uploaded_by)
            VALUES (${lab}, 'signature',
                    ${`tenants/${lab}/signature/2026/12/${randomUUID()}.png`}, 'image/png', 1,
                    ${'0'.repeat(64)}, ${user})`,
    ),
  );
  await ownerDb.withTenant({ tenantId: lab, userId: user, requestId: 'test-setup' }, (tx) =>
    tx.execute(
      sql`UPDATE app.memberships m
             SET title = 'Synthetic title', registration_number = 'TST-0001',
                 signature_file_id = (SELECT f.id FROM app.files f WHERE f.kind = 'signature'
                                         AND f.uploaded_by = ${user} LIMIT 1)
           WHERE m.user_id = ${user}`,
    ),
  );
}
export const code = (r: LightMyRequestResponse): string => r.json<{ code: string }>().code;

/** Call it once at the top of a test file. */
export function useBench(): void {
  beforeAll(async () => {
    db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
    ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
    identity = testIdentity(db);
    app = buildApp({
      database: db,
      identity,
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
}

type Bench = ResponseOf<typeof getVisitResults>;
type Worklist = ResponseOf<typeof listWorklist>;
type Versions = ResponseOf<typeof listResultVersions>['data'];
export const pointers = (r: LightMyRequestResponse) =>
  r.json<{ errors: { pointer: string; code: string }[] }>().errors.map((e) => [e.pointer, e.code]);

interface Kind {
  readonly kind?: 'number' | 'binary' | 'text';
  readonly ranges?: readonly SQL[];
}
/** sex, from, to, very low, low, high, very high. */
export const range = (...v: (string | number | null)[]) =>
  sql.join(
    v.map((x) => sql`${x}`),
    sql`, `,
  );
const GENERAL = range(null, 0, null, '2', '4.0', '11.5', '30');

/** A lab with a technician, and tests to order. */
export async function setUp() {
  const lab = await newLab();
  const [technician, desk] = [await join(lab, 'lab_technician'), await join(lab, 'receptionist')];
  const one = async (query: SQL): Promise<string> => String((await asOwner(lab, query))[0]?.['id']);
  await asOwner(
    lab,
    sql`INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
          provider_line, how_long, your_rights, updated_by, published_at, published_by)
        VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about results', 'x', 'x', ${desk}, now(),
          ${desk})`,
  );
  const addPatient = (number: string, born = '1990-01-01', sex = 'other') =>
    one(sql`INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date,
              birth_estimated, sex, phone, residence, privacy_notice_id, registered_by)
            SELECT ${lab}, ${number}, ${`Test Patient ${number}`}, ${born}, false, ${sex},
                   '+254700000000', 'Test Town', n.id, ${desk} FROM app.privacy_notices n
            RETURNING id`);
  const category = await one(
    sql`INSERT INTO app.test_categories (tenant_id, name, sort_order)
        VALUES (${lab}, 'Synthetic', 1) RETURNING id`,
  );
  const addItem = async (name: string, kind: string, unit: string | null = null) => {
    const id = await one(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, kind, unit, category_id, created_by)
          VALUES (${lab}, ${name}, ${`Synthetic ${name}`}, ${kind}, ${unit}, ${category}, ${desk})
          RETURNING id`,
    );
    await asOwner(
      lab,
      sql`INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
          VALUES (${lab}, ${id}, 1, 100, ${desk})`,
    );
    return id;
  };
  const addTest = async (name: string, { kind = 'number', ranges = [] }: Kind = {}) => {
    const id = await addItem(name, kind, kind === 'number' ? 'g/L' : null);
    for (const [i, r] of ranges.entries()) {
      await asOwner(
        lab,
        sql`INSERT INTO app.reference_ranges (tenant_id, catalog_item_id, sort_order, decimals,
              sex, from_months, to_months, very_low, low, high, very_high)
            VALUES (${lab}, ${id}, ${i + 1}, 1, ${r})`,
      );
    }
    return id;
  };
  const addPackage = async (name: string, tests: string[]) => {
    const id = await addItem(name, 'package');
    for (const [i, test] of tests.entries()) {
      await asOwner(
        lab,
        sql`INSERT INTO app.panel_components (tenant_id, panel_id, component_id, sort_order)
            VALUES (${lab}, ${id}, ${test}, ${i + 1})`,
      );
    }
    return id;
  };
  const patientId = await addPatient('TST-0001');
  const itemId = await addTest('TST-1', { ranges: [GENERAL] });
  /** Gives the visit. Each item is a test, or a package and its tests. */
  const order = async (
    items: readonly (string | readonly [string, ...string[]])[] = [itemId],
    {
      patient = patientId,
      date = '2026-01-02',
      bookingId = null,
    }: { patient?: string; date?: string; bookingId?: string | null } = {},
  ): Promise<string> => {
    const body = {
      patientId: patient,
      bookingId,
      requester: { kind: 'self' },
      collected: { date, time: '08:15' },
      payment: { mode: 'cash' },
      items: items.map((item) => {
        const [id, ...tests] = typeof item === 'string' ? [item, item] : item;
        return { itemId: id, specimens: tests.map((testId) => ({ testId, specimen: 'Serum' })) };
      }),
      expectedTotal: `${String(items.length * 100)}.00`,
    };
    const r = await call(desk, 'POST', `/labs/${lab}/visits`, body, `test-key-${randomUUID()}`);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  const get = (url: string, as = technician) => call(as, 'GET', `/labs/${lab}/${url}`);
  const bench = async (visit: string): Promise<Bench> => {
    const r = await get(`visits/${visit}/results`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Bench>();
  };
  const testsOf = async (visit: string) => (await bench(visit)).tests.map((t) => t.id);
  const put = (test: string | undefined, value: string, more: object = {}, as = technician) =>
    call(as, 'PUT', `/labs/${lab}/order-tests/${test ?? ''}/result`, {
      version: 0,
      value,
      note: null,
      confirmed: false,
      ...more,
    });
  const enter = async (
    test: string | undefined,
    value: string,
    more: object = {},
    as = technician,
  ) => {
    const r = await put(test, value, more, as);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<ResponseOf<typeof setResult>>();
  };
  const worklist = async (query = 'status=pending'): Promise<Worklist> => {
    const r = await get(`worklist?${query}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Worklist>();
  };
  const versions = async (test: string | undefined): Promise<Versions> => {
    const r = await get(`order-tests/${test ?? ''}/versions`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<{ data: Versions }>().data;
  };
  // prettier-ignore
  return { lab, technician, desk, patientId, itemId, addPatient, addTest, addPackage, order, get, bench, testsOf, put, enter, worklist, versions };
}
export const daysAgo = (days: number): string =>
  new Date(Date.now() + 3 * 3_600_000 - days * 86_400_000).toISOString().slice(0, 10);
