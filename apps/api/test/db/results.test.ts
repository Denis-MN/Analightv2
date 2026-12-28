// Results and the bench against Postgres (P1-09a). REQ-LAB-01 to 04, REQ-LAB-06,
// REQ-LAB-10, REQ-LAB-12, REQ-ORD-06, REQ-ACC-23, SEC-B-15. Synthetic people only
// (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HEADERS,
  PATIENTS_SHOWN_PER_HOUR,
  type getVisit,
  type getVisitResults,
  type listResultVersions,
  type listWorklist,
  type ResponseOf,
  type RoleKey,
} from '@labflow/contracts';
import { createDatabase, results, type Database } from '@labflow/db';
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

type Bench = ResponseOf<typeof getVisitResults>;
type Worklist = ResponseOf<typeof listWorklist>;
type Versions = ResponseOf<typeof listResultVersions>['data'];
const pointers = (r: LightMyRequestResponse) =>
  r.json<{ errors: { pointer: string; code: string }[] }>().errors.map((e) => [e.pointer, e.code]);

interface Kind {
  readonly kind?: 'number' | 'binary' | 'text';
  readonly ranges?: readonly SQL[];
}
/** sex, from, to, very low, low, high, very high. */
const range = (...v: (string | number | null)[]) =>
  sql.join(
    v.map((x) => sql`${x}`),
    sql`, `,
  );
const GENERAL = range(null, 0, null, '2', '4.0', '11.5', '30');

