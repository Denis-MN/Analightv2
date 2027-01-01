// @vitest-environment jsdom
// Invoices to providers (W-35, the tabs of W-34) against a fake API. REQ-PRV-04 to 06,
// REQ-FIN-06, D-36, SEC-C-51. Made-up people only (D-73).
import {
  cancelProviderInvoice,
  changePaymentSplit,
  createProviderInvoice,
  downloadProviderInvoice,
  getProvider,
  getProviderActivity,
  getProviderBalances,
  getProviderInvoice,
  HEADERS,
  labContext,
  listBillable,
  listProviderInvoices,
  listProviderPatients,
  listProviders,
  permissionsOf,
  recordProviderPayment,
  sendProviderInvoice,
  USUAL_NAMES,
  type AnswerOf,
  type RoleKey,
  type TENANT_STATUSES,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { periodOf } from '../src/features/billing/provider-activity.js';
import { daysBetween, lastMonth, todayHere } from '../src/shared/lib/days.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PROVIDER = id(1);
const PRV = id(51);
const URL = `${LAB}/provider-invoices/${PRV}`;
const BILLABLE = `${LAB}/providers/${PROVIDER}/billable`;
const LIST = `${LAB}/providers/${PROVIDER}/provider-invoices`;
type Invoice = AnswerOf<typeof getProviderInvoice>;
type Payment = Invoice['payments'][number];

const visit = (n: number, total = '1000.00') => ({
  invoiceId: id(900 + n),
  invoiceNumber: `INV-2030-000${String(n)}`,
  visit: { id: id(800 + n), visitNumber: `VIS-2030-000${String(n)}` },
  date: `2030-01-0${String(n)}`,
  patient: {
    id: id(n),
    patientNumber: `TST-000${String(n)}`,
    fullName: `Test Patient ${String(n)}`,
  },
  memberNumber: null,
  tests: [
    {
      lineId: id(700 + n),
      code: 'TST-1',
      name: 'Synthetic test 1',
      listPrice: '1000.00',
      price: total,
    },
  ],
  discount: '0.00',
  total,
});
const provider: AnswerOf<typeof getProvider> = {
  id: PROVIDER,
  name: 'Test Provider 1',
  kind: 'insurance',
  contactName: null,
  contactPhone: null,
  billingEmail: 'billing@example.test',
  address: null,
  termsDays: 30,
  inactive: null,
  version: 1,
};
const invoice: Invoice = {
  id: PRV,
  invoiceNumber: 'PRV-2030-0001',
  status: 'issued',
  periodFrom: '2030-01-01',
  periodTo: '2030-01-03',
  issueDate: '2030-01-10',
  dueDate: '2030-02-09',
  visits: 3,
  total: '2800.00',
  paid: '0.00',
  balance: '2800.00',
  provider: { id: PROVIDER, name: 'Test Provider 1', kind: 'insurance' },
  today: '2030-01-10',
  createdAt: '2030-01-10T08:00:00.000Z',
  createdBy: 'Test User 1',
  cancelled: null,
  sent: null,
  items: [
    { ...visit(1), paid: '0.00' },
    { ...visit(2, '800.00'), paid: '0.00' },
    { ...visit(3), paid: '0.00' },
  ],
  payments: [],
};
const payment: Payment = {
  id: id(31),
  amount: '1200.00',
  method: 'cheque',
  reference: 'TST-77',
  paidOn: '2030-01-10',
  recordedAt: '2030-01-10T08:00:00.000Z',
  recordedBy: 'Test User 1',
  voided: null,
  split: [
    { invoiceId: id(901), amount: '1000.00' },
    { invoiceId: id(902), amount: '200.00' },
  ],
  splitChanged: null,
};
const partPaid: Invoice = {
  ...invoice,
  status: 'partially_paid',
  paid: '1200.00',
  balance: '1600.00',
  items: [
    { ...visit(1), paid: '1000.00' },
    { ...visit(2, '800.00'), paid: '200.00' },
    { ...visit(3), paid: '0.00' },
  ],
  payments: [payment],
};

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
const shows = (n: Invoice) => api.answer(getProviderInvoice, n, URL);
function open(path: string) {
  const client = makeClient();
  const history = createMemoryHistory({
    initialEntries: [`/l/test-lab-a/finance/providers/${PROVIDER}${path}`],
  });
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
function onPhone(): void {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}
const openIt = async () => {
  open(`/invoices/${PRV}`);
  await screen.findByRole('heading', { name: 'PRV-2030-0001' });
};
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const none = (name: string | RegExp) => {
  expect(screen.queryByRole('button', { name })).toBeNull();
};
const partFor = (n: number) =>
  screen.queryByRole<HTMLInputElement>('textbox', { name: `Amount for INV-2030-000${String(n)}` });

beforeAll(async () => {
  await import('../src/features/billing/provider-invoice-page.js');
  await import('../src/features/billing/new-provider-invoice-page.js');
  await import('../src/features/billing/provider-tabs.js');
  await import('../src/features/providers/provider-page.js');
  await import('../src/features/providers/providers-page.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  api.answer(getProvider, provider, `${LAB}/providers/${PROVIDER}`);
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

const ACTIVITY = `${LAB}/providers/${PROVIDER}/activity`;
const activity: AnswerOf<typeof getProviderActivity> = {
  today: '2030-03-10',
  patients: 2,
  visits: 3,
  pending: '1600.00',
  overdue: '600.00',
  collected: '1200.00',
  notBilled: '500.00',
  notBilledVisits: 1,
  months: [
    { month: '2030-02', collected: '1000.00' },
    { month: '2030-03', collected: '200.00' },
  ],
  aging: {
    notDue: '1000.00',
    late1To30: '600.00',
    late31To60: '0.00',
    late61To90: '0.00',
    lateOver90: '0.00',
  },
};

describe('what a provider did and owes (W-34, W-33, REQ-PRV-07)', () => {
  /** Every period asked for, newest last. */
  const periods = () =>
    api.sent
      .filter((s) => s.path.startsWith(ACTIVITY))
      .map((s) => new URLSearchParams(s.path.split('?')[1]))
      .map((q) => [q.get('from'), q.get('to')]);

  it('starts with this month and follows the period that is picked', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2030, 2, 10, 9) });
    try {
      inLabAs('auditor');
      api.answer(listProviderInvoices, { data: [] }, LIST);
      for (const days of [
        'from=2030-03-01&to=2030-03-10',
        'from=2030-01-01&to=2030-03-10',
        'from=2029-12-01&to=2030-03-10',
      ]) {
        api.answer(getProviderActivity, activity, `${ACTIVITY}?${days}`);
      }
      open('');
      const tiles = await screen.findByText('Patients referred');
      expect(tiles.closest('dl')?.textContent).toBe(
        'Patients referred23 visitsAmount pendingKES 1,600KES 600 overdueAmount collectedKES 1,200Not billed yetKES 5001 visit',
      );
      expect(
        screen.getByRole('img', {
          name: 'Collected per month: Feb 30 KES 1,000, Mar 30 (so far) KES 200',
        }),
      ).toBeTruthy();
      expect(screen.getByText('1 to 30 days late').parentElement?.textContent).toContain('KES 600');
      await user.click(await button('Show as table'));
      expect(
        within(screen.getByRole('table', { name: 'Collected per month' })).getAllByRole('row'),
      ).toHaveLength(3);

      // January to March is this year and the last 3 months.
      await user.click(await button('Last 3 months'));
      await user.click(await button('This year'));
      await user.click(await button('Pick dates'));
      const from = screen.getByLabelText('From');
      fireEvent.change(from, { target: { value: '2030-03-11' } });
      expect(screen.getByText('The last day is before the first.')).toBeTruthy();
      expect((await button('Show')).hasAttribute('disabled')).toBe(true);
      fireEvent.change(from, { target: { value: '2027-01-01' } });
      expect(screen.getByText('Pick two years at most.')).toBeTruthy();
      fireEvent.change(from, { target: { value: '2029-12-01' } });
      await user.click(await button('Show'));
      await waitFor(() => {
        expect(periods()).toEqual([
          ['2030-03-01', '2030-03-10'],
          ['2030-01-01', '2030-03-10'],
          ['2029-12-01', '2030-03-10'],
        ]);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows on the list of providers what each one owes, and picks one to bill', async () => {
    inLabAs('finance_officer');
    api.answer(
      listProviders,
      {
        data: [
          { id: PROVIDER, name: 'Test Provider 1', kind: 'insurance', termsDays: 30, active: true },
          { id: id(2), name: 'Test Provider 2', kind: 'clinic', termsDays: 7, active: true },
        ],
      },
      `${LAB}/providers`,
    );
    api.answer(
      getProviderBalances,
      {
        owed: '1600.00',
        overdue: '600.00',
        overdueProviders: 1,
        notBilled: '500.00',
        notBilledVisits: 1,
        collectedThisMonth: '1200.00',
        providers: [
          { providerId: PROVIDER, patientsThisMonth: 2, owed: '1600.00', overdue: '600.00' },
        ],
      },
      `${LAB}/provider-balances`,
    );
    const client = makeClient();
    const router = makeRouter(
      client,
      createMemoryHistory({ initialEntries: ['/l/test-lab-a/finance/providers'] }),
    );
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect((await screen.findByText('Owed by providers')).closest('dl')?.textContent).toBe(
      'Owed by providersKES 1,600OverdueKES 6001 providerNot billed yetKES 5001 visitCollected this monthKES 1,200',
    );
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(
      rows.map((r) =>
        within(r)
          .getAllByRole('cell')
          .slice(3, 6)
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ['2', 'KES 1,600', 'KES 600'],
      ['0', 'KES 0', 'KES 0'],
    ]);
    await user.click(await button('Make provider invoice'));
    const dialog = screen.getByRole('dialog', { name: 'Make provider invoice' });
    await user.type(within(dialog).getByLabelText('Provider'), 'provider 2{Enter}');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(
        `/l/test-lab-a/finance/providers/${id(2)}/invoices/new`,
      );
    });
  });
});

describe('one provider invoice (W-35)', () => {
  it('shows its visits with a link to each patient invoice', async () => {
    inLabAs('finance_officer');
    shows(partPaid);
    await openIt();
    expect(screen.getByText('Visits 1 Jan 2030 to 3 Jan 2030')).toBeTruthy();
    expect(screen.getByText(/Due 9 Feb 2030, pays in 30 days/)).toBeTruthy();
    const rows = within(screen.getByRole('table', { name: 'Visits' }))
      .getAllByRole('row')
      .slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell').at(-1)?.textContent)).toEqual([
      'Paid',
      'Partially paid',
      'Sent',
    ]);
    expect(screen.getByRole('link', { name: 'INV-2030-0002' }).getAttribute('href')).toBe(
      `/l/test-lab-a/finance/invoices/${id(902)}`,
    );
    expect(screen.getByText('Total, 3 visits')).toBeTruthy();
  });

  it('downloads its PDF', async () => {
    const went = vi.fn();
    vi.stubGlobal('location', { assign: went });
    inLabAs('auditor');
    shows(invoice);
    const PDF = 'https://files.example.test/invoice.pdf';
    const ready = { state: 'ready' as const, url: PDF, expiresAt: '2030-01-10T08:01:00.000Z' };
    api.answer(downloadProviderInvoice, ready, `${URL}/pdf`);
    await openIt();
    await user.click(await button('Download PDF'));
    await waitFor(() => {
      expect(went).toHaveBeenCalledWith(PDF);
    });
    expect(api.calls(`POST ${URL}/pdf`)[0]?.body).toEqual({ use: 'save' });
  });

  it('sends it to the provider, and says what became of it', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    const sent = {
      at: '2030-01-10T08:00:00.000Z',
      to: 'billing@example.test',
      by: 'Test User 1',
      until: '2030-01-12T08:00:00.000Z',
      live: true,
      openedAt: null,
      ended: null,
    };
    const SEND = `POST ${URL}/send`;
    api.on(SEND, problem('PROVIDER_NO_ADDRESS'));
    await openIt();
    const press = await button('Email to provider');
    await user.click(press);
    expect(await screen.findByText(/has no billing email/)).toBeTruthy();

    api.answer(
      sendProviderInvoice,
      { state: 'sent', to: sent.to, until: sent.until },
      `${URL}/send`,
    );
    shows({ ...invoice, sent });
    await user.click(press);
    expect(await screen.findByText('Sent to billing@example.test.')).toBeTruthy();
    expect(
      await screen.findByText(/Not opened yet\. The link works until 12 Jan 2030/),
    ).toBeTruthy();
    await button('Send again');
    for (const [over, words] of [
      [{ openedAt: '2030-01-11T08:00:00.000Z' }, /Opened 11 Jan 2030/],
      [{ ended: 'email_changed' }, /Link ended: the billing email changed\./],
      [{}, /Link ended: it wasn't opened in 48 hours\./],
    ] as const) {
      cleanup();
      shows({ ...invoice, sent: { ...sent, live: false, ...over } });
      await openIt();
      expect(screen.getByText(words)).toBeTruthy();
    }
  });

  it('says what to fix on a provider it can not be sent to', async () => {
    for (const [change, words] of [
      [{ billingEmail: null }, 'This provider has no billing email. Add it on the provider first.'],
      [
        { billingEmail: null, inactive: { since: '2030-01-09T08:00:00.000Z', reason: 'Test' } },
        'This provider is switched off. Switch it on to send.',
      ],
    ] as const) {
      inLabAs('finance_officer');
      api.answer(getProvider, { ...provider, ...change }, `${LAB}/providers/${PROVIDER}`);
      shows(invoice);
      await openIt();
      expect(await screen.findByText(words)).toBeTruthy();
      const press = await button('Email to provider');
      expect(press.hasAttribute('disabled')).toBe(true);
      expect(document.getElementById(press.getAttribute('aria-describedby') ?? '')?.textContent).toBe(words); // prettier-ignore
      cleanup();
    }
  });

  it('asks again while the PDF is being made, and says when nothing was sent', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    await openIt();
    const press = await button('Email to provider');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      api.answer(sendProviderInvoice, { state: 'preparing' }, `${URL}/send`);
      fireEvent.click(press);
      await act(() => vi.advanceTimersByTimeAsync(20_500));
      expect(screen.getByText(/so nothing was sent/)).toBeTruthy();
      expect(api.calls(`POST ${URL}/send`)).toHaveLength(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says how late it is', async () => {
    inLabAs('finance_officer');
    shows({ ...invoice, status: 'overdue', today: '2030-02-12' });
    await openIt();
    expect(screen.getByText('Overdue 3 days')).toBeTruthy();
  });

  it('only shows it to an Auditor, on a phone, and in a suspended lab', async () => {
    for (const [role, status, phone] of [
      ['auditor', 'active', false],
      ['finance_officer', 'active', true],
      ['finance_officer', 'suspended', false],
    ] as const) {
      if (phone) onPhone();
      else vi.stubGlobal('matchMedia', undefined);
      inLabAs(role, status);
      shows(partPaid);
      await openIt();
      for (const name of [/Cancel/, /Send/, /Void/, /split/i, 'Record payment']) none(name);
      cleanup();
    }
  });

  it('leaves the page while a shared computer is locked (SEC-C-51)', async () => {
    inLabAs('finance_officer');
    api.on('GET /me', { body: meAs('active', true) });
    shows(invoice);
    await openIt();
    expect(screen.getByText('Test Patient 1')).toBeTruthy();
    act(() => {
      locked.set(true);
    });
    expect(screen.queryByText('Test Patient 1')).toBeNull();
  });

  it('cancels it with a reason, only while nothing is paid', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    api.on(`POST ${URL}/cancel`, { status: 204 });
    expect(cancelProviderInvoice.stepUp).toBe(true);
    await openIt();
    await user.click(await button('Cancel invoice'));
    const dialog = within(screen.getByRole('dialog', { name: 'Cancel PRV-2030-0001?' }));
    expect(dialog.getByText(/^Its 3 visits go back to not billed/)).toBeTruthy();
    await user.selectOptions(dialog.getByLabelText('Reason'), 'Wrong visits');
    await user.click(dialog.getByRole('button', { name: 'Cancel invoice' }));
    await screen.findByText('PRV-2030-0001 cancelled. Its visits can be billed again.');
    expect(api.calls(`POST ${URL}/cancel`)[0]?.body).toEqual({ reason: 'Wrong visits' });
    cleanup();
    shows(partPaid);
    await openIt();
    none('Cancel invoice');
    expect(screen.getByText('Void its payments first to cancel it.')).toBeTruthy();
  });
});

