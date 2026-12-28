// The upkeep functions against Postgres (P0-10b, migration 0008, SEC-C-22,
// SEC-C-23, SEC-B-42, architecture/23 section 11).
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQueueConnection, type QueueConnection } from '../../src/client/queue.js';
import { createUpkeep, type Upkeep } from '../../src/client/upkeep.js';
import { checkSchema } from '../../src/guard/schema-guard.js';
import { createDatabase } from '../../src/tenant/with-tenant.js';
import { appUrl, connect, createTenant, inRollback, jobsUrl, ownerUrl, pgCode } from './helpers.js';

const LAB_A = randomUUID();
const LAB_B = randomUUID();
let owner: pg.Client;
let queue: QueueConnection;
let upkeep: Upkeep;

beforeAll(async () => {
  owner = await connect(ownerUrl());
  queue = createQueueConnection({ connectionString: jobsUrl(), max: 2 });
  upkeep = createUpkeep(queue);
  await createTenant(owner, LAB_A, `upkeep-a-${LAB_A.slice(0, 8)}`);
  await createTenant(owner, LAB_B, `upkeep-b-${LAB_B.slice(0, 8)}`);
});
afterAll(async () => {
  await queue.close();
  await owner.end();
});

/** As the owner, inside one lab, committed. */
async function inLab<T extends pg.QueryResultRow>(
  lab: string,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  await owner.query('BEGIN');
  try {
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [lab]);
    const { rows } = await owner.query<T>(text, values);
    await owner.query('COMMIT');
    return rows;
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
}

const addKey = (lab: string, age: string) =>
  inLab<{ id: string }>(
    lab,
    `INSERT INTO app.idempotency_keys
       (tenant_id, user_id, key, request_hash, status_code, response, created_at)
     VALUES ($1, gen_random_uuid(), $2, repeat('0', 64), 201, '{}', now() - $3::interval)
     RETURNING id`,
    [lab, randomUUID(), age],
  ).then((r) => r[0]?.id ?? '');

const addEmail = (lab: string, age: string) =>
  inLab<{ id: string }>(
    lab,
    `INSERT INTO app.outbox (tenant_id, topic, ref_id, sealed, created_at, expires_at)
     VALUES ($1, 'email.invitation', gen_random_uuid(), 'synthetic',
             now() - $2::interval, now() - $2::interval + interval '1 hour') RETURNING id`,
    [lab, age],
  ).then((r) => r[0]?.id ?? '');

const MEMBER = randomUUID();

