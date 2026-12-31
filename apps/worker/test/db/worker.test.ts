// The whole path against Postgres (P0-10a, REQ-TEN-06, REQ-CMP-04,
// architecture/23 section 11): outbox, relay, pg-boss, one lab's context, send,
// erase. Real pg-boss, real roles, a fake sender. All data is synthetic.
import { randomBytes, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDatabase,
  createEmailSealer,
  IDENTITY_TOPIC,
  queueInvitationEmail,
  tenancy,
  type Database,
} from '@labflow/db';
import {
  createQueueConnection,
  createUpkeep,
  type Email,
  type QueueConnection,
} from '@labflow/db/worker';
import { runAnchor, type AnchorStore } from '../../src/anchor.js';
import type { EmailSender } from '../../src/email.js';
import { createLogger } from '../../src/log.js';
import { QUEUE_OPTIONS, startWorker, type RunningWorker } from '../../src/worker.js';

const SECRET = 'worker-test-auth-secret-not-for-real';
const sealer = createEmailSealer(SECRET);

function testUrl(
  key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL' | 'JOBS_DATABASE_TEST_URL',
): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

let api: Database;
let ownerDb: Database;
let queue: QueueConnection;
let running: RunningWorker | null = null;
let lines: string[] = [];

type Row = Record<string, unknown>;

/** Setup and checks as the schema owner, inside one lab. */
async function asOwner(lab: string, query: SQL): Promise<Row[]> {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-setup' };
  return ((await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] }).rows;
}

class FakeSender implements EmailSender {
  readonly sent: Email[] = [];
  /** Set to make every send fail with this. */
  failure: Error | null = null;
  hold: Promise<unknown> | null = null;
  active = 0;
  most = 0;
  async send(email: Email): Promise<void> {
    this.active++;
    this.most = Math.max(this.most, this.active);
    try {
      if (this.hold) await this.hold;
      if (this.failure) throw this.failure;
      this.sent.push(email);
    } finally {
      this.active--;
    }
  }
}

let sender: FakeSender;

async function start(): Promise<void> {
  running = await startWorker({
    databaseUrl: testUrl('DATABASE_TEST_URL'),
    jobsDatabaseUrl: testUrl('JOBS_DATABASE_TEST_URL'),
    outboxSecret: SECRET,
    anchorStorage: null,
    sweepStorage: null,
    eraseStorage: null,
    reports: null,
    sender,
    log: createLogger((line) => lines.push(line)),
    pollSeconds: 0.5,
  });
}

async function newLab(): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Synthetic Lab', 'active')`,
  );
  return id;
}

/** What the API does: an invitation and its email in one transaction. */
async function invite(lab: string, to = `invitee-${randomUUID().slice(0, 8)}@example.test`) {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-invite' };
  const invitation = await api.withTenant(ctx, async (tx) => {
    const created = await tenancy.createInvitation(tx, {
      email: to,
      roles: ['auditor'],
      tokenHash: randomBytes(32).toString('hex'),
      ttlSeconds: 3600,
      details: { labName: 'Synthetic Lab', inviterName: 'Test User 1', roles: ['auditor'] },
    });
    await queueInvitationEmail(tx, sealer, {
      invitationId: created.id,
      ttlSeconds: 3600,
      email: {
        kind: 'invitation',
        to,
        link: 'https://app.example.test/invite#t=synthetic-token',
        labName: 'Synthetic Lab',
        inviterName: 'Test User 1',
        roles: ['auditor'],
      },
    });
    return created;
  });
  const [row] = await asOwner(lab, sql`SELECT id FROM app.outbox WHERE ref_id = ${invitation.id}`);
  return { to, invitationId: invitation.id, outboxId: String(row?.['id']), ctx };
}

const outbox = async (lab: string, id: string): Promise<Row | undefined> =>
  (
    await asOwner(lab, sql`SELECT sealed, outcome, processed_at FROM app.outbox WHERE id = ${id}`)
  )[0];

const jobsFor = (id: string): Promise<Row[]> =>
  asOwner(
    randomUUID(),
    sql`SELECT name, state::text AS state, data, output, retry_count FROM pgboss.job
         WHERE id = ${id} OR data ->> 'outboxId' = ${id} ORDER BY created_on, name DESC`,
  );

function gate(): { promise: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

async function until(check: () => Promise<boolean> | boolean): Promise<void> {
  const end = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('waited 15 seconds');
    await new Promise((r) => setTimeout(r, 50));
  }
}
const finished = (id: string, state: string) =>
  until(async () => (await jobsFor(id)).some((j) => j['name'] === 'email' && j['state'] === state));

