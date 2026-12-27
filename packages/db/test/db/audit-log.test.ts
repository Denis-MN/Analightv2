// Audit log and hash chain (P0-05, REQ-CMP-01, CTL-70, ADR-013, SEC-B-15).
// Security's checklist from the P0-04 review: the trigger fires on tenant
// tables and keeps changed columns only, with tenant, actor and request id;
// the app role is INSERT only; the stamp can't be spoofed; a broken chain is
// detected; partitions refuse direct access; concurrent writers get a
// contiguous chain; sealing happens at commit; a rollback leaves nothing.
// All data is synthetic (D-45, D-73).
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordOnce } from '../../src/audit/store.js';
import {
  createDatabase,
  type Database,
  type TenantContext,
  type TenantDb,
} from '../../src/tenant/with-tenant.js';
import {
  appUrl,
  connect,
  createTenant,
  goodTenantTable,
  inRollback,
  ownerUrl,
  pgCode,
} from './helpers.js';

interface EventRow {
  id: string;
  tenant_id: string;
  seq: string | null;
  actor_type: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  changes: Record<string, [unknown, unknown]> | null;
  request_id: string | null;
  prev_hash: string | null;
  hash: string | null;
}

let owner: pg.Client;
let db: Database;
const run = randomUUID().slice(0, 8);

const ctx = (tenantId: string, requestId = `audit-${run}`): TenantContext => ({
  tenantId,
  userId: randomUUID(),
  requestId,
});

async function newLab(): Promise<string> {
  const id = randomUUID();
  await createTenant(owner, id, `aud-${id.slice(0, 8)}`);
  return id;
}

async function rows<T>(tx: TenantDb, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}

/** A lab's events in chain order, read as the app role. */
async function events(lab: string): Promise<EventRow[]> {
  return db.withTenant(ctx(lab), (tx) =>
    rows<EventRow>(
      tx,
      sql`SELECT id::text, tenant_id::text, seq::text, actor_type::text, actor_user_id::text,
                 action, entity_type, entity_id::text, changes, request_id, prev_hash, hash
            FROM audit.audit_events e ORDER BY e.seq`,
    ),
  );
}

/** Runs fn on the owner connection with a lab's context, then rolls back. */
async function ownerInLab<T>(lab: string, fn: () => Promise<T>): Promise<T> {
  return inRollback(owner, async () => {
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [lab]);
    return fn();
  });
}

async function verify(lab: string): Promise<string[]> {
  const r = await owner.query<{ problem: string }>(
    'SELECT problem FROM audit.verify_chain($1) ORDER BY at_seq NULLS FIRST',
    [lab],
  );
  return r.rows.map((x) => x.problem);
}

async function verifyCommitted(lab: string): Promise<string[]> {
  return ownerInLab(lab, () => verify(lab));
}

async function failsWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return pgCode(error) ?? (error instanceof Error ? error.name : 'unknown');
  }
  return 'no error';
}

