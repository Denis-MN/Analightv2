// Lab settings, Payments and Security, against Postgres (P1-02a). REQ-SET-03,
// SET-08, REQ-ACC-16, SEC-B-17, SEC-B-27, CTL-52, CTL-84. Synthetic data only.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoleKey } from '@labflow/contracts';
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

interface Person {
  readonly id: string;
  readonly email: string;
}
async function join(lab: string, name: string, ...roles: RoleKey[]): Promise<Person> {
  const id = randomUUID();
  const email = `person-${id.slice(0, 8)}@example.test`;
  await asOwner(
    lab,
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${email}, ${name}, now())`,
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
async function newLab(status = 'active'): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Test Lab A', ${status}::app.tenant_status)`,
  );
  return id;
}

/** mfa: seconds since the last code. 'none': no two-step sign in. */
const call = (
  as: Person,
  method: 'GET' | 'PUT',
  url: string,
  payload?: object,
  mfa = '0',
): Promise<LightMyRequestResponse> =>
  send(app, {
    method,
    url: `/api/v1${url}`,
    user: as.id,
    ...(payload ? { payload } : {}),
    headers: mfa === 'none' ? {} : { [MFA_AGE_HEADER]: mfa },
  });
const code = (r: LightMyRequestResponse): string => r.json<{ code: string }>().code;

const FIXED = {
  mpesa: {
    kind: 'paybill',
    number: '000000',
    reference: { kind: 'fixed', account: 'TEST 1' },
  },
  bank: { name: 'Test Bank', branch: null, accountName: 'Test Lab A', accountNumber: '000-000' },
};
const TILL = { mpesa: { kind: 'till', number: '00000' }, bank: null };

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

