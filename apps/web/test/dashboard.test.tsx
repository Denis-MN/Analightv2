// @vitest-environment jsdom
// The first page of a lab (W-01) against a fake API. REQ-DSH-01, REQ-DSH-03, REQ-ACC-04.
// Made-up people only (D-73).
import {
  getBenchOverview,
  getDashboard,
  getDashboardLists,
  getMoneyCheck,
  getWaitingApprovals,
  labContext,
  lock,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { firstName, greeting } from '../src/features/dashboard/dashboard-page.js';
import { call, setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { topOf } from '../src/shared/ui/day-chart.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
type Desk = AnswerOf<typeof getDashboard>;
type Bench = AnswerOf<typeof getBenchOverview>;
const desk: Desk = {
  today: '2030-03-29',
  hour: 13,
  started: true,
  patients: { today: 12, new: 3 },
  unpaid: { owed: '4500.00', invoices: 2 },
  bookings: 6,
  cash: '1500.00',
};
const bench: Bench = {
  today: '2030-03-29',
  tests: { today: 21, waiting: 8 },
  approval: { visits: 4, abnormal: 2 },
  days: Array.from({ length: 90 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 2, 29 - 89 + i)).toISOString().slice(0, 10),
    released: i === 89 ? 1 : i === 88 ? 14 : 0,
  })),
};

type Lists = AnswerOf<typeof getDashboardLists>;
const who = (n: number) => ({
  id: `00000000-0000-4000-8000-00000000010${String(n)}`,
  patientNumber: `TST-000${String(n)}`,
  fullName: `Test Patient ${String(n)}`,
});
const idOf = (n: number): string => `00000000-0000-4000-8000-00000000020${String(n)}`;
const lists: Lists = {
  reports: [{ patient: who(1), visitId: idOf(1), number: 'TST-R-0001', issuedAt: '2030-03-29T09:00:00.000Z', tests: ['Test One', 'Test Two'] }],
  balances: { total: 7, data: [{ patient: who(2), invoiceId: idOf(2), invoiceNumber: 'TST-I-0002', balance: '1500.00' }] },
  bookings: { total: 6, data: [{ patient: who(3), id: idOf(3), time: '14:30', tests: [] }] },
}; // prettier-ignore

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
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
  cleanup();
  act(() => {
    locked.set(false);
  });
  vi.unstubAllGlobals();
});

