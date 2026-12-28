// The lab's catalogue (P1-04a, migration 0023). REQ-CAT-01 to 05. Every function
// takes the TenantDb of a withTenant() transaction: RLS picks the lab, and the
// context says who is asking.
import { sql, type SQL } from 'drizzle-orm';
import { recordOnce } from '../audit/store.js';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

type Row = Record<string, unknown>;
const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;
const uuids = (ids: readonly string[]): SQL => sql`(${JSON.stringify(ids)}::jsonb)`;

export interface Range {
  readonly sex: 'female' | 'male' | null;
  readonly fromMonths: number;
  readonly toMonths: number | null;
  readonly low: string | null;
  readonly high: string | null;
  readonly veryLow: string | null;
  readonly veryHigh: string | null;
}
export interface Named {
  readonly id: string;
  readonly name: string;
}
export interface Category extends Named {
  readonly subcategories: readonly Named[];
}
interface Shared {
  readonly code: string;
  readonly name: string;
  readonly kind: 'number' | 'binary' | 'text' | 'package';
  readonly categoryId: string;
  readonly subcategoryId: string | null;
  readonly unit: string | null;
  readonly specimen: string | null;
  readonly turnaroundHours: number | null;
  readonly price: string | null;
}
export interface ItemRow extends Shared {
  readonly id: string;
  readonly testCount: number | null;
  readonly active: boolean;
}
export interface ItemDetails extends Shared {
  readonly explanation: string | null;
  readonly ranges: readonly Range[];
  readonly tests: readonly string[];
}
export interface ItemName extends Named {
  readonly code: string;
}
export interface Item extends Omit<ItemDetails, 'tests'> {
  readonly id: string;
  readonly priceSet: { readonly at: Date; readonly by: string | null } | null;
  readonly tests: readonly (ItemName & { readonly active: boolean })[];
  readonly inPackages: readonly ItemName[];
  readonly active: boolean;
  readonly version: number;
}

const REFUSALS = {
  catalog_items_code_key: 'code_taken',
  test_categories_name_key: 'name_taken',
  test_subcategories_name_key: 'name_taken',
} as const;
/** Why the database refused a save, or null when it was something else. */
export function catalogRefusal(error: unknown): 'code_taken' | 'name_taken' | null {
  const rule = brokenConstraint(error) ?? '';
  return Object.hasOwn(REFUSALS, rule) ? REFUSALS[rule as keyof typeof REFUSALS] : null;
}

// Categories ----------------------------------------------------------------------------

export async function getCategories(tx: TenantDb): Promise<Category[]> {
  const found = await rows(
    tx,
    sql`SELECT c.id, c.name, coalesce(
                 (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name)
                                   ORDER BY s.sort_order, lower(s.name))
                    FROM app.test_subcategories s
                   WHERE s.tenant_id = c.tenant_id AND s.category_id = c.id), '[]') AS subs
          FROM app.test_categories c ORDER BY c.sort_order, lower(c.name)`,
  );
  return found.map((r) => ({
    id: r['id'] as string,
    name: r['name'] as string,
    subcategories: r['subs'] as Named[],
  }));
}

export async function addCategory(tx: TenantDb, name: string): Promise<Named> {
  const [r] = await rows(
    tx,
    sql`INSERT INTO app.test_categories (tenant_id, name, sort_order)
        SELECT app.current_tenant_id(), ${name}, coalesce(max(sort_order), 0) + 1
          FROM app.test_categories
        RETURNING id`,
  );
  return { id: r?.['id'] as string, name };
}

/** The category must be the lab's own: look first. */
export async function addSubcategory(
  tx: TenantDb,
  categoryId: string,
  name: string,
): Promise<Named> {
  const [r] = await rows(
    tx,
    sql`INSERT INTO app.test_subcategories (tenant_id, category_id, name, sort_order)
        SELECT app.current_tenant_id(), ${categoryId}, ${name}, coalesce(max(sort_order), 0) + 1
          FROM app.test_subcategories WHERE category_id = ${categoryId}
        RETURNING id`,
  );
  return { id: r?.['id'] as string, name };
}

