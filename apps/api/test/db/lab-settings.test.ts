// Lab settings, Payments and Security, against Postgres (P1-02a). REQ-SET-02,
// SET-03, SET-04, SET-08, REQ-ACC-16, SEC-B-17, SEC-B-27, CTL-52, CTL-84. Synthetic data only.
import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoleKey } from '@labflow/contracts';
import { createDatabase, nextNumber, type Database, type NumberKind } from '@labflow/db';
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
const NO_TEXT = { reportHeader: null, reportFooter: null, invoiceFooter: null };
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

describe.each(['branding', 'payments', 'security'] as const)('who may use Settings, %s', (page) => {
  const body =
    page === 'payments'
      ? { version: 0, ...TILL }
      : page === 'branding'
        ? { version: 0, ...NO_TEXT, reportFooter: 'Synthetic footer' }
        : { version: 0, idleMinutes: 10, requireMfa: false };

  it('Lab Admins change it with a fresh code, Auditors read it, nobody else sees it', async () => {
    const lab = await newLab();
    const url = `/labs/${lab}/settings/${page}`;
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const auditor = await join(lab, 'Test User 2', 'auditor');
    // Two people: Finance never goes with the others (D-85).
    const others = [
      await join(lab, 'Test User 3', 'lab_manager', 'pathologist', 'lab_technician'),
      await join(lab, 'Test User 5', 'finance_officer', 'receptionist'),
    ];
    const stranger = await join(await newLab(), 'Test User 4', 'lab_admin');
    expect((await call(auditor, 'GET', url)).statusCode).toBe(200);
    expect(code(await call(auditor, 'PUT', url, body))).toBe('FORBIDDEN');
    for (const other of others) {
      expect(code(await call(other, 'GET', url))).toBe('FORBIDDEN');
      expect(code(await call(other, 'PUT', url, body))).toBe('FORBIDDEN');
    }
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
        : page === 'branding'
          ? { version: 1, ...NO_TEXT, invoiceFooter: 'Synthetic footer' }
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

  it('emails every active Lab Admin and nobody else, with no full number in it (SEC-C-83)', async () => {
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
        changes: [
          {
            what: 'mpesa',
            before: null,
            now: { kind: 'paybill', ends: '000', account: { ends: 'T1' } },
          },
          { what: 'bank', before: null, now: { kind: 'bank', ends: '000', account: null } },
        ],
      });
      expect(JSON.stringify(m)).not.toMatch(/0000|000-000|TEST ?1|Test Bank/);
    }

    // Saved again unchanged: no new version and no email.
    const again = await call(admin, 'PUT', url, { version: 1, ...FIXED });
    expect(again.json()).toMatchObject({ version: 1 });
    // Refused: no email either.
    await call(admin, 'PUT', url, { version: 7, ...TILL });
    expect(identity.email.sent).toHaveLength(before + 2);

    // Another number that ends the same is still named as a change, and only that.
    const swapped = { ...FIXED, mpesa: { ...FIXED.mpesa, number: '111000' } };
    expect((await call(admin, 'PUT', url, { version: 1, ...swapped })).statusCode).toBe(200);
    const way = { kind: 'paybill', ends: '000', account: { ends: 'T1' } };
    expect(identity.email.sent.at(-1)).toMatchObject({
      changes: [{ what: 'mpesa', before: way, now: way }],
    });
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

describe('numbering (REQ-SET-04, D-11, ADR-010)', () => {
  const freePrefix = (): string =>
    Array.from({ length: 5 }, () => 'KLMNPQRSTUVWXYZ'[randomInt(15)]).join('');
  const url = (lab: string): string => `/labs/${lab}/settings/numbering`;
  const ctx = (lab: string) => ({ tenantId: lab, userId: randomUUID(), requestId: 'test' });
  const take = (lab: string, kind: NumberKind): Promise<string> =>
    db.withTenant(ctx(lab), (tx) => nextNumber(tx, kind));
  const readyLab = async () => {
    const lab = await newLab();
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const prefix = freePrefix();
    const r = await call(admin, 'PUT', url(lab), { version: 0, patientPrefix: prefix });
    expect(r.statusCode, r.body).toBe(200);
    return { lab, admin, prefix };
  };
  const year = new Intl.DateTimeFormat('en', { timeZone: 'Africa/Nairobi', year: 'numeric' });
  const thisYear = (): string => year.format(new Date());

  it('Lab Admins choose the prefix, Auditors read it, nobody else sees it', async () => {
    const lab = await newLab();
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const auditor = await join(lab, 'Test User 2', 'auditor');
    const others = await join(lab, 'Test User 3', 'lab_manager', 'receptionist', 'lab_technician');
    const outsider = await join(await newLab(), 'Test User 4', 'lab_admin');
    const first = await call(auditor, 'GET', url(lab));
    expect(first.json()).toEqual({
      patientPrefix: null,
      locked: false,
      next: {
        patient: null,
        invoice: `INV-${thisYear()}-0001`,
        providerInvoice: `PRV-${thisYear()}-0001`,
        report: `RPT-${thisYear()}-0001`,
      },
      version: 0,
      changedAt: null,
      changedBy: null,
    });
    const body = { version: 0, patientPrefix: freePrefix() };
    expect((await call(auditor, 'PUT', url(lab), body)).statusCode).toBe(403);
    expect((await call(others, 'GET', url(lab))).statusCode).toBe(403);
    expect((await call(outsider, 'GET', url(lab))).statusCode).toBe(404);
    expect((await call(outsider, 'PUT', url(lab), body)).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/v1${url(lab)}` })).statusCode).toBe(401);
    const saved = await call(admin, 'PUT', url(lab), body);
    expect(saved.json()).toMatchObject({
      patientPrefix: body.patientPrefix,
      next: { patient: `${body.patientPrefix}-0001` },
      version: 1,
      changedBy: 'Test User 1',
    });
    expect(code(await call(admin, 'PUT', url(lab), body))).toBe('VERSION_CONFLICT');
  });

  it('takes 2 to 5 capital letters, and only a prefix no other lab has', async () => {
    const { admin, lab, prefix } = await readyLab();
    for (const patientPrefix of ['A', 'ABCDEF', 'ab', 'A1', 'A-B', ' AB', '']) {
      const r = await call(admin, 'PUT', url(lab), { version: 1, patientPrefix });
      expect(code(r), patientPrefix).toBe('VALIDATION_FAILED');
    }
    const other = await newLab();
    const theirs = await join(other, 'Test User 2', 'lab_admin');
    const taken = await call(theirs, 'PUT', url(other), { version: 0, patientPrefix: prefix });
    expect([taken.statusCode, code(taken)]).toEqual([409, 'PREFIX_TAKEN']);
    expect(taken.body).not.toContain(lab);
    expect((await call(theirs, 'GET', url(other))).json()).toMatchObject({ version: 0 });
    // Given up by the first lab, it is free again.
    await call(admin, 'PUT', url(lab), { version: 1, patientPrefix: freePrefix() });
    const now = await call(theirs, 'PUT', url(other), { version: 0, patientPrefix: prefix });
    expect(now.statusCode).toBe(200);
  });

  it('fixes the prefix once a patient has a number, in the API and in the database', async () => {
    const { admin, lab, prefix } = await readyLab();
    expect(await take(lab, 'patient')).toBe(`${prefix}-0001`);
    expect((await call(admin, 'GET', url(lab))).json()).toMatchObject({
      locked: true,
      next: { patient: `${prefix}-0002` },
    });
    const r = await call(admin, 'PUT', url(lab), { version: 1, patientPrefix: freePrefix() });
    expect([r.statusCode, code(r)]).toEqual([409, 'PREFIX_LOCKED']);
    await expect(
      asOwner(lab, sql`UPDATE app.lab_numbering_settings SET patient_prefix = 'ZZ'`),
    ).rejects.toMatchObject({ cause: { constraint: 'lab_numbering_settings_locked' } });
  });

  it('gives a patient no number before the lab has a prefix', async () => {
    const lab = await newLab();
    await expect(take(lab, 'patient')).rejects.toMatchObject({
      cause: { constraint: 'lab_numbering_settings_missing' },
    });
    expect(await take(lab, 'invoice')).toBe(`INV-${thisYear()}-0001`);
  });

  it('two labs count on their own, and 20 at once never collide or skip', async () => {
    const [a, b] = [await readyLab(), await readyLab()];
    const taken = await Promise.all(
      Array.from({ length: 40 }, (_, i) => take(i % 2 === 0 ? a.lab : b.lab, 'patient')),
    );
    for (const { prefix } of [a, b]) {
      const mine = taken.filter((n) => n.startsWith(`${prefix}-`)).sort();
      const all = Array.from({ length: 20 }, (_, i) => `${prefix}-${String(i + 1).padStart(4, '0')}`); // prettier-ignore
      expect(mine).toEqual(all);
    }
  });

  it('gives a number back when the work it was for fails', async () => {
    const { lab, prefix } = await readyLab();
    await take(lab, 'patient');
    await expect(
      db.withTenant(ctx(lab), async (tx) => {
        expect(await nextNumber(tx, 'patient')).toBe(`${prefix}-0002`);
        throw new Error('synthetic fault');
      }),
    ).rejects.toThrow('synthetic fault');
    expect(await take(lab, 'patient')).toBe(`${prefix}-0002`);
  });

  it('counts invoices and reports per year in the lab time zone, patients for ever', async () => {
    const { lab, prefix } = await readyLab();
    const last = Number(thisYear()) - 1;
    await asOwner(
      lab,
      sql`INSERT INTO app.tenant_counters (tenant_id, kind, period, last_value)
          VALUES (${lab}, 'invoice', ${last}, 41), (${lab}, 'patient', 0, 9999)`,
    );
    expect(await take(lab, 'invoice')).toBe(`INV-${thisYear()}-0001`);
    expect(await take(lab, 'provider_invoice')).toBe(`PRV-${thisYear()}-0001`);
    expect(await take(lab, 'report')).toBe(`RPT-${thisYear()}-0001`);
    // Longer than four digits, never cut short.
    expect(await take(lab, 'patient')).toBe(`${prefix}-10000`);
    for (const [zone, offset] of [
      ['Pacific/Kiritimati', 14],
      ['Pacific/Pago_Pago', -11],
    ] as const) {
      // prettier-ignore
      await asOwner(lab, sql`UPDATE app.tenants SET timezone = ${zone} WHERE id = ${lab}`);
      const local = new Date(Date.now() + offset * 3_600_000).getUTCFullYear();
      const [r] = await asOwner(lab, sql`SELECT app.number_period('invoice') AS y`);
      expect(r?.['y']).toBe(local);
    }
  });

  it('nobody can write a counter: not the API, and not backwards by the owner', async () => {
    const { lab } = await readyLab();
    await take(lab, 'patient');
    await take(lab, 'patient');
    for (const query of [
      sql`UPDATE app.tenant_counters SET last_value = 90`,
      sql`INSERT INTO app.tenant_counters (tenant_id, kind, period, last_value)
          VALUES (${lab}, 'report', 2026, 5)`,
      sql`DELETE FROM app.tenant_counters`,
    ]) {
      await expect(db.withTenant(ctx(lab), (tx) => tx.execute(query))).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
    for (const query of [
      sql`UPDATE app.tenant_counters SET last_value = 1`,
      sql`UPDATE app.tenant_counters SET kind = 'report', period = 2026, last_value = 9`,
      sql`DELETE FROM app.tenant_counters`,
    ]) {
      await expect(asOwner(lab, query)).rejects.toMatchObject({
        cause: { constraint: 'tenant_counters_forward' },
      });
    }
    // Without a lab there is no counter to take from.
    await expect(
      db.withTenant(ctx(randomUUID()), (tx) => nextNumber(tx, 'report')),
    ).rejects.toMatchObject({ cause: { code: '23502' } });
  });
});

describe('branding (REQ-SET-02, REQ-LAB-12, D-24)', () => {
  const url = (lab: string): string => `/labs/${lab}/settings/branding`;
  /** Plain shapes, never a real lab's logo (D-73). */
  const logo = async (colour: string, width = 800): Promise<string> => {
    const shape = (w: number, h: number, background: string) =>
      sharp({ create: { width: w, height: h, channels: 3, background } })
        .png()
        .toBuffer();
    const bytes = await sharp(await shape(width, 200, '#ffffff'))
      .composite([{ input: await shape(300, 100, colour), left: 50, top: 50 }])
      .png()
      .toBuffer();
    return bytes.toString('base64');
  };
  const setUp = async () => {
    const lab = await newLab();
    return { lab, admin: await join(lab, 'Test User 1', 'lab_admin') };
  };
  type View = Readonly<Record<string, unknown>> & { logo: string | null; version: number };

  it('keeps a logo that is left out, replaces it, removes it, and never deletes a file', async () => {
    const { lab, admin } = await setUp();
    const put = async (body: object): Promise<View> => {
      const r = await call(admin, 'PUT', url(lab), { ...NO_TEXT, ...body });
      expect(r.statusCode, r.body).toBe(200);
      return r.json<View>();
    };
    const first = await put({ version: 0, logo: await logo('#2060a0') });
    expect(first.logo).toMatch(/^data:image\/png;base64,iVBOR/);
    const kept = await put({ version: 1, reportHeader: 'Synthetic header' });
    expect(kept).toMatchObject({ logo: first.logo, reportHeader: 'Synthetic header' });
    const second = await put({ version: 2, logo: await logo('#a02020') });
    expect(second.logo).not.toBe(first.logo);
    expect((await put({ version: 3, logo: null })).logo).toBeNull();
    const kept2 = await asOwner(lab, sql`SELECT kind::text AS kind, mime_type FROM app.files`);
    expect(kept2).toEqual([
      { kind: 'logo', mime_type: 'image/png' },
      { kind: 'logo', mime_type: 'image/png' },
    ]);
  });

  it('emails every active Lab Admin when the invoice footer changes, and only then (SEC-C-67)', async () => {
    const { lab, admin } = await setUp();
    const second = await join(lab, 'Test User 2', 'lab_admin');
    await join(lab, 'Test User 3', 'finance_officer');
    const sentBy = async (body: object) => {
      const before = identity.email.sent.length;
      const r = await call(admin, 'PUT', url(lab), { ...NO_TEXT, ...body });
      return { status: r.statusCode, sent: identity.email.sent.slice(before) };
    };
    expect((await sentBy({ version: 0, reportFooter: 'Synthetic' })).sent).toEqual([]);
    const invoiceFooter = 'Synthetic payment words';
    const { sent } = await sentBy({ version: 1, invoiceFooter });
    expect(sent.map((m) => m.to).sort()).toEqual([admin.email, second.email].sort());
    for (const m of sent) {
      expect(m).toMatchObject({
        kind: 'invoice_footer_changed',
        labName: 'Test Lab A',
        changedBy: 'Test User 1',
      });
      expect(JSON.stringify(m)).not.toContain(invoiceFooter);
    }
    // The same text again, or a refused change: nobody is alarmed.
    expect(await sentBy({ version: 2, invoiceFooter })).toEqual({ status: 200, sent: [] });
    expect(await sentBy({ version: 9, invoiceFooter: 'Other' })).toEqual({ status: 409, sent: [] });
    // Taking it away counts.
    expect((await sentBy({ version: 3 })).sent).toHaveLength(2);
  });

  it('refuses characters that turn the reading order around (SEC-C-67)', async () => {
    const { lab, admin } = await setUp();
    for (const field of ['reportHeader', 'reportFooter', 'invoiceFooter']) {
      const body = { version: 0, ...NO_TEXT, [field]: 'Synthetic\u202e 123' };
      const r = await call(admin, 'PUT', url(lab), body);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ errors: [{ pointer: `/body/${field}` }] });
    }
  });

  it('is plain text on a few lines, and shows the lab profile under the logo', async () => {
    const { lab, admin } = await setUp();
    await asOwner(
      lab,
      sql`UPDATE app.tenants SET address = 'Test Street 1', city = 'Test Town', po_box = '000',
                 phone = '000 0000', email = 'lab@example.test' WHERE id = ${lab}`,
    );
    const r = await call(admin, 'PUT', url(lab), {
      version: 0,
      reportHeader: '  First line \r\n Second line ',
      reportFooter: '<script>synthetic</script>',
      invoiceFooter: null,
    });
    expect(r.json()).toMatchObject({
      reportHeader: 'First line\nSecond line',
      reportFooter: '<script>synthetic</script>',
      letterhead: {
        name: 'Test Lab A',
        address: 'Test Street 1 · P.O. Box 000 · Test Town',
        contact: '000 0000 · lab@example.test',
      },
    });
    for (const bad of [
      { reportHeader: 'a\nb\nc' },
      { reportHeader: 'x'.repeat(201) },
      { reportFooter: 'a\nb\nc\nd\ne' },
      { reportFooter: 'bell\u0007' },
      { invoiceFooter: 'x'.repeat(301) },
      { invoiceFooter: '   ' },
    ]) {
      const refused = await call(admin, 'PUT', url(lab), { version: 1, ...NO_TEXT, ...bad });
      expect(code(refused), JSON.stringify(bad)).toBe('VALIDATION_FAILED');
    }
    // The database says no by itself too.
    for (const query of [
      sql`UPDATE app.lab_branding_settings SET report_header = E'a\nb\nc'`,
      sql`UPDATE app.lab_branding_settings SET report_footer = E'bell\x07'`,
      sql`UPDATE app.lab_branding_settings SET invoice_footer = ''`,
    ]) {
      await expect(asOwner(lab, query)).rejects.toMatchObject({ cause: { code: '23514' } });
    }
  });

  it('says what is wrong with a logo, and stores nothing', async () => {
    const { lab, admin } = await setUp();
    for (const [image, problem] of [
      [await logo('#2060a0', 599), 'too_small'],
      [await logo('#fffffa'), 'blank'],
      [Buffer.from('<svg/>').toString('base64'), 'not_an_image'],
    ] as const) {
      const r = await call(admin, 'PUT', url(lab), { version: 0, ...NO_TEXT, logo: image });
      expect(r.json()).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [{ pointer: '/body/logo', code: problem }],
      });
    }
    // Someone else saved first: refused before any picture work.
    const late = await call(admin, 'PUT', url(lab), {
      version: 7,
      ...NO_TEXT,
      logo: await logo('#2060a0'),
    });
    expect(code(late)).toBe('VERSION_CONFLICT');
    expect(await asOwner(lab, sql`SELECT 1 FROM app.files`)).toEqual([]);
  });

  it('takes 20 logos a day from one lab', async () => {
    const { lab, admin } = await setUp();
    await asOwner(
      lab,
      sql`INSERT INTO app.files (id, tenant_id, kind, storage_key, mime_type, size_bytes, sha256)
          SELECT id, ${lab}, 'logo', 'tenants/' || ${lab} || '/logo/2026/12/' || id || '.png',
                 'image/png', 1, repeat('0', 64)
            FROM (SELECT gen_random_uuid() AS id FROM generate_series(1, 20)) n`,
    );
    const body = { version: 0, ...NO_TEXT, reportFooter: 'Synthetic footer' };
    const r = await call(admin, 'PUT', url(lab), { ...body, logo: await logo('#2060a0') });
    expect(code(r)).toBe('RATE_LIMITED');
    expect((await call(admin, 'PUT', url(lab), body)).statusCode).toBe(200);
  });

  it('can only point at a logo of the same lab', async () => {
    const { lab, admin } = await setUp();
    const other = await newLab();
    await call(admin, 'PUT', url(lab), { version: 0, ...NO_TEXT });
    const file = async (owner: string, kind: string): Promise<string> => {
      const id = randomUUID();
      const key = `tenants/${owner}/${kind}/2026/12/${id}.png`;
      await asOwner(
        owner,
        sql`INSERT INTO app.files (id, tenant_id, kind, storage_key, mime_type, size_bytes, sha256)
            VALUES (${id}, ${owner}, ${kind}::app.file_kind, ${key}, 'image/png', 1, ${'0'.repeat(64)})`,
      );
      return id;
    };
    const point = (id: string) =>
      asOwner(lab, sql`UPDATE app.lab_branding_settings SET logo_file_id = ${id}`);
    await expect(point(await file(lab, 'signature'))).rejects.toMatchObject({
      cause: { constraint: 'lab_branding_settings_logo_kind' },
    });
    await expect(point(await file(other, 'logo'))).rejects.toMatchObject({
      cause: { constraint: 'lab_branding_settings_logo' },
    });
    await point(await file(lab, 'logo'));
  });
});

describe('roles (REQ-ACC-22, W-37, D-83)', () => {
  const USUAL = { labManagerOn: true, labManagerName: null, doctorName: null };
  const holding = (lab: string, role: RoleKey) =>
    asOwner(
      lab,
      sql`SELECT m.id, m.user_id FROM app.memberships m
            JOIN app.membership_roles r ON r.membership_id = m.id
           WHERE r.role = ${role}::app.role_key AND r.revoked_at IS NULL`,
    );
  const start = async () => {
    const lab = await newLab();
    const admin = await join(lab, 'Test User 1', 'lab_admin');
    const url = `/labs/${lab}/settings/roles`;
    const save = (body: object, mfa = '0') => call(admin, 'PUT', url, { ...USUAL, ...body }, mfa);
    return { lab, admin, url, save };
  };

  it('Lab Admins change them, Auditors read them, nobody else sees the page', async () => {
    const { lab, url, save } = await start();
    const auditor = await join(lab, 'Test User 2', 'auditor');
    const reception = await join(lab, 'Test User 3', 'receptionist');
    expect((await save({ version: 0, doctorName: 'Test Reader' })).statusCode).toBe(200);
    expect((await call(auditor, 'GET', url)).json()).toMatchObject({
      ...USUAL,
      doctorName: 'Test Reader',
      labManagerHolders: 0,
      version: 1,
      changedBy: 'Test User 1',
    });
    for (const [who, method] of [
      [auditor, 'PUT'],
      [reception, 'GET'],
      [reception, 'PUT'],
    ] as const) {
      const body = method === 'PUT' ? { ...USUAL, version: 1 } : undefined;
      expect(code(await call(who, method, url, body))).toBe('FORBIDDEN');
    }
  });

  it('a new name needs no code, the switch does', async () => {
    const { save } = await start();
    const old = String(16 * 60);
    expect((await save({ version: 0, labManagerName: 'Test Lead' }, old)).statusCode).toBe(200);
    expect(code(await save({ version: 1, labManagerOn: false }, old))).toBe('MFA_REQUIRED');
    expect((await save({ version: 1, labManagerOn: false })).statusCode).toBe(200);
    expect(code(await save({ version: 2 }, old))).toBe('MFA_REQUIRED');
    expect(code(await save({ version: 1, labManagerOn: false }))).toBe('VERSION_CONFLICT');
  });

  it('takes 2 to 30 characters that no other role goes by, and keeps no usual name', async () => {
    const { save } = await start();
    for (const doctorName of ['X', 'x'.repeat(31), 'Two\nlines', 'Lab Admin', 'lab manager']) {
      expect(code(await save({ version: 0, doctorName })), doctorName).toBe('VALIDATION_FAILED');
    }
    const kept = await save({ version: 0, doctorName: 'Doctor' });
    expect(kept.json()).toMatchObject({ doctorName: null, version: 1 });
  });

  it('shows the names where the role shows, and changes no permission', async () => {
    const { lab, save } = await start();
    const doctor = await join(lab, 'Test User 2', 'pathologist');
    const context = async () =>
      (await call(doctor, 'GET', `/labs/${lab}/context`)).json<Record<string, unknown>>();
    const before = await context();
    await save({ version: 0, doctorName: 'Test Reader' });
    const names = { lab_manager: null, pathologist: 'Test Reader' };
    expect(await context()).toEqual({ ...before, roleNames: names });
    expect((await call(doctor, 'GET', '/me/labs')).json()).toMatchObject({
      data: [{ roles: ['pathologist'], roleNames: names }],
    });
  });

  it('stays on while anyone holds Lab Manager, a suspended member too', async () => {
    const { lab, save } = await start();
    const manager = await join(lab, 'Test User 2', 'lab_manager');
    expect(code(await save({ version: 0, labManagerOn: false }))).toBe('ROLE_IN_USE');
    const status = (to: string) =>
      asOwner(
        lab,
        sql`UPDATE app.memberships SET status = ${to}::app.membership_status,
                   removed_at = CASE WHEN ${to} = 'removed' THEN now() END
             WHERE user_id = ${manager.id}`,
      );
    await status('suspended');
    expect(code(await save({ version: 0, labManagerOn: false }))).toBe('ROLE_IN_USE');
    await status('removed');
    expect((await save({ version: 0, labManagerOn: false })).statusCode).toBe(200);
  });

  it('once off, nobody can be given it: by role, by invitation or in the database', async () => {
    const { lab, admin, save } = await start();
    await join(lab, 'Test User 2', 'receptionist');
    const invited = await join(await newLab(), 'Test User 3', 'receptionist');
    const post = (as: Person, url: string, payload: object) =>
      send(app, {
        method: 'POST',
        url: `/api/v1${url}`,
        user: as.id,
        payload,
        headers: { [MFA_AGE_HEADER]: '0', 'idempotency-key': `test-key-${randomUUID()}` },
      });
    const invite = () =>
      post(admin, `/labs/${lab}/invitations`, {
        invitations: [{ email: invited.email, roles: ['lab_manager'] }],
      });
    expect((await invite()).statusCode).toBe(201);
    const mail = identity.email.last('invitation', invited.email);
    const token = mail && 'link' in mail ? (mail.link.split('#t=')[1] ?? '') : '';
    expect((await save({ version: 0, labManagerOn: false })).statusCode).toBe(200);

    const context = (await call(admin, 'GET', `/labs/${lab}/context`)).json<{
      grantableRoles: string[];
    }>();
    expect(context.grantableRoles).toHaveLength(6);
    expect(context.grantableRoles).not.toContain('lab_manager');
    const [member] = await holding(lab, 'receptionist');
    const roles = `/labs/${lab}/members/${String(member?.['id'])}/roles`;
    expect(code(await call(admin, 'PUT', roles, { roles: ['lab_manager'] }))).toBe('ROLE_OFF');
    expect(code(await invite())).toBe('ROLE_OFF');
    expect(code(await post(invited, '/invitations/accept', { token }))).toBe('INVITATION_INACTIVE');
    await expect(join(lab, 'Test User 4', 'lab_manager')).rejects.toMatchObject({
      cause: { constraint: 'membership_roles_off' },
    });
    // On again: the invitation that waited still works.
    expect((await save({ version: 1 })).statusCode).toBe(200);
    expect((await post(invited, '/invitations/accept', { token })).statusCode).toBe(200);
    expect(await holding(lab, 'lab_manager')).toHaveLength(1);
  });

  it('holds when the switch is turned while someone is given the role', async () => {
    // Several rounds, so the two really run at the same time at least once.
    for (let i = 0; i < 8; i += 1) {
      const { lab, save } = await start();
      const [off, given] = await Promise.allSettled([
        save({ version: 0, labManagerOn: false }),
        join(lab, 'Test User 2', 'lab_manager'),
      ]);
      const isOff = off.status === 'fulfilled' && off.value.statusCode === 200;
      expect(isOff).not.toBe(given.status === 'fulfilled');
      expect(await holding(lab, 'lab_manager')).toHaveLength(isOff ? 0 : 1);
    }
  });

  it('records the change with the role itself, whatever it is called', async () => {
    const { lab, save } = await start();
    await save({ version: 0, labManagerName: 'Test Lead' });
    await join(lab, 'Test User 2', 'lab_manager');
    const events = await asOwner(
      lab,
      sql`SELECT entity_type, changes::text AS changes FROM audit.audit_events
           WHERE entity_type LIKE '%role%' ORDER BY id`,
    );
    const all = JSON.stringify(events);
    expect(all).toContain('Test Lead');
    expect(all).toContain('lab_manager');
  });
});