describe('what the provider paid (REQ-PRV-06)', () => {
  const PAY = `POST ${URL}/payments`;
  const fill = async (amount: string) => {
    await user.type(await screen.findByLabelText('Amount (KES)'), amount);
    await user.type(screen.getByLabelText('Cheque number'), 'TST-77');
  };

  it('is shared oldest first unless someone changes it', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    api.on(PAY, () => {
      shows(partPaid);
      return { status: 201, body: { id: id(31) } };
    });
    await openIt();
    await fill('1200');
    expect([1, 2, 3].map((n) => partFor(n)?.value)).toEqual(['1000', '200', undefined]);
    expect(screen.getByText('1 other patient invoice gets nothing.')).toBeTruthy();
    expect(screen.getByText('Split: KES 1,200 of KES 1,200')).toBeTruthy();
    await user.click(await button('Record payment'));
    await screen.findByText('Cheque payment recorded');
    expect(api.calls(PAY)[0]?.body).toEqual({
      amount: '1200',
      method: 'cheque',
      reference: 'TST-77',
      paidOn: '2030-01-10',
      split: null,
    });
    expect(api.calls(PAY)[0]?.headers[HEADERS.idempotencyKey]).toBeTruthy();
    expect(recordProviderPayment.idempotent).toBe(true);
    // The next one starts empty, with what is left.
    expect(screen.getByText('Balance due is KES 1,600.')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Amount (KES)').value).toBe('');
  });

  it('goes where they say, when it adds up', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    api.on(PAY, { status: 201, body: { id: id(31) } });
    await openIt();
    await fill('1200');
    await user.click(await button('Show it'));
    const [first, third] = [partFor(1), partFor(3)];
    if (!first || !third) throw new Error('no fields');
    await user.clear(first);
    await user.type(third, '900');
    await user.click(await button('Record payment'));
    expect(
      screen.getByText('The split adds up to KES 1,100. It must equal the payment, KES 1,200.'),
    ).toBeTruthy();
    await user.type(first, '100');
    await user.click(await button('Record payment'));
    await screen.findByText('Cheque payment recorded');
    expect(api.calls(PAY).map((c) => (c.body as { split: unknown }).split)).toEqual([
      [
        { invoiceId: id(901), amount: '100.00' },
        { invoiceId: id(902), amount: '200.00' },
        { invoiceId: id(903), amount: '900.00' },
      ],
    ]);
  });

  it('asks for what is missing before sending, and refuses too much', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    await openIt();
    await user.type(await screen.findByLabelText('Amount (KES)'), '2800.01');
    await user.click(await button('Record payment'));
    expect(screen.getByText("That's more than the balance due of KES 2,800.")).toBeTruthy();
    expect(screen.getByText('Enter the cheque number.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Date paid'), { target: { value: '2029-12-09' } });
    await user.click(await button('Record payment'));
    expect(screen.getByText('Pick a date between 10 Dec 2029 and today.')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'M-Pesa' }));
    await user.click(await button('Record payment'));
    expect(screen.getByText('Enter the code from the M-Pesa message.')).toBeTruthy();
    expect(api.calls(PAY)).toEqual([]);
  });

  it('can be shared again, with a reason and its own money free to use', async () => {
    inLabAs('finance_officer');
    shows(partPaid);
    const SPLIT = `PUT ${LAB}/payments/${id(31)}/split`;
    api.on(SPLIT, { status: 204 });
    expect(changePaymentSplit.stepUp).toBe(true);
    await openIt();
    await user.click(await button('Change split of KES 1,200'));
    const dialog = within(screen.getByRole('dialog', { name: 'Change split' }));
    const part = (n: number) => dialog.getByLabelText(`Amount for INV-2030-000${String(n)}`);
    await user.clear(part(1));
    await user.type(part(1), '400');
    await user.clear(part(2));
    await user.type(part(2), '900');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByText('It owes only KES 800.')).toBeTruthy();
    expect(dialog.getByText('Say why, in a few words.')).toBeTruthy();
    await user.clear(part(2));
    await user.type(part(2), '800');
    await user.type(dialog.getByLabelText('Reason'), 'Synthetic reason');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByText('Split changed');
    expect(api.calls(SPLIT).map((c) => c.body)).toEqual([
      {
        split: [
          { invoiceId: id(901), amount: '400.00' },
          { invoiceId: id(902), amount: '800.00' },
        ],
        reason: 'Synthetic reason',
      },
    ]);
  });
});

