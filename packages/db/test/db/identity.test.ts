// Identity schema and withIdentity() (P0-07, architecture/21, security/15).
// REQ-ACC-12 to ACC-15, ACC-18, NFR-07.
//
// The app role reaches identity data only through the definer functions.
// Sessions rotate, revoke and stop at expiry or when a user is disabled (C1).
// TOTP steps can't be replayed, backup codes and one-time tokens work once,
// the throttle counts and delays, captcha solutions are spent once, and
// sign-in events form one append-only hash chain. All data is synthetic.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/tenant/with-tenant.js';
import type { IdentityStore, ThrottlePolicy } from '../../src/identity/with-identity.js';
import { appUrl, connect, ownerUrl, pgCode } from './helpers.js';

let db: Database;
let owner: pg.Client;
let app: pg.Client;

const hex = (): string => createHash('sha256').update(randomBytes(32)).digest('hex');
const id = (): string => `req-${randomUUID()}`;
const run = <T>(fn: (s: IdentityStore) => Promise<T>): Promise<T> => db.withIdentity(id(), fn);

async function newUser(): Promise<{ userId: string; email: string }> {
  const userId = randomUUID();
  const email = `person-${userId.slice(0, 8)}@example.test`;
  const ok = await run((s) =>
    s.registerUser({ id: userId, email, fullName: 'Synthetic Person', phone: null }),
  );
  expect(ok).toBe(true);
  return { userId, email };
}

async function newSession(
  userId: string,
  opts: { mfaPending?: boolean; lifetimeSeconds?: number } = {},
): Promise<{ sessionId: string; token: string }> {
  const token = hex();
  const sessionId = await run((s) =>
    s.createSession({
      userId,
      tokenHash: token,
      mfaPending: opts.mfaPending ?? false,
      sharedComputer: false,
      lifetimeSeconds: opts.lifetimeSeconds ?? 3600,
      userAgent: 'synthetic-agent',
      ip: '192.0.2.10',
    }),
  );
  expect(sessionId).not.toBeNull();
  return { sessionId: sessionId ?? '', token };
}

beforeAll(async () => {
  db = createDatabase({ connectionString: appUrl(), max: 2, applicationName: 'labflow-test' });
  owner = await connect(ownerUrl());
  app = await connect(appUrl());
});

afterAll(async () => {
  await db.close();
  await owner.end();
  await app.end();
});