/** False when it isn't there. */
export async function rename(
  tx: TenantDb,
  what: 'test_categories' | 'test_subcategories',
  id: string,
  name: string,
): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.${sql.identifier(what)} SET name = ${name}, updated_at = now() WHERE id = ${id}`,
  );
  return r.rowCount === 1;
}

/** Everything at once. The caller checks that the list is complete. */
export async function setOrder(
  tx: TenantDb,
  order: readonly { readonly id: string; readonly subcategories: readonly string[] }[],
): Promise<void> {
  const place = (what: 'test_categories' | 'test_subcategories', ids: readonly string[]) =>
    tx.execute(
      sql`UPDATE app.${sql.identifier(what)} t SET sort_order = o.place, updated_at = now()
            FROM jsonb_array_elements_text${uuids(ids)} WITH ORDINALITY o (id, place)
           WHERE t.id = o.id::uuid AND t.sort_order <> o.place`,
    );
  await place(
    'test_categories',
    order.map((c) => c.id),
  );
  await place(
    'test_subcategories',
    order.flatMap((c) => c.subcategories),
  );
}

// Tests and packages ----------------------------------------------------------------------

const PRICE_NOW = sql`LEFT JOIN LATERAL (
    SELECT p.amount::text AS price, p.set_at, p.set_by FROM app.catalog_prices p
     WHERE p.tenant_id = i.tenant_id AND p.catalog_item_id = i.id
     ORDER BY p.number DESC LIMIT 1) pr ON true`;

const shared = (r: Row): Shared => ({
  code: r['code'] as string,
  name: r['name'] as string,
  kind: r['kind'] as Shared['kind'],
  categoryId: r['category_id'] as string,
  subcategoryId: r['subcategory_id'] as string | null,
  unit: r['unit'] as string | null,
  specimen: r['specimen'] as string | null,
  turnaroundHours: r['turnaround_hours'] as number | null,
  price: r['price'] as string | null,
});

export async function listItems(tx: TenantDb): Promise<ItemRow[]> {
  const found = await rows(
    tx,
    sql`SELECT i.*, pr.price,
               CASE WHEN i.kind = 'package' THEN
                 (SELECT count(*)::int FROM app.panel_components c
                   WHERE c.tenant_id = i.tenant_id AND c.panel_id = i.id AND c.ended_at IS NULL)
               END AS test_count
          FROM app.catalog_items i ${PRICE_NOW}
         ORDER BY upper(i.code)`,
  );
  return found.map((r) => ({
    id: r['id'] as string,
    ...shared(r),
    testCount: r['test_count'] as number | null,
    active: r['deactivated_at'] === null,
  }));
}

/** Low, high and the rest as the lab typed them: 4.0 stays 4.0. */
const RANGES = sql`coalesce((
  SELECT jsonb_agg(jsonb_build_object(
           'sex', r.sex, 'fromMonths', r.from_months, 'toMonths', r.to_months,
           'low', round(r.low, r.decimals)::text, 'high', round(r.high, r.decimals)::text,
           'veryLow', round(r.very_low, r.decimals)::text,
           'veryHigh', round(r.very_high, r.decimals)::text) ORDER BY r.sort_order)
    FROM app.reference_ranges r
   WHERE r.tenant_id = i.tenant_id AND r.catalog_item_id = i.id AND r.ended_at IS NULL), '[]')`;

export async function getItem(tx: TenantDb, id: string): Promise<Item | null> {
  const [r] = await rows(
    tx,
    sql`SELECT i.*, pr.price, pr.set_at, by.full_name AS set_by_name, ${RANGES} AS ranges,
               coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'code', t.code,
                                  'name', t.name, 'active', t.deactivated_at IS NULL)
                                  ORDER BY c.sort_order)
                  FROM app.panel_components c
                  JOIN app.catalog_items t ON t.tenant_id = c.tenant_id AND t.id = c.component_id
                 WHERE c.tenant_id = i.tenant_id AND c.panel_id = i.id AND c.ended_at IS NULL),
                 '[]') AS tests,
               coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'code', t.code,
                                  'name', t.name) ORDER BY upper(t.code))
                  FROM app.panel_components c
                  JOIN app.catalog_items t ON t.tenant_id = c.tenant_id AND t.id = c.panel_id
                 WHERE c.tenant_id = i.tenant_id AND c.component_id = i.id
                   AND c.ended_at IS NULL AND t.deactivated_at IS NULL), '[]') AS in_packages
          FROM app.catalog_items i ${PRICE_NOW}
          LEFT JOIN identity.lab_member_profiles() by ON by.user_id = pr.set_by
         WHERE i.id = ${id}`,
  );
  if (!r) return null;
  return {
    id: r['id'] as string,
    ...shared(r),
    explanation: r['explanation'] as string | null,
    priceSet:
      r['set_at'] === null
        ? null
        : { at: new Date(r['set_at'] as string | Date), by: r['set_by_name'] as string | null },
    ranges: r['ranges'] as Range[],
    tests: r['tests'] as Item['tests'],
    inPackages: r['in_packages'] as ItemName[],
    active: r['deactivated_at'] === null,
    version: r['version'] as number,
  };
}

/** Which of these are active tests of the lab. Held, so none is made inactive meanwhile. */
export async function activeTests(tx: TenantDb, ids: readonly string[]): Promise<Set<string>> {
  const found = await rows(
    tx,
    sql`SELECT i.id FROM app.catalog_items i
         WHERE i.id IN (SELECT x::uuid FROM jsonb_array_elements_text${uuids(ids)} x)
           AND i.kind <> 'package' AND i.deactivated_at IS NULL
         ORDER BY i.id FOR SHARE`,
  );
  return new Set(found.map((r) => r['id'] as string));
}

/** One bench test as an order keeps it, whatever the catalogue says later (REQ-CAT-05). */
export interface OrderableTest extends Omit<Shared, 'price' | 'specimen'> {
  readonly id: string;
  readonly explanation: string | null;
  readonly ranges: readonly Range[];
}
export interface Orderable {
  readonly code: string;
  readonly name: string;
  readonly isPackage: boolean;
  readonly price: string | null;
  /** What goes to the bench: the test itself, or the tests in the package, in order. */
  readonly tests: readonly OrderableTest[];
}

/**
 * The active ones of these tests and packages, to order now. Held until the
 * transaction ends: a save in the catalogue waits, so the price and the tests are
 * still these when the order is saved.
 */
export async function orderable(
  tx: TenantDb,
  ids: readonly string[],
): Promise<Map<string, Orderable>> {
  const hold = (which: SQL) =>
    tx.execute(sql`SELECT i.id FROM app.catalog_items i WHERE ${which} ORDER BY i.id FOR SHARE`);
  const picked = sql`(SELECT x::uuid FROM jsonb_array_elements_text${uuids(ids)} x)`;
  await hold(sql`i.id IN ${picked}`);
  // Only now, because a package can't change any more.
  const inside = sql`(SELECT c.component_id FROM app.panel_components c
                       WHERE c.panel_id IN ${picked} AND c.ended_at IS NULL)`;
  await hold(sql`i.id IN ${inside}`);
  const found = await rows(
    tx,
    sql`SELECT i.*, pr.price, ${RANGES} AS ranges,
               (SELECT jsonb_agg(c.component_id ORDER BY c.sort_order) FROM app.panel_components c
                 WHERE c.tenant_id = i.tenant_id AND c.panel_id = i.id AND c.ended_at IS NULL)
                 AS inside
          FROM app.catalog_items i ${PRICE_NOW}
         WHERE i.id IN ${picked} OR i.id IN ${inside}`,
  );
  const tests = new Map(
    found.map((r): [string, OrderableTest] => {
      const { code, name, kind, categoryId, subcategoryId, unit, turnaroundHours } = shared(r);
      const id = r['id'] as string;
      const test = { code, name, kind, categoryId, subcategoryId, unit, turnaroundHours };
      const explanation = r['explanation'] as string | null;
      return [id, { id, ...test, explanation, ranges: r['ranges'] as Range[] }];
    }),
  );
  return new Map(
    found
      .filter((r) => ids.includes(r['id'] as string) && r['deactivated_at'] === null)
      .map((r) => {
        const { id, code, name, kind, price } = { id: r['id'] as string, ...shared(r) };
        const isPackage = kind === 'package';
        const bench = isPackage ? ((r['inside'] ?? []) as string[]) : [id];
        const inOrder = bench.flatMap((t) => tests.get(t) ?? []);
        return [id, { code, name, isPackage, price, tests: inOrder }];
      }),
  );
}

/** True when it is another price than before. */
async function setPrice(tx: TenantDb, id: string, price: string | null): Promise<boolean> {
  // Nothing to write when it is the same, or when there never was one.
  const r = await tx.execute(
    sql`INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
        SELECT app.current_tenant_id(), ${id}, coalesce(now.number, 0) + 1,
               ${price}::numeric, app.current_user_id()
          FROM (SELECT 1) one
          LEFT JOIN LATERAL (SELECT number, amount FROM app.catalog_prices
                              WHERE catalog_item_id = ${id} ORDER BY number DESC LIMIT 1) now ON true
         WHERE now.amount IS DISTINCT FROM ${price}::numeric`,
  );
  return r.rowCount === 1;
}

const decimalsOf = (r: Range): number =>
  Math.max(...[r.low, r.high, r.veryLow, r.veryHigh].map((v) => v?.split('.')[1]?.length ?? 0));

async function setRanges(tx: TenantDb, id: string, ranges: readonly Range[]): Promise<void> {
  await tx.execute(
    sql`UPDATE app.reference_ranges SET ended_at = now()
         WHERE catalog_item_id = ${id} AND ended_at IS NULL`,
  );
  for (const [i, r] of ranges.entries()) {
    await tx.execute(
      sql`INSERT INTO app.reference_ranges (tenant_id, catalog_item_id, sex, from_months, to_months,
            low, high, very_low, very_high, decimals, sort_order)
          VALUES (app.current_tenant_id(), ${id}, ${r.sex}, ${r.fromMonths}, ${r.toMonths},
            ${r.low}, ${r.high}, ${r.veryLow}, ${r.veryHigh}, ${decimalsOf(r)}, ${i + 1})`,
    );
  }
}

async function setTests(tx: TenantDb, id: string, tests: readonly string[]): Promise<void> {
  await tx.execute(
    sql`UPDATE app.panel_components SET ended_at = now()
         WHERE panel_id = ${id} AND ended_at IS NULL`,
  );
  await tx.execute(
    sql`INSERT INTO app.panel_components (tenant_id, panel_id, component_id, sort_order)
        SELECT app.current_tenant_id(), ${id}, x.id::uuid, x.place
          FROM jsonb_array_elements_text${uuids(tests)} WITH ORDINALITY x (id, place)`,
  );
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const plain = (r: Range) => {
  // As it would come back, so saving without a change writes nothing.
  const places = decimalsOf(r);
  const v = (s: string | null) => (s === null ? null : Number(s).toFixed(places));
  return [r.sex, r.fromMonths, r.toMonths, v(r.low), v(r.high), v(r.veryLow), v(r.veryHigh)];
};

export async function addItem(tx: TenantDb, d: ItemDetails): Promise<string> {
  const [r] = await rows(
    tx,
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, kind, category_id, subcategory_id,
          unit, specimen, explanation, turnaround_hours, created_by)
        VALUES (app.current_tenant_id(), ${d.code}, ${d.name}, ${d.kind}, ${d.categoryId},
          ${d.subcategoryId}, ${d.unit}, ${d.specimen}, ${d.explanation}, ${d.turnaroundHours},
          app.current_user_id())
        RETURNING id`,
  );
  const id = r?.['id'] as string;
  if (d.ranges.length > 0) await setRanges(tx, id, d.ranges);
  if (d.tests.length > 0) await setTests(tx, id, d.tests);
  await setPrice(tx, id, d.price);
  return id;
}