function open(
  role: RoleKey,
  answers: { desk?: Partial<Desk>; bench?: Partial<Bench>; lists?: Partial<Lists> } = {},
) {
  withLabs(api, labA);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status: 'active' },
      membershipId: '00000000-0000-4000-8000-000000000099',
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
  api.answer(getDashboard, { ...desk, ...answers.desk }, `${LAB}/analytics/dashboard`);
  api.answer(getBenchOverview, { ...bench, ...answers.bench }, `${LAB}/analytics/bench`);
  api.answer(getDashboardLists, { ...lists, ...answers.lists }, `${LAB}/analytics/dashboard/lists`);
  api.answer(getWaitingApprovals, { data: [{ patient: who(4), visitId: idOf(4), tests: ['Test One'], abnormal: true, since: new Date(Date.now() - 3 * 3_600_000).toISOString() }] }, `${LAB}/analytics/bench/approvals`); // prettier-ignore
  api.answer(getMoneyCheck, { today: desk.today, day: desk.today, count: 0, total: '0.00', kinds: [] }, `${LAB}/money-check`); // prettier-ignore
  const client = makeClient();
  const router = makeRouter(
    client,
    createMemoryHistory({ initialEntries: ['/l/test-lab-a/dashboard'] }),
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
const tiles = async (): Promise<(string | null)[]> => {
  await screen.findByText('Patients today');
  return screen.getAllByRole('term').map((t) => t.textContent);
};
const tile = (name: string) => screen.getByText(name, { selector: 'dt' }).parentElement;

describe('the dashboard (W-01)', () => {
  it('greets by the time in the lab, and shows a Doctor the work that waits', async () => {
    open('pathologist');
    expect(await tiles()).toEqual(['Patients today', 'Tests today', 'Awaiting approval', 'Unpaid cash invoices']); // prettier-ignore
    expect(screen.getByRole('heading', { level: 1, name: 'Good afternoon, Test' })).toBeTruthy();
    expect(screen.getByText('Friday 29 March. Here is your lab today.')).toBeTruthy();
    expect(tile('Patients today')?.textContent).toBe('Patients today123 new');
    expect(tile('Tests today')?.textContent).toBe('Tests today218 waiting on the bench');
    expect(tile('Awaiting approval')?.textContent).toBe('Awaiting approval42 abnormalOpen queue');
    expect(tile('Unpaid cash invoices')?.textContent).toContain('2 invoices');
  });

  it('shows the front desk its own tiles, and never asks about the bench', async () => {
    open('receptionist');
    expect(await tiles()).toEqual(['Patients today', 'Unpaid cash invoices', 'Bookings today', 'Cash collected today']); // prettier-ignore
    expect(tile('Cash collected today')?.textContent).toContain('Cash payments only, to match the drawer.'); // prettier-ignore
    expect(screen.queryByText('Results released per day')).toBeNull();
    expect(api.calls(`GET ${LAB}/analytics/bench`)).toHaveLength(0);
  });

  it('draws the results released per day, in whole numbers', async () => {
    open('lab_technician', { bench: { approval: null } });
    expect(await tiles()).not.toContain('Awaiting approval');
    const chart = screen.getByRole('group', { name: 'Results released per day. Highest: 28 Mar 2030, 14 results. Today so far: 1 result.' }); // prettier-ignore
    expect(within(chart).getAllByRole('img')).toHaveLength(7);
    await user.click(screen.getByRole('button', { name: '14 days' }));
    expect(screen.getAllByRole('img', { name: /results?$/ })).toHaveLength(14);
    await user.click(screen.getByRole('button', { name: 'Show as table' }));
    const table = screen.getByRole('table', { name: 'Results released per day' });
    expect(within(table).getAllByRole('row')[1]?.textContent).toBe('29 Mar 2030 (so far)1 result');
    expect([0, 1, 5, 9, 14, 90].map((n) => topOf(n, true))).toEqual([4, 4, 8, 20, 20, 100]);
  });

  it('helps a new lab to get started, if they can', async () => {
    open('lab_admin', { desk: { started: false } });
    const card = (await screen.findByRole('heading', { name: 'Get started' })).closest('section');
    if (!card) throw new Error('the card is a section');
    expect(within(card).getAllByRole('link').map((l) => l.textContent)).toEqual(['Catalogue', 'Staff', 'Lab settings']); // prettier-ignore
    cleanup();
    open('receptionist', { desk: { started: false } });
    await tiles();
    expect(screen.queryByRole('heading', { name: 'Get started' })).toBeNull();
  });

  it('says when it could not load, and tries again', async () => {
    open('receptionist');
    api.on(`GET ${LAB}/analytics/dashboard`, problem('FORBIDDEN'));
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    api.answer(getDashboard, desk, `${LAB}/analytics/dashboard`);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await tiles()).toHaveLength(4);
  });

  it('empties on a shared computer while it is locked', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    open('pathologist');
    await tiles();
    act(() => {
      locked.set(true);
    });
    expect(screen.queryByText('Patients today')).toBeNull();
  });
});

