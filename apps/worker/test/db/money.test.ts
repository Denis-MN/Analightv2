// The daily money email against Postgres (D-125, SEC-C-82, migration 0040). Real roles,
// real triggers, and the sealed emails opened again. Made-up rows only.
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { catalog, createDatabase, createEmailSealer, visits, type Database } from '@labflow/db';
import {
  createEmailOpener,
  createWorkerDatabase,
  IDENTITY_TOPIC,
  type Email,
  type WorkerDatabase,
} from '@labflow/db/worker';
import { createLogger } from '../../src/log.js';
import { runMoney } from '../../src/money.js';

const SECRET = 'worker-test-outbox-secret-not-for-real';
const opener = createEmailOpener(SECRET);

function testUrl(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

let api: Database;
let ownerDb: Database;
let labs: WorkerDatabase;
let lines: string[];

type Row = Record<string, unknown>;
const person = randomUUID();
async function asOwner(lab: string, query: SQL): Promise<Row[]> {
  const ctx = { tenantId: lab, userId: person, requestId: 'test-money' };
  return ((await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] }).rows;
}

async function join(lab: string, name: string, role: string, status = 'active'): Promise<string> {
  const id = randomUUID();
  const email = `person-${id.slice(0, 8)}@example.test`;
  await asOwner(
    lab,
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${email}, ${name}, now())`,
  );
  await asOwner(lab, sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${id})`);
  await asOwner(
    lab,
    sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
        SELECT ${lab}, m.id, ${role}::app.role_key FROM app.memberships m WHERE m.user_id = ${id}`,
  );
  if (status !== 'active') {
    await asOwner(
      lab,
      sql`UPDATE app.memberships SET status = 'suspended', suspended_at = now() WHERE user_id = ${id}`,
    );
  }
  return email;
}

/** A lab where an order of 100.00 was cancelled, that many days ago. */
async function withCancelled(daysAgo: number, admins = true) {
  const lab = randomUUID();
  const slug = `lab-${lab.slice(0, 8)}`;
  await asOwner(
    lab,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${lab}, ${slug}, 'Synthetic Lab', 'active')`,
  );
  const technician = await join(lab, 'Test User 1', 'lab_technician');
  const told = admins
    ? [await join(lab, 'Test User 2', 'lab_admin'), await join(lab, 'Test User 3', 'lab_admin')]
    : [];
  // The database keeps one active Lab Admin in a lab that ever had one.
  if (admins) await join(lab, 'Test User 4', 'lab_admin', 'suspended');
  const [by] = await asOwner(lab, sql`SELECT id FROM identity.users WHERE email = ${technician}`);
  const user = String(by?.['id']);
  await asOwner(
    lab,
    sql`WITH notice AS (
          INSERT INTO app.privacy_notices (tenant_id, number, who_we_are, what_we_collect, who_sees,
            provider_line, how_long, your_rights, updated_by, published_at, published_by)
          VALUES (${lab}, 1, 'x', 'x', 'x', 'Synthetic line about results', 'x', 'x', ${user}, now(), ${user})
          RETURNING id)
        INSERT INTO app.patients (tenant_id, patient_number, full_name, birth_date, birth_estimated,
            sex, phone, residence, privacy_notice_id, registered_by)
          SELECT ${lab}, 'TST-0001', 'Test Patient 1', '1990-01-01', false, 'other', '+254700000000',
                 'Test Town', id, ${user} FROM notice`,
  );
  await asOwner(
    lab,
    sql`WITH c AS (INSERT INTO app.test_categories (tenant_id, name, sort_order)
                   VALUES (${lab}, 'Synthetic', 1) RETURNING id),
             i AS (INSERT INTO app.catalog_items (tenant_id, code, name, kind, unit, category_id, created_by)
                   SELECT ${lab}, 'TST-1', 'Synthetic TST-1', 'number', 'g/L', c.id, ${user} FROM c
                   RETURNING id)
        INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
          SELECT ${lab}, i.id, 1, 100, ${user} FROM i`,
  );
  await api.withTenant({ tenantId: lab, userId: user, requestId: 'test-money' }, async (tx) => {
    const [patient] = (await tx.execute(sql`SELECT id FROM app.patients`)).rows as Row[];
    const [item] = (await tx.execute(sql`SELECT id FROM app.catalog_items`)).rows as Row[];
    const itemId = String(item?.['id']);
    const found = (await catalog.orderable(tx, [itemId])).get(itemId);
    if (!found) throw new Error('no such test');
    await visits.createVisit(tx, {
      patientId: String(patient?.['id']),
      bookingId: null,
      date: '2026-01-02',
      time: '08:15',
      requester: null,
      billTo: null,
      orders: [
        { itemId, code: found.code, name: found.name, isPackage: false, price: '100.00', tests: found.tests.map((test) => ({ test, specimen: 'Serum' })) }, // prettier-ignore
      ],
      cashDueDays: 0,
    });
    const [order] = (await tx.execute(sql`SELECT id FROM app.orders`)).rows as Row[];
    expect(await visits.cancelOrder(tx, String(order?.['id']), 'Synthetic reason')).toBe('done');
  });
  // The order and its invoice, cancelled together, move back together.
  for (const table of [sql`app.orders`, sql`app.invoices`]) {
    await asOwner(lab, sql`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    await asOwner(
      lab,
      sql`UPDATE ${table} SET cancelled_at = cancelled_at - make_interval(days => ${daysAgo})`,
    );
    await asOwner(lab, sql`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
  const [when] = await asOwner(
    lab,
    sql`SELECT (app.lab_today(${lab}) - ${daysAgo}::int)::text AS day`,
  );
  return { lab, slug, told: told.sort(), day: String(when?.['day']) };
}

const run = (...ids: string[]) =>
  runMoney(
    {
      upkeep: { labIds: () => Promise.resolve(ids) },
      labs,
      sealer: createEmailSealer(SECRET),
      webUrl: 'https://app.example.test',
      log: createLogger((line) => lines.push(line)),
    },
    randomUUID(),
  );

async function emails(): Promise<Email[]> {
  const rows = await asOwner(randomUUID(), sql`SELECT id, sealed FROM identity.email_outbox`);
  return rows.flatMap((r) => {
    const sealed = r['sealed'];
    const email =
      typeof sealed === 'string' ? opener.open(String(r['id']), IDENTITY_TOPIC, sealed) : null;
    return email ? [email] : [];
  });
}

beforeAll(() => {
  api = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 2 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  labs = createWorkerDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 2 });
});
beforeEach(async () => {
  await asOwner(randomUUID(), sql`DELETE FROM identity.email_outbox`);
  lines = [];
});
afterAll(async () => {
  await labs.close();
  await api.close();
  await ownerDb.close();
});

