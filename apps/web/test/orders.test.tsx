// @vitest-environment jsdom
// Ordering tests (W-06), the visit after it, and a patient's visits (W-04) against a
// fake API. REQ-ORD-01 to 05, 07, REQ-PRV-02, 03, REQ-PAT-08, SEC-C-51, D-36, D-87.
// Made-up people only.
import {
  getCatalog,
  getCatalogItem,
  getVisit,
  labContext,
  listRequestForms,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type getPatient,
  type listProviders,
  type RoleKey,
  type TENANT_STATUSES,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import type { Booking } from '../src/shared/data/bookings.js';
import type { Row } from '../src/shared/data/catalogue.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

// Drawing a picture needs a real browser: the browser test does that.
vi.mock('../src/shared/lib/photo.js', () => ({
  smallPhoto: (file: File) => Promise.resolve(file.name.endsWith('.jpg') ? 'SYNTH' : null),
}));

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TODAY = '2030-01-09';
const [PATIENT, BOOKING, VISIT] = [id(1), id(701), id(801)];
const [ONE, TWO, FREE, PACK, CAT] = [id(501), id(502), id(503), id(504), id(601)];
const [CLINIC, INSURER, OLD] = [id(301), id(302), id(303)];
const ORDER = `/patients/${PATIENT}/order`;
const POST = `POST ${LAB}/visits`;

const row = (itemId: string, code: string, over: Partial<Row> = {}): Row => ({
  id: itemId,
  code,
  name: `Synthetic ${code}`,
  kind: 'number',
  categoryId: CAT,
  subcategoryId: null,
  unit: null,
  specimen: 'Serum',
  turnaroundHours: 24,
  price: '100.00',
  testCount: null,
  active: true,
  ...over,
});
const items: readonly Row[] = [
  row(ONE, 'TST-1', { price: '1500.50' }),
  row(TWO, 'TST-2', { specimen: null }),
  row(FREE, 'TST-3', { price: null }),
  row(PACK, 'PKG-1', { kind: 'package', specimen: null, price: '2000.00', testCount: 2 }),
];
const stock = (rows: readonly Row[] = items) =>
  api.answer(
    getCatalog,
    {
      categories: [{ id: CAT, name: 'Synthetic', subcategories: [] }],
      items: [...rows],
      specimens: ['Serum', 'Urine'],
    },
    `${LAB}/catalog`,
  );
const pack: AnswerOf<typeof getCatalogItem> = {
  id: PACK,
  code: 'PKG-1',
  name: 'Synthetic PKG-1',
  kind: 'package',
  categoryId: CAT,
  subcategoryId: null,
  unit: null,
  specimen: null,
  explanation: null,
  turnaroundHours: null,
  price: '2000.00',
  priceSet: null,
  ranges: [],
  tests: [ONE, TWO].map((t, i) => ({
    id: t,
    code: `TST-${String(i + 1)}`,
    name: `Synthetic TST-${String(i + 1)}`,
    active: true,
  })),
  inPackages: [],
  active: true,
  version: 1,
};
const providers: AnswerOf<typeof listProviders>['data'] = [
  { id: CLINIC, name: 'Test Clinic', kind: 'clinic', termsDays: 30, active: true },
  { id: INSURER, name: 'Test Insurer', kind: 'insurance', termsDays: 60, active: true },
  { id: OLD, name: 'Test Old Clinic', kind: 'clinic', termsDays: 30, active: false },
];
const patient: AnswerOf<typeof getPatient> = {
  id: PATIENT,
  patientNumber: 'TST-0001',
  fullName: 'Test Patient 1',
  sex: 'other',
  dateOfBirth: '1990-01-01',
  age: { value: 40, unit: 'years', estimated: false },
  phone: '+254700000001',
  email: null,
  residence: 'Test Town',
  nextOfKin: null,
  identity: null,
  usualPayer: null,
  privacyNotice: { number: 1, givenAt: '2026-12-01T08:00:00.000Z' },
  registeredAt: '2026-12-01T08:00:00.000Z',
  registeredBy: null,
  deactivated: null,
  version: 1,
};

const booking: Booking = {
  id: BOOKING,
  patient: { id: PATIENT, patientNumber: 'TST-0001', fullName: 'Test Patient 1', active: true },
  date: TODAY,
  time: '07:45',
  status: 'arrived',
  tests: [
    { id: ONE, code: 'TST-1', name: 'Synthetic TST-1' },
    { id: FREE, code: 'TST-3', name: 'Synthetic TST-3' },
  ],
  notes: null,
  cancelReason: null,
  visitId: null,
  version: 2,
};
const visit: AnswerOf<typeof getVisit> = {
  id: VISIT,
  visitNumber: 'VIS-2030-0001',
  patient: { id: PATIENT, patientNumber: 'TST-0001', fullName: 'Test Patient 1' },
  bookingId: null,
  openedAt: '2030-01-09T05:00:00.000Z',
  openedBy: 'Test User',
  collected: { date: TODAY, time: '08:00' },
  requester: null,
  billTo: null,
  requestForm: null,
  orders: [
    {
      id: id(901),
      code: 'PKG-1',
      name: 'Synthetic PKG-1',
      isPackage: true,
      price: '2000.00',
      cancelled: null,
      started: false,
      tests: [
        { id: id(911), code: 'TST-1', name: 'Synthetic TST-1', specimen: 'Serum' },
        { id: id(912), code: 'TST-2', name: 'Synthetic TST-2', specimen: 'Urine' },
      ],
    },
  ],
  invoice: {
    id: id(921),
    invoiceNumber: 'INV-2030-0001',
    status: 'pending',
    issueDate: TODAY,
    dueDate: '2030-01-16',
    total: '2000.00',
    paid: '0.00',
  },
};
const bookings = (data: Booking[]) =>
  api.on(`GET ${LAB}/patients/${PATIENT}/bookings`, {
    body: { today: TODAY, now: '08:00', data },
  });
const usually = (over: object) =>
  api.on(`GET ${LAB}/patients/${PATIENT}`, { body: { ...patient, usualPayer: { providerId: INSURER, name: 'Test Insurer', kind: 'insurance', active: true, memberNumber: 'M-1', ...over } } }); // prettier-ignore
const saves = () => {
  api.on(POST, { status: 201, body: { id: VISIT } });
  api.answer(getVisit, visit, `${LAB}/visits/${VISIT}`);
};
/** The page, once everything on it is loaded. */
async function start(path = ORDER) {
  const router = open(path);
  await screen.findByText('TST-0001');
  await screen.findByRole('button', { name: 'Add Synthetic TST-1' }).catch(() => null);
  return router;
}
const confirmOrder = () => click('Confirm order');
const cart = () => within(screen.getByRole('region', { name: 'Cart' }));
const sent = () => api.calls(POST).map((c) => c.body);

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;

const watching = new Set<() => void>();
const screenOf = (width: number): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: (_: string, tell: () => void) => watching.add(tell),
    removeEventListener: (_: string, tell: () => void) => watching.delete(tell),
  }));
  for (const tell of watching) tell();
};
function open(path = '/bookings') {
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
function inLabAs(role: RoleKey, status: (typeof TENANT_STATUSES)[number] = 'active'): void {
  withLabs(api, labA);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status },
      membershipId: id(99),
      roles: [role],
      roleNames: USUAL_NAMES,
      permissions: [...permissionsOf([role])],
      grantableRoles: [],
      idleMinutes: 15,
      approvalsOff: false,
      lostDoctor: null,
    },
    `${LAB}/context`,
  );
}
const click = (name: string | RegExp, role = 'button') =>
  user.click(screen.getByRole(role, { name }));

