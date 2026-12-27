// Patients and the privacy notice against Postgres (P1-05a). REQ-PAT-01 to 04
// and 06, REQ-CMP-01, SEC-B-03, SEC-B-06, SEC-B-15, D-30, D-47, D-87, D-105.
// Synthetic people only (D-45, D-73).
import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HEADERS, PATIENTS_SHOWN_PER_HOUR, type RoleKey } from '@labflow/contracts';
import { createDatabase, patients, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { initialsOf } from '../../src/routes/patients.js';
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

const SECTIONS = {
  whoWeAre: 'Synthetic one',
  whatWeCollect: 'Synthetic two',
  whoSees: 'Synthetic three',
  providerLine: 'Synthetic line about who gets results back',
  howLong: 'Synthetic four',
  yourRights: 'Synthetic five',
};
const PERSON = {
  fullName: 'Test Patient One',
  sex: 'female',
  birth: { kind: 'date', date: '1990-05-17' },
  phone: '0700 000 001',
  email: null,
  residence: 'Test Estate, Test Town',
  nextOfKin: null,
  identity: null,
  usualPayer: null,
  privacyNotice: 1,
};

async function publish(admin: string, lab: string): Promise<void> {
  const url = `/labs/${lab}/settings/privacy-notice`;
  const draft = await call(admin, 'PUT', `${url}/draft`, { version: 0, sections: SECTIONS });
  expect(draft.statusCode, draft.body).toBe(200);
  expect((await call(admin, 'POST', `${url}/publish`, { version: 1 })).statusCode).toBe(200);
}
async function setUp() {
  const lab = await newLab();
  const admin = await join(lab, 'lab_admin');
  const desk = await join(lab, 'receptionist');
  const prefix = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join('');
  await asOwner(
    lab,
    sql`INSERT INTO app.lab_numbering_settings (tenant_id, patient_prefix, updated_by)
        VALUES (${lab}, ${prefix}, ${admin})`,
  );
  await publish(admin, lab);
  const register = (body: object = {}, key = newKey(), as = desk) =>
    call(as, 'POST', `/labs/${lab}/patients`, { ...PERSON, ...body }, key);
  const add = async (body: object = {}) => {
    const r = await register(body);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string; patientNumber: string }>();
  };
  const search = async (body: object = {}, as = desk) => {
    const r = await call(as, 'POST', `/labs/${lab}/patients/search`, body);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<{ data: { id: string; fullName: string }[]; total: number }>();
  };
  const one = (id: string, as = desk) => call(as, 'GET', `/labs/${lab}/patients/${id}`);
  return { lab, admin, desk, prefix, register, add, search, one };
}
const reads = (lab: string) =>
  asOwner(
    lab,
    sql`SELECT action, entity_type, entity_id, actor_user_id, changes FROM audit.audit_events
         WHERE action LIKE 'read.%' ORDER BY id`,
  );

