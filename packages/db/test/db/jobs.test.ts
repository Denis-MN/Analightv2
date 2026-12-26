// Outbox, pointers, the queue role and withLabJob() against Postgres (P0-10a,
// REQ-TEN-06, REQ-CMP-01, REQ-CMP-04, architecture/23, security/21).
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQueueConnection } from '../../src/client/queue.js';
import { createWorkerDatabase, type WorkerDatabase } from '../../src/tenant/with-lab-job.js';
import { createDatabase, type Database } from '../../src/tenant/with-tenant.js';
import { appUrl, connect, createTenant, jobsUrl, ownerUrl, pgCode } from './helpers.js';

const LAB_A = randomUUID();
const LAB_B = randomUUID();
const DENIED = '42501';

let owner: pg.Client;
let app: pg.Client;
let jobs: pg.Client;
let db: Database;
let worker: WorkerDatabase;

beforeAll(async () => {
  owner = await connect(ownerUrl());
  app = await connect(appUrl());
  jobs = await connect(jobsUrl());
  db = createDatabase({ connectionString: appUrl(), max: 2 });
  worker = createWorkerDatabase({ connectionString: appUrl(), max: 2 });
  await createTenant(owner, LAB_A, `jobs-a-${LAB_A.slice(0, 8)}`);
  await createTenant(owner, LAB_B, `jobs-b-${LAB_B.slice(0, 8)}`);
});
afterAll(async () => {
  await db.close();
  await worker.close();
  await jobs.end();
  await app.end();
  await owner.end();
});

const failure = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (error) {
    return pgCode(error) ?? 'no code';
  }
};

const inLab = (tenantId: string) => ({ tenantId, userId: randomUUID(), requestId: 'jobs-test' });

async function addRow(lab: string, topic = 'email.invitation'): Promise<string> {
  const id = randomUUID();
  await db.withTenant(inLab(lab), (tx) =>
    tx.execute(sql`INSERT INTO app.outbox (id, tenant_id, topic, ref_id, sealed, expires_at)
      VALUES (${id}, ${lab}, ${topic}, ${randomUUID()}, 'synthetic', now() + interval '1 hour')`),
  );
  return id;
}

const pointer = async (id: string): Promise<Record<string, unknown> | undefined> =>
  (
    await owner.query<Record<string, unknown>>('SELECT * FROM jobs.pending WHERE outbox_id = $1', [
      id,
    ])
  ).rows[0];

describe('pointers', () => {
  it('copy only the lab, the outbox id and the topic', async () => {
    const id = await addRow(LAB_A);
    const row = await pointer(id);
    expect(row).toMatchObject({ outbox_id: id, tenant_id: LAB_A, topic: 'email.invitation' });
    expect(Object.keys(row ?? {}).sort()).toEqual([
      'created_at',
      'outbox_id',
      'tenant_id',
      'topic',
    ]);
  });

  it('are not left by a change that rolls back', async () => {
    const id = randomUUID();
    await expect(
      db.withTenant(inLab(LAB_A), async (tx) => {
        await tx.execute(sql`INSERT INTO app.outbox (id, tenant_id, topic, ref_id, expires_at)
          VALUES (${id}, ${LAB_A}, 'email.invitation', ${randomUUID()}, now() + interval '1 hour')`);
        throw new Error('changed my mind');
      }),
    ).rejects.toThrow('changed my mind');
    expect(await pointer(id)).toBeUndefined();
  });

  it('have no lab for an identity email', async () => {
    const id = randomUUID();
    await db.withIdentity('jobs-test', (s) =>
      s.queueEmail({ id, sealed: 'synthetic', ttlSeconds: 60 }),
    );
    expect(await pointer(id)).toMatchObject({ tenant_id: null, topic: 'email.identity' });
  });

  it('stay when the relay fails, and are taken once when it works', async () => {
    const queue = createQueueConnection({ connectionString: jobsUrl(), max: 2 });
    try {
      const id = await addRow(LAB_A);
      await expect(queue.relay(() => Promise.reject(new Error('queue away')))).rejects.toThrow(
        'queue away',
      );
      expect(await pointer(id)).toBeDefined();
      const seen: string[] = [];
      const take = () =>
        queue.relay((pointers) => {
          seen.push(...pointers.map((p) => p.outboxId));
          return Promise.resolve();
        });
      // One call takes the oldest 100, and other test files leave rows behind.
      while ((await take()) > 0);
      expect(seen.filter((x) => x === id)).toHaveLength(1);
      expect(await pointer(id)).toBeUndefined();
    } finally {
      await queue.close();
    }
  });
});

