// @vitest-environment jsdom
// One invoice (W-15) against a fake API. REQ-FIN-02, REQ-FIN-04 to 07, REQ-PRV-04,
// D-36, SEC-C-51. Made-up people only (D-73).
import {
  cancelInvoice,
  getInvoice,
  HEADERS,
  labContext,
  permissionsOf,
  setDiscount,
  setLinePrice,
  stepUp,
  USUAL_NAMES,
  voidPayment,
  type AnswerOf,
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
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const INVOICE = id(921);
const URL = `${LAB}/invoices/${INVOICE}`;
type Invoice = AnswerOf<typeof getInvoice>;
type Payment = Invoice['payments'][number];

const line = (n: number, over: Partial<Invoice['lines'][number]> = {}) => ({
  id: id(n),
  category: 'Synthetic category',
  code: `TST-${String(n)}`,
  name: `Synthetic test ${String(n)}`,
  isPackage: false,
  listPrice: '1000.00',
  price: '1000.00',
  changed: null,
  cancelled: false,
  ...over,
});
const invoice: Invoice = {
  id: INVOICE,
  invoiceNumber: 'INV-2030-0001',
  status: 'pending',
  visit: { id: id(801), visitNumber: 'VIS-2030-0001' },
  patient: { id: id(9), patientNumber: 'TST-0001', fullName: 'Test Patient 1' },
  billTo: null,
  issueDate: '2030-01-09',
  dueDate: '2030-01-16',
  lines: [line(1), line(2)],
  subtotal: '2000.00',
  discount: null,
  total: '2000.00',
  paid: '0.00',
  balance: '2000.00',
  payments: [],
  cancelled: null,
  today: '2030-01-10',
};
const payment = (over: Partial<Payment> = {}): Payment => ({
  id: id(31),
  amount: '500.00',
  method: 'mpesa',
  reference: 'TST0000001',
  paidOn: '2030-01-10',
  recordedAt: '2030-01-10T08:00:00.000Z',
  recordedBy: 'Test User 1',
  voided: null,
  ...over,
});
const partPaid: Invoice = {
  ...invoice,
  status: 'partially_paid',
  paid: '500.00',
  balance: '1500.00',
  payments: [payment()],
};

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
const shows = (n: Invoice) => api.answer(getInvoice, n, URL);
function open(path: string) {
  const client = makeClient();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider
        router={makeRouter(client, createMemoryHistory({ initialEntries: [path] }))}
      />
    </QueryClientProvider>,
  );
}
function inLabAs(role: RoleKey, status: (typeof TENANT_STATUSES)[number] = 'active'): void {
  api.on('GET /me', { body: meAs() });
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

const openIt = async () => {
  open(`/l/test-lab-a/finance/invoices/${INVOICE}`);
  await screen.findByRole('heading', { name: 'INV-2030-0001' });
};
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const none = (name: string | RegExp) => {
  expect(screen.queryByRole('button', { name })).toBeNull();
};

beforeAll(async () => {
  await import('../src/features/billing/invoice-page.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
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

describe('what an invoice shows (W-15)', () => {
  it('has the lines, what changed and why, and never a VAT line (D-59)', async () => {
    inLabAs('finance_officer');
    shows({
      ...invoice,
      status: 'overdue',
      lines: [
        line(1, {
          price: '800.00',
          changed: { at: '2030-01-09T08:00:00.000Z', by: 'Test User 2', reason: 'Synthetic deal' },
        }),
        line(2, { cancelled: true }),
      ],
      subtotal: '800.00',
      discount: {
        kind: 'percent',
        value: '5.00',
        label: 'Synthetic loyalty',
        at: '2030-01-09T08:00:00.000Z',
        by: 'Test User 2',
        amount: '40.00',
      },
      total: '760.00',
      balance: '760.00',
    });
    await openIt();
    expect(screen.getByText('Price changed by Test User 2: Synthetic deal')).toBeTruthy();
    expect(screen.getByText('KES 1,000', { selector: 's' })).toBeTruthy();
    expect(screen.getByText('Discount: 5%, Synthetic loyalty')).toBeTruthy();
    expect(screen.getByText('Overdue since 17 Jan 2030')).toBeTruthy();
    expect(screen.getByText('Balance due')).toBeTruthy();
    none('Change price of Synthetic test 2');
    expect(document.body.textContent).not.toMatch(/VAT/);
    // Titles stay in the browser's history.
    expect(document.title).not.toContain('Test Patient');
  });

  it('shows someone who only reads no way to change it', async () => {
    inLabAs('lab_technician');
    shows(partPaid);
    await openIt();
    expect(screen.getByText('Partially paid')).toBeTruthy();
    for (const name of [/^Change/, /^Add/, /^Void/, 'Cancel invoice', 'Record payment']) none(name);
  });

  it('gives a credit visit no payment panel, but its prices can change', async () => {
    inLabAs('finance_officer');
    shows({
      ...invoice,
      dueDate: null,
      billTo: {
        providerId: id(41),
        name: 'Test Provider 1',
        kind: 'clinic',
        memberNumber: 'TST-0042',
      },
    });
    await openIt();
    expect(screen.getByRole('link', { name: 'Test Provider 1' })).toBeTruthy();
    expect(screen.getByText('TST-0042')).toBeTruthy();
    expect(screen.getByText('Test Provider 1 pays for this visit.')).toBeTruthy();
    none('Record payment');
    expect(await button('Change price of Synthetic test 1')).toBeTruthy();
  });

  it('is only to look at on a phone, in a suspended lab, and once cancelled', async () => {
    shows(invoice);
    const nothing = async () => {
      shows(invoice);
      await openIt();
      for (const name of [/^Change/, /^Add/, 'Cancel invoice', 'Record payment']) none(name);
      cleanup();
    };
    inLabAs('lab_admin', 'suspended');
    await nothing();
    inLabAs('lab_admin');
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); // prettier-ignore
    await nothing();
    vi.stubGlobal('matchMedia', undefined);
    shows({
      ...invoice,
      status: 'cancelled',
      cancelled: { at: '2030-01-10T08:00:00.000Z', by: 'Test User 1', reason: 'Synthetic reason' },
    });
    await openIt();
    expect(screen.getByText(/by Test User 1: Synthetic reason/)).toBeTruthy();
    for (const name of [/^Change/, /^Add/, 'Cancel invoice', 'Record payment']) none(name);
  });

  it('leaves the screen when a shared computer locks (SEC-C-51)', async () => {
    inLabAs('finance_officer');
    api.on('GET /me', { body: meAs('active', true) });
    shows(invoice);
    await openIt();
    act(() => {
      locked.set(true);
    });
    await waitFor(() => {
      expect(screen.queryByText('Test Patient 1')).toBeNull();
    });
  });
});

describe('changing it', () => {
  it('changes one price with a reason, and loads the invoice again', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    api.on(`PUT ${URL}/lines/${id(1)}/price`, { status: 204 });
    expect(setLinePrice.path).toContain('/lines/:lineId/price');
    await openIt();
    await user.click(await button('Change price of Synthetic test 1'));
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByText('Say why, in a few words.')).toBeTruthy();
    await user.clear(dialog.getByLabelText('New price (KES)'));
    await user.type(dialog.getByLabelText('New price (KES)'), '1,250.50');
    await user.type(dialog.getByLabelText('Reason'), 'Synthetic deal');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Price changed')).toBeTruthy();
    const [sent] = api.calls(`PUT ${URL}/lines/${id(1)}/price`);
    expect(sent?.body).toEqual({ price: '1250.50', reason: 'Synthetic deal' });
    expect(api.calls(`GET ${URL}`)).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('adds a discount, and takes it off', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    api.on(`PUT ${URL}/discount`, { status: 204 });
    expect(setDiscount.path).toContain('/discount');
    await openIt();
    await user.click(await button('Add discount'));
    const add = within(screen.getByRole('dialog'));
    await user.type(add.getByLabelText('Percentage', { selector: '[inputmode]' }), '101');
    await user.type(add.getByLabelText('Name of the discount'), 'Synthetic loyalty');
    await user.click(add.getByRole('button', { name: 'Save' }));
    expect(add.getByText('Enter a percentage above 0, up to 100.')).toBeTruthy();
    await user.click(add.getByRole('radio', { name: 'Amount' }));
    shows({
      ...invoice,
      discount: {
        kind: 'amount',
        value: '101.00',
        label: 'Synthetic loyalty',
        at: '2030-01-09T08:00:00.000Z',
        by: null,
        amount: '101.00',
      },
      total: '1899.00',
      balance: '1899.00',
    });
    await user.click(add.getByRole('button', { name: 'Save' }));
    await user.click(await button('Change discount'));
    await user.click(await button('Take off'));
    await screen.findByText('Discount taken off');
    expect(api.calls(`PUT ${URL}/discount`).map((c) => c.body)).toEqual([
      { discount: { kind: 'amount', value: '101', label: 'Synthetic loyalty' } },
      { discount: null },
    ]);
  });

  it('is not offered once anything is paid (D-114)', async () => {
    inLabAs('finance_officer');
    shows(partPaid);
    await openIt();
    for (const name of [/^Change/, /^Add/, 'Cancel invoice']) none(name);
    expect(screen.getByText(/^Prices are locked because a payment is recorded/)).toBeTruthy();
    expect(await button('Void payment of KES 500')).toBeTruthy();
  });

  it('cancels it with a reason from the list or in their own words', async () => {
    inLabAs('finance_officer');
    shows(invoice);
    api.on(`POST ${URL}/cancel`, { status: 204 });
    expect(cancelInvoice.stepUp).toBe(true);
    await openIt();
    await user.click(await button('Cancel invoice'));
    const dialog = within(screen.getByRole('dialog'));
    const go = dialog.getByRole('button', { name: 'Cancel invoice' });
    await user.click(go);
    expect(dialog.getByText('Tell us why. This is kept with the invoice.')).toBeTruthy();
    await user.selectOptions(dialog.getByLabelText('Reason'), 'Other');
    await user.click(go);
    expect(api.calls(`POST ${URL}/cancel`)).toEqual([]);
    await user.type(dialog.getByLabelText('Say why'), 'Synthetic reason');
    await user.click(go);
    await screen.findByText('Invoice cancelled');
    expect(api.calls(`POST ${URL}/cancel`)[0]?.body).toEqual({ reason: 'Synthetic reason' });
  });
});

describe('payments (REQ-FIN-05, REQ-FIN-06)', () => {
  const PAY = `POST ${URL}/payments`;

  it('records one, and asks for the rest next', async () => {
    inLabAs('receptionist');
    shows(invoice);
    await openIt();
    const amount = screen.getByLabelText<HTMLInputElement>('Amount (KES)');
    expect(amount.value).toBe('2000');
    expect(screen.getByLabelText<HTMLInputElement>('Date paid').value).toBe('2030-01-10');
    const record = await button('Record payment');
    await user.clear(amount);
    await user.type(amount, '2,000.01');
    await user.click(record);
    expect(screen.getByText("That's more than the balance due of KES 2,000.")).toBeTruthy();
    expect(screen.getByText(/^Enter the code from the M-Pesa message/)).toBeTruthy();
    expect(api.calls(PAY)).toEqual([]);
    await user.clear(amount);
    await user.type(amount, '500');
    await user.type(screen.getByLabelText('M-Pesa code'), 'TST0000001');
    api.on(PAY, () => {
      shows(partPaid);
      return { status: 201, body: { id: id(31) } };
    });
    await user.click(record);
    expect(await screen.findByText('Payment recorded')).toBeTruthy();
    expect(api.calls(PAY)[0]?.body).toEqual({
      amount: '500',
      method: 'mpesa',
      reference: 'TST0000001',
      paidOn: '2030-01-10',
    });
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Amount (KES)').value).toBe('1500');
    });
    expect(screen.getByLabelText<HTMLInputElement>('M-Pesa code').value).toBe('');
    // The front desk never voids.
    none(/^Void/);
  });

  it('sends the same payment with the same key after a lost answer', async () => {
    inLabAs('receptionist');
    shows(invoice);
    api.on(PAY, { status: 502, body: {} });
    await openIt();
    await user.click(screen.getByRole('radio', { name: 'Cash' }));
    expect(screen.getByLabelText('Receipt number')).toBeTruthy();
    const record = await button('Record payment');
    await user.click(record);
    await screen.findByText(/could not be reached/);
    await user.click(record);
    await waitFor(() => {
      expect(api.calls(PAY)).toHaveLength(2);
    });
    const keys = api.calls(PAY).map((c) => c.headers[HEADERS.idempotencyKey]);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(api.calls(PAY)[0]?.body).toMatchObject({ method: 'cash', reference: null });
  });

  it('takes no day too long before the invoice', async () => {
    inLabAs('receptionist');
    shows(invoice);
    await openIt();
    await user.click(screen.getByRole('radio', { name: 'Cash' }));
    const paidOn = screen.getByLabelText('Date paid');
    await user.clear(paidOn);
    await user.type(paidOn, '2029-12-08');
    await user.click(await button('Record payment'));
    expect(screen.getByText('Pick a date between 9 Dec 2029 and today.')).toBeTruthy();
    expect(api.calls(PAY)).toEqual([]);
  });

  it('says which field the API refused', async () => {
    inLabAs('receptionist');
    shows(invoice);
    api.on(PAY, problem('VALIDATION_FAILED', { errors: [{ pointer: '/body/reference', code: 'used', message: 'This M-Pesa code is already on INV-2030-0002. Check the code.' }] })); // prettier-ignore
    await openIt();
    await user.type(screen.getByLabelText('M-Pesa code'), 'TST0000001');
    await user.click(await button('Record payment'));
    expect(
      await screen.findByText('This M-Pesa code is already on INV-2030-0002. Check the code.'),
    ).toBeTruthy();
  });

  it('voids one after a fresh code, and keeps it struck through', async () => {
    inLabAs('finance_officer');
    api.on('GET /me', { body: { ...meAs(), user: { ...meAs().user, mfaEnabled: true } } });
    shows(partPaid);
    const VOID = `POST ${LAB}/payments/${id(31)}/void`;
    expect(voidPayment.stepUp).toBe(true);
    api.on(VOID, problem('MFA_REQUIRED'));
    await openIt();
    await user.click(await button('Void payment of KES 500'));
    await user.selectOptions(screen.getByLabelText('Reason'), 'Entered twice');
    await user.click(await button('Void payment'));
    await user.type(await screen.findByLabelText('Code'), '000000');
    api.answer(stepUp, { codesLeft: 10 });
    api.on(VOID, () => {
      shows({
        ...invoice,
        payments: [
          payment({
            voided: { at: '2030-01-10T09:00:00.000Z', by: 'Test User 2', reason: 'Entered twice' },
          }),
        ],
      });
      return { status: 204 };
    });
    await user.click(await button('Confirm'));
    expect(await screen.findByText('Voided by Test User 2: Entered twice')).toBeTruthy();
    expect(api.calls(VOID).map((c) => c.body)).toEqual([
      { reason: 'Entered twice' },
      { reason: 'Entered twice' },
    ]);
    none(/^Void/);
  });
});