describe('tidy_lab()', () => {
  it('removes only what is past its age, and only in its own lab', async () => {
    const old = await addKey(LAB_A, '25 hours');
    const fresh = await addKey(LAB_A, '23 hours');
    const theirs = await addKey(LAB_B, '25 hours');
    await upkeep.tidyLab(LAB_A);
    const left = async (lab: string) =>
      (await inLab<{ id: string }>(lab, 'SELECT id FROM app.idempotency_keys')).map((r) => r.id);
    expect(await left(LAB_A)).toContain(fresh);
    expect(await left(LAB_A)).not.toContain(old);
    expect(await left(LAB_B)).toContain(theirs);
  });

  it('erases a sealed email once its link has expired, and keeps the row', async () => {
    const expired = await addEmail(LAB_A, '2 hours');
    const live = await addEmail(LAB_A, '10 minutes');
    await upkeep.tidyLab(LAB_A);
    const rows = await inLab(
      LAB_A,
      'SELECT id, sealed, outcome FROM app.outbox WHERE id = ANY($1) ORDER BY sealed NULLS FIRST',
      [[expired, live]],
    );
    expect(rows).toEqual([
      { id: expired, sealed: null, outcome: 'expired' },
      { id: live, sealed: 'synthetic', outcome: null },
    ]);
  });

  it('deletes a finished email row after 7 days, and only its own (D-88)', async () => {
    const add = async (lab: string, age: string) => {
      const id = await addEmail(lab, '1 hour');
      await inLab(
        lab,
        `UPDATE app.outbox SET sealed = NULL, outcome = 'done',
                processed_at = now() - $2::interval WHERE id = $1`,
        [id, age],
      );
      return id;
    };
    const old = await add(LAB_A, '7 days 1 hour');
    const recent = await add(LAB_A, '6 days 23 hours');
    const theirs = await add(LAB_B, '8 days');
    await upkeep.tidyLab(LAB_A);
    const left = async (lab: string) =>
      (await inLab<{ id: string }>(lab, 'SELECT id FROM app.outbox')).map((r) => r.id);
    expect(await left(LAB_A)).toContain(recent);
    expect(await left(LAB_A)).not.toContain(old);
    expect(await left(LAB_B)).toContain(theirs);
  });

  it('marks extra permissions that reached their end date, once, as the system (REQ-ACC-24)', async () => {
    await owner.query(
      `INSERT INTO identity.users (id, email, full_name) VALUES ($1, $2, 'Synthetic Person')`,
      [MEMBER, `member-${MEMBER.slice(0, 8)}@example.test`],
    );
    const [member] = await inLab<{ id: string }>(
      LAB_A,
      'INSERT INTO app.memberships (tenant_id, user_id) VALUES ($1, $2) RETURNING id',
      [LAB_A, MEMBER],
    );
    await inLab(
      LAB_A,
      `INSERT INTO app.membership_permission_grants
         (tenant_id, membership_id, permission, reason, granted_by, granted_at, expires_at)
       SELECT $1, $2, v.p, 'Synthetic reason', $3, now() - interval '2 days', now() + v.e::interval
         FROM (VALUES ('catalog.manage', '-1 hour'), ('bookings.manage', '1 hour')) v (p, e)`,
      [LAB_A, member?.id, MEMBER],
    );
    await upkeep.tidyLab(LAB_A);
    await upkeep.tidyLab(LAB_A);
    const rows = await inLab(
      LAB_A,
      `SELECT permission, revoked_at = expires_at AS on_time, revoked_by
         FROM app.membership_permission_grants ORDER BY permission`,
    );
    expect(rows).toEqual([
      { permission: 'bookings.manage', on_time: null, revoked_by: null },
      { permission: 'catalog.manage', on_time: true, revoked_by: null },
    ]);
    const events = await inLab(
      LAB_A,
      `SELECT actor_type, count(*)::int AS n FROM audit.audit_events
        WHERE entity_type LIKE '%membership_permission_grants' AND changes::text LIKE '%revoked_at%'
          AND action LIKE '%update%' GROUP BY actor_type`,
    );
    expect(events).toEqual([{ actor_type: 'system', n: 1 }]);
  });

  it('leaves no copy in the audit log and no lab context behind', async () => {
    await addKey(LAB_A, '25 hours');
    await upkeep.tidyLab(LAB_A);
    const copies = await inLab(
      LAB_A,
      "SELECT 1 FROM audit.audit_events WHERE entity_type IN ('idempotency_keys', 'outbox')",
    );
    expect(copies).toEqual([]);
    const { rows } = await queue.executeSql(
      "SELECT coalesce(current_setting('app.tenant_id', true), '') AS lab",
    );
    expect(rows).toEqual([{ lab: '' }]);
  });
});

describe('tidy_identity()', () => {
  it('keeps what is still in use', async () => {
    const hash = () => randomUUID().replaceAll('-', '').repeat(2);
    const [idle, busy, spent, live] = [hash(), hash(), hash(), hash()];
    await owner.query(
      `INSERT INTO identity.throttle (key, updated_at)
       VALUES ($1, now() - interval '8 days'), ($2, now() - interval '6 days')`,
      [idle, busy],
    );
    await owner.query(
      `INSERT INTO identity.captcha_spent (solution_hash, expires_at)
       VALUES ($1, now() - interval '1 hour'), ($2, now() + interval '1 hour')`,
      [spent, live],
    );
    const email = randomUUID();
    await owner.query(
      `INSERT INTO identity.email_outbox (id, sealed, created_at, expires_at)
       VALUES ($1, 'synthetic', now() - interval '2 hours', now() - interval '1 hour')`,
      [email],
    );
    await upkeep.tidyIdentity();
    const left = await owner.query(
      `SELECT key::text AS k FROM identity.throttle WHERE key IN ($1, $2)
       UNION ALL SELECT solution_hash::text FROM identity.captcha_spent WHERE solution_hash IN ($3, $4)`,
      [idle, busy, spent, live],
    );
    expect(left.rows).toEqual([{ k: busy }, { k: live }]);
    const row = await owner.query(
      'SELECT sealed, outcome FROM identity.email_outbox WHERE id = $1',
      [email],
    );
    expect(row.rows).toEqual([{ sealed: null, outcome: 'expired' }]);
  });
});