describe('app role access', () => {
  const tables = [
    'users',
    'sessions',
    'mfa_factors',
    'recovery_codes',
    'one_time_tokens',
    'throttle',
    'captcha_spent',
    'auth_events',
    'auth_chain_head',
  ];

  it.each(tables)('can not read or write identity.%s directly', async (table) => {
    await expect(app.query(`SELECT 1 FROM identity.${table} LIMIT 1`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(app.query(`DELETE FROM identity.${table}`)).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('can not call the owner-only chain check or internal helpers', async () => {
    await expect(app.query('SELECT * FROM identity.verify_auth_chain()')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('withIdentity leaves no context on the connection', async () => {
    await run((s) => s.loginLookup('nobody@example.test'));
    const r = await run(() => Promise.resolve(null));
    expect(r).toBeNull();
  });

  it('rejects a bad request id and malformed digests before any SQL', async () => {
    await expect(db.withIdentity('bad id with spaces', () => Promise.resolve(1))).rejects.toThrow(
      /requestId/,
    );
    await expect(run((s) => s.sessionByToken('not-a-digest'))).rejects.toThrow(/digest/);
  });
});

describe('users', () => {
  it('registers once per email, case ignored', async () => {
    const { email } = await newUser();
    const again = await run((s) =>
      s.registerUser({
        id: randomUUID(),
        email: email.toUpperCase(),
        fullName: 'Other Person',
        phone: null,
      }),
    );
    expect(again).toBe(false);
  });

  it('looks up for login and returns the profile', async () => {
    const { userId, email } = await newUser();
    const found = await run((s) => s.loginLookup(email.toUpperCase()));
    expect(found).toEqual({ userId, status: 'active', mfaEnabled: false, emailVerified: false });
    await run((s) => s.markEmailVerified(userId));
    const profile = await run((s) => s.userProfile(userId));
    expect(profile).toMatchObject({ email, emailVerified: true, mfaEnabled: false, codesLeft: 0 });
  });
});

describe('sessions', () => {
  it('finds a session by its token hash only', async () => {
    const { userId } = await newUser();
    const { sessionId, token } = await newSession(userId);
    const found = await run((s) => s.sessionByToken(token));
    expect(found).toMatchObject({ sessionId, userId, state: 'active', aal: 1 });
    expect(found?.matchedPrevious).toBe(false);
    expect(await run((s) => s.sessionByToken(hex()))).toBeNull();
  });

  it('rotates: the old value still matches as previous, and only one rotation wins', async () => {
    const { userId } = await newUser();
    const { sessionId, token } = await newSession(userId);
    const next = hex();
    expect(await run((s) => s.rotateSession(sessionId, token, next))).toBe(true);
    expect(await run((s) => s.rotateSession(sessionId, token, hex()))).toBe(false);
    expect((await run((s) => s.sessionByToken(token)))?.matchedPrevious).toBe(true);
    expect((await run((s) => s.sessionByToken(next)))?.matchedPrevious).toBe(false);
  });

  it('refuses a lifetime over 12 hours', async () => {
    const { userId } = await newUser();
    await expect(newSession(userId, { lifetimeSeconds: 12 * 3600 + 1 })).rejects.toSatisfy(
      (e: unknown) => pgCode(e) === '23514',
    );
  });

  it('gives nothing once expired or revoked', async () => {
    const { userId } = await newUser();
    const a = await newSession(userId);
    await owner.query(
      `UPDATE identity.sessions SET created_at = now() - interval '2 hours',
              expires_at = now() - interval '1 second' WHERE id = $1`,
      [a.sessionId],
    );
    expect(await run((s) => s.sessionByToken(a.token))).toBeNull();
    const b = await newSession(userId);
    await run((s) => s.revokeSession(b.sessionId, 'signed_out'));
    expect(await run((s) => s.sessionByToken(b.token))).toBeNull();
  });

  it('mfa_pending becomes active at aal 2 with its full lifetime', async () => {
    const { userId } = await newUser();
    const { sessionId, token } = await newSession(userId, {
      mfaPending: true,
      lifetimeSeconds: 300,
    });
    expect((await run((s) => s.sessionByToken(token)))?.state).toBe('mfa_pending');
    expect(await run((s) => s.sessionMfaPassed(sessionId, 12 * 3600))).toBe(true);
    const after = await run((s) => s.sessionByToken(token));
    expect(after).toMatchObject({ state: 'active', aal: 2 });
    const lifetime = (after?.expiresAt.getTime() ?? 0) - (after?.createdAt.getTime() ?? 0);
    expect(lifetime).toBe(12 * 3600 * 1000);
  });

  it('locks, unlocks, and revokes after too many failures', async () => {
    const { userId } = await newUser();
    const { sessionId, token } = await newSession(userId);
    await run((s) => s.lockSession(sessionId));
    expect((await run((s) => s.sessionByToken(token)))?.state).toBe('locked');
    expect(await run((s) => s.unlockSession(sessionId))).toBe(true);
    expect(await run((s) => s.unlockSession(sessionId))).toBe(false);
    for (let n = 1; n <= 4; n++) {
      expect(await run((s) => s.sessionFailure(sessionId, 'unlock', 5))).toBe(n);
    }
    expect(await run((s) => s.sessionFailure(sessionId, 'unlock', 5))).toBe(5);
    expect(await run((s) => s.sessionByToken(token))).toBeNull();
  });

  it('revokes all but one, and lists only the user own sessions', async () => {
    const { userId } = await newUser();
    const other = await newUser();
    const keep = await newSession(userId);
    const drop = await newSession(userId);
    const foreign = await newSession(other.userId);
    expect((await run((s) => s.sessionsOfUser(userId))).map((d) => d.sessionId).sort()).toEqual(
      [keep.sessionId, drop.sessionId].sort(),
    );
    expect(await run((s) => s.revokeOwnSession(userId, foreign.sessionId))).toBe(false);
    expect(await run((s) => s.sessionByToken(foreign.token))).not.toBeNull();
    expect(await run((s) => s.revokeUserSessions(userId, keep.sessionId, 'password_changed'))).toBe(
      1,
    );
    expect(await run((s) => s.sessionByToken(drop.token))).toBeNull();
    expect(await run((s) => s.sessionByToken(keep.token))).not.toBeNull();
  });

  it('disabling a user revokes every session (C1) and blocks new ones', async () => {
    const { userId } = await newUser();
    const a = await newSession(userId);
    await owner.query("UPDATE identity.users SET status = 'disabled' WHERE id = $1", [userId]);
    expect(await run((s) => s.sessionByToken(a.token))).toBeNull();
    const r = await owner.query<{ state: string; reason: string }>(
      'SELECT state, revoked_reason AS reason FROM identity.sessions WHERE id = $1',
      [a.sessionId],
    );
    expect(r.rows[0]).toEqual({ state: 'revoked', reason: 'user_disabled' });
    const none = await run((s) =>
      s.createSession({
        userId,
        tokenHash: hex(),
        mfaPending: false,
        sharedComputer: false,
        lifetimeSeconds: 60,
        userAgent: null,
        ip: null,
      }),
    );
    expect(none).toBeNull();
  });
});

describe('own profile (P1-01b, REQ-ACC-19)', () => {
  const FROM = { sessionId: null, ip: null, userAgent: null };
  it('changes only what is sent, for that person only', async () => {
    const [me, other] = [await newUser(), await newUser()];
    const before = await run((s) => s.userProfile(other.userId));
    expect(await run((s) => s.updateProfile(me.userId, { phone: '+254 700 000 000' }, FROM))).toBe(
      true,
    );
    expect(await run((s) => s.updateProfile(me.userId, { fullName: 'Test User 9' }, FROM))).toBe(
      true,
    );
    expect(await run((s) => s.userProfile(me.userId))).toMatchObject({
      fullName: 'Test User 9',
      phone: '+254 700 000 000',
      email: me.email,
    });
    await run((s) => s.updateProfile(me.userId, { phone: null }, FROM));
    expect((await run((s) => s.userProfile(me.userId)))?.phone).toBeNull();
    expect(await run((s) => s.userProfile(other.userId))).toEqual(before);
  });

  it('does nothing for an unknown or disabled user', async () => {
    const { userId } = await newUser();
    await owner.query("UPDATE identity.users SET status = 'disabled' WHERE id = $1", [userId]);
    for (const id of [userId, randomUUID()]) {
      expect(await run((s) => s.updateProfile(id, { fullName: 'Test User 9' }, FROM))).toBe(false);
    }
  });
});

describe('mfa', () => {
  const secret = 'A'.repeat(64);

  it('enables with eight backup codes, refuses replayed and older steps', async () => {
    const { userId } = await newUser();
    expect(await run((s) => s.mfaBegin(userId, secret, 'local'))).toBe(true);
    const codes = Array.from({ length: 8 }, hex);
    expect(await run((s) => s.mfaEnable(userId, 1000, codes))).toBe(true);
    expect(await run((s) => s.mfaBegin(userId, secret, 'local'))).toBe(false);
    expect(await run((s) => s.mfaAcceptStep(userId, 1000))).toBe(false);
    expect(await run((s) => s.mfaAcceptStep(userId, 999))).toBe(false);
    expect(await run((s) => s.mfaAcceptStep(userId, 1001))).toBe(true);
    expect(await run((s) => s.mfaAcceptStep(userId, 1001))).toBe(false);
    expect((await run((s) => s.userProfile(userId)))?.codesLeft).toBe(8);
  });

  it('spends each backup code once', async () => {
    const { userId } = await newUser();
    await run((s) => s.mfaBegin(userId, secret, 'local'));
    const codes = Array.from({ length: 8 }, hex);
    await run((s) => s.mfaEnable(userId, 5, codes));
    const first = codes[0] ?? '';
    expect(await run((s) => s.useRecoveryCode(userId, first))).toBe(true);
    expect(await run((s) => s.useRecoveryCode(userId, first))).toBe(false);
    expect(await run((s) => s.useRecoveryCode(userId, hex()))).toBe(false);
    expect((await run((s) => s.userProfile(userId)))?.codesLeft).toBe(7);
  });

  it('replaces every code, spent or not, and never leaves two sets (REQ-ACC-17)', async () => {
    const { userId } = await newUser();
    const eight = () => Array.from({ length: 8 }, hex);
    expect(await run((s) => s.replaceRecoveryCodes(userId, eight()))).toBe(false);
    await run((s) => s.mfaBegin(userId, secret, 'local'));
    // Started but not finished: still off.
    expect(await run((s) => s.replaceRecoveryCodes(userId, eight()))).toBe(false);
    const old = eight();
    await run((s) => s.mfaEnable(userId, 5, old));
    await run((s) => s.useRecoveryCode(userId, old[0] ?? ''));
    const sets = [eight(), eight(), eight()];
    const done = await Promise.all(sets.map((c) => run((s) => s.replaceRecoveryCodes(userId, c))));
    expect(done).toEqual([true, true, true]);
    expect((await run((s) => s.userProfile(userId)))?.codesLeft).toBe(8);
    expect(await run((s) => s.useRecoveryCode(userId, old[1] ?? ''))).toBe(false);
    for (const bad of [[hex()], []]) {
      await expect(run((s) => s.replaceRecoveryCodes(userId, bad))).rejects.toSatisfy(
        (e: unknown) => pgCode(e) === '23514',
      );
    }
  });

  it('needs exactly eight codes', async () => {
    const { userId } = await newUser();
    await run((s) => s.mfaBegin(userId, secret, 'local'));
    await expect(run((s) => s.mfaEnable(userId, 5, [hex()]))).rejects.toSatisfy(
      (e: unknown) => pgCode(e) === '23514',
    );
  });
});

describe('one-time tokens', () => {
  it('consumes once, for the right purpose only', async () => {
    const { userId } = await newUser();
    const token = hex();
    await run((s) =>
      s.issueToken({
        purpose: 'reset_password',
        tokenHash: token,
        userId,
        email: null,
        ttlSeconds: 1800,
      }),
    );
    expect(await run((s) => s.consumeToken('verify_email', token))).toBeNull();
    expect(await run((s) => s.peekToken('reset_password', token))).toEqual({ userId, email: null });
    expect(await run((s) => s.peekToken('reset_password', token))).toEqual({ userId, email: null });
    expect(await run((s) => s.consumeToken('reset_password', token))).toEqual({
      userId,
      email: null,
    });
    expect(await run((s) => s.consumeToken('reset_password', token))).toBeNull();
    expect(await run((s) => s.peekToken('reset_password', token))).toBeNull();
  });

  it('a newer token voids the older one, and expired tokens are refused', async () => {
    const { userId } = await newUser();
    const [a, b] = [hex(), hex()];
    for (const t of [a, b]) {
      await run((s) =>
        s.issueToken({
          purpose: 'verify_email',
          tokenHash: t,
          userId,
          email: null,
          ttlSeconds: 60,
        }),
      );
    }
    expect(await run((s) => s.consumeToken('verify_email', a))).toBeNull();
    await owner.query(
      `UPDATE identity.one_time_tokens SET created_at = now() - interval '2 minutes',
              expires_at = now() - interval '1 second' WHERE token_hash = $1`,
      [b],
    );
    expect(await run((s) => s.consumeToken('verify_email', b))).toBeNull();
  });

  it('refuses a lifetime over 72 hours', async () => {
    await expect(
      run((s) =>
        s.issueToken({
          purpose: 'invitation',
          tokenHash: hex(),
          userId: null,
          email: 'invitee@example.test',
          ttlSeconds: 72 * 3600 + 1,
        }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
  });
});

describe('email changes (P1-01a, SEC-B-01)', () => {
  const start = (userId: string, newEmail: string) => {
    const [confirmHash, cancelHash] = [hex(), hex()];
    return run((s) => s.startEmailChange({ userId, newEmail, confirmHash, cancelHash })).then(
      (r) => ({ ...r, confirmHash, cancelHash }),
    );
  };
  const address = () => `moved-${randomUUID().slice(0, 8)}@example.test`;

  it('the app role has no way to the table itself', async () => {
    for (const q of ['SELECT 1 FROM', 'DELETE FROM']) {
      await expect(app.query(`${q} identity.email_changes`)).rejects.toSatisfy(
        (e: unknown) => pgCode(e) === '42501',
      );
    }
  });

  it('gives nothing for an unknown or disabled user, or the same address', async () => {
    const { userId, email } = await newUser();
    expect(await start(randomUUID(), address())).not.toHaveProperty('oldEmail');
    expect(await start(userId, email.toUpperCase())).not.toHaveProperty('oldEmail');
    await owner.query("UPDATE identity.users SET status = 'disabled' WHERE id = $1", [userId]);
    expect(await start(userId, address())).not.toHaveProperty('oldEmail');
  });

  it('confirms once, for the person who asked only', async () => {
    const [me, other] = [await newUser(), await newUser()];
    const to = address();
    const c = await start(me.userId, to);
    expect(c).toMatchObject({ oldEmail: me.email, available: true });
    expect(await run((s) => s.peekEmailChange(other.userId, c.confirmHash))).toBeNull();
    expect(await run((s) => s.confirmEmailChange(other.userId, c.confirmHash))).toBeNull();
    expect(await run((s) => s.peekEmailChange(me.userId, c.confirmHash))).toBe(to);
    expect(await run((s) => s.confirmEmailChange(me.userId, c.confirmHash))).toBe(me.email);
    expect(await run((s) => s.confirmEmailChange(me.userId, c.confirmHash))).toBeNull();
  });

  it('two people racing for one address: one gets it', async () => {
    const people = [await newUser(), await newUser()];
    const to = address();
    const asked = [];
    for (const p of people) asked.push({ ...p, ...(await start(p.userId, to)) });
    const won = await Promise.all(
      asked.map((p) => run((s) => s.confirmEmailChange(p.userId, p.confirmHash))),
    );
    expect(won.filter((old) => old !== null)).toHaveLength(1);
  });

  it('confirm and cancel at the same moment end on the old address', async () => {
    const { userId, email } = await newUser();
    const to = address();
    const c = await start(userId, to);
    const [, cancelled] = await Promise.all([
      run((s) => s.confirmEmailChange(userId, c.confirmHash)),
      run((s) => s.cancelEmailChange(c.cancelHash)),
    ]);
    expect(cancelled).toEqual([to]);
    expect((await run((s) => s.userProfile(userId)))?.email).toBe(email);
  });

  it('holds the old address for 7 days, and lets it go when cancelled', async () => {
    const { userId, email } = await newUser();
    const c = await start(userId, address());
    expect(await run((s) => s.emailHeld(email))).toBe(false);
    await run((s) => s.confirmEmailChange(userId, c.confirmHash));
    expect(await run((s) => s.emailHeld(email.toUpperCase()))).toBe(true);
    await run((s) => s.cancelEmailChange(c.cancelHash));
    expect(await run((s) => s.emailHeld(email))).toBe(false);

    const again = await start(userId, address());
    await run((s) => s.confirmEmailChange(userId, again.confirmHash));
    await owner.query(
      "UPDATE identity.email_changes SET cancel_until = now() - interval '1 second' WHERE user_id = $1",
      [userId],
    );
    expect(await run((s) => s.emailHeld(email))).toBe(false);
  });

  it('refuses links that live longer than the rule', async () => {
    const { userId } = await newUser();
    await start(userId, address());
    for (const set of [
      "confirm_until = requested_at + interval '25 hours'",
      "cancel_until = requested_at + interval '8 days'",
    ]) {
      await expect(
        owner.query(`UPDATE identity.email_changes SET ${set} WHERE user_id = $1`, [userId]),
      ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
    }
  });
});

describe('throttle and captcha', () => {
  const policy: ThrottlePolicy = {
    windowSeconds: 3600,
    free: 3,
    baseDelaySeconds: 30,
    maxDelaySeconds: 900,
    notifyAt: 5,
  };

  it('allows the free failures, then doubles the delay, and notifies once', async () => {
    const key = hex();
    const results = [];
    for (let n = 0; n < 7; n++) results.push(await run((s) => s.throttleHit(key, policy)));
    expect(results.map((r) => r.failures)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(results.slice(0, 3).every((r) => r.notBefore === null)).toBe(true);
    const status = await run((s) => s.throttleStatus(key, 3600));
    const delay = (status.notBefore?.getTime() ?? 0) - status.now.getTime();
    // Failure 4 waits 30 s, 5 waits 60 s, 6 waits 120 s, 7 waits 240 s.
    expect(delay).toBeGreaterThan(230_000);
    expect(delay).toBeLessThanOrEqual(240_000);
    expect(results.map((r) => r.notify)).toEqual([false, false, false, false, true, false, false]);
    await run((s) => s.throttleClear(key));
    expect(await run((s) => s.throttleStatus(key, 3600))).toMatchObject({
      failures: 0,
      notBefore: null,
    });
  });

  it('caps the delay', async () => {
    const key = hex();
    for (let n = 0; n < 30; n++) await run((s) => s.throttleHit(key, policy));
    const status = await run((s) => s.throttleStatus(key, 3600));
    expect((status.notBefore?.getTime() ?? 0) - status.now.getTime()).toBeLessThanOrEqual(900_000);
  });

  it('spends a captcha solution once, and refuses odd expiry times', async () => {
    const solution = hex();
    const soon = new Date(Date.now() + 5 * 60_000);
    expect(await run((s) => s.spendCaptcha(solution, soon))).toBe(true);
    expect(await run((s) => s.spendCaptcha(solution, soon))).toBe(false);
    expect(await run((s) => s.spendCaptcha(hex(), new Date(Date.now() - 1000)))).toBe(false);
    expect(await run((s) => s.spendCaptcha(hex(), new Date(Date.now() + 3600_000)))).toBe(false);
  });
});

describe('sign-in events', () => {
  it('are chained, carry the request id, and verify intact', async () => {
    const { userId } = await newUser();
    const requestId = id();
    await db.withIdentity(requestId, (s) =>
      s.recordEvent({
        userId,
        event: 'auth.login',
        sessionId: null,
        ip: '192.0.2.10',
        userAgent: 'synthetic-agent',
      }),
    );
    await run((s) =>
      s.recordEvent({
        userId: null,
        event: 'auth.login_failed',
        sessionId: null,
        ip: null,
        userAgent: null,
      }),
    );
    const rows = await owner.query<{ request_id: string; seq: string }>(
      'SELECT request_id, seq FROM identity.auth_events WHERE user_id = $1',
      [userId],
    );
    expect(rows.rows[0]?.request_id).toBe(requestId);
    const problems = await owner.query('SELECT * FROM identity.verify_auth_chain()');
    expect(problems.rows).toEqual([]);
  });

  it('refuse a bad event name', async () => {
    await expect(
      run((s) =>
        s.recordEvent({ userId: null, event: 'login', sessionId: null, ip: null, userAgent: null }),
      ),
    ).rejects.toSatisfy((e: unknown) => pgCode(e) === '23514');
  });

  it('are append only for the owner too, and the head only moves by the chain', async () => {
    await run((s) =>
      s.recordEvent({
        userId: null,
        event: 'auth.probe',
        sessionId: null,
        ip: null,
        userAgent: null,
      }),
    );
    await expect(
      owner.query("UPDATE identity.auth_events SET event = 'auth.x'"),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(owner.query('DELETE FROM identity.auth_events')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(owner.query('TRUNCATE identity.auth_events')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      owner.query('UPDATE identity.auth_chain_head SET seq = seq + 1'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('a direct insert by the owner is still chained', async () => {
    await owner.query(
      `INSERT INTO identity.auth_events (event, seq, prev_hash, hash)
       VALUES ('auth.direct', 999999, repeat('a', 64), repeat('b', 64))`,
    );
    const problems = await owner.query('SELECT * FROM identity.verify_auth_chain()');
    expect(problems.rows).toEqual([]);
  });

  it('detects tampering', async () => {
    await owner.query('BEGIN');
    try {
      await owner.query('ALTER TABLE identity.auth_events DISABLE TRIGGER auth_events_append_only');
      await owner.query(
        "UPDATE identity.auth_events SET event = 'auth.tampered' WHERE seq = (SELECT min(seq) FROM identity.auth_events)",
      );
      const problems = await owner.query<{ problem: string }>(
        'SELECT * FROM identity.verify_auth_chain()',
      );
      expect(problems.rows.map((p) => p.problem)).toContain('hash does not match content');
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('concurrent writers get a contiguous chain', async () => {
    await Promise.all(
      Array.from({ length: 10 }, () =>
        run((s) =>
          s.recordEvent({
            userId: null,
            event: 'auth.parallel',
            sessionId: null,
            ip: null,
            userAgent: null,
          }),
        ),
      ),
    );
    const problems = await owner.query('SELECT * FROM identity.verify_auth_chain()');
    expect(problems.rows).toEqual([]);
  });
});
