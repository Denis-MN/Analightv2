// Tenancy core against Postgres (P0-08). REQ-ACC-01, 02, 05, 06, 08 to 11,
// SET-01, SET-06, D-37, D-38, SEC-B-01, SEC-B-03, SEC-B-12, SEC-B-32, SEC-B-35.
//
// Real memberships, roles, invitations and identity functions. Sessions come
// from the x-test-* headers (helpers.ts), so each test picks who is calling
// and how fresh their MFA is. All labs and people are synthetic (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import {
  ADDON_PERMISSIONS,
  API_ROUTES,
  HEADERS,
  pathParams,
  PERMISSIONS,
  refusedAddon,
  ROLE_KEYS,
  type RoleKey,
} from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { readEvent } from '../../src/http/routes.js';
import {
  INVITES_PER_ADMIN_PER_DAY,
  INVITES_WHILE_PENDING,
  UNVERIFIED_LAB_NAME,
} from '../../src/routes/tenancy.js';
import {
  headerSessions,
  MemoryStorage,
  MFA_AGE_HEADER,
  send,
  SESSION_AGE_HEADER,
  STATE_HEADER,
  testIdentity,
  WEB_ORIGIN,
  testPictures,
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

/** Setup and checks as the schema owner, inside one lab (FORCE RLS applies to the owner too). */
async function asOwner(lab: string, query: SQL): Promise<Row[]> {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-setup' };
  const result = (await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] };
  return result.rows;
}

type LabStatus = 'pending_review' | 'active' | 'suspended' | 'deactivated';

async function newLab(status: LabStatus = 'active', name = 'Synthetic Lab'): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, ${name}, ${status}::app.tenant_status)`,
  );
  return id;
}

interface Person {
  readonly id: string;
  readonly email: string;
}

async function newPerson(verified = true, name = 'Synthetic Person'): Promise<Person> {
  const id = randomUUID();
  const email = `person-${id.slice(0, 8)}@example.test`;
  await asOwner(
    randomUUID(),
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${email}, ${name}, ${verified ? sql`now()` : sql`NULL`})`,
  );
  return { id, email };
}