describe('the patients a provider pays for (W-34, REQ-PRV-07)', () => {
  it('are asked for only when opened, for the period above, and gone when locked', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2030, 2, 10, 9) });
    try {
      inLabAs('auditor');
      // A shared computer.
      api.on('GET /me', { body: meAs('active', true) });
      api.answer(listProviderInvoices, { data: [] }, LIST);
      const PATIENTS = `${LAB}/providers/${PROVIDER}/patients`;
      const one = { id: id(1), patientNumber: 'TST-0001', fullName: 'Test Patient 1' };
      api.answer(
        listProviderPatients,
        { data: [{ ...one, visits: 2, amount: '1800.00' }], more: true },
        `${PATIENTS}?from=2030-03-01&to=2030-03-10`,
      );
      api.answer(
        listProviderPatients,
        { data: [], more: false },
        `${PATIENTS}?from=2030-01-01&to=2030-03-10`,
      );
      open('');
      await screen.findByText('No provider invoices yet.');
      // Each look counts toward the limit (SEC-C-71).
      expect(api.sent.filter((s) => s.path.startsWith(PATIENTS))).toEqual([]);
      await user.click(await button('Patients'));
      const list = within(await screen.findByRole('list', { name: 'Patients' }));
      expect(list.getByRole('listitem').textContent).toBe(
        'Test Patient 1TST-0001KES 1,8002 visits',
      );
      expect(list.getByRole('link').getAttribute('href')).toBe(`/l/test-lab-a/patients/${id(1)}`);
      expect(screen.getByText('Only the first 1 patients are here. Pick fewer days.')).toBeTruthy();
      await user.click(await button('This year'));
      await screen.findByText('No patients in this period.');
      await user.click(await button('This month'));
      await screen.findByText('Test Patient 1');
      act(() => {
        locked.set(true);
      });
      expect(screen.queryByText('Test Patient 1')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('editing the prices of a credit visit (W-34, REQ-PRV-04)', () => {
  const two = visit(1);
  const line = two.tests[0];
  const visits = [
    {
      ...two,
      tests: [two.tests[0], { ...line, lineId: id(750), code: 'TST-2', name: 'Synthetic test 2' }],
      total: '2000.00',
    },
  ].map((v) => ({ ...v, tests: v.tests.filter((t) => t !== undefined) }));
  const price = (n: number) => `PUT ${LAB}/invoices/${id(901)}/lines/${id(n)}/price`;
  const edit = 'Edit prices of visit VIS-2030-0001';

  it('sends only what changed, with the reason, and not twice after a failure', async () => {
    inLabAs('finance_officer');
    api.answer(listBillable, { data: visits as never, more: false }, BILLABLE);
    const { from, to } = periodOf('month', todayHere());
    api.answer(getProviderActivity, activity, `${ACTIVITY}?from=${from}&to=${to}`);
    api.on(price(701), { status: 204 });
    api.on(price(750), problem('INVOICE_STATE_CONFLICT'));
    open('');
    await user.click(await button(edit));
    const dialog = within(await screen.findByRole('dialog'));
    const type = async (label: string, text: string) => {
      const field = dialog.getByLabelText(label);
      await user.clear(field);
      await user.type(field, text);
    };
    await type('Synthetic test 1', '900');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByText('Say why, in a few words.')).toBeTruthy();
    expect(api.calls(price(701))).toEqual([]);
    await type('Synthetic test 2', '950.50');
    await type('Reason', 'Agreed price');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(api.calls(price(750))).toHaveLength(1);
    });
    await dialog.findByRole('alert');
    api.on(price(750), { status: 204 });
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByText('Price changed');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls(price(701)).map((c) => c.body)).toEqual([
      { price: '900', reason: 'Agreed price' },
    ]);
    expect(api.calls(price(750)).map((c) => c.body)).toEqual([
      { price: '950.50', reason: 'Agreed price' },
      { price: '950.50', reason: 'Agreed price' },
    ]);
  });

  it('is not there on a phone', async () => {
    onPhone();
    inLabAs('finance_officer');
    api.answer(listBillable, { data: visits as never, more: false }, BILLABLE);
    open('');
    await screen.findByText('Test Patient 1');
    none(edit);
  });
});