describe.each(['payments', 'security'] as const)('who may use Settings, %s', (page) => {
  const body =
    page === 'payments'
      ? { version: 0, ...TILL }
      : { version: 0, idleMinutes: 10, requireMfa: false };

  it('Lab Admins change it with a fresh code, Auditors read it, nobody else sees it', async () => {
    const lab = await newLab();
    const url = `/labs/${lab}/settings/${page}`;
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const auditor = await join(lab, 'Test User 2', 'auditor');
    const others = await join(
      lab,
      'Test User 3',
      'lab_manager',
      'pathologist',
      'lab_technician',
      'finance_officer',
      'receptionist',
    );
    const stranger = await join(await newLab(), 'Test User 4', 'lab_admin');
    expect((await call(auditor, 'GET', url)).statusCode).toBe(200);
    expect(code(await call(auditor, 'PUT', url, body))).toBe('FORBIDDEN');
    expect(code(await call(others, 'GET', url))).toBe('FORBIDDEN');
    expect(code(await call(others, 'PUT', url, body))).toBe('FORBIDDEN');
    expect(code(await call(stranger, 'GET', url))).toBe('LAB_NOT_FOUND');
    expect(code(await call(stranger, 'PUT', url, body))).toBe('LAB_NOT_FOUND');
    expect((await send(app, { method: 'GET', url: `/api/v1${url}` })).statusCode).toBe(401);
    expect(code(await call(admin, 'PUT', url, body, '901'))).toBe('MFA_REQUIRED');
    expect((await call(admin, 'GET', url)).json()).toMatchObject({
      version: 0,
      changedAt: null,
      changedBy: null,
    });
    expect((await call(admin, 'PUT', url, body)).statusCode).toBe(200);
  });

  it('keeps the first of two saves, and says who saved it', async () => {
    const lab = await newLab();
    const url = `/labs/${lab}/settings/${page}`;
    const one = await join(lab, 'Test User 1', 'lab_admin');
    const two = await join(lab, 'Test User 2', 'lab_admin');
    const both = await Promise.all([call(one, 'PUT', url, body), call(two, 'PUT', url, body)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const next =
      page === 'payments'
        ? { version: 1, ...FIXED }
        : { version: 1, idleMinutes: 5, requireMfa: false };
    const saved = await call(two, 'PUT', url, next);
    expect(saved.json()).toMatchObject({ version: 2, changedBy: 'Test User 2' });
    expect(code(await call(one, 'PUT', url, next))).toBe('VERSION_CONFLICT');
  });
});

describe('payment details (REQ-SET-03, SEC-B-27)', () => {
  it('saves each way to pay, and records old and new in the audit log', async () => {
    const lab = await newLab();
    const url = `/labs/${lab}/settings/payments`;
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const bodies = [
      FIXED,
      TILL,
      { ...FIXED, mpesa: { ...FIXED.mpesa, reference: { kind: 'patient_id' } }, bank: null },
      { ...FIXED, mpesa: { kind: 'none' } },
      { mpesa: { kind: 'none' }, bank: null },
    ];
    for (const [version, body] of bodies.entries()) {
      const r = await call(admin, 'PUT', url, { version, ...body });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toMatchObject({ version: version + 1, ...body });
      expect((await call(admin, 'GET', url)).json()).toEqual(r.json());
    }
    const events = await asOwner(
      lab,
      sql`SELECT actor_user_id, changes FROM audit.audit_events
           WHERE entity_type = 'lab_payment_settings' ORDER BY seq`,
    );
    expect(events).toHaveLength(bodies.length);
    expect(events[1]).toMatchObject({
      actor_user_id: admin.id,
      changes: { mpesa_number: ['000000', '00000'], bank_name: ['Test Bank', null] },
    });
  });

  it('refuses half filled or odd details', async () => {
    const lab = await newLab();
    const url = `/labs/${lab}/settings/payments`;
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const paybill = FIXED.mpesa;
    const bad: [string, object][] = [
      ['/body/mpesa/number', { ...TILL, mpesa: { kind: 'till', number: '12a45' } }],
      ['/body/mpesa/number', { ...TILL, mpesa: { ...paybill, number: '1234' } }],
      [
        '/body/mpesa/reference/account',
        { ...TILL, mpesa: { ...paybill, reference: { kind: 'fixed', account: '<b>1</b>' } } },
      ],
      ['/body/mpesa', { ...TILL, mpesa: { kind: 'till', number: '00000', reference: 'x' } }],
      ['/body/bank/accountNumber', { ...FIXED, bank: { ...FIXED.bank, accountNumber: '' } }],
      ['/body/bank/name', { ...FIXED, bank: { ...FIXED.bank, name: 'Test\nBank' } }],
    ];
    for (const [pointer, body] of bad) {
      const r = await call(admin, 'PUT', url, { version: 0, ...body });
      expect(r.statusCode, pointer).toBe(400);
      expect(r.json<{ errors: { pointer: string }[] }>().errors[0]?.pointer).toBe(pointer);
    }
    // The database refuses the same, whatever the API does.
    await expect(
      asOwner(
        lab,
        sql`INSERT INTO app.lab_payment_settings (tenant_id, updated_by, mpesa_kind)
            VALUES (${lab}, ${admin.id}, 'paybill')`,
      ),
    ).rejects.toThrow();
  });

  it('emails every active Lab Admin and nobody else, with no numbers in it', async () => {
    const lab = await newLab();
    const url = `/labs/${lab}/settings/payments`;
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const second = await join(lab, 'Test User 2', 'lab_admin', 'finance_officer');
    const gone = await join(lab, 'Test User 3', 'lab_admin');
    await join(lab, 'Test User 4', 'finance_officer');
    await asOwner(
      lab,
      sql`UPDATE app.memberships SET status = 'suspended', suspended_at = now()
           WHERE user_id = ${gone.id}`,
    );
    const before = identity.email.sent.length;
    expect((await call(admin, 'PUT', url, { version: 0, ...FIXED })).statusCode).toBe(200);
    const sent = identity.email.sent.slice(before);
    expect(sent.map((m) => m.to).sort()).toEqual([admin.email, second.email].sort());
    for (const m of sent) {
      expect(m).toMatchObject({
        kind: 'payment_details_changed',
        labName: 'Test Lab A',
        changedBy: 'Test User 1',
      });
      expect(JSON.stringify(m)).not.toMatch(/000000|TEST 1|Test Bank/);
    }

    // Saved again unchanged: no new version and no email.
    const again = await call(admin, 'PUT', url, { version: 1, ...FIXED });
    expect(again.json()).toMatchObject({ version: 1 });
    // Refused: no email either.
    await call(admin, 'PUT', url, { version: 7, ...TILL });
    expect(identity.email.sent).toHaveLength(before + 2);
  });
});

describe('security settings (REQ-SET-08)', () => {
  it('offers 5, 10, 15 and 30 minutes, and the database allows 5 to 60', async () => {
    const lab = await newLab();
    const url = `/labs/${lab}/settings/security`;
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    expect((await call(admin, 'GET', url)).json()).toMatchObject({
      idleMinutes: 15,
      requireMfa: false,
    });
    for (const idleMinutes of [0, 4, 20, 60, 600]) {
      const r = await call(admin, 'PUT', url, { version: 0, idleMinutes, requireMfa: false });
      expect(r.statusCode).toBe(400);
    }
    for (const minutes of [4, 61]) {
      await expect(
        asOwner(
          lab,
          sql`INSERT INTO app.lab_security_settings (tenant_id, idle_minutes, updated_by)
              VALUES (${lab}, ${minutes}, ${admin.id})`,
        ),
      ).rejects.toThrow();
    }
  });

  it.each(['active', 'pending_review'])(
    'with two-step for all, sends staff without it to set it up (%s lab)',
    async (status) => {
      const lab = await newLab(status);
      const url = `/labs/${lab}/settings/security`;
      const admin = await join(lab, 'Test User 1', 'lab_admin');
      const tech = await join(lab, 'Test User 2', 'lab_technician');
      const other = await newLab();
      const [m] = await asOwner(
        other,
        sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${other}, ${tech.id})
            RETURNING id`,
      );
      await asOwner(
        other,
        sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
            VALUES (${other}, ${String(m?.['id'])}, 'lab_technician')`,
      );
      const open = (id: string, mfa: string) =>
        call(tech, 'GET', `/labs/${id}/context`, undefined, mfa);
      expect((await open(lab, 'none')).statusCode).toBe(200);
      const on = await call(admin, 'PUT', url, { version: 0, idleMinutes: 15, requireMfa: true });
      expect(on.json()).toMatchObject({ requireMfa: true, staff: 2, withoutMfa: 2 });

      expect(code(await open(lab, 'none'))).toBe('MFA_ENROLMENT_REQUIRED');
      expect((await open(lab, '5000')).statusCode).toBe(200);
      expect((await open(other, 'none')).statusCode).toBe(200);
      await call(admin, 'PUT', url, { version: 1, idleMinutes: 15, requireMfa: false });
      expect((await open(lab, 'none')).statusCode).toBe(200);
    },
  );
});
