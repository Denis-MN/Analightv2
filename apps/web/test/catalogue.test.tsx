// @vitest-environment jsdom
// The catalogue (W-17) and its categories (W-18) against a fake API. REQ-CAT-01
// to 05, REQ-ACC-24, D-36, D-64, D-105. Made-up tests only (D-73).
import {
  checkCatalogImport,
  getCatalog,
  getCatalogItem,
  importCatalog,
  labContext,
  permissionsOf,
  USUAL_NAMES,
  USUAL_SPECIMENS,
  type Permission,
  type RoleKey,
  type TENANT_STATUSES,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import {
  find,
  kindLabel,
  priceLabel,
  type Catalogue,
  type Item,
  type Row,
} from '../src/shared/data/catalogue.js';
import { check, emptyTest, formOf, newRange } from '../src/features/catalogue/form.js';
import { fileProblem, plainName } from '../src/features/catalogue/import-sheet.js';
import { moveTo } from '../src/features/catalogue/order.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const URL_ = `/labs/${LAB_A}/catalog`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CAT_A, CAT_B, SUB_1, SUB_2] = [id(101), id(102), id(201), id(202)];

const row = (n: number, over: Partial<Row> = {}): Row => ({
  id: id(n),
  code: `TST-${String(n)}`,
  name: `Synthetic test ${String(n)}`,
  kind: 'number',
  categoryId: CAT_A,
  subcategoryId: null,
  unit: 'units/L',
  specimen: 'Serum',
  turnaroundHours: null,
  price: '1500.00',
  testCount: null,
  active: true,
  ...over,
});
const RANGE = {
  sex: null,
  fromMonths: 0,
  toMonths: null,
  low: '4.0',
  high: '11.0',
  veryLow: null,
  veryHigh: null,
};
const item = (over: Partial<Item> = {}): Item => ({
  id: id(1),
  code: 'TST-1',
  name: 'Synthetic test 1',
  kind: 'number',
  categoryId: CAT_A,
  subcategoryId: null,
  unit: 'units/L',
  specimen: 'Serum',
  explanation: null,
  turnaroundHours: null,
  price: '1500.00',
  priceSet: { at: '2026-12-01T08:00:00.000Z', by: 'Test User 2' },
  ranges: [RANGE],
  tests: [],
  inPackages: [],
  active: true,
  version: 4,
  ...over,
});
const catalogue = (items: Row[], over: Partial<Catalogue> = {}): Catalogue => ({
  categories: [
    {
      id: CAT_A,
      name: 'Synthetic A',
      subcategories: [
        { id: SUB_1, name: 'Sub one' },
        { id: SUB_2, name: 'Sub two' },
      ],
    },
    { id: CAT_B, name: 'Synthetic B', subcategories: [] },
  ],
  items,
  specimens: [...USUAL_SPECIMENS],
  ...over,
});
const ITEMS = [
  row(1),
  row(2, { categoryId: CAT_B, price: null, kind: 'binary', unit: null }),
  row(3, { active: false }),
  row(4, { kind: 'package', testCount: 2, unit: null, specimen: null }),
];

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;

function open(path = '/catalogue') {
  const client = makeClient();
  const history = createMemoryHistory({ initialEntries: [`/l/test-lab-a${path}`] });
  const router = makeRouter(client, history);
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
function inLabAs(
  role: RoleKey,
  extra: Permission[] = [],
  status: (typeof TENANT_STATUSES)[number] = 'active',
): void {
  withLabs(api, labA);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status },
      membershipId: id(99),
      roles: [role],
      roleNames: USUAL_NAMES,
      permissions: [...permissionsOf([role]), ...extra],
      grantableRoles: [],
      idleMinutes: 15,
      approvalsOff: false,
      lostDoctor: null,
    },
    `/labs/${LAB_A}/context`,
  );
}
/** A screen this many pixels wide. */
const screenOf = (px: number) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: px >= Number(/(\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
};
const has = (items = ITEMS, over: Partial<Catalogue> = {}) =>
  api.answer(getCatalog, catalogue(items, over), URL_);
const one = (over: Partial<Item> = {}) =>
  api.answer(getCatalogItem, item(over), `${URL_}/items/${id(1)}`);
const click = async (name: string | RegExp, role = 'button') =>
  user.click(await screen.findByRole(role, { name }));
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const retype = async (label: string, text: string) => {
  await user.clear(field(label));
  await user.type(field(label), text);
};
const SAVE = `PUT ${URL_}/items/${id(1)}`;

beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  user = userEvent.setup();
});
afterEach(() => {
  act(() => {
    clearToast();
    locked.set(false);
  });
  cleanup();
  vi.unstubAllGlobals();
});

