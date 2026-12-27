// Bookings against Postgres (P1-06a). REQ-PAT-07, REQ-PAT-08, D-23, SEC-B-15.
// Synthetic people only (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HEADERS, PATIENTS_SHOWN_PER_HOUR, type RoleKey } from '@labflow/contracts';
import { createDatabase, patients, type Database } from '@labflow/db';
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
let identity: ReturnType<typeof testIdentity>;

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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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
  identity = testIdentity(db);
  app = buildApp({
    database: db,
    identity,
    storage: new MemoryStorage(),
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
  const addPatient = async (number: string): Promise<string> => {
    const [p] = await asOwner(
      lab,
      sql`INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date,
            birth_estimated, sex, phone, residence, privacy_notice_id, registered_by)
          SELECT ${lab}, ${number}, ${`Test Patient ${number}`}, '1990-01-01', false, 'other',
                 '+254700000000', 'Test Town', n.id, ${desk} FROM app.privacy_notices n
          RETURNING id`,
    );
    return String(p?.['id']);
  };
  const [c] = await asOwner(
    lab,
    sql`INSERT INTO app.test_categories (tenant_id, name, sort_order)
        VALUES (${lab}, 'Synthetic', 1) RETURNING id`,
  );
  const addTest = async (code: string, price: number | null = 100, active = true) => {
    const [i] = await asOwner(
      lab,
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, kind, category_id, created_by,
            deactivated_at)
          VALUES (${lab}, ${code}, ${`Synthetic ${code}`}, 'number', ${String(c?.['id'])}, ${desk},
            ${active ? null : new Date().toISOString()}) RETURNING id`,
    );
    const id = String(i?.['id']);
    if (price !== null) {
      await asOwner(
        lab,
        sql`INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
            VALUES (${lab}, ${id}, 1, ${price}, ${desk})`,
      );
    }
    return id;
  };
  const url = `/labs/${lab}/bookings`;
  const patientId = await addPatient('TST-0001');
  const PLAN = { patientId, date: '2099-01-31', time: '09:30', tests: [] as string[], notes: null };
  const book = (body: object = {}, key = newKey(), as = desk) =>
    call(as, 'POST', url, { ...PLAN, ...body }, key);
  const add = async (body: object = {}): Promise<string> => {
    const r = await book(body);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  const list = async (from: string, to = from, as = desk) => {
    const r = await call(as, 'GET', `${url}?from=${from}&to=${to}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<{ today: string; now: string; data: Booking[] }>();
  };
  return { lab, desk, url, patientId, addPatient, addTest, book, add, list };
}
interface Booking {
  id: string;
  time: string;
  status: string;
  version: number;
  cancelReason: string | null;
  tests: { id: string; code: string }[];
}
const pointers = (r: LightMyRequestResponse) =>
  r.json<{ errors: { pointer: string; code: string }[] }>().errors.map((e) => [e.pointer, e.code]);

describe('making a booking (REQ-PAT-07)', () => {
  it('keeps the time, the tests and the notes, and shows them on that day', async () => {
    const { add, list, addTest, patientId } = await setUp();
    const [b, a] = [await addTest('TST-2'), await addTest('TST-1')];
    const late = await add({ time: '14:00' });
    const id = await add({ tests: [b, a], notes: '  Synthetic note \n second line ' });
    const day = await list('2099-01-31');
    expect(day.data.map((x) => x.id)).toEqual([id, late]);
    expect(day.data[0]).toEqual({
      id,
      patient: {
        id: patientId,
        patientNumber: 'TST-0001',
        fullName: 'Test Patient TST-0001',
        active: true,
      },
      date: '2099-01-31',
      time: '09:30',
      status: 'scheduled',
      tests: [
        { id: a, code: 'TST-1', name: 'Synthetic TST-1' },
        { id: b, code: 'TST-2', name: 'Synthetic TST-2' },
      ],
      notes: 'Synthetic note\nsecond line',
      cancelReason: null,
      visitId: null,
      version: 1,
    });
    expect((await list('2099-01-30')).data).toEqual([]);
    expect((await list('2099-01-25', '2099-01-31')).data).toHaveLength(2);
  });

  it.each(['Africa/Nairobi', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
    "counts days and times as the lab's own in %s",
    async (zone) => {
      const { add, list, book, lab } = await setUp(zone);
      await add({ time: '00:00' });
      await add({ time: '23:59' });
      expect((await list('2099-01-31')).data.map((b) => b.time)).toEqual(['00:00', '23:59']);
      const { today, now } = await list('2099-01-31');
      const [r] = await asOwner(
        lab,
        sql`SELECT to_char(now() AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS day,
                   to_char((now() - interval '1 day') AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS before`,
      );
      expect(today).toBe(r?.['day']);
      expect(now).toMatch(/^\d\d:\d\d$/);
      expect(pointers(await book({ date: r?.['before'], time: '23:59' }))).toEqual([
        ['/body/date', 'past'],
      ]);
      // The end of today is never in the past, whatever the time is now.
      await add({ date: today, time: '23:59' });
    },
  );

  it('refuses a time today that has passed', async () => {
    const { book, list } = await setUp();
    const { today, now } = await list('2099-01-31');
    // In the first minute of a day there is no earlier time to try.
    if (now === '00:00') return;
    const r = await book({ date: today, time: '00:00' });
    expect(pointers(r)).toEqual([['/body/time', 'past']]);
    expect(r.body).toContain('Pick a time from now on.');
  });

  it('takes active tests with a price only, each once', async () => {
    const { book, addTest } = await setUp();
    const good = await addTest('TST-1');
    const tests = [
      good,
      good,
      await addTest('TST-2', null),
      await addTest('TST-3', 100, false),
      randomUUID(),
    ];
    expect(pointers(await book({ tests }))).toEqual([
      ['/body/tests/1', 'twice'],
      ['/body/tests/2', 'no_price'],
      ['/body/tests/3', 'not_active'],
      ['/body/tests/4', 'not_active'],
    ]);
  });

  it('books registered, active patients of this lab only', async () => {
    const { book, desk, lab, patientId } = await setUp();
    const other = await setUp();
    for (const id of [randomUUID(), other.patientId]) {
      expect(pointers(await book({ patientId: id }))).toEqual([['/body/patientId', 'unknown']]);
    }
    const url = `/labs/${lab}/patients/${patientId}/deactivate`;
    expect((await call(desk, 'POST', url, { reason: 'mistake' })).statusCode).toBe(200);
    expect(code(await book())).toBe('PATIENT_DEACTIVATED');
  });

  it('makes one booking for one key, and keeps nothing about the person with it', async () => {
    const { book, list, lab } = await setUp();
    const key = newKey();
    const [first, again] = [await book({}, key), await book({}, key)];
    expect(again.json()).toEqual(first.json());
    expect((await list('2099-01-31')).data).toHaveLength(1);
    const kept = await asOwner(
      lab,
      sql`SELECT to_jsonb(k)::text AS row FROM app.idempotency_keys k`,
    );
    expect(JSON.stringify(kept)).not.toContain('Test Patient');
  });

  it.each([
    ['a loose time', { time: '9:30' }],
    ['a day that does not exist', { date: '2099-02-30' }],
    ['hidden characters', { notes: 'a\u202Eb' }],
    ['an unknown field', { status: 'arrived' }],
  ])('refuses %s', async (_, body) => {
    const { book } = await setUp();
    expect((await book(body)).statusCode).toBe(400);
  });
});

describe('the list', () => {
  it('is for one to seven days', async () => {
    const { desk, url } = await setUp();
    for (const range of ['?from=2099-01-31&to=2099-01-30', '?from=2099-01-01&to=2099-01-08', '']) {
      expect((await call(desk, 'GET', `${url}${range}`)).statusCode, range).toBe(400);
    }
  });

  it("shows one patient's, latest first, and records every look", async () => {
    const { desk, lab, patientId, add, addPatient } = await setUp();
    const early = await add();
    const later = await add({ date: '2099-02-01' });
    await add({ patientId: await addPatient('TST-0002') });
    const r = await call(desk, 'GET', `/labs/${lab}/patients/${patientId}/bookings`);
    expect(r.json<{ data: Booking[] }>().data.map((b) => b.id)).toEqual([later, early]);
    const events = await asOwner(
      lab,
      sql`SELECT entity_type, entity_id, actor_user_id FROM audit.audit_events
           WHERE action = 'read.list_patient_bookings'`,
    );
    expect(events).toEqual([{ entity_type: 'patient', entity_id: patientId, actor_user_id: desk }]);
    const nobody = await call(desk, 'GET', `/labs/${lab}/patients/${randomUUID()}/bookings`);
    expect(nobody.statusCode).toBe(404);
  });
});

describe('looking back through bookings (SEC-C-74, SEC-C-72)', () => {
  const dayFromNow = (n: number): string =>
    new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
  const looks = (lab: string) =>
    asOwner(
      lab,
      sql`SELECT action, actor_user_id AS who, changes FROM audit.audit_events
           WHERE action LIKE 'read.%' ORDER BY seq`,
    );
  /** What earlier looks leave in the log. */
  const saw = (lab: string, who: string, shown: number) =>
    db.withTenant({ tenantId: lab, userId: who, requestId: 'test-setup' }, (tx) =>
      patients.recordBookingsList(tx, lab, shown, true),
    );

  it('records every list with its count, and tells past ones apart', async () => {
    const { lab, desk, add, list } = await setUp();
    const id = await add();
    await list('2099-01-31');
    await asOwner(
      lab,
      sql`UPDATE app.bookings SET scheduled_at = now() - interval '40 days' WHERE id = ${id}`,
    );
    expect((await list(dayFromNow(-42), dayFromNow(-38))).data).toHaveLength(1);
    // Yesterday is still today's work. The day before it is the past.
    await list(dayFromNow(-7), dayFromNow(-1));
    await list(dayFromNow(-8), dayFromNow(-2));
    const seen = { action: 'read.list_bookings', who: desk };
    const past = { action: 'read.list_past_bookings', who: desk };
    expect(await looks(lab)).toEqual([
      { ...seen, changes: { shown: 1 } },
      { ...past, changes: { shown: 1 } },
      { ...seen, changes: { shown: 0 } },
      { ...past, changes: { shown: 0 } },
    ]);
  });

  it('counts past ones with the searches, and never stops the daily work', async () => {
    const { lab, desk, url, list } = await setUp();
    await saw(lab, desk, PATIENTS_SHOWN_PER_HOUR);
    const past = `${url}?from=${dayFromNow(-9)}&to=${dayFromNow(-3)}`;
    const refused = await call(desk, 'GET', past);
    expect([refused.statusCode, code(refused)]).toEqual([429, 'PATIENT_SEARCH_LIMIT']);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(3500);
    const search = await call(desk, 'POST', `/labs/${lab}/patients/search`, {});
    expect(code(search)).toBe('PATIENT_SEARCH_LIMIT');
    await list(dayFromNow(0));
    await list(dayFromNow(-3), dayFromNow(3));
    // A colleague goes on.
    await list(dayFromNow(-9), dayFromNow(-3), await join(lab, 'receptionist'));
  });

  it('emails every active Lab Admin once a day for each person who reaches the limit', async () => {
    const { lab, desk, list } = await setUp();
    const admins = [await join(lab, 'lab_admin'), await join(lab, 'lab_admin', 'pathologist')];
    const gone = await join(lab, 'lab_admin');
    await asOwner(
      lab,
      sql`UPDATE app.memberships SET status = 'suspended', suspended_at = now()
           WHERE user_id = ${gone}`,
    );
    const other = await join(lab, 'receptionist');
    const before = identity.email.sent.length;
    const sent = () => identity.email.sent.slice(before);
    const lookBack = (who: string) => list(dayFromNow(-9), dayFromNow(-3), who);

    await saw(lab, desk, PATIENTS_SHOWN_PER_HOUR - 2);
    await lookBack(desk);
    expect(sent()).toHaveLength(0);
    // The one that uses up the room, though it shows nobody.
    await lookBack(desk);
    expect(
      sent()
        .map((m) => m.to)
        .sort(),
    ).toEqual(admins.map((id) => `person-${id.slice(0, 8)}@example.test`).sort());
    for (const m of sent()) {
      expect(m).toMatchObject({
        kind: 'patient_limit_reached',
        labName: 'Test Lab A',
        person: 'Test User 1',
      });
    }
    // An hour later the same person reaches it again: in the log already, so no email.
    const again = await db.withTenant(
      { tenantId: lab, userId: desk, requestId: 'test-setup' },
      (tx) => patients.recordLimitReached(tx, lab),
    );
    expect(again).toBe(false);
    // Someone else does: another email. By searching this time.
    await saw(lab, other, PATIENTS_SHOWN_PER_HOUR - 1);
    expect((await call(other, 'POST', `/labs/${lab}/patients/search`, {})).statusCode).toBe(200);
    expect(sent()).toHaveLength(2 * admins.length);
    const reached = (await looks(lab)).filter((e) => e['action'] === 'read.patient_limit_reached');
    expect(reached.map((e) => e['who'])).toEqual([desk, other]);
  });
});

describe('changing a booking', () => {
  it('moves it, swaps tests and keeps the old ones with when they ended', async () => {
    const { add, addTest, desk, url, lab } = await setUp();
    const [a, b] = [await addTest('TST-1'), await addTest('TST-2')];
    const id = await add({ tests: [a] });
    const body = { date: '2099-02-01', time: '08:00', tests: [b], notes: 'Synthetic', version: 1 };
    const r = await call(desk, 'PUT', `${url}/${id}`, body);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ date: '2099-02-01', time: '08:00', version: 2 });
    expect(r.json<Booking>().tests.map((t) => t.id)).toEqual([b]);
    const items = await asOwner(
      lab,
      sql`SELECT catalog_item_id AS id, ended_at IS NULL AS now FROM app.booking_items ORDER BY now`,
    );
    expect(items).toEqual([
      { id: a, now: false },
      { id: b, now: true },
    ]);
    expect(code(await call(desk, 'PUT', `${url}/${id}`, body))).toBe('VERSION_CONFLICT');
  });

  it('may keep a time that has passed and a test no longer offered, not pick new ones', async () => {
    const { add, addTest, desk, url, lab } = await setUp();
    const old = await addTest('TST-1');
    const id = await add({ tests: [old] });
    await asOwner(
      lab,
      sql`UPDATE app.bookings SET scheduled_at = '2026-01-01T06:30:00Z' WHERE id = ${id}`,
    );
    await asOwner(lab, sql`UPDATE app.catalog_items SET deactivated_at = now() WHERE id = ${old}`);
    const body = { date: '2026-01-01', time: '09:30', tests: [old], notes: 'Late', version: 1 };
    const r = await call(desk, 'PUT', `${url}/${id}`, body);
    expect(r.statusCode, r.body).toBe(200);
    const moved = await call(desk, 'PUT', `${url}/${id}`, { ...body, version: 2, time: '09:31' });
    expect(pointers(moved)).toEqual([['/body/date', 'past']]);
  });
});