beforeAll(async () => {
  db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  app = buildApp({
    database: db,
    identity: testIdentity(db),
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

describe('the privacy notice (REQ-PAT-02, D-87)', () => {
  it('starts from our words, is a draft until published, and never changes after', async () => {
    const lab = await newLab();
    const admin = await join(lab, 'lab_admin');
    const url = `/labs/${lab}/settings/privacy-notice`;
    const put = (version: number, sections: object = SECTIONS) =>
      call(admin, 'PUT', `${url}/draft`, { version, sections });
    const empty = (await call(admin, 'GET', url)).json<{
      live: null;
      draft: null;
      template: typeof SECTIONS;
    }>();
    expect(empty).toMatchObject({ live: null, draft: null });
    expect(empty.template.whoWeAre).toContain('Test Lab A');
    // Our own words pass our own rules.
    expect((await put(0, empty.template)).statusCode).toBe(200);
    expect(code(await put(0))).toBe('VERSION_CONFLICT');
    expect((await put(1)).json()).toMatchObject({
      live: null,
      draft: { version: 2, sections: SECTIONS },
    });
    expect(code(await call(admin, 'POST', `${url}/publish`, { version: 1 }))).toBe(
      'VERSION_CONFLICT',
    );
    expect((await call(admin, 'POST', `${url}/publish`, { version: 2 })).json()).toMatchObject({
      live: { number: 1, sections: SECTIONS, publishedBy: 'Test User 1' },
      draft: null,
    });
    // The next draft leaves the live one alone.
    const next = { ...SECTIONS, howLong: 'Synthetic new words' };
    expect((await put(0, next)).json()).toMatchObject({
      live: { number: 1, sections: SECTIONS },
      draft: { version: 1, sections: next },
    });
    await expect(
      asOwner(lab, sql`UPDATE app.privacy_notices SET how_long = 'x' WHERE number = 1`),
    ).rejects.toMatchObject({ cause: { constraint: 'privacy_notices_fixed' } });
  });

  it('never loses the line about who gets results back, and only an admin changes it', async () => {
    const { lab, admin, desk } = await setUp();
    const url = `/labs/${lab}/settings/privacy-notice/draft`;
    for (const providerLine of ['', '   ', 'short']) {
      const r = await call(admin, 'PUT', url, { version: 0, sections: { ...SECTIONS, providerLine } }); // prettier-ignore
      expect(r.json()).toMatchObject({ errors: [{ pointer: '/body/sections/providerLine' }] });
    }
    expect(code(await call(desk, 'PUT', url, { version: 0, sections: SECTIONS }))).toBe(
      'FORBIDDEN',
    );
  });
});

describe('registering a patient (REQ-PAT-01, REQ-PAT-02)', () => {
  it('gives the next patient ID and keeps what was typed', async () => {
    const { lab, desk, prefix, add, one } = await setUp();
    const form = await call(desk, 'GET', `/labs/${lab}/patient-form`);
    expect(form.json()).toMatchObject({
      nextNumber: `${prefix}-0001`,
      notice: { number: 1, sections: SECTIONS },
    });
    const full = {
      email: 'Patient1@Example.test',
      nextOfKin: { name: 'Test Kin', relation: 'sibling', phone: '+254 700 000 002' },
      identity: { type: 'passport', number: 'TEST-0001' },
    };
    const { id, patientNumber } = await add(full);
    expect(patientNumber).toBe(`${prefix}-0001`);
    expect((await one(id)).json()).toMatchObject({
      patientNumber,
      fullName: 'Test Patient One',
      sex: 'female',
      dateOfBirth: '1990-05-17',
      age: { unit: 'years', estimated: false },
      phone: '+254700000001',
      email: 'patient1@example.test',
      residence: 'Test Estate, Test Town',
      nextOfKin: { name: 'Test Kin', relation: 'sibling', phone: '+254700000002' },
      identity: { type: 'passport', number: 'TEST-0001' },
      privacyNotice: { number: 1 },
      registeredBy: 'Test User 1',
      deactivated: null,
      version: 1,
    });
    expect((await add()).patientNumber).toBe(`${prefix}-0002`);
  });

  it('takes an age when nobody knows the date, and shows it as an estimate', async () => {
    const { add, one } = await setUp();
    for (const [value, unit, shown] of [
      [8, 'months', { value: 8, unit: 'months' }],
      [34, 'years', { value: 34, unit: 'years' }],
      [1, 'years', { value: 12, unit: 'months' }],
      [0, 'months', { value: 0, unit: 'months' }],
    ] as const) {
      const { id } = await add({ birth: { kind: 'age', value, unit } });
      expect((await one(id)).json()).toMatchObject({
        dateOfBirth: null,
        age: { ...shown, estimated: true },
      });
    }
  });

  it('refuses a birth in the future and gives the number back', async () => {
    const { prefix, register, add } = await setUp();
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    for (const date of [tomorrow, '1700-01-01']) {
      const r = await register({ birth: { kind: 'date', date } });
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ errors: [{ pointer: '/body/birth' }] });
    }
    expect((await add()).patientNumber).toBe(`${prefix}-0001`);
  });

  it.each([
    ['/body/phone', { phone: '12345' }],
    ['/body/fullName', { fullName: '  ' }],
    ['/body/residence', { residence: '' }],
    ['/body/sex', { sex: 'unknown' }],
    ['/body/nextOfKin/relation', { nextOfKin: { name: 'Test Kin', phone: null } }],
    ['/body/identity/number', { identity: { type: 'passport', number: '' } }],
    ['/body/privacyNotice', { privacyNotice: undefined }],
  ])('refuses a wrong %s', async (pointer, body) => {
    const { register } = await setUp();
    const r = await register(body);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ errors: [{ pointer }] });
  });

  it('is saved once for one key, and the kept answer holds nothing about the person', async () => {
    const { lab, register, search } = await setUp();
    const key = newKey();
    const [a, b] = await Promise.all([register({}, key), register({}, key)]);
    expect(a.json()).toEqual(b.json());
    expect((await search()).total).toBe(1);
    const kept = await asOwner(lab, sql`SELECT response::text AS body FROM app.idempotency_keys`);
    expect(JSON.stringify(kept)).not.toMatch(/Test Patient|700000001|Estate/);
  });

  it('needs an active lab, a prefix and the live notice (D-30, D-35)', async () => {
    const pending = await newLab('pending_review');
    const admin = await join(pending, 'lab_admin');
    const to = (lab: string, by: string, body: object = PERSON) =>
      call(by, 'POST', `/labs/${lab}/patients`, body, newKey());
    await publish(admin, pending);
    expect(code(await to(pending, admin))).toBe('LAB_NOT_VERIFIED');

    const lab = await newLab();
    const other = await join(lab, 'lab_admin');
    const form = await call(other, 'GET', `/labs/${lab}/patient-form`);
    expect(form.json()).toEqual({ nextNumber: null, notice: null });
    expect(code(await to(lab, other))).toBe('PRIVACY_NOTICE_MISSING');
    await publish(other, lab);
    expect(code(await to(lab, other))).toBe('PREFIX_MISSING');

    const ready = await setUp();
    const url = `/labs/${ready.lab}/settings/privacy-notice`;
    await call(ready.admin, 'PUT', `${url}/draft`, { version: 0, sections: SECTIONS });
    await call(ready.admin, 'POST', `${url}/publish`, { version: 1 });
    expect(code(await ready.register())).toBe('PRIVACY_NOTICE_CHANGED');
    expect((await ready.register({ privacyNotice: 2 })).statusCode).toBe(201);
  });

  it('holds in the database too', async () => {
    const { lab, admin, add } = await setUp();
    const { id } = await add();
    const insert = (into: string, notice: SQL) =>
      asOwner(
        into,
        sql`INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date,
              birth_estimated, sex, phone, residence, privacy_notice_id, registered_by)
            VALUES (${into}, 'TST-9999', 'Test Patient', '1990-01-01', false, 'other',
              '+254700000009', 'Test Town', ${notice}, ${admin})`,
      );
    const liveOne = sql`(SELECT n.id FROM app.privacy_notices n WHERE n.published_at IS NOT NULL)`;
    await asOwner(lab, sql`UPDATE app.tenants SET status = 'pending_review' WHERE id = ${lab}`);
    await expect(insert(lab, liveOne)).rejects.toMatchObject({
      cause: { constraint: 'patients_lab_active' },
    });
    await asOwner(lab, sql`UPDATE app.tenants SET status = 'active' WHERE id = ${lab}`);
    await call(admin, 'PUT', `/labs/${lab}/settings/privacy-notice/draft`, { version: 0, sections: SECTIONS }); // prettier-ignore
    await expect(
      insert(lab, sql`(SELECT n.id FROM app.privacy_notices n WHERE n.published_at IS NULL)`),
    ).rejects.toMatchObject({ cause: { constraint: 'patients_notice_published' } });
    for (const change of [
      sql`patient_number = 'TST-0000'`,
      sql`registered_by = gen_random_uuid()`,
      sql`privacy_notice_given_at = now() - interval '1 year'`,
    ]) {
      await expect(
        asOwner(lab, sql`UPDATE app.patients SET ${change} WHERE id = ${id}`),
      ).rejects.toMatchObject({ cause: { constraint: 'patients_registration_fixed' } });
    }
    // No role the API uses can delete a patient (REQ-PAT-06).
    const [may] = await asOwner(
      lab,
      sql`SELECT has_table_privilege('labflow_app', 'app.patients', 'DELETE') AS remove`,
    );
    expect(may).toEqual({ remove: false });
  });
});

