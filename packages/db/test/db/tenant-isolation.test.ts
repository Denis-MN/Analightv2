// Row level security and withTenant() against the real roles (P0-03,
// REQ-TEN-01, REQ-TEN-03, CTL-02, ADR-006). Two synthetic tenants, one table
// pair built with the RLS template. The app role is used throughout; it has no
// BYPASSRLS, so these results are what the API will see.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  TenantContextError,
  type Database,
  type TenantContext,
  type TenantDb,
} from '../../src/tenant/with-tenant.js';
import { appUrl, connect, createTenant, goodTenantTable, ownerUrl, pgCode } from './helpers.js';

const A = randomUUID();
const B = randomUUID();
const run = A.slice(0, 8);
const ctx = (tenantId: string): TenantContext => ({
  tenantId,
  userId: randomUUID(),
  requestId: `test-${run}`,
});

let owner: pg.Client;
let rawApp: pg.Client;
let db: Database;
let parentA: string;
let parentB: string;

async function rows<T>(tx: TenantDb, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}

async function failsWith(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return pgCode(error) ?? (error instanceof Error ? error.name : 'unknown');
  }
  return 'no error';
}

beforeAll(async () => {
  owner = await connect(ownerUrl());
  await owner.query(`
    DROP TABLE IF EXISTS app.zz_iso_child, app.zz_iso_parent;
    ${goodTenantTable('zz_iso_parent')}
    CREATE TABLE app.zz_iso_child (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL REFERENCES app.tenants (id),
      parent_id uuid NOT NULL,
      CONSTRAINT zz_iso_child_tenant_id_id_key UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, parent_id) REFERENCES app.zz_iso_parent (tenant_id, id)
    );
    SELECT platform.apply_tenant_rls('app.zz_iso_child');`);
  await createTenant(owner, A, `iso-a-${run}`);
  await createTenant(owner, B, `iso-b-${run}`);

  // One connection in the pool, so every call reuses it. A leak would show.
  db = createDatabase({ connectionString: appUrl(), max: 1, applicationName: 'labflow-test' });
  rawApp = await connect(appUrl());

  parentA = await db.withTenant(ctx(A), async (tx) => {
    const r = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO app.zz_iso_parent (tenant_id, label) VALUES (${A}, 'a') RETURNING id`,
    );
    return r[0]?.id ?? '';
  });
  parentB = await db.withTenant(ctx(B), async (tx) => {
    const r = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO app.zz_iso_parent (tenant_id, label) VALUES (${B}, 'b') RETURNING id`,
    );
    return r[0]?.id ?? '';
  });
});

afterAll(async () => {
  await db.close();
  await rawApp.end();
  await owner.query('DROP TABLE IF EXISTS app.zz_iso_child, app.zz_iso_parent');
  await owner.end();
});

describe('with no tenant context', () => {
  it('every table returns no rows', async () => {
    for (const table of ['app.tenants', 'app.zz_iso_parent', 'app.zz_iso_child']) {
      const r = await rawApp.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      expect(r.rows[0]?.n, table).toBe('0');
    }
  });

  it('inserts are rejected', async () => {
    const code = await failsWith(
      rawApp.query('INSERT INTO app.zz_iso_parent (tenant_id) VALUES ($1)', [A]),
    );
    expect(code).toBe('42501');
  });
});