describe('tidy_identity() and D-88', () => {
  const hash = () => randomUUID().replaceAll('-', '').repeat(2);
  let user: string;
  beforeAll(async () => {
    user = randomUUID();
    await owner.query("SELECT identity.register_user($1, $2, 'Test User 1', NULL)", [
      user,
      `retention-${user.slice(0, 8)}@example.test`,
    ]);
  });

  // [name, when it expires, when it was ended early, whether it stays], from now.
  const cases: [string, string, string | null, boolean][] = [
    ['still live', '1 day', null, true],
    ['expired 29 days ago', '-29 days', null, true],
    ['expired 31 days ago', '-31 days', null, false],
    ['ended 29 days ago', '1 day', '-29 days', true],
    ['ended 31 days ago', '1 day', '-31 days', false],
  ];

  it.each(cases)('session %s', async (_name, expires, revoked, stays) => {
    const token = hash();
    await owner.query(
      `INSERT INTO identity.sessions
         (user_id, token_hash, state, created_at, expires_at, revoked_at, revoked_reason)
       VALUES ($1, $2, $3, now() - interval '60 days', now() + $4::interval,
               now() + $5::interval, $6)`,
      [user, token, revoked ? 'revoked' : 'active', expires, revoked, revoked ? 'logout' : null],
    );
    await upkeep.tidyIdentity();
    const { rowCount } = await owner.query(
      'SELECT 1 FROM identity.sessions WHERE token_hash = $1',
      [token],
    );
    expect(rowCount).toBe(stays ? 1 : 0);
  });

  it.each(cases)('one-time token %s', async (_name, expires, used, stays) => {
    const token = hash();
    // A token lives 72 hours at most, so an early end is close to its expiry.
    await owner.query(
      `INSERT INTO identity.one_time_tokens
         (purpose, token_hash, user_id, created_at, expires_at, used_at)
       SELECT 'reset_password', $1, $2, e.at - interval '2 days', e.at, now() + $4::interval
         FROM (SELECT CASE WHEN $4::text IS NULL THEN now() + $3::interval
                           ELSE now() + $4::interval + interval '1 day' END AS at) e`,
      [token, user, expires, used],
    );
    await upkeep.tidyIdentity();
    const { rowCount } = await owner.query(
      'SELECT 1 FROM identity.one_time_tokens WHERE token_hash = $1',
      [token],
    );
    expect(rowCount).toBe(stays ? 1 : 0);
  });

  it('deletes an email change 30 days after its last link ended (P1-01a)', async () => {
    const ids: string[] = [];
    // [asked, cancelled]: past the 7 days plus 30, not yet, and cancelled early.
    for (const [asked, cancelled] of [
      ['38 days', null],
      ['36 days', null],
      ['34 days', '31 days'],
      ['34 days', '29 days'],
    ]) {
      const { rows } = await owner.query<{ id: string }>(
        `INSERT INTO identity.email_changes
           (user_id, old_email, new_email, confirm_hash, cancel_hash, requested_at,
            confirm_until, cancel_until, cancelled_at)
         SELECT $1, 'old@example.test', 'new@example.test', $2, $3, at,
                at + interval '24 hours', at + interval '7 days', now() - $5::interval
           FROM (SELECT now() - $4::interval AS at) a RETURNING id`,
        [user, hash(), hash(), asked, cancelled],
      );
      ids.push(rows[0]?.id ?? '');
    }
    await upkeep.tidyIdentity();
    const { rows } = await owner.query<{ id: string }>(
      'SELECT id FROM identity.email_changes WHERE user_id = $1 ORDER BY id',
      [user],
    );
    expect(rows.map((r) => r.id)).toEqual([ids[1], ids[3]]);
  });

  it('deletes a finished identity email after 7 days, and keeps sign-in events', async () => {
    const [old, recent] = [randomUUID(), randomUUID()];
    await owner.query(
      `INSERT INTO identity.email_outbox (id, created_at, expires_at, processed_at, outcome)
       SELECT v.id::uuid, now() - interval '9 days', now() - interval '8 days 12 hours',
              now() - v.age::interval, 'done'
         FROM (VALUES ($1, '8 days'), ($2, '6 days')) v (id, age)`,
      [old, recent],
    );
    const events = () => owner.query('SELECT count(*) AS n FROM identity.auth_events');
    const before = (await events()).rows;
    await upkeep.tidyIdentity();
    const { rows } = await owner.query(
      'SELECT id FROM identity.email_outbox WHERE id IN ($1, $2)',
      [old, recent],
    );
    expect(rows).toEqual([{ id: recent }]);
    expect((await events()).rows).toEqual(before);
  });
});

