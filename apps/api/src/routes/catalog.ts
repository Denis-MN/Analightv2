// The lab's catalogue (P1-04a). REQ-CAT-01 to 05, REQ-ACC-24.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  CATALOG_LIMITS,
  checkCatalogImport,
  createCatalogItem,
  createCategory,
  createSubcategory,
  deactivateCatalogItem,
  getCatalog,
  getCatalogItem,
  importCatalog,
  orderCategories,
  rangeProblems,
  reactivateCatalogItem,
  renameCategory,
  renameSubcategory,
  setCatalogPrice,
  updateCatalogItem,
  USUAL_SPECIMENS,
  type BodyOf,
  type FieldError,
  type RangeProblem,
  type ResponseOf,
} from '@labflow/contracts';
import { catalog, type TenantDb } from '@labflow/db';
import { ImportFileError, planImport, readImport, type ImportPlan } from '../catalog-import.js';
import { AppError } from '../http/errors.js';
import type { addRoute, LabContext, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { tellAdmins } from './tell-admins.js';

type Details = BodyOf<typeof createCatalogItem>;

const RANGE_WORDS: Readonly<Record<RangeProblem, string>> = {
  age_order: 'The age must go up.',
  no_limits: 'Enter a low or a high.',
  limit_order: 'The limits must go up.',
  overlap: 'This overlaps another range for the same sex.',
};

const lower = (s: string): string => s.toLowerCase();

/** The usual ones, then the lab's own. One spelling of each. */
export function specimenList(used: readonly (string | null)[]): string[] {
  const all = new Map<string, string>();
  for (const s of [...USUAL_SPECIMENS, ...used.filter((u) => u !== null).sort()]) {
    if (!all.has(lower(s))) all.set(lower(s), s);
  }
  return [...all.values()];
}

/** Turns what the database refused into an answer the person can act on. */
async function saving<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const why = catalog.catalogRefusal(error);
    if (why === 'code_taken') throw new AppError('CATALOG_CODE_TAKEN');
    if (why === 'name_taken') throw new AppError('CATALOG_NAME_TAKEN');
    throw error;
  }
}