describe('the outbox', () => {
  it('cannot be finished while it still holds the sealed value', async () => {
    const id = await addRow(LAB_A);
    const finish = (erase: boolean) =>
      db.withTenant(inLab(LAB_A), (tx) =>
        tx.execute(sql`UPDATE app.outbox SET processed_at = now(), outcome = 'done',
          sealed = ${erase ? null : 'synthetic'} WHERE id = ${id}`),
      );
    expect(await failure(finish(false))).toBe('23514');
    expect(await failure(finish(true))).toBeUndefined();
  });

  it('does not let the app change what a row asks for, or delete it', async () => {
    const id = await addRow(LAB_A);
    for (const change of [
      sql`UPDATE app.outbox SET topic = 'email.other' WHERE id = ${id}`,
      sql`UPDATE app.outbox SET ref_id = ${randomUUID()} WHERE id = ${id}`,
      sql`UPDATE app.outbox SET expires_at = now() + interval '2 days' WHERE id = ${id}`,
      sql`DELETE FROM app.outbox WHERE id = ${id}`,
    ]) {
      expect(await failure(db.withTenant(inLab(LAB_A), (tx) => tx.execute(change)))).toBe(DENIED);
    }
  });

  it('leaves no copy in the audit log, and neither does the idempotency store (SEC-C-40)', async () => {
    await addRow(LAB_A);
    const rows = await db.withTenant(inLab(LAB_A), async (tx) => {
      await tx.execute(sql`INSERT INTO app.idempotency_keys
        (tenant_id, user_id, key, request_hash, status_code, response)
        VALUES (${LAB_A}, app.current_user_id(), ${'probe'.repeat(4)}, ${'0'.repeat(64)}, 201, '{}')`);
      return tx.execute(sql`SELECT 1 FROM audit.audit_events
        WHERE entity_type IN ('outbox', 'idempotency_keys')`);
    });
    expect(rows.rows).toEqual([]);
  });
});

describe('labflow_app', () => {
  it.each([
    'SELECT * FROM jobs.pending',
    'SELECT * FROM jobs.take_pending()',
    'SELECT * FROM pgboss.job',
    'SELECT * FROM pgboss.queue',
    "INSERT INTO pgboss.job (name) VALUES ('email')",
    'SELECT * FROM identity.email_outbox',
    'SELECT * FROM jobs.identity_email_lock(gen_random_uuid())',
  ])('cannot run: %s', async (query) => {
    expect(await failure(app.query(query))).toBe(DENIED);
  });
});

describe('labflow_jobs', () => {
  it.each([
    'SELECT * FROM app.tenants',
    'SELECT * FROM app.outbox',
    'SELECT * FROM audit.audit_events',
    'SELECT * FROM identity.users',
    'SELECT * FROM identity.email_outbox',
    "SELECT identity.login_lookup('person@example.test')",
    'SELECT * FROM jobs.pending',
    'SELECT * FROM pgboss.bam',
    "INSERT INTO pgboss.bam (name, version, table_name, command) VALUES ('x', 1, 'job', 'SELECT 1')",
    "UPDATE pgboss.queue SET table_name = 'x'",
    "UPDATE pgboss.queue SET retry_limit = 0 WHERE name = 'email'",
    'UPDATE pgboss.version SET version = 1',
    "SELECT pgboss.create_queue('x', '{}')",
    "SELECT pgboss.delete_queue('email')",
    "SELECT pgboss.job_table_run('SELECT 1')",
    'CREATE TABLE pgboss.x (id int)',
    'CREATE TABLE jobs.x (id int)',
    'SET ROLE labflow_owner',
  ])('cannot run: %s', async (query) => {
    expect(await failure(jobs.query(query))).toBe(DENIED);
  });
});

describe('withLabJob()', () => {
  it('sees one lab, sets no user, and names the job', async () => {
    const mine = await addRow(LAB_A);
    const theirs = await addRow(LAB_B);
    const jobId = randomUUID();
    const seen = await worker.withLabJob({ tenantId: LAB_A, jobId }, (tx) =>
      tx.execute<{ id: string; u: string | null }>(
        sql`SELECT id, app.current_user_id() AS u FROM app.outbox WHERE id IN (${mine}, ${theirs})`,
      ),
    );
    expect(seen.rows).toEqual([{ id: mine, u: null }]);
  });

  it('records a change as system, with the job id (security/21 Q6)', async () => {
    const jobId = randomUUID();
    const events = await worker.withLabJob({ tenantId: LAB_A, jobId }, async (tx) => {
      await tx.execute(sql`INSERT INTO app.files
        (tenant_id, kind, storage_key, mime_type, size_bytes, sha256) VALUES
        (${LAB_A}, 'logo', ${`tenants/${LAB_A}/logo/2026/12/${randomUUID()}.png`}, 'image/png', 1, ${'0'.repeat(64)})`);
      return tx.execute(sql`SELECT actor_type, actor_user_id, request_id FROM audit.audit_events
        WHERE request_id = ${`job:${jobId}`}`);
    });
    expect(events.rows).toEqual([
      { actor_type: 'system', actor_user_id: null, request_id: `job:${jobId}` },
    ]);
  });

  it.each([
    ['no lab', { tenantId: '', jobId: randomUUID() }],
    ['a malformed lab', { tenantId: 'lab-1', jobId: randomUUID() }],
    ['no job id', { tenantId: LAB_A, jobId: '' }],
  ])('refuses %s before touching the database', async (_name, job) => {
    let ran = false;
    await expect(
      worker.withLabJob(job, () => {
        ran = true;
        return Promise.resolve();
      }),
    ).rejects.toThrow('must be a UUID');
    expect(ran).toBe(false);
  });

  it('rolls back when the job changes its own context (SEC-C-09)', async () => {
    const changes = [
      sql`SELECT set_config('app.tenant_id', ${LAB_B}, true)`,
      sql`SELECT set_config('app.user_id', ${randomUUID()}, true)`,
      sql`SELECT set_config('app.request_id', 'job:other', true)`,
    ];
    for (const change of changes) {
      await expect(
        worker.withLabJob({ tenantId: LAB_A, jobId: randomUUID() }, (tx) => tx.execute(change)),
      ).rejects.toThrow('Tenant context changed');
    }
  });
});