beforeAll(() => {
  api = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  queue = createQueueConnection({ connectionString: testUrl('JOBS_DATABASE_TEST_URL'), max: 2 });
});
beforeEach(async () => {
  // Other test files leave rows sealed with another key. They aren't under test.
  await asOwner(randomUUID(), sql`DELETE FROM jobs.pending`);
  await asOwner(randomUUID(), sql`DELETE FROM pgboss.job`);
  lines = [];
  sender = new FakeSender();
});
afterEach(async () => {
  await running?.stop();
  running = null;
});
afterAll(async () => {
  await queue.close();
  await api.close();
  await ownerDb.close();
});

describe('an invitation email', () => {
  it('is sent once, then erased, and is readable nowhere', async () => {
    const lab = await newLab();
    const mail = await invite(lab);
    const before = await outbox(lab, mail.outboxId);
    expect(before?.['sealed']).toEqual(expect.any(String));

    await start();
    await finished(mail.outboxId, 'completed');
    expect(sender.sent).toEqual([
      expect.objectContaining({ kind: 'invitation', to: mail.to, labName: 'Synthetic Lab' }),
    ]);
    expect(await outbox(lab, mail.outboxId)).toMatchObject({ sealed: null, outcome: 'done' });

    // The queue holds ids and a topic. The job id is the outbox id.
    const jobs = await jobsFor(mail.outboxId);
    expect(jobs.map((j) => j['data'])).toEqual([
      { topic: 'email.invitation', tenantId: lab, outboxId: mail.outboxId },
    ]);
    const everywhere = JSON.stringify([before, jobs, lines]);
    expect(everywhere).not.toContain('example.test');
    expect(everywhere).not.toContain('synthetic-token');
    expect(lines.join('')).toContain(mail.outboxId);
  });

  it('is not sent for a revoked invitation', async () => {
    const lab = await newLab();
    const mail = await invite(lab);
    await api.withTenant(mail.ctx, (tx) => tenancy.revokeInvitation(tx, mail.invitationId));
    await start();
    await finished(mail.outboxId, 'completed');
    expect(sender.sent).toEqual([]);
    expect(await outbox(lab, mail.outboxId)).toMatchObject({ sealed: null, outcome: 'cancelled' });
  });

  it('is not sent once its link has expired', async () => {
    const lab = await newLab();
    const mail = await invite(lab);
    await asOwner(
      lab,
      sql`UPDATE app.outbox SET created_at = now() - interval '2 hours',
            expires_at = now() - interval '1 hour' WHERE id = ${mail.outboxId}`,
    );
    await start();
    await finished(mail.outboxId, 'completed');
    expect(sender.sent).toEqual([]);
    expect(await outbox(lab, mail.outboxId)).toMatchObject({ sealed: null, outcome: 'expired' });
  });
});

describe('an identity email', () => {
  const CHANGED = {
    kind: 'password_changed',
    to: 'p@example.test',
    at: '2026-12-25T07:42:00.000Z',
  } as const;
  const add = async (): Promise<string> => {
    const id = randomUUID();
    await api.withIdentity('test-identity', (s) =>
      s.queueEmail({
        id,
        sealed: sealer.seal(id, IDENTITY_TOPIC, CHANGED),
        ttlSeconds: 60,
      }),
    );
    return id;
  };
  const row = async (id: string) =>
    (
      await asOwner(
        randomUUID(),
        sql`SELECT sealed, outcome FROM identity.email_outbox WHERE id = ${id}`,
      )
    )[0];

  it('is sent without a lab, then erased', async () => {
    const id = await add();
    await start();
    await finished(id, 'completed');
    expect(sender.sent).toEqual([CHANGED]);
    expect(await row(id)).toEqual({ sealed: null, outcome: 'done' });
    expect((await jobsFor(id))[0]?.['data']).toEqual({ topic: 'email.identity', outboxId: id });
  });

  it('that was sealed for another row is refused and erased', async () => {
    const id = randomUUID();
    await api.withIdentity('test-identity', (s) =>
      s.queueEmail({
        id,
        sealed: sealer.seal(randomUUID(), IDENTITY_TOPIC, CHANGED),
        ttlSeconds: 60,
      }),
    );
    await start();
    await finished(id, 'failed');
    expect(sender.sent).toEqual([]);
    expect(await row(id)).toEqual({ sealed: null, outcome: 'gave_up' });
  });
});