describe('verifyLogin() (SEC-C-46)', () => {
  it('accepts each login for its own purpose only', async () => {
    const right = createDatabase({ connectionString: appUrl(), max: 1 });
    const wrong = createDatabase({ connectionString: jobsUrl(), max: 1 });
    const asOwner = createDatabase({ connectionString: ownerUrl(), max: 1 });
    const swapped = createQueueConnection({ connectionString: appUrl(), max: 1 });
    try {
      await expect(right.verifyLogin()).resolves.toBeUndefined();
      await expect(queue.verifyLogin()).resolves.toBeUndefined();
      await expect(wrong.verifyLogin()).rejects.toThrow('must be labflow_app');
      await expect(asOwner.verifyLogin()).rejects.toThrow('must be labflow_app');
      await expect(swapped.verifyLogin()).rejects.toThrow('must be labflow_jobs');
    } finally {
      await Promise.all([right.close(), wrong.close(), asOwner.close(), swapped.close()]);
    }
  });

  it('refuses the right role once it can reach the queue', async () => {
    const db = createDatabase({ connectionString: appUrl(), max: 1 });
    await owner.query('GRANT USAGE ON SCHEMA jobs TO labflow_app');
    try {
      await expect(db.verifyLogin()).rejects.toThrow('a schema it must not');
    } finally {
      await owner.query('REVOKE USAGE ON SCHEMA jobs FROM labflow_app');
      await db.close();
    }
  });
});

describe('chains', () => {
  const event = (lab: string) => inLab(lab, 'UPDATE app.tenants SET updated_at = now()');

  it('reports the head, no problems, and the hash at a position', async () => {
    await event(LAB_A);
    const head = await upkeep.checkLabChain(LAB_A, '0');
    expect(head.problems).toBe(0);
    expect(head.anchorHash).toBeNull();
    await event(LAB_A);
    const later = await upkeep.checkLabChain(LAB_A, head.seq);
    expect(BigInt(later.seq)).toBe(BigInt(head.seq) + 1n);
    expect(later.anchorHash).toBe(head.hash);
  });

  it('counts an event changed in place', async () => {
    const lab = randomUUID();
    await createTenant(owner, lab, `tamper-${lab.slice(0, 8)}`);
    await event(lab);
    await owner.query('ALTER TABLE audit.audit_events DISABLE TRIGGER audit_append_only');
    try {
      await inLab(lab, "UPDATE audit.audit_events SET entity_type = 'forged' WHERE seq = 1");
    } finally {
      await owner.query('ALTER TABLE audit.audit_events ENABLE TRIGGER audit_append_only');
    }
    expect((await upkeep.checkLabChain(lab, '1')).problems).toBeGreaterThan(0);
  });

  it('checks the sign-in chain', async () => {
    expect(await upkeep.checkAuthChain('0')).toMatchObject({ problems: 0, anchorHash: null });
  });
});

describe('labs', () => {
  it('lists a new lab, and nothing but ids', async () => {
    expect(await upkeep.labIds()).toEqual(expect.arrayContaining([LAB_A, LAB_B]));
  });
});