describe('finding patients (REQ-PAT-04, SEC-B-06)', () => {
  it('matches words of the name in any order, without case or accents', async () => {
    const { add, search } = await setUp();
    const { id } = await add({ fullName: 'Tëst Nyaguthĩ Sample' });
    await add({ fullName: 'Test Other' });
    for (const term of ['nyaguthi', 'SAMPLE test', 'Nyaguthĩ', 'guth']) {
      expect(
        (await search({ term })).data.map((p) => p.id),
        term,
      ).toEqual([id]);
    }
    expect((await search({ term: 'test' })).total).toBe(2);
    // Nothing typed is a wildcard.
    for (const term of ['%', '_', 'te%t', "'"]) expect((await search({ term })).total).toBe(0);
  });

  it('matches a phone however it is written, and a patient ID', async () => {
    const { add, search } = await setUp();
    const a = await add({ phone: '0712 000 345' });
    await add({ phone: '0733 111 222' });
    for (const term of [
      '0712000345',
      '+254 712 000 345',
      '254712000345',
      '712 000',
      a.patientNumber.toLowerCase(),
    ]) {
      // prettier-ignore
      expect((await search({ term })).data.map((p) => p.id), term).toEqual([a.id]);
    }
  });

  it('never finds anyone by identity number, email or next of kin (D-105)', async () => {
    const { add, search } = await setUp();
    await add({
      email: 'findme@example.test',
      identity: { type: 'national_id', number: '99887766' },
      nextOfKin: { name: 'Findme Kin', relation: 'child', phone: '0799 888 777' },
    });
    for (const term of ['99887766', 'findme', '0799888777']) {
      expect((await search({ term })).total, term).toBe(0);
    }
  });

  it('shows 25 a page, newest first, and hides deactivated ones', async () => {
    const { lab, desk, add, search } = await setUp();
    for (let i = 0; i < 27; i += 1) await add({ fullName: `Test Patient ${String(i)}` });
    const [first, second] = [await search(), await search({ page: 2 })];
    expect([first.data.length, second.data.length, first.total]).toEqual([25, 2, 27]);
    expect(first.data[0]?.fullName).toBe('Test Patient 26');
    const gone = first.data[0]?.id ?? '';
    await call(desk, 'POST', `/labs/${lab}/patients/${gone}/deactivate`, { reason: 'mistake' });
    expect((await search()).total).toBe(26);
    expect((await search({ includeDeactivated: true })).total).toBe(27);
  });

  it('warns about the same phone, or the same name and birthday, with initials only', async () => {
    const { lab, desk, add } = await setUp();
    const a = await add();
    const similar = async (body: object) => {
      const r = await call(desk, 'POST', `/labs/${lab}/patients/similar`, body);
      expect(r.body).not.toContain('Patient');
      return r.json<{ data: object[] }>().data;
    };
    expect(await similar({ phone: '+254700000001' })).toMatchObject([
      { id: a.id, initials: 'T. P. O.', match: 'phone' },
    ]);
    expect(await similar({ fullName: 'test patient ONE', birthDate: '1990-05-17' })).toMatchObject([
      { id: a.id, match: 'name' },
    ]);
    expect(await similar({ fullName: 'Test Patient One' })).toEqual([]);
    expect(await similar({ phone: '07' })).toEqual([]);
    expect(await similar({ phone: '0700000001', exceptId: a.id })).toEqual([]);
    expect(initialsOf('  ')).toBe('');
  });
});