describe('the lists of the dashboard (W-01)', () => {
  const card = async (title: string) => {
    const section = (await screen.findByRole('heading', { level: 2, name: title })).closest('section'); // prettier-ignore
    if (!section) throw new Error('a card is a section');
    return within(section);
  };

  it('shows the front desk who owes and who is expected', async () => {
    open('receptionist', { lists: { reports: null } });
    const owes = await card('Balances to collect');
    expect(owes.getByText('7 today')).toBeTruthy();
    expect(owes.getByRole('listitem').textContent).toContain('Test Patient 2TST-0002KES 1,500');
    expect(owes.getByRole('link', { name: 'Record payment TST-I-0002' }).getAttribute('href')).toBe(`/l/test-lab-a/finance/invoices/${idOf(2)}`); // prettier-ignore
    const expected = await card('Bookings today');
    expect(expected.getByRole('listitem').textContent).toBe('14:30Test Patient 3TST-0003');
    expect(expected.getByText('And 5 more.')).toBeTruthy();
    expect(screen.queryByText('Recently released')).toBeNull();
    expect(screen.queryByText('Waiting for your approval')).toBeNull();
    expect(screen.getByRole('link', { name: 'Register patient' }).getAttribute('href')).toBe('/l/test-lab-a/patients?register=true'); // prettier-ignore
  });

  it('shows a Doctor what waits for them and what went out', async () => {
    open('pathologist', { lists: { balances: null } });
    const waits = await card('Waiting for your approval');
    const row = (await waits.findByRole('listitem')).textContent;
    expect(row).toBe('Test Patient 4TST-0004Test OneAbnormalWaiting 3 h');
    expect(waits.getByRole('link', { name: 'Open queue (4)' })).toBeTruthy();
    const out = await card('Recently released');
    expect(out.getByText('Test One, Test Two')).toBeTruthy();
    expect(out.getByRole('link', { name: 'TST-R-0001' }).getAttribute('href')).toBe(`/l/test-lab-a/visits/${idOf(1)}`); // prettier-ignore
    expect(screen.queryByText('Balances to collect')).toBeNull();
  });

  it('asks for no names when nothing waits, or without the permission', async () => {
    open('pathologist', { bench: { approval: { visits: 0, abnormal: 0 } } });
    expect((await card('Waiting for your approval')).getByText('Nothing waiting for approval.')).toBeTruthy(); // prettier-ignore
    expect(api.calls(`GET ${LAB}/analytics/bench/approvals`)).toHaveLength(0);
    cleanup();
    // "No separate approval": there is no such step.
    open('pathologist', { bench: { approval: null } });
    await card('Recently released');
    expect(screen.queryByText('Waiting for your approval')).toBeNull();
  });

  it('keeps the counts when the hourly limit is reached', async () => {
    open('receptionist');
    api.on(`GET ${LAB}/analytics/dashboard/lists`, problem('PATIENT_SEARCH_LIMIT'));
    expect(await tiles()).toHaveLength(4);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Balances to collect')).toBeNull();
  });

  it('takes the names away on a shared computer while it is locked', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    open('receptionist');
    await screen.findByText('Test Patient 2');
    act(() => {
      locked.set(true);
    });
    expect(document.body.textContent).not.toContain('Test Patient');
  });

  it('asks again within the minute only after this person changed something', async () => {
    open('receptionist');
    await screen.findByText('Test Patient 2');
    const asked = () => api.calls(`GET ${LAB}/analytics/dashboard/lists`).length;
    const away = async () => {
      await user.click(screen.getByRole('link', { name: 'Open bookings' }));
      await screen.findByRole('heading', { level: 1, name: 'Bookings' });
      await user.click(screen.getByRole('link', { name: 'Dashboard' }));
      await screen.findByText('Test Patient 2');
    };
    await away();
    expect(asked()).toBe(1);
    // Any change will do.
    api.on('POST /auth/lock', { status: 204 });
    await call(lock);
    await away();
    await waitFor(() => {
      expect(asked()).toBe(2);
    });
  });
});

describe('the greeting', () => {
  it('follows the hour, and leaves a title out of the name', () => {
    expect([0, 11, 12, 16, 17, 23].map(greeting)).toEqual([
      'Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening',
    ]); // prettier-ignore
    expect(['Test User 1', 'Dr. Test User 1', 'Dr', ' Test '].map(firstName)).toEqual(['Test', 'Test', 'Dr', 'Test']); // prettier-ignore
  });
});