/** A member with these roles, granted by nobody (setup). Returns the membership id. */
async function addMember(lab: string, person: Person, roles: readonly RoleKey[]): Promise<string> {
  const [m] = await asOwner(
    lab,
    sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${person.id}) RETURNING id`,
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

interface Call {
  readonly as?: Person;
  /** Seconds since the last MFA code. Default '0': fresh, so aal 2. 'none': no MFA. */
  readonly mfa?: string;
  readonly sessionAge?: string;
  readonly key?: string;
}

function call(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: object,
  opts: Call = {},
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = {};
  if (opts.mfa !== 'none') headers[MFA_AGE_HEADER] = opts.mfa ?? '0';
  if (opts.sessionAge) headers[SESSION_AGE_HEADER] = opts.sessionAge;
  if (opts.key) headers[HEADERS.idempotencyKey] = opts.key;
  return send(app, {
    method,
    url: `/api/v1${url}`,
    ...(opts.as ? { user: opts.as.id } : {}),
    ...(payload ? { payload } : {}),
    headers,
  });
}

const code = (r: LightMyRequestResponse): string => r.json<{ code: string }>().code;
const key = (): string => `test-key-${randomUUID()}`;

beforeAll(() => {
  db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
});

afterAll(async () => {
  await app.close();
  await db.close();
  await ownerDb.close();
});

let started = false;

beforeEach(async () => {
  if (started) await app.close();
  started = true;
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

describe('who may open a lab (REQ-ACC-01, ACC-11, doc 05)', () => {
  it('gives a member their context and anyone else 404', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const stranger = await newPerson();
    await addMember(lab, admin, ['lab_admin']);

    const mine = await call('GET', `/labs/${lab}/context`, undefined, { as: admin });
    expect(mine.statusCode).toBe(200);
    const body = mine.json<{ roles: string[]; permissions: string[]; grantableRoles: string[] }>();
    expect(body.roles).toEqual(['lab_admin']);
    expect(body.permissions).toContain('members.invite');
    expect(body.permissions).not.toContain('results.approve');
    expect(body.grantableRoles).toHaveLength(7);

    const other = await call('GET', `/labs/${lab}/context`, undefined, { as: stranger });
    expect(other.statusCode).toBe(404);
    expect(code(other)).toBe('LAB_NOT_FOUND');
  });

  it('requires MFA for a Lab Admin of an active lab, not of a pending one (D-37)', async () => {
    const active = await newLab('active');
    const pending = await newLab('pending_review');
    const admin = await newPerson();
    await addMember(active, admin, ['lab_admin']);
    await addMember(pending, admin, ['lab_admin']);

    const noMfa = await call('GET', `/labs/${active}/context`, undefined, {
      as: admin,
      mfa: 'none',
    });
    expect(noMfa.statusCode).toBe(403);
    expect(code(noMfa)).toBe('MFA_ENROLMENT_REQUIRED');
    // SEC-C-39: other roles see this text too, so it names none.
    expect(noMfa.json<{ detail: string }>().detail).not.toMatch(/admin|auditor/i);
    const pendingOk = await call('GET', `/labs/${pending}/context`, undefined, {
      as: admin,
      mfa: 'none',
    });
    expect(pendingOk.statusCode).toBe(200);
  });

  it('lets a technician in without MFA', async () => {
    const lab = await newLab();
    const tech = await newPerson();
    await addMember(lab, tech, ['lab_technician']);
    const r = await call('GET', `/labs/${lab}/context`, undefined, { as: tech, mfa: 'none' });
    expect(r.statusCode).toBe(200);
  });

  it('shuts a suspended member out of that lab only, on the next request (REQ-ACC-11)', async () => {
    const labA = await newLab();
    const labB = await newLab();
    const admin = await newPerson();
    const tech = await newPerson();
    await addMember(labA, admin, ['lab_admin']);
    const techInA = await addMember(labA, tech, ['lab_technician']);
    await addMember(labB, tech, ['lab_technician']);

    const s = await call('POST', `/labs/${labA}/members/${techInA}/suspend`, {}, { as: admin });
    expect(s.statusCode).toBe(200);
    expect(s.json<{ status: string }>().status).toBe('suspended');

    expect((await call('GET', `/labs/${labA}/context`, undefined, { as: tech })).statusCode).toBe(
      404,
    );
    expect((await call('GET', `/labs/${labB}/context`, undefined, { as: tech })).statusCode).toBe(
      200,
    );

    const back = await call('POST', `/labs/${labA}/members/${techInA}/reactivate`, undefined, {
      as: admin,
    });
    expect(back.statusCode).toBe(200);
    expect((await call('GET', `/labs/${labA}/context`, undefined, { as: tech })).statusCode).toBe(
      200,
    );
  });

  it('lets only Lab Admins into a suspended lab, read only (doc 05 §1)', async () => {
    const lab = await newLab('suspended');
    const admin = await newPerson();
    const tech = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    await addMember(lab, tech, ['lab_technician']);
    expect((await call('GET', `/labs/${lab}/settings`, undefined, { as: admin })).statusCode).toBe(
      200,
    );
    const write = await call(
      'PATCH',
      `/labs/${lab}/settings`,
      { version: 1, city: 'Testville' },
      {
        as: admin,
      },
    );
    expect(code(write)).toBe('LAB_READ_ONLY');
    expect((await call('GET', `/labs/${lab}/context`, undefined, { as: tech })).statusCode).toBe(
      404,
    );
  });

  it('signs a member out of one lab, not out of LabFlow (SEC-B-12)', async () => {
    const labA = await newLab();
    const labB = await newLab();
    const admin = await newPerson();
    const tech = await newPerson();
    await addMember(labA, admin, ['lab_admin']);
    const techInA = await addMember(labA, tech, ['lab_technician']);
    await addMember(labB, tech, ['lab_technician']);

    const out = await call('POST', `/labs/${labA}/members/${techInA}/lab-signout`, undefined, {
      as: admin,
    });
    expect(out.statusCode).toBe(204);
    const old = await call('GET', `/labs/${labA}/context`, undefined, {
      as: tech,
      sessionAge: '120',
    });
    expect(code(old)).toBe('LAB_SESSION_ENDED');
    const otherLab = await call('GET', `/labs/${labB}/context`, undefined, {
      as: tech,
      sessionAge: '120',
    });
    expect(otherLab.statusCode).toBe(200);
    // Signing in again gives a new session, which works.
    await new Promise((r) => setTimeout(r, 1100));
    const fresh = await call('GET', `/labs/${labA}/context`, undefined, {
      as: tech,
      sessionAge: '0',
    });
    expect(fresh.statusCode).toBe(200);
  });
});

describe('the lab picker (REQ-ACC-05)', () => {
  it('lists active memberships in open labs, sorted by name', async () => {
    const person = await newPerson();
    const zeta = await newLab('active', 'Zeta Synthetic Lab');
    const alpha = await newLab('pending_review', 'Alpha Synthetic Lab');
    const gone = await newLab('deactivated', 'Gone Synthetic Lab');
    const left = await newLab('active', 'Left Synthetic Lab');
    await addMember(zeta, person, ['receptionist']);
    await addMember(alpha, person, ['lab_admin']);
    await addMember(gone, person, ['lab_admin']);
    const leftId = await addMember(left, person, ['receptionist']);
    await asOwner(
      left,
      sql`UPDATE app.memberships SET status = 'removed', removed_at = now() WHERE id = ${leftId}`,
    );

    const r = await call('GET', '/me/labs', undefined, { as: person });
    expect(r.statusCode).toBe(200);
    const labs = r.json<{ data: { id: string; roles: string[]; status: string }[] }>().data;
    expect(labs.map((l) => l.id)).toEqual([alpha, zeta]);
    expect(labs[0]?.roles).toEqual(['lab_admin']);
  });

  it('needs a session', async () => {
    expect((await call('GET', '/me/labs')).statusCode).toBe(401);
  });
});

describe('lab profile and region (REQ-SET-01, SET-06)', () => {
  it('starts in Kenya, KES and East Africa Time, and saves changes with a version', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    const r = await call('GET', `/labs/${lab}/settings`, undefined, { as: admin });
    const before = r.json<{
      countryCode: string;
      currency: string;
      timezone: string;
      version: number;
    }>();
    expect(before).toMatchObject({
      countryCode: 'KE',
      currency: 'KES',
      timezone: 'Africa/Nairobi',
    });

    const saved = await call(
      'PATCH',
      `/labs/${lab}/settings`,
      { version: before.version, city: 'Testville', phone: '+254 700 000000', poBox: '00000' },
      { as: admin },
    );
    expect(saved.statusCode).toBe(200);
    expect(saved.json<{ city: string; version: number }>()).toMatchObject({
      city: 'Testville',
      version: before.version + 1,
    });

    const stale = await call(
      'PATCH',
      `/labs/${lab}/settings`,
      { version: before.version, city: 'Elsewhere' },
      { as: admin },
    );
    expect(stale.statusCode).toBe(409);
    expect(code(stale)).toBe('VERSION_CONFLICT');
  });

  it('flags a verified lab for review when its licence number changes', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    await asOwner(
      lab,
      sql`UPDATE app.tenants SET licence_number = 'TST-0001', licence_verified_at = now()`,
    );
    const r = await call('GET', `/labs/${lab}/settings`, undefined, { as: admin });
    const { version } = r.json<{ version: number }>();
    const changed = await call(
      'PATCH',
      `/labs/${lab}/settings`,
      { version, licenceNumber: 'TST-0002' },
      { as: admin },
    );
    expect(changed.json<{ licenceReviewRequired: boolean }>().licenceReviewRequired).toBe(true);
  });

  it('flags a verified lab for review when it is renamed (SEC-C-32)', async () => {
    const admin = await newPerson();
    const rename = async (verified: boolean, body: object) => {
      const lab = await newLab();
      await addMember(lab, admin, ['lab_admin']);
      if (verified) await asOwner(lab, sql`UPDATE app.tenants SET licence_verified_at = now()`);
      const { version } = (
        await call('GET', `/labs/${lab}/settings`, undefined, { as: admin })
      ).json<{ version: number }>();
      const r = await call('PATCH', `/labs/${lab}/settings`, { version, ...body }, { as: admin });
      return r.json<{ licenceReviewRequired: boolean }>().licenceReviewRequired;
    };
    expect(await rename(true, { name: 'Renamed Synthetic Lab' })).toBe(true);
    expect(await rename(true, { name: 'Synthetic Lab', city: 'Testville' })).toBe(false);
    expect(await rename(false, { name: 'Renamed Synthetic Lab' })).toBe(false);
  });

  it('refuses status, slug or review fields, and bad values', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    for (const body of [
      { version: 1, status: 'active' },
      { version: 1, slug: 'other' },
      { version: 1, licenceReviewRequired: false },
      { version: 1, timezone: 'Not/AZone' },
      { version: 1, currency: 'kes' },
    ]) {
      const r = await call('PATCH', `/labs/${lab}/settings`, body, { as: admin });
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it('keeps settings away from Finance and from non-admins', async () => {
    const lab = await newLab();
    const finance = await newPerson();
    await addMember(lab, finance, ['finance_officer']);
    expect(
      (await call('GET', `/labs/${lab}/settings`, undefined, { as: finance })).statusCode,
    ).toBe(403);
    expect(
      (await call('PATCH', `/labs/${lab}/settings`, { version: 1, city: 'X' }, { as: finance }))
        .statusCode,
    ).toBe(403);
  });
});

describe('members (REQ-ACC-08 to 11, SEC-B-01)', () => {
  it('lists members with names from identity, and changes only report fields', async () => {
    const lab = await newLab();
    const admin = await newPerson(true, 'Admin Person');
    const doc = await newPerson(true, 'Doctor Person');
    await addMember(lab, admin, ['lab_admin']);
    const docId = await addMember(lab, doc, ['pathologist']);

    const list = await call('GET', `/labs/${lab}/members`, undefined, { as: admin });
    const data = list.json<{
      data: { id: string; fullName: string; email: string; isYou: boolean }[];
    }>().data;
    expect(data.map((m) => m.fullName)).toEqual(['Admin Person', 'Doctor Person']);
    expect(data.find((m) => m.isYou)?.fullName).toBe('Admin Person');
    expect(data.find((m) => m.id === docId)?.email).toBe(doc.email);

    const ok = await call(
      'PATCH',
      `/labs/${lab}/members/${docId}`,
      { version: 1, title: 'Consultant (synthetic)', registrationNumber: 'TST-REG-1' },
      { as: admin },
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ title: string }>().title).toBe('Consultant (synthetic)');

    for (const field of ['email', 'fullName', 'password', 'mfaEnabled']) {
      const r = await call(
        'PATCH',
        `/labs/${lab}/members/${docId}`,
        { version: 2, [field]: 'x' },
        { as: admin },
      );
      expect(r.statusCode, field).toBe(400);
    }
  });

  it('never shows another lab its members, even by id', async () => {
    const labA = await newLab();
    const labB = await newLab();
    const admin = await newPerson();
    const other = await newPerson();
    await addMember(labA, admin, ['lab_admin']);
    const otherId = await addMember(labB, other, ['lab_technician']);
    const r = await call(
      'PATCH',
      `/labs/${labA}/members/${otherId}`,
      { version: 1, title: 'X' },
      {
        as: admin,
      },
    );
    expect(r.statusCode).toBe(404);
    const list = await call('GET', `/labs/${labA}/members`, undefined, { as: admin });
    expect(list.json<{ data: unknown[] }>().data).toHaveLength(1);
  });

  it('changes roles with fresh MFA, never your own, keeping history (REQ-ACC-09)', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const tech = await newPerson();
    const adminId = await addMember(lab, admin, ['lab_admin']);
    const techId = await addMember(lab, tech, ['lab_technician']);

    const stale = await call(
      'PUT',
      `/labs/${lab}/members/${techId}/roles`,
      { roles: ['lab_technician', 'receptionist'] },
      { as: admin, mfa: '3600' },
    );
    expect(code(stale)).toBe('MFA_REQUIRED');

    const ok = await call(
      'PUT',
      `/labs/${lab}/members/${techId}/roles`,
      { roles: ['receptionist'] },
      { as: admin },
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ roles: string[] }>().roles).toEqual(['receptionist']);

    const self = await call(
      'PUT',
      `/labs/${lab}/members/${adminId}/roles`,
      { roles: ['lab_admin', 'pathologist'] },
      { as: admin },
    );
    expect(code(self)).toBe('ROLE_NOT_GRANTABLE');

    const notAdmin = await call(
      'PUT',
      `/labs/${lab}/members/${adminId}/roles`,
      { roles: ['receptionist'] },
      { as: tech },
    );
    expect(notAdmin.statusCode).toBe(403);

    const history = await asOwner(
      lab,
      sql`SELECT role::text, revoked_at IS NOT NULL AS revoked, granted_by IS NOT NULL AS by
            FROM app.membership_roles WHERE membership_id = ${techId} ORDER BY granted_at, role`,
    );
    expect(history).toEqual([
      { role: 'lab_technician', revoked: true, by: false },
      { role: 'receptionist', revoked: false, by: true },
    ]);
  });

  it('keeps the last Lab Admin, in the API and in the database (REQ-ACC-10)', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const other = await newPerson();
    const adminId = await addMember(lab, admin, ['lab_admin']);
    const otherId = await addMember(lab, other, ['lab_admin']);

    // Two admins: one may go.
    const r1 = await call('POST', `/labs/${lab}/members/${otherId}/suspend`, {}, { as: admin });
    expect(r1.statusCode).toBe(200);
    // Now admin is the last one. Removing themselves is refused.
    const r2 = await call('POST', `/labs/${lab}/members/${adminId}/remove`, {}, { as: admin });
    expect(code(r2)).toBe('LAST_LAB_ADMIN');

    // The database refuses it too, whoever asks, at COMMIT.
    const failed = await asOwner(
      lab,
      sql`UPDATE app.membership_roles SET revoked_at = now(), revoked_by = ${admin.id}
           WHERE membership_id = ${adminId}`,
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(failed).toMatchObject({ cause: { code: '23514', message: 'LAST_LAB_ADMIN' } });
  });

  it('revokes a role once and never brings it back (audit history)', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const tech = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    const techId = await addMember(lab, tech, ['lab_technician', 'receptionist']);
    await asOwner(
      lab,
      sql`UPDATE app.membership_roles SET revoked_at = now(), revoked_by = ${admin.id}
           WHERE membership_id = ${techId} AND role = 'receptionist'`,
    );
    const undo = await asOwner(
      lab,
      sql`UPDATE app.membership_roles SET revoked_at = NULL, revoked_by = NULL
           WHERE membership_id = ${techId} AND role = 'receptionist'`,
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(undo).not.toBeNull();
    const rename = await asOwner(
      lab,
      sql`UPDATE app.membership_roles SET (role, granted_at) = ('lab_admin', now())
           WHERE membership_id = ${techId} AND role = 'lab_technician'`,
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(rename).not.toBeNull();
  });

  it('warns before losing the last approver (W-19)', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const doc = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    const docId = await addMember(lab, doc, ['pathologist']);

    const warn = await call('POST', `/labs/${lab}/members/${docId}/suspend`, {}, { as: admin });
    expect(code(warn)).toBe('LAST_APPROVER');
    const ok = await call(
      'POST',
      `/labs/${lab}/members/${docId}/suspend`,
      { confirmLastApprover: true },
      { as: admin },
    );
    expect(ok.statusCode).toBe(200);
  });

  it('removes a member but keeps the row (REQ-ACC-11)', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const tech = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    const techId = await addMember(lab, tech, ['lab_technician']);
    const r = await call('POST', `/labs/${lab}/members/${techId}/remove`, {}, { as: admin });
    expect(r.statusCode).toBe(204);
    const list = await call('GET', `/labs/${lab}/members`, undefined, { as: admin });
    expect(list.json<{ data: { id: string }[] }>().data.map((m) => m.id)).not.toContain(techId);
    const [row] = await asOwner(lab, sql`SELECT status FROM app.memberships WHERE id = ${techId}`);
    expect(row?.['status']).toBe('removed');
    // Their roles ended with it, by the admin who removed them. The history stays.
    const roles = await asOwner(
      lab,
      sql`SELECT role, revoked_by FROM app.membership_roles WHERE membership_id = ${techId}`,
    );
    expect(roles).toEqual([{ role: 'lab_technician', revoked_by: admin.id }]);
    const again = await call('POST', `/labs/${lab}/members/${techId}/reactivate`, undefined, {
      as: admin,
    });
    expect(again.statusCode).toBe(404);
  });

  it('emails a reset link and shows the admin no password (REQ-ACC-08)', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const tech = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    const techId = await addMember(lab, tech, ['lab_technician']);
    const r = await call('POST', `/labs/${lab}/members/${techId}/send-password-reset`, undefined, {
      as: admin,
    });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'sent' });
    const mail = identity.email.last('reset_password', tech.email);
    expect(mail?.kind === 'reset_password' && mail.link.includes('#t=')).toBe(true);
  });

  it('records member changes in the audit log (REQ-CMP-01)', async () => {
    const lab = await newLab();
    const admin = await newPerson();
    const tech = await newPerson();
    await addMember(lab, admin, ['lab_admin']);
    const techId = await addMember(lab, tech, ['lab_technician']);
    await call('POST', `/labs/${lab}/members/${techId}/suspend`, {}, { as: admin });
    const events = await asOwner(
      lab,
      sql`SELECT action, actor_user_id FROM audit.audit_events
           WHERE entity_type = 'memberships' AND entity_id = ${techId} AND action = 'update'`,
    );
    expect(events.some((e) => e['actor_user_id'] === admin.id)).toBe(true);
  });
});

describe('pushing out a Lab Admin (SEC-C-66)', () => {
  it('needs a fresh code, and tells every active Lab Admin and the person', async () => {
    const lab = await newLab('active', 'Test Lab A');
    const [admin, target, other, asleep, tech] = await Promise.all([
      newPerson(true, 'Test User 1'),
      newPerson(true, 'Test User 2'),
      newPerson(true, 'Test User 3'),
      newPerson(true, 'Test User 4'),
      newPerson(true, 'Test User 5'),
    ]);
    await addMember(lab, admin, ['lab_admin']);
    const id = await addMember(lab, target, ['lab_admin']);
    await addMember(lab, other, ['lab_admin']);
    const sleeping = await addMember(lab, asleep, ['lab_admin']);
    const techId = await addMember(lab, tech, ['lab_technician']);
    await asOwner(
      lab,
      sql`UPDATE app.memberships SET status = 'suspended', suspended_at = now() WHERE id = ${sleeping}`,
    );
    const url = `/labs/${lab}/members/${id}`;
    const asked = (method: 'POST' | 'PUT', path: string, body: object, mfa = '0') =>
      call(method, path, body, { as: admin, mfa });
    const sentBy = async (work: () => Promise<LightMyRequestResponse>) => {
      const before = identity.email.sent.length;
      const r = await work();
      return { r, sent: identity.email.sent.slice(before) };
    };
    const told = [admin.email, target.email, other.email].sort();

    // Without a fresh code: refused, nothing changed, nobody told.
    for (const action of ['suspend', 'remove']) {
      const { r, sent } = await sentBy(() => asked('POST', `${url}/${action}`, {}, '901'));
      expect(code(r)).toBe('MFA_REQUIRED');
      expect(sent).toEqual([]);
    }
    const old = await asked('PUT', `${url}/roles`, { roles: ['receptionist'] }, '901');
    expect(code(old)).toBe('MFA_REQUIRED');

    for (const [change, work] of [
      ['demoted', () => asked('PUT', `${url}/roles`, { roles: ['receptionist'] })],
      ['suspended', () => asked('POST', `${url}/suspend`, {})],
      ['removed', () => asked('POST', `${url}/remove`, {})],
    ] as const) {
      const { r, sent } = await sentBy(work);
      expect(r.statusCode, change).toBeLessThan(300);
      expect(sent.map((m) => m.to).sort(), change).toEqual(told);
      for (const m of sent) {
        expect(m).toMatchObject({
          kind: 'lab_admin_lost',
          change,
          labName: 'Test Lab A',
          adminName: 'Test User 2',
          changedBy: 'Test User 1',
        });
      }
      // Back to an active Lab Admin for the next one.
      if (change === 'demoted') {
        const again = await sentBy(() => asked('PUT', `${url}/roles`, { roles: ['lab_admin'] }));
        expect(again.sent).toEqual([]);
      } else if (change === 'suspended') await asked('POST', `${url}/reactivate`, {});
    }

    // Leaving by themselves is the same (SEC-C-68).
    const leave = (as: Person, mfa: string) =>
      call('POST', `/labs/${lab}/me/leave`, {}, { as, mfa });
    const refused = await sentBy(() => leave(other, '901'));
    expect(code(refused.r)).toBe('MFA_REQUIRED');
    expect(refused.sent).toEqual([]);
    const left = await sentBy(() => leave(other, '0'));
    expect(left.r.statusCode).toBe(204);
    // The person removed above isn't there any more.
    expect(left.sent.map((m) => m.to).sort()).toEqual([admin.email, other.email].sort());
    for (const m of left.sent) {
      expect(m).toMatchObject({ kind: 'lab_admin_lost', change: 'left', adminName: 'Test User 3' });
    }

    // Anyone else: no code and no email, as before.
    const quiet = await sentBy(() =>
      asked('POST', `/labs/${lab}/members/${techId}/suspend`, {}, '901'),
    );
    expect(quiet.r.statusCode).toBe(200);
    expect(quiet.sent).toEqual([]);
    const someone = await newPerson();
    await addMember(lab, someone, ['receptionist']);
    const gone = await sentBy(() => leave(someone, '901'));
    expect(gone.r.statusCode).toBe(204);
    expect(gone.sent).toEqual([]);
  });
});

describe('leaving a lab (P1-01b, REQ-ACC-10, REQ-ACC-11, REQ-ACC-19)', () => {
  const leave = (lab: string, as?: Person, body: object = {}) =>
    call('POST', `/labs/${lab}/me/leave`, body, as ? { as } : {});
  const labs = async (as: Person) =>
    (await call('GET', '/me/labs', undefined, { as })).json<{
      data: { id: string; onlyLabAdmin: boolean; joinedAt: string }[];
    }>().data;

  it('ends access to that lab at once, keeps the others and the record', async () => {
    const [labA, labB] = [await newLab(), await newLab()];
    const tech = await newPerson();
    const inA = await addMember(labA, tech, ['lab_technician']);
    await addMember(labB, tech, ['lab_technician']);

    expect((await leave(labA, tech)).statusCode).toBe(204);
    expect(code(await call('GET', `/labs/${labA}/context`, undefined, { as: tech }))).toBe(
      'LAB_NOT_FOUND',
    );
    expect(code(await leave(labA, tech))).toBe('LAB_NOT_FOUND');
    expect((await labs(tech)).map((l) => l.id)).toEqual([labB]);

    const [row] = await asOwner(
      labA,
      sql`SELECT m.status, r.revoked_by FROM app.memberships m
            JOIN app.membership_roles r ON r.membership_id = m.id WHERE m.id = ${inA}`,
    );
    expect(row).toEqual({ status: 'removed', revoked_by: tech.id });
    const events = await asOwner(
      labA,
      sql`SELECT actor_user_id FROM audit.audit_events
           WHERE entity_type = 'memberships' AND entity_id = ${inA} AND action = 'update'`,
    );
    expect(events).toEqual([{ actor_user_id: tech.id }]);
  });

  it('needs a session and a membership, and takes no one else’s id', async () => {
    const lab = await newLab();
    const tech = await newPerson();
    const id = await addMember(lab, tech, ['lab_technician']);
    expect((await leave(lab)).statusCode).toBe(401);
    expect(code(await leave(lab, await newPerson()))).toBe('LAB_NOT_FOUND');
    expect((await leave(lab, tech, { membershipId: id })).statusCode).toBe(400);
    expect(await labs(tech)).toHaveLength(1);
  });

  it('keeps the last Lab Admin, and the lab list says so first', async () => {
    const lab = await newLab();
    const [first, second] = [await newPerson(), await newPerson()];
    await addMember(lab, first, ['lab_admin']);
    expect((await labs(first))[0]?.onlyLabAdmin).toBe(true);
    expect(code(await leave(lab, first))).toBe('LAST_LAB_ADMIN');

    await addMember(lab, second, ['lab_admin']);
    expect((await labs(first))[0]?.onlyLabAdmin).toBe(false);
    expect((await leave(lab, first)).statusCode).toBe(204);
    expect((await labs(second))[0]?.onlyLabAdmin).toBe(true);
  });

  it('two Lab Admins leaving at the same moment: one stays', async () => {
    const lab = await newLab();
    const admins = [await newPerson(), await newPerson()];
    for (const a of admins) await addMember(lab, a, ['lab_admin']);
    const answers = await Promise.all(admins.map((a) => leave(lab, a)));
    expect(answers.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    const [left] = await asOwner(
      lab,
      sql`SELECT count(*)::int AS n FROM app.memberships WHERE status = 'active'`,
    );
    expect(left?.['n']).toBe(1);
  });

  it('asks the last approver to confirm (W-19)', async () => {
    const lab = await newLab();
    const doctor = await newPerson();
    await addMember(lab, await newPerson(), ['lab_admin']);
    await addMember(lab, doctor, ['pathologist']);
    expect(code(await leave(lab, doctor))).toBe('LAST_APPROVER');
    expect((await leave(lab, doctor, { confirmLastApprover: true })).statusCode).toBe(204);
  });
});

async function labWithAdmin(status: LabStatus = 'active') {
  const lab = await newLab(status, 'Invite Synthetic Lab');
  const admin = await newPerson(true, 'Inviting Admin');
  await addMember(lab, admin, ['lab_admin']);
  return { lab, admin };
}

async function invite(
  lab: string,
  admin: Person,
  email: string,
  roles: RoleKey[] = ['lab_technician'],
) {
  const r = await call(
    'POST',
    `/labs/${lab}/invitations`,
    { invitations: [{ email, roles }] },
    { as: admin, key: key() },
  );
  expect(r.statusCode).toBe(201);
  const mail = identity.email.last('invitation', email);
  if (mail?.kind !== 'invitation') throw new Error('no invitation email');
  expect(mail.link.startsWith(`${WEB_ORIGIN}/invite#t=`)).toBe(true);
  return {
    id: r.json<{ data: { id: string }[] }>().data[0]?.id ?? '',
    token: new URL(mail.link).hash.replace('#t=', ''),
  };
}