describe('what is typed in the editor', () => {
  const good = { ...emptyTest(CAT_A), code: 'TST-9', name: 'Synthetic' };
  const errors = (change: object) => {
    const checked = check({ ...good, ...change });
    return checked.ok ? {} : checked.errors;
  };
  it.each([
    [{ code: ' ' }, 'code'],
    [{ name: '' }, 'name'],
    [{ categoryId: '' }, 'categoryId'],
    [{ price: 'lots' }, 'price'],
    [{ turnaround: '1.5' }, 'turnaroundHours'],
    [{ otherSpecimen: true }, 'specimen'],
    [{ kind: 'package' }, 'tests'],
    [{ ranges: [newRange()] }, 'ranges/0'],
    [{ ranges: [{ ...newRange(), low: 'x' }] }, 'ranges/0'],
    [{ ranges: [{ ...newRange(), low: '1', from: 'x' }] }, 'ranges/0'],
    [
      {
        ranges: [
          { ...newRange(), low: '1' },
          { ...newRange(), low: '2' },
        ],
      },
      'ranges/1',
    ],
  ])('%o is wrong at %s', (change, where) => {
    expect(Object.keys(errors(change))).toEqual([where]);
  });
  it('takes commas in a price, and ages in years', () => {
    const range = { ...newRange(), from: '12', to: '18', low: '1' };
    expect(check({ ...good, price: '1,500.5', ranges: [range] })).toMatchObject({
      ok: true,
      details: { price: '1500.50', ranges: [{ fromMonths: 144, toMonths: 216 }] },
    });
  });
  it('comes back the same as it was saved', () => {
    const ranges = [
      { ...RANGE, toMonths: 6 },
      { ...RANGE, sex: 'male' as const, fromMonths: 144 },
    ];
    const form = formOf(item({ ranges }));
    expect(form.ranges.map((r) => [r.from, r.to, r.ages])).toEqual([
      ['0', '6', 'months'],
      ['12', '', 'years'],
    ]);
    expect(check(form)).toMatchObject({ ok: true, details: { ranges, price: '1500.00' } });
  });
  it('sends nothing that belongs to another type', () => {
    const form = { ...formOf(item()), kind: 'text' as const };
    expect(check(form)).toMatchObject({ ok: true, details: { unit: null, ranges: [] } });
  });
});

describe('small parts', () => {
  it('writes prices and types', () => {
    expect(['0.00', '999.00', '1500.50', '1234567.00'].map(priceLabel)).toEqual(['KES 0', 'KES 999', 'KES 1,500.50', 'KES 1,234,567']); // prettier-ignore
    expect(kindLabel({ kind: 'number', unit: 'g' })).toBe('Number, g');
    expect(kindLabel({ kind: 'number', unit: null })).toBe('Number');
  });
  it('finds by code or name, every word', () => {
    const codes = (...a: [string, string | null, boolean]) => find(ITEMS, ...a).map((i) => i.code);
    expect(codes('synthetic 2', null, false)).toEqual(['TST-2']);
    expect(codes('tst-3', null, false)).toEqual([]);
    expect(codes('tst-3', null, true)).toEqual(['TST-3']);
    expect(codes('', CAT_B, false)).toEqual(['TST-2']);
  });
  it('moves only inside its own list', () => {
    const all = catalogue([]).categories;
    const sub = { categoryId: CAT_A, subcategoryId: SUB_1 };
    expect(moveTo(all, sub, 1)[0]?.subcategories.map((s) => s.id)).toEqual([SUB_2, SUB_1]);
    expect(moveTo(all, sub, 2)).toBe(all);
    expect(moveTo(all, sub, -1)).toBe(all);
    expect(moveTo(all, { categoryId: CAT_B, subcategoryId: null }, 0)[0]?.id).toBe(CAT_B);
  });
});

