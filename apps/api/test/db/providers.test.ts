// Providers against Postgres (P1-07). REQ-PRV-01, REQ-PRV-02, REQ-PAT-01,
// security/17 section 4. Synthetic names only (D-45, D-73).
import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HEADERS, PROVIDERS_MOST, type RoleKey } from '@labflow/contracts';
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
async function newLab(): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Test Lab A', 'active')`,
  );
  return id;
}
async function join(lab: string, ...roles: RoleKey[]): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `person-${id.slice(0, 8)}@example.test`;
  await asOwner(
    lab,
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${email}, 'Test User 1', now())`,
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
  return { id, email };
}
const call = (
  user: string,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: object,
): Promise<LightMyRequestResponse> =>
  send(app, {
    method,
    url: `/api/v1${url}`,
    user,
    ...(payload ? { payload } : {}),
    headers: { [MFA_AGE_HEADER]: '0', [HEADERS.idempotencyKey]: `test-key-${randomUUID()}` },
  });
const code = (r: LightMyRequestResponse): string => r.json<{ code: string }>().code;

const ONE = {
  name: 'Test Provider 1',
  kind: 'insurance',
  contactName: 'Test Contact',
  contactPhone: '020 000 0000',
  billingEmail: 'Billing1@Example.test',
  address: 'Test Street, Test Town',
  termsDays: 60,
};
const PERSON = {
  fullName: 'Test Patient One',
  sex: 'female',
  birth: { kind: 'date', date: '1990-05-17' },
  phone: '0700 000 001',
  email: null,
  residence: 'Test Town',
  nextOfKin: null,
  identity: null,
  usualPayer: null,
  privacyNotice: 1,
};
interface Provider {
  id: string;
  version: number;
}
async function setUp() {
  const lab = await newLab();
  const admin = await join(lab, 'lab_admin');
  const finance = await join(lab, 'finance_officer');
  const desk = await join(lab, 'receptionist');
  const url = `/labs/${lab}/providers`;
  const add = async (over: object = {}): Promise<Provider> => {
    const r = await call(finance.id, 'POST', url, { ...ONE, ...over });
    expect(r.statusCode, r.body).toBe(201);
    return r.json<Provider>();
  };
  const change = (id: string, body: object, as = finance.id) =>
    call(as, 'PATCH', `${url}/${id}`, body);
  return { lab, admin, finance, desk, url, add, change };
}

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

describe('provider accounts (REQ-PRV-01)', () => {
  it('keeps what was typed, lists by name, and records who did what', async () => {
    const { lab, finance, desk, url, add, change } = await setUp();
    const one = await add();
    expect(one).toEqual({
      ...ONE,
      billingEmail: 'billing1@example.test',
      id: one.id,
      inactive: null,
      version: 1,
    });
    await add({ name: 'a test clinic', kind: 'clinic', termsDays: 30, contactPhone: null });
    expect((await call(desk.id, 'GET', url)).json()).toMatchObject({
      data: [
        { name: 'a test clinic', kind: 'clinic', termsDays: 30, active: true },
        { id: one.id, name: 'Test Provider 1', termsDays: 60 },
      ],
    });
    const saved = await change(one.id, { version: 1, termsDays: 45, address: null });
    expect(saved.json()).toMatchObject({
      name: ONE.name,
      termsDays: 45,
      address: null,
      version: 2,
    });
    expect(code(await change(one.id, { version: 1, termsDays: 10 }))).toBe('VERSION_CONFLICT');
    const [event] = await asOwner(
      lab,
      sql`SELECT actor_user_id, changes::text AS changes FROM audit.audit_events
           WHERE entity_id = ${one.id} AND action LIKE '%update%'`,
    );
    expect(event?.['actor_user_id']).toBe(finance.id);
    expect(event?.['changes']).toMatch(/terms_days/);
  });

  it('is made inactive with a reason, brought back, and never deleted', async () => {
    const { lab, desk, add, change } = await setUp();
    const { id } = await add();
    const usual = async () =>
      (await call(desk.id, 'GET', `/labs/${lab}/patient-form/providers`)).json<{ data: object[] }>()
        .data;
    expect(await usual()).toEqual([{ id, name: ONE.name, kind: ONE.kind }]);
    for (const inactive of [{}, { reason: '' }, { reason: 'x' }]) {
      expect((await change(id, { version: 1, inactive })).statusCode).toBe(400);
    }
    const off = await change(id, { version: 1, inactive: { reason: 'Synthetic reason' } });
    expect(off.json()).toMatchObject({ inactive: { reason: 'Synthetic reason' }, version: 2 });
    const { since } = off.json<{ inactive: { since: string } }>().inactive;
    expect(await usual()).toEqual([]);
    const again = await change(id, { version: 2, inactive: { reason: 'Better reason' } });
    expect(again.json()).toMatchObject({ inactive: { since, reason: 'Better reason' } });
    expect((await change(id, { version: 3, inactive: null })).json()).toMatchObject({
      inactive: null,
    });
    expect(await usual()).toHaveLength(1);
    const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test' };
    await expect(
      db.withTenant(ctx, (tx) => tx.execute(sql`DELETE FROM app.providers`)),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  it('refuses the same name for the same type, whatever the capitals', async () => {
    const { finance, url, add, change } = await setUp();
    await add();
    const same = await call(finance.id, 'POST', url, { ...ONE, name: 'TEST provider 1' });
    expect(code(same)).toBe('PROVIDER_NAME_TAKEN');
    const other = await add({ kind: 'doctor' });
    expect(code(await change(other.id, { version: 1, kind: 'insurance' }))).toBe(
      'PROVIDER_NAME_TAKEN',
    );
  });

  it.each([
    ['/body/name', { name: ' ' }],
    ['/body/kind', { kind: 'other' }],
    ['/body/termsDays', { termsDays: 0 }],
    ['/body/termsDays', { termsDays: 366 }],
    ['/body/termsDays', { termsDays: 1.5 }],
    ['/body/billingEmail', { billingEmail: 'nobody' }],
    ['/body/contactPhone', { contactPhone: 'x' }],
    ['/body/address', { address: 'Test\nTown' }],
  ])('refuses a wrong %s', async (pointer, body) => {
    const { finance, url } = await setUp();
    const r = await call(finance.id, 'POST', url, { ...ONE, ...body });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ errors: [{ pointer }] });
  });

  it('is changed by Lab Admins and Finance only', async () => {
    const { lab, admin, desk, url, add, change } = await setUp();
    const { id } = await add();
    const [manager, tech, auditor] = [
      await join(lab, 'lab_manager'),
      await join(lab, 'lab_technician'),
      await join(lab, 'auditor'),
    ];
    for (const { id: user } of [desk, manager, tech, auditor]) {
      expect(code(await call(user, 'POST', url, ONE))).toBe('FORBIDDEN');
      expect(code(await change(id, { version: 1, termsDays: 1 }, user))).toBe('FORBIDDEN');
    }
    for (const path of [url, `${url}/${id}`]) {
      for (const { id: user } of [admin, desk, manager, auditor]) {
        expect((await call(user, 'GET', path)).statusCode).toBe(200);
      }
      expect(code(await call(tech.id, 'GET', path))).toBe('FORBIDDEN');
    }
    expect((await change(id, { version: 1, termsDays: 1 }, admin.id)).statusCode).toBe(200);
  });

  it('stops at the most a list can hold', async () => {
    const { lab, finance, url } = await setUp();
    await asOwner(
      lab,
      sql`INSERT INTO app.providers (tenant_id, name, kind, terms_days, created_by)
          SELECT ${lab}, 'Test ' || n, 'doctor', 30, ${finance.id}
            FROM generate_series(1, ${PROVIDERS_MOST}::int) n`,
    );
    expect(code(await call(finance.id, 'POST', url, ONE))).toBe('PROVIDERS_FULL');
  });
});

describe('a new billing email (security/17)', () => {
  it('is told to every active Lab Admin and Finance Officer, without the addresses', async () => {
    const { lab, admin, finance, add, change } = await setUp();
    const both = await join(lab, 'lab_admin', 'finance_officer');
    const gone = await join(lab, 'finance_officer');
    await asOwner(
      lab,
      sql`UPDATE app.memberships SET status = 'suspended', suspended_at = now()
           WHERE user_id = ${gone.id}`,
    );
    const from = identity.email.sent.length;
    const { id } = await add();
    // The same address, other fields, and a lost race tell nobody.
    await change(id, { version: 1, billingEmail: ' BILLING1@example.test', termsDays: 30 });
    await change(id, { version: 1, billingEmail: 'lost@example.test' });
    expect(identity.email.sent).toHaveLength(from);

    expect(
      (await change(id, { version: 2, billingEmail: 'billing2@example.test' })).statusCode,
    ).toBe(200);
    const sent = identity.email.sent.slice(from);
    expect(sent.map((m) => m.to).sort()).toEqual([admin, finance, both].map((p) => p.email).sort());
    for (const m of sent) {
      expect(m).toMatchObject({
        kind: 'provider_email_changed',
        labName: 'Test Lab A',
        providerName: ONE.name,
        changedBy: 'Test User 1',
        // security/50: so whoever reads it sees a wrong one.
        from: 'billing1@example.test',
        now: 'billing2@example.test',
      });
    }
    // Taking it away counts too.
    await change(id, { version: 3, billingEmail: null });
    expect(identity.email.sent).toHaveLength(from + 6);
  });

  it('needs a fresh code from someone with two-step sign in on (SEC-C-76)', async () => {
    const { lab, finance, url, add } = await setUp();
    const { id } = await add();
    const from = identity.email.sent.length;
    const later = (body: object) =>
      send(app, {
        method: 'PATCH',
        url: `/api/v1${url}/${id}`,
        user: finance.id,
        payload: body,
        headers: { [MFA_AGE_HEADER]: '3600' },
      });
    await asOwner(
      lab,
      sql`INSERT INTO identity.mfa_factors (user_id, secret_enc, key_id, enabled_at)
          VALUES (${finance.id}, repeat('A', 60), 'test', now())`,
    );
    for (const billingEmail of ['billing2@example.test', null]) {
      expect(code(await later({ version: 1, billingEmail }))).toBe('MFA_REQUIRED');
    }
    expect(identity.email.sent).toHaveLength(from);
    // Anything else, with the address as it was, needs none.
    const same = await later({ version: 1, billingEmail: 'billing1@example.test', termsDays: 45 });
    expect(same.statusCode, same.body).toBe(200);
    await asOwner(
      lab,
      sql`UPDATE identity.mfa_factors SET enabled_at = NULL WHERE user_id = ${finance.id}`,
    );
    const without = await later({ version: 2, billingEmail: 'billing2@example.test' });
    expect(without.statusCode, without.body).toBe(200);
  });
});

describe('who usually pays for a patient (REQ-PRV-02, REQ-PAT-01)', () => {
  async function withPatients() {
    const all = await setUp();
    const { lab, desk } = all;
    await asOwner(
      lab,
      sql`INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
            provider_line, how_long, your_rights, updated_by, published_at, published_by)
          VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about results', 'x', 'x', ${lab},
            now(), ${lab})`,
    );
    // Unique across labs, so all five letters are drawn.
    const prefix = Array.from(
      { length: 5 },
      () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[randomInt(26)],
    ).join('');
    await asOwner(
      lab,
      sql`INSERT INTO app.lab_numbering_settings (tenant_id, patient_prefix, updated_by)
          VALUES (${lab}, ${prefix}, ${lab})`,
    );
    const register = (usualPayer: object | null) =>
      call(desk.id, 'POST', `/labs/${lab}/patients`, { ...PERSON, usualPayer });
    const patient = (id: string) => `/labs/${lab}/patients/${id}`;
    return { ...all, register, patient };
  }

  it('is cash, or a provider with its own number for them', async () => {
    const { lab, desk, add, register, patient } = await withPatients();
    const { id: providerId } = await add();
    const cash = (await register(null)).json<{ id: string }>();
    expect((await call(desk.id, 'GET', patient(cash.id))).json()).toMatchObject({
      usualPayer: null,
    });
    const r = await register({ providerId, memberNumber: 'TEST-0001' });
    expect(r.statusCode, r.body).toBe(201);
    const url = patient(r.json<{ id: string }>().id);
    // A technician holds no providers.read, and still sees who pays (W-04).
    const tech = await join(lab, 'lab_technician');
    expect((await call(tech.id, 'GET', url)).json()).toMatchObject({
      usualPayer: {
        providerId,
        name: ONE.name,
        kind: 'insurance',
        active: true,
        memberNumber: 'TEST-0001',
      },
    });
    const back = await call(desk.id, 'PATCH', url, { version: 1, usualPayer: null });
    expect(back.json()).toMatchObject({ usualPayer: null, version: 2 });
    // The provider's number is never searched, like the ID number.
    const found = await call(desk.id, 'POST', `/labs/${lab}/patients/search`, {
      term: 'TEST-0001',
    });
    expect(found.json()).toMatchObject({ total: 0 });
  });

  it('takes only an active provider of this lab, and keeps one that went inactive', async () => {
    const { lab, desk, add, change, register, patient } = await withPatients();
    const elsewhere = await (await setUp()).add();
    const wrong = { errors: [{ pointer: '/body/usualPayer/providerId' }] };
    for (const providerId of [elsewhere.id, randomUUID()]) {
      const r = await register({ providerId, memberNumber: null });
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject(wrong);
    }
    const { id: providerId } = await add();
    const r = await register({ providerId, memberNumber: null });
    const url = patient(r.json<{ id: string }>().id);
    await change(providerId, { version: 1, inactive: { reason: 'Synthetic reason' } });
    expect((await register({ providerId, memberNumber: null })).json()).toMatchObject(wrong);
    const kept = await call(desk.id, 'PATCH', url, {
      version: 1,
      usualPayer: { providerId, memberNumber: 'TEST-0002' },
    });
    expect(kept.json()).toMatchObject({
      usualPayer: { active: false, memberNumber: 'TEST-0002' },
    });
    const moved = await call(desk.id, 'PATCH', url, { version: 2, usualPayer: null });
    expect(moved.statusCode).toBe(200);
    const again = { version: 3, usualPayer: { providerId, memberNumber: null } };
    expect((await call(desk.id, 'PATCH', url, again)).json()).toMatchObject(wrong);
    // The database holds both rules by itself.
    await expect(
      asOwner(lab, sql`UPDATE app.patients SET usual_provider_id = ${providerId}`),
    ).rejects.toMatchObject({ cause: { constraint: 'patients_provider_active' } });
    await expect(
      asOwner(lab, sql`UPDATE app.patients SET usual_provider_id = ${elsewhere.id}`),
    ).rejects.toMatchObject({ cause: { constraint: 'patients_usual_provider_fk' } });
  });
});