describe('making one (W-34, W-35, REQ-PRV-05)', () => {
  const MAKE = `POST ${LAB}/provider-invoices`;
  const { from, to } = lastMonth();
  const LAST_MONTH = `${BILLABLE}?from=${from}&to=${to}`;
  const visits = [visit(1), visit(2, '800.00'), visit(3)];

  it('takes last month, without the visits they untick', async () => {
    inLabAs('finance_officer');
    api.answer(listBillable, { data: visits, more: false }, LAST_MONTH);
    api.on(MAKE, { status: 201, body: { id: PRV } });
    shows(invoice);
    const router = open('/invoices/new');
    await user.click(await screen.findByLabelText('Visit VIS-2030-0002'));
    expect(screen.getByText('2 visits')).toBeTruthy();
    expect(screen.getByText('KES 2,000')).toBeTruthy();
    await user.click(await button('Create provider invoice'));
    await screen.findByRole('heading', { name: 'PRV-2030-0001' });
    expect(router.state.location.pathname).toMatch(new RegExp(`/invoices/${PRV}$`));
    expect(api.calls(MAKE)[0]?.body).toEqual({
      providerId: PROVIDER,
      invoiceIds: [id(901), id(903)],
      expectedTotal: '2000.00',
    });
    expect(createProviderInvoice.idempotent).toBe(true);
  });

  it('brings the visits ticked on the page of the provider', async () => {
    inLabAs('finance_officer');
    api.answer(listBillable, { data: visits, more: false }, BILLABLE);
    open('');
    await user.click(await screen.findByLabelText('Visit VIS-2030-0001'));
    expect(screen.getByText(/^2 visits ticked/)).toBeTruthy();
    await user.click(await button('Make provider invoice from ticked visits'));
    await screen.findByRole('heading', { name: 'New invoice for Test Provider 1' });
    const ticked = visits.map(
      (v) => screen.getByLabelText<HTMLInputElement>(`Visit ${v.visit.visitNumber}`).checked,
    );
    expect(ticked).toEqual([false, true, true]);
    // The same list, so the patients counted once (SEC-C-71).
    expect(api.calls(`GET ${BILLABLE}`)).toHaveLength(1);
  });

  it('says so when something changed just now', async () => {
    inLabAs('finance_officer');
    api.answer(listBillable, { data: visits, more: true }, LAST_MONTH);
    const refused = problem('BILLABLE_CHANGED');
    api.on(MAKE, refused);
    open('/invoices/new');
    expect(await screen.findByText(/^Only the first 3 visits are here/)).toBeTruthy();
    await user.click(await button('Create provider invoice'));
    expect(await screen.findByText((refused.body as { detail: string }).detail)).toBeTruthy();
  });

  it('is for a verified lab and a computer (D-02, D-36)', async () => {
    inLabAs('finance_officer', 'pending_review');
    open('/invoices/new');
    await screen.findByText("Provider invoices can't be made until your lab is verified.");
    none('Create provider invoice');
    cleanup();
    onPhone();
    inLabAs('finance_officer');
    open('/invoices/new');
    await screen.findByText('Use a computer to make a provider invoice.');
    expect(api.sent.filter((s) => s.path.includes('billable'))).toEqual([]);
  });

  it('is not for someone who only reads', async () => {
    inLabAs('auditor');
    api.answer(listProviderInvoices, { data: [] }, LIST);
    open('');
    await screen.findByText('No provider invoices yet.');
    none('Not billed yet');
    cleanup();
    open('/invoices/new');
    await waitFor(() => {
      expect(screen.queryByText('New invoice')).toBeNull();
    });
    expect(api.sent.filter((s) => s.path.includes('billable'))).toEqual([]);
  });

  it('lists the invoices of the provider', async () => {
    inLabAs('finance_officer');
    api.answer(listBillable, { data: [], more: false }, BILLABLE);
    const { id: prv, invoiceNumber, status, periodFrom, periodTo, issueDate, dueDate } = invoice;
    const { visits: count, total, paid, balance } = invoice;
    const row = { id: prv, invoiceNumber, status, periodFrom, periodTo, issueDate, dueDate, visits: count, total, paid, balance }; // prettier-ignore
    api.answer(listProviderInvoices, { data: [row] }, LIST);
    open('');
    await screen.findByText('Every credit visit is billed.');
    await user.click(await button('Provider invoices'));
    const link = await screen.findByRole('link', { name: 'PRV-2030-0001' });
    expect(link.getAttribute('href')).toBe(
      `/l/test-lab-a/finance/providers/${PROVIDER}/invoices/${PRV}`,
    );
  });
});

describe('days', () => {
  it('last month is a whole month, also in January', () => {
    expect(lastMonth(new Date(2030, 0, 15))).toEqual({ from: '2029-12-01', to: '2029-12-31' });
    expect(lastMonth(new Date(2028, 2, 31))).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(daysBetween('2030-01-10', '2030-02-09')).toBe(30);
  });
});