// Import from a file (P1-04d, migration 0026) --------------------------------------------------

/** A test or package as an import needs to know it. */
export interface ImportTarget extends Shared {
  readonly id: string;
  readonly explanation: string | null;
  readonly hasRanges: boolean;
  readonly version: number;
}
export async function importTargets(tx: TenantDb): Promise<ImportTarget[]> {
  const found = await rows(
    tx,
    sql`SELECT i.*, pr.price,
               EXISTS (SELECT 1 FROM app.reference_ranges r
                        WHERE r.tenant_id = i.tenant_id AND r.catalog_item_id = i.id
                          AND r.ended_at IS NULL) AS has_ranges
          FROM app.catalog_items i ${PRICE_NOW} ORDER BY upper(i.code)`,
  );
  return found.map((r) => ({
    id: r['id'] as string,
    ...shared(r),
    explanation: r['explanation'] as string | null,
    hasRanges: r['has_ranges'] === true,
    version: r['version'] as number,
  }));
}

export type ImportDetails = Shared & Pick<ItemDetails, 'explanation'>;

/**
 * Adds and changes tests in a few statements, however many there are. null: one
 * of them changed since it was read, so the caller must undo everything.
 * Otherwise, how many of the updated ones got another price.
 */
export async function importItems(
  tx: TenantDb,
  adds: readonly (ImportDetails & { readonly id: string })[],
  updates: readonly (ImportDetails & { readonly id: string; readonly version: number })[],
): Promise<number | null> {
  const list = (items: readonly object[]): SQL =>
    sql`jsonb_to_recordset(${JSON.stringify(items)}::jsonb) AS r (id uuid, code text, name text,
          kind text, "categoryId" uuid, "subcategoryId" uuid, unit text, specimen text,
          explanation text, "turnaroundHours" integer, price numeric, version integer)`;
  await tx.execute(
    sql`INSERT INTO app.catalog_items (id, tenant_id, code, name, kind, category_id,
          subcategory_id, unit, specimen, explanation, turnaround_hours, created_by)
        SELECT r.id, app.current_tenant_id(), r.code, r.name, r.kind, r."categoryId",
               r."subcategoryId", r.unit, r.specimen, r.explanation, r."turnaroundHours",
               app.current_user_id()
          FROM ${list(adds)}`,
  );
  const changed = await tx.execute(
    sql`UPDATE app.catalog_items i
           SET code = r.code, name = r.name, kind = r.kind, category_id = r."categoryId",
               subcategory_id = r."subcategoryId", unit = r.unit, specimen = r.specimen,
               explanation = r.explanation, turnaround_hours = r."turnaroundHours",
               version = i.version + 1, updated_at = now()
          FROM ${list(updates)}
         WHERE i.id = r.id AND i.version = r.version`,
  );
  if (changed.rowCount !== updates.length) return null;
  // As setPrice(): only where it is another price than now.
  const priced = await rows(
    tx,
    sql`INSERT INTO app.catalog_prices (tenant_id, catalog_item_id, number, amount, set_by)
        SELECT app.current_tenant_id(), r.id, coalesce(now.number, 0) + 1, r.price,
               app.current_user_id()
          FROM ${list([...adds, ...updates])}
          LEFT JOIN LATERAL (SELECT p.number, p.amount FROM app.catalog_prices p
                              WHERE p.catalog_item_id = r.id
                              ORDER BY p.number DESC LIMIT 1) now ON true
         WHERE now.amount IS DISTINCT FROM r.price
        RETURNING catalog_item_id AS id`,
  );
  const existing = new Set(updates.map((u) => u.id));
  return priced.filter((p) => existing.has(p['id'] as string)).length;
}

