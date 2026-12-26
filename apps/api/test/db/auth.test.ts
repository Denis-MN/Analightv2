// Identity endpoints against Postgres (P0-07, architecture/21, security/15).
// REQ-ACC-12, ACC-13, ACC-14, ACC-15, ACC-18, SEC-B-06, SEC-B-08, SEC-B-32.
//
// Real sessions, CSRF binding and identity functions; a fake login service
// and an in-memory outbox. Covers Security's conditions C1 to C8 and the
// tests listed in architecture/21 section 11. All people are synthetic.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { noMemberships } from '../../src/http/guards.js';
import { totpCodeAt } from '../../src/identity/totp.js';
import { MemoryStorage, testIdentity, WEB_ORIGIN, testPictures } from '../helpers.js';

let db: Database;
let ownerDb: Database;

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

type DbRow = Record<string, unknown>;

/** Setup and checks as the schema owner. The identity tables have no app grants. */
async function asOwner(query: SQL): Promise<DbRow[]> {
  const ctx = { tenantId: randomUUID(), userId: randomUUID(), requestId: 'test-setup' };
  const result = (await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: DbRow[] };
  return result.rows;
}

/** A timestamp column as a Date (raw execute returns text). */
const at = (row: DbRow | undefined, column: string): Date => new Date(String(row?.[column]));

const digestOf = (token: string | undefined) =>
  sql`encode(sha256(convert_to(${token ?? ''}, 'UTF8')), 'hex')`;
let app: FastifyInstance;
let identity: ReturnType<typeof testIdentity>;
const logs: Record<string, unknown>[] = [];

// Plainly fake and low entropy, so it never looks like a real secret (D-73).
const GOOD_PASSWORD = 'aaaa-bbbb-cccc-dddd-1';
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** A browser: keeps cookies and the CSRF token like the web app will. */
class Browser {
  readonly cookies = new Map<string, string>();
  csrf: string | undefined;

  cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  absorb(r: LightMyRequestResponse): void {
    const raw = r.headers['set-cookie'];
    const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
    for (const line of list) {
      const [pair] = line.split(';');
      const eq = pair?.indexOf('=') ?? -1;
      if (!pair || eq < 1) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (/Max-Age=0\b/.test(line) || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    if (r.headers['content-type']?.toString().includes('json') && r.body) {
      const token = r.json<{ csrfToken?: unknown }>().csrfToken;
      if (typeof token === 'string') this.csrf = token;
    }
  }

  async refreshCsrf(): Promise<void> {
    const r = await app.inject({
      method: 'GET',
      url: '/api/v1/csrf',
      headers: { cookie: this.cookieHeader() },
    });
    this.absorb(r);
    this.csrf = r.json<{ token: string }>().token;
  }

  async call(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
  ): Promise<LightMyRequestResponse> {
    if (MUTATING.has(method) && !this.csrf) await this.refreshCsrf();
    const r = await app.inject({
      method,
      url: `/api/v1${url}`,
      ...(payload ? { payload } : {}),
      headers: {
        cookie: this.cookieHeader(),
        ...(MUTATING.has(method) && this.csrf ? { 'x-csrf-token': this.csrf } : {}),
        'user-agent': 'synthetic-browser/1.0',
        ...headers,
      },
    });
    this.absorb(r);
    return r;
  }

  get session(): string | undefined {
    return this.cookies.get('__Host-labflow-session');
  }
}

async function captcha(): Promise<string> {
  const r = await app.inject({ method: 'GET', url: '/api/v1/auth/captcha' });
  const challenge = r.json<Parameters<typeof solveChallenge>[0]['challenge']>();
  const solution = await solveChallenge({ challenge, deriveKey });
  return Buffer.from(JSON.stringify({ challenge, solution })).toString('base64');
}

const fragmentToken = (link: string): string => new URL(link).hash.replace('#t=', '');

function newEmail(): string {
  return `person-${randomUUID().slice(0, 8)}@example.test`;
}

/** Registers, verifies and returns a signed-in browser. */
async function signedUpUser(): Promise<{ b: Browser; email: string; userId: string }> {
  const email = newEmail();
  const b = new Browser();
  const r = await b.call('POST', '/auth/register', {
    fullName: 'Synthetic Person',
    email,
    password: GOOD_PASSWORD,
    captcha: await captcha(),
  });
  expect(r.statusCode).toBe(202);
  const sent = identity.email.last('verify_email', email);
  if (sent?.kind !== 'verify_email') throw new Error('no verification email');
  const v = await b.call('POST', '/auth/verify-email', { token: fragmentToken(sent.link) });
  expect(v.statusCode).toBe(200);
  const signedIn = await b.call('POST', '/auth/login', { email, password: GOOD_PASSWORD });
  expect(signedIn.json()).toMatchObject({ next: 'done' });
  const userId = identity.idp.users.get(email)?.id ?? '';
  return { b, email, userId };
}

async function signIn(
  email: string,
  password = GOOD_PASSWORD,
  extra: object = {},
): Promise<{ b: Browser; r: LightMyRequestResponse }> {
  const b = new Browser();
  const r = await b.call('POST', '/auth/login', { email, password, ...extra });
  return { b, r };
}

/** A signed-in person with two-step sign in on, and a fresh code. */
async function withMfa(): Promise<{
  b: Browser;
  email: string;
  secret: string;
  codes: string[];
}> {
  const { b, email } = await signedUpUser();
  const enroll = await b.call('POST', '/auth/mfa/enroll');
  expect(enroll.statusCode).toBe(200);
  const body = enroll.json<{ qrImage: string; key: string }>();
  expect(body.qrImage).toMatch(/^data:image\/svg\+xml;base64,/);
  const secret = body.key.replace(/ /g, '');
  const now = Date.now();
  const activate = await b.call('POST', '/auth/mfa/activate', { code: totpCodeAt(secret, now) });
  expect(activate.statusCode).toBe(200);
  const codes = activate.json<{ backupCodes: string[] }>().backupCodes;
  expect(codes).toHaveLength(8);
  return { b, email, secret, codes };
}

/** Sets a new password from the emailed link, then signs in. */
async function resetAndSignIn(email: string) {
  const next = 'brand-new-password-for-test';
  await new Browser().call('POST', '/auth/forgot-password', { email });
  const sent = identity.email.last('reset_password', email);
  const r = await new Browser().call('POST', '/auth/reset-password', {
    token: sent?.kind === 'reset_password' ? fragmentToken(sent.link) : '',
    password: next,
  });
  expect(r.statusCode).toBe(204);
  return signIn(email, next);
}

/** A lab with this person in it. */
/** What a Lab Admin saves under Lab settings, Security. */
const setSecurity = (lab: string, minutes: number, requireMfa = false) =>
  ownerDb.withTenant({ tenantId: lab, userId: randomUUID(), requestId: 'test-setup' }, (t) =>
    t.execute(
      sql`INSERT INTO app.lab_security_settings (tenant_id, idle_minutes, require_mfa, updated_by)
          VALUES (${lab}, ${minutes}, ${requireMfa}, app.current_user_id())`,
    ),
  );

async function labWith(userId: string, role: string, name = 'Test Lab A'): Promise<string> {
  const lab = randomUUID();
  const ctx = { tenantId: lab, userId, requestId: 'test-setup' };
  await ownerDb.withTenant(ctx, async (t) => {
    await t.execute(sql`INSERT INTO app.tenants (id, slug, name, status)
                        VALUES (${lab}, ${`lab-${lab.slice(0, 8)}`}, ${name}, 'active')`);
    await t.execute(sql`WITH m AS (INSERT INTO app.memberships (tenant_id, user_id)
                                   VALUES (${lab}, ${userId}) RETURNING id)
                        INSERT INTO app.membership_roles (tenant_id, membership_id, role)
                        SELECT ${lab}, m.id, ${role}::app.role_key FROM m`);
  });
  return lab;
}

async function sessionRow(token: string | undefined): Promise<DbRow | undefined> {
  const rows = await asOwner(
    sql`SELECT * FROM identity.sessions
         WHERE token_hash = ${digestOf(token)} OR previous_hash = ${digestOf(token)}`,
  );
  return rows[0];
}

beforeAll(async () => {
  db = createDatabase({
    connectionString: testUrl('DATABASE_TEST_URL'),
    max: 4,
    applicationName: 'labflow-test',
  });
  ownerDb = createDatabase({
    connectionString: testUrl('DATABASE_TEST_OWNER_URL'),
    max: 2,
    applicationName: 'labflow-test-owner',
  });
  identity = testIdentity(db);
  app = buildApp({
    database: db,
    identity,
    storage: new MemoryStorage(),
    pictures: testPictures,
    webOrigins: [WEB_ORIGIN],
    logLevel: 'info',
    // Every test here calls from one address. The limit itself is tested in app.test.ts.
    rateLimitPerMinute: 10_000,
    logStream: { write: (line) => logs.push(JSON.parse(line) as Record<string, unknown>) },
  });
  await app.ready();
});

beforeEach(async () => {
  // Throttle counts are per IP and email; inject always uses 127.0.0.1.
  await asOwner(sql`DELETE FROM identity.throttle`);
});

afterAll(async () => {
  await app.close();
  await db.close();
  await ownerDb.close();
});

describe('registration and verification (SEC-B-32, C3)', () => {
  it('registers, verifies by a fragment link, and signs in with safe cookie flags', async () => {
    const email = newEmail();
    const b = new Browser();
    const r = await b.call('POST', '/auth/register', {
      fullName: 'Synthetic Person',
      email,
      password: GOOD_PASSWORD,
      captcha: await captcha(),
    });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'check_email' });
    const sent = identity.email.last('verify_email', email);
    expect(sent?.kind).toBe('verify_email');
    const link = sent?.kind === 'verify_email' ? sent.link : '';
    expect(link.startsWith(`${WEB_ORIGIN}/verify-email#t=`)).toBe(true);
    expect(new URL(link).search).toBe('');

    const v = await b.call('POST', '/auth/verify-email', { token: fragmentToken(link) });
    expect(v.statusCode).toBe(200);
    // Confirming never signs anyone in (SEC-C-50).
    expect(v.json()).toEqual({ status: 'confirmed' });
    expect([v.headers['set-cookie']].flat().join()).not.toContain('labflow-session');
    expect(b.session).toBeUndefined();
    expect((await b.call('GET', '/me')).statusCode).toBe(401);

    const signedIn = await b.call('POST', '/auth/login', { email, password: GOOD_PASSWORD });
    expect(signedIn.json()).toMatchObject({ next: 'done' });
    const cookie = [signedIn.headers['set-cookie']]
      .flat()
      .find((c) => c?.startsWith('__Host-labflow-session='));
    expect(cookie).toMatch(/; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=4320\d/);

    const me = await b.call('GET', '/me');
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      user: { email, emailVerified: true, mfaEnabled: false },
      session: { state: 'active', mfaFresh: false, sharedComputer: false },
    });

    const again = await new Browser().call('POST', '/auth/verify-email', {
      token: fragmentToken(link),
    });
    expect(again.statusCode).toBe(400);
    expect(again.json()).toMatchObject({ code: 'TOKEN_INVALID' });
  });

  it('answers the same for an existing email and sends a different email', async () => {
    const { email } = await signedUpUser();
    const before = identity.idp.users.size;
    const r = await new Browser().call('POST', '/auth/register', {
      fullName: 'Someone Else',
      email: email.toUpperCase(),
      password: 'another-long-password-99',
      captcha: await captcha(),
    });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'check_email' });
    expect(identity.idp.users.size).toBe(before);
    expect(identity.email.last('account_exists', email)).toMatchObject({
      signInLink: expect.stringMatching(/\/login$/) as string,
    });
  });

  it('needs a captcha, and a solved one works once', async () => {
    const b = new Browser();
    const base = { fullName: 'Synthetic Person', password: GOOD_PASSWORD };
    const none = await b.call('POST', '/auth/register', { ...base, email: newEmail() });
    expect(none.statusCode).toBe(400);
    const solved = await captcha();
    const first = await b.call('POST', '/auth/register', {
      ...base,
      email: newEmail(),
      captcha: solved,
    });
    expect(first.statusCode).toBe(202);
    const reused = await b.call('POST', '/auth/register', {
      ...base,
      email: newEmail(),
      captcha: solved,
    });
    expect(reused.statusCode).toBe(400);
    expect(reused.json()).toMatchObject({ code: 'CAPTCHA_REQUIRED', captchaRequired: true });
  });

  it('refuses short, breached, personal and over-72-byte passwords (C4)', async () => {
    const tryPassword = async (password: string, fullName = 'Synthetic Person') =>
      new Browser().call('POST', '/auth/register', {
        fullName,
        email: newEmail(),
        password,
        captcha: await captcha(),
      });
    const cases: [string, string][] = [
      ['short-pass', 'too_short'],
      ['passwordpassword', 'breached'],
      ['synthetic-is-my-name-1', 'contains_personal'],
      ['€'.repeat(25), 'too_many_bytes'],
    ];
    for (const [password, code] of cases) {
      const r = await tryPassword(password);
      expect(r.statusCode, code).toBe(400);
      expect(r.json(), code).toMatchObject({
        code: 'PASSWORD_REJECTED',
        errors: [{ pointer: '/body/password', code }],
      });
    }
    expect((await tryPassword('b'.repeat(64))).statusCode).toBe(202);
  });
});