describe('partitions (SEC-C-23)', () => {
  it('counts the months ahead, makes a missing one, and it passes the guard', async () => {
    await inRollback(owner, async () => {
      const left = async () =>
        (await owner.query<{ n: number }>('SELECT jobs.partition_months_left() AS n')).rows[0]?.n;
      expect(await left()).toBe(12);
      const { rows } = await owner.query<{ t: string }>(
        `SELECT 'audit_events_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC')
           + interval '3 months', 'YYYY_MM') AS t`,
      );
      await owner.query(`DROP TABLE audit.${rows[0]?.t ?? ''}`);
      expect(await left()).toBe(2);
      const made = await owner.query('SELECT jobs.ensure_partitions() AS n');
      expect(made.rows).toEqual([{ n: 1 }]);
      expect(await left()).toBe(12);
      expect(await checkSchema(owner)).toEqual([]);
    });
  });

  it('works for the queue login', async () => {
    expect(await upkeep.ensurePartitions()).toBe(0);
  });
});

describe('the clock', () => {
  it('queues a due job once, even with two workers, and sets the next time', async () => {
    // Only this one is due. The hourly job is too, when the hour turned since the reset.
    await owner.query(
      `UPDATE jobs.upkeep SET next_due = now()
         + CASE topic WHEN 'upkeep.partitions' THEN interval '-3 days' ELSE interval '1 hour' END`,
    );
    const counts = await Promise.all([upkeep.due(), upkeep.due()]);
    expect(counts.sort()).toEqual([0, 1]);
    const { rows } = await owner.query<{ topic: string; tenant_id: null }>(
      "DELETE FROM jobs.pending WHERE topic LIKE 'upkeep.%' RETURNING topic, tenant_id",
    );
    expect(rows).toEqual([{ topic: 'upkeep.partitions', tenant_id: null }]);
    const next = await owner.query(
      `SELECT to_char(next_due AT TIME ZONE 'Africa/Nairobi', 'HH24:MI') AS at,
              next_due > now() AND next_due <= now() + interval '1 day' AS soon
         FROM jobs.upkeep WHERE topic = 'upkeep.partitions'`,
    );
    expect(next.rows).toEqual([{ at: '01:00', soon: true }]);
  });

  it('reports a job that has not worked for too long, until it does', async () => {
    const one = async () => (await upkeep.health()).find((h) => h.topic === 'upkeep.tidy');
    await owner.query(
      "UPDATE jobs.upkeep SET last_ok_at = now() - interval '4 hours' WHERE topic = 'upkeep.tidy'",
    );
    expect(await one()).toMatchObject({ overdue: true });
    await upkeep.done('upkeep.tidy');
    expect(await one()).toMatchObject({ overdue: false });
  });

  it('holds the sweep for 7 days, and the worker cannot end it (SEC-B-42)', async () => {
    await upkeep.holdSweep();
    await owner.query("UPDATE jobs.upkeep SET next_due = now() WHERE topic = 'upkeep.sweep'");
    expect(await upkeep.due()).toBe(0);
    expect((await upkeep.health()).find((h) => h.topic === 'upkeep.sweep')).toMatchObject({
      held: true,
      overdue: false,
    });
    const code = await queue
      .executeSql('UPDATE jobs.upkeep SET held_until = NULL')
      .catch((e: unknown) => pgCode(e));
    expect(code).toBe('42501');
    await owner.query(`UPDATE jobs.upkeep SET held_until = NULL,
      next_due = now() + interval '1 day' WHERE topic = 'upkeep.sweep'`);
  });

  it('refuses an upkeep job that names a lab', async () => {
    const adding = inLab(
      LAB_A,
      `INSERT INTO app.outbox (tenant_id, topic, ref_id, expires_at)
       VALUES ($1, 'upkeep.sweep', gen_random_uuid(), now() + interval '1 hour')`,
      [LAB_A],
    ).catch((e: unknown) => pgCode(e));
    expect(await adding).toBe('23514');
  });
});

it('gives the API none of it', async () => {
  const app = await connect(appUrl());
  try {
    for (const call of [
      'jobs.lab_ids()',
      'jobs.tidy_lab(gen_random_uuid())',
      'jobs.hold_sweep()',
    ]) {
      expect(await app.query(`SELECT ${call}`).catch((e: unknown) => pgCode(e))).toBe('42501');
    }
  } finally {
    await app.end();
  }
});