describe('changing a patient (REQ-PAT-03, REQ-PAT-06)', () => {
  it('changes only what is sent, and the audit log has before and after', async () => {
    const { lab, desk, add, one } = await setUp();
    const { id } = await add({ identity: { type: 'passport', number: 'TEST-1' } });
    const patch = (body: object) => call(desk, 'PATCH', `/labs/${lab}/patients/${id}`, body);
    const r = await patch({ version: 1, residence: 'Another Town', identity: null });
    expect(r.json()).toMatchObject({
      residence: 'Another Town',
      identity: null,
      usualPayer: null,
      fullName: 'Test Patient One',
      version: 2,
    });
    expect(code(await patch({ version: 1, residence: 'Lost' }))).toBe('VERSION_CONFLICT');
    expect((await patch({ version: 2, patientNumber: 'X-1' })).statusCode).toBe(400);
    expect((await one(id)).json()).toMatchObject({ version: 2 });
    const [event] = await asOwner(
      lab,
      sql`SELECT changes->'residence' AS residence FROM audit.audit_events
           WHERE entity_id = ${id} AND action = 'update'`,
    );
    expect(event).toEqual({ residence: ['Test Estate, Test Town', 'Another Town'] });
  });

  it('deactivates with a reason, and only a Lab Admin brings back', async () => {
    const { lab, admin, desk, add, one } = await setUp();
    const { id } = await add();
    const url = `/labs/${lab}/patients/${id}`;
    const stop = (body: object) => call(desk, 'POST', `${url}/deactivate`, body);
    expect((await stop({ reason: 'other' })).json()).toMatchObject({
      errors: [{ pointer: '/body/note' }],
    });
    expect((await stop({ reason: 'other', note: 'Synthetic note' })).json()).toMatchObject({
      deactivated: { reason: 'other', note: 'Synthetic note' },
    });
    expect(code(await stop({ reason: 'duplicate' }))).toBe('PATIENT_STATE_CONFLICT');
    expect(code(await call(desk, 'PATCH', url, { version: 2, sex: 'male' }))).toBe(
      'PATIENT_STATE_CONFLICT',
    );
    expect(code(await call(desk, 'POST', `${url}/reactivate`, {}))).toBe('FORBIDDEN');
    expect((await call(admin, 'POST', `${url}/reactivate`, {})).statusCode).toBe(200);
    expect((await one(id)).json()).toMatchObject({ deactivated: null, version: 3 });
    expect(code(await call(admin, 'POST', `${url}/reactivate`, {}))).toBe('PATIENT_STATE_CONFLICT');
  });
});

