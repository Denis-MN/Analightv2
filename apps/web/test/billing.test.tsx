// @vitest-environment jsdom
// One invoice (W-15) and the list (W-14) against a fake API. REQ-FIN-01 to 07, REQ-PRV-04,
// D-36, SEC-C-51. Made-up people only (D-73).
import {
  cancelInvoice,
  changePayer,
  downloadInvoice,
  getInvoice,
  HEADERS,
  labContext,
  listProviders,
  permissionsOf,
  listAllProviderInvoices,
  searchInvoices,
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
  payerChanged: null,
  providerInvoice: null,
  providerPayments: [],
  requester: null,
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
  const router = makeRouter(client, createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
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
  await import('../src/features/billing/invoices-page.js');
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

describe('the PDF (W-16, D-02, D-46)', () => {
  const went = vi.fn();
  const PDF = 'https://files.example.test/invoice.pdf';
  const ready = { state: 'ready' as const, url: PDF, expiresAt: '2030-01-10T08:01:00.000Z' };
  beforeEach(() => {
    went.mockClear();
    vi.stubGlobal('location', { assign: went });
  });

  it('downloads once it is made, and the invoice may be Sent then', async () => {
    inLabAs('receptionist');
    shows(invoice);
    api.answer(downloadInvoice, { state: 'preparing' }, `${URL}/pdf`);
    await openIt();
    await user.click(await button('Download PDF'));
    expect(await button('Preparing PDF')).toBeTruthy();
    expect(went).not.toHaveBeenCalled();
    api.answer(downloadInvoice, ready, `${URL}/pdf`);
    shows({ ...invoice, status: 'sent' });
    await waitFor(() => { expect(went).toHaveBeenCalledWith(PDF); }, { timeout: 4000 }); // prettier-ignore
    expect(await screen.findByText('Sent')).toBeTruthy();
    expect(await button('Download PDF')).toBeTruthy();
  });

  it('opens in a new tab to print, which knows nothing of this page', async () => {
    inLabAs('receptionist');
    shows(invoice);
    const tab = vi.fn();
    vi.stubGlobal('open', tab);
    api.answer(downloadInvoice, ready, `${URL}/pdf`);
    await openIt();
    await user.click(await button('Print'));
    await waitFor(() => {
      expect(tab).toHaveBeenCalledWith(PDF, '_blank', 'noopener,noreferrer');
    });
    expect(went).not.toHaveBeenCalled();
    expect(api.calls(`POST ${URL}/pdf`)[0]?.body).toEqual({ use: 'print' });
  });

  it('asks for one more press when the PDF came too late to open by itself', async () => {
    inLabAs('receptionist');
    shows(invoice);
    const tab = vi.fn();
    vi.stubGlobal('open', tab);
    const active = { isActive: false };
    Object.defineProperty(navigator, 'userActivation', { value: active, configurable: true });
    api.answer(downloadInvoice, ready, `${URL}/pdf`);
    await openIt();
    await user.click(await button('Print'));
    const again = await button('Open to print');
    expect(tab).not.toHaveBeenCalled();
    active.isActive = true;
    await user.click(again);
    await waitFor(() => {
      expect(tab).toHaveBeenCalledOnce();
    });
    expect(await button('Print')).toBeTruthy();
    Reflect.deleteProperty(navigator, 'userActivation');
  });

  it('downloads nothing once a shared computer is locked (SEC-C-51)', async () => {
    inLabAs('receptionist');
    api.on('GET /me', { body: meAs('active', true) });
    shows(invoice);
    api.answer(downloadInvoice, { state: 'preparing' }, `${URL}/pdf`);
    await openIt();
    await user.click(await button('Download PDF'));
    await button('Preparing PDF');
    act(() => {
      locked.set(true);
    });
    api.answer(downloadInvoice, ready, `${URL}/pdf`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(went).not.toHaveBeenCalled();
  });

  it('is not for a lab that is still being verified', async () => {
    inLabAs('receptionist', 'pending_review');
    shows(invoice);
    await openIt();
    expect(screen.getByText("Invoice PDFs can't be made until your lab is verified.")).toBeTruthy();
    none('Download PDF');
    none('Print');
  });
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

  it('moves the visit to a provider and back, with a reason (REQ-PRV-02, D-87)', async () => {
    inLabAs('finance_officer');
    api.answer(listProviders, { data: [
      { id: id(41), name: 'Test Provider 1', kind: 'clinic', termsDays: 30, active: true },
      { id: id(42), name: 'Test Provider 2', kind: 'clinic', termsDays: 30, active: false },
    ] }, `${LAB}/providers`); // prettier-ignore
    shows({ ...invoice, requester: { name: 'Test Provider 1', keptFrom: false } });
    api.on(`PUT ${URL}/payer`, { status: 204 });
    expect(changePayer.path).toContain('/payer');
    await openIt();
    await user.click(await button('Change who pays'));
    const dialog = within(screen.getByRole('dialog'));
    const save = () => user.click(dialog.getByRole('button', { name: 'Save' }));
    await save();
    expect(dialog.getByText('They already pay for this visit.')).toBeTruthy();
    await user.click(dialog.getByRole('radio', { name: 'Credit' }));
    await save();
    expect(dialog.getByText('Pick a provider.')).toBeTruthy();
    expect(dialog.queryByRole('option', { name: /Test Provider 2/ })).toBeNull();
    await user.selectOptions(dialog.getByLabelText('Bill to'), id(41));
    await user.type(dialog.getByLabelText('Member number'), 'TST-0042');
    await user.click(dialog.getByLabelText("Don't share results with Test Provider 1"));
    await user.type(dialog.getByLabelText('Reason'), 'Synthetic mistake');
    shows({
      ...invoice,
      dueDate: null,
      billTo: { providerId: id(41), name: 'Test Provider 1', kind: 'clinic', memberNumber: null },
      payerChanged: { at: '2030-01-10T08:00:00.000Z', by: 'Test User 1', reason: 'Synthetic mistake', from: null }, // prettier-ignore
      requester: { name: 'Test Provider 1', keptFrom: true },
    });
    await save();
    expect(await screen.findByText('Saved who pays')).toBeTruthy();
    expect(screen.getByText('Changed from cash by Test User 1: Synthetic mistake')).toBeTruthy();
    expect(api.calls(`PUT ${URL}/payer`)[0]?.body).toEqual({
      payment: { mode: 'credit', providerId: id(41), memberNumber: 'TST-0042', keepFromRequester: true }, // prettier-ignore
      reason: 'Synthetic mistake',
    });

    await user.click(await button('Change who pays'));
    const again = within(screen.getByRole('dialog'));
    expect(again.getByText(/^Results are not shared with Test Provider 1/)).toBeTruthy();
    await user.click(again.getByRole('radio', { name: 'Cash' }));
    expect(again.getByText('The patient pays at the lab, within 7 days from today.')).toBeTruthy();
    await user.type(again.getByLabelText('Reason'), 'Synthetic');
    await user.click(again.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(api.calls(`PUT ${URL}/payer`)[1]?.body).toEqual({ payment: { mode: 'cash' }, reason: 'Synthetic' }); // prettier-ignore
    });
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

  it('is not offered while the visit is on a provider invoice (W-15, REQ-PRV-04)', async () => {
    inLabAs('finance_officer');
    shows({ ...invoice, providerInvoice: { id: id(51), invoiceNumber: 'PRV-2030-0001' } });
    await openIt();
    expect(screen.getByText('PRV-2030-0001')).toBeTruthy();
    for (const name of [/^Change/, /^Add/, 'Cancel invoice']) none(name);
    expect(screen.getByText(/^Prices are locked because this visit is on a provider/)).toBeTruthy();
  });

  it('shows what the provider paid for the visit, to look at only (W-15, REQ-PRV-06)', async () => {
    inLabAs('finance_officer');
    shows({
      ...invoice,
      status: 'partially_paid',
      billTo: { providerId: id(41), name: 'Test Provider 1', kind: 'clinic', memberNumber: null },
      dueDate: null,
      paid: '500.00',
      balance: '1500.00',
      providerInvoice: { id: id(51), invoiceNumber: 'PRV-2030-0001' },
      providerPayments: [
        { id: id(61), invoiceNumber: 'PRV-2030-0001', amount: '500.00', method: 'bank', reference: 'TST-77', paidOn: '2030-01-10', by: 'Test User 1', splitChangedBy: null }, // prettier-ignore
        { id: id(62), invoiceNumber: 'PRV-2030-0001', amount: '100.00', method: 'cheque', reference: 'TST-78', paidOn: '2030-01-10', by: 'Test User 1', splitChangedBy: 'Test User 2' }, // prettier-ignore
      ],
    });
    await openIt();
    const items = within(screen.getByRole('list', { name: 'Payments' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'From PRV-2030-0001, bank transfer TST-77Paid 10 Jan 2030. Recorded by Test User 1KES 500',
      'From PRV-2030-0001, cheque TST-78Paid 10 Jan 2030. Recorded by Test User 1. Split changed by Test User 2KES 100',
    ]);
    none(/^Void/);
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

describe('the invoice list (W-14, REQ-FIN-01)', () => {
  type Found = AnswerOf<typeof searchInvoices>;
  const SEARCH = `POST ${LAB}/invoices/search`;
  const NOTHING = {
    term: '',
    status: null,
    payment: null,
    providerId: null,
    issued: null,
    page: 1,
  };
  const row = (n: number, over: Partial<Found['data'][number]> = {}): Found['data'][number] => ({
    id: id(920 + n),
    invoiceNumber: `INV-2030-000${String(n)}`,
    status: 'pending',
    patient: { id: id(10 + n), patientNumber: `TST-000${String(n)}`, fullName: `Test Patient ${String(n)}` }, // prettier-ignore
    billTo: null,
    providerInvoice: null,
    issueDate: '2030-01-09',
    total: '1000.00',
    balance: '1000.00',
    ...over,
  });
  const sums = {
    invoiced: '1234567.50',
    collected: '1000.00',
    owedByPatients: '2000.00',
    overdue: 3,
    onCredit: '500.00',
    creditVisits: 1,
  };
  const finds = (data: Found['data'], total = data.length) => {
    api.on(SEARCH, ({ body }) => ({
      body: searchInvoices.response.parse({ data, total, page: (body as { page: number }).page, sums }),
    })); // prettier-ignore
  };
  const asked = () => api.calls(SEARCH).map((c) => c.body);
  const providers = () => {
    api.answer(listProviders, { data: [{ id: id(41), name: 'Test Provider 1', kind: 'clinic', termsDays: 30, active: true }] }, `${LAB}/providers`); // prettier-ignore
  };
  const openList = () => open('/l/test-lab-a/finance/invoices');

  it('lists them with the sums of everything that matches', async () => {
    inLabAs('finance_officer');
    providers();
    finds([
      row(1, { status: 'overdue' }),
      row(2, { status: 'cancelled', balance: '0.00' }),
      row(3, { status: 'cancelled', total: '0.00', balance: '0.00' }),
      row(4, { billTo: { providerId: id(41), name: 'Test Provider 1' } }),
      row(5, {
        billTo: { providerId: id(41), name: 'Test Provider 1' },
        providerInvoice: { id: id(51), invoiceNumber: 'PRV-2030-0001' },
      }),
    ]);
    openList();
    const table = within(await screen.findByRole('table'));
    expect(asked()).toEqual([NOTHING]);
    expect(screen.getByText('KES 1,234,567.50')).toBeTruthy();
    expect(screen.getByText('3 overdue')).toBeTruthy();
    expect(screen.getByText('1 visit')).toBeTruthy();
    expect(screen.getByText('Showing 1 to 5 of 5 invoices.')).toBeTruthy();
    const link = table.getByRole('link', { name: 'INV-2030-0001' });
    expect(link.getAttribute('href')).toBe(`/l/test-lab-a/finance/invoices/${id(921)}`);
    expect(table.getByText('Not on a provider invoice yet')).toBeTruthy();
    expect(table.getByText('On PRV-2030-0001')).toBeTruthy();
    // Struck through once cancelled, but not when nothing was left on it (D-114).
    const totals = table.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[4]?.firstElementChild?.className); // prettier-ignore
    expect(totals.map((c) => c?.includes('line-through') ?? false)).toEqual([false, true, false, false, false]); // prettier-ignore
  });

  it('shows the invoices of every provider to those who see providers (REQ-PRV-05)', async () => {
    inLabAs('auditor');
    providers();
    finds([row(1)]);
    const invoice = {
      id: id(51),
      invoiceNumber: 'PRV-2030-0001',
      status: 'issued' as const,
      periodFrom: '2030-01-01',
      periodTo: '2030-01-03',
      issueDate: '2030-01-10',
      dueDate: '2030-02-09',
      visits: 3,
      total: '2800.00',
      paid: '0.00',
      balance: '2800.00',
      provider: { id: id(41), name: 'Test Provider 1' },
    };
    api.answer(
      listAllProviderInvoices,
      { data: [invoice], more: true },
      `${LAB}/provider-invoices`,
    );
    openList();
    await screen.findByText('INV-2030-0001');
    await user.click(await button('Provider invoices'));
    const table = within(await screen.findByRole('table', { name: 'Provider invoices' }));
    expect(table.getByText('Test Provider 1')).toBeTruthy();
    expect(table.getByRole('link').getAttribute('href')).toBe(
      `/l/test-lab-a/finance/providers/${id(41)}/invoices/${id(51)}`,
    );
    expect(screen.getByText(/^Only the last 1 are here/)).toBeTruthy();
    expect(screen.queryByText('INV-2030-0001')).toBeNull();
    cleanup();
    inLabAs('pathologist');
    openList();
    await screen.findByText('INV-2030-0001');
    expect(screen.queryByRole('button', { name: 'Provider invoices' })).toBeNull();
  });

  it('asks again for each filter, from the first page, with the words out of the address', async () => {
    inLabAs('finance_officer');
    providers();
    finds([row(1)], 60);
    const router = openList();
    expect(
      await screen.findByText('Showing 1 to 1 of 60 invoices. Totals above cover all 60.'),
    ).toBeTruthy();
    await user.click(await button('Next'));
    await waitFor(() => {
      expect(asked().at(-1)).toEqual({ ...NOTHING, page: 2 });
    });
    await user.selectOptions(screen.getByLabelText('Status'), 'Overdue');
    await user.selectOptions(screen.getByLabelText('Payment'), 'Credit');
    await user.selectOptions(screen.getByLabelText('Provider'), 'Test Provider 1');
    await user.selectOptions(screen.getByLabelText('Date'), 'This week');
    await user.type(screen.getByLabelText('Search invoices'), 'zebra');
    await waitFor(() => {
      expect(asked().at(-1)).toEqual({
        term: 'zebra',
        status: 'overdue',
        payment: 'credit',
        providerId: id(41),
        issued: { kind: 'this', period: 'week' },
        page: 1,
      });
    });
    expect(router.state.location.href).not.toContain('zebra');
    await user.click(await button('Clear filters'));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Search invoices').value).toBe('');
    });
    none('Clear filters');
    // Dates are asked about once both are there.
    const before = asked().length;
    await user.selectOptions(screen.getByLabelText('Date'), 'Pick dates');
    expect(screen.getByText('Choose both dates.')).toBeTruthy();
    await user.type(screen.getByLabelText('From'), '2030-01-02');
    expect(asked()).toHaveLength(before);
    await user.type(screen.getByLabelText('To'), '2030-01-09');
    await waitFor(() => {
      expect(asked().at(-1)).toEqual({ ...NOTHING, issued: { kind: 'between', from: '2030-01-02', to: '2030-01-09' } }); // prettier-ignore
    });
  });

  it('says so when there are none, or none that match', async () => {
    inLabAs('receptionist');
    providers();
    finds([]);
    openList();
    expect(await screen.findByText(/^No invoices yet/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Order tests' })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Status'), 'Paid');
    expect(await screen.findByText('No invoice matches these filters.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Order tests' })).toBeNull();
  });

  it('leaves the screen when a shared computer locks (SEC-C-51)', async () => {
    inLabAs('finance_officer');
    providers();
    api.on('GET /me', { body: meAs('active', true) });
    finds([row(1)]);
    openList();
    await screen.findByText('Test Patient 1');
    act(() => {
      locked.set(true);
    });
    await waitFor(() => {
      expect(screen.queryByText('Test Patient 1')).toBeNull();
    });
  });
});