describe('sign in and login protection (REQ-ACC-14, SEC-B-08, C2)', () => {
  it('gives one answer for a wrong password and an unknown email', async () => {
    const { email } = await signedUpUser();
    const wrong = await signIn(email, 'not-the-right-password');
    const unknown = await signIn(newEmail(), 'not-the-right-password');
    expect(wrong.r.statusCode).toBe(401);
    expect(unknown.r.statusCode).toBe(401);
    const strip = (r: LightMyRequestResponse) => {
      const rest = r.json<Record<string, unknown>>();
      delete rest['requestId'];
      return rest;
    };
    expect(strip(wrong.r)).toEqual(strip(unknown.r));
    expect(strip(wrong.r)).toMatchObject({ code: 'LOGIN_FAILED' });
  });

  it('asks for a captcha after 3 failures, then delays, with no lockout of others', async () => {
    const { email } = await signedUpUser();
    const other = await signedUpUser();
    for (let i = 1; i <= 3; i++) {
      const { r } = await signIn(email, 'wrong-password-attempt');
      const body = r.json<{ code: string; captchaRequired?: boolean }>();
      expect(body.code).toBe('LOGIN_FAILED');
      expect(body.captchaRequired).toBe(i >= 3 ? true : undefined);
    }
    const noCaptcha = await signIn(email, 'wrong-password-attempt');
    expect(noCaptcha.r.json()).toMatchObject({ code: 'CAPTCHA_REQUIRED' });
    const fourth = await signIn(email, 'wrong-password-attempt', { captcha: await captcha() });
    expect(fourth.r.json()).toMatchObject({ code: 'LOGIN_FAILED', captchaRequired: true });
    const delayed = await signIn(email, GOOD_PASSWORD, { captcha: await captcha() });
    expect(delayed.r.statusCode).toBe(429);
    expect(Number(delayed.r.headers['retry-after'])).toBeGreaterThan(0);
    expect(delayed.r.json()).toMatchObject({ code: 'RATE_LIMITED', captchaRequired: true });

    // Another account on the same address is unaffected.
    const fine = await signIn(other.email);
    expect(fine.r.statusCode).toBe(200);
  });

  it('keys the throttle by an HMAC, never the email or a plain hash (C2)', async () => {
    const email = newEmail();
    await signIn(email, 'wrong-password-attempt');
    const keys = await asOwner(sql`SELECT key FROM identity.throttle`);
    const plain = await asOwner(sql`SELECT ${digestOf(email)} AS h`);
    expect(keys.length).toBeGreaterThan(0);
    for (const { key } of keys) {
      expect(String(key)).not.toContain('@');
      expect(key).not.toBe(plain[0]?.['h']);
    }
  });

  it('refuses an unverified account and resends the link', async () => {
    const email = newEmail();
    await new Browser().call('POST', '/auth/register', {
      fullName: 'Synthetic Person',
      email,
      password: GOOD_PASSWORD,
      captcha: await captcha(),
    });
    const sentBefore = identity.email.sent.length;
    const { r } = await signIn(email);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
    expect(identity.email.sent.length).toBe(sentBefore + 1);
  });

  it('a shared computer gets a 4 hour session and a cookie without Max-Age', async () => {
    const { email } = await signedUpUser();
    const { b, r } = await signIn(email, GOOD_PASSWORD, { sharedComputer: true });
    expect(r.statusCode).toBe(200);
    const cookie = [r.headers['set-cookie']]
      .flat()
      .find((c) => c?.startsWith('__Host-labflow-session='));
    expect(cookie).not.toMatch(/Max-Age/);
    const row = await sessionRow(b.session);
    const hours = (at(row, 'expires_at').getTime() - at(row, 'created_at').getTime()) / 3600_000;
    expect(hours).toBe(4);
  });

  it('a disabled user is signed out at once (C1)', async () => {
    const { b, userId } = await signedUpUser();
    await asOwner(sql`UPDATE identity.users SET status = 'disabled' WHERE id = ${userId}`);
    const me = await b.call('GET', '/me');
    expect(me.statusCode).toBe(401);
    expect(b.session).toBeUndefined();
  });

  it('pads sign-in answers to the minimum time (C3)', async () => {
    const slow = testIdentity(db, { minResponseMs: 120 });
    const timed = buildApp({
      database: db,
      identity: slow,
      storage: new MemoryStorage(),
      pictures: testPictures,
      memberships: noMemberships,
      webOrigins: [WEB_ORIGIN],
      logLevel: 'silent',
    });
    const csrf = await timed.inject({ method: 'GET', url: '/api/v1/csrf' });
    const token = csrf.json<{ token: string }>().token;
    const start = performance.now();
    const r = await timed.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: newEmail(), password: 'whatever-password-1' },
      headers: { cookie: `__Host-labflow-csrf=${token}`, 'x-csrf-token': token },
    });
    expect(r.statusCode).toBe(401);
    expect(performance.now() - start).toBeGreaterThanOrEqual(115);
    await timed.close();
  });
});