describe('invitations (REQ-ACC-06, D-38, SEC-B-32, SEC-B-35)', () => {
  it('invites, previews and accepts, with roles granted by the inviter', async () => {
    const { lab, admin } = await labWithAdmin();
    const invitee = await newPerson();
    const { token } = await invite(lab, admin, invitee.email, ['pathologist']);

    const preview = await call('POST', '/invitations/preview', { token });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      state: 'live',
      labName: 'Invite Synthetic Lab',
      inviterName: 'Inviting Admin',
      roles: ['pathologist'],
      email: invitee.email,
    });

    const accepted = await call('POST', '/invitations/accept', { token }, { as: invitee });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json<{ lab: { id: string } }>().lab.id).toBe(lab);

    const ctx = await call('GET', `/labs/${lab}/context`, undefined, { as: invitee });
    expect(ctx.json<{ roles: string[] }>().roles).toEqual(['pathologist']);
    const [grant] = await asOwner(
      lab,
      sql`SELECT r.granted_by FROM app.membership_roles r JOIN app.memberships m ON m.id = r.membership_id
           WHERE m.user_id = ${invitee.id}`,
    );
    expect(grant?.['granted_by']).toBe(admin.id);

    // Single use.
    const again = await call('POST', '/invitations/accept', { token }, { as: invitee });
    expect(code(again)).toBe('INVITATION_INACTIVE');
    const after = await call('POST', '/invitations/preview', { token });
    expect(after.json<{ state: string }>().state).toBe('used');
    const list = await call('GET', `/labs/${lab}/invitations`, undefined, { as: admin });
    expect(list.json<{ data: { status: string }[] }>().data[0]?.status).toBe('accepted');
  });

  describe('roles that can’t go together (D-85, SEC-B-37, SEC-C-61)', () => {
    const rolesOf = async (lab: string, id: string): Promise<unknown[]> =>
      (
        await asOwner(
          lab,
          sql`SELECT role::text AS role FROM app.membership_roles
               WHERE membership_id = ${id} AND revoked_at IS NULL ORDER BY role::text`,
        )
      ).map((r) => r['role']);

    it('refuses them for a member, also when Lab Admin is what held them together', async () => {
      const { lab, admin } = await labWithAdmin();
      const person = await newPerson();
      const id = await addMember(lab, person, ['receptionist']);
      const set = (roles: RoleKey[]) =>
        call(
          'PUT',
          `/labs/${lab}/members/${id}/roles`,
          { roles, confirmLastApprover: true },
          { as: admin },
        );
      for (const r of ['pathologist', 'lab_technician', 'lab_manager'] as const) {
        const refused = await set(['finance_officer', r]);
        expect([refused.statusCode, code(refused)]).toEqual([409, 'ROLES_CONFLICT']);
      }
      expect(await rolesOf(lab, id)).toEqual(['receptionist']);
      expect((await set(['lab_technician', 'receptionist'])).statusCode).toBe(200);
      // Swapping one side for the other is fine.
      expect((await set(['finance_officer'])).statusCode).toBe(200);
      expect((await set(['lab_admin', 'finance_officer', 'pathologist'])).statusCode).toBe(200);
      expect(code(await set(['finance_officer', 'pathologist']))).toBe('ROLES_CONFLICT');
      expect((await set(['pathologist'])).statusCode).toBe(200);
    });

    it('refuses them in an invitation, new or sent again', async () => {
      const { lab, admin } = await labWithAdmin();
      const to = await newPerson();
      const before = identity.email.sent.length;
      const r = await call(
        'POST',
        `/labs/${lab}/invitations`,
        { invitations: [{ email: to.email, roles: ['finance_officer', 'lab_technician'] }] },
        { as: admin, key: key() },
      );
      expect(code(r)).toBe('ROLES_CONFLICT');
      // One sent before the rule.
      const { id, token } = await invite(lab, admin, to.email);
      await asOwner(
        lab,
        sql`UPDATE app.invitations SET roles = '{finance_officer,lab_technician}' WHERE id = ${id}`,
      );
      const again = `/labs/${lab}/invitations/${id}/resend`;
      expect(code(await call('POST', again, undefined, { as: admin, key: key() }))).toBe(
        'ROLES_CONFLICT',
      );
      expect(code(await call('POST', '/invitations/accept', { token }, { as: to }))).toBe(
        'ROLES_CONFLICT',
      );
      expect(identity.email.sent).toHaveLength(before + 1);
    });

    it('counts what a member of this lab already holds when they accept, and only this lab', async () => {
      const { lab, admin } = await labWithAdmin();
      const person = await newPerson();
      const id = await addMember(lab, person, ['lab_technician']);
      const { token } = await invite(lab, admin, person.email, ['finance_officer']);
      const refused = await call('POST', '/invitations/accept', { token }, { as: person });
      expect(code(refused)).toBe('ROLES_CONFLICT');
      expect(refused.body).not.toContain('lab_technician');
      expect(await rolesOf(lab, id)).toEqual(['lab_technician']);
      // The invitation is still there for when the Lab Admin has sorted it out.
      await call(
        'PUT',
        `/labs/${lab}/members/${id}/roles`,
        { roles: ['receptionist'] },
        { as: admin },
      );
      expect(
        (await call('POST', '/invitations/accept', { token }, { as: person })).statusCode,
      ).toBe(200);
      expect(await rolesOf(lab, id)).toEqual(['finance_officer', 'receptionist']);

      const elsewhere = await labWithAdmin();
      const other = await invite(elsewhere.lab, elsewhere.admin, person.email, ['lab_technician']);
      const joined = await call(
        'POST',
        '/invitations/accept',
        { token: other.token },
        { as: person },
      );
      expect(joined.statusCode, joined.body).toBe(200);
    });

    it('holds in the database when two changes meet', async () => {
      const { lab } = await labWithAdmin();
      // Several rounds, so the two really run at the same time at least once.
      for (let i = 0; i < 8; i += 1) {
        const id = await addMember(lab, await newPerson(), ['auditor']);
        const give = (role: RoleKey) =>
          asOwner(
            lab,
            sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
                VALUES (${lab}, ${id}, ${role}::app.role_key)`,
          );
        const both = await Promise.allSettled([give('finance_officer'), give('lab_technician')]);
        const failed = both.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
        expect(failed).toHaveLength(1);
        expect(failed[0]).toMatchObject({ cause: { constraint: 'membership_roles_mix' } });
        expect(await rolesOf(lab, id)).toHaveLength(2);
      }
      const id = await addMember(lab, await newPerson(), ['lab_admin', 'finance_officer', 'lab_manager']); // prettier-ignore
      await expect(
        asOwner(
          lab,
          sql`UPDATE app.membership_roles SET revoked_at = now(), revoked_by = ${randomUUID()}
               WHERE membership_id = ${id} AND role = 'lab_admin'`,
        ),
      ).rejects.toMatchObject({ cause: { constraint: 'membership_roles_mix' } });
    });
  });

  it('gives a removed person who comes back only the roles of the new invite (REQ-ACC-09, ACC-11)', async () => {
    const { lab, admin } = await labWithAdmin();
    const back = await newPerson();
    const id = await addMember(lab, back, ['lab_admin', 'pathologist']);
    const gone = await call(
      'POST',
      `/labs/${lab}/members/${id}/remove`,
      { confirmLastApprover: true },
      { as: admin },
    );
    expect(gone.statusCode).toBe(204);
    const { token } = await invite(lab, admin, back.email, ['receptionist']);
    expect((await call('POST', '/invitations/accept', { token }, { as: back })).statusCode).toBe(
      200,
    );
    const ctx = await call('GET', `/labs/${lab}/context`, undefined, { as: back });
    expect(ctx.json<{ roles: string[] }>().roles).toEqual(['receptionist']);
  });

  it('ends roles left over from a removal before that rule (REQ-ACC-09)', async () => {
    const { lab, admin } = await labWithAdmin();
    const back = await newPerson();
    const id = await addMember(lab, back, ['lab_admin']);
    await asOwner(
      lab,
      sql`UPDATE app.memberships SET status = 'removed', removed_at = now() WHERE id = ${id}`,
    );
    const { token } = await invite(lab, admin, back.email, ['auditor']);
    await call('POST', '/invitations/accept', { token }, { as: back });
    const ctx = await call('GET', `/labs/${lab}/context`, undefined, { as: back });
    expect(ctx.json<{ roles: string[] }>().roles).toEqual(['auditor']);
  });

  it('ends the invitations of someone who is removed, suspended, leaves or can no longer invite (SEC-C-58)', async () => {
    const { lab, admin } = await labWithAdmin();
    const ways: ((id: string, who: Person) => Promise<LightMyRequestResponse>)[] = [
      (id) => call('POST', `/labs/${lab}/members/${id}/remove`, {}, { as: admin }),
      (id) => call('POST', `/labs/${lab}/members/${id}/suspend`, {}, { as: admin }),
      (_id, who) => call('POST', `/labs/${lab}/me/leave`, {}, { as: who }),
      (id) =>
        call('PUT', `/labs/${lab}/members/${id}/roles`, { roles: ['receptionist'] }, { as: admin }),
    ];
    const kept = await invite(lab, admin, (await newPerson()).email);
    for (const way of ways) {
      const inviter = await newPerson();
      const id = await addMember(lab, inviter, ['lab_admin']);
      const second = await newPerson();
      const sent = await invite(lab, inviter, second.email, ['lab_admin']);
      expect((await way(id, inviter)).statusCode).toBeLessThan(300);
      const r = await call('POST', '/invitations/accept', { token: sent.token }, { as: second });
      expect(code(r)).toBe('INVITATION_INACTIVE');
      const list = await call('GET', `/labs/${lab}/invitations`, undefined, { as: admin });
      const statuses = new Map(
        list
          .json<{ data: { id: string; status: string }[] }>()
          .data.map((i) => [i.id, i.status] as const),
      );
      expect(statuses.get(sent.id)).toBe('revoked');
      expect(statuses.get(kept.id)).toBe('pending');
    }
  });

  it('refuses an invitation left over from before that rule (SEC-C-58)', async () => {
    const { lab, admin } = await labWithAdmin();
    const inviter = await newPerson();
    const id = await addMember(lab, inviter, ['lab_admin']);
    const invitee = await newPerson();
    const { token } = await invite(lab, inviter, invitee.email);
    await asOwner(
      lab,
      sql`UPDATE app.memberships SET status = 'removed', removed_at = now() WHERE id = ${id}`,
    );
    expect(code(await call('POST', '/invitations/accept', { token }, { as: invitee }))).toBe(
      'INVITATION_INACTIVE',
    );
    expect(admin.id).not.toBe(inviter.id);
  });

  it('works only for the invited, verified address', async () => {
    const { lab, admin } = await labWithAdmin();
    const invitee = await newPerson(false);
    const other = await newPerson();
    const { token } = await invite(lab, admin, invitee.email);
    expect(code(await call('POST', '/invitations/accept', { token }, { as: other }))).toBe(
      'INVITATION_WRONG_EMAIL',
    );
    expect(code(await call('POST', '/invitations/accept', { token }, { as: invitee }))).toBe(
      'EMAIL_NOT_VERIFIED',
    );
    expect((await call('POST', '/invitations/accept', { token })).statusCode).toBe(401);
  });

  it('expires after 72 hours', async () => {
    const { lab, admin } = await labWithAdmin();
    const invitee = await newPerson();
    const { id, token } = await invite(lab, admin, invitee.email);
    await asOwner(
      lab,
      sql`UPDATE app.invitations SET created_at = now() - interval '73 hours',
                 expires_at = now() - interval '1 hour' WHERE id = ${id}`,
    );
    await asOwner(
      lab,
      sql`UPDATE identity.one_time_tokens SET created_at = now() - interval '73 hours',
                 expires_at = now() - interval '1 hour'
           WHERE tenant_id = ${lab} AND purpose = 'invitation'`,
    );
    expect(
      (await call('POST', '/invitations/preview', { token })).json<{ state: string }>().state,
    ).toBe('expired');
    expect(code(await call('POST', '/invitations/accept', { token }, { as: invitee }))).toBe(
      'INVITATION_EXPIRED',
    );
    const list = await call('GET', `/labs/${lab}/invitations`, undefined, { as: admin });
    expect(list.json<{ data: { status: string }[] }>().data[0]?.status).toBe('expired');
  });

  it('can be revoked, and a resend kills the old link', async () => {
    const { lab, admin } = await labWithAdmin();
    const invitee = await newPerson();
    const first = await invite(lab, admin, invitee.email);

    const resent = await call('POST', `/labs/${lab}/invitations/${first.id}/resend`, undefined, {
      as: admin,
    });
    expect(resent.statusCode).toBe(201);
    const mail = identity.email.last('invitation', invitee.email);
    const second = mail?.kind === 'invitation' ? new URL(mail.link).hash.replace('#t=', '') : '';
    expect(second).not.toBe(first.token);
    expect(
      code(await call('POST', '/invitations/accept', { token: first.token }, { as: invitee })),
    ).toBe('INVITATION_INACTIVE');

    const newId = resent.json<{ id: string }>().id;
    const revoked = await call('POST', `/labs/${lab}/invitations/${newId}/revoke`, undefined, {
      as: admin,
    });
    expect(revoked.json<{ status: string }>().status).toBe('revoked');
    expect(
      code(await call('POST', '/invitations/accept', { token: second }, { as: invitee })),
    ).toBe('INVITATION_INACTIVE');
  });

  it('looks the same for an address that already has an account (SEC-B-32)', async () => {
    const { lab, admin } = await labWithAdmin();
    const existing = await newPerson();
    const fresh = `nobody-${randomUUID().slice(0, 8)}@example.test`;
    const a = await call(
      'POST',
      `/labs/${lab}/invitations`,
      { invitations: [{ email: existing.email, roles: ['auditor'] }] },
      { as: admin, key: key() },
    );
    const b = await call(
      'POST',
      `/labs/${lab}/invitations`,
      { invitations: [{ email: fresh, roles: ['auditor'] }] },
      { as: admin, key: key() },
    );
    const shape = (r: LightMyRequestResponse) =>
      Object.keys(r.json<{ data: Record<string, unknown>[] }>().data[0] ?? {}).sort();
    expect(a.statusCode).toBe(b.statusCode);
    expect(shape(a)).toEqual(shape(b));
  });

  it('needs fresh MFA for any invitation or resend in an active lab (SEC-C-31)', async () => {
    const { lab, admin } = await labWithAdmin();
    const invitee = await newPerson();
    const body = { invitations: [{ email: invitee.email, roles: ['receptionist'] }] };
    const stale = await call('POST', `/labs/${lab}/invitations`, body, {
      as: admin,
      key: key(),
      mfa: '3600',
    });
    expect(code(stale)).toBe('MFA_REQUIRED');
    const { id } = await invite(lab, admin, invitee.email, ['receptionist']);
    const resend = await call('POST', `/labs/${lab}/invitations/${id}/resend`, undefined, {
      as: admin,
      mfa: '3600',
    });
    expect(code(resend)).toBe('MFA_REQUIRED');

    // A pending lab's admin may have no MFA yet, except to invite another admin.
    const pending = await labWithAdmin('pending_review');
    const early = await call('POST', `/labs/${pending.lab}/invitations`, body, {
      as: pending.admin,
      key: key(),
      mfa: 'none',
    });
    expect(early.statusCode).toBe(201);
    const adminInvite = await call(
      'POST',
      `/labs/${pending.lab}/invitations`,
      { invitations: [{ email: invitee.email, roles: ['lab_admin'] }] },
      { as: pending.admin, key: key(), mfa: 'none' },
    );
    expect(code(adminInvite)).toBe('MFA_REQUIRED');
  });

  it('needs fresh MFA to invite a Lab Admin, and only grantable roles', async () => {
    const { lab, admin } = await labWithAdmin();
    const r = await call(
      'POST',
      `/labs/${lab}/invitations`,
      { invitations: [{ email: 'admin2@example.test', roles: ['lab_admin'] }] },
      { as: admin, key: key(), mfa: '3600' },
    );
    expect(code(r)).toBe('MFA_REQUIRED');
    const tech = await newPerson();
    await addMember(lab, tech, ['lab_technician']);
    const notAllowed = await call(
      'POST',
      `/labs/${lab}/invitations`,
      { invitations: [{ email: 'x@example.test', roles: ['receptionist'] }] },
      { as: tech, key: key() },
    );
    expect(notAllowed.statusCode).toBe(403);
  });

  it('names a pending lab "an unverified laboratory" and stops at 5 invites (SEC-B-03)', async () => {
    const { lab, admin } = await labWithAdmin('pending_review');
    const invitee = await newPerson();
    const { token } = await invite(lab, admin, invitee.email);
    expect(
      (await call('POST', '/invitations/preview', { token })).json<{ labName: string }>().labName,
    ).toBe(UNVERIFIED_LAB_NAME);
    const more = Array.from({ length: INVITES_WHILE_PENDING - 1 }, (_, i) => ({
      email: `more-${String(i)}@example.test`,
      roles: ['auditor'],
    }));
    expect(
      (
        await call(
          'POST',
          `/labs/${lab}/invitations`,
          { invitations: more },
          { as: admin, key: key() },
        )
      ).statusCode,
    ).toBe(201);
    const over = await call(
      'POST',
      `/labs/${lab}/invitations`,
      { invitations: [{ email: 'one-more@example.test', roles: ['auditor'] }] },
      { as: admin, key: key() },
    );
    expect(over.statusCode).toBe(429);
    expect(code(over)).toBe('INVITE_LIMIT_REACHED');
  });

  it('stops an admin at the daily limit (SEC-B-35)', async () => {
    const { lab, admin } = await labWithAdmin();
    for (let i = 0; i < INVITES_PER_ADMIN_PER_DAY; i += 1) {
      await asOwner(
        lab,
        sql`INSERT INTO app.invitations (tenant_id, email, roles, token_hash, invited_by, expires_at)
            VALUES (${lab}, ${`bulk-${String(i)}@example.test`}, '{auditor}',
                    encode(sha256(convert_to(${randomUUID()}, 'UTF8')), 'hex'), ${admin.id},
                    now() + interval '1 hour')`,
      );
    }
    const over = await call(
      'POST',
      `/labs/${lab}/invitations`,
      { invitations: [{ email: 'over@example.test', roles: ['auditor'] }] },
      { as: admin, key: key() },
    );
    expect(code(over)).toBe('INVITE_LIMIT_REACHED');
  });

  it('replays a retried invite instead of sending it twice (REQ-ORD-05)', async () => {
    const { lab, admin } = await labWithAdmin();
    const k = key();
    const body = { invitations: [{ email: 'retry@example.test', roles: ['auditor'] }] };
    const first = await call('POST', `/labs/${lab}/invitations`, body, { as: admin, key: k });
    const second = await call('POST', `/labs/${lab}/invitations`, body, { as: admin, key: k });
    expect(second.headers[HEADERS.replayed]).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(identity.email.sent.filter((m) => m.to === 'retry@example.test')).toHaveLength(1);
  });

  it('leaves one sealed outbox row per invitation, readable by nobody (P0-10a)', async () => {
    const { lab, admin } = await labWithAdmin();
    const email = `sealed-${randomUUID().slice(0, 8)}@example.test`;
    const { id, token } = await invite(lab, admin, email);
    const rows = await asOwner(
      lab,
      sql`SELECT o.topic, o.sealed, o.expires_at = i.expires_at AS same_expiry
            FROM app.outbox o JOIN app.invitations i ON i.id = o.ref_id WHERE i.id = ${id}`,
    );
    expect(rows).toEqual([
      { topic: 'email.invitation', sealed: expect.any(String) as string, same_expiry: true },
    ]);
    const sealed = String(rows[0]?.['sealed']);
    for (const text of [sealed, Buffer.from(sealed, 'base64url').toString('latin1')]) {
      expect(text).not.toContain(email);
      expect(text).not.toContain(token);
    }
  });

  it('leaves no outbox row when the request fails after writing it (P0-10a)', async () => {
    const { lab, admin } = await labWithAdmin();
    // The first invitation is written, then the second fails the whole request.
    const real = identity.email.invitation.bind(identity.email);
    let calls = 0;
    identity.email.invitation = async (...args) => {
      await real(...args);
      if (++calls === 2) throw new Error('synthetic failure');
    };
    const r = await call(
      'POST',
      `/labs/${lab}/invitations`,
      {
        invitations: [
          { email: 'first@example.test', roles: ['auditor'] },
          { email: 'second@example.test', roles: ['auditor'] },
        ],
      },
      { as: admin, key: key() },
    );
    expect(r.statusCode).toBe(500);
    expect(calls).toBe(2);
    expect(await asOwner(lab, sql`SELECT 1 FROM app.outbox`)).toEqual([]);
    expect(await asOwner(lab, sql`SELECT 1 FROM jobs.pending WHERE tenant_id = ${lab}`)).toEqual(
      [],
    );
  });

  it('refuses an unknown or malformed token', async () => {
    const unknown = 'A'.repeat(43);
    expect(code(await call('POST', '/invitations/preview', { token: unknown }))).toBe(
      'TOKEN_INVALID',
    );
    expect((await call('POST', '/invitations/preview', { token: 'short' })).statusCode).toBe(400);
  });

  it('is never readable from another lab', async () => {
    const a = await labWithAdmin();
    const b = await labWithAdmin();
    const invitee = await newPerson();
    const { id } = await invite(a.lab, a.admin, invitee.email);
    const cross = await call('POST', `/labs/${b.lab}/invitations/${id}/revoke`, undefined, {
      as: b.admin,
    });
    expect(cross.statusCode).toBe(404);
    const list = await call('GET', `/labs/${b.lab}/invitations`, undefined, { as: b.admin });
    expect(list.json<{ data: unknown[] }>().data).toEqual([]);
  });
});

describe('locked and pending sessions', () => {
  it('can not use lab routes', async () => {
    const lab = await newLab();
    const tech = await newPerson();
    await addMember(lab, tech, ['lab_technician']);
    const r = await send(app, {
      method: 'GET',
      url: `/api/v1/labs/${lab}/context`,
      user: tech.id,
      headers: { [STATE_HEADER]: 'locked' },
    });
    expect(code(r)).toBe('SESSION_LOCKED');
  });
});

describe('extra permissions (REQ-ACC-24, REQ-ACC-23, D-80, D-84, SEC-B-36)', () => {
  interface Addon {
    permission: string;
    endsOn: string | null;
    reason?: string;
  }
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const start = async (...held: RoleKey[]) => {
    const { lab, admin } = await labWithAdmin();
    const person = await newPerson();
    const id = await addMember(lab, person, held);
    const set = (body: object, opts: Call = {}) =>
      call(
        'PUT',
        `/labs/${lab}/members/${id}/roles`,
        { roles: held, confirmLastApprover: true, ...body },
        { as: admin, ...opts },
      );
    const may = async () =>
      (await call('GET', `/labs/${lab}/context`, undefined, { as: person })).json<{
        permissions: string[];
      }>().permissions;
    const mine = async () =>
      (await call('GET', `/labs/${lab}/me/addons`, undefined, { as: person })).json<{
        data: { permission: string; state: string; endsOn: string | null; reason: string; grantedBy: string }[]; // prettier-ignore
      }>().data;
    return { lab, admin, person, id, set, may, mine };
  };
  const CASH: Addon = { permission: 'billing.payments.record', endsOn: null };
  const PRICES: Addon = { permission: 'catalog.manage', endsOn: null };
  const reason = 'Synthetic reason';

  it('works from the next request, is shown to the member, and ends when taken away', async () => {
    const { set, may, mine, lab, id } = await start('lab_manager');
    expect(await may()).not.toContain(CASH.permission);
    const given = await set({ addons: [{ ...CASH, endsOn: inDays(30) }], reason });
    expect(given.statusCode, given.body).toBe(200);
    expect(given.json()).toMatchObject({
      addons: [{ permission: CASH.permission, endsOn: inDays(30), reason }],
    });
    expect(await may()).toContain(CASH.permission);
    expect(await mine()).toMatchObject([
      { permission: CASH.permission, state: 'active', endsOn: inDays(30), reason },
    ]);
    // Left out: no change. The same again: no change, no reason needed.
    expect((await set({})).json<{ addons: unknown[] }>().addons).toHaveLength(1);
    expect((await set({ addons: [{ ...CASH, endsOn: inDays(30) }] })).statusCode).toBe(200);
    expect(await mine()).toHaveLength(1);

    expect((await set({ addons: [] })).json()).toMatchObject({ addons: [] });
    expect(await may()).not.toContain(CASH.permission);
    expect(await mine()).toMatchObject([{ state: 'taken_away' }]);
    const events = await asOwner(
      lab,
      sql`SELECT action, changes::text AS changes FROM audit.audit_events
           WHERE entity_type LIKE '%membership_permission_grants' ORDER BY id`,
    );
    expect(events).toHaveLength(2);
    expect(String(events[0]?.['changes'])).toContain(reason);
    expect(id).toBeTruthy();
  });

  it('needs a fresh code, a reason, and someone else to give it', async () => {
    const { set, admin, lab } = await start('lab_manager');
    const addons = [PRICES];
    expect(code(await set({ addons, reason }, { mfa: String(16 * 60) }))).toBe('MFA_REQUIRED');
    const noReason = await set({ addons });
    expect(noReason.json()).toMatchObject({ errors: [{ pointer: '/body/reason' }] });
    const members = (await call('GET', `/labs/${lab}/members`, undefined, { as: admin })).json<{
      data: { id: string; isYou: boolean }[];
    }>().data;
    const me = members.find((m) => m.isYou)?.id ?? '';
    const own = await call(
      'PUT',
      `/labs/${lab}/members/${me}/roles`,
      { roles: ['lab_admin'], addons, reason },
      { as: admin },
    );
    expect(code(own)).toBe('ROLE_NOT_GRANTABLE');
  });

  it('refuses what is not on the list, twice, already allowed, or in the past', async () => {
    const { set } = await start('lab_manager');
    for (const permission of ['results.read', 'results.approve', 'members.manage', 'audit.read']) {
      const r = await set({ addons: [{ permission, endsOn: null }], reason });
      expect(code(r), permission).toBe('VALIDATION_FAILED');
    }
    expect(code(await set({ addons: [PRICES, PRICES], reason }))).toBe('VALIDATION_FAILED');
    const byRole = { permission: 'bookings.manage', endsOn: null };
    expect(code(await set({ addons: [byRole], reason }))).toBe('ADDON_HELD');
    const past = await set({ addons: [PRICES, { ...CASH, endsOn: inDays(-2) }], reason });
    expect(past.json()).toMatchObject({ errors: [{ pointer: '/body/addons/1/endsOn' }] });
    // Nothing of a refused change stays.
    expect((await set({})).json()).toMatchObject({ addons: [] });
  });

  it('keeps results and money apart', async () => {
    const refused: [RoleKey[], string][] = [
      [['finance_officer'], 'analytics.clinical'],
      [['receptionist'], 'analytics.clinical'],
      [['lab_technician'], 'billing.payments.record'],
      [['pathologist'], 'billing.payments.record'],
      [['lab_manager', 'pathologist'], 'billing.payments.record'],
      [['lab_manager'], 'billing.adjust'],
      [['auditor'], 'bookings.manage'],
      [['lab_technician'], 'catalog.manage'],
      [['lab_manager', 'pathologist'], 'catalog.manage'],
    ];
    const { set } = await start('receptionist');
    for (const [held, permission] of refused) {
      const r = await set({ roles: held, addons: [{ permission, endsOn: null }], reason });
      expect(code(r), `${held.join()} ${permission}`).toBe('ADDON_NOT_ALLOWED');
    }
  });

  it('checks again when roles change, here and by invitation', async () => {
    const { lab, admin, person, set } = await start('lab_manager');
    await set({ addons: [CASH], reason });
    expect(code(await set({ roles: ['lab_technician'] }))).toBe('ADDON_CONFLICT');
    const { token } = await invite(lab, admin, person.email, ['pathologist']);
    expect(code(await call('POST', '/invitations/accept', { token }, { as: person }))).toBe(
      'ADDON_CONFLICT',
    );
    // Together in one change it works, and so does a role that has it.
    expect((await set({ roles: ['lab_technician'], addons: [] })).statusCode).toBe(200);
    await set({ roles: ['lab_manager'], addons: [CASH], reason });
    expect((await set({ roles: ['receptionist'] })).statusCode).toBe(200);
  });

  it('stops at its end date without any job, and the hourly tidy records it', async () => {
    const { lab, id, set, may, mine } = await start('lab_manager');
    // Given yesterday, over a minute ago.
    await asOwner(
      lab,
      sql`INSERT INTO app.membership_permission_grants
            (tenant_id, membership_id, permission, reason, granted_by, granted_at, expires_at)
          VALUES (${lab}, ${id}, ${PRICES.permission}, ${reason}, ${randomUUID()},
                  now() - interval '1 day', now() - interval '1 minute')`,
    );
    expect(await may()).not.toContain(PRICES.permission);
    expect(await mine()).toMatchObject([{ state: 'ended' }]);
    // It doesn't stand in the way of a new one.
    expect((await set({ addons: [PRICES], reason })).statusCode).toBe(200);
    expect((await mine()).map((a) => a.state).sort()).toEqual(['active', 'ended']);
    const ends = await asOwner(
      lab,
      sql`SELECT revoked_at = expires_at AS on_time, revoked_by FROM app.membership_permission_grants
           WHERE revoked_at IS NOT NULL`,
    );
    expect(ends).toEqual([{ on_time: true, revoked_by: null }]);
  });

  it('ends with the membership', async () => {
    const { lab, admin, id, set } = await start('receptionist');
    await set({ addons: [PRICES], reason });
    await call('POST', `/labs/${lab}/members/${id}/remove`, {}, { as: admin });
    expect(
      await asOwner(
        lab,
        sql`SELECT 1 FROM app.membership_permission_grants WHERE revoked_at IS NULL`,
      ),
    ).toEqual([]);
  });

  it('holds in the database: one list, no change after, and when two changes meet', async () => {
    const { lab, id } = await start('lab_manager');
    const give = (to: string, permission: string) =>
      asOwner(
        lab,
        sql`INSERT INTO app.membership_permission_grants
              (tenant_id, membership_id, permission, reason, granted_by)
            VALUES (${lab}, ${to}, ${permission}, ${reason}, ${randomUUID()})`,
      );
    for (const p of PERMISSIONS) {
      if ((ADDON_PERMISSIONS as readonly string[]).includes(p)) continue;
      await expect(give(id, p), p).rejects.toMatchObject({
        cause: { constraint: 'membership_permission_grants_listed' },
      });
    }
    await expect(give(id, 'billing.adjust')).rejects.toMatchObject({
      cause: { constraint: 'membership_permission_grants_mix' },
    });
    await give(id, 'catalog.manage');
    await expect(
      asOwner(lab, sql`UPDATE app.membership_permission_grants SET reason = 'Another reason'`),
    ).rejects.toThrow();

    // Nothing that writes for an Auditor, here too (security/36).
    const auditor = await addMember(lab, await newPerson(), ['auditor']);
    await expect(give(auditor, 'catalog.manage')).rejects.toMatchObject({
      cause: { constraint: 'membership_permission_grants_mix' },
    });

    // Several rounds, so the two really run at the same time at least once.
    for (let i = 0; i < 8; i += 1) {
      const member = await addMember(lab, await newPerson(), ['lab_manager']);
      const both = await Promise.allSettled([
        give(member, 'billing.payments.record'),
        asOwner(
          lab,
          sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
              VALUES (${lab}, ${member}, 'pathologist')`,
        ),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    }
  });
});

