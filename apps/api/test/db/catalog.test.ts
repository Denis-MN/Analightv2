// The lab's catalogue against Postgres (P1-04a). REQ-CAT-01 to 05, REQ-LAB-03,
// REQ-ACC-24, D-23, D-105. Made-up tests only (D-73).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RoleKey } from '@labflow/contracts';
import { createDatabase, type Database } from '@labflow/db';
import { buildApp } from '../../src/app.js';
import { specimenList } from '../../src/routes/catalog.js';
import {
  headerSessions,
  MemoryStorage,
  MFA_AGE_HEADER,
  send,
  testIdentity,
  testPictures,
  WEB_ORIGIN,
} from '../helpers.js';

let db: Database;
let ownerDb: Database;
let app: FastifyInstance;

function testUrl(key: 'DATABASE_TEST_OWNER_URL' | 'DATABASE_TEST_URL'): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env`);
  if (new URL(value).pathname !== '/labflow_test') throw new Error(`${key} must use labflow_test`);
  return value;
}

type Row = Record<string, unknown>;
async function asOwner(lab: string, query: SQL): Promise<Row[]> {
  const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-setup' };
  return ((await ownerDb.withTenant(ctx, (tx) => tx.execute(query))) as { rows: Row[] }).rows;
}

async function newLab(status = 'active'): Promise<string> {
  const id = randomUUID();
  await asOwner(
    id,
    sql`INSERT INTO app.tenants (id, slug, name, status)
        VALUES (${id}, ${`lab-${id.slice(0, 8)}`}, 'Test Lab A', ${status}::app.tenant_status)`,
  );
  return id;
}
async function join(lab: string, ...roles: RoleKey[]): Promise<string> {
  const id = randomUUID();
  await asOwner(
    lab,
    sql`INSERT INTO identity.users (id, email, full_name, email_verified_at)
        VALUES (${id}, ${`person-${id.slice(0, 8)}@example.test`}, 'Test User 1', now())`,
  );
  const [m] = await asOwner(
    lab,
    sql`INSERT INTO app.memberships (tenant_id, user_id) VALUES (${lab}, ${id}) RETURNING id`,
  );
  for (const role of roles) {
    await asOwner(
      lab,
      sql`INSERT INTO app.membership_roles (tenant_id, membership_id, role)
          VALUES (${lab}, ${String(m?.['id'])}, ${role}::app.role_key)`,
    );
  }
  return id;
}

const call = (
  user: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: object,
): Promise<LightMyRequestResponse> =>
  send(app, {
    method,
    url: `/api/v1${url}`,
    user,
    ...(payload ? { payload } : {}),
    headers: { [MFA_AGE_HEADER]: '0' },
  });
const code = (r: LightMyRequestResponse): string => r.json<{ code: string }>().code;

const pointers = (r: LightMyRequestResponse) =>
  r
    .json<{ errors?: { pointer: string; code: string }[] }>()
    .errors?.map((e) => `${e.pointer} ${e.code}`);

const RANGE = {
  sex: null,
  fromMonths: 0,
  toMonths: null,
  low: '4.0',
  high: '11.0',
  veryLow: null,
  veryHigh: null,
};
interface Item {
  id: string;
  code: string;
  version: number;
  price: string | null;
  priceSet: { by: string | null } | null;
  ranges: (typeof RANGE)[];
  tests: { id: string; active: boolean }[];
  inPackages: { code: string }[];
  active: boolean;
  specimen: string | null;
}

async function setUp(status = 'active') {
  const lab = await newLab(status);
  const admin = await join(lab, 'lab_admin');
  const url = `/labs/${lab}/catalog`;
  const category = async (name: string) => {
    const r = await call(admin, 'POST', `${url}/categories`, { name });
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  const categoryId = await category('Synthetic A');
  const test = {
    code: 'TST-1',
    name: 'Synthetic test',
    kind: 'number',
    categoryId,
    subcategoryId: null,
    unit: 'units/L',
    specimen: 'Serum',
    explanation: null,
    turnaroundHours: 24,
    price: '1500',
    ranges: [RANGE],
    tests: [] as string[],
  };
  const plain = { kind: 'binary', unit: null, ranges: [] };
  const pack = { ...plain, kind: 'package', specimen: null };
  const post = (body: object, as = admin) => call(as, 'POST', `${url}/items`, { ...test, ...body });
  const add = async (body: object = {}) => {
    const r = await post(body);
    expect(r.statusCode, r.body).toBe(201);
    return r.json<Item>();
  };
  const put = (id: string, body: object, as = admin) =>
    call(as, 'PUT', `${url}/items/${id}`, { ...test, ...body });
  const one = async (id: string) => (await call(admin, 'GET', `${url}/items/${id}`)).json<Item>();
  const turn = (id: string, how: 'deactivate' | 'reactivate') =>
    call(admin, 'POST', `${url}/items/${id}/${how}`, {});
  return { lab, admin, url, category, categoryId, test, plain, pack, post, add, put, one, turn };
}

beforeAll(async () => {
  db = createDatabase({ connectionString: testUrl('DATABASE_TEST_URL'), max: 4 });
  ownerDb = createDatabase({ connectionString: testUrl('DATABASE_TEST_OWNER_URL'), max: 2 });
  app = buildApp({
    database: db,
    identity: testIdentity(db),
    storage: new MemoryStorage(),
    pictures: testPictures,
    authenticator: headerSessions,
    webOrigins: [WEB_ORIGIN],
    logLevel: 'silent',
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await db.close();
  await ownerDb.close();
});

describe('tests (REQ-CAT-01, REQ-CAT-02)', () => {
  it('keeps a test as typed, and lists it with its price', async () => {
    const { admin, url, add, categoryId } = await setUp();
    const saved = await add({ ranges: [{ ...RANGE, toMonths: 144, veryLow: '2' }, { ...RANGE, sex: 'female', fromMonths: 144 }] }); // prettier-ignore
    expect(saved).toMatchObject({
      code: 'TST-1',
      price: '1500.00',
      priceSet: { by: 'Test User 1' },
      ranges: [
        { low: '4.0', high: '11.0', veryLow: '2.0', veryHigh: null, toMonths: 144 },
        { sex: 'female', fromMonths: 144 },
      ],
      active: true,
      version: 1,
    });
    const all = (await call(admin, 'GET', url)).json<Record<string, object[]>>();
    expect(all).toMatchObject({
      categories: [{ id: categoryId, name: 'Synthetic A', subcategories: [] }],
      items: [{ code: 'TST-1', price: '1500.00', testCount: null, active: true }],
    });
  });

  it('has a code once in a lab, in any case, and again in another lab', async () => {
    const { add, post, put } = await setUp();
    await add();
    expect(code(await post({ code: 'tst-1' }))).toBe('CATALOG_CODE_TAKEN');
    const other = await add({ code: 'TST-2' });
    expect(code(await put(other.id, { code: 'TST-1', version: 1 }))).toBe('CATALOG_CODE_TAKEN');
    await (await setUp()).add();
  });

  it('says what is wrong, and where', async () => {
    const { post, plain, pack, add } = await setUp();
    const wrong = async (body: object) => {
      const r = await post({ code: 'TST-9', ...body });
      expect(r.statusCode, r.body).toBe(400);
      return pointers(r);
    };
    expect(await wrong({ categoryId: randomUUID() })).toEqual(['/body/categoryId unknown']);
    expect(await wrong({ subcategoryId: randomUUID() })).toEqual(['/body/subcategoryId unknown']);
    expect(await wrong({ ...plain, unit: 'g' })).toEqual(['/body/unit not_a_number']);
    expect(await wrong({ ...plain, ranges: [RANGE] })).toEqual(['/body/ranges not_a_number']);
    expect(await wrong({ ranges: [RANGE, RANGE] })).toEqual(['/body/ranges/1 overlap']);
    expect(await wrong(pack)).toEqual(['/body/tests required']);
    const { id } = await add();
    expect(await wrong({ tests: [id] })).toEqual(['/body/tests not_a_package']);
    expect(await wrong({ ...pack, tests: [id, id, randomUUID()] })).toEqual([
      '/body/tests/1 twice',
      '/body/tests/2 not_active',
    ]);
    expect(await wrong({ price: '-1' })).toEqual(['/body/price invalid_format']);
  });

  it("refuses a save over someone else's, and keeps what was replaced (REQ-CAT-05)", async () => {
    const { lab, add, put, one } = await setUp();
    const { id } = await add();
    const changes = { version: 1, price: '2000', ranges: [{ ...RANGE, high: '12.5' }] };
    expect((await put(id, changes)).statusCode).toBe(200);
    expect(code(await put(id, changes))).toBe('VERSION_CONFLICT');
    expect(await one(id)).toMatchObject({ version: 2, price: '2000.00', ranges: [{ low: '4.0', high: '12.5' }] }); // prettier-ignore
    // Saved again without a change: nothing new in the history.
    expect((await put(id, { ...changes, version: 2, price: '2000.00' })).statusCode).toBe(200);
    const history = async () => ({
      prices: await asOwner(
        lab,
        sql`SELECT number, amount::text FROM app.catalog_prices ORDER BY 1`,
      ),
      ranges: await asOwner(lab, sql`SELECT ended_at IS NULL AS now FROM app.reference_ranges ORDER BY created_at`), // prettier-ignore
    });
    expect(await history()).toEqual({
      prices: [
        { number: 1, amount: '1500.00' },
        { number: 2, amount: '2000.00' },
      ],
      ranges: [{ now: false }, { now: true }],
    });
    // No price is not the same as 0.
    expect((await put(id, { version: 3, price: null })).json<Item>().price).toBeNull();
    expect((await put(id, { version: 4, price: '0' })).json<Item>().price).toBe('0.00');
  });

  it("offers the usual specimens and the lab's own, each spelt one way (D-105)", async () => {
    const { admin, url, add } = await setUp();
    await add({ specimen: 'Synthetic fluid' });
    expect((await add({ code: 'TST-2', specimen: 'synthetic FLUID' })).specimen).toBe('Synthetic fluid'); // prettier-ignore
    expect((await add({ code: 'TST-3', specimen: 'serum' })).specimen).toBe('Serum');
    const all = (await call(admin, 'GET', url)).json<{ specimens: string[] }>();
    expect(all.specimens).toEqual(specimenList(['Synthetic fluid']));
  });
});

describe('packages and inactive tests (REQ-CAT-04, D-23)', () => {
  it('holds tests in order, and never another package', async () => {
    const { add, post, put, pack, plain, one } = await setUp();
    const a = await add();
    const b = await add({ ...plain, code: 'TST-2' });
    const p = await add({ ...pack, code: 'PKG-1', tests: [b.id, a.id] });
    expect(p.tests.map((t) => t.id)).toEqual([b.id, a.id]);
    expect((await one(a.id)).inPackages).toMatchObject([{ code: 'PKG-1' }]);
    expect(pointers(await post({ ...pack, code: 'PKG-2', tests: [p.id] }))).toEqual([
      '/body/tests/0 not_active',
    ]);
    expect(pointers(await put(a.id, { ...pack, tests: [b.id], version: 1 }))).toEqual([
      '/body/kind fixed',
    ]);
    const less = await put(p.id, { ...pack, code: 'PKG-1', tests: [a.id], version: 1 });
    expect(less.json<Item>().tests.map((t) => t.id)).toEqual([a.id]);
    expect((await one(b.id)).inPackages).toEqual([]);
  });

  it('keeps an active package whole', async () => {
    const { add, pack, turn, one } = await setUp();
    const a = await add();
    const p = await add({ ...pack, code: 'PKG-1', tests: [a.id] });
    expect(code(await turn(a.id, 'deactivate'))).toBe('TEST_IN_PACKAGE');
    expect((await one(a.id)).active).toBe(true);
    expect((await turn(p.id, 'deactivate')).json<Item>().active).toBe(false);
    expect((await turn(a.id, 'deactivate')).statusCode).toBe(200);
    expect(code(await turn(a.id, 'deactivate'))).toBe('CATALOG_STATE_CONFLICT');
    expect(code(await turn(p.id, 'reactivate'))).toBe('PACKAGE_TEST_INACTIVE');
    expect((await turn(a.id, 'reactivate')).statusCode).toBe(200);
    expect((await turn(p.id, 'reactivate')).statusCode).toBe(200);
  });

  it('stays whole when a test is made inactive while a package takes it', async () => {
    const { add, post, pack, turn, one } = await setUp();
    for (let i = 0; i < 6; i += 1) {
      const t = await add({ code: `TST-R${String(i)}` });
      const [made, off] = await Promise.all([
        post({ ...pack, code: `PKG-R${String(i)}`, tests: [t.id] }),
        turn(t.id, 'deactivate'),
      ]);
      expect([made.statusCode, off.statusCode].filter((s) => s < 300)).toHaveLength(1);
      expect((await one(t.id)).active).toBe(made.statusCode === 201);
    }
  });
});

describe('categories (REQ-CAT-03)', () => {
  it('adds, renames and orders them, all or none', async () => {
    const { admin, url, category, categoryId: a } = await setUp();
    const b = await category('Synthetic B');
    expect(code(await call(admin, 'POST', `${url}/categories`, { name: 'synthetic b' }))).toBe('CATALOG_NAME_TAKEN'); // prettier-ignore
    const sub = async (name: string) =>
      (await call(admin, 'POST', `${url}/categories/${a}/subcategories`, { name })).json<{ id: string }>().id; // prettier-ignore
    const [s1, s2] = [await sub('Synthetic one'), await sub('Synthetic two')];
    expect((await call(admin, 'PUT', `${url}/subcategories/${s1}`, { name: 'Renamed one' })).statusCode).toBe(200); // prettier-ignore
    expect((await call(admin, 'PUT', `${url}/categories/${b}`, { name: 'Renamed B' })).statusCode).toBe(200); // prettier-ignore
    const order = (categories: object[]) => call(admin, 'PUT', `${url}/order`, { categories });
    const done = await order([
      { id: b, subcategories: [] },
      { id: a, subcategories: [s2, s1] },
    ]);
    expect(done.json()).toEqual({
      categories: [
        { id: b, name: 'Renamed B', subcategories: [] },
        { id: a, name: 'Synthetic A', subcategories: [{ id: s2, name: 'Synthetic two' }, { id: s1, name: 'Renamed one' }] }, // prettier-ignore
      ],
    });
    for (const bad of [
      [{ id: a, subcategories: [s1, s2] }],
      [
        { id: a, subcategories: [s1] },
        { id: b, subcategories: [s2] },
      ],
      [
        { id: a, subcategories: [s1, s1] },
        { id: b, subcategories: [] },
      ],
    ]) {
      expect(code(await order(bad))).toBe('VERSION_CONFLICT');
    }
  });
});

describe('who may change what (REQ-ACC-24, REQ-CMP-01)', () => {
  it('lets the extra permission change a price, and nothing else', async () => {
    const { lab, url, add, post, put, turn } = await setUp();
    const { id } = await add();
    const desk = await join(lab, 'receptionist');
    const price = (version: number) =>
      call(desk, 'PUT', `${url}/items/${id}/price`, { version, price: '1750.5' });
    expect(code(await price(1))).toBe('FORBIDDEN');
    await asOwner(
      lab,
      sql`INSERT INTO app.membership_permission_grants
            (tenant_id, membership_id, permission, reason, granted_by)
          SELECT ${lab}, m.id, 'catalog.manage', 'Synthetic reason', ${desk}
            FROM app.memberships m WHERE m.user_id = ${desk}`,
    );
    expect((await price(1)).json<Item>()).toMatchObject({ price: '1750.50', version: 2, ranges: [{ low: '4.0' }] }); // prettier-ignore
    expect(code(await price(1))).toBe('VERSION_CONFLICT');
    expect(code(await post({ code: 'TST-2' }, desk))).toBe('FORBIDDEN');
    expect(code(await put(id, { version: 2 }, desk))).toBe('FORBIDDEN');
    expect(code(await call(desk, 'POST', `${url}/categories`, { name: 'x' }))).toBe('FORBIDDEN');
    expect((await turn(id, 'deactivate')).statusCode).toBe(200);
    const events = await asOwner(
      lab,
      sql`SELECT count(*)::int AS n FROM audit.audit_events
           WHERE entity_type = 'catalog_prices' AND actor_user_id = ${desk}`,
    );
    expect(events).toEqual([{ n: 1 }]);
  });

  it('can be set up before the licence is checked, and only read when suspended', async () => {
    const { lab, admin, url, add, post } = await setUp('pending_review');
    await add();
    await asOwner(lab, sql`UPDATE app.tenants SET status = 'suspended' WHERE id = ${lab}`);
    expect((await call(admin, 'GET', url)).statusCode).toBe(200);
    expect(code(await post({ code: 'TST-2' }))).toBe('LAB_READ_ONLY');
  });
});

describe('what the database holds by itself', () => {
  it('keeps the rules whoever writes', async () => {
    const { lab, add, pack, category } = await setUp();
    const a = await add();
    const p = await add({ ...pack, code: 'PKG-1', tests: [a.id] });
    const other = await category('Synthetic B');
    const refused = async (rule: string, query: SQL) => {
      await expect(asOwner(lab, query), rule).rejects.toMatchObject({
        cause: { constraint: rule },
      });
    };
    await refused('catalog_items_package_fixed', sql`UPDATE app.catalog_items SET kind = 'text', unit = NULL WHERE id = ${p.id}`); // prettier-ignore
    await refused('panel_components_tests_only', sql`INSERT INTO app.panel_components (tenant_id, panel_id, component_id, sort_order) VALUES (${lab}, ${p.id}, ${p.id}, 2)`); // prettier-ignore
    await refused('reference_ranges_overlap', sql`INSERT INTO app.reference_ranges (tenant_id, catalog_item_id, from_months, low, decimals, sort_order) VALUES (${lab}, ${a.id}, 12, 1, 0, 2)`); // prettier-ignore
    await refused('catalogue_history_fixed', sql`UPDATE app.reference_ranges SET low = 5`);
    await refused('catalogue_history_fixed', sql`UPDATE app.panel_components SET sort_order = 5, ended_at = now()`); // prettier-ignore
    await refused('catalog_items_subcategory_fits', sql`UPDATE app.catalog_items SET category_id = ${other}, subcategory_id = (SELECT id FROM app.test_subcategories LIMIT 1) WHERE id = ${await withSub()}`); // prettier-ignore
    const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test-app' };
    for (const query of [
      sql`UPDATE app.catalog_prices SET amount = 1`,
      sql`DELETE FROM app.catalog_items`,
    ]) {
      await expect(db.withTenant(ctx, (tx) => tx.execute(query))).rejects.toMatchObject({ cause: { code: '42501' } }); // prettier-ignore
    }

    async function withSub(): Promise<string> {
      await asOwner(
        lab,
        sql`INSERT INTO app.test_subcategories (tenant_id, category_id, name, sort_order)
            SELECT ${lab}, category_id, 'Synthetic sub', 1 FROM app.catalog_items WHERE id = ${a.id}`,
      );
      return a.id;
    }
  });
});