describe('arriving and cancelling (REQ-PAT-08)', () => {
  it('goes one way, once, and says who and when', async () => {
    const { add, desk, url, lab } = await setUp();
    const came = await add();
    const off = await add();
    const act = (id: string, what: string, body: object = {}) =>
      call(desk, 'POST', `${url}/${id}/${what}`, body);
    expect((await act(came, 'arrive')).json()).toMatchObject({ status: 'arrived', version: 2 });
    expect((await act(off, 'cancel', { reason: 'x' })).statusCode).toBe(400);
    expect((await act(off, 'cancel', { reason: 'Synthetic reason' })).json()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Synthetic reason',
    });
    for (const id of [came, off]) {
      expect(code(await act(id, 'arrive'))).toBe('BOOKING_STATE_CONFLICT');
      expect(code(await act(id, 'cancel', { reason: 'Again' }))).toBe('BOOKING_STATE_CONFLICT');
      const change = { date: '2099-03-01', time: '10:00', tests: [], notes: null, version: 2 };
      expect(code(await call(desk, 'PUT', `${url}/${id}`, change))).toBe('BOOKING_STATE_CONFLICT');
    }
    const kept = await asOwner(
      lab,
      sql`SELECT arrived_by, cancelled_by, arrived_at IS NOT NULL AS came FROM app.bookings
           ORDER BY arrived_at NULLS LAST`,
    );
    expect(kept).toEqual([
      { arrived_by: desk, cancelled_by: null, came: true },
      { arrived_by: null, cancelled_by: desk, came: false },
    ]);
    const changes = await asOwner(
      lab,
      sql`SELECT changes->'status' AS status FROM audit.audit_events
           WHERE entity_type = 'bookings' AND action = 'update' AND entity_id = ${came}`,
    );
    expect(changes).toEqual([{ status: ['scheduled', 'arrived'] }]);
  });

  it('lets one of two people at once through', async () => {
    const { add, desk, url } = await setUp();
    const id = await add();
    const both = await Promise.all([
      call(desk, 'POST', `${url}/${id}/arrive`, {}),
      call(desk, 'POST', `${url}/${id}/cancel`, { reason: 'Synthetic reason' }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('does not open a deactivated patient, whose booking can still be cancelled', async () => {
    const { add, desk, url, lab, patientId } = await setUp();
    const id = await add();
    await call(desk, 'POST', `/labs/${lab}/patients/${patientId}/deactivate`, {
      reason: 'mistake',
    });
    expect(code(await call(desk, 'POST', `${url}/${id}/arrive`, {}))).toBe('PATIENT_DEACTIVATED');
    const off = await call(desk, 'POST', `${url}/${id}/cancel`, { reason: 'Synthetic reason' });
    expect(off.statusCode).toBe(200);
  });
});

describe('who may', () => {
  it('everyone reads, five roles change, and a suspended lab only reads', async () => {
    const { lab, url, book, list, add } = await setUp();
    const id = await add();
    for (const [role, may] of [
      ['lab_admin', true],
      ['lab_manager', true],
      ['pathologist', true],
      ['lab_technician', true],
      ['finance_officer', false],
      ['auditor', false],
    ] as const) {
      const who = await join(lab, role);
      expect((await list('2099-01-31', '2099-01-31', who)).data.length, role).toBeGreaterThan(0);
      expect((await book({}, newKey(), who)).statusCode, role).toBe(may ? 201 : 403);
      if (may) continue;
      for (const what of ['arrive', 'cancel']) {
        const r = await call(who, 'POST', `${url}/${id}/${what}`, { reason: 'Synthetic reason' });
        expect(r.statusCode, `${role} ${what}`).toBe(403);
      }
    }
    // Every look at the list is recorded, an Auditor's too (SEC-C-74).
    const seen = await asOwner(
      lab,
      sql`SELECT count(*)::int AS n FROM audit.audit_events WHERE action = 'read.list_bookings'`,
    );
    expect(seen).toEqual([{ n: 6 }]);
    await asOwner(lab, sql`UPDATE app.tenants SET status = 'suspended' WHERE id = ${lab}`);
    // Only Lab Admins can still open it.
    const admin = await join(lab, 'lab_admin');
    expect((await list('2099-01-31', '2099-01-31', admin)).data.length).toBeGreaterThan(0);
    expect((await book({}, newKey(), admin)).statusCode).toBe(403);
  });
});

describe('the database holds the rules by itself', () => {
  it('refuses what the API would never send', async () => {
    const { lab, add, addTest, desk, url } = await setUp();
    const test = await addTest('TST-1');
    const id = await add({ tests: [test] });
    const refused = async (rule: string, query: SQL) => {
      await expect(asOwner(lab, query), rule).rejects.toMatchObject({
        cause: { constraint: rule },
      });
    };
    await refused(
      'bookings_step',
      sql`UPDATE app.bookings SET status = 'completed',
      arrived_at = now(), arrived_by = ${desk}`,
    );
    await refused('bookings_arrived', sql`UPDATE app.bookings SET status = 'arrived'`);
    await refused(
      'bookings_cancelled',
      sql`UPDATE app.bookings SET status = 'cancelled',
      cancelled_at = now(), cancelled_by = ${desk}`,
    );
    await refused('bookings_fixed', sql`UPDATE app.bookings SET booked_by = ${randomUUID()}`);
    await call(desk, 'POST', `${url}/${id}/cancel`, { reason: 'Synthetic reason' });
    await refused('bookings_step', sql`UPDATE app.bookings SET cancel_reason = 'Another'`);
    await refused(
      'bookings_step',
      sql`UPDATE app.bookings SET status = 'scheduled',
      cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL`,
    );
    await refused('bookings_step', sql`UPDATE app.booking_items SET ended_at = now()`);
  });
});