const insertEvent = (lab: string): ReturnType<typeof sql> =>
  sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type)
      VALUES (${lab}, 'export.report', 'report')`;

beforeAll(async () => {
  owner = await connect(ownerUrl());
  await owner.query(`
    DROP TABLE IF EXISTS app.zz_audit_items;
    ${goodTenantTable('zz_audit_items')}
    ALTER TABLE app.zz_audit_items ADD COLUMN qty integer NOT NULL DEFAULT 1;`);
  db = createDatabase({ connectionString: appUrl(), max: 6, applicationName: 'labflow-audit' });
});

afterAll(async () => {
  await owner.query('DROP TABLE IF EXISTS app.zz_audit_items');
  await db.close();
  await owner.end();
});

describe('row change trigger', () => {
  it('records the lab creation as the first sealed event', async () => {
    const lab = await newLab();
    const [first, ...rest] = await events(lab);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      tenant_id: lab,
      seq: '1',
      action: 'insert',
      entity_type: 'tenants',
      entity_id: lab,
      prev_hash: '0'.repeat(64),
    });
    expect(first?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyCommitted(lab)).toEqual([]);
  });

  it('records insert and update with tenant, actor and request id, changed columns only', async () => {
    const lab = await newLab();
    const c = ctx(lab, `req-${run}-items`);
    const itemId = await db.withTenant(c, async (tx) => {
      const [row] = await rows<{ id: string }>(
        tx,
        sql`INSERT INTO app.zz_audit_items (tenant_id, label) VALUES (${lab}, 'first') RETURNING id`,
      );
      await tx.execute(sql`UPDATE app.zz_audit_items SET qty = 2 WHERE id = ${row?.id}`);
      // Changes nothing, so writes no event.
      await tx.execute(sql`UPDATE app.zz_audit_items SET qty = 2 WHERE id = ${row?.id}`);
      return row?.id;
    });

    const mine = (await events(lab)).filter((e) => e.entity_type === 'zz_audit_items');
    expect(mine.map((e) => e.action)).toEqual(['insert', 'update']);
    for (const e of mine) {
      expect(e).toMatchObject({
        tenant_id: lab,
        entity_id: itemId,
        actor_type: 'user',
        actor_user_id: c.userId,
        request_id: c.requestId,
      });
    }
    expect(mine[0]?.changes).toMatchObject({
      id: [null, itemId],
      tenant_id: [null, lab],
      label: [null, 'first'],
      qty: [null, 1],
    });
    expect(mine[1]?.changes).toEqual({ qty: [1, 2] });
    expect(await verifyCommitted(lab)).toEqual([]);
  });

  it('records a delete with the old values', async () => {
    const lab = await newLab();
    const itemId = await db.withTenant(ctx(lab), async (tx) => {
      const [row] = await rows<{ id: string }>(
        tx,
        sql`INSERT INTO app.zz_audit_items (tenant_id, label) VALUES (${lab}, 'gone') RETURNING id`,
      );
      return row?.id;
    });
    // The app role has no DELETE here (soft lifecycle), so the owner deletes.
    await owner.query('BEGIN');
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [lab]);
    await owner.query('DELETE FROM app.zz_audit_items WHERE id = $1', [itemId]);
    await owner.query('COMMIT');

    const last = (await events(lab)).at(-1);
    expect(last).toMatchObject({ action: 'delete', entity_id: itemId, actor_type: 'system' });
    expect(last?.changes).toMatchObject({ label: ['gone', null], tenant_id: [lab, null] });
  });

  it('records a change to the lab row itself under that lab', async () => {
    const lab = await newLab();
    await owner.query('BEGIN');
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [lab]);
    await owner.query("UPDATE app.tenants SET name = 'Synthetic renamed' WHERE id = $1", [lab]);
    await owner.query('COMMIT');
    const last = (await events(lab)).at(-1);
    expect(last).toMatchObject({ action: 'update', entity_type: 'tenants', entity_id: lab });
    expect(Object.keys(last?.changes ?? {})).toEqual(['name']);
  });
});

describe('the app role is INSERT only', () => {
  it('can write an event for its own lab', async () => {
    const lab = await newLab();
    await db.withTenant(ctx(lab), (tx) => tx.execute(insertEvent(lab)));
    expect((await events(lab)).map((e) => e.action)).toEqual(['insert', 'export.report']);
  });

  it.each([
    [
      'UPDATE',
      (lab: string) => sql`UPDATE audit.audit_events SET action = 'x' WHERE tenant_id = ${lab}`,
    ],
    ['DELETE', (lab: string) => sql`DELETE FROM audit.audit_events WHERE tenant_id = ${lab}`],
    ['TRUNCATE', () => sql`TRUNCATE audit.audit_events`],
    ['read chain heads', () => sql`SELECT * FROM audit.chain_heads`],
    [
      'write chain heads',
      (lab: string) => sql`UPDATE audit.chain_heads SET seq = 0 WHERE tenant_id = ${lab}`,
    ],
  ])('is refused %s', async (_label, query) => {
    const lab = await newLab();
    expect(await failsWith(db.withTenant(ctx(lab), (tx) => tx.execute(query(lab))))).toBe('42501');
  });

  it('is refused an event for another lab', async () => {
    const [mine, other] = [await newLab(), await newLab()];
    expect(await failsWith(db.withTenant(ctx(mine), (tx) => tx.execute(insertEvent(other))))).toBe(
      '42501',
    );
  });

  it('is refused reading a partition directly', async () => {
    const lab = await newLab();
    const part = `audit_events_${new Date().toISOString().slice(0, 7).replace('-', '_')}`;
    expect(
      await failsWith(
        db.withTenant(ctx(lab), (tx) =>
          tx.execute(sql`SELECT count(*) FROM ${sql.identifier('audit')}.${sql.identifier(part)}`),
        ),
      ),
    ).toBe('42501');
  });
});

describe('events are append only for the owner too', () => {
  it.each([
    ['UPDATE', "UPDATE audit.audit_events SET action = 'x'"],
    ['DELETE', 'DELETE FROM audit.audit_events'],
    ['TRUNCATE', 'TRUNCATE audit.audit_events'],
    ['re-seal', "UPDATE audit.audit_events SET hash = repeat('f', 64)"],
    ['move a chain head back', 'UPDATE audit.chain_heads SET seq = 0'],
    ['delete a chain head', 'DELETE FROM audit.chain_heads'],
  ])('refuses %s', async (_label, statement) => {
    const lab = await newLab();
    const code = await failsWith(ownerInLab(lab, () => owner.query(statement)));
    expect(code).toBe('42501');
  });

  it('refuses TRUNCATE on a partition', async () => {
    const part = `audit_events_${new Date().toISOString().slice(0, 7).replace('-', '_')}`;
    expect(await failsWith(inRollback(owner, () => owner.query(`TRUNCATE audit.${part}`)))).toBe(
      '42501',
    );
  });
});

describe('the stamp', () => {
  it('ignores a caller who sets actor, seq or hash', async () => {
    const lab = await newLab();
    const c = ctx(lab, `req-${run}-stamp`);
    await db.withTenant(c, (tx) =>
      tx.execute(
        sql`INSERT INTO audit.audit_events
              (tenant_id, action, entity_type, actor_type, actor_user_id, request_id, seq, prev_hash, hash)
            VALUES (${lab}, 'export.report', 'report', 'platform_admin', ${randomUUID()},
                    'spoofed', 999, ${'a'.repeat(64)}, ${'b'.repeat(64)})`,
      ),
    );
    const last = (await events(lab)).at(-1);
    expect(last).toMatchObject({
      seq: '2',
      actor_type: 'user',
      actor_user_id: c.userId,
      request_id: c.requestId,
    });
    expect(last?.hash).not.toBe('b'.repeat(64));
    expect(await verifyCommitted(lab)).toEqual([]);
  });

  it('refuses an event dated in the past', async () => {
    const lab = await newLab();
    const code = await failsWith(
      db.withTenant(ctx(lab), (tx) =>
        tx.execute(
          sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type, occurred_at)
              VALUES (${lab}, 'export.report', 'report', now() - interval '1 hour')`,
        ),
      ),
    );
    expect(code).toBe('23514');
  });
});

