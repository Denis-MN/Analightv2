// The lab's catalogue (P1-04a). REQ-CAT-01 to 05, REQ-LAB-02, REQ-LAB-03, D-47,
// D-64, D-105. Screens: W-17 and W-18.
//
// Field names avoid the words RESULT_FIELD looks for (roles.ts). Every role reads
// the catalogue, and nothing here is anyone's result.
import { z } from 'zod';
import { defineRoute } from './routes.js';
import { line, lines } from './text.js';

/** What is typed at the bench (REQ-LAB-02), or a package of tests. */
export const TEST_KINDS = ['number', 'binary', 'text', 'package'] as const;
export type TestKind = (typeof TEST_KINDS)[number];
/** Always offered. A lab adds its own by typing one (D-105). */
export const USUAL_SPECIMENS = [
  'Blood (EDTA)',
  'Serum',
  'Blood (fluoride)',
  'Urine',
  'Stool',
] as const;
/** 130 years, as for patients. */
export const MAX_AGE_MONTHS = 1560;
/** The catalogue is sent whole, so it has an end. */
export const CATALOG_LIMITS = { items: 2000, categories: 100, subcategories: 500 } as const;

const amount = z.string().regex(/^\d{1,10}\.\d{2}$/);
/** Kenya shillings: "1500", "1500.5" or "1500.00". Kept with two decimals. */
const price = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,2})?$/)
  .transform((s) => {
    const [whole = '0', cents = ''] = s.split('.');
    return `${whole.replace(/^0+(?=\d)/, '')}.${cents.padEnd(2, '0')}`;
  });

/** Text and not a number, so 4.0 stays 4.0. */
const limit = z.string().regex(/^-?\d{1,9}(\.\d{1,6})?$/);
const rangeFields = {
  /** null: everyone, and patients recorded as "Other" (D-64). */
  sex: z.enum(['female', 'male']).nullable(),
  fromMonths: z.number().int().min(0).max(MAX_AGE_MONTHS),
  /** Up to, not including. null: no end. */
  toMonths: z.number().int().min(1).max(MAX_AGE_MONTHS).nullable(),
  low: limit.nullable(),
  high: limit.nullable(),
  /** Below or above these a value is critical. */
  veryLow: limit.nullable(),
  veryHigh: limit.nullable(),
};
const range = z.strictObject(rangeFields);
export type TestRange = z.output<typeof range>;

export type RangeProblem = 'age_order' | 'no_limits' | 'limit_order' | 'overlap';

/** The first thing wrong with each range, by its place in the list. For the API and W-17. */
export function rangeProblems(ranges: readonly TestRange[]): Map<number, RangeProblem> {
  const found = new Map<number, RangeProblem>();
  ranges.forEach((r, i) => {
    const [veryLow, low, high, veryHigh] = [r.veryLow, r.low, r.high, r.veryHigh].map((v) =>
      v === null ? null : Number(v),
    ) as [number | null, number | null, number | null, number | null];
    const below = (a: number | null, b: number | null) => a === null || b === null || a < b;
    const upTo = (a: number | null, b: number | null) => a === null || b === null || a <= b;
    if (r.toMonths !== null && r.toMonths <= r.fromMonths) found.set(i, 'age_order');
    else if (low === null && high === null) found.set(i, 'no_limits');
    else if (
      !below(low, high) ||
      !upTo(veryLow, low) ||
      !upTo(high, veryHigh) ||
      !below(veryLow, high) ||
      !below(low, veryHigh) ||
      !below(veryLow, veryHigh)
    ) {
      found.set(i, 'limit_order');
    } else if (
      ranges
        .slice(0, i)
        .some(
          (o) =>
            o.sex === r.sex &&
            o.fromMonths < (r.toMonths ?? Infinity) &&
            r.fromMonths < (o.toMonths ?? Infinity),
        )
    ) {
      found.set(i, 'overlap');
    }
  });
  return found;
}