describe('inside withTenant', () => {
  it('a lab sees only its own tenant row and data', async () => {
    const seen = await db.withTenant(ctx(A), async (tx) => ({
      tenants: await rows<{ id: string }>(tx, sql`SELECT id FROM app.tenants`),
      parents: await rows<{ id: string }>(tx, sql`SELECT id FROM app.zz_iso_parent`),
    }));
    expect(seen.tenants.map((t) => t.id)).toEqual([A]);
    expect(seen.parents.map((p) => p.id)).toEqual([parentA]);
  });

  it('a lab cannot read another lab row by id', async () => {
    const found = await db.withTenant(ctx(A), (tx) =>
      rows(tx, sql`SELECT id FROM app.zz_iso_parent WHERE id = ${parentB}`),
    );
    expect(found).toEqual([]);
  });

  it('a lab cannot write a row for another lab', async () => {
    const code = await failsWith(
      db.withTenant(ctx(A), (tx) =>
        tx.execute(sql`INSERT INTO app.zz_iso_parent (tenant_id) VALUES (${B})`),
      ),
    );
    expect(code).toBe('42501');
  });

  it('a lab cannot update another lab row', async () => {
    const changed = await db.withTenant(ctx(A), async (tx) => {
      const r = await tx.execute(
        sql`UPDATE app.zz_iso_parent SET label = 'x' WHERE id = ${parentB}`,
      );
      return r.rowCount;
    });
    expect(changed).toBe(0);
  });

  it('tenant_id cannot be changed', async () => {
    const code = await failsWith(
      db.withTenant(ctx(A), (tx) =>
        tx.execute(sql`UPDATE app.zz_iso_parent SET tenant_id = ${B} WHERE id = ${parentA}`),
      ),
    );
    expect(code).toBe('23514');
  });

  it('a row cannot link to another lab row (composite FK)', async () => {
    const code = await failsWith(
      db.withTenant(ctx(A), (tx) =>
        tx.execute(
          sql`INSERT INTO app.zz_iso_child (tenant_id, parent_id) VALUES (${A}, ${parentB})`,
        ),
      ),
    );
    expect(code).toBe('23503');
  });

  it('a row can link inside its own lab', async () => {
    const n = await db.withTenant(ctx(A), async (tx) => {
      await tx.execute(
        sql`INSERT INTO app.zz_iso_child (tenant_id, parent_id) VALUES (${A}, ${parentA})`,
      );
      return rows(tx, sql`SELECT id FROM app.zz_iso_child`);
    });
    expect(n).toHaveLength(1);
  });

  it('the app role cannot DELETE or TRUNCATE', async () => {
    expect(
      await failsWith(db.withTenant(ctx(A), (tx) => tx.execute(sql`DELETE FROM app.zz_iso_child`))),
    ).toBe('42501');
    expect(
      await failsWith(db.withTenant(ctx(A), (tx) => tx.execute(sql`TRUNCATE app.zz_iso_child`))),
    ).toBe('42501');
  });

  it('an error rolls the whole transaction back', async () => {
    await failsWith(
      db.withTenant(ctx(A), async (tx) => {
        await tx.execute(
          sql`INSERT INTO app.zz_iso_parent (tenant_id, label) VALUES (${A}, 'gone')`,
        );
        throw new Error('boom');
      }),
    );
    const left = await db.withTenant(ctx(A), (tx) =>
      rows(tx, sql`SELECT id FROM app.zz_iso_parent WHERE label = 'gone'`),
    );
    expect(left).toEqual([]);
  });
});

describe('withTenant context handling', () => {
  it('sets tenant, user and request ids for the transaction', async () => {
    const c = ctx(A);
    const seen = await db.withTenant(c, (tx) =>
      rows<{ t: string; u: string; r: string }>(
        tx,
        sql`SELECT app.current_tenant_id()::text AS t, app.current_user_id()::text AS u,
                   current_setting('app.request_id') AS r`,
      ),
    );
    expect(seen[0]).toEqual({ t: c.tenantId, u: c.userId, r: c.requestId });
  });

  it('leaves nothing on the pooled connection after the transaction', async () => {
    await db.withTenant(ctx(A), () => Promise.resolve(undefined));
    // Same single pooled connection, now in a lab B transaction: only B visible.
    const ids = await db.withTenant(ctx(B), (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM app.zz_iso_parent`),
    );
    expect(ids.map((r) => r.id)).toEqual([parentB]);
  });

  it('destroys a connection whose context was set for the session', async () => {
    const outcome = await failsWith(
      db.withTenant(ctx(A), (tx) =>
        tx.execute(sql`SELECT set_config('app.tenant_id', ${A}, false)`),
      ),
    );
    expect(outcome).toBe('TenantContextError');
    // The pool hands out a fresh connection with no context.
    const ids = await db.withTenant(ctx(B), (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM app.zz_iso_parent`),
    );
    expect(ids.map((r) => r.id)).toEqual([parentB]);
  });

  it.each([
    { tenantId: 'not-a-uuid', userId: randomUUID(), requestId: 'r1' },
    { tenantId: "x' OR true --", userId: randomUUID(), requestId: 'r1' },
    { tenantId: randomUUID(), userId: '', requestId: 'r1' },
    { tenantId: randomUUID(), userId: randomUUID(), requestId: '' },
    { tenantId: randomUUID(), userId: randomUUID(), requestId: 'bad id with spaces' },
  ])('rejects a malformed context before touching the database: %o', async (bad) => {
    await expect(db.withTenant(bad, () => Promise.resolve(undefined))).rejects.toBeInstanceOf(
      TenantContextError,
    );
  });
});