describe('no lab, no job (REQ-TEN-06)', () => {
  /** Adds a job straight to the queue, as a bug or a compromised worker could. */
  async function force(data: object): Promise<string> {
    const boss = new PgBoss({ ...QUEUE_OPTIONS, db: queue });
    boss.on('error', () => undefined);
    const id = await boss.send('email', data);
    if (!id) throw new Error('job not added');
    return id;
  }

  it.each<[string, (labB: string, outboxId: string) => object, string]>([
    ['no lab', (_b, outboxId) => ({ topic: 'email.invitation', outboxId }), 'BAD_PAYLOAD'],
    [
      'a malformed lab',
      (_b, outboxId) => ({ topic: 'email.invitation', tenantId: 'lab-1', outboxId }),
      'BAD_PAYLOAD',
    ],
    [
      "another lab's outbox row",
      (tenantId, outboxId) => ({ topic: 'email.invitation', tenantId, outboxId }),
      'OUTBOX_NOT_FOUND',
    ],
    [
      'a lab row passed off as a platform job',
      (_b, outboxId) => ({ topic: 'email.identity', outboxId }),
      'OUTBOX_NOT_FOUND',
    ],
  ])('a job with %s is refused, logged and not retried', async (_name, make, code) => {
    const labA = await newLab();
    const labB = await newLab();
    const mail = await invite(labA);
    // Keep the real job out of the way, so only the forged one runs.
    await asOwner(labA, sql`DELETE FROM jobs.pending`);
    const id = await force(make(labB, mail.outboxId));
    await start();
    await until(async () => {
      const [j] = await asOwner(
        labA,
        sql`SELECT state::text AS state FROM pgboss.job WHERE id = ${id} AND name = 'email'`,
      );
      return j?.['state'] === 'failed';
    });
    const [job] = await asOwner(
      labA,
      sql`SELECT retry_count, output FROM pgboss.job WHERE id = ${id} AND name = 'email'`,
    );
    expect(job).toEqual({ retry_count: 0, output: { code } });
    expect(sender.sent).toEqual([]);
    // The real row is untouched, and a copy waits in the dead queue.
    expect(await outbox(labA, mail.outboxId)).toMatchObject({ outcome: null });
    expect((await jobsFor(mail.outboxId)).some((j) => j['name'] === 'dead')).toBe(true);
    expect(lines.join('')).toContain(code);
  });
});

describe('failures', () => {
  it('keeps the row for a retry, and stores no message', async () => {
    const lab = await newLab();
    const mail = await invite(lab);
    sender.failure = new Error(`550 no such user ${mail.to}`);
    await start();
    await finished(mail.outboxId, 'retry');
    expect(await outbox(lab, mail.outboxId)).toMatchObject({ outcome: null });
    expect((await outbox(lab, mail.outboxId))?.['sealed']).toEqual(expect.any(String));
    const text = JSON.stringify([await jobsFor(mail.outboxId), lines]);
    expect(text).toContain('JOB_FAILED');
    // Words of the server's answer. A bare number can turn up in a random id.
    expect(text).not.toContain('550 no');
    expect(text).not.toContain('such user');
    expect(text).not.toContain('example.test');
  });

  it('gives up after the last retry: dead queue, and the details erased', async () => {
    const lab = await newLab();
    const mail = await invite(lab);
    sender.failure = new Error('mail server away');
    await start();
    await finished(mail.outboxId, 'retry');
    await asOwner(
      lab,
      sql`UPDATE pgboss.job SET retry_count = 7, start_after = now() WHERE id = ${mail.outboxId}`,
    );
    await finished(mail.outboxId, 'failed');
    expect(await outbox(lab, mail.outboxId)).toMatchObject({ sealed: null, outcome: 'gave_up' });
    expect((await jobsFor(mail.outboxId)).map((j) => j['name']).sort()).toEqual(['dead', 'email']);
  });

  it('a worker that dies mid job leaves it to run again, and a rerun changes nothing', async () => {
    const lab = await newLab();
    const mail = await invite(lab);
    await start();
    await finished(mail.outboxId, 'completed');
    // As if the worker died after its COMMIT and before telling pg-boss.
    await asOwner(
      lab,
      sql`UPDATE pgboss.job SET state = 'retry', start_after = now(), completed_on = NULL
           WHERE id = ${mail.outboxId}`,
    );
    await finished(mail.outboxId, 'completed');
    expect(sender.sent).toHaveLength(1);
    expect(lines.join('')).toContain('ALREADY_DONE');
  });

  it('a worker that dies before COMMIT loses nothing: the job runs once more', async () => {
    const lab = await newLab();
    const mail = await invite(lab);
    // As if a first worker took the job, then vanished past its time limit.
    await queue.relay(async (pointers, tx) => {
      const boss = new PgBoss({ ...QUEUE_OPTIONS, db: queue });
      for (const p of pointers) {
        await boss.send(
          'email',
          { topic: p.topic, tenantId: p.tenantId, outboxId: p.outboxId },
          { id: p.outboxId, db: tx },
        );
      }
    });
    await asOwner(
      lab,
      sql`UPDATE pgboss.job SET state = 'active', started_on = now() - interval '2 minutes'
           WHERE id = ${mail.outboxId}`,
    );
    const boss = new PgBoss({ ...QUEUE_OPTIONS, db: queue });
    boss.on('error', () => undefined);
    // pg-boss looks once a minute. An earlier test may have just used that up.
    const due = sql`UPDATE pgboss.queue SET monitor_claim_on = NULL, monitor_on = NULL`;
    await asOwner(lab, due);
    await boss.supervise('email');
    expect((await jobsFor(mail.outboxId))[0]?.['state']).toBe('retry');
    await asOwner(lab, sql`UPDATE pgboss.job SET start_after = now() WHERE id = ${mail.outboxId}`);
    await start();
    await finished(mail.outboxId, 'completed');
    expect(sender.sent).toHaveLength(1);
  });
});