/**
 * The range for one patient (REQ-LAB-03): the one for their sex at that age, or
 * else everyone's. "Other" gets everyone's (D-64). null: no flag.
 */
export function rangeFor<R extends Pick<TestRange, 'sex' | 'fromMonths' | 'toMonths'>>(
  ranges: readonly R[],
  sex: 'female' | 'male' | 'other',
  ageMonths: number,
): R | null {
  const fits = ranges.filter(
    (r) => r.fromMonths <= ageMonths && (r.toMonths === null || ageMonths < r.toMonths),
  );
  return fits.find((r) => r.sex === sex) ?? fits.find((r) => r.sex === null) ?? null;
}

const details = {
  code: line(20),
  name: line(120),
  kind: z.enum(TEST_KINDS),
  categoryId: z.uuid(),
  subcategoryId: z.uuid().nullable(),
  /** Numbers only. */
  unit: line(30).nullable(),
  /** Filled in when it is ordered. Never on a package: its tests have their own. */
  specimen: line(60).nullable(),
  /** Printed on the report. */
  explanation: lines(40, 2000).nullable(),
  turnaroundHours: z.number().int().min(1).max(2160).nullable(),
  /** null: no price, so it can't be ordered. 0 is a price. */
  price: price.nullable(),
  /** Numbers only. */
  ranges: z.array(range).max(60),
  /** Packages only: the tests in it, in order. */
  tests: z.array(z.uuid()).max(100),
};

const named = z.strictObject({ id: z.uuid(), name: z.string() });
const itemName = z.strictObject({ id: z.uuid(), code: z.string(), name: z.string() });

const item = z.strictObject({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(TEST_KINDS),
  categoryId: z.uuid(),
  subcategoryId: z.uuid().nullable(),
  unit: z.string().nullable(),
  specimen: z.string().nullable(),
  explanation: z.string().nullable(),
  turnaroundHours: z.number().int().nullable(),
  price: amount.nullable(),
  /** Who last changed the price. null: it never had one. */
  priceSet: z.strictObject({ at: z.iso.datetime(), by: z.string().nullable() }).nullable(),
  ranges: z.array(z.strictObject(rangeFields)),
  tests: z.array(itemName.extend({ active: z.boolean() }).strict()),
  /** The active packages this test is in. */
  inPackages: z.array(itemName),
  active: z.boolean(),
  version: z.number().int(),
});

const catalog = z.strictObject({
  /** In the lab's own order, which is also the order on reports (REQ-CAT-03). */
  categories: z.array(named.extend({ subcategories: z.array(named) }).strict()),
  /** By code. Active and inactive. */
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      code: z.string(),
      name: z.string(),
      kind: z.enum(TEST_KINDS),
      categoryId: z.uuid(),
      subcategoryId: z.uuid().nullable(),
      unit: z.string().nullable(),
      specimen: z.string().nullable(),
      turnaroundHours: z.number().int().nullable(),
      price: amount.nullable(),
      /** How many tests a package sends to the bench. null: not a package. */
      testCount: z.number().int().nullable(),
      active: z.boolean(),
    }),
  ),
  /** The usual ones, then the ones this lab has used. */
  specimens: z.array(z.string()),
});

const CATALOG = '/labs/:labId/catalog';
const ITEM = `${CATALOG}/items/:itemId` as const;
const edit = { kind: 'lab', permission: 'catalog.edit' } as const;
const version = z.number().int().min(1);

export const getCatalog = defineRoute({
  id: 'getCatalog',
  method: 'GET',
  path: CATALOG,
  summary:
    'Every category, test and package of the lab, with the prices now. Whole, so a screen can search and filter it without asking again.',
  access: { kind: 'lab', permission: 'catalog.read' },
  response: catalog,
});

export const getCatalogItem = defineRoute({
  id: 'getCatalogItem',
  method: 'GET',
  path: ITEM,
  summary: 'One test or package, with its ranges, its tests and who last changed its price.',
  access: { kind: 'lab', permission: 'catalog.read' },
  response: item,
});