describe('CSRF bound to the session (architecture/21 section 9)', () => {
  it('refuses the pre-sign-in token and another session’s token after sign in', async () => {
    const { email } = await signedUpUser();
    const b = new Browser();
    await b.refreshCsrf();
    const preLogin = b.csrf;
    await b.call('POST', '/auth/login', { email, password: GOOD_PASSWORD });
    expect(b.csrf).not.toBe(preLogin);
    expect(b.cookies.has('__Host-labflow-csrf')).toBe(false);

    const withOld = await b.call('POST', '/auth/lock', undefined, {
      'x-csrf-token': preLogin ?? '',
    });
    expect(withOld.json()).toMatchObject({ code: 'CSRF_FAILED' });
    const other = await signIn(email);
    const withOther = await b.call('POST', '/auth/lock', undefined, {
      'x-csrf-token': other.b.csrf ?? '',
    });
    expect(withOther.json()).toMatchObject({ code: 'CSRF_FAILED' });
    const fresh = await b.call('GET', '/csrf');
    expect(fresh.json<{ token: string }>().token).toBe(b.csrf);
    expect((await b.call('POST', '/auth/lock')).statusCode).toBe(204);
  });
});

describe('rotation, reuse, idle and expiry (REQ-ACC-18, C8)', () => {
  it('rotates after 15 minutes; the old value works for 30 seconds only', async () => {
    const { b } = await signedUpUser();
    const first = b.session;
    await asOwner(
      sql`UPDATE identity.sessions SET rotated_at = now() - interval '16 minutes'
           WHERE token_hash = ${digestOf(first)}`,
    );
    expect((await b.call('GET', '/me')).statusCode).toBe(200);
    const second = b.session;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);

    // In flight with the old value, inside the grace period: still fine.
    const stale = new Browser();
    stale.cookies.set('__Host-labflow-session', first ?? '');
    expect((await stale.call('GET', '/me')).statusCode).toBe(200);

    // After the grace period the old value revokes the whole session.
    await asOwner(
      sql`UPDATE identity.sessions SET rotated_at = now() - interval '31 seconds'
           WHERE previous_hash = ${digestOf(first)}`,
    );
    const reuse = new Browser();
    reuse.cookies.set('__Host-labflow-session', first ?? '');
    expect((await reuse.call('GET', '/me')).statusCode).toBe(401);
    expect((await b.call('GET', '/me')).statusCode).toBe(401);
    const row = await sessionRow(second);
    expect(row).toMatchObject({ state: 'revoked', revoked_reason: 'token_reuse' });
    expect(identity.email.sent.at(-1)).toMatchObject({
      kind: 'session_reuse',
      resetLink: expect.stringMatching(/\/forgot-password$/) as unknown,
    });
  });

  it('locks after the idle timeout, background polls do not count, unlock needs the password', async () => {
    const { b, userId } = await signedUpUser();
    const before = at(await sessionRow(b.session), 'last_activity_at');
    await asOwner(
      sql`UPDATE identity.sessions SET last_activity_at = now() - interval '2 minutes'
           WHERE user_id = ${userId}`,
    );
    await b.call('GET', '/me', undefined, { 'x-labflow-background': '1' });
    const after = at(await sessionRow(b.session), 'last_activity_at');
    expect(after.getTime()).toBeLessThan(before.getTime());

    await asOwner(
      sql`UPDATE identity.sessions SET last_activity_at = now() - interval '16 minutes'
           WHERE user_id = ${userId}`,
    );
    // A background poll still locks (C8: the header never skips a check).
    const polled = await b.call('GET', '/me/sessions', undefined, { 'x-labflow-background': '1' });
    expect(polled.json()).toMatchObject({ code: 'SESSION_LOCKED' });
    const me = await b.call('GET', '/me');
    expect(me.json()).toMatchObject({ session: { state: 'locked' } });

    const wrong = await b.call('POST', '/auth/unlock', { password: 'not-my-password-123' });
    expect(wrong.json()).toMatchObject({ code: 'LOGIN_FAILED' });
    const right = await b.call('POST', '/auth/unlock', { password: GOOD_PASSWORD });
    expect(right.statusCode).toBe(204);
    expect((await b.call('GET', '/me/sessions')).statusCode).toBe(200);
  });

  it('uses the shortest limit of the labs a session opened, on every route (REQ-SET-08)', async () => {
    const { b, userId } = await signedUpUser();
    const lab = async (minutes: number | null): Promise<string> => {
      const id = await labWith(userId, 'receptionist');
      if (minutes !== null) await setSecurity(id, minutes);
      return id;
    };
    const limit = async (): Promise<number> =>
      (await b.call('GET', '/me')).json<{ session: { idleMinutes: number } }>().session.idleMinutes;
    const idleFor = (minutes: number) =>
      asOwner(
        sql`UPDATE identity.sessions SET last_activity_at = now() - make_interval(mins => ${minutes})
             WHERE user_id = ${userId}`,
      );
    const open = async (id: string): Promise<number> =>
      (await b.call('GET', `/labs/${id}/context`)).json<{ idleMinutes: number }>().idleMinutes;
    const [long, short, usual] = [await lab(30), await lab(5), await lab(null)];

    expect(await limit()).toBe(15);
    expect(await open(long)).toBe(30);
    await idleFor(20);
    expect((await b.call('GET', '/me/sessions')).statusCode).toBe(200);
    expect(await open(usual)).toBe(15);
    expect(await open(short)).toBe(5);
    // Opening a lab with a longer limit never lengthens it again.
    expect(await open(long)).toBe(5);
    expect(await limit()).toBe(5);

    // A shorter limit reaches a session that has the lab open. A longer one doesn't.
    const other = await signedUpUser();
    const theirs = await labWith(other.userId, 'receptionist');
    await other.b.call('GET', `/labs/${theirs}/context`);
    await setSecurity(theirs, 10);
    const theirLimit = async (): Promise<unknown> => (await other.b.call('GET', '/me')).json();
    expect(await theirLimit()).toMatchObject({ session: { idleMinutes: 10 } });
    await ownerDb.withTenant(
      { tenantId: theirs, userId: randomUUID(), requestId: 'test-setup' },
      (t) => t.execute(sql`UPDATE app.lab_security_settings SET idle_minutes = 30`),
    );
    expect(await theirLimit()).toMatchObject({ session: { idleMinutes: 10 } });
    // And nobody else's session changed.
    expect(await limit()).toBe(5);

    await idleFor(6);
    // Not a lab route, and still locked: a reload can't get round the lab's rule.
    expect((await b.call('GET', '/me/sessions')).json()).toMatchObject({ code: 'SESSION_LOCKED' });
  });

  it("checks a lab's own limit, even for a session that carries a longer one (SEC-C-65)", async () => {
    const { b, userId } = await signedUpUser();
    const long = await labWith(userId, 'receptionist');
    const short = await labWith(userId, 'receptionist');
    await setSecurity(long, 30);
    await setSecurity(short, 10);
    const idleFor = (minutes: number) =>
      asOwner(
        sql`UPDATE identity.sessions SET last_activity_at = now() - make_interval(mins => ${minutes})
             WHERE user_id = ${userId}`,
      );
    await b.call('GET', `/labs/${long}/context`);
    await idleFor(20);
    expect((await b.call('GET', `/labs/${long}/context`)).statusCode).toBe(200);
    await idleFor(20);
    const refused = await b.call('GET', `/labs/${short}/context`);
    expect([refused.statusCode, refused.json<{ code: string }>().code]).toEqual([
      401,
      'SESSION_LOCKED',
    ]);
    // Locked everywhere, not only for that lab, and noted once.
    expect((await b.call('GET', `/labs/${long}/context`)).json()).toMatchObject({
      code: 'SESSION_LOCKED',
    });
    const events = await asOwner(
      sql`SELECT 1 FROM identity.auth_events
           WHERE user_id = ${userId} AND event = 'auth.session_locked_idle'`,
    );
    expect(events).toHaveLength(1);
  });

  it('5 wrong unlock passwords end the session (security/15 answer 5)', async () => {
    const { b } = await signedUpUser();
    await b.call('POST', '/auth/lock');
    // The account throttle delays the 4th try; clear it to prove the session cap alone.
    for (let i = 0; i < 4; i++) {
      await asOwner(sql`DELETE FROM identity.throttle`);
      const r = await b.call('POST', '/auth/unlock', {
        password: `wrong-password-${String(i)}-xx`,
      });
      expect(r.json()).toMatchObject({ code: 'LOGIN_FAILED' });
    }
    expect((await b.call('GET', '/me')).statusCode).toBe(200);
    await asOwner(sql`DELETE FROM identity.throttle`);
    await b.call('POST', '/auth/unlock', { password: 'wrong-password-4-xx' });
    expect((await b.call('GET', '/me')).statusCode).toBe(401);
    // Without clearing, the 4th try is delayed instead (unlock counts toward the account).
    const { b: c } = await signedUpUser();
    await c.call('POST', '/auth/lock');
    for (let i = 0; i < 4; i++) {
      await c.call('POST', '/auth/unlock', { password: `nope-password-${String(i)}-xx` });
    }
    const fourth = await c.call('POST', '/auth/unlock', { password: GOOD_PASSWORD });
    expect(fourth.statusCode).toBe(429);
  });

  it('stops at the absolute expiry', async () => {
    const { b, userId } = await signedUpUser();
    await asOwner(
      sql`UPDATE identity.sessions SET created_at = now() - interval '13 hours',
             expires_at = now() - interval '1 hour' WHERE user_id = ${userId}`,
    );
    expect((await b.call('GET', '/me')).statusCode).toBe(401);
  });

  it('a session is never bound to an IP, but records it (C7)', async () => {
    const { b } = await signedUpUser();
    expect(await sessionRow(b.session)).toMatchObject({
      ip: '127.0.0.1',
      user_agent: 'synthetic-browser/1.0',
    });
  });
});

