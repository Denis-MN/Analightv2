// @vitest-environment jsdom
// Bookings (W-05), a patient's bookings (W-04) and the menu on phones (S-01)
// against a fake API. REQ-PAT-07, REQ-PAT-08, SEC-C-51, D-36. Made-up people only.
import {
  getCatalog,
  labContext,
  myLabs,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type getPatient,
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
import {
  addDays,
  dayTitle,
  mondayOf,
  nextBooking,
  sumOf,
  weekOf,
  type Booking,
} from '../src/shared/data/bookings.js';
import { check, EMPTY, errorsFrom } from '../src/features/bookings/booking-form.js';
import { phoneItems } from '../src/features/workspace/phone-bar.js';
import { NAV_ITEMS } from '../src/features/workspace/navigation.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, labB, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TODAY = '2030-01-09'; // a Wednesday
const PATIENT = id(1);
const [TEST_1, TEST_2, CAT] = [id(501), id(502), id(601)];

const booking = (n: number, over: Partial<Booking> = {}): Booking => ({
  id: id(700 + n),
  patient: { id: id(n), patientNumber: `TST-000${String(n)}`, fullName: `Test Patient ${String(n)}`, active: true }, // prettier-ignore
  date: TODAY,
  time: `0${String(n)}:30`,
  status: 'scheduled',
  tests: [],
  notes: null,
  cancelReason: null,
  visitId: null,
  version: 1,
  ...over,
});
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

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;

const screenOf = (width: number): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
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
const days = (from: string, to: string, data: Booking[]) =>
  api.on(`GET ${LAB}/bookings?from=${from}&to=${to}`, { body: { today: TODAY, now: '08:00', data } }); // prettier-ignore
const today = (data: Booking[]) => days(TODAY, TODAY, data);
const click = (name: string | RegExp, role = 'button') =>
  user.click(screen.getByRole(role, { name }));
const fill = async (label: string, text: string) => {
  const field = screen.getByLabelText(label);
  await user.clear(field);
  await user.type(field, text);
};

// The page is loaded when first opened. Here first, so a busy computer can't make a test wait.
beforeAll(() => import('../src/features/bookings/bookings-page.js'));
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
  api.answer(
    getCatalog,
    {
      categories: [{ id: CAT, name: 'Synthetic', subcategories: [] }],
      items: [TEST_1, TEST_2].map((test, i) => ({
        id: test,
        code: `TST-${String(i + 1)}`,
        name: `Synthetic test ${String(i + 1)}`,
        kind: 'number' as const,
        categoryId: CAT,
        subcategoryId: null,
        unit: null,
        specimen: null,
        turnaroundHours: null,
        price: i === 0 ? '1500.50' : null,
        testCount: null,
        active: true,
      })),
      specimens: [],
    },
    `${LAB}/catalog`,
  );
  api.on(`POST ${LAB}/patients/search`, {
    body: {
      data: [
        {
          id: PATIENT,
          patientNumber: 'TST-0001',
          fullName: 'Test Patient 1',
          age: { value: 40, unit: 'years', estimated: false },
          sex: 'other',
          phone: '+254700000001',
          active: true,
          registeredAt: '2026-12-01T08:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
    },
  });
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

describe('days and sums', () => {
  it('counts days without the clock of this computer', () => {
    expect(addDays('2028-02-28', 2)).toBe('2028-03-01');
    expect(mondayOf('2030-01-13')).toBe('2030-01-07');
    expect(weekOf('2030-01-07').at(-1)).toBe('2030-01-13');
    expect(dayTitle(TODAY, TODAY)).toBe('Today, Wed 9 Jan');
    expect(dayTitle('2030-01-10', TODAY)).toBe('Thu 10 Jan');
    expect(dayTitle('2031-01-10', TODAY)).toBe('Fri 10 Jan 2031');
  });

  it('adds prices to the cent', () => {
    expect(sumOf([])).toBe('0.00');
    expect(sumOf(['0.10', '0.20', null, '1500.05'])).toBe('1500.35');
  });

  it('finds the next one: scheduled, and not over', () => {
    const data = [
      booking(9, { date: '2030-02-01' }),
      booking(1, { time: '07:59' }),
      booking(2, { time: '08:00', status: 'cancelled', cancelReason: 'Synthetic' }),
      booking(3, { time: '10:00' }),
    ];
    expect(nextBooking({ today: TODAY, now: '08:00', data })?.id).toBe(id(703));
    expect(nextBooking({ today: TODAY, now: '08:00', data: [] })).toBeNull();
  });

  it('checks the form, and puts what the API refuses next to its field', () => {
    expect(check(EMPTY)).toEqual({ ok: false, errors: { patientId: 'Pick a patient.', date: 'Pick a date.', time: 'Pick a time.' } }); // prettier-ignore
    expect(
      errorsFrom([
        { pointer: '/body/time', message: 'Pick a time from now on.' },
        { pointer: '/body/tests/3', message: 'Pick an active test.' },
        { pointer: '/body/other', message: 'x' },
      ]),
    ).toEqual({ time: 'Pick a time from now on.', tests: 'Pick an active test.' });
  });
});

describe('the day and the week (W-05)', () => {
  it('shows the day by time, with counts, tests, notes and why one was cancelled', async () => {
    inLabAs('receptionist');
    today([
      booking(1, { tests: [{ id: TEST_1, code: 'TST-1', name: 'Synthetic test 1' }], notes: '<b>note</b>' }), // prettier-ignore
      booking(2, { status: 'arrived' }),
      booking(3, { status: 'cancelled', cancelReason: 'Synthetic reason' }),
    ]);
    open();
    expect(await screen.findByRole('link', { name: 'Test Patient 1' })).toBeTruthy();
    expect(document.title).toBe('Bookings · Laki Health');
    expect(screen.getByRole('heading', { name: 'Today, Wed 9 Jan' })).toBeTruthy();
    const counts = screen.getAllByRole('definition').map((d) => d.textContent);
    expect(counts).toEqual(['1', '1', '0', '1']);
    expect(screen.getByText('Synthetic test 1')).toBeTruthy();
    expect(screen.getByText('<b>note</b>')).toBeTruthy();
    expect(screen.getByText('Cancelled: Synthetic reason')).toBeTruthy();
    // Only a scheduled one can still arrive.
    expect(screen.getAllByRole('button', { name: 'Mark as arrived' })).toHaveLength(1);
  });

  it("uses the lab's day, not the one of this computer", async () => {
    vi.setSystemTime(new Date(2030, 0, 8, 23, 59));
    inLabAs('receptionist');
    days('2030-01-08', '2030-01-08', []);
    today([booking(1)]);
    open();
    expect(await screen.findByRole('heading', { name: 'Today, Wed 9 Jan' })).toBeTruthy();
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
  });

  it('goes to another day, and to the week, where a day opens', async () => {
    inLabAs('receptionist');
    today([booking(1)]);
    days('2030-01-10', '2030-01-10', []);
    days('2030-01-07', '2030-01-13', [booking(1), booking(2, { date: '2030-01-10' })]);
    open();
    await screen.findByText('Test Patient 1');
    await click('Next day');
    expect(await screen.findByText('No bookings for this day.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Thu 10 Jan' })).toBeTruthy();
    await click('Week');
    const wednesday = await screen.findByRole('button', { name: /^Wed 9 Jan/ });
    expect(wednesday.textContent).toBe('Wed 9 Jan1 booking01:30');
    expect(wednesday.getAttribute('aria-current')).toBe('date');
    expect(screen.queryByText('Test Patient 1')).toBeNull();
    await user.click(wednesday);
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
  });

  it('marks as arrived', async () => {
    inLabAs('receptionist');
    today([booking(1)]);
    const router = open();
    const route = `POST ${LAB}/bookings/${id(701)}/arrive`;
    api.on(route, () => {
      today([booking(1, { status: 'arrived', version: 2 })]);
      return { body: booking(1, { status: 'arrived', version: 2 }) };
    });
    await user.click(await screen.findByRole('button', { name: 'Mark as arrived' }));
    expect(await screen.findByText('Marked as arrived')).toBeTruthy();
    // On to the visit, with what was booked (REQ-PAT-08).
    await waitFor(() => {
      expect(router.state.location.href).toBe(
        `/l/test-lab-a/patients/${id(1)}/order?booking=${id(701)}`,
      );
    });
    expect(api.calls(route)).toHaveLength(1);
  });

  it('opens the visit of who has arrived: the order first, then the visit itself', async () => {
    inLabAs('receptionist');
    today([
      booking(1, { status: 'arrived' }),
      booking(2, { status: 'arrived', visitId: id(801) }),
      booking(3),
    ]);
    open();
    const link = async (name: string) =>
      (await screen.findByRole('link', { name })).getAttribute('href');
    expect(await link('Open visit of Test Patient 1, 01:30')).toBe(
      `/l/test-lab-a/patients/${id(1)}/order?booking=${id(701)}`,
    );
    expect(await link('Open visit of Test Patient 2, 02:30')).toBe(
      `/l/test-lab-a/visits/${id(801)}`,
    );
    expect(screen.getAllByRole('link', { name: /^Open visit/ })).toHaveLength(2);
  });

  it("asks before marking another day's booking as arrived", async () => {
    inLabAs('receptionist');
    today([]);
    const tomorrow = addDays(TODAY, 1);
    days(tomorrow, tomorrow, [booking(1, { date: tomorrow })]);
    const route = `POST ${LAB}/bookings/${id(701)}/arrive`;
    api.on(route, { body: booking(1, { date: tomorrow, status: 'arrived', version: 2 }) });
    open();
    await user.click(await screen.findByRole('button', { name: 'Next day' }));
    const arrive = () => screen.findByRole('button', { name: 'Mark as arrived' });
    await user.click(await arrive());
    const dialog = await screen.findByRole('alertdialog', {
      name: 'This booking is for Thu 10 Jan.',
    });
    expect(within(dialog).getByText('Mark Test Patient 1 as arrived today?')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.calls(route)).toHaveLength(0);
    await user.click(await arrive());
    const again = within(await screen.findByRole('alertdialog'));
    await user.click(again.getByRole('button', { name: 'Mark as arrived' }));
    expect(await screen.findByText('Marked as arrived')).toBeTruthy();
    expect(api.calls(route)).toHaveLength(1);
  });

  it('says why past bookings are paused (SEC-C-74)', async () => {
    inLabAs('receptionist');
    today([]);
    const old = addDays(TODAY, -1);
    api.on(`GET ${LAB}/bookings?from=${old}&to=${old}`, problem('PATIENT_SEARCH_LIMIT'));
    open();
    await user.click(await screen.findByRole('button', { name: 'Previous day' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/opening past bookings/);
  });

  it('says why when someone else was first', async () => {
    inLabAs('receptionist');
    today([booking(1)]);
    api.on(`POST ${LAB}/bookings/${id(701)}/arrive`, problem('BOOKING_STATE_CONFLICT'));
    open();
    await user.click(await screen.findByRole('button', { name: 'Mark as arrived' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/already arrived/);
  });

  it('cancels with a reason only', async () => {
    inLabAs('receptionist');
    today([booking(1)]);
    const route = `POST ${LAB}/bookings/${id(701)}/cancel`;
    api.on(route, { body: booking(1, { status: 'cancelled', cancelReason: 'Synthetic reason' }) });
    open();
    await user.click(await screen.findByRole('button', { name: /^More for Test Patient 1/ }));
    await click('Cancel booking', 'menuitem');
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Cancel booking' }));
    expect(await dialog.findByText('Say why, in a few words.')).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
    await user.type(dialog.getByLabelText('Reason'), 'Synthetic reason');
    await user.click(dialog.getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText('Booking cancelled')).toBeTruthy();
    expect(api.calls(route)[0]?.body).toEqual({ reason: 'Synthetic reason' });
  });

  it.each([
    ['an Auditor', 'auditor', 'active', 1440],
    ['a suspended lab', 'lab_admin', 'suspended', 1440],
    ['a phone (D-36)', 'receptionist', 'active', 375],
  ] as const)('only reads for %s', async (_, role, status, width) => {
    screenOf(width);
    inLabAs(role, status);
    today([booking(1)]);
    open();
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
    for (const name of ['New booking', 'Mark as arrived', 'Save booking']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
    expect(screen.queryByRole('button', { name: 'Week' }) === null).toBe(width < 768);
  });
});

describe('making a booking', () => {
  const POST = `POST ${LAB}/bookings`;

  it('finds the patient and the tests, shows an estimate, and sends it once', async () => {
    inLabAs('receptionist');
    today([]);
    open();
    await screen.findByText('No bookings for this day.');
    const [newBooking] = screen.getAllByRole('button', { name: 'New booking' });
    if (!newBooking) throw new Error('no button');
    await user.click(newBooking);
    expect(document.activeElement).toBe(screen.getByLabelText('Patient'));
    await click('Save booking');
    expect(screen.getByText('Pick a patient.')).toBeTruthy();
    await user.type(screen.getByLabelText('Patient'), 'test');
    await user.click(await screen.findByRole('button', { name: 'Book Test Patient 1, TST-0001' }));
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
    await fill('Date', '2030-01-10');
    await fill('Time', '09:30');
    // The one without a price is not offered.
    await user.type(screen.getByLabelText('Add a test'), 'synthetic');
    expect(screen.queryByRole('button', { name: /^Add TST-2/ })).toBeNull();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Estimated KES 1,500.50. Final price is set when the visit opens.')).toBeTruthy(); // prettier-ignore
    await user.type(screen.getByLabelText('Notes'), ' Synthetic note ');

    api.on(POST, problem('SERVICE_UNAVAILABLE'));
    await click('Save booking');
    await screen.findByRole('alert');
    api.on(POST, { status: 201, body: { id: id(701) } });
    days('2030-01-10', '2030-01-10', [booking(1, { date: '2030-01-10' })]);
    await click('Save booking');
    expect(await screen.findByText('Booking saved')).toBeTruthy();
    const [first, again] = api.calls(POST);
    expect(first?.body).toEqual({
      patientId: PATIENT,
      date: '2030-01-10',
      time: '09:30',
      tests: [TEST_1],
      notes: 'Synthetic note',
    });
    expect(again?.headers).toEqual(first?.headers);
    // The day it is on, and an empty form.
    expect(await screen.findByRole('heading', { name: 'Thu 10 Jan' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Notes').value).toBe('');
  });

  it('starts from "Book a visit" on the patient, and shows what the API refuses', async () => {
    inLabAs('receptionist');
    today([]);
    api.on(`GET ${LAB}/patients/${PATIENT}/bookings`, {
      body: { today: TODAY, now: '08:00', data: [booking(1, { time: '14:00' })] },
    });
    const router = open(`/patients/${PATIENT}`);
    expect(await screen.findByText('Today, Wed 9 Jan, 14:00')).toBeTruthy();
    await click('Book a visit', 'link');
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
    // An id, never a name.
    expect(router.state.location.href).toBe(`/l/test-lab-a/bookings?patient=${PATIENT}`);
    await fill('Date', TODAY);
    await fill('Time', '07:00');
    api.on(
      POST,
      problem('VALIDATION_FAILED', {
        errors: [{ pointer: '/body/time', code: 'past', message: 'Pick a time from now on.' }],
      }),
    );
    await click('Save booking');
    expect(await screen.findByText('Pick a time from now on.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Time'));
    await click('Clear');
    await waitFor(() => {
      expect(router.state.location.search).toEqual({});
    });
    expect(screen.getByLabelText('Patient')).toBeTruthy();
  });

  it('changes one, and asks before typed work is lost', async () => {
    inLabAs('receptionist');
    today([booking(1, { notes: 'Old note' }), booking(2)]);
    api.on(`GET ${LAB}/patients/${id(2)}`, { body: { ...patient, id: id(2) } });
    const router = open();
    const change = async (n: number) => {
      await click(new RegExp(`^More for Test Patient ${String(n)}`));
      await click('Change', 'menuitem');
    };
    await screen.findByText('Test Patient 1');
    await change(1);
    const form = within(screen.getByRole('form', { name: 'Change booking' }));
    expect(form.queryByRole('button', { name: 'Pick another patient' })).toBeNull();
    await fill('Notes', 'New note');
    await change(2);
    expect(screen.getByText('Leave without saving?')).toBeTruthy();
    await click('Keep typing');
    await click('Dashboard', 'link');
    expect(await screen.findByText('Leave without saving?')).toBeTruthy();
    await click('Keep typing');
    expect(router.state.location.pathname).toBe('/l/test-lab-a/bookings');

    const route = `PUT ${LAB}/bookings/${id(701)}`;
    api.on(route, { body: booking(1, { notes: 'New note', version: 2 }) });
    await click('Save changes');
    expect(await screen.findByText('Booking changed')).toBeTruthy();
    expect(api.calls(route)[0]?.body).toEqual({ date: TODAY, time: '01:30', tests: [], notes: 'New note', version: 1 }); // prettier-ignore
  });

  it('takes names off a locked shared computer, and keeps what was typed (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    inLabAs('receptionist');
    today([booking(2)]);
    open(`/bookings?patient=${PATIENT}`);
    await screen.findByText('Test Patient 1');
    await user.type(screen.getByLabelText('Notes'), 'Typed');
    act(() => {
      locked.set(true);
    });
    expect(screen.queryByText(/Test Patient/)).toBeNull();
    expect(screen.getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('Typed');
    act(() => {
      locked.set(false);
    });
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
  });

  it('lets go of a booking being changed when a shared computer locks', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    inLabAs('receptionist');
    today([booking(1, { notes: 'Loaded note' })]);
    open();
    await user.click(await screen.findByRole('button', { name: /^More for/ }));
    await click('Change', 'menuitem');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('Loaded note');
    act(() => {
      locked.set(true);
    });
    expect(screen.getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('');
  });
});

describe('the menu on phones (S-01)', () => {
  it('puts four pages first by role, and the rest under More', () => {
    const all = NAV_ITEMS.map((i) => ({ ...i, shipped: true }));
    const keys = (role: RoleKey) => {
      const { bar, more } = phoneItems(all, [role]);
      expect([...bar, ...more].map((i) => i.key).sort()).toEqual(all.map((i) => i.key).sort());
      return bar.map((i) => i.key);
    };
    expect(keys('receptionist')).toEqual(['dashboard', 'patients', 'bookings', 'invoices']);
    expect(keys('lab_technician')).toEqual(['dashboard', 'workbench', 'patients', 'reports']);
    expect(keys('finance_officer')).toEqual(['dashboard', 'finance', 'invoices', 'providers']);
    expect(phoneItems(all, ['lab_admin', 'receptionist']).bar).toHaveLength(4);
  });

  it('opens every other page, the account and the way out from More', async () => {
    screenOf(375);
    inLabAs('lab_technician');
    api.answer(myLabs, { data: [labA, labB] });
    today([]);
    const router = open('/dashboard');
    const bar = within(await screen.findByRole('navigation', { name: 'Main' }));
    expect(bar.getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Dashboard',
      'Workbench',
      'Patients',
      'Reports',
    ]);
    await user.click(bar.getByRole('button', { name: 'More' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Test Lab A' }));
    // Staff and Lab settings are not theirs to open.
    expect(sheet.getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Bookings',
      'Invoices',
      'Catalogue',
    ]);
    for (const name of ['Your account', 'Switch lab', 'Sign out']) {
      expect(sheet.getByRole('button', { name })).toBeTruthy();
    }
    await user.click(sheet.getByRole('link', { name: 'Bookings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Bookings' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/l/test-lab-a/bookings');
  });
});