/** That it happened. Also its one entry in the audit log. */
export const recordImport = (
  tx: TenantDb,
  o: { readonly fileName: string; readonly added: number; readonly updated: number },
) =>
  tx.execute(
    sql`INSERT INTO app.catalog_imports (tenant_id, file_name, added, updated, imported_by)
        VALUES (app.current_tenant_id(), ${o.fileName}, ${o.added}, ${o.updated},
                app.current_user_id())`,
  );

/** Takes the row first, so two saves come one after the other. False: it changed since. */
async function nextVersion(
  tx: TenantDb,
  id: string,
  version: number,
  set: SQL = sql``,
): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.catalog_items SET ${set} version = version + 1, updated_at = now()
         WHERE id = ${id} AND version = ${version}`,
  );
  return r.rowCount === 1;
}

/** before: the item as read in this transaction. */
export async function updateItem(
  tx: TenantDb,
  before: Item,
  d: ItemDetails,
  version: number,
): Promise<boolean> {
  const saved = await nextVersion(
    tx,
    before.id,
    version,
    sql`code = ${d.code}, name = ${d.name}, kind = ${d.kind}, category_id = ${d.categoryId},
        subcategory_id = ${d.subcategoryId}, unit = ${d.unit}, specimen = ${d.specimen},
        explanation = ${d.explanation}, turnaround_hours = ${d.turnaroundHours},`,
  );
  if (!saved) return false;
  if (!same(before.ranges.map(plain), d.ranges.map(plain))) {
    await setRanges(tx, before.id, d.ranges);
  }
  if (
    !same(
      before.tests.map((t) => t.id),
      d.tests,
    )
  ) {
    await setTests(tx, before.id, d.tests);
  }
  await setPrice(tx, before.id, d.price);
  return true;
}

export async function updatePrice(
  tx: TenantDb,
  id: string,
  price: string | null,
  version: number,
): Promise<'conflict' | 'same' | 'changed'> {
  if (!(await nextVersion(tx, id, version))) return 'conflict';
  return (await setPrice(tx, id, price)) ? 'changed' : 'same';
}

/**
 * True when Lab Admins should be emailed about this person's change of one price:
 * the first, then none for an hour (security/42). Every change is audited anyway.
 */
export const tellAboutPrice = (tx: TenantDb, labId: string): Promise<boolean> =>
  recordOnce(tx, { action: 'read.price_email_sent', labId, hours: 1 });

/** False when it already is, or isn't there. */
export async function setActive(tx: TenantDb, id: string, active: boolean): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.catalog_items
           SET deactivated_at = ${active ? sql`NULL` : sql`now()`}, version = version + 1,
               updated_at = now()
         WHERE id = ${id} AND deactivated_at IS ${active ? sql`NOT NULL` : sql`NULL`}`,
  );
  return r.rowCount === 1;
}