// The page is loaded when first opened. Here first, so a busy computer can't make a test wait.
beforeAll(async () => {
  await import('../src/features/orders/order-page.js');
  await import('../src/features/orders/visit-page.js');
  await import('../src/features/orders/patient-visits.js');
  await import('../src/features/reports/visit-report.js');
});
beforeAll(async () => {
  await Promise.all([import('../src/features/patients/patient-page.js')]);
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  screenOf(1440);
  vi.useFakeTimers({ now: new Date(2030, 0, 9, 8), toFake: ['Date'] });
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  stock();
  api.on(`GET ${LAB}/visits/${VISIT}/report`, { body: { report: null } });
  api.answer(getCatalogItem, pack, `${LAB}/catalog/items/${PACK}`);
  bookings([]);
  api.on(`GET ${LAB}/providers`, { body: { data: providers } });
  api.on(`GET ${LAB}/patients/${PATIENT}`, { body: patient });
  user = userEvent.setup();
});
afterEach(() => {
  act(() => {
    clearToast();
    locked.set(false);
  });
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ordering tests (W-06)', () => {
  it('sends the cart once, with what the person saw, and shows the visit', async () => {
    inLabAs('receptionist');
    saves();
    const router = await start();
    expect(cart().getByText('0 items · 0 bench tests')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm order' }).disabled).toBe(true); // prettier-ignore
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'No price for Synthetic TST-3' }).disabled).toBe(true); // prettier-ignore
    await click('Add Synthetic TST-1');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Added Synthetic TST-1' }).disabled).toBe(true); // prettier-ignore
    expect(cart().getByText('1 item · 1 bench test')).toBeTruthy();
    expect(cart().getAllByText('KES 1,500.50')).toHaveLength(2);
    expect(cart().getByText(/^Confirming creates the invoice for this visit, due in 7 days/)).toBeTruthy(); // prettier-ignore
    await click('Self', 'checkbox');
    await confirmOrder();
    expect(await screen.findByRole('heading', { name: 'Order confirmed' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/l/test-lab-a/visits/${VISIT}`);
    expect(sent()).toEqual([
      {
        patientId: PATIENT,
        bookingId: null,
        requester: { kind: 'self' },
        collected: { date: TODAY, time: '08:00' },
        payment: { mode: 'cash' },
        items: [{ itemId: ONE, specimens: [{ testId: ONE, specimen: 'Serum' }] }],
        expectedTotal: '1500.50',
      },
    ]);
  });

  it('says what is missing, and goes to the first of it', async () => {
    inLabAs('receptionist');
    await start();
    await click('Add Synthetic TST-2');
    await confirmOrder();
    expect(screen.getByText('Say who asked for the tests, or tick Self.')).toBeTruthy();
    expect(screen.getByText('Choose a specimen.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Referred by'));
    expect(sent()).toEqual([]);
    await user.selectOptions(screen.getByLabelText('Specimen for Synthetic TST-2'), 'Urine');
    expect(screen.queryByText('Choose a specimen.')).toBeNull();
    await user.type(screen.getByLabelText('Referred by'), 'Test Doctor');
    expect(screen.queryByText(/^Say who asked/)).toBeNull();
  });

  it('asks for a specimen for each test of a package that has none', async () => {
    inLabAs('receptionist');
    saves();
    await start();
    await click('Add Synthetic PKG-1');
    expect(await screen.findByText('Package, 2 tests go to the bench')).toBeTruthy();
    expect(screen.getByText('Specimens: 1 kind')).toBeTruthy();
    await click('Self', 'checkbox');
    await confirmOrder();
    expect(screen.getByText('Choose a specimen for 1 test.')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Specimen for Synthetic TST-2'), 'Urine');
    expect(screen.getByText('Specimens: 2 kinds')).toBeTruthy();
    await confirmOrder();
    await screen.findByRole('heading', { name: 'Order confirmed' });
    expect(sent()).toMatchObject([
      {
        items: [
          {
            itemId: PACK,
            specimens: [
              { testId: ONE, specimen: 'Serum' },
              { testId: TWO, specimen: 'Urine' },
            ],
          },
        ],
        expectedTotal: '2000.00',
      },
    ]);
  });

  it('starts from how the patient usually pays, and keeps who asked apart (REQ-PRV-03)', async () => {
    inLabAs('receptionist');
    usually({});
    saves();
    await start();
    const billTo = screen.getByLabelText<HTMLSelectElement>('Bill to');
    expect(billTo.value).toBe(INSURER);
    expect(within(billTo).getByText('Test Insurer · Insurance · pays in 60 days')).toBeTruthy();
    expect(within(billTo).queryByText(/Old/)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Member number').value).toBe('M-1');
    expect(cart().getByText('Credit: billed to Test Insurer')).toBeTruthy();
    expect(screen.queryByLabelText(/^Don't share/)).toBeNull();

    await user.type(screen.getByLabelText('Referred by'), 'clin');
    await click('Pick Test Clinic');
    expect(screen.getByLabelText<HTMLInputElement>('Facility').value).toBe('Test Clinic');
    expect(billTo.value).toBe(INSURER);
    await click("Don't share results with Test Clinic", 'checkbox');
    await click('Add Synthetic TST-1');
    await confirmOrder();
    await screen.findByRole('heading', { name: 'Order confirmed' });
    expect(sent()).toMatchObject([
      {
        requester: { kind: 'provider', providerId: CLINIC, facility: 'Test Clinic' },
        payment: { mode: 'credit', providerId: INSURER, memberNumber: 'M-1', keepFromRequester: true }, // prettier-ignore
      },
    ]);
  });

  it("never takes one provider's member number to another", async () => {
    inLabAs('receptionist');
    usually({});
    await start();
    await user.selectOptions(screen.getByLabelText('Bill to'), CLINIC);
    expect(screen.getByLabelText<HTMLInputElement>('Member number').value).toBe('');
  });

  it('asks who pays when the usual provider is inactive', async () => {
    inLabAs('receptionist');
    usually({ providerId: OLD, name: 'Test Old Clinic', active: false });
    await start();
    await click('Self', 'checkbox');
    await click('Add Synthetic TST-1');
    await confirmOrder();
    expect(screen.getByText('Pick who pays.')).toBeTruthy();
    expect(sent()).toEqual([]);
  });

  it('shows new prices before anything is saved', async () => {
    inLabAs('receptionist');
    await start();
    await click('Self', 'checkbox');
    await click('Add Synthetic TST-1');
    api.on(POST, () => {
      stock(items.map((i) => (i.id === ONE ? { ...i, price: '1600.00' } : i)));
      return problem('ORDER_CHANGED');
    });
    await confirmOrder();
    expect(await screen.findByText('Prices changed for 1 test. New subtotal KES 1,600.')).toBeTruthy(); // prettier-ignore
    saves();
    await confirmOrder();
    await screen.findByRole('heading', { name: 'Order confirmed' });
    expect(sent()).toMatchObject([{ expectedTotal: '1500.50' }, { expectedTotal: '1600.00' }]);
  });

  it('sends the same again after a lost answer, whatever the clock says by then', async () => {
    inLabAs('receptionist');
    await start();
    await click('Self', 'checkbox');
    await click('Add Synthetic TST-1');
    api.on(POST, problem('SERVICE_UNAVAILABLE'));
    await confirmOrder();
    expect(await screen.findByText("We couldn't confirm the order. Nothing was saved. Try again.")).toBeTruthy(); // prettier-ignore
    vi.setSystemTime(new Date(2030, 0, 9, 9));
    saves();
    await confirmOrder();
    await screen.findByRole('heading', { name: 'Order confirmed' });
    const [a, b] = api.calls(POST);
    expect(b?.body).toEqual(a?.body);
    expect(b?.headers['idempotency-key']).toBe(a?.headers['idempotency-key']);
  });

  it('keeps its key when the tablet is turned after a lost answer', async () => {
    inLabAs('receptionist');
    await start();
    await click('Self', 'checkbox');
    await click('Add Synthetic TST-1');
    api.on(POST, problem('SERVICE_UNAVAILABLE'));
    await confirmOrder();
    await screen.findByText(/^We couldn't confirm the order/);
    act(() => {
      screenOf(400);
    });
    expect(screen.queryByRole('region', { name: 'Cart' })).toBeNull();
    act(() => {
      screenOf(1440);
    });
    expect(screen.getByText(/^We couldn't confirm the order/)).toBeTruthy();
    saves();
    await confirmOrder();
    await screen.findByRole('heading', { name: 'Order confirmed' });
    const [a, b] = api.calls(POST).map((c) => c.headers['idempotency-key']);
    expect(a).toBeTruthy();
    expect(b).toBe(a);
  });

  it("puts the API's reasons next to their fields", async () => {
    inLabAs('receptionist');
    await start();
    await click('Self', 'checkbox');
    await click('Add Synthetic TST-1');
    api.on(
      POST,
      problem('VALIDATION_FAILED', {
        errors: [
          { pointer: '/body/collected', code: 'future', message: 'Pick a time up to now.' },
          { pointer: '/body/items/0', code: 'not_active', message: 'Pick an active test.' },
        ],
      }),
    );
    await confirmOrder();
    expect(await screen.findByText('Pick a time up to now.')).toBeTruthy();
    expect(cart().getByText('Pick an active test.')).toBeTruthy();
  });

  it('asks before typed work is lost', async () => {
    inLabAs('receptionist');
    const router = await start();
    await click('Add Synthetic TST-1');
    await click('Dashboard', 'link');
    expect(await screen.findByText('Leave without saving?')).toBeTruthy();
    await click('Keep typing');
    expect(router.state.location.pathname).toBe(`/l/test-lab-a${ORDER}`);
  });

  it('takes the patient off a locked shared computer, and keeps the cart (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    inLabAs('receptionist');
    usually({});
    await start();
    await click('Add Synthetic TST-1');
    act(() => {
      locked.set(true);
    });
    expect(screen.queryByText(/Test Patient|TST-0001/)).toBeNull();
    expect(document.body.innerHTML).not.toContain('M-1');
    expect(screen.queryByDisplayValue('M-1')).toBeNull();
    // The lock covers the page, so by text and not by role.
    expect(screen.getByText('1 item · 1 bench test')).toBeTruthy();
    // Loading it again may fail. The cart is still there after "Try again".
    api.on(`GET ${LAB}/patients/${PATIENT}`, problem('SERVICE_UNAVAILABLE'));
    // What was loaded leaves memory just after the lock.
    await act(() => new Promise((done) => setTimeout(done, 20)));
    act(() => {
      locked.set(false);
    });
    const again = await screen.findByRole('button', { name: 'Try again' });
    usually({});
    await user.click(again);
    expect(await screen.findByText('TST-0001')).toBeTruthy();
    expect(cart().getByText('1 item · 1 bench test')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Member number').value).toBe('M-1');
  });

  it('is not for phones, or for who may not order (D-36)', async () => {
    inLabAs('receptionist');
    screenOf(400);
    open(ORDER);
    expect(await screen.findByText(/^Ordering tests needs a bigger screen/)).toBeTruthy();
    cleanup();
    screenOf(1440);
    inLabAs('finance_officer');
    open(ORDER);
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Order tests' })).toBeNull();
    });
  });
});

describe('the request form (D-105)', () => {
  const FORM = `${LAB}/visits/${VISIT}/request-form`;
  const pick = (name: string) =>
    user.upload(
      screen.getByLabelText('Photo of the request form'),
      new File(['synthetic'], name, { type: 'image/jpeg' }),
    );
  const ready = async () => {
    const router = await start();
    await click('Self', 'checkbox');
    await click('Add Synthetic TST-1');
    return router;
  };

  it('goes out after the order is saved, and only then', async () => {
    inLabAs('receptionist');
    saves();
    await ready();
    await pick('broken.png.jpeg');
    expect(await screen.findByText('Choose a JPG or PNG photo.')).toBeTruthy();
    await pick('form.jpg');
    expect(await screen.findByText('form.jpg')).toBeTruthy();
    expect(screen.queryByText('Choose a JPG or PNG photo.')).toBeNull();
    await click('View the request form');
    expect(screen.getByAltText<HTMLImageElement>('The paper request').src).toBe('data:image/jpeg;base64,SYNTH'); // prettier-ignore
    await click('Zoom in');
    await click('Zoom out');
    await click('Close');
    expect(api.calls(`PUT ${FORM}`)).toHaveLength(0);
    api.on(`PUT ${FORM}`, () => {
      expect(sent()).toHaveLength(1);
      return { status: 204 };
    });
    await confirmOrder();
    await screen.findByRole('heading', { name: 'Order confirmed' });
    expect(api.calls(`PUT ${FORM}`).map((c) => c.body)).toEqual([{ image: 'SYNTH' }]);
    expect(screen.queryByText(/^The order is saved, but/)).toBeNull();
  });

  it('never costs the order, and says when it was not saved', async () => {
    inLabAs('receptionist');
    saves();
    await ready();
    await pick('form.jpg');
    api.on(`PUT ${FORM}`, problem('SERVICE_UNAVAILABLE'));
    await confirmOrder();
    expect(await screen.findByText(/^The order is saved, but the photo/)).toBeTruthy();
    api.on(`PUT ${FORM}`, () => {
      api.answer(getVisit, { ...visit, requestForm: { addedAt: '2030-01-09T05:05:00.000Z', addedBy: 'Test User' } }, `${LAB}/visits/${VISIT}`); // prettier-ignore
      return { status: 204 };
    });
    await pick('form.jpg');
    expect(await screen.findByText(/^Added 9 Jan 2030, .* by Test User$/)).toBeTruthy();
    expect(screen.queryByText(/^The order is saved, but/)).toBeNull();
  });

  it('is taken off when a shared computer locks (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    inLabAs('receptionist');
    await start();
    await pick('form.jpg');
    await screen.findByText('form.jpg');
    act(() => {
      locked.set(true);
    });
    expect(screen.queryByText('form.jpg')).toBeNull();
    act(() => {
      locked.set(false);
    });
    expect(screen.getByText(/^The photo was taken off when the screen locked/)).toBeTruthy();
  });

  it('can be seen, and taken off, on the visit. Each look asks again', async () => {
    inLabAs('receptionist');
    const on = { ...visit, requestForm: { addedAt: '2030-01-09T05:05:00.000Z', addedBy: null } };
    api.answer(getVisit, on, `${LAB}/visits/${VISIT}`);
    api.on(`GET ${FORM}`, { body: { image: 'data:image/jpeg;base64,SYNTH' } });
    open(`/visits/${VISIT}`);
    for (const looks of [1, 2]) {
      await user.click(await screen.findByRole('button', { name: 'View request form' }));
      expect(await screen.findByAltText('The paper request')).toBeTruthy();
      await click('Close');
      expect(api.calls(`GET ${FORM}`)).toHaveLength(looks);
    }
    api.on(`DELETE ${FORM}`, () => {
      api.answer(getVisit, visit, `${LAB}/visits/${VISIT}`);
      return { status: 204 };
    });
    await click('Remove the request form');
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' })); // prettier-ignore
    expect(await screen.findByText('Request form removed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Attach photo' })).toBeTruthy();
  });

  it('is not opened by Finance, who only see that there is one', async () => {
    inLabAs('finance_officer');
    const on = { ...visit, requestForm: { addedAt: '2030-01-09T05:05:00.000Z', addedBy: null } };
    api.answer(getVisit, on, `${LAB}/visits/${VISIT}`);
    open(`/visits/${VISIT}`);
    expect(await screen.findByText(/^Added 9 Jan 2030/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /request form|photo/i })).toBeNull();
  });
});

describe('erasing a photo of another patient (D-116, SEC-C-78)', () => {
  const FORMS = `${LAB}/visits/${VISIT}/request-forms`;
  const ERASE = `POST ${LAB}/request-forms/${id(941)}/erase`;
  const LINK = 'Wrong patient? Erase photo';
  const on = {
    ...visit,
    requestForm: { addedAt: '2030-01-09T05:05:00.000Z', addedBy: 'Test User' },
  };
  const form = { id: id(941), addedAt: '2030-01-09T05:05:00.000Z', addedBy: 'Test User', removedAt: null, erased: null }; // prettier-ignore
  const forms = (data: AnswerOf<typeof listRequestForms>['data']) =>
    api.answer(listRequestForms, { data }, FORMS);
  const erased = { at: '2030-01-09T05:30:00.000Z', by: 'Test Admin', reason: 'Synthetic reason' };

  it('asks why, then for a fresh code, and says who erased it', async () => {
    inLabAs('lab_admin');
    const me = meAs('active', false);
    api.on('GET /me', { body: { ...me, user: { ...me.user, mfaEnabled: true } } });
    api.answer(getVisit, on, `${LAB}/visits/${VISIT}`);
    forms([form]);
    open(`/visits/${VISIT}`);
    await user.click(await screen.findByRole('button', { name: LINK }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Erase this photo for good?' }),
    );
    // How long the picture and its copies stay (security/48).
    expect(dialog.getByText(/Removed now\. Fully deleted within an hour\. Backup copies expire within 12 months\./)).toBeTruthy(); // prettier-ignore
    await user.click(dialog.getByRole('button', { name: 'Erase photo' }));
    expect(screen.getByText('Say why, in a few words.')).toBeTruthy();
    expect(api.calls(ERASE)).toEqual([]);
    await user.type(dialog.getByLabelText('Why?'), 'Synthetic reason');
    api.on(ERASE, problem('MFA_REQUIRED'));
    await user.click(dialog.getByRole('button', { name: 'Erase photo' }));
    expect(await screen.findByText(/^Erasing a photo needs a fresh code/)).toBeTruthy();
    await user.type(screen.getByLabelText('Code'), '123456');
    api.on('POST /auth/step-up', { body: { codesLeft: 8 } });
    api.on(ERASE, () => {
      api.answer(getVisit, visit, `${LAB}/visits/${VISIT}`);
      forms([{ ...form, removedAt: erased.at, erased }]);
      return { status: 204 };
    });
    await click('Confirm');
    expect(await screen.findByText(/^Photo erased 9 Jan 2030, .* by Test Admin: Synthetic reason$/)).toBeTruthy(); // prettier-ignore
    expect(api.calls(ERASE).map((c) => c.body)).toEqual([{ reason: 'Synthetic reason' }, { reason: 'Synthetic reason' }]); // prettier-ignore
    expect(screen.getByRole('button', { name: 'Attach photo' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: LINK })).toBeNull();
  });

  it('also offers one that was only taken off, and on a phone just says what happened', async () => {
    inLabAs('lab_admin');
    api.answer(getVisit, visit, `${LAB}/visits/${VISIT}`);
    forms([{ ...form, removedAt: '2030-01-09T05:20:00.000Z' }, { ...form, id: id(942), removedAt: erased.at, erased }]); // prettier-ignore
    open(`/visits/${VISIT}`);
    expect(await screen.findByText(/^Taken off 9 Jan 2030, .* still kept\. Added .* by Test User\.$/)).toBeTruthy(); // prettier-ignore
    expect(screen.getAllByRole('button', { name: /^Wrong patient/ })).toHaveLength(1);
    act(() => {
      screenOf(400);
    });
    expect(screen.queryByRole('button', { name: /^Wrong patient/ })).toBeNull();
    expect(screen.getByText(/^Photo erased/)).toBeTruthy();
  });

  it('is nothing anyone else is asked about', async () => {
    inLabAs('lab_manager');
    api.answer(getVisit, on, `${LAB}/visits/${VISIT}`);
    open(`/visits/${VISIT}`);
    await screen.findByText(/^Added 9 Jan 2030/);
    expect(screen.queryByRole('button', { name: LINK })).toBeNull();
    expect(api.calls(`GET ${FORMS}`)).toEqual([]);
  });
});

describe('from a booking (REQ-PAT-08)', () => {
  const FROM = `${ORDER}?booking=${BOOKING}`;
  it('has the booked tests in the cart, and says which it left out', async () => {
    inLabAs('receptionist');
    bookings([booking]);
    saves();
    open(FROM);
    expect(await screen.findByText('Visit opened from booking at 07:45')).toBeTruthy();
    expect(await screen.findByText('Booked 07:45, arrived')).toBeTruthy();
    expect(await screen.findByText("Booked, but it can't be ordered now: Synthetic TST-3.")).toBeTruthy(); // prettier-ignore
    expect(cart().getByText('1 item · 1 bench test')).toBeTruthy();
    await click('Self', 'checkbox');
    await confirmOrder();
    await screen.findByRole('heading', { name: 'Order confirmed' });
    expect(sent()).toMatchObject([{ bookingId: BOOKING, items: [{ itemId: ONE }] }]);
  });

  it.each([
    ['has a visit', { visitId: VISIT }, /^This booking already has a visit/],
    ['has not arrived', { status: 'scheduled' as const }, /^This booking isn't marked as arrived/],
  ])('says so when it %s', async (_, over, words) => {
    inLabAs('receptionist');
    bookings([{ ...booking, ...over }]);
    open(FROM);
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm order' })).toBeNull();
  });
});

describe('the visit after it', () => {
  it('shows the invoice, the total, the bench and the next booking', async () => {
    inLabAs('receptionist');
    saves();
    bookings([{ ...booking, status: 'scheduled', date: '2030-02-01' }]);
    open(`/visits/${VISIT}`);
    expect(await screen.findByText('INV-2030-0001')).toBeTruthy();
    // Opened later, so it doesn't look like a new order.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Visit VIS-2030-0001');
    expect(screen.getByText(/^Ordered 9 Jan 2030, \d\d:00 by Test User$/)).toBeTruthy();
    expect(screen.queryByText('Order confirmed')).toBeNull();
    expect(screen.getByText('Pending')).toBeTruthy();
    expect(screen.getByText('Due 16 Jan 2030')).toBeTruthy();
    expect(screen.getByText('2 tests')).toBeTruthy();
    expect(screen.getByText('From 1 cart item')).toBeTruthy();
    expect(await screen.findByText(/^Next booking: Fri 1 Feb, 07:45/)).toBeTruthy();
    expect(document.title).toBe('Visit · Laki Health');
  });

  it('says who pays on credit, and what the patient asked for (D-87)', async () => {
    inLabAs('receptionist');
    api.answer(
      getVisit,
      {
        ...visit,
        requester: { name: 'Test Clinic', providerId: CLINIC, facility: 'Test Clinic' },
        billTo: { providerId: INSURER, name: 'Test Insurer', kind: 'insurance', memberNumber: null, keepFromRequester: true }, // prettier-ignore
        invoice: { ...visit.invoice, dueDate: null },
      },
      `${LAB}/visits/${VISIT}`,
    );
    open(`/visits/${VISIT}`);
    expect(await screen.findByText('Billed to Test Insurer')).toBeTruthy();
    expect(screen.getByText('The patient asked not to share results with Test Clinic.')).toBeTruthy(); // prettier-ignore
    expect(screen.queryByText(/^Due/)).toBeNull();
  });

  describe('cancelling an order (REQ-ORD-06, D-114)', () => {
    const [pkg] = visit.orders;
    if (!pkg) throw new Error('no order');
    const single = {
      ...pkg,
      id: id(902),
      code: 'TST-3',
      name: 'Synthetic TST-3',
      isPackage: false,
      price: '100.00',
      tests: [{ id: id(913), code: 'TST-3', name: 'Synthetic TST-3', specimen: 'Serum' }],
    };
    const gone = { at: '2030-01-09T05:05:00.000Z', by: 'Test User', reason: 'Synthetic reason' };
    const two = { ...visit, orders: [pkg, single], invoice: { ...visit.invoice, total: '2100.00' } }; // prettier-ignore
    const after = { ...two, orders: [{ ...pkg, cancelled: gone }, single], invoice: { ...visit.invoice, total: '100.00' } }; // prettier-ignore
    const CANCEL = (order: string) => `POST ${LAB}/orders/${order}/cancel`;
    const shows = (v: typeof two) => api.answer(getVisit, v, `${LAB}/visits/${VISIT}`);

    it('asks why, takes it off the invoice and keeps the line', async () => {
      inLabAs('lab_technician');
      shows(two);
      open(`/visits/${VISIT}`);
      await user.click(await screen.findByRole('button', { name: 'Cancel Synthetic PKG-1' }));
      expect(screen.getByText(/^It comes off the invoice. All its tests are cancelled./)).toBeTruthy(); // prettier-ignore
      await click('Cancel order');
      expect(screen.getByText('Say why, in a few words.')).toBeTruthy();
      expect(api.calls(CANCEL(pkg.id))).toHaveLength(0);
      await user.type(screen.getByLabelText('Reason'), 'Synthetic reason');
      api.on(CANCEL(pkg.id), () => {
        shows(after);
        return { status: 204 };
      });
      await click('Cancel order');
      expect(await screen.findByText(/^Cancelled 9 Jan 2030, .* by Test User: Synthetic reason$/)).toBeTruthy(); // prettier-ignore
      expect(api.calls(CANCEL(pkg.id)).map((c) => c.body)).toEqual([{ reason: 'Synthetic reason' }]); // prettier-ignore
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByText('1 test')).toBeTruthy();
      expect(screen.getByText('From 1 cart item')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Cancel Synthetic PKG-1' })).toBeNull();
      // What is left is the last one.
      await click('Cancel Synthetic TST-3');
      expect(screen.getByText(/so the invoice is cancelled too/)).toBeTruthy();
    });

    it('is not offered once the bench has entered something for it', async () => {
      inLabAs('lab_technician');
      shows({ ...two, orders: [{ ...pkg, started: true }, single] });
      open(`/visits/${VISIT}`);
      expect(await screen.findByRole('button', { name: 'Cancel Synthetic TST-3' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Cancel Synthetic PKG-1' })).toBeNull();
    });

    it('hides it when a colleague entered a result meanwhile, and says why not', async () => {
      inLabAs('lab_technician');
      shows(two);
      open(`/visits/${VISIT}`);
      await user.click(await screen.findByRole('button', { name: 'Cancel Synthetic TST-3' }));
      await user.type(screen.getByLabelText('Reason'), 'Synthetic reason');
      api.on(CANCEL(single.id), () => {
        shows({ ...two, orders: [pkg, { ...single, started: true }] });
        return problem('ORDER_HAS_RESULTS');
      });
      await click('Cancel order');
      expect(await screen.findByText(/^This order already has results/)).toBeTruthy();
      await click('Keep it');
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Cancel Synthetic TST-3' })).toBeNull();
      });
    });

    it('warns who can read the reason, and says why not once a test has a result', async () => {
      inLabAs('lab_technician');
      shows(two);
      open(`/visits/${VISIT}`);
      await user.click(await screen.findByRole('button', { name: 'Cancel Synthetic TST-3' }));
      expect(screen.getByText("Finance can see this. Don't write clinical details.")).toBeTruthy();
      await user.type(screen.getByLabelText('Reason'), 'Synthetic reason');
      api.on(CANCEL(single.id), problem('ORDER_HAS_RESULTS'));
      await click('Cancel order');
      expect(await screen.findByText(/^This order already has results/)).toBeTruthy();
    });

    it('says why not when something is paid, and offers it to nobody then', async () => {
      inLabAs('lab_technician');
      shows(two);
      open(`/visits/${VISIT}`);
      await user.click(await screen.findByRole('button', { name: 'Cancel Synthetic TST-3' }));
      await user.type(screen.getByLabelText('Reason'), 'Synthetic reason');
      api.on(CANCEL(single.id), () => {
        shows({ ...two, invoice: { ...two.invoice, status: 'partially_paid', paid: '500.00' } });
        return problem('ORDER_PAID');
      });
      await click('Cancel order');
      expect(await screen.findByText(/Ask Finance to void the payment first/)).toBeTruthy();
      await click('Keep it');
      await screen.findByText('Partially paid');
      expect(screen.queryByRole('button', { name: /^Cancel / })).toBeNull();
    });

    it('leaves a visit with nothing on it: no labels, no "Order confirmed"', async () => {
      inLabAs('lab_technician');
      shows({ ...after, orders: [{ ...pkg, cancelled: gone }], invoice: { ...visit.invoice, status: 'cancelled', total: '0.00' } }); // prettier-ignore
      open(`/visits/${VISIT}`);
      expect(await screen.findByText('0 tests')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Download tube labels' })).toBeNull();
    });

    it.each([
      ['the front desk', 'receptionist', 'active', 1440],
      ['Finance', 'finance_officer', 'active', 1440],
      ['a lab that is suspended', 'lab_technician', 'suspended', 1440],
      ['a phone', 'lab_technician', 'active', 400],
    ] as const)('is not for %s', async (_, role, status, width) => {
      inLabAs(role, status);
      screenOf(width);
      shows(two);
      open(`/visits/${VISIT}`);
      expect(await screen.findByText('What was ordered')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Cancel / })).toBeNull();
    });
  });

  it("is in the patient's visits, with a way to order more", async () => {
    inLabAs('receptionist');
    api.on(`GET ${LAB}/patients/${PATIENT}/visits`, { body: { data: [visit] } });
    open(`/patients/${PATIENT}`);
    expect(await screen.findByText('VIS-2030-0001')).toBeTruthy();
    expect(screen.getByText('Synthetic PKG-1')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Order tests' }).getAttribute('href')).toBe(
      `/l/test-lab-a${ORDER}`,
    );
  });
});