it('tells every active Lab Admin once about a day that is over, with sums only', async () => {
  const t = await withCancelled(1);
  expect(await run(t.lab)).toBe('done');
  const sent = await emails();
  expect(sent.map((e) => e.to).sort()).toEqual(t.told);
  expect(sent[0]).toEqual({
    kind: 'daily_money_check',
    to: sent[0]?.to,
    labName: 'Synthetic Lab',
    day: t.day,
    link: `https://app.example.test/l/${t.slug}/dashboard?day=${t.day}`,
    voided: { count: 0, total: '0.00' },
    writtenOff: { count: 0, total: '0.00' },
    cancelledOrders: { count: 1, total: '100.00' },
  });
  // Every hour after that: nothing more.
  await run(t.lab);
  expect(await emails()).toHaveLength(2);
});

it('waits for the day to end, and still tells a day from before the worker was down', async () => {
  const today = await withCancelled(0);
  const old = await withCancelled(7);
  const tooOld = await withCancelled(8);
  await run(today.lab, old.lab, tooOld.lab);
  expect((await emails()).map((e) => e.to).sort()).toEqual(old.told);
});

it('tells two workers apart: a day goes out once', async () => {
  const t = await withCancelled(1);
  await Promise.all([run(t.lab), run(t.lab)]);
  expect(await emails()).toHaveLength(2);
});

it('leaves the day open while nobody can be told, and one bad lab stops no other', async () => {
  const empty = await withCancelled(1, false);
  const good = await withCancelled(1);
  await run(empty.lab);
  expect(await asOwner(empty.lab, sql`SELECT day FROM app.daily_money_emails`)).toEqual([]);
  await expect(run('not-a-lab', good.lab)).rejects.toThrow('some labs were not told');
  expect(await emails()).toHaveLength(2);
  expect(lines.join('\n')).toContain('money.lab_failed');
  expect(lines.join('\n')).not.toMatch(/@example\.test|Synthetic Lab|100\.00/);
});
