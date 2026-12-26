// The first two platform owners (P1-01d, REQ-ACC-20, D-65), against Postgres with
// a fake login service. It works once per database, so each test starts by clearing
// the setup, which only the owner of the table can do. People are synthetic (D-45).
import { randomUUID } from 'node:crypto';
import { createDatabase, type Database } from '@labflow/db';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IdentityProviderError } from '../../src/identity/idp.js';
import { firstOwners, readSettings } from '../../src/platform/first-owners.js';
import { FakeIdp } from '../helpers.js';

const url = (key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string => {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
};

let owner: Database;
let app: Database;
let idp: FakeIdp;

const run = async (db: Database, query: SQL): Promise<Record<string, unknown>[]> => {
  const ctx = { tenantId: randomUUID(), userId: randomUUID(), requestId: 'test-owners' };
  const r = (await db.withTenant(ctx, (tx) => tx.execute(query))) as {
    rows: Record<string, unknown>[];
  };
  return r.rows;
};
const counts = async () =>
  (
    await run(
      owner,
      sql`SELECT (SELECT count(*)::int FROM platform.owners) AS owners,
                 (SELECT count(*)::int FROM platform.owner_setup) AS setups,
                 (SELECT count(*)::int FROM identity.users) AS users,
                 (SELECT count(*)::int FROM identity.email_outbox) AS emails,
                 (SELECT count(*)::int FROM identity.auth_events
                   WHERE event = 'auth.platform_owner_added') AS events`,
    )
  )[0] as Record<'owners' | 'setups' | 'users' | 'emails' | 'events', number>;

const env = (more: Record<string, string> = {}) => {
  const tag = randomUUID().slice(0, 8);
  return {
    DATABASE_OWNER_URL: url('DATABASE_TEST_OWNER_URL'),
    GOTRUE_URL: 'http://localhost:9999',
    GOTRUE_ADMIN_TOKEN: 'not-a-real-token-for-tests',
    OUTBOX_SECRET: 'not-a-real-secret-only-for-tests-000',
    WEB_ORIGINS: 'https://app.example.test',
    OWNER_1_NAME: 'Test Owner 1',
    OWNER_1_EMAIL: `Owner1-${tag}@example.test`,
    OWNER_2_NAME: 'Test Owner 2',
    OWNER_2_EMAIL: `owner2-${tag}@example.test`,
    RUN_BY: 'Test Operator',
    ...more,
  };
};
const go = (settings: Record<string, string>, confirm = true, login = idp) =>
  firstOwners(readSettings(settings), login, confirm);

beforeAll(() => {
  owner = createDatabase({ connectionString: url('DATABASE_TEST_OWNER_URL'), max: 2 });
  app = createDatabase({ connectionString: url('DATABASE_TEST_URL'), max: 2 });
});
afterAll(async () => {
  await owner.close();
  await app.close();
});
beforeEach(async () => {
  idp = new FakeIdp();
  // Only the table's owner can lift the lock. The command has no such step.
  const ctx = { tenantId: randomUUID(), userId: randomUUID(), requestId: 'test-owners' };
  await owner.withTenant(ctx, async (tx) => {
    await tx.execute(sql`ALTER TABLE platform.owner_setup DISABLE TRIGGER USER`);
    await tx.execute(sql`DELETE FROM platform.owner_setup`);
    await tx.execute(sql`ALTER TABLE platform.owner_setup ENABLE TRIGGER USER`);
    await tx.execute(sql`DELETE FROM platform.owners`);
  });
});

describe('first platform owners', () => {
  it('a preview shows both people and changes nothing', async () => {
    const before = await counts();
    const settings = env();
    const text = await go(settings, false);
    expect(text).toContain(`Test Owner 1, ${settings.OWNER_1_EMAIL.toLowerCase()}`);
    expect(text).toContain('Nothing has changed yet');
    expect(await counts()).toEqual(before);
    expect(idp.users.size).toBe(0);
  });

  it('makes exactly two, records who ran it in the event chain, and emails both', async () => {
    const before = await counts();
    const settings = env();
    const text = await go(settings);
    expect(text).toContain('Done.');
    expect(text).not.toContain('@');
    expect(await counts()).toEqual({
      owners: 2,
      setups: 1,
      users: before.users + 2,
      emails: before.emails + 2,
      events: before.events + 2,
    });
    const people = await run(
      owner,
      sql`SELECT u.email, u.email_verified_at, e.user_agent
            FROM platform.owners o JOIN identity.users u ON u.id = o.user_id
            JOIN identity.auth_events e ON e.user_id = u.id ORDER BY u.email`,
    );
    expect(people).toEqual(
      [settings.OWNER_1_EMAIL, settings.OWNER_2_EMAIL].map((email) => ({
        email: email.toLowerCase(),
        email_verified_at: null,
        user_agent: 'owner setup command, run by Test Operator',
      })),
    );
    expect(await run(owner, sql`SELECT * FROM identity.verify_auth_chain()`)).toEqual([]);
    expect([...idp.users.keys()].sort()).toEqual(people.map((p) => p['email']));
  });

  it('never works twice, even after an owner is taken away', async () => {
    await go(env());
    await run(owner, sql`DELETE FROM platform.owners`);
    const before = await counts();
    const fresh = new FakeIdp();
    for (const confirm of [true, false]) {
      await expect(go(env(), confirm, fresh)).rejects.toThrow('already set up');
    }
    expect(await counts()).toEqual(before);
    expect(fresh.users.size).toBe(0);
  });

  it('two runs at the same moment: one works', async () => {
    const results = await Promise.allSettled([go(env()), go(env())]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await counts()).toMatchObject({ owners: 2, setups: 1 });
    expect(idp.users.size).toBe(2);
  });

  it('refuses one person twice, and any address that has an account', async () => {
    const same = env();
    await expect(go({ ...same, OWNER_2_EMAIL: same.OWNER_1_EMAIL.toUpperCase() })).rejects.toThrow(
      'two people',
    );
    const email = `person-${randomUUID().slice(0, 8)}@example.test`;
    await run(
      owner,
      sql`INSERT INTO identity.users (id, email, full_name) VALUES (${randomUUID()}, ${email}, 'Test User 1')`,
    );
    await expect(go(env({ OWNER_2_EMAIL: email }))).rejects.toThrow('already belongs');
    expect(await counts()).toMatchObject({ owners: 0, setups: 0 });
    expect(idp.users.size).toBe(0);
  });

  it('a failure half way leaves nothing behind, and it can run again', async () => {
    const before = await counts();
    const create = idp.createUser.bind(idp);
    let calls = 0;
    idp.createUser = (email, password) =>
      ++calls === 2
        ? Promise.reject(new IdentityProviderError('login service unreachable'))
        : create(email, password);
    const settings = env();
    await expect(go(settings)).rejects.toThrow('unreachable');
    expect(await counts()).toEqual(before);
    expect(idp.users.size).toBe(0);
    expect(await go(settings)).toContain('Done.');
  });

  it('refuses any login but the owner, and names bad settings without their values', async () => {
    await expect(go(env({ DATABASE_OWNER_URL: url('DATABASE_TEST_URL') }))).rejects.toThrow(
      'labflow_owner only',
    );
    expect(() => readSettings(env({ OWNER_1_EMAIL: 'secret-value', RUN_BY: ' ' }))).toThrow(
      /^settings missing or invalid: OWNER_1_EMAIL, RUN_BY$/,
    );
  });

  it('the app role can not see, make or use any of it', async () => {
    for (const q of [
      sql`SELECT 1 FROM platform.owners`,
      sql`INSERT INTO platform.owners (user_id) VALUES (${randomUUID()})`,
      sql`SELECT platform.set_up_first_owners(${randomUUID()}, ${randomUUID()}, 'x')`,
    ]) {
      await expect(run(app, q)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });

  it('the setup record can not be changed or deleted', async () => {
    await go(env());
    for (const q of [
      sql`UPDATE platform.owner_setup SET run_by = 'x'`,
      sql`DELETE FROM platform.owner_setup`,
      sql`TRUNCATE platform.owner_setup`,
    ]) {
      await expect(run(owner, q)).rejects.toMatchObject({ cause: { code: '42501' } });
    }
  });
});