/** A lab with a technician, and tests to order. */
async function setUp() {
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
    { patient = patientId, date = '2026-01-02' } = {},
  ): Promise<string> => {
    const body = {
      patientId: patient,
      bookingId: null,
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
  const enter = async (test: string | undefined, value: string, more: object = {}) => {
    const r = await put(test, value, more);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<{ version: number; flag: string | null }>();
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
const daysAgo = (days: number): string =>
  new Date(Date.now() + 3 * 3_600_000 - days * 86_400_000).toISOString().slice(0, 10);

describe('entering a result (REQ-LAB-02, REQ-LAB-03, REQ-LAB-12)', () => {
  it('takes a number as typed and works out the flag', async () => {
    const { order, testsOf, enter, bench } = await setUp();
    const visit = await order();
    const [test] = await testsOf(visit);
    expect(await enter(test, ' 04.0 ', { note: 'Synthetic note' })).toEqual({ version: 1, flag: 'normal' }); // prettier-ignore
    const [now] = (await bench(visit)).tests;
    expect(now).toMatchObject({
      kind: 'number',
      unit: 'g/L',
      specimen: 'Serum',
      package: null,
      result: {
        version: 1,
        value: '4.0',
        flag: 'normal',
        note: 'Synthetic note',
        enteredBy: 'Test User 1',
        range: { sex: null, low: '4.0', high: '11.5', veryLow: '2.0', veryHigh: '30.0' },
      },
    });
  });

  it('takes Positive or Negative, or plain text, and neither has a flag', async () => {
    const { order, addTest, testsOf, enter, put, bench } = await setUp();
    const items = [
      await addTest('BIN', { kind: 'binary' }),
      await addTest('TXT', { kind: 'text' }),
    ];
    const visit = await order(items);
    const [binary, text] = await testsOf(visit);
    expect(pointers(await put(binary, 'maybe'))).toEqual([['/body/value', 'not_a_choice']]);
    expect(await enter(binary, 'positive')).toEqual({ version: 1, flag: null });
    // Kept as the letters it is. Nothing renders it as HTML.
    const typed = '<b>Synthetic</b>\nsecond line';
    expect(await enter(text, typed)).toEqual({ version: 1, flag: null });
    expect((await bench(visit)).tests.map((t) => t.result?.value)).toEqual(['positive', typed]);
    expect((await put(text, 'a\u202eb', { version: 1 })).statusCode).toBe(400);
  });

  it('refuses what is not a number, and saves nothing', async () => {
    const { order, testsOf, put, versions } = await setUp();
    const [test] = await testsOf(await order());
    for (const value of ['4,5', '<4', 'high', '1e3']) {
      expect(pointers(await put(test, value)), value).toEqual([['/body/value', 'not_a_number']]);
    }
    expect((await put(test, '  ')).statusCode).toBe(400);
    expect(await versions(test)).toEqual([]);
  });

  it('saves a value beyond the critical limits only once it is checked', async () => {
    const { order, testsOf, put, enter, versions } = await setUp();
    const [test] = await testsOf(await order());
    expect(pointers(await put(test, '45'))).toEqual([['/body/confirmed', 'critical']]);
    expect(await versions(test)).toEqual([]);
    expect(await enter(test, '45', { confirmed: true })).toEqual({ version: 1, flag: 'critical_high' }); // prettier-ignore
    // Only high: no question.
    expect(await enter(test, '20', { version: 1 })).toEqual({ version: 2, flag: 'high' });
  });

  it('uses the range for the sex and the age when the sample was taken', async () => {
    const { addTest, addPatient, order, bench, testsOf, enter } = await setUp();
    const item = await addTest('AGE', {
      ranges: [
        range(null, 0, 12, null, '1', '2', null),
        range(null, 12, null, null, '3', '4', null),
        range('female', 12, null, null, '5', '6', null),
      ],
    });
    // Twelve months old the day after the sample. Today they are older.
    const cases = [
      ['TST-1001', '2025-01-03', 'female', '1.0'],
      ['TST-1002', '2025-01-02', 'female', '5.0'],
      ['TST-1003', '2025-01-02', 'male', '3.0'],
      ['TST-1004', '1990-01-01', 'other', '3.0'],
    ] as const;
    for (const [number, born, sex, low] of cases) {
      const visit = await order([item], { patient: await addPatient(number, born, sex) });
      expect((await bench(visit)).tests[0]?.range?.low, number).toBe(low);
      const [test] = await testsOf(visit);
      expect((await enter(test, low)).flag, number).toBe('normal');
    }
  });

  it('keeps the range of the day it was ordered (REQ-CAT-05)', async () => {
    const { lab, order, testsOf, enter } = await setUp();
    const [test] = await testsOf(await order());
    await asOwner(lab, sql`UPDATE app.reference_ranges SET ended_at = now()`);
    expect((await enter(test, '12')).flag).toBe('high');
  });

  it('shows no flag when the test has no range for this patient', async () => {
    const { addTest, order, testsOf, enter } = await setUp();
    const [test] = await testsOf(await order([await addTest('TST-2')]));
    expect(await enter(test, '-3.5')).toEqual({ version: 1, flag: null });
  });

  it('shows the result before, of the same test and the same patient', async () => {
    const { addPatient, order, testsOf, enter, bench } = await setUp();
    const older = await order(undefined, { date: '2026-01-02' });
    const newer = await order(undefined, { date: '2026-02-02' });
    const other = await order(undefined, { patient: await addPatient('TST-0002') });
    const [test] = await testsOf(older);
    await enter(test, '5');
    await enter(test, '12', { version: 1 });
    expect((await bench(newer)).tests[0]?.previous).toEqual({
      value: '12',
      unit: 'g/L',
      flag: 'high',
      collectedOn: '2026-01-02',
    });
    expect((await bench(older)).tests[0]?.previous).toBeNull();
    expect((await bench(other)).tests[0]?.previous).toBeNull();
  });
});

describe('versions (REQ-LAB-06, REQ-LAB-10)', () => {
  it('keeps every one, with who and when, newest first', async () => {
    const { order, testsOf, enter, versions } = await setUp();
    const [test] = await testsOf(await order());
    await enter(test, '5');
    await enter(test, '12', { version: 1, note: 'Synthetic note' });
    expect(await versions(test)).toMatchObject([
      { version: 2, value: '12', flag: 'high', note: 'Synthetic note', enteredBy: 'Test User 1' },
      { version: 1, value: '5', flag: 'normal', note: null, enteredBy: 'Test User 1' },
    ]);
  });

  it('saves nothing twice when the same is sent again', async () => {
    const { order, testsOf, enter, versions } = await setUp();
    const [test] = await testsOf(await order());
    await enter(test, '5');
    // The answer was lost, so the screen still has version 0.
    expect(await enter(test, '5')).toEqual({ version: 1, flag: 'normal' });
    // Enter on a result nobody changed.
    expect(await enter(test, '5', { version: 1 })).toEqual({ version: 1, flag: 'normal' });
    expect(await versions(test)).toHaveLength(1);
  });

  it("never saves over a colleague's result that wasn't on the screen", async () => {
    const { lab, order, testsOf, put, enter, versions } = await setUp();
    const colleague = await join(lab, 'lab_technician');
    const [test] = await testsOf(await order());
    await enter(test, '5');
    for (const value of ['6', '5']) {
      const r = await put(test, value, {}, colleague);
      expect([r.statusCode, code(r)], value).toEqual([409, 'VERSION_CONFLICT']);
    }
    const many = await Promise.all(['7', '8', '9'].map((v) => put(test, v, { version: 1 })));
    expect(many.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    expect((await versions(test)).map((v) => v.version)).toEqual([2, 1]);
  });

  it('can not be changed or removed, and the database says who and when', async () => {
    const { lab, technician, order, testsOf, enter } = await setUp();
    const [test] = await testsOf(await order());
    await enter(test, '5');
    const as = (query: SQL) =>
      db.withTenant({ tenantId: lab, userId: technician, requestId: 'test-app' }, (tx) =>
        tx.execute(query),
      );
    for (const query of [
      sql`UPDATE app.result_versions SET result_value = '6'`,
      sql`DELETE FROM app.result_versions`,
    ]) {
      await expect(as(query)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    const add = (version: number, more: object = {}) => {
      const v = { kind: 'number', value: '6', number: '6', flag: null, range: null, ...more } as Record<string, string | null>; // prettier-ignore
      return as(
        sql`INSERT INTO app.result_versions (tenant_id, order_test_id, version_no, kind,
              result_value, numeric_value, flag, range_used, entered_by, entered_at)
            VALUES (${lab}, ${test}, ${version}, ${v['kind']}, ${v['value']}, ${v['number']},
              ${v['flag']}, ${v['range']}::jsonb, ${randomUUID()}, '2020-01-01')`,
      );
    };
    for (const [constraint, version, more] of [
      ['result_versions_in_order', 3, {}],
      ['result_versions_number_key', 1, {}],
      ['result_versions_kind', 2, { kind: 'text', number: null }],
      ['result_versions_value', 2, { number: '7' }],
      ['result_versions_value', 2, { kind: 'binary', value: 'maybe', number: null }],
      ['result_versions_flag', 2, { flag: 'odd', range: '{}' }],
      ['result_versions_flag_of_range', 2, { flag: 'low' }],
    ] as const) {
      await expect(add(version, more), constraint).rejects.toMatchObject({ cause: { constraint } });
    }
    await add(2);
    for (const query of [
      sql`UPDATE app.order_tests SET entered_at = NULL`,
      sql`UPDATE app.order_tests SET entered_at = now()`,
    ]) {
      await expect(as(query)).rejects.toMatchObject({
        cause: { constraint: 'order_tests_entered_by_result' },
      });
    }
    const [kept] = await asOwner(
      lab,
      sql`SELECT entered_by AS who, entered_at > now() - interval '1 minute' AS now
            FROM app.result_versions WHERE version_no = 2`,
    );
    expect(kept).toEqual({ who: technician, now: true });
  });
});

describe('the worklist (REQ-LAB-01)', () => {
  it('shows every visit with a test to do, oldest first, whatever its day', async () => {
    const { lab, addTest, addPackage, order, testsOf, enter, worklist, itemId } = await setUp();
    const [a, b] = [await addTest('TST-2'), await addTest('TST-3')];
    const pack = await addPackage('PKG-1', [a, b]);
    const newer = await order([[pack, a, b], itemId]);
    const older = await order();
    await asOwner(
      lab,
      sql`UPDATE app.visits SET opened_at = now() - interval '40 days', collected_at = '2025-01-01'
           WHERE id = ${older}`,
    );
    const [first] = await testsOf(newer);
    await enter(first, '5.4321');
    const list = await worklist();
    expect(list.data.map((v) => v.visitId)).toEqual([older, newer]);
    expect(list.data[1]).toMatchObject({
      patient: { patientNumber: 'TST-0001', sex: 'other', age: { value: 36, unit: 'years' } },
      requestedBy: null,
      orders: [
        { name: 'Synthetic PKG-1', isPackage: true, tests: [{ status: 'entered' }, { status: 'pending' }] },
        { name: 'Synthetic TST-1', isPackage: false, tests: [{ status: 'pending' }] },
      ],
    }); // prettier-ignore
    expect(list).toMatchObject({ today: daysAgo(0), more: false, counts: { pending: 2, completedToday: 0 } }); // prettier-ignore
    expect(list.data[0]?.ordered.date).toBe(daysAgo(40));
    expect(Date.now() - Date.parse(list.counts.oldest ?? '')).toBeGreaterThan(39 * 86_400_000);
    // It says how far the bench is, never what it found.
    expect(JSON.stringify(list)).not.toContain('5.4321');
  });

  it('moves a visit to Completed with its last result', async () => {
    const { order, testsOf, enter, worklist, addTest, itemId } = await setUp();
    const visit = await order([itemId, await addTest('TST-2')]);
    const [one, two] = await testsOf(visit);
    const [today, week] = [daysAgo(0), daysAgo(6)];
    const shown = async () => ({
      pending: (await worklist()).data.length,
      completed: (await worklist(`status=completed&from=${week}&to=${today}`)).data.length,
      all: (await worklist(`status=all&from=${today}&to=${today}`)).data.length,
      yesterday: (await worklist(`status=all&from=${daysAgo(1)}&to=${daysAgo(1)}`)).data.length,
      today: (await worklist()).counts.completedToday,
    });
    await enter(one, '5');
    expect(await shown()).toEqual({ pending: 1, completed: 0, all: 1, yesterday: 0, today: 0 });
    await enter(two, '5');
    expect(await shown()).toEqual({ pending: 0, completed: 1, all: 1, yesterday: 0, today: 1 });
  });

  it('asks for finished ones up to seven days at a time', async () => {
    const { get } = await setUp();
    for (const [query, pointer] of [
      ['status=completed', '/query/to'],
      [`status=all&from=${daysAgo(7)}&to=${daysAgo(0)}`, '/query/to'],
      [`status=all&from=${daysAgo(0)}&to=${daysAgo(1)}`, '/query/to'],
      [`status=pending&from=${daysAgo(0)}`, '/query/from'],
    ] as const) {
      expect(pointers(await get(`worklist?${query}`))[0]?.[0], query).toBe(pointer);
    }
    expect((await get('worklist?status=returned')).statusCode).toBe(400);
  });

  it('records every list with its count. Old ones count with the searches (SEC-C-74)', async () => {
    const { lab, technician, order, worklist, get } = await setUp();
    await order();
    await worklist();
    const old = `status=all&from=${daysAgo(9)}&to=${daysAgo(5)}`;
    await worklist(old);
    const looks = await asOwner(
      lab,
      sql`SELECT action, actor_user_id AS who, changes FROM audit.audit_events
           WHERE action LIKE 'read.%' ORDER BY seq`,
    );
    expect(looks).toEqual([
      { action: 'read.list_worklist', who: technician, changes: { shown: 1 } },
      { action: 'read.list_past_worklist', who: technician, changes: { shown: 0 } },
    ]);
    await db.withTenant({ tenantId: lab, userId: technician, requestId: 'test-setup' }, (tx) =>
      results.recordWorklist(tx, lab, PATIENTS_SHOWN_PER_HOUR, true),
    );
    const r = await get(`worklist?${old}`);
    expect([r.statusCode, code(r)]).toEqual([429, 'PATIENT_SEARCH_LIMIT']);
    // The day's work goes on.
    expect((await worklist()).data).toHaveLength(1);
  });
});

describe('who can (REQ-ACC-23, SEC-B-15)', () => {
  it('lets the bench in, an Auditor look, and Finance and the front desk neither', async () => {
    const { lab, order, testsOf, get, put } = await setUp();
    const visit = await order();
    const [test] = await testsOf(visit);
    const cases: [RoleKey, number, number][] = [
      ['lab_technician', 200, 200],
      ['pathologist', 200, 200],
      ['lab_manager', 200, 200],
      ['lab_admin', 200, 200],
      ['auditor', 200, 403],
      ['finance_officer', 403, 403],
      ['receptionist', 403, 403],
    ];
    let version = 0;
    for (const [role, reads, enters] of cases) {
      const user = await join(lab, role);
      for (const url of [
        'worklist?status=pending',
        `visits/${visit}/results`,
        `order-tests/${test ?? ''}/versions`,
      ]) {
        // prettier-ignore
        expect((await get(url, user)).statusCode, `${role} ${url}`).toBe(reads);
      }
      const r = await put(test, String(5 + version), { version }, user);
      expect(r.statusCode, role).toBe(enters);
      if (r.statusCode === 200) version += 1;
    }
  });

  it("records every look at one patient's results", async () => {
    const { lab, technician, order, bench, versions } = await setUp();
    const visit = await order();
    const test = (await bench(visit)).tests[0]?.id;
    await versions(test);
    const looks = await asOwner(
      lab,
      sql`SELECT action, actor_user_id AS who, entity_id AS id FROM audit.audit_events
           WHERE action LIKE 'read.%' ORDER BY seq`,
    );
    expect(looks).toEqual([
      { action: 'read.get_visit_results', who: technician, id: visit },
      { action: 'read.list_result_versions', who: technician, id: test },
    ]);
  });
});

describe('cancelling and results (REQ-ORD-06)', () => {
  const cancel = async (lab: string, user: string, visit: string) => {
    const [o] = await asOwner(lab, sql`SELECT id FROM app.orders WHERE visit_id = ${visit}`);
    return call(user, 'POST', `/labs/${lab}/orders/${String(o?.['id'])}/cancel`, {
      reason: 'Synthetic reason',
    });
  };

  it('refuses to cancel an order with a result', async () => {
    const { lab, technician, addTest, addPackage, order, testsOf, enter, get } = await setUp();
    const [a, b] = [await addTest('TST-2'), await addTest('TST-3')];
    const visit = await order([[await addPackage('PKG-1', [a, b]), a, b]]);
    const [, second] = await testsOf(visit);
    // The visit says only that something is entered, to whoever may read orders (REQ-ACC-23).
    const started = async () => {
      const orders = (await get(`visits/${visit}`)).json<ResponseOf<typeof getVisit>>().orders;
      expect(JSON.stringify(orders)).not.toMatch(/result|flag|value/i);
      return orders.map((o) => o.started);
    };
    expect(await started()).toEqual([false]);
    await enter(second, '5');
    expect(await started()).toEqual([true]);
    const r = await cancel(lab, technician, visit);
    expect([r.statusCode, code(r)]).toEqual([409, 'ORDER_HAS_RESULTS']);
  });

  it('takes a cancelled order off the bench, and takes no result for it', async () => {
    const { lab, technician, order, testsOf, put, get, worklist } = await setUp();
    const visit = await order();
    const [test] = await testsOf(visit);
    expect((await cancel(lab, technician, visit)).statusCode).toBe(204);
    expect((await worklist()).data).toEqual([]);
    expect((await put(test, '5')).statusCode).toBe(404);
    expect((await get(`visits/${visit}/results`)).statusCode).toBe(404);
  });

  it('lets only one of the two happen at the same moment', async () => {
    const { lab, technician, order, testsOf, put, versions } = await setUp();
    for (let i = 0; i < 5; i++) {
      const visit = await order();
      const [test] = await testsOf(visit);
      const [gone, saved] = await Promise.all([cancel(lab, technician, visit), put(test, '5')]);
      const done = [gone.statusCode === 204, saved.statusCode === 200];
      expect(done.filter(Boolean), `${gone.body} ${saved.body}`).toHaveLength(1);
      expect(await versions(test)).toHaveLength(done[1] ? 1 : 0);
    }
  });
});
