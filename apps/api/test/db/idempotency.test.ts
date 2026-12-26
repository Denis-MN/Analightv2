// Idempotency keys end to end on Postgres (P0-06, REQ-ORD-05, CTL-50 mechanism).
// A replay returns the first result and writes nothing. A different request
// with the same key is refused. Two racing requests with one key produce one
// write. A failed request stores nothing, so it can be retried. Keys belong to
// one lab and one user. Uses labflow_test only; all data is synthetic (D-45).
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineRoute } from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { addRoute } from '../../src/http/routes.js';
import {
  FakeMemberships,
  headerSessions,
  send,
  MemoryStorage,
  testIdentity,
  testPictures,
} from '../helpers.js';

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

const createItem = defineRoute({
  id: 'testCreateItem',
  method: 'POST',
  path: '/labs/:labId/test-items',
  summary: 'Test only',
  access: { kind: 'lab', permission: 'orders.create' },
  body: z.strictObject({ label: z.string().max(40), fail: z.boolean().optional() }),
  response: z.strictObject({ id: z.uuid(), label: z.string(), call: z.number() }),
  status: 201,
  idempotent: true,
});

// An action on one record, like "cancel order :itemId" (SEC-C-25).
const noteItem = defineRoute({
  id: 'testNoteItem',
  method: 'POST',
  path: '/labs/:labId/test-items/:itemId/notes',
  summary: 'Test only',
  access: { kind: 'lab', permission: 'orders.create' },
  query: z.strictObject({ status: z.enum(['draft', 'final']).optional() }),
  body: z.strictObject({ note: z.string().max(40) }),
  response: z.strictObject({ itemId: z.uuid(), status: z.string(), call: z.number() }),
  status: 201,
  idempotent: true,
});

let ownerDb: Database;
let appDb: Database;
let memberships: FakeMemberships;
let app: ReturnType<typeof buildApp>;
let calls = 0;
let gate: Promise<void> | null = null;
let arrived = 0;
let openGate: () => void = () => undefined;

const user = randomUUID();
const otherUser = randomUUID();
const labA = randomUUID();
const labB = randomUUID();

const asOwner = <T>(lab: string, fn: Parameters<Database['withTenant']>[1]) =>
  ownerDb.withTenant({ tenantId: lab, userId: user, requestId: 'test-setup' }, fn) as Promise<T>;

async function countItems(lab: string): Promise<number> {
  const rows = await asOwner<{ rows: { n: number }[] }>(lab, (tx) =>
    tx.execute(sql`SELECT count(*)::int AS n FROM app.zz_api_items`),
  );
  return rows.rows[0]?.n ?? -1;
}

async function storedKeys(lab: string): Promise<number> {
  const rows = await asOwner<{ rows: { n: number }[] }>(lab, (tx) =>
    tx.execute(sql`SELECT count(*)::int AS n FROM app.idempotency_keys`),
  );
  return rows.rows[0]?.n ?? -1;
}

const post = (lab: string, key: string | undefined, payload: object, who = user) =>
  send(app, {
    method: 'POST',
    url: `/api/v1/labs/${lab}/test-items`,
    user: who,
    payload,
    headers: key === undefined ? {} : { 'idempotency-key': key },
  });

const newKey = () => `key-${randomUUID()}`;

beforeAll(async () => {
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  appDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 6 });
  for (const lab of [labA, labB]) {
    await asOwner(lab, (tx) =>
      tx.execute(
        sql`INSERT INTO app.tenants (id, slug, name, status)
            VALUES (${lab}, ${`idem-${lab.slice(0, 8)}`}, 'Synthetic idempotency lab', 'active')`,
      ),
    );
  }
  await asOwner(labA, async (tx) => {
    await tx.execute(sql`DROP TABLE IF EXISTS app.zz_api_items`);
    await tx.execute(sql`CREATE TABLE app.zz_api_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES app.tenants (id),
        label text NOT NULL,
        CONSTRAINT zz_api_items_tenant_id_id_key UNIQUE (tenant_id, id))`);
    await tx.execute(sql`SELECT platform.apply_tenant_rls('app.zz_api_items')`);
    await tx.execute(sql`GRANT SELECT, INSERT ON app.zz_api_items TO labflow_app`);
  });

  memberships = new FakeMemberships();
  for (const lab of [labA, labB]) {
    memberships.add(user, lab, ['orders.create']);
    memberships.add(otherUser, lab, ['orders.create']);
  }
  app = buildApp({
    database: appDb,
    identity: testIdentity(appDb),
    storage: new MemoryStorage(),
    pictures: testPictures,
    authenticator: headerSessions,
    memberships,
    webOrigins: ['http://localhost:5173'],
    logLevel: 'silent',
  });
  addRoute(
    app,
    { database: appDb, authenticator: headerSessions, memberships },
    createItem,
    async ({ body, db }) => {
      calls += 1;
      const call = calls;
      const result = await db.execute<{ id: string }>(
        sql`INSERT INTO app.zz_api_items (tenant_id, label)
          VALUES (app.current_tenant_id(), ${body.label}) RETURNING id`,
      );
      if (gate) {
        arrived += 1;
        if (arrived === 2) openGate();
        await gate;
      }
      if (body.fail) throw new Error('synthetic failure after the write');
      return { id: result.rows[0]?.id ?? '', label: body.label, call };
    },
  );
  addRoute(
    app,
    { database: appDb, authenticator: headerSessions, memberships },
    noteItem,
    ({ params, query }) => {
      calls += 1;
      return Promise.resolve({
        itemId: params.itemId,
        status: query.status ?? 'draft',
        call: calls,
      });
    },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await asOwner(labA, (tx) => tx.execute(sql`DROP TABLE IF EXISTS app.zz_api_items`));
  await appDb.close();
  await ownerDb.close();
});