describe('running', () => {
  it('gives one lab at most 2 of the 5 workers', async () => {
    const lab = await newLab();
    const release = gate();
    sender.hold = release.promise;
    const mails = [];
    for (let i = 0; i < 5; i++) mails.push(await invite(lab));
    await start();
    await until(() => sender.active === 2);
    await new Promise((r) => setTimeout(r, 1500));
    expect(sender.most).toBe(2);
    release.open();
    for (const m of mails) await finished(m.outboxId, 'completed');
    expect(sender.most).toBe(2);
    expect(sender.sent).toHaveLength(5);
  });

  it('finishes the job in hand before it stops', async () => {
    const lab = await newLab();
    const release = gate();
    sender.hold = release.promise;
    const mail = await invite(lab);
    await start();
    await until(() => sender.active === 1);
    const stopping = running?.stop();
    running = null;
    await new Promise((r) => setTimeout(r, 300));
    release.open();
    await stopping;
    expect(await outbox(lab, mail.outboxId)).toMatchObject({ outcome: 'done' });
    expect((await jobsFor(mail.outboxId))[0]?.['state']).toBe('completed');
    expect(lines.at(-1)).toContain('worker.stopped');
  });

  it('raises no queue error, so labflow_jobs has every right it needs', async () => {
    const boss = new PgBoss({ ...QUEUE_OPTIONS, db: queue });
    const errors: unknown[] = [];
    boss.on('error', (e) => errors.push(e));
    const due = sql`UPDATE pgboss.queue
      SET monitor_claim_on = NULL, monitor_on = NULL, maintain_on = NULL`;
    await asOwner(randomUUID(), due);
    await boss.supervise();
    await start();
    await new Promise((r) => setTimeout(r, 1000));
    expect(errors).toEqual([]);
    expect(lines.join('')).not.toContain('queue.error');
  });
});

describe('the pg-boss tables', () => {
  it("match the installed version (pg-boss's own drift check)", async () => {
    // The catalog is open to every role, so this runs as labflow_jobs.
    const boss = new PgBoss({ ...QUEUE_OPTIONS, db: queue });
    const report = await boss.detectSchemaDrift();
    expect(report.ok, JSON.stringify(report)).toBe(true);
  });
});