describe('who may write which event (SEC-C-20)', () => {
  const direct = (lab: string, action: string, changes: unknown = null) =>
    db.withTenant(ctx(lab), (tx) =>
      tx.execute(
        sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type, changes)
            VALUES (${lab}, ${action}, 'report', ${changes === null ? null : JSON.stringify(changes)}::jsonb)`,
      ),
    );

  it.each(['insert', 'update', 'delete'])(
    'refuses a %s event written directly by the app',
    async (action) => {
      const lab = await newLab();
      expect(await failsWith(direct(lab, action))).toBe('42501');
    },
  );

  it.each(['report.export', 'isolation.probe', 'platform.suspend', 'read', 'readx.report'])(
    'refuses the app action %s outside read.*, export.* and auth.*',
    async (action) => {
      const lab = await newLab();
      expect(await failsWith(direct(lab, action))).toBe('42501');
    },
  );

  it.each(['read.patient', 'export.report', 'auth.login'])('accepts %s', async (action) => {
    const lab = await newLab();
    await direct(lab, action);
    expect((await events(lab)).at(-1)?.action).toBe(action);
  });

  it('records something once for each person, lab and stretch of time', async () => {
    const [lab, other] = [await newLab(), await newLab()];
    const me = ctx(lab);
    const once = (who: TenantContext, hours = 1) =>
      db.withTenant(who, (tx) =>
        recordOnce(tx, { action: 'read.synthetic', labId: who.tenantId, hours }),
      );
    // Two at once: only one is the first.
    expect((await Promise.all([once(me), once(me)])).sort()).toEqual([false, true]);
    expect(await once(me)).toBe(false);
    expect(await once(ctx(lab))).toBe(true);
    expect(await once({ ...me, tenantId: other })).toBe(true);
    // Older than the time asked about: it counts as new again.
    expect(await once(me, 0)).toBe(true);
    expect((await events(lab)).filter((e) => e.action === 'read.synthetic')).toHaveLength(3);
  });

  it('also holds the owner to the namespaces', async () => {
    const lab = await newLab();
    const code = await failsWith(
      ownerInLab(lab, () =>
        owner.query(
          "INSERT INTO audit.audit_events (tenant_id, action, entity_type) VALUES ($1, 'update', 'x')",
          [lab],
        ),
      ),
    );
    expect(code).toBe('42501');
  });

  it('limits changes written directly to 4096 bytes', async () => {
    const lab = await newLab();
    await direct(lab, 'export.report', { note: 'x'.repeat(4000) });
    expect(await failsWith(direct(lab, 'export.report', { note: 'x'.repeat(4100) }))).toBe('23514');
  });

  it('still lets the row trigger write large changes', async () => {
    const lab = await newLab();
    await db.withTenant(ctx(lab), (tx) =>
      tx.execute(
        sql`INSERT INTO app.zz_audit_items (tenant_id, label) VALUES (${lab}, ${'x'.repeat(6000)})`,
      ),
    );
    expect((await events(lab)).at(-1)).toMatchObject({
      action: 'insert',
      entity_type: 'zz_audit_items',
    });
  });

  it('limits user_agent to 512 characters', async () => {
    const lab = await newLab();
    const code = await failsWith(
      db.withTenant(ctx(lab), (tx) =>
        tx.execute(
          sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type, user_agent)
              VALUES (${lab}, 'read.report', 'report', ${'a'.repeat(513)})`,
        ),
      ),
    );
    expect(code).toBe('23514');
  });
});