describe('idempotency keys', () => {
  it('requires a well formed key', async () => {
    expect((await post(labA, undefined, { label: 'a' })).json()).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REQUIRED',
    });
    expect((await post(labA, 'short', { label: 'a' })).json()).toMatchObject({
      code: 'IDEMPOTENCY_KEY_INVALID',
    });
  });

  it('replays the first result and writes nothing the second time', async () => {
    const key = newKey();
    const before = await countItems(labA);
    const first = await post(labA, key, { label: 'one' });
    const again = await post(labA, key, { label: 'one' });
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(first.headers['idempotent-replayed']).toBe('false');
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await countItems(labA)).toBe(before + 1);
  });

  it('treats the same body with keys in another order as the same request', async () => {
    const key = newKey();
    const first = await post(labA, key, { label: 'order', fail: false });
    const again = await send(app, {
      method: 'POST',
      url: `/api/v1/labs/${labA}/test-items`,
      user,
      headers: { 'idempotency-key': key, 'content-type': 'application/json' },
      payload: '{"fail":false,"label":"order"}',
    });
    expect(again.json()).toEqual(first.json());
  });

  it('refuses the same key for a different request', async () => {
    const key = newKey();
    await post(labA, key, { label: 'first' });
    const other = await post(labA, key, { label: 'second' });
    expect(other.statusCode).toBe(422);
    expect(other.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('refuses one key reused on another record with the same body (SEC-C-25)', async () => {
    const key = newKey();
    const note = (item: string, query = '') =>
      send(app, {
        method: 'POST',
        url: `/api/v1/labs/${labA}/test-items/${item}/notes${query}`,
        user,
        payload: { note: 'same body' },
        headers: { 'idempotency-key': key },
      });
    const orderA = randomUUID();
    const first = await note(orderA);
    expect(first.statusCode).toBe(201);
    expect((await note(orderA)).json()).toEqual(first.json());

    const otherRecord = await note(randomUUID());
    expect(otherRecord.statusCode).toBe(422);
    expect(otherRecord.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });

    const otherQuery = await note(orderA, '?status=final');
    expect(otherQuery.statusCode).toBe(422);
    expect(otherQuery.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('keeps keys apart per user and per lab', async () => {
    const key = newKey();
    const mine = await post(labA, key, { label: 'shared key' });
    const theirs = await post(labA, key, { label: 'shared key' }, otherUser);
    const otherLab = await post(labB, key, { label: 'shared key' });
    expect(theirs.headers['idempotent-replayed']).toBe('false');
    expect(otherLab.headers['idempotent-replayed']).toBe('false');
    const ids = [mine, theirs, otherLab].map((r) => r.json<{ id: string }>().id);
    expect(new Set(ids).size).toBe(3);
  });

  it('stores nothing when the request fails, so a retry runs again', async () => {
    const key = newKey();
    const keysBefore = await storedKeys(labA);
    const itemsBefore = await countItems(labA);
    const failed = await post(labA, key, { label: 'retry', fail: true });
    expect(failed.statusCode).toBe(500);
    expect(await storedKeys(labA)).toBe(keysBefore);
    expect(await countItems(labA)).toBe(itemsBefore);
    // The retry is a different body here only because fail is now false.
    const retried = await post(labA, key, { label: 'retry' });
    expect(retried.statusCode).toBe(201);
    expect(retried.headers['idempotent-replayed']).toBe('false');
  });

  it('turns two racing requests with one key into one write', async () => {
    const key = newKey();
    const before = await countItems(labA);
    arrived = 0;
    gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    try {
      const [a, b] = await Promise.all([
        post(labA, key, { label: 'race' }),
        post(labA, key, { label: 'race' }),
      ]);
      expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
      expect(a.json()).toEqual(b.json());
      expect([a.headers['idempotent-replayed'], b.headers['idempotent-replayed']].sort()).toEqual([
        'false',
        'true',
      ]);
    } finally {
      gate = null;
    }
    expect(await countItems(labA)).toBe(before + 1);
  });

  it('never shows one lab another lab’s stored responses', async () => {
    const rows = await appDb.withTenant(
      { tenantId: labB, userId: user, requestId: 'test-read' },
      (tx) =>
        tx.execute<{ tenant_id: string }>(sql`SELECT tenant_id::text FROM app.idempotency_keys`),
    );
    expect(rows.rows.every((r) => r.tenant_id === labB)).toBe(true);
  });
});
