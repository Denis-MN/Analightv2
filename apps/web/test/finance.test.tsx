// @vitest-environment jsdom
// The Finance overview (W-13) against a fake API. REQ-DSH-02, REQ-ACC-23. Made-up people only (D-73).
import {
  getFinanceOverview,
  labContext,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type Permission,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { itemsOf } from '../src/features/workspace/navigation.js';
import { topOf } from '../src/features/billing/day-chart.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { FakeApi, LAB_A, labA, meAs, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Overview = AnswerOf<typeof getFinanceOverview>;

const dayBefore = (n: number): string =>
  new Date(Date.UTC(2030, 2, 31 - n)).toISOString().slice(0, 10);
const days = Array.from({ length: 90 }, (_, i) => ({
  date: dayBefore(89 - i),
  collected: i === 89 ? '1500.00' : i === 87 ? '4000.00' : '0.00',
}));
const methods = { mpesa: '4125.00', cash: '1375.00', bank: '0.00', card: '0.00' };
const overview: Overview = {
  today: '2030-03-31',
  collected: { today: '1500.00', paymentsToday: 1, week: '5500.00', weekChange: -12 },
  patients: { owed: '900.00', invoices: 2 },
  providers: { owed: '7000.00', overdueInvoices: 1 },
  notBilled: { total: '3200.00', visits: 4, providers: 2 },
  days,
  periods: [
    { days: 7, collected: '5500.00', methods },
    { days: 30, collected: '5500.00', methods },
    { days: 90, collected: '5500.00', methods: { ...methods, mpesa: '0.00', card: '4125.00' } },
  ],
  overdue: {
    invoices: 2,
    longest: [
      {
        kind: 'provider',
        id: id(51),
        invoiceNumber: 'PRV-2030-0001',
        owedBy: 'Test Provider 1',
        providerId: id(1),
        balance: '7000.00',
        daysOverdue: 31,
      },
      {
        kind: 'patient',
        id: id(61),
        invoiceNumber: 'INV-2030-0001',
        owedBy: 'TST-0001',
        providerId: null,
        balance: '400.00',
        daysOverdue: 1,
      },
    ],
  },
};

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
beforeAll(async () => {
  await import('../src/features/billing/finance-page.js');
  await import('../src/features/billing/invoices-page.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  user = userEvent.setup();
});
afterEach(() => {
  cleanup();
  locked.set(false);
  vi.unstubAllGlobals();
});

function open(
  data: Overview,
  permissions: readonly Permission[] = [...permissionsOf(['finance_officer'])],
  path = '/l/test-lab-a/finance',
) {
  withLabs(api, labA);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status: 'active' },
      membershipId: id(99),
      roles: ['finance_officer'],
      roleNames: USUAL_NAMES,
      permissions: [...permissions],
      grantableRoles: [],
      idleMinutes: 15,
      approvalsOff: false,
      lostDoctor: null,
    },
    `${LAB}/context`,
  );
  api.answer(getFinanceOverview, data, `${LAB}/analytics/finance`);
  const client = makeClient();
  const router = makeRouter(client, createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const tile = async (name: string): Promise<string> =>
  (await screen.findByText(name, { selector: 'dt' })).parentElement?.textContent ?? '';

describe('the Finance overview (W-13)', () => {
  it('shows what came in and what is owed, with words beside the colours', async () => {
    open(overview);
    expect(await tile('Collected today')).toContain('KES 1,5001 payment');
    expect(await tile('Collected this week')).toContain('down 12% on last week');
    expect(await tile('Owed by patients')).toContain('2 cash invoices');
    expect(await tile('Owed by providers')).toContain('1 overdue');
    const waiting = within(screen.getByRole('region', { name: 'Not billed yet' }));
    expect(waiting.getByText(/4 visits across 2 providers are waiting/)).toBeTruthy();
    expect(waiting.getByRole('link', { name: 'Make provider invoices' })).toBeTruthy();
    const menu = within(screen.getByRole('navigation', { name: 'Main' }));
    expect(menu.getByRole('link', { name: 'Finance' }).getAttribute('aria-current')).toBe('page');
  });

  it('draws each day, and tells it under the mouse, by keyboard and as a table', async () => {
    open(overview);
    const chart = await screen.findByRole('group', { name: /^Collected per day\. Highest: 29 Mar 2030, KES 4,000\. Today so far: KES 1,500\.$/ }); // prettier-ignore
    expect(within(chart).getAllByRole('img')).toHaveLength(7);
    const best = within(chart).getByRole('img', { name: '29 Mar 2030: KES 4,000' });
    fireEvent.mouseEnter(best);
    expect(within(chart).getByText('29 Mar: KES 4,000')).toBeTruthy();
    fireEvent.mouseLeave(chart);
    expect(within(chart).queryByText('29 Mar: KES 4,000')).toBeNull();
    fireEvent.focus(within(chart).getByRole('img', { name: '31 Mar 2030, so far: KES 1,500' }));
    expect(within(chart).getByText('31 Mar: KES 1,500')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Show as table' }));
    const rows = within(screen.getByRole('table', { name: 'Collected per day' })).getAllByRole('row'); // prettier-ignore
    expect(rows).toHaveLength(8);
    expect(rows[1]?.textContent).toBe('31 Mar 2030 (so far)KES 1,500');
  });

  it('changes the chart and the methods together with the period', async () => {
    open(overview);
    expect((await screen.findByText('M-Pesa')).parentElement?.textContent).toContain('75%');
    await user.click(screen.getByRole('button', { name: '90 days' }));
    expect(screen.getByText('M-Pesa').parentElement?.textContent).toContain('0%');
    expect(screen.getByText('Card').parentElement?.textContent).toContain('75%');
    expect(screen.getAllByRole('img', { name: /KES/ })).toHaveLength(90);
  });

  it('lists the longest overdue without a patient name, and opens the filtered list', async () => {
    const router = open(overview);
    const list = within(await screen.findByRole('list', { name: 'Longest overdue' }));
    const [first, second] = list.getAllByRole('listitem');
    expect(first?.textContent).toBe('PRV-2030-0001Test Provider 1KES 7,000Overdue 31 days');
    expect(second?.textContent).toBe('INV-2030-0001Patient TST-0001KES 400Overdue 1 day');
    expect(list.getByRole('link', { name: 'PRV-2030-0001' }).getAttribute('href')).toBe(
      `/l/test-lab-a/finance/providers/${id(1)}/invoices/${id(51)}`,
    );
    await user.click(screen.getByRole('link', { name: 'View all overdue' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Invoices' })).toBeTruthy();
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Status' }).value).toBe('overdue'); // prettier-ignore
    expect(router.state.location.search).toEqual({ status: 'overdue' });
  });

  it('offers nothing that the person may not open', async () => {
    const [bill] = overview.overdue.longest;
    if (!bill) throw new Error('made above');
    open(
      { ...overview, overdue: { invoices: 1, longest: [{ ...bill, owedBy: null, providerId: null }] } },
      ['profile.self', 'analytics.financial'],
    ); // prettier-ignore
    expect(await screen.findByText('A provider')).toBeTruthy();
    for (const name of [
      'Open invoices',
      'View all overdue',
      'Make provider invoices',
      bill.invoiceNumber,
    ]) {
      // prettier-ignore
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
  });

  it('says so when there is nothing yet', async () => {
    open({
      ...overview,
      collected: { today: '0.00', paymentsToday: 0, week: '0.00', weekChange: null },
      notBilled: { total: '0.00', visits: 0, providers: 0 },
      days: days.map((d) => ({ ...d, collected: '0.00' })),
      overdue: { invoices: 0, longest: [] },
    });
    expect(await screen.findByText('Payments will show here once you record them.')).toBeTruthy();
    expect(screen.getByText('Nothing is overdue.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Not billed yet' })).toBeNull();
    expect(screen.queryByText(/last week/)).toBeNull();
  });

  it('is the first page of Finance, in place of the dashboard (W-01)', async () => {
    const router = open(overview, undefined, '/l/test-lab-a');
    expect(await screen.findByRole('heading', { level: 1, name: 'Finance' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/l/test-lab-a/finance');
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
    const permissions = [...permissionsOf(['finance_officer', 'lab_admin'])];
    const both = itemsOf({ roles: ['finance_officer', 'lab_admin'], permissions, approvalsOff: false }); // prettier-ignore
    expect(both[0]?.key).toBe('dashboard');
  });

  it('is closed without the permission', async () => {
    open(overview, ['profile.self', 'billing.read']);
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByText('Collected today')).toBeNull();
    expect(api.sent.some((r) => r.path === `${LAB}/analytics/finance`)).toBe(false);
  });

  it('empties on a shared computer while it is locked', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    open(overview);
    await screen.findByText('Collected today');
    act(() => {
      locked.set(true);
    });
    expect(screen.queryByText('Collected today')).toBeNull();
  });
});

describe('the top of the chart', () => {
  it('is a round number that holds the highest day', () => {
    expect([0, 1, 950, 4000, 4001, 61_000, 1_234_567].map(topOf)).toEqual([
      1, 1, 1000, 4000, 8000, 80_000, 2_000_000,
    ]);
  });
});