export const createCatalogItem = defineRoute({
  id: 'createCatalogItem',
  method: 'POST',
  path: `${CATALOG}/items`,
  summary: 'Adds a test or a package. The code is unique in this lab, in any case (REQ-CAT-01).',
  access: edit,
  body: z.strictObject(details),
  status: 201,
  response: item,
});

export const updateCatalogItem = defineRoute({
  id: 'updateCatalogItem',
  method: 'PUT',
  path: ITEM,
  summary:
    'Saves the whole editor at once. Old ranges, package members and prices are kept with when they ended. Orders keep what they had (REQ-CAT-05).',
  access: edit,
  body: z.strictObject({ ...details, version }),
  response: item,
});

export const setCatalogPrice = defineRoute({
  id: 'setCatalogPrice',
  method: 'PUT',
  path: `${ITEM}/price`,
  summary:
    'Changes the price and nothing else. The one catalogue change the "Edit catalogue prices" extra permission allows (REQ-ACC-24).',
  access: { kind: 'lab', permission: 'catalog.manage' },
  body: z.strictObject({ price: price.nullable(), version }),
  response: item,
});

export const deactivateCatalogItem = defineRoute({
  id: 'deactivateCatalogItem',
  method: 'POST',
  path: `${ITEM}/deactivate`,
  summary:
    'Takes it off the order screen. Refused while an active package holds it. Nothing is ever deleted (REQ-CAT-04, D-23).',
  access: edit,
  body: z.strictObject({}),
  response: item,
});

export const reactivateCatalogItem = defineRoute({
  id: 'reactivateCatalogItem',
  method: 'POST',
  path: `${ITEM}/reactivate`,
  summary: 'Puts it back. A package needs all its tests active first.',
  access: edit,
  body: z.strictObject({}),
  response: item,
});

const name = z.strictObject({ name: line(60) });

export const createCategory = defineRoute({
  id: 'createCategory',
  method: 'POST',
  path: `${CATALOG}/categories`,
  summary: 'Adds a category, last. Names are unique in this lab, in any case.',
  access: edit,
  body: name,
  status: 201,
  response: named,
});

export const renameCategory = defineRoute({
  id: 'renameCategory',
  method: 'PUT',
  path: `${CATALOG}/categories/:categoryId`,
  summary: 'Renames a category.',
  access: edit,
  body: name,
  response: named,
});

export const createSubcategory = defineRoute({
  id: 'createSubcategory',
  method: 'POST',
  path: `${CATALOG}/categories/:categoryId/subcategories`,
  summary: 'Adds a subcategory to a category, last.',
  access: edit,
  body: name,
  status: 201,
  response: named,
});

export const renameSubcategory = defineRoute({
  id: 'renameSubcategory',
  method: 'PUT',
  path: `${CATALOG}/subcategories/:subcategoryId`,
  summary: 'Renames a subcategory.',
  access: edit,
  body: name,
  response: named,
});

export const orderCategories = defineRoute({
  id: 'orderCategories',
  method: 'PUT',
  path: `${CATALOG}/order`,
  summary:
    'The order of every category and subcategory, on screens and reports (REQ-CAT-03). All of them, each under its own category, or it is refused as out of date.',
  access: edit,
  body: z.strictObject({
    categories: z
      .array(
        z.strictObject({
          id: z.uuid(),
          subcategories: z.array(z.uuid()).max(CATALOG_LIMITS.subcategories),
        }),
      )
      .max(CATALOG_LIMITS.categories),
  }),
  response: z.strictObject({ categories: catalog.shape.categories }),
});

export const CATALOG_ROUTES = [
  getCatalog,
  getCatalogItem,
  createCatalogItem,
  updateCatalogItem,
  setCatalogPrice,
  deactivateCatalogItem,
  reactivateCatalogItem,
  createCategory,
  renameCategory,
  createSubcategory,
  renameSubcategory,
  orderCategories,
] as const;