describe('the app role cannot reach around RLS', () => {
  it.each([
    ['read the auth schema', 'SELECT 1 FROM auth.users'],
    ['read migration records', 'SELECT 1 FROM platform.schema_migrations'],
    ['run the RLS template', "SELECT platform.apply_tenant_rls('app.zz_iso_parent')"],
    ['create a table', 'CREATE TABLE app.zz_sneaky (id int)'],
    ['create a temp table', 'CREATE TEMP TABLE zz_sneaky (id int)'],
    ['switch RLS off', 'ALTER TABLE app.zz_iso_parent DISABLE ROW LEVEL SECURITY'],
    ['add a policy', 'CREATE POLICY p ON app.zz_iso_parent USING (true)'],
    ['create a tenant', "INSERT INTO app.tenants (slug, name) VALUES ('zz', 'zz')"],
  ])('cannot %s', async (_what, statement) => {
    const code = await failsWith(rawApp.query(statement));
    expect(code).toBe('42501'); // insufficient_privilege
  });

  it('cannot switch off row security for its session', async () => {
    await rawApp.query('SET row_security = off');
    const code = await failsWith(rawApp.query('SELECT count(*) FROM app.zz_iso_parent'));
    await rawApp.query('RESET row_security');
    expect(code).toBe('42501');
  });
});

describe('withTenant guards (SEC-C-09, SEC-C-12)', () => {
  it.each([
    [
      'set_config to another lab',
      (other: string) => sql`SELECT set_config('app.tenant_id', ${other}, true)`,
    ],
    [
      'SET LOCAL to another lab',
      (other: string) => sql.raw(`SET LOCAL app.tenant_id = '${other}'`),
    ],
  ])('fails and returns nothing when the callback switches lab: %s', async (_how, switchTo) => {
    let leaked: unknown[] | undefined;
    const outcome = await failsWith(
      db.withTenant(ctx(A), async (tx) => {
        await tx.execute(switchTo(B));
        const r = await rows<{ id: string }>(tx, sql`SELECT id FROM app.zz_iso_parent`);
        leaked = r;
        return r;
      }),
    );
    expect(outcome).toBe('TenantContextError');
    // The callback did read B's row, but withTenant threw instead of returning it.
    expect(leaked?.length).toBe(1);
  });

  it('rolls back writes made after a context switch', async () => {
    await failsWith(
      db.withTenant(ctx(A), async (tx) => {
        await tx.execute(sql`SELECT set_config('app.tenant_id', ${B}, true)`);
        await tx.execute(
          sql`INSERT INTO app.zz_iso_parent (tenant_id, label) VALUES (${B}, 'switched')`,
        );
      }),
    );
    const found = await db.withTenant(ctx(B), (tx) =>
      rows(tx, sql`SELECT id FROM app.zz_iso_parent WHERE label = 'switched'`),
    );
    expect(found).toEqual([]);
  });

  it('fails when the callback changes the user id', async () => {
    const outcome = await failsWith(
      db.withTenant(ctx(A), (tx) =>
        tx.execute(sql`SELECT set_config('app.user_id', ${randomUUID()}, true)`),
      ),
    );
    expect(outcome).toBe('TenantContextError');
  });

  it('turns a nested transaction into a savepoint, keeping the lab context', async () => {
    const seen = await db.withTenant(ctx(A), async (tx) => {
      await tx.transaction(async (inner) => {
        await inner.execute(
          sql`INSERT INTO app.zz_iso_parent (tenant_id, label) VALUES (${A}, 'nested')`,
        );
      });
      return rows<{ t: string }>(tx, sql`SELECT app.current_tenant_id()::text AS t`);
    });
    expect(seen[0]?.t).toBe(A);
  });

  it('rolls back only the nested part when it fails', async () => {
    const labels = await db.withTenant(ctx(A), async (tx) => {
      await tx.execute(
        sql`INSERT INTO app.zz_iso_parent (tenant_id, label) VALUES (${A}, 'outer-kept')`,
      );
      await failsWith(
        tx.transaction(async (inner) => {
          await inner.execute(
            sql`INSERT INTO app.zz_iso_parent (tenant_id, label) VALUES (${A}, 'inner-gone')`,
          );
          throw new Error('inner failure');
        }),
      );
      return rows<{ label: string }>(
        tx,
        sql`SELECT label FROM app.zz_iso_parent WHERE label IN ('outer-kept', 'inner-gone')`,
      );
    });
    expect(labels.map((l) => l.label)).toEqual(['outer-kept']);
  });
});