describe('MFA, backup codes and step-up (REQ-ACC-15, ACC-16)', () => {
  it('signs in with a code, refuses a replay, and the pending session can do nothing else', async () => {
    const { email, secret } = await withMfa();
    const { b, r } = await signIn(email);
    expect(r.json()).toMatchObject({ next: 'mfa' });
    expect((await b.call('GET', '/me/sessions')).statusCode).toBe(401);
    expect((await b.call('GET', '/me')).json()).toMatchObject({
      session: { state: 'mfa_pending' },
    });

    const bad = await b.call('POST', '/auth/mfa/verify', { code: '000000' });
    expect(bad.json()).toMatchObject({ code: 'MFA_CODE_INVALID' });
    const code = totpCodeAt(secret, Date.now() + 30_000);
    const ok = await b.call('POST', '/auth/mfa/verify', { code });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ next: 'done', codesLeft: 8 });
    expect((await b.call('GET', '/me')).json()).toMatchObject({
      session: { state: 'active', mfaFresh: true },
    });

    const second = await signIn(email);
    const replay = await second.b.call('POST', '/auth/mfa/verify', { code });
    expect(replay.json()).toMatchObject({ code: 'MFA_CODE_INVALID' });
  });

  it('each backup code works once', async () => {
    const { email, codes } = await withMfa();
    const first = await signIn(email);
    const ok = await first.b.call('POST', '/auth/mfa/verify', { backupCode: codes[0] });
    expect(ok.json()).toMatchObject({ next: 'done', codesLeft: 7 });
    const again = await signIn(email);
    const reused = await again.b.call('POST', '/auth/mfa/verify', { backupCode: codes[0] });
    expect(reused.json()).toMatchObject({ code: 'MFA_CODE_INVALID' });
  });

  it('5 wrong codes end the pending session', async () => {
    const { email } = await withMfa();
    const { b } = await signIn(email);
    for (let i = 0; i < 5; i++) await b.call('POST', '/auth/mfa/verify', { code: '000000' });
    expect((await b.call('GET', '/me')).statusCode).toBe(401);
  });

  it('refuses a second enrolment once MFA is on', async () => {
    const { b } = await withMfa();
    const r = await b.call('POST', '/auth/mfa/enroll');
    expect(r.json()).toMatchObject({ code: 'MFA_ALREADY_ENABLED' });
  });

  it('step-up refreshes the MFA time', async () => {
    const { b, secret, email } = await withMfa();
    const userId = identity.idp.users.get(email)?.id ?? '';
    await asOwner(
      sql`UPDATE identity.sessions SET mfa_verified_at = now() - interval '20 minutes'
           WHERE user_id = ${userId}`,
    );
    expect((await b.call('GET', '/me')).json()).toMatchObject({ session: { mfaFresh: false } });
    const r = await b.call('POST', '/auth/step-up', {
      code: totpCodeAt(secret, Date.now() + 30_000),
    });
    expect(r.statusCode).toBe(200);
    expect((await b.call('GET', '/me')).json()).toMatchObject({ session: { mfaFresh: true } });
  });
});