export function registerCatalogRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  /** SEC-C-75. Which test when it is one, how many when a file was imported. Never how much. */
  const tellPrices = (
    db: TenantDb,
    me: LabContext,
    prices: number,
    item: Pick<catalog.Item, 'name' | 'code'> | null,
  ) =>
    tellAdmins(db, email, me, ({ by, ...rest }) => ({
      kind: 'prices_changed',
      ...rest,
      changedBy: by,
      prices,
      item: item && { name: item.name, code: item.code },
    }));
  const found = async (db: TenantDb, id: string): Promise<catalog.Item> => {
    const item = await catalog.getItem(db, id);
    if (!item) throw new AppError('NOT_FOUND');
    return item;
  };
  const view = async (db: TenantDb, id: string): Promise<ResponseOf<typeof getCatalogItem>> => {
    const { priceSet, ...item } = await found(db, id);
    return {
      ...item,
      ranges: [...item.ranges],
      tests: [...item.tests],
      inPackages: [...item.inPackages],
      priceSet: priceSet && { at: priceSet.at.toISOString(), by: priceSet.by },
    };
  };
  const categories = async (db: TenantDb) =>
    (await catalog.getCategories(db)).map((c) => ({ ...c, subcategories: [...c.subcategories] }));

  /** What the shape alone can't tell. Gives back the details as they are saved. */
  async function checked(db: TenantDb, d: Details): Promise<Details> {
    const errors: FieldError[] = [];
    const wrong = (field: string, code: string, message: string) =>
      errors.push({ pointer: `/body/${field}`, code, message });

    const category = (await catalog.getCategories(db)).find((c) => c.id === d.categoryId);
    if (!category) wrong('categoryId', 'unknown', 'Pick a category.');
    else if (
      d.subcategoryId !== null &&
      !category.subcategories.some((s) => s.id === d.subcategoryId)
    ) {
      wrong('subcategoryId', 'unknown', 'Pick a subcategory of this category.');
    }
    if (d.kind !== 'number') {
      if (d.unit !== null) wrong('unit', 'not_a_number', 'Only a number has a unit.');
      if (d.ranges.length > 0) wrong('ranges', 'not_a_number', 'Only a number has ranges.');
    }
    for (const [i, problem] of rangeProblems(d.ranges)) {
      wrong(`ranges/${String(i)}`, problem, RANGE_WORDS[problem]);
    }
    if (d.kind === 'package') {
      if (d.specimen !== null) wrong('specimen', 'package', 'Each test keeps its own specimen.');
      if (d.tests.length === 0) wrong('tests', 'required', 'Add at least one test.');
      const active = await catalog.activeTests(db, d.tests);
      d.tests.forEach((id, i) => {
        if (d.tests.indexOf(id) < i) wrong(`tests/${String(i)}`, 'twice', 'Already in it.');
        else if (!active.has(id)) {
          wrong(`tests/${String(i)}`, 'not_active', 'Only active tests can be in a package.');
        }
      });
    } else if (d.tests.length > 0) wrong('tests', 'not_a_package', 'Only a package has tests.');
    if (errors.length > 0) throw new AppError('VALIDATION_FAILED', errors);

    if (d.specimen === null) return d;
    const typed = lower(d.specimen);
    const known = specimenList((await catalog.listItems(db)).map((i) => i.specimen));
    return { ...d, specimen: known.find((s) => lower(s) === typed) ?? d.specimen };
  }

  // The whole catalogue (W-17) ---------------------------------------------------------------
  add(app, deps, getCatalog, async ({ db }) => {
    const items = await catalog.listItems(db);
    return {
      categories: await categories(db),
      items,
      specimens: specimenList(items.map((i) => i.specimen)),
    };
  });
  add(app, deps, getCatalogItem, ({ db, params }) => view(db, params.itemId));

  // Tests and packages -------------------------------------------------------------------------
  add(app, deps, createCatalogItem, async ({ db, body }) => {
    if ((await catalog.listItems(db)).length >= CATALOG_LIMITS.items) {
      throw new AppError('CATALOG_FULL');
    }
    const details = await checked(db, body);
    return view(db, await saving(() => catalog.addItem(db, details)));
  });

  add(app, deps, updateCatalogItem, async ({ db, params, body }) => {
    const { version, ...sent } = body;
    const before = await found(db, params.itemId);
    if ((sent.kind === 'package') !== (before.kind === 'package')) {
      throw new AppError('VALIDATION_FAILED', [
        {
          pointer: '/body/kind',
          code: 'fixed',
          message: "A test can't become a package, or a package a test. Add a new one.",
        },
      ]);
    }
    const details = await checked(db, sent);
    if (!(await saving(() => catalog.updateItem(db, before, details, version)))) {
      throw new AppError('VERSION_CONFLICT');
    }
    return view(db, params.itemId);
  });

  add(app, deps, setCatalogPrice, async ({ db, params, body, lab }) => {
    const item = await found(db, params.itemId);
    const done = await catalog.updatePrice(db, params.itemId, body.price, body.version);
    if (done === 'conflict') throw new AppError('VERSION_CONFLICT');
    // A Lab Admin's own change is only audited, and so is anyone's next one within the hour.
    if (
      done === 'changed' &&
      !lab.roles.has('lab_admin') &&
      (await catalog.tellAboutPrice(db, params.labId))
    ) {
      await tellPrices(db, lab, 1, item);
    }
    return view(db, params.itemId);
  });

  add(app, deps, deactivateCatalogItem, async ({ db, params }) => {
    const done = await catalog.setActive(db, params.itemId, false);
    const now = await view(db, params.itemId);
    if (!done) throw new AppError('CATALOG_STATE_CONFLICT');
    // Looked at after the change: a package being saved right now is waited for.
    if (now.inPackages.length > 0) throw new AppError('TEST_IN_PACKAGE');
    return now;
  });

  add(app, deps, reactivateCatalogItem, async ({ db, params }) => {
    const done = await catalog.setActive(db, params.itemId, true);
    const now = await view(db, params.itemId);
    if (!done) throw new AppError('CATALOG_STATE_CONFLICT');
    const active = await catalog.activeTests(
      db,
      now.tests.map((t) => t.id),
    );
    if (now.tests.some((t) => !active.has(t.id))) throw new AppError('PACKAGE_TEST_INACTIVE');
    return now;
  });

  // Import from a file (REQ-CAT-06) -------------------------------------------------------------
  const plan = async (
    db: TenantDb,
    body: { readonly file: string; readonly update: boolean },
  ): Promise<ImportPlan> => {
    const refuse = (code: string, message: string) =>
      new AppError('VALIDATION_FAILED', [{ pointer: '/body/file', code, message }]);
    let rows: ReturnType<typeof readImport>;
    try {
      rows = readImport(Buffer.from(body.file, 'base64'));
    } catch (error) {
      if (error instanceof ImportFileError) throw refuse(error.code, error.message);
      throw error;
    }
    const items = await catalog.importTargets(db);
    const made = planImport(rows, body.update, {
      items,
      categories: await catalog.getCategories(db),
      specimens: specimenList(items.map((i) => i.specimen)),
    });
    if (items.length + made.adds.length > CATALOG_LIMITS.items) {
      throw refuse(
        'full',
        `Your catalogue holds ${String(items.length)} tests and packages, and can hold ${CATALOG_LIMITS.items.toLocaleString('en-GB')}. This file has too many new ones.`,
      );
    }
    return made;
  };
  add(app, deps, checkCatalogImport, async ({ db, body }) => (await plan(db, body)).answer);
  add(app, deps, importCatalog, async ({ db, body, lab }) => {
    const { answer, adds, updates } = await plan(db, body);
    const { added, updated, wrong } = answer;
    // Only what the person was shown is saved, and never a part of it.
    if (wrong > 0 || added !== body.added || updated !== body.updated) {
      throw new AppError('CATALOG_IMPORT_CHANGED');
    }
    const fresh = adds.map((item) => ({ ...item, id: randomUUID() }));
    let prices: number | null;
    try {
      prices = await catalog.importItems(db, fresh, updates);
    } catch (error) {
      // Someone added a test with one of these codes at the same moment.
      if (catalog.catalogRefusal(error) === null) throw error;
      prices = null;
    }
    if (prices === null) throw new AppError('CATALOG_IMPORT_CHANGED');
    await catalog.recordImport(db, { fileName: body.fileName, added, updated });
    if (prices > 0) await tellPrices(db, lab, prices, null);
    return { added, updated, ids: [...fresh, ...updates].map((i) => i.id) };
  });

  // Categories (W-18) ----------------------------------------------------------------------------
  add(app, deps, createCategory, async ({ db, body }) => {
    if ((await catalog.getCategories(db)).length >= CATALOG_LIMITS.categories) {
      throw new AppError('CATALOG_FULL');
    }
    return saving(() => catalog.addCategory(db, body.name));
  });
  add(app, deps, createSubcategory, async ({ db, params, body }) => {
    const all = await catalog.getCategories(db);
    if (!all.some((c) => c.id === params.categoryId)) throw new AppError('NOT_FOUND');
    if (all.flatMap((c) => c.subcategories).length >= CATALOG_LIMITS.subcategories) {
      throw new AppError('CATALOG_FULL');
    }
    return saving(() => catalog.addSubcategory(db, params.categoryId, body.name));
  });
  const renamed = async (
    db: TenantDb,
    what: 'test_categories' | 'test_subcategories',
    id: string,
    name: string,
  ) => {
    if (!(await saving(() => catalog.rename(db, what, id, name)))) throw new AppError('NOT_FOUND');
    return { id, name };
  };
  add(app, deps, renameCategory, ({ db, params, body }) =>
    renamed(db, 'test_categories', params.categoryId, body.name),
  );
  add(app, deps, renameSubcategory, ({ db, params, body }) =>
    renamed(db, 'test_subcategories', params.subcategoryId, body.name),
  );
  add(app, deps, orderCategories, async ({ db, body }) => {
    const shape = (list: readonly { id: string; subcategories: readonly string[] }[]) =>
      list
        .map((c) => `${c.id}:${[...c.subcategories].sort().join()}`)
        .sort()
        .join('|');
    const now = (await catalog.getCategories(db)).map((c) => ({
      id: c.id,
      subcategories: c.subcategories.map((s) => s.id),
    }));
    // Someone added or moved one since the page was opened.
    if (shape(now) !== shape(body.categories)) throw new AppError('VERSION_CONFLICT');
    await catalog.setOrder(db, body.categories);
    return { categories: await categories(db) };
  });
}