describe('upkeep (P0-10b)', () => {
  const due = (topic: string) =>
    asOwner(
      randomUUID(),
      sql`UPDATE jobs.upkeep SET next_due = now(), last_ok_at = NULL WHERE topic = ${topic}`,
    );
  const lastOk = async (topic: string) =>
    (
      await asOwner(randomUUID(), sql`SELECT last_ok_at FROM jobs.upkeep WHERE topic = ${topic}`)
    )[0]?.['last_ok_at'];

  it('runs a due job through the queue, and erases what a dead worker left', async () => {
    const lab = await newLab();
    const { outboxId } = await invite(lab);
    // As if the last try had died: the pointer is gone and the link has expired.
    await asOwner(lab, sql`DELETE FROM jobs.pending WHERE outbox_id = ${outboxId}`);
    await asOwner(
      lab,
      sql`UPDATE app.outbox SET created_at = now() - interval '2 hours',
                 expires_at = now() - interval '1 hour' WHERE id = ${outboxId}`,
    );
    await due('upkeep.tidy');
    await start();
    await until(async () => (await lastOk('upkeep.tidy')) !== null);
    expect(await outbox(lab, outboxId)).toMatchObject({ sealed: null, outcome: 'expired' });
    expect(sender.sent).toEqual([]);
  });

  it('skips anchors and the sweep without settings, and does not call that a good run', async () => {
    await due('upkeep.anchor');
    await start();
    await until(() => lines.some((l) => l.includes('upkeep.not_set_up')));
    expect(await lastOk('upkeep.anchor')).toBeNull();
  });

  it('refuses an upkeep job on the email queue, and an email job on the upkeep queue', async () => {
    const boss = new PgBoss({ ...QUEUE_OPTIONS, db: queue });
    const [a, b] = [randomUUID(), randomUUID()];
    await boss.send('email', { topic: 'upkeep.sweep', outboxId: a }, { id: a });
    await boss.send('maintenance', { topic: 'email.identity', outboxId: b }, { id: b });
    await start();
    await until(() => lines.filter((l) => l.includes('job.refused')).length === 2);
    expect(lines.filter((l) => l.includes('WRONG_QUEUE'))).toHaveLength(1);
  });

  it('anchors real chains, and catches a rewrite with every hash recomputed (SEC-C-22)', async () => {
    const lab = await newLab();
    const change = () => asOwner(lab, sql`UPDATE app.tenants SET updated_at = clock_timestamp()`);
    await change();
    await change();
    const kept = new Map<string, string>();
    const store: AnchorStore = {
      latest: () => {
        const key = [...kept.keys()].sort().at(-1);
        return Promise.resolve(key ? { key, body: kept.get(key) ?? '' } : null);
      },
      read: (key) => Promise.resolve(kept.get(key) ?? null),
      write: (key, body) => {
        kept.set(key, body);
        return Promise.resolve();
      },
    };
    const real = createUpkeep(queue);
    const upkeep = {
      ...real,
      labIds: () => Promise.resolve([lab]),
      health: () => Promise.resolve([]),
    };
    const run = () =>
      runAnchor({ upkeep, store, log: createLogger((l) => lines.push(l)) }, randomUUID());
    expect(await run()).toBe('done');

    // Someone with the owner's rights changes event 1 and computes every hash again.
    await ownerDb.withTenant(
      { tenantId: lab, userId: randomUUID(), requestId: 'test-forge' },
      async (tx) => {
        await tx.execute(sql`ALTER TABLE audit.audit_events DISABLE TRIGGER audit_append_only`);
        await tx.execute(sql`ALTER TABLE audit.chain_heads DISABLE TRIGGER chain_head_forward`);
        await tx.execute(sql`UPDATE audit.audit_events SET entity_type = 'forged' WHERE seq = 1`);
        const { rows } = await tx.execute<{ seq: string }>(
          sql`SELECT seq FROM audit.audit_events ORDER BY seq`,
        );
        let prev = '0'.repeat(64);
        for (const { seq } of rows) {
          const done = await tx.execute<{ hash: string }>(
            sql`UPDATE audit.audit_events e
                   SET prev_hash = ${prev}, hash = audit.event_digest(${prev}, e, e.seq)
                 WHERE seq = ${seq} RETURNING hash`,
          );
          prev = done.rows[0]?.hash ?? '';
        }
        await tx.execute(sql`UPDATE audit.chain_heads SET hash = ${prev}`);
        await tx.execute(sql`ALTER TABLE audit.audit_events ENABLE TRIGGER audit_append_only`);
        await tx.execute(sql`ALTER TABLE audit.chain_heads ENABLE TRIGGER chain_head_forward`);
      },
    );
    // The database alone sees nothing wrong.
    expect((await real.checkLabChain(lab, '0')).problems).toBe(0);
    expect(await run()).toBe('done_with_alerts');
    expect(lines.some((l) => l.includes('ANCHOR_MISMATCH') && l.includes(lab))).toBe(true);
    await asOwner(lab, sql`UPDATE jobs.upkeep SET held_until = NULL`);
  });
});