describe('hash chain', () => {
  it('detects edited content', async () => {
    const lab = await newLab();
    await db.withTenant(ctx(lab), (tx) => tx.execute(insertEvent(lab)));
    const problems = await ownerInLab(lab, async () => {
      await owner.query('ALTER TABLE audit.audit_events DISABLE TRIGGER audit_append_only');
      await owner.query(
        `UPDATE audit.audit_events SET entity_type = 'tampered' WHERE tenant_id = $1 AND seq = 2`,
        [lab],
      );
      return verify(lab);
    });
    expect(problems).toEqual(['content does not match its hash']);
  });

  it('detects a deleted event', async () => {
    const lab = await newLab();
    for (let i = 0; i < 3; i++) await db.withTenant(ctx(lab), (tx) => tx.execute(insertEvent(lab)));
    const problems = await ownerInLab(lab, async () => {
      await owner.query('ALTER TABLE audit.audit_events DISABLE TRIGGER audit_append_only');
      await owner.query('DELETE FROM audit.audit_events WHERE tenant_id = $1 AND seq = 2', [lab]);
      return verify(lab);
    });
    expect(problems).toEqual(['expected seq 2', 'prev_hash does not match the previous event']);
  });

  it('detects the last event being removed (chain head mismatch)', async () => {
    const lab = await newLab();
    await db.withTenant(ctx(lab), (tx) => tx.execute(insertEvent(lab)));
    const problems = await ownerInLab(lab, async () => {
      await owner.query('ALTER TABLE audit.audit_events DISABLE TRIGGER audit_append_only');
      await owner.query('DELETE FROM audit.audit_events WHERE tenant_id = $1 AND seq = 2', [lab]);
      return verify(lab);
    });
    expect(problems).toEqual(['chain head does not match the last event']);
  });

  it('keeps each lab on its own chain', async () => {
    const [a, b] = [await newLab(), await newLab()];
    await db.withTenant(ctx(a), (tx) => tx.execute(insertEvent(a)));
    expect((await events(a)).map((e) => e.seq)).toEqual(['1', '2']);
    expect((await events(b)).map((e) => e.seq)).toEqual(['1']);
  });

  it('gives concurrent writers in one lab a contiguous chain', async () => {
    const lab = await newLab();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        db.withTenant(ctx(lab, `req-${run}-c${String(i)}`), async (tx) => {
          await tx.execute(insertEvent(lab));
          await tx.execute(insertEvent(lab));
        }),
      ),
    );
    const seqs = (await events(lab)).map((e) => Number(e.seq));
    expect(seqs).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(await verifyCommitted(lab)).toEqual([]);
  });
});

describe('sealing at commit', () => {
  it('leaves events unsealed inside the transaction and seals them at commit', async () => {
    const lab = await newLab();
    const inside = await db.withTenant(ctx(lab), async (tx) => {
      await tx.execute(insertEvent(lab));
      return rows<{ seq: string | null; hash: string | null }>(
        tx,
        sql`SELECT seq::text, hash FROM audit.audit_events WHERE action = 'export.report'`,
      );
    });
    expect(inside).toEqual([{ seq: null, hash: null }]);
    const after = (await events(lab)).at(-1);
    expect(after?.seq).toBe('2');
    expect(after?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('leaves no event and no chain movement after a rollback', async () => {
    const lab = await newLab();
    const before = await events(lab);
    await expect(
      db.withTenant(ctx(lab), async (tx) => {
        await tx.execute(insertEvent(lab));
        await tx.execute(
          sql`INSERT INTO app.zz_audit_items (tenant_id, label) VALUES (${lab}, 'rolled back')`,
        );
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await events(lab)).toEqual(before);
    expect(await verifyCommitted(lab)).toEqual([]);
  });
});