describe('the list (W-17)', () => {
  it('shows what each test is, and filters without asking again', async () => {
    inLabAs('lab_admin');
    has();
    open();
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByText('No price')).toBeTruthy();
    expect(within(table).getByText('Package of 2')).toBeTruthy();
    expect(within(table).getByText('Number, units/L')).toBeTruthy();
    await click('Synthetic B (1)');
    expect(screen.getByText('Showing 1 of 1 test')).toBeTruthy();
    await click('All tests (3)');
    await user.click(field('Show inactive'));
    expect(screen.getByText('Showing 4 of 4 tests')).toBeTruthy();
    await user.type(field('Search tests'), 'nothing');
    expect(await screen.findByText(/^No test matches "nothing"/)).toBeTruthy();
    expect(api.calls(`GET ${URL_}`)).toHaveLength(1);
  });

  it('shows a long catalogue a part at a time', async () => {
    inLabAs('lab_admin');
    has(Array.from({ length: 150 }, (_, i) => row(i + 1)));
    open();
    expect(await screen.findByText('Showing 100 of 150 tests')).toBeTruthy();
    await click('Show more');
    expect(screen.getByText('Showing 150 of 150 tests')).toBeTruthy();
  });

  it('starts with categories in a new lab', async () => {
    inLabAs('lab_admin', [], 'pending_review');
    has([], { categories: [] });
    open();
    await click('Add categories', 'link');
    expect(await screen.findByRole('heading', { name: 'Categories' })).toBeTruthy();
  });

  it('says so when it does not load', async () => {
    inLabAs('lab_admin');
    api.on(`GET ${URL_}`, problem('SERVICE_UNAVAILABLE'));
    open();
    await screen.findByRole('alert');
    has();
    await click('Try again');
    expect(await screen.findByRole('table')).toBeTruthy();
  });
});