it('the database and the API refuse the same extra permissions, for every mix of roles', async () => {
  const mixes = Array.from({ length: 2 ** ROLE_KEYS.length }, (_, n) =>
    ROLE_KEYS.filter((_role, i) => (n >> i) & 1),
  );
  const asked = mixes.flatMap((held) =>
    ADDON_PERMISSIONS.map((permission) => ({
      held,
      permission,
      refused: refusedAddon(held, permission),
    })),
  );
  const found = await asOwner(
    randomUUID(),
    sql`SELECT q.held, q.permission, q.refused
          FROM jsonb_to_recordset(${JSON.stringify(asked)}::jsonb)
            AS q (held text[], permission text, refused boolean)
         WHERE app.addon_refused(q.held, q.permission) IS DISTINCT FROM q.refused`,
  );
  expect(asked).toHaveLength(2 ** ROLE_KEYS.length * ADDON_PERMISSIONS.length);
  expect(found).toEqual([]);
});

describe('what an Auditor reads (REQ-ACC-23, doc 04 §4.6)', () => {
  const reads = (lab: string) =>
    asOwner(
      lab,
      sql`SELECT action, entity_type, entity_id, actor_user_id, changes FROM audit.audit_events
           WHERE action LIKE 'read.%' ORDER BY id`,
    );

  it('is recorded, one event for each read, with no content', async () => {
    const { lab, admin } = await labWithAdmin();
    const auditor = await newPerson();
    await addMember(lab, auditor, ['auditor']);
    await call('GET', `/labs/${lab}/members`, undefined, { as: admin });
    expect(await reads(lab)).toEqual([]);
    await call('GET', `/labs/${lab}/members`, undefined, { as: auditor });
    await call('GET', `/labs/${lab}/settings/payments`, undefined, { as: auditor });
    const event = { entity_type: 'lab', entity_id: lab, actor_user_id: auditor.id, changes: null };
    expect(await reads(lab)).toEqual([
      { ...event, action: 'read.list_members' },
      { ...event, action: 'read.get_payment_settings' },
    ]);
  });

  it('covers every route an Auditor can read, with names the audit log takes', () => {
    for (const route of API_ROUTES) {
      if (route.access.kind !== 'lab' || route.method !== 'GET') continue;
      const params = Object.fromEntries(pathParams(route.path).map((p) => [p, randomUUID()]));
      const event = readEvent(route, params);
      expect(event.action, route.id).toMatch(/^read\.[a-z0-9_.]{1,57}$/);
      expect(event.entityType, route.id).toMatch(/^[a-z][a-z0-9_.]{0,63}$/);
      expect(Object.values(params)).toContain(event.entityId);
    }
  });
});