describe('who sees patients, and what is recorded (REQ-CMP-01, SEC-B-15)', () => {
  it('follows the permission table', async () => {
    const { lab, add, register } = await setUp();
    const { id } = await add();
    const finance = await join(lab, 'finance_officer');
    const doctor = await join(lab, 'pathologist');
    expect(code(await register({}, newKey(), finance))).toBe('FORBIDDEN');
    expect((await call(finance, 'GET', `/labs/${lab}/patients/${id}`)).statusCode).toBe(200);
    const change = { version: 1, sex: 'male' };
    expect(code(await call(doctor, 'PATCH', `/labs/${lab}/patients/${id}`, change))).toBe(
      'FORBIDDEN',
    );
  });

  it('records every look and every search, with counts and never the words (SEC-C-71)', async () => {
    const { lab, desk, add, one, search } = await setUp();
    const { id } = await add();
    await search({ term: 'Synthetic nobody' });
    await one(id);
    const auditor = await join(lab, 'auditor');
    await search({ term: 'Test' }, auditor);
    const look = { entity_type: 'patient', entity_id: id, changes: null };
    const searched = { action: 'read.search_patients', entity_type: 'lab', entity_id: lab };
    expect(await reads(lab)).toEqual([
      { ...searched, actor_user_id: desk, changes: { shown: 0, total: 0 } },
      { ...look, action: 'read.get_patient', actor_user_id: desk },
      { ...searched, actor_user_id: auditor, changes: { shown: 1, total: 1 } },
    ]);
  });

  it('pauses the searches of one person who was shown 3,000 patients in an hour (SEC-C-71)', async () => {
    const { lab, desk, add, search } = await setUp();
    await add();
    // What 119 full pages and one of 24 leave in the log.
    const past = (user: string, shown: number) =>
      db.withTenant({ tenantId: lab, userId: user, requestId: 'test-setup' }, (tx) =>
        patients.recordSearch(tx, lab, shown, 5000),
      );
    await past(desk, PATIENTS_SHOWN_PER_HOUR - 1);
    const again = () => call(desk, 'POST', `/labs/${lab}/patients/search`, {});
    // Several at once: only the one there is room for.
    const answers = await Promise.all([again(), again(), again()]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 429, 429]);
    const refused = await again();
    expect(code(refused)).toBe('PATIENT_SEARCH_LIMIT');
    const wait = Number(refused.headers['retry-after']);
    expect(wait).toBeGreaterThan(3500);
    expect(wait).toBeLessThanOrEqual(3600);
    // A colleague goes on, and so does the same person in another lab.
    expect((await search({}, await join(lab, 'receptionist'))).total).toBe(1);
    const elsewhere = await setUp();
    const [m] = await asOwner(
      elsewhere.lab,
      sql`INSERT INTO app.memberships (tenant_id, user_id)
          VALUES (${elsewhere.lab}, ${desk}) RETURNING id`,
    );
    await asOwner(
      elsewhere.lab,
      sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
          VALUES (${elsewhere.lab}, ${String(m?.['id'])}, 'receptionist')`,
    );
    expect((await elsewhere.search({}, desk)).total).toBe(0);
  });

  it('can still search while the lab is suspended, but not change anything', async () => {
    const { lab, admin, register, search } = await setUp();
    await asOwner(lab, sql`UPDATE app.tenants SET status = 'suspended' WHERE id = ${lab}`);
    expect((await search({}, admin)).total).toBe(0);
    expect(code(await register({}, newKey(), admin))).toBe('LAB_READ_ONLY');
  });
});