describe('sign out, devices, passwords (REQ-ACC-13, C1)', () => {
  it('signs out this session or every session', async () => {
    const { b, email } = await signedUpUser();
    const other = await signIn(email);
    expect((await b.call('POST', '/auth/logout')).statusCode).toBe(204);
    expect(b.session).toBeUndefined();
    expect((await other.b.call('GET', '/me')).statusCode).toBe(200);
    const third = await signIn(email);
    expect((await third.b.call('POST', '/auth/logout-everywhere')).statusCode).toBe(204);
    expect((await other.b.call('GET', '/me')).statusCode).toBe(401);
  });

  it('ends one of my own devices, never someone else’s', async () => {
    const { b, email } = await signedUpUser();
    const phone = await signIn(email);
    const stranger = await signedUpUser();
    const list = (await b.call('GET', '/me/sessions')).json<{
      sessions: { id: string; current: boolean }[];
    }>();
    const phoneId = list.sessions.find((s) => !s.current)?.id ?? '';
    const strangerList = (await stranger.b.call('GET', '/me/sessions')).json<{
      sessions: { id: string }[];
    }>();
    const strangerId = strangerList.sessions[0]?.id ?? '';
    expect((await b.call('DELETE', `/me/sessions/${strangerId}`)).statusCode).toBe(404);
    expect((await stranger.b.call('GET', '/me')).statusCode).toBe(200);
    expect((await b.call('DELETE', `/me/sessions/${phoneId}`)).statusCode).toBe(204);
    expect((await phone.b.call('GET', '/me')).statusCode).toBe(401);
  });

  it('forgot password answers the same for anyone and sends a fragment link', async () => {
    const { email } = await signedUpUser();
    const known = await new Browser().call('POST', '/auth/forgot-password', { email });
    const unknown = await new Browser().call('POST', '/auth/forgot-password', {
      email: newEmail(),
    });
    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(known.json()).toEqual(unknown.json());
    const sent = identity.email.last('reset_password', email);
    expect(sent?.kind === 'reset_password' && sent.link).toMatch(/\/reset-password#t=/);
    // P0-10a: the row was written with the link, and lives exactly as long.
    const [same] = await asOwner(
      sql`SELECT count(*)::int AS n FROM identity.email_outbox e
            JOIN identity.one_time_tokens t ON t.expires_at = e.expires_at
            JOIN identity.users u ON u.id = t.user_id
           WHERE u.email = ${email} AND t.purpose = 'reset_password' AND e.sealed IS NOT NULL`,
    );
    expect(same?.['n']).toBe(1);
  });

  it('a reset checks the password before spending the link, then ends every session', async () => {
    const { b, email } = await signedUpUser();
    await new Browser().call('POST', '/auth/forgot-password', { email });
    const sent = identity.email.last('reset_password', email);
    const token = sent?.kind === 'reset_password' ? fragmentToken(sent.link) : '';
    const weak = await new Browser().call('POST', '/auth/reset-password', {
      token,
      password: 'short',
    });
    expect(weak.json()).toMatchObject({ code: 'PASSWORD_REJECTED' });
    const ok = await new Browser().call('POST', '/auth/reset-password', {
      token,
      password: 'brand-new-password-for-test',
    });
    expect(ok.statusCode).toBe(204);
    expect((await b.call('GET', '/me')).statusCode).toBe(401);
    expect((await signIn(email, 'brand-new-password-for-test')).r.statusCode).toBe(200);
    const reused = await new Browser().call('POST', '/auth/reset-password', {
      token,
      password: 'another-new-password-x',
    });
    expect(reused.json()).toMatchObject({ code: 'TOKEN_INVALID' });
    expect(identity.email.last('password_changed', email)).toMatchObject({
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) as unknown,
    });
  });

  it('a password change keeps this session and ends the others (C1)', async () => {
    const { b, email } = await signedUpUser();
    const other = await signIn(email);
    const wrong = await b.call('PUT', '/me/password', {
      currentPassword: 'not-the-current-one',
      newPassword: 'changed-password-value-1',
    });
    expect(wrong.json()).toMatchObject({
      code: 'PASSWORD_REJECTED',
      errors: [{ pointer: '/body/currentPassword', code: 'wrong_password' }],
    });
    const ok = await b.call('PUT', '/me/password', {
      currentPassword: GOOD_PASSWORD,
      newPassword: 'changed-password-value-1',
    });
    expect(ok.statusCode).toBe(204);
    expect((await b.call('GET', '/me')).statusCode).toBe(200);
    expect((await other.b.call('GET', '/me')).statusCode).toBe(401);
  });

  it('the login service being down gives 503 and leaks nothing', async () => {
    const { email } = await signedUpUser();
    identity.idp.down = true;
    try {
      const { r } = await signIn(email);
      expect(r.statusCode).toBe(503);
      expect(r.json()).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(JSON.stringify(r.json())).not.toContain(email);
    } finally {
      identity.idp.down = false;
    }
  });
});