describe('the editor (W-17)', () => {
  it('adds a test in the category on the screen', async () => {
    inLabAs('lab_admin');
    has();
    api.on(`POST ${URL_}/items`, { status: 201, body: item({ id: id(9), code: 'TST-9' }) });
    open();
    await click('Synthetic B (1)');
    await click('Add test');
    await user.type(field('Code'), 'TST-9');
    await user.type(field('Name'), 'Synthetic nine');
    await user.type(field('Price (KES)'), '1,500');
    await user.selectOptions(field('Default specimen'), 'Another one…');
    await user.type(field('Name of the specimen'), 'Synthetic fluid');
    await click('Add range');
    await user.type(field('Low'), '4.0');
    await click('Save test');
    expect(await screen.findByText('TST-9 added')).toBeTruthy();
    expect(api.calls(`POST ${URL_}/items`)[0]?.body).toMatchObject({
      code: 'TST-9',
      categoryId: CAT_B,
      specimen: 'Synthetic fluid',
      price: '1500.00',
      ranges: [{ ...RANGE, high: null }],
    });
    expect(screen.queryByLabelText('Code')).toBeNull();
  });

  it('marks what is wrong, and stays with the field being fixed', async () => {
    inLabAs('lab_admin');
    has();
    open();
    await click('Add test');
    await click('Save test');
    expect(document.activeElement).toBe(field('Code'));
    expect(screen.getByText('Enter the name of the test')).toBeTruthy();
    // Fixing the second one doesn't jump back to the first.
    await user.type(field('Name'), 'Synthetic name');
    expect(field('Name').value).toBe('Synthetic name');
    expect(document.activeElement).toBe(field('Name'));
    expect(api.calls(`POST ${URL_}/items`)).toHaveLength(0);
  });

  it('puts an answer from the API at its field', async () => {
    inLabAs('lab_admin');
    has();
    one();
    api.on(SAVE, problem('CATALOG_CODE_TAKEN'));
    open();
    await click('Synthetic test 1');
    await screen.findByText('Changed 1 Dec 2026 by Test User 2');
    await retype('Code', 'TST-2');
    await click('Save test');
    await waitFor(() => {
      expect(field('Code').getAttribute('aria-invalid')).toBe('true');
    });
    api.on(
      SAVE,
      problem('VALIDATION_FAILED', {
        errors: [{ pointer: '/body/ranges/0', code: 'overlap', message: 'Synthetic words.' }],
      }),
    );
    await click('Save test');
    expect(await screen.findByText('Synthetic words.')).toBeTruthy();
  });

  it("keeps what was typed when someone else saved first, on the newest one's version", async () => {
    inLabAs('lab_admin');
    has();
    one();
    api.on(SAVE, problem('VERSION_CONFLICT'));
    open();
    await click('Synthetic test 1');
    await screen.findByText(/^Changed/);
    await retype('Name', 'Typed name');
    one({ version: 5, unit: 'other units' });
    await click('Save test');
    await screen.findByText(/^Someone else changed this test/);
    expect([field('Name').value, field('Unit').value]).toEqual(['Typed name', 'other units']);
    api.on(SAVE, { body: item({ version: 6 }) });
    await click('Save test');
    await screen.findByText('TST-1 saved');
    expect(api.calls(SAVE).at(-1)?.body).toMatchObject({ version: 5, unit: 'other units' });
  });

  it('builds a package from active tests, never from packages', async () => {
    inLabAs('lab_admin');
    has();
    api.on(`POST ${URL_}/items`, { status: 201, body: item({ code: 'PKG-1' }) });
    open();
    await click('Add test');
    await user.type(field('Code'), 'PKG-1');
    await user.type(field('Name'), 'Synthetic package');
    await user.selectOptions(field('Category'), 'Synthetic A');
    await user.selectOptions(field('Result type'), 'Package of tests');
    expect(screen.queryByLabelText('Default specimen')).toBeNull();
    await user.type(field('Add a test'), 'tst');
    expect(screen.getAllByRole('button', { name: /^Add TST/ })).toHaveLength(2);
    await user.keyboard('{Enter}');
    await user.type(field('Add a test'), '2');
    await click('Add TST-2 Synthetic test 2');
    expect(screen.getByText('2 tests go to the bench')).toBeTruthy();
    await click('Remove Synthetic test 1');
    expect(api.calls(`POST ${URL_}/items`)).toHaveLength(0);
    await click('Save package');
    await screen.findByText('PKG-1 added');
    expect(api.calls(`POST ${URL_}/items`)[0]?.body).toMatchObject({ kind: 'package', tests: [id(2)] }); // prettier-ignore
  });

  it('makes a test inactive after a question, and says why it cannot (D-23)', async () => {
    inLabAs('lab_admin');
    has();
    one();
    const path = `POST ${URL_}/items/${id(1)}/deactivate`;
    api.on(path, problem('TEST_IN_PACKAGE'));
    open();
    await click('Synthetic test 1');
    const sure = async () => {
      await click('Make inactive');
      const asked = screen.getByRole('alertdialog');
      await user.click(within(asked).getByRole('button', { name: 'Make inactive' }));
    };
    await sure();
    expect(await screen.findByText(/Take it out of the package first/)).toBeTruthy();
    api.on(path, { body: item({ active: false }) });
    one({ active: false });
    await sure();
    expect(await screen.findByRole('button', { name: 'Make active' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
  });

  it('asks before typed work is lost, in the sheet and beside the list', async () => {
    screenOf(1440);
    inLabAs('lab_admin');
    has();
    one();
    api.answer(getCatalogItem, item({ id: id(2), name: 'Synthetic test 2' }), `${URL_}/items/${id(2)}`); // prettier-ignore
    open();
    await click('Synthetic test 1');
    const panel = await screen.findByRole('region', { name: 'Synthetic test 1' });
    await within(panel).findByLabelText('Name');
    await retype('Name', 'Typed');
    await click('Synthetic test 2');
    await click('Keep typing');
    expect(field('Name').value).toBe('Typed');
    // Leaving the page asks too.
    await click('Patients', 'link');
    await click('Keep typing');
    await click('Synthetic test 2');
    await click('Leave');
    expect(await screen.findByRole('region', { name: 'Synthetic test 2' })).toBeTruthy();
    cleanup();

    screenOf(1000);
    open();
    await click('Synthetic test 1');
    await screen.findByRole('dialog', { name: 'Synthetic test 1' });
    await user.type(await screen.findByLabelText('Name'), 'x');
    await click('Cancel');
    await click('Leave');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('importing a CSV file (REQ-CAT-06)', () => {
  const CHECK = `POST ${URL_}/import/check`;
  const IMPORT = `POST ${URL_}/import`;
  const FILE = new File(['synthetic'], 'synthetic.csv', { type: 'text/csv' });
  const line = (n: number, status: 'new' | 'update' | 'error' = 'new', message = '') => ({
    row: n + 1,
    code: `NEW-${String(n)}`,
    name: `Synthetic new ${String(n)}`,
    category: 'Synthetic A',
    price: '100',
    status,
    problems: message ? [{ column: 'price' as const, message }] : [],
  });
  const answers = (rows: ReturnType<typeof line>[]) => {
    const n = (status: string) => rows.filter((r) => r.status === status).length;
    api.answer(
      checkCatalogImport,
      { added: n('new'), updated: n('update'), wrong: n('error'), rows },
      `${URL_}/import/check`,
    );
  };
  const start = async () => {
    inLabAs('lab_admin');
    has();
    open();
    await click('Import CSV');
    return within(await screen.findByRole('dialog', { name: 'Import CSV' }));
  };
  const rowsShown = () =>
    within(screen.getByRole('table', { name: 'Rows of the file' }))
      .getAllByRole('row')
      .slice(1)
      .map((r) => within(r).getAllByRole('cell')[1]?.textContent);

  it('checks, asks for a fresh code, imports, and shows what came in', async () => {
    const me = meAs();
    api.on('GET /me', { body: { ...me, user: { ...me.user, mfaEnabled: true } } });
    const sheet = await start();
    expect(sheet.getByRole('link', { name: 'Download the template' }).getAttribute('href')).toMatch(
      /^data:text\/csv/,
    );
    await click('Check file');
    expect(sheet.getByRole('alert').textContent).toBe('Choose a CSV file first.');
    await user.upload(sheet.getByLabelText('CSV file'), FILE);
    expect(await sheet.findByText('synthetic.csv')).toBeTruthy();
    await user.click(sheet.getByLabelText('Update tests whose code already exists'));
    answers([line(1), line(2, 'update')]);
    // The API wants a fresh code first.
    api.on(IMPORT, problem('MFA_REQUIRED'));
    await click('Check file');
    await click('Import 2 tests');
    const file = btoa('synthetic');
    expect(api.calls(CHECK)[0]?.body).toEqual({ file, update: true });
    const code = within(await screen.findByRole('dialog', { name: "Confirm it's you" }));
    api.on('POST /auth/step-up', () => {
      api.answer(importCatalog, { added: 1, updated: 1, ids: [id(1), id(3)] }, `${URL_}/import`);
      return { body: { codesLeft: 8 } };
    });
    await user.type(code.getByLabelText('Code'), '123456');
    await user.click(code.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('1 test added, 1 updated.')).toBeTruthy();
    expect(api.calls(IMPORT).at(-1)?.body).toEqual({
      file,
      fileName: 'synthetic.csv',
      update: true,
      added: 1,
      updated: 1,
    });

    await click('See them');
    expect(await screen.findByText('Only the tests you just imported.')).toBeTruthy();
    // The inactive one too.
    expect(screen.getByText('Showing 2 of 2 tests')).toBeTruthy();
    await click('Show all tests');
    expect(await screen.findByText('Showing 3 of 3 tests')).toBeTruthy();
  });

  it('imports nothing while a row is wrong, and puts those first', async () => {
    const sheet = await start();
    await user.upload(sheet.getByLabelText('CSV file'), FILE);
    await sheet.findByText('synthetic.csv');
    answers([line(1), line(2, 'error', 'Price must be a number, like 1200'), line(3, 'update')]);
    await click('Check file');
    expect((await sheet.findByRole('alert')).textContent).toBe(
      'Fix the row with errors in your file, then choose it again. Nothing was saved.',
    );
    expect(sheet.getByText('Price must be a number, like 1200')).toBeTruthy();
    expect(rowsShown()).toEqual(['NEW-2', 'NEW-1', 'NEW-3']);
    expect(sheet.queryByRole('button', { name: /^Import/ })).toBeNull();
    await user.click(sheet.getByLabelText('Only rows with errors'));
    expect(rowsShown()).toEqual(['NEW-2']);
    await click('Choose another file');
    expect(await sheet.findByText('Drop a CSV file, or choose one.')).toBeTruthy();
  });

  it('says what is wrong with the file, and checks again when the catalogue changed', async () => {
    const sheet = await start();
    await user.upload(sheet.getByLabelText('CSV file'), FILE);
    await sheet.findByText('synthetic.csv');
    const message = 'The file is not saved as UTF-8.';
    const errors = [{ pointer: '/body/file', code: 'not_utf8', message }];
    api.on(CHECK, problem('VALIDATION_FAILED', { errors }));
    await click('Check file');
    expect((await sheet.findByRole('alert')).textContent).toBe(message);
    answers([line(1)]);
    api.on(IMPORT, problem('CATALOG_IMPORT_CHANGED'));
    await click('Check file');
    await click('Import 1 test');
    expect((await sheet.findByRole('alert')).textContent).toMatch(/Check it again/);
    // The file is still there.
    expect(sheet.getByText('synthetic.csv')).toBeTruthy();
    expect(sheet.getByRole('button', { name: 'Check file' })).toBeTruthy();
  });

  it('looks at the file before it is sent', () => {
    expect(fileProblem({ name: 'a.xlsx', size: 5 })).toMatch(/\.csv/);
    expect(fileProblem({ name: 'a.csv', size: 0 })).toMatch(/empty/);
    expect(fileProblem({ name: 'A.CSV', size: 1024 * 1024 + 1 })).toMatch(/1 MB/);
    expect(fileProblem({ name: 'A.CSV', size: 1024 * 1024 })).toBeNull();
    expect(plainName('a\u202eb\n.csv')).toBe('ab.csv');
    expect(plainName('\u200b')).toBe('file.csv');
    expect(plainName(`${'x'.repeat(200)}.csv`)).toHaveLength(120);
  });

  it.each([
    ['a Receptionist', 'receptionist', 'active', 1440],
    ['a Lab Manager', 'lab_manager', 'active', 1440],
    ['a suspended lab', 'lab_admin', 'suspended', 1440],
    ['a phone (D-36)', 'lab_admin', 'active', 375],
  ] as const)('is not there for %s', async (_, role, status, width) => {
    screenOf(width);
    inLabAs(role, [], status);
    has();
    open();
    expect(await screen.findByText('Synthetic test 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Import CSV' })).toBeNull();
  });
});

describe('who may change what', () => {
  const PRICE = `PUT ${URL_}/items/${id(1)}/price`;

  it('lets the extra permission change the price alone (REQ-ACC-24)', async () => {
    inLabAs('receptionist', ['catalog.manage']);
    has();
    one();
    api.on(PRICE, { body: item({ price: '1750.00', version: 5 }) });
    open();
    await click('Synthetic test 1');
    await screen.findByText('You can change the price. A Lab Admin changes the rest.');
    expect(screen.queryByRole('button', { name: /Add test|Make inactive|Add range/ })).toBeNull();
    for (const label of ['Code', 'Name', 'Category', 'Unit', 'Low', 'Result type']) {
      expect(field(label).disabled, label).toBe(true);
    }
    await retype('Price (KES)', 'x');
    await click('Save price');
    expect(screen.getByText('Enter an amount like 1500 or 1500.50')).toBeTruthy();
    await retype('Price (KES)', '1750');
    await click('Save price');
    await screen.findByText('Price saved');
    expect(api.calls(PRICE).map((c) => c.body)).toEqual([{ price: '1750', version: 4 }]);
  });

  it.each([
    ['another role', 'finance_officer', 'active', 1440],
    ['a suspended lab', 'lab_admin', 'suspended', 1440],
    ['a phone (D-36)', 'lab_admin', 'active', 375],
  ] as const)('only shows it to %s', async (_, role, status, px) => {
    screenOf(px);
    inLabAs(role, [], status);
    has();
    one();
    const router = open();
    await click('Synthetic test 1');
    await waitFor(() => {
      expect(field('Price (KES)').disabled).toBe(true);
    });
    expect(screen.queryByRole('button', { name: /^(Save|Add|Make|Remove)/ })).toBeNull();
    const [close] = screen.getAllByRole('button', { name: 'Close' });
    if (close) await user.click(close);
    await act(() => router.navigate({ to: '/l/$labSlug/catalogue/categories', params: { labSlug: 'test-lab-a' } })); // prettier-ignore
    expect(await screen.findByText('Sub one')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Add|Move|Rename)/ })).toBeNull();
  });
});

describe('categories (W-18)', () => {
  const ORDER = `PUT ${URL_}/order`;
  const names = () =>
    screen.getAllByRole('button', { name: /^Rename / }).map((b) => b.getAttribute('aria-label'));
  const ready = async () => {
    inLabAs('lab_admin');
    has();
    open('/catalogue/categories');
    await screen.findByText('Sub one');
  };
  const handle = (name: string) => screen.getByRole('button', { name: `Move ${name}` });

  it('moves one with the keyboard and saves the whole order', async () => {
    await ready();
    const [a, b] = catalogue([]).categories;
    api.on(ORDER, { body: { categories: [b, a] } });
    handle('Synthetic B').focus();
    await user.keyboard(' {ArrowUp}{ArrowUp}');
    expect(names()[0]).toBe('Rename Synthetic B');
    expect(api.calls(ORDER)).toHaveLength(0);
    await user.keyboard(' ');
    expect(await screen.findByText('Order saved')).toBeTruthy();
    expect(names()[0]).toBe('Rename Synthetic B');
    expect(api.calls(ORDER)[0]?.body).toEqual({
      categories: [
        { id: CAT_B, subcategories: [] },
        { id: CAT_A, subcategories: [SUB_1, SUB_2] },
      ],
    });
  });

  it('puts it back on Escape, and when someone else changed them', async () => {
    await ready();
    const before = names();
    handle('Sub two').focus();
    await user.keyboard(' {ArrowUp}{Escape}');
    expect(names()).toEqual(before);
    expect(api.calls(ORDER)).toHaveLength(0);
    api.on(ORDER, problem('VERSION_CONFLICT'));
    await user.keyboard(' {ArrowUp} ');
    expect(await screen.findByText(/^Someone else changed the categories/)).toBeTruthy();
    await waitFor(() => {
      expect(names()).toEqual(before);
    });
  });

  it('is dragged onto its own kind only', async () => {
    await ready();
    api.on(ORDER, { body: { categories: catalogue([]).categories } });
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    const over = (name: string) => screen.getByText(name).closest('li') as HTMLElement;
    // jsdom has no DragEvent, so the place of the mouse is added by hand.
    const dragOver = (name: string) => {
      const event = createEvent.dragOver(over(name), { dataTransfer });
      Object.defineProperty(event, 'clientY', { value: 0 });
      fireEvent(over(name), event);
    };
    fireEvent.dragStart(handle('Sub two'), { dataTransfer });
    dragOver('Synthetic B');
    expect(names()[2]).toBe('Rename Sub two');
    dragOver('Sub one');
    fireEvent.drop(over('Sub two'), { dataTransfer });
    await waitFor(() => {
      expect(api.calls(ORDER)[0]?.body).toMatchObject({
        categories: [{ subcategories: [SUB_2, SUB_1] }, {}],
      });
    });
  });

  it('adds and renames, and says when a name is taken', async () => {
    await ready();
    const add = `POST ${URL_}/categories`;
    api.on(add, problem('CATALOG_NAME_TAKEN'));
    await click('Add category');
    await click('Add');
    expect(screen.getByText('Enter a name, 60 characters at most')).toBeTruthy();
    await user.type(field('Name'), 'Synthetic A');
    await click('Add');
    expect(await screen.findByText(/already uses this name/)).toBeTruthy();
    api.on(add, { status: 201, body: { id: id(103), name: 'Synthetic D' } });
    await click('Add');
    await screen.findByText('Synthetic D added');

    api.on(`POST ${URL_}/categories/${CAT_B}/subcategories`, { status: 201, body: { id: id(203), name: 'Sub three' } }); // prettier-ignore
    await click('+ Add subcategory to Synthetic B');
    await user.type(field('Name'), 'Sub three');
    await click('Add');
    await screen.findByText('Sub three added');

    api.on(`PUT ${URL_}/subcategories/${SUB_1}`, { body: { id: SUB_1, name: 'Sub new' } });
    await click('Rename Sub one');
    await retype('Name', 'Sub new');
    await click('Rename');
    expect(await screen.findByText('Renamed to Sub new')).toBeTruthy();
  });
});