describe('changing the email (P1-01a, REQ-ACC-08, REQ-ACC-19, SEC-B-01, C5)', () => {
  const ask = (b: Browser, newEmailAddress: string, currentPassword = GOOD_PASSWORD) =>
    b.call('POST', '/me/email-change', { newEmail: newEmailAddress, currentPassword });
  const confirmToken = (to: string): string => {
    const m = identity.email.last('confirm_new_email', to);
    return m?.kind === 'confirm_new_email' ? fragmentToken(m.link) : '';
  };
  const cancelToken = (to: string): string => {
    const m = identity.email.last('email_change_asked', to);
    return m?.kind === 'email_change_asked' ? fragmentToken(m.cancelLink) : '';
  };
  const confirm = (b: Browser, token: string) =>
    b.call('POST', '/me/email-change/confirm', { token });
  const cancel = (token: string) =>
    new Browser().call('POST', '/auth/cancel-email-change', { token });

  /** Asks and confirms. The person now uses the new address. */
  async function changed() {
    const person = await signedUpUser();
    const next = newEmail();
    expect((await ask(person.b, next)).statusCode).toBe(202);
    const undo = cancelToken(person.email);
    const r = await confirm(person.b, confirmToken(next));
    expect(r.json()).toEqual({ status: 'changed' });
    return { ...person, next, undo };
  }

  it('needs a session for asking and confirming', async () => {
    const b = new Browser();
    expect((await ask(b, newEmail())).statusCode).toBe(401);
    expect((await confirm(b, 'a'.repeat(43))).statusCode).toBe(401);
  });

  it('changes nothing until the new address confirms, then ends the other sessions', async () => {
    const { b, email } = await signedUpUser();
    const other = await signIn(email);
    const next = newEmail();
    const r = await ask(b, next.toUpperCase());
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'check_email' });
    expect((await b.call('GET', '/me')).json()).toMatchObject({ user: { email } });
    expect((await signIn(email)).r.statusCode).toBe(200);
    expect((await signIn(next)).r.statusCode).toBe(401);

    const link = identity.email.last('confirm_new_email', next);
    expect(link?.kind === 'confirm_new_email' && link.link).toMatch(
      new RegExp(`^${WEB_ORIGIN}/confirm-email-change#t=[A-Za-z0-9_-]{43}$`),
    );
    const before = b.session;
    const token = confirmToken(next);
    const ok = await confirm(b, token);
    expect(ok.statusCode).toBe(200);
    expect(b.session).not.toBe(before);
    expect((await b.call('GET', '/me')).json()).toMatchObject({
      user: { email: next, emailVerified: true },
    });
    expect((await other.b.call('GET', '/me')).statusCode).toBe(401);
    expect((await signIn(next)).r.statusCode).toBe(200);
    expect((await signIn(email)).r.statusCode).toBe(401);
    expect(identity.email.last('email_changed', email)).toBeDefined();
    expect((await confirm(b, token)).json()).toMatchObject({ code: 'TOKEN_INVALID' });
  });

  it('needs the right password, and counts wrong ones like sign in', async () => {
    const { b, email } = await signedUpUser();
    const sent = identity.email.sent.length;
    for (let i = 0; i < 4; i++) {
      expect((await ask(b, newEmail(), 'not-my-password-123')).json()).toMatchObject({
        code: 'PASSWORD_REJECTED',
        errors: [{ pointer: '/body/currentPassword', code: 'wrong_password' }],
      });
    }
    expect((await ask(b, newEmail())).statusCode).toBe(429);
    expect(identity.email.sent.length).toBe(sent);
    expect((await b.call('GET', '/me')).json()).toMatchObject({ user: { email } });
  });

  it('needs a fresh code when two-step sign in is on', async () => {
    const { b, email, secret } = await withMfa();
    const userId = identity.idp.users.get(email)?.id ?? '';
    await asOwner(
      sql`UPDATE identity.sessions SET mfa_verified_at = now() - interval '20 minutes'
           WHERE user_id = ${userId}`,
    );
    const stale = await ask(b, newEmail());
    expect(stale.statusCode).toBe(401);
    expect(stale.json()).toMatchObject({ code: 'MFA_REQUIRED' });
    await b.call('POST', '/auth/step-up', { code: totpCodeAt(secret, Date.now() + 30_000) });
    expect((await ask(b, newEmail())).statusCode).toBe(202);
  });

  it('refuses a bad address, the same address and unknown fields', async () => {
    const { b, email } = await signedUpUser();
    expect((await ask(b, 'not-an-email')).statusCode).toBe(400);
    expect((await ask(b, email.toUpperCase())).json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ pointer: '/body/newEmail', code: 'same_email' }],
    });
    const extra = await b.call('POST', '/me/email-change', {
      newEmail: newEmail(),
      currentPassword: GOOD_PASSWORD,
      userId: randomUUID(),
    });
    expect(extra.statusCode).toBe(400);
  });

  it('answers the same when the address has an account, and never links to it (SEC-B-32)', async () => {
    const { b, email } = await signedUpUser();
    const taken = await signedUpUser();
    const r = await ask(b, taken.email);
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'check_email' });
    expect(identity.email.last('new_email_taken', taken.email)).toEqual({
      kind: 'new_email_taken',
      to: taken.email,
    });
    expect(identity.email.last('confirm_new_email', taken.email)).toBeUndefined();
    // The notice to the old address goes out too, so it tells nothing either.
    expect(cancelToken(email)).toHaveLength(43);
  });

  it('refuses the link when the address was taken in the meantime', async () => {
    const { b, email } = await signedUpUser();
    const next = newEmail();
    await ask(b, next);
    await new Browser().call('POST', '/auth/register', {
      fullName: 'Synthetic Person',
      email: next,
      password: GOOD_PASSWORD,
      captcha: await captcha(),
    });
    expect((await confirm(b, confirmToken(next))).json()).toMatchObject({ code: 'TOKEN_INVALID' });
    expect((await signIn(email)).r.statusCode).toBe(200);
  });

  it('only the person who asked can confirm, never whoever gets the link (SEC-C-50)', async () => {
    const stranger = await signedUpUser();
    const victim = await signedUpUser();
    const next = newEmail();
    await ask(stranger.b, next);
    const token = confirmToken(next);
    expect((await confirm(new Browser(), token)).statusCode).toBe(401);
    expect((await confirm(victim.b, token)).json()).toMatchObject({ code: 'TOKEN_INVALID' });
    expect((await victim.b.call('GET', '/me')).json()).toMatchObject({
      user: { email: victim.email },
    });
    expect((await stranger.b.call('GET', '/me')).json()).toMatchObject({
      user: { email: stranger.email },
    });
  });

  it('only the newest link works, and only for 24 hours', async () => {
    const { b, userId } = await signedUpUser();
    const [first, second] = [newEmail(), newEmail()];
    await ask(b, first);
    await ask(b, second);
    expect((await confirm(b, confirmToken(first))).statusCode).toBe(400);
    await asOwner(
      sql`UPDATE identity.email_changes SET confirm_until = now() - interval '1 second'
           WHERE user_id = ${userId}`,
    );
    expect((await confirm(b, confirmToken(second))).statusCode).toBe(400);
  });

  it('sends at most 5 changes an hour', async () => {
    const { b } = await signedUpUser();
    for (let i = 0; i < 5; i++) expect((await ask(b, newEmail())).statusCode).toBe(202);
    const sent = identity.email.sent.length;
    const r = await ask(b, newEmail());
    expect(r.statusCode).toBe(429);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect(identity.email.sent.length).toBe(sent);
  });

  it('the old address can cancel before it is confirmed', async () => {
    const { b, email } = await signedUpUser();
    const next = newEmail();
    await ask(b, next);
    const token = cancelToken(email);
    const r = await cancel(token);
    expect(r.json()).toEqual({ status: 'cancelled' });
    expect([r.headers['set-cookie']].flat().join()).not.toContain('labflow-session');
    expect((await b.call('GET', '/me')).statusCode).toBe(401);
    // Whoever asked knew the password, so it stops, and the new address is told (SEC-C-60).
    expect((await signIn(email)).r.statusCode).toBe(401);
    expect(identity.email.last('email_change_undone', next)).toBeDefined();
    const again = await resetAndSignIn(email);
    expect(again.r.statusCode).toBe(200);
    expect((await confirm(again.b, confirmToken(next))).statusCode).toBe(400);
    expect((await cancel(token)).json()).toMatchObject({ code: 'TOKEN_INVALID' });
  });

  it('the old address can take the account back for 7 days, with every open link ended', async () => {
    const { b, email, next, undo, userId } = await changed();
    await new Browser().call('POST', '/auth/forgot-password', { email: next });
    const reset = identity.email.last('reset_password', next);
    expect((await cancel(undo)).statusCode).toBe(200);
    expect((await b.call('GET', '/me')).statusCode).toBe(401);
    expect((await signIn(next)).r.statusCode).toBe(401);
    expect((await signIn(email)).r.statusCode).toBe(401);
    // The reset link sent to the new address no longer opens the account.
    const r = await new Browser().call('POST', '/auth/reset-password', {
      token: reset?.kind === 'reset_password' ? fragmentToken(reset.link) : '',
      password: 'brand-new-password-for-test',
    });
    expect(r.json()).toMatchObject({ code: 'TOKEN_INVALID' });
    expect(identity.email.last('email_change_cancelled', email)).toMatchObject({
      resetLink: `${WEB_ORIGIN}/forgot-password`,
    });
    const [row] = await asOwner(
      sql`SELECT revoked_reason FROM identity.sessions WHERE user_id = ${userId}
           AND revoked_reason = 'email_change_cancelled'`,
    );
    expect(row).toBeDefined();
  });

  it('cancelling the first change undoes a second one, and the second link stops working', async () => {
    const { b, email, next, undo } = await changed();
    const third = newEmail();
    await ask(b, third);
    const thiefUndo = cancelToken(next);
    expect((await confirm(b, confirmToken(third))).statusCode).toBe(200);
    expect((await cancel(undo)).statusCode).toBe(200);
    expect((await resetAndSignIn(email)).r.statusCode).toBe(200);
    expect((await signIn(third)).r.statusCode).toBe(401);
    for (const to of [next, third]) {
      expect(identity.email.last('email_change_undone', to)).toBeDefined();
    }
    expect((await cancel(thiefUndo)).statusCode).toBe(400);
  });

  it('is too late after 7 days', async () => {
    const { next, undo, userId } = await changed();
    await asOwner(
      sql`UPDATE identity.email_changes SET cancel_until = now() - interval '1 second'
           WHERE user_id = ${userId}`,
    );
    expect((await cancel(undo)).json()).toMatchObject({ code: 'TOKEN_INVALID' });
    expect((await signIn(next)).r.statusCode).toBe(200);
  });

  it('nobody can sign up with, or move to, the old address while it can still be taken back', async () => {
    const { email, undo } = await changed();
    const sent = identity.email.sent.length;
    const r = await new Browser().call('POST', '/auth/register', {
      fullName: 'Someone Else',
      email,
      password: GOOD_PASSWORD,
      captcha: await captcha(),
    });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ status: 'check_email' });
    expect(identity.idp.users.has(email)).toBe(false);
    expect(identity.email.sent.length).toBe(sent);

    const other = await signedUpUser();
    expect((await ask(other.b, email)).statusCode).toBe(202);
    expect(identity.email.last('new_email_taken', email)).toBeDefined();
    expect((await cancel(undo)).statusCode).toBe(200);
    expect((await resetAndSignIn(email)).r.statusCode).toBe(200);
  });

  it('the person can go back to their own old address', async () => {
    const { b, email } = await changed();
    await ask(b, email);
    expect((await confirm(b, confirmToken(email))).statusCode).toBe(200);
    expect((await signIn(email)).r.statusCode).toBe(200);
  });

  it('finishes a change that stopped half way when the same link is opened again', async () => {
    const { b, userId } = await signedUpUser();
    const next = newEmail();
    await ask(b, next);
    // The login service was changed, then the API stopped before its own write.
    await identity.idp.setEmail(userId, next);
    expect((await confirm(b, confirmToken(next))).statusCode).toBe(200);
    expect((await signIn(next)).r.statusCode).toBe(200);
  });

  it('spends no link while the login service is down', async () => {
    const { b, email } = await signedUpUser();
    const next = newEmail();
    await ask(b, next);
    identity.idp.down = true;
    try {
      expect((await confirm(b, confirmToken(next))).statusCode).toBe(503);
      expect((await cancel(cancelToken(email))).statusCode).toBe(503);
    } finally {
      identity.idp.down = false;
    }
    expect((await confirm(b, confirmToken(next))).statusCode).toBe(200);
  });

  it('records each step, and no address or token reaches a log', async () => {
    const { email, next, undo, userId } = await changed();
    await cancel(undo);
    const events = await asOwner(
      sql`SELECT event FROM identity.auth_events
           WHERE user_id = ${userId} AND event LIKE 'auth.email_change%' ORDER BY seq`,
    );
    expect(events.map((e) => e['event'])).toEqual([
      'auth.email_change_asked',
      'auth.email_changed',
      'auth.email_change_cancelled',
    ]);
    const text = JSON.stringify(logs);
    for (const secret of [email, next, undo]) expect(text).not.toContain(secret);
  });
});

describe('own name, phone and backup codes (P1-01b, REQ-ACC-17, REQ-ACC-19)', () => {
  const events = async (userId: string, name: string) =>
    (
      await asOwner(
        sql`SELECT 1 FROM identity.auth_events WHERE user_id = ${userId} AND event = ${name}`,
      )
    ).length;

  it('needs a session', async () => {
    const b = new Browser();
    expect((await b.call('PATCH', '/me', { fullName: 'Test User 1' })).statusCode).toBe(401);
    expect((await b.call('POST', '/me/backup-codes')).statusCode).toBe(401);
  });

  it('changes the name and the phone, one at a time or together, and records it', async () => {
    const { b, email, userId } = await signedUpUser();
    const name = await b.call('PATCH', '/me', { fullName: '  Test User 1 ' });
    expect(name.statusCode).toBe(200);
    expect(name.json()).toEqual({ fullName: 'Test User 1', phone: null });
    await b.call('PATCH', '/me', { phone: '+254 700 000 000' });
    expect((await b.call('GET', '/me')).json()).toMatchObject({
      user: { fullName: 'Test User 1', phone: '+254 700 000 000', email },
    });
    const both = await b.call('PATCH', '/me', { fullName: 'Test User 2', phone: null });
    expect(both.json()).toEqual({ fullName: 'Test User 2', phone: null });
    expect(await events(userId, 'auth.profile_changed')).toBe(3);
  });

  it('refuses an empty change, bad values and any other field', async () => {
    const { b, userId } = await signedUpUser();
    for (const body of [
      {},
      { fullName: '   ' },
      { fullName: null },
      { fullName: 'Test\nUser' },
      { fullName: 'a'.repeat(201) },
      { phone: 'call me' },
      { fullName: 'Test User 1', email: newEmail() },
      { fullName: 'Test User 1', userId: randomUUID() },
      { fullName: 'Test User 1', mfaEnabled: false },
    ]) {
      const r = await b.call('PATCH', '/me', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await events(userId, 'auth.profile_changed')).toBe(0);
  });

  it('does nothing on a locked screen', async () => {
    const { b } = await withMfa();
    await b.call('POST', '/auth/lock');
    for (const r of [
      await b.call('PATCH', '/me', { fullName: 'Test User 1' }),
      await b.call('POST', '/me/backup-codes'),
    ]) {
      expect(r.json()).toMatchObject({ code: 'SESSION_LOCKED' });
    }
  });

  it('makes eight new codes, stops the old ones and tells the person', async () => {
    const { b, email, codes } = await withMfa();
    const r = await b.call('POST', '/me/backup-codes');
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toContain('no-store');
    const fresh = r.json<{ backupCodes: string[] }>().backupCodes;
    expect(new Set([...fresh, ...codes]).size).toBe(16);
    expect(identity.email.last('backup_codes_replaced', email)).toBeDefined();
    const userId = identity.idp.users.get(email)?.id ?? '';
    expect(await events(userId, 'auth.backup_codes_replaced')).toBe(1);

    const old = await b.call('POST', '/auth/step-up', { backupCode: codes[0] });
    expect(old.json()).toMatchObject({ code: 'MFA_CODE_INVALID' });
    const works = await b.call('POST', '/auth/step-up', { backupCode: fresh[0] });
    expect(works.json()).toEqual({ codesLeft: 7 });
    expect(JSON.stringify(logs)).not.toContain(fresh[1]);
  });

  it('needs two-step sign in to be on, and a fresh code', async () => {
    const plain = await signedUpUser();
    expect((await plain.b.call('POST', '/me/backup-codes')).json()).toMatchObject({
      code: 'MFA_NOT_STARTED',
    });
    const { b, email, codes } = await withMfa();
    const userId = identity.idp.users.get(email)?.id ?? '';
    await asOwner(
      sql`UPDATE identity.sessions SET mfa_verified_at = now() - interval '20 minutes'
           WHERE user_id = ${userId}`,
    );
    const stale = await b.call('POST', '/me/backup-codes');
    expect(stale.json()).toMatchObject({ code: 'MFA_REQUIRED' });
    // Nothing changed: an old code still works.
    expect((await b.call('POST', '/auth/step-up', { backupCode: codes[0] })).statusCode).toBe(200);
  });
});

describe('name changes are kept with both names (SEC-C-57)', () => {
  it('records the old and new name, never a phone number, and nothing when nothing changed', async () => {
    const { b, userId } = await signedUpUser();
    await b.call('PATCH', '/me', { fullName: 'Test User 1', phone: '+254 700 000 000' });
    await b.call('PATCH', '/me', { fullName: 'Test User 1' });
    const rows = await asOwner(
      sql`SELECT details, session_id FROM identity.auth_events
           WHERE user_id = ${userId} AND event = 'auth.profile_changed'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['details']).toEqual({
      old_name: 'Synthetic Person',
      new_name: 'Test User 1',
      phone_changed: true,
    });
    expect(rows[0]?.['session_id']).not.toBeNull();
    expect(JSON.stringify(logs)).not.toContain('Synthetic Person');
  });

  it('the chain covers the names', async () => {
    const digest = (details: string) => sql`
      SELECT identity.auth_event_digest('x', jsonb_populate_record(e, ${details}::jsonb), e.seq) AS h
        FROM identity.auth_events e WHERE e.details IS NOT NULL ORDER BY e.seq LIMIT 1`;
    const [real] = await asOwner(digest('{}'));
    const [forged] = await asOwner(digest('{"details": {"old_name": "Someone Else"}}'));
    const [blank] = await asOwner(digest('{"details": null}'));
    expect(new Set([real?.['h'], forged?.['h'], blank?.['h']]).size).toBe(3);
  });
});

describe('devices (P1-01b, REQ-ACC-18, REQ-ACC-19)', () => {
  it('signs out every other device and keeps this one', async () => {
    const { b, email, userId } = await signedUpUser();
    const [x, y] = [await signIn(email), await signIn(email)];
    const stranger = await signedUpUser();
    expect((await b.call('POST', '/auth/logout-others')).statusCode).toBe(204);
    expect((await b.call('GET', '/me')).statusCode).toBe(200);
    expect((await stranger.b.call('GET', '/me')).statusCode).toBe(200);
    for (const d of [x, y]) expect((await d.b.call('GET', '/me')).statusCode).toBe(401);
    const [event] = await asOwner(
      sql`SELECT 1 AS ok FROM identity.auth_events
           WHERE user_id = ${userId} AND event = 'auth.logout_others'`,
    );
    expect(event).toBeDefined();
    expect((await new Browser().call('POST', '/auth/logout-others')).statusCode).toBe(401);
  });

  it('names the lab each device opened last, while the person belongs to it, and no IP', async () => {
    const { b, email, userId } = await signedUpUser();
    const lab = await labWith(userId, 'receptionist', 'Test Lab Devices');
    const notMine = await labWith((await signedUpUser()).userId, 'receptionist');
    const other = await signIn(email);
    // The same people and sessions, with real memberships.
    const labs = buildApp({
      database: db,
      identity,
      storage: new MemoryStorage(),
      pictures: testPictures,
      webOrigins: [WEB_ORIGIN],
      logLevel: 'silent',
    });
    try {
      const open = (id: string) =>
        labs.inject({
          method: 'GET',
          url: `/api/v1/labs/${id}/context`,
          headers: { cookie: other.b.cookieHeader() },
        });
      expect((await open(lab)).statusCode).toBe(200);
      expect((await open(notMine)).statusCode).toBe(404);
    } finally {
      await labs.close();
    }
    const devices = async () =>
      (await b.call('GET', '/me/sessions')).json<{
        sessions: { current: boolean; lastLab: string | null }[];
      }>().sessions;
    const list = await devices();
    expect(list.find((d) => !d.current)?.lastLab).toBe('Test Lab Devices');
    expect(list.find((d) => d.current)?.lastLab).toBeNull();
    expect(JSON.stringify(list)).not.toContain('127.0.0.1');

    await ownerDb.withTenant({ tenantId: lab, userId, requestId: 'test-setup' }, (t) =>
      t.execute(sql`UPDATE app.memberships SET status = 'removed', removed_at = now()`),
    );
    expect((await devices()).every((d) => d.lastLab === null)).toBe(true);
  });
});

describe('moving two-step sign in, or turning it off (P1-01b, REQ-ACC-15 to ACC-17)', () => {
  const idOf = (email: string) => identity.idp.users.get(email)?.id ?? '';
  const stale = (email: string) =>
    asOwner(
      sql`UPDATE identity.sessions SET mfa_verified_at = now() - interval '20 minutes'
           WHERE user_id = ${idOf(email)}`,
    );
  const begin = async (b: Browser) => {
    const r = await b.call('POST', '/me/mfa/move');
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toContain('no-store');
    return r.json<{ key: string }>().key.replace(/ /g, '');
  };
  const finish = (b: Browser, code: string) => b.call('POST', '/me/mfa/move/confirm', { code });
  const turnOff = (b: Browser, currentPassword = GOOD_PASSWORD) =>
    b.call('POST', '/me/mfa/turn-off', { currentPassword });
  const second = async (email: string, code: string) => {
    const { b } = await signIn(email);
    return { b, r: await b.call('POST', '/auth/mfa/verify', { code }) };
  };

  it('needs a session, two-step sign in on, and a fresh code', async () => {
    const paths: [string, object?][] = [
      ['/me/mfa/move'],
      ['/me/mfa/move/confirm', { code: '123456' }],
      ['/me/mfa/turn-off', { currentPassword: GOOD_PASSWORD }],
    ];
    const plain = await signedUpUser();
    const { b, email } = await withMfa();
    await stale(email);
    for (const [path, body] of paths) {
      expect((await new Browser().call('POST', path, body)).statusCode, path).toBe(401);
      expect((await b.call('POST', path, body)).json(), path).toMatchObject({
        code: 'MFA_REQUIRED',
      });
    }
    for (const r of [await plain.b.call('POST', '/me/mfa/move'), await turnOff(plain.b)]) {
      expect(r.json()).toMatchObject({ code: 'MFA_NOT_STARTED' });
    }
  });

  it('keeps the old phone until the new one gives a code, then stops it', async () => {
    const { b, email, secret, codes } = await withMfa();
    const before = await second(email, totpCodeAt(secret, Date.now() + 30_000));
    expect(before.r.statusCode).toBe(200);
    const next = await begin(b);
    expect(next).not.toBe(secret);
    expect((await finish(b, totpCodeAt(secret, Date.now()))).json()).toMatchObject({
      code: 'MFA_CODE_INVALID',
    });
    // Not moved yet: the old backup codes still work.
    expect((await b.call('POST', '/auth/step-up', { backupCode: codes[0] })).statusCode).toBe(200);

    const done = await finish(b, totpCodeAt(next, Date.now()));
    expect(done.statusCode).toBe(200);
    const fresh = done.json<{ backupCodes: string[] }>().backupCodes;
    expect(new Set([...fresh, ...codes]).size).toBe(16);
    expect((await before.b.call('GET', '/me')).statusCode).toBe(401);
    expect((await b.call('GET', '/me')).json()).toMatchObject({
      user: { mfaEnabled: true, backupCodesLeft: 8 },
      session: { mfaFresh: true },
    });
    expect(identity.email.last('mfa_moved', email)).toBeDefined();

    expect((await second(email, totpCodeAt(secret, Date.now() + 30_000))).r.statusCode).toBe(401);
    expect((await second(email, totpCodeAt(next, Date.now() + 30_000))).r.statusCode).toBe(200);
    const old = await b.call('POST', '/auth/step-up', { backupCode: codes[1] });
    expect(old.json()).toMatchObject({ code: 'MFA_CODE_INVALID' });
    expect(JSON.stringify(logs)).not.toContain(next);
  });

  it('only the newest move counts, once, and only for 15 minutes', async () => {
    const { b, email } = await withMfa();
    expect((await finish(b, '123456')).json()).toMatchObject({ code: 'MFA_NOT_STARTED' });
    const first = await begin(b);
    const newest = await begin(b);
    expect((await finish(b, totpCodeAt(first, Date.now()))).statusCode).toBe(401);
    expect((await finish(b, totpCodeAt(newest, Date.now()))).statusCode).toBe(200);
    expect((await finish(b, totpCodeAt(newest, Date.now()))).json()).toMatchObject({
      code: 'MFA_NOT_STARTED',
    });
    const late = await begin(b);
    await asOwner(
      sql`UPDATE identity.mfa_factors SET pending_at = now() - interval '16 minutes'
           WHERE user_id = ${idOf(email)}`,
    );
    expect((await finish(b, totpCodeAt(late, Date.now()))).json()).toMatchObject({
      code: 'MFA_NOT_STARTED',
    });
  });

  it('wrong codes for the new phone are slowed down like any other code', async () => {
    const { b } = await withMfa();
    const next = await begin(b);
    const answers: number[] = [];
    for (let i = 0; i < 8; i++) answers.push((await finish(b, '000000')).statusCode);
    expect(answers[0]).toBe(401);
    expect(answers.at(-1)).toBe(429);
    expect((await finish(b, totpCodeAt(next, Date.now()))).statusCode).toBe(429);
  });

  it('turns it off with the password, ends the other devices and the standing of the code', async () => {
    const { b, email, secret } = await withMfa();
    const other = await second(email, totpCodeAt(secret, Date.now() + 30_000));
    expect((await turnOff(b, 'not-the-current-one')).json()).toMatchObject({
      code: 'PASSWORD_REJECTED',
      errors: [{ pointer: '/body/currentPassword', code: 'wrong_password' }],
    });
    expect((await turnOff(b)).statusCode).toBe(204);
    expect((await other.b.call('GET', '/me')).statusCode).toBe(401);
    expect((await b.call('GET', '/me')).json()).toMatchObject({
      user: { mfaEnabled: false, mfaEnabledAt: null, backupCodesLeft: 0 },
      session: { mfaFresh: false },
    });
    expect((await sessionRow(b.session))?.['aal']).toBe(1);
    expect((await signIn(email)).r.json()).toMatchObject({ next: 'done' });
    expect(identity.email.last('mfa_turned_off', email)).toBeDefined();
    // It can be turned on again.
    expect((await b.call('POST', '/auth/mfa/enroll')).statusCode).toBe(200);
  });

  it('wants a password that is long enough on its own first (REQ-ACC-12)', async () => {
    const { b } = await withMfa();
    const short = 'zzyy-xxww-1';
    const changed = await b.call('PUT', '/me/password', {
      currentPassword: GOOD_PASSWORD,
      newPassword: short,
    });
    expect(changed.statusCode).toBe(204);
    expect((await turnOff(b, short)).json()).toMatchObject({
      code: 'PASSWORD_REJECTED',
      errors: [{ pointer: '/body/currentPassword', code: 'too_short' }],
    });
    expect((await b.call('GET', '/me')).json()).toMatchObject({ user: { mfaEnabled: true } });
  });

  it('is refused for roles that need it, in any lab, and for platform owners', async () => {
    for (const role of ['lab_admin', 'pathologist', 'auditor']) {
      const { b, email } = await withMfa();
      await labWith(idOf(email), 'receptionist');
      await labWith(idOf(email), role);
      expect((await turnOff(b)).json(), role).toMatchObject({ code: 'MFA_NEEDED_BY_ROLE' });
    }
    const { b, email } = await withMfa();
    await labWith(idOf(email), 'lab_technician');
    await asOwner(sql`INSERT INTO platform.owners (user_id) VALUES (${idOf(email)})`);
    expect((await turnOff(b)).json()).toMatchObject({ code: 'MFA_NEEDED_BY_ROLE' });
    await asOwner(sql`DELETE FROM platform.owners WHERE user_id = ${idOf(email)}`);
    const strict = await labWith(idOf(email), 'receptionist');
    await setSecurity(strict, 15, true);
    expect((await turnOff(b)).json(), 'a lab that asks everyone').toMatchObject({
      code: 'MFA_NEEDED_BY_ROLE',
    });
    await ownerDb.withTenant(
      { tenantId: strict, userId: randomUUID(), requestId: 'test-setup' },
      (t) => t.execute(sql`UPDATE app.lab_security_settings SET require_mfa = false`),
    );
    expect((await turnOff(b)).statusCode).toBe(204);
  });
});

describe('records', () => {
  it('sign-in events stay one intact chain', async () => {
    expect(await asOwner(sql`SELECT * FROM identity.verify_auth_chain()`)).toEqual([]);
    const events = await asOwner(
      sql`SELECT DISTINCT event FROM identity.auth_events WHERE event LIKE 'auth.%'`,
    );
    const names = events.map((e) => e['event']);
    for (const name of ['auth.login', 'auth.login_failed', 'auth.mfa_verified', 'auth.logout']) {
      expect(names).toContain(name);
    }
  });

  it('logs carry no email, password, token or cookie', () => {
    const text = JSON.stringify(logs);
    expect(text).not.toMatch(/@example\.test/);
    expect(text).not.toContain(GOOD_PASSWORD);
    expect(text).not.toContain('labflow-session');
    expect(text).not.toMatch(/#t=/);
  });
});
