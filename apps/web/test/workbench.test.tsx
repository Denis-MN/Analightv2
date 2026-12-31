// @vitest-environment jsdom
// The workbench (W-07), result entry (W-08) and a result's history (W-10) against a
// fake API. REQ-LAB-01 to 06, REQ-LAB-12, REQ-ORD-06, SEC-C-51, D-36. Made-up people only.
import {
  getCatalog,
  getVisitResults,
  labContext,
  listResultVersions,
  permissionsOf,
  USUAL_NAMES,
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
import {
  limitsLabel,
  whoLabel,
  type BenchTest,
  type BenchVisit,
  type Range,
  type VisitResults,
  type Worklist,
} from '../src/shared/data/results.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TODAY = '2030-01-09';
const [VISIT, OTHER, CAT, CAT2] = [id(801), id(802), id(601), id(602)];
const [NUM, BIN, TXT] = [id(911), id(912), id(913)];
const RESULT = (test: string) => `PUT ${LAB}/order-tests/${test}/result`;

const base = {
  visitId: VISIT,
  visitNumber: 'VIS-2030-0001',
  patient: { id: id(1), patientNumber: 'TST-0001', fullName: 'Test Patient 1', sex: 'female', age: { value: 40, unit: 'years', estimated: false } }, // prettier-ignore
  ordered: { date: TODAY, time: '07:30' },
  collected: { date: TODAY, time: '07:25' },
  requestedBy: null,
} as const;
const chip = (test: string, name: string, over: object = {}) => ({
  id: test,
  name,
  categoryId: CAT,
  specimen: 'Serum',
  status: 'pending' as const,
  amending: false,
  sentBack: null,
  ...over,
});
const one: BenchVisit = {
  ...base,
  orders: [
    { id: id(901), name: 'Synthetic PKG-1', isPackage: true, tests: [chip(NUM, 'Synthetic number'), chip(BIN, 'Synthetic binary')] }, // prettier-ignore
    { id: id(902), name: 'Synthetic text', isPackage: false, tests: [chip(TXT, 'Synthetic text', { specimen: 'Urine' })] }, // prettier-ignore
  ],
};
const two: BenchVisit = {
  ...base,
  visitId: OTHER,
  visitNumber: 'VIS-2030-0002',
  patient: { ...base.patient, id: id(2), patientNumber: 'TST-0002', fullName: 'Test Patient 2' },
  ordered: { date: '2030-01-07', time: '16:10' },
  requestedBy: 'Test Clinic',
  orders: [
    { id: id(903), name: 'Synthetic other', isPackage: false, tests: [chip(id(914), 'Synthetic other', { categoryId: CAT2 })] }, // prettier-ignore
  ],
};
const range: Range = { sex: null, fromMonths: 144, toMonths: null, veryLow: '2.0', low: '4.0', high: '11.5', veryHigh: '30.0' }; // prettier-ignore
const test = (testId: string, name: string, kind: BenchTest['kind'], over: Partial<BenchTest> = {}): BenchTest => ({ id: testId, package: null, code: 'TST-1', name, kind, unit: null, specimen: 'Serum', range: null, stage: over.result ? 'approve' : 'pending', result: null, previous: null, amends: null, amending: null, ...over }); // prettier-ignore
const bench: VisitResults = {
  ...base,
  doctor: null,
  tests: [
    test(NUM, 'Synthetic number', 'number', {
      package: 'Synthetic PKG-1',
      unit: 'g/L',
      range,
      previous: { value: '12.0', unit: 'g/L', flag: 'high', collectedOn: '2029-12-01' },
    }),
    test(BIN, 'Synthetic binary', 'binary', { package: 'Synthetic PKG-1' }),
    test(TXT, 'Synthetic text', 'text'),
  ],
};
const entered = (value: string, over: object = {}) => ({ version: 1, value, flag: null, range: null, note: null, reason: null, enteredBy: 'Test User 2', enteredAt: '2030-01-09T05:00:00.000Z', steps: [], ...over }); // prettier-ignore

/** Also the bench as it is for one status and one day. */
const lists = (data: BenchVisit[], query = 'status=pending', over: Partial<Worklist> = {}) =>
  api.on(`GET ${LAB}/worklist?${query}`, {
    body: {
      today: TODAY,
      counts: { pending: 2, oldest: '2030-01-07T13:10:00.000Z', returned: 0, completedToday: 3 },
      more: false,
      data,
      ...over,
    },
  });
const shows = (v: VisitResults = bench) =>
  api.answer(getVisitResults, v, `${LAB}/visits/${VISIT}/results`);
/** Saves as the API does: the next version, and the flag this test says. */
const takes = (testId: string, flag: string | null = null) =>
  api.on(RESULT(testId), ({ body }) => ({
    body: { version: (body as { version: number }).version + 1, flag, stage: 'approve' },
  }));
const sent = (testId: string) => api.calls(RESULT(testId)).map((c) => c.body);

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
function open(path = '/workbench') {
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
const cards = () =>
  screen.queryAllByRole('listitem', { name: /VIS-/ }).map((c) => c.getAttribute('aria-label'));
const field = () => screen.getByLabelText<HTMLInputElement>('Result');
/** The dialog, on its first test to do. */
async function enter(): Promise<void> {
  await user.click(await screen.findByRole('button', { name: /^Enter results of Test Patient 1/ }));
  await screen.findByRole('heading', { level: 3 });
}
const step = () => screen.getByRole('heading', { level: 3 }).textContent;

beforeAll(async () => {
  await import('../src/features/worklist/workbench-page.js');
  await import('../src/features/orders/cancel-order.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  screenOf(1440);
  vi.useFakeTimers({ now: new Date('2030-01-09T06:20:00.000Z'), toFake: ['Date'] });
  localStorage.clear();
  sessionStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  api.answer(
    getCatalog,
    {
      categories: [
        { id: CAT, name: 'Synthetic A', subcategories: [] },
        { id: CAT2, name: 'Synthetic B', subcategories: [] },
      ],
      items: [],
      specimens: [],
    },
    `${LAB}/catalog`,
  );
  lists([two, one]);
  shows();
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

describe('the workbench (W-07)', () => {
  it('shows what waits, by day, oldest first, with how far each visit is', async () => {
    inLabAs('lab_technician');
    const orders = one.orders.map((o, i) => i > 0 ? o : { ...o, tests: o.tests.map((t, n) => (n === 0 ? { ...t, status: 'entered' as const } : t)) }); // prettier-ignore
    lists([two, { ...one, orders }]);
    open();
    expect(await screen.findByRole('heading', { level: 2, name: 'Monday 7 January' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Today · Wednesday 9 January' })).toBeTruthy(); // prettier-ignore
    expect(cards()).toEqual(['Test Patient 2, VIS-2030-0002', 'Test Patient 1, VIS-2030-0001']);
    expect(screen.getByRole('button', { name: 'Pending · 2' }).getAttribute('aria-pressed')).toBe('true'); // prettier-ignore
    expect(screen.getByText('Oldest 1 day')).toBeTruthy();
    const card = within(screen.getByRole('listitem', { name: /VIS-2030-0001/ }));
    expect(card.getByText(/Female, 40 y · Referred by Self · Serum, Urine$/)).toBeTruthy();
    expect(card.getByText('1 of 3 entered')).toBeTruthy();
    expect(card.getByText('Synthetic PKG-1 · 2')).toBeTruthy();
    expect(card.getByText('1 pending')).toBeTruthy();
    expect(card.getByText('07:30')).toBeTruthy();
    expect(document.title).toBe('Workbench · Laki Health');
  });

  it('finds a patient and filters by category. The words typed are not in the address', async () => {
    inLabAs('lab_technician');
    const router = open();
    await screen.findByText('Test Patient 1');
    await user.type(screen.getByLabelText('Patient name or ID'), 'tst-0002');
    expect(cards()).toEqual(['Test Patient 2, VIS-2030-0002']);
    expect(router.state.location.href).not.toContain('0002');
    expect(sessionStorage).toHaveLength(0);
    await user.clear(screen.getByLabelText('Patient name or ID'));
    await user.selectOptions(screen.getByLabelText('Category'), 'Synthetic A');
    await waitFor(() => {
      expect(cards()).toEqual(['Test Patient 1, VIS-2030-0001']);
    });
    expect(router.state.location.search).toEqual({ category: CAT });
    await user.type(screen.getByLabelText('Patient name or ID'), 'nobody');
    expect(screen.getByText('No visit here matches. Change the search or the category.')).toBeTruthy(); // prettier-ignore
  });

  it("shows finished visits of today, by the lab's own day, or another", async () => {
    inLabAs('lab_technician');
    const done = { ...two, orders: two.orders.map((o) => ({ ...o, tests: o.tests.map((t) => ({ ...t, status: 'entered' as const })) })) }; // prettier-ignore
    lists([done], `status=completed&from=${TODAY}&to=${TODAY}`);
    lists([], 'status=completed&from=2030-01-02&to=2030-01-02');
    open();
    await screen.findByText('Test Patient 1');
    expect(screen.queryByLabelText('Completed on')).toBeNull();
    await click('Completed');
    expect(await screen.findByRole('button', { name: /^Change results of Test Patient 2/ })).toBeTruthy(); // prettier-ignore
    const day = screen.getByLabelText<HTMLInputElement>('Completed on');
    expect([day.value, day.max]).toEqual([TODAY, TODAY]);
    // Half typed: nothing is asked for.
    fireEvent.change(day, { target: { value: '0002-01-02' } });
    fireEvent.change(day, { target: { value: '2030-01-02' } });
    expect(await screen.findByText('No visit was completed on this day.')).toBeTruthy();
  });

  it('says so when nothing waits, when more do than fit, and when it fails', async () => {
    inLabAs('lab_technician');
    lists([], undefined, { counts: { pending: 0, oldest: null, returned: 0, completedToday: 0 } });
    open();
    expect(await screen.findByText('Nothing waiting. New orders appear here as reception confirms them.')).toBeTruthy(); // prettier-ignore
    cleanup();
    lists([one], undefined, { more: true });
    open();
    expect(await screen.findByText(/^Only the oldest 1 visits are shown/)).toBeTruthy();
    cleanup();
    api.on(`GET ${LAB}/worklist?status=pending`, problem('SERVICE_UNAVAILABLE'));
    open();
    const again = await screen.findByRole('button', { name: 'Try again' });
    lists([one]);
    await user.click(again);
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
  });

  it.each([
    ['a phone', 'lab_technician', 'active', 400],
    ['a suspended lab', 'lab_technician', 'suspended', 1440],
  ] as const)('only looks on %s (D-36)', async (_, role, status, width) => {
    inLabAs(role, status);
    screenOf(width);
    open();
    await screen.findByText('Test Patient 1');
    expect(screen.queryByRole('button', { name: /^(Enter|Change) results/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull();
  });

  it('starts an Auditor on everything of today, and lets the front desk see none of it', async () => {
    lists([one], `status=all&from=${TODAY}&to=${TODAY}`);
    inLabAs('auditor');
    open();
    await screen.findByText('Test Patient 1');
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: /^Enter results/ })).toBeNull();
    cleanup();
    api.sent.length = 0;
    inLabAs('receptionist');
    open();
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('link', { name: 'Workbench' })).toBeNull();
    expect(api.sent.some((s) => s.path.includes('/worklist'))).toBe(false);
  });

  it('cancels an order nobody has started, with the same dialog as the visit', async () => {
    inLabAs('lab_technician');
    open();
    await user.click(await screen.findByRole('button', { name: /^More for Test Patient 1/ }));
    expect(screen.queryByRole('menuitem', { name: 'View history' })).toBeNull();
    await click('Cancel Synthetic PKG-1', 'menuitem');
    await screen.findByRole('dialog', { name: 'Cancel Synthetic PKG-1?' });
    await user.type(screen.getByLabelText('Reason'), 'Synthetic reason');
    api.on(`POST ${LAB}/orders/${id(901)}/cancel`, () => {
      lists([two]);
      return { status: 204 };
    });
    await click('Cancel order');
    await waitFor(() => {
      expect(cards()).toEqual(['Test Patient 2, VIS-2030-0002']);
    });
  });
});

describe('results that were sent back (REQ-LAB-15)', () => {
  const note = { by: 'Test User 3', at: '2030-01-09T06:00:00.000Z', comment: 'Synthetic comment' };
  const orders = one.orders.map((o, i) => ({ ...o, tests: o.tests.map((t) => ({ ...t, ...(i === 0 ? { status: 'returned' as const, sentBack: note } : { status: 'released' as const }) })) })); // prettier-ignore
  const back = (testId: string, value: string) => ({ stage: 'returned' as const, result: entered(value, { steps: [{ step: 'return', doctor: null, ...note }] }), id: testId }); // prettier-ignore

  it('have their own tab, with who sent them back and why', async () => {
    inLabAs('lab_technician');
    const counts = { pending: 2, oldest: null, returned: 1, completedToday: 0 };
    lists([two, one], undefined, { counts });
    lists([{ ...one, orders }], 'status=returned', { counts });
    const router = open();
    await user.click(await screen.findByRole('button', { name: 'Returned · 1' }));
    await waitFor(() => {
      expect(cards()).toEqual(['Test Patient 1, VIS-2030-0001']);
    });
    expect(router.state.location.search).toEqual({ show: 'returned' });
    const card = within(screen.getByRole('listitem', { name: /VIS-2030-0001/ }));
    // One note about both tests of the package.
    expect(within(card.getByRole('list', { name: 'Sent back' })).getAllByRole('listitem')).toHaveLength(1); // prettier-ignore
    expect(card.getByText('Synthetic number, Synthetic binary')).toBeTruthy();
    expect(card.getByText('“Synthetic comment”')).toBeTruthy();
    expect(card.getByText(/^Sent back by Test User 3, 9 Jan 2030/)).toBeTruthy();
    expect(card.getByText('1 of 3 entered')).toBeTruthy();
    expect(card.getByText('Released')).toBeTruthy();
    expect(card.getByRole('button', { name: /^Re-enter results of Test Patient 1/ })).toBeTruthy();
    expect(screen.queryByLabelText('Completed on')).toBeNull();
  });

  it('are entered again, even with the same value. An approved one is only shown', async () => {
    inLabAs('lab_technician');
    takes(NUM, 'normal');
    const [num, bin, txt] = bench.tests;
    if (!num || !bin || !txt) throw new Error('no tests');
    shows({ ...bench, tests: [{ ...bin, stage: 'released', result: entered('positive') }, { ...num, ...back(NUM, '5.0') }, { ...txt, stage: 'approve', result: entered('words') }] }); // prettier-ignore
    lists([{ ...one, orders }]);
    open();
    await user.click(await screen.findByRole('button', { name: /^Re-enter results/ }));
    await screen.findByRole('heading', { level: 3, name: 'Synthetic number' });
    expect(screen.getByText('Synthetic comment')).toBeTruthy();
    expect(field().value).toBe('5.0');
    await click(/^Synthetic binary/);
    expect(
      screen.getByText(
        "This result is released, so it can't be changed here. Its history shows who can amend it.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save and next' })).toBeNull();
    await click('Next');
    expect(step()).toBe('Synthetic number');
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/^They're waiting for approval\./)).toBeTruthy();
    expect(sent(NUM)).toMatchObject([{ version: 1, value: '5.0' }]);
  });

  it('offers no button for a visit where everything is approved', async () => {
    inLabAs('lab_technician');
    const released = one.orders.map((o) => ({ ...o, tests: o.tests.map((t) => ({ ...t, status: 'released' as const })) })); // prettier-ignore
    lists([{ ...one, orders: released }]);
    open();
    await screen.findByText('Test Patient 1');
    expect(screen.queryByRole('button', { name: /results of Test Patient 1/ })).toBeNull();
  });
});

describe('entering results (W-08)', () => {
  it('goes through every test with the keyboard only', async () => {
    inLabAs('lab_technician');
    takes(NUM, 'normal');
    takes(BIN);
    takes(TXT);
    open();
    await enter();
    expect(screen.getByRole('dialog', { name: 'Enter results · Synthetic PKG-1' })).toBeTruthy();
    expect(screen.getByText('Test 1 of 3')).toBeTruthy();
    expect(screen.getByText('4.0 to 11.5 g/L')).toBeTruthy();
    expect(screen.getByText('Any sex, 12 y and over')).toBeTruthy();
    expect(screen.getByText('12.0 g/L, 1 Dec 2029')).toBeTruthy();
    expect(document.activeElement).toBe(field());
    await user.keyboard('05.0');
    expect(screen.getByText('N · Normal')).toBeTruthy();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(step()).toBe('Synthetic binary');
    });
    expect(document.activeElement).toBe(screen.getByLabelText('Positive'));
    await user.keyboard(' {Enter}');
    await waitFor(() => {
      expect(step()).toBe('Synthetic text');
    });
    // Enter is a new line here.
    await user.keyboard('Synthetic{Enter}words{Control>}{Enter}{/Control}');
    expect(await screen.findByText('All results entered.')).toBeTruthy();
    const none = { version: 0, note: null, confirmed: false };
    expect(sent(NUM)).toEqual([{ ...none, value: '5.0' }]);
    expect(sent(BIN)).toEqual([{ ...none, value: 'positive' }]);
    expect(sent(TXT)).toEqual([{ ...none, value: 'Synthetic\nwords' }]);
    // One recorded look for the whole visit, and the list is loaded again at the end.
    expect(api.calls(`GET ${LAB}/visits/${VISIT}/results`)).toHaveLength(1);
    lists([two]);
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(cards()).toEqual(['Test Patient 2, VIS-2030-0002']);
    });
  });

  it('goes back and skips, and keeps what was typed', async () => {
    inLabAs('lab_technician');
    takes(BIN);
    open();
    await enter();
    await user.keyboard('5');
    await click('Skip for now');
    expect(step()).toBe('Synthetic binary');
    expect(screen.getByText('Not saved')).toBeTruthy();
    await user.click(screen.getByLabelText('Negative'));
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(step()).toBe('Synthetic number');
    expect(field().value).toBe('5');
    expect(api.sent.some((s) => s.method === 'PUT')).toBe(false);
    await click(/^Synthetic binary/);
    expect(screen.getByLabelText<HTMLInputElement>('Negative').checked).toBe(true);
  });

  it('refuses what is not a result before it is sent', async () => {
    inLabAs('lab_technician');
    open();
    await enter();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Type the result first.')).toBeTruthy();
    await user.keyboard('4,5{Enter}');
    expect(screen.getByText('Type a number, for example 4.5.')).toBeTruthy();
    expect(document.activeElement).toBe(field());
    await click('Skip for now');
    await click('Save and next');
    expect(screen.getByText('Choose Positive or Negative.')).toBeTruthy();
    expect(api.sent.some((s) => s.method === 'PUT')).toBe(false);
  });

  it('asks about a value beyond the critical limits. Enter twice does not save it', async () => {
    inLabAs('lab_technician');
    takes(NUM, 'critical_high');
    open();
    await enter();
    await user.keyboard('45');
    expect(screen.getByText('Critical high')).toBeTruthy();
    expect(screen.getByText('Check this value.')).toBeTruthy();
    await user.keyboard('{Enter}');
    const asks = await screen.findByRole('alertdialog', { name: 'Check this value' });
    expect(
      within(asks).getByText(/^45 g\/L is above the critical limit of 30.0 g\/L\. Save it/),
    ).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sent(NUM)).toEqual([]);
    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    await user.keyboard('{Enter}');
    await click("It's right, save");
    await waitFor(() => {
      expect(sent(NUM)).toMatchObject([{ value: '45', confirmed: true }]);
    });
  });

  it('keeps the value when saving fails, and tries again', async () => {
    inLabAs('lab_technician');
    api.on(RESULT(NUM), problem('SERVICE_UNAVAILABLE'));
    open();
    await enter();
    await user.keyboard('5{Enter}');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(field().value).toBe('5');
    takes(NUM, 'normal');
    await click('Save and next');
    await waitFor(() => {
      expect(step()).toBe('Synthetic binary');
    });
    expect(sent(NUM)).toHaveLength(2);
  });

  it("shows a colleague's newer result, and keeps what was typed", async () => {
    inLabAs('lab_technician');
    open();
    await enter();
    await user.keyboard('5');
    const [first, ...rest] = bench.tests;
    if (!first) throw new Error('no test');
    api.on(RESULT(NUM), () => {
      shows({ ...bench, tests: [{ ...first, result: entered('6.0', { flag: 'normal', range }) }, ...rest] }); // prettier-ignore
      return problem('VERSION_CONFLICT');
    });
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/^Someone else saved this result/)).toBeTruthy();
    expect(await screen.findByText('6.0 g/L')).toBeTruthy();
    expect(field().value).toBe('5');
    takes(NUM, 'normal');
    await click('Save and next');
    await waitFor(() => {
      expect(sent(NUM).at(-1)).toMatchObject({ version: 1, value: '5' });
    });
  });

  it('asks before typed work is lost, and only then', async () => {
    inLabAs('lab_technician');
    open();
    await enter();
    await user.keyboard('5{Escape}');
    await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    await click('Keep typing');
    expect(field().value).toBe('5');
    await user.clear(field());
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('takes patient and results off a locked shared computer, never what was typed (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    inLabAs('lab_technician');
    open();
    await enter();
    await user.keyboard('5');
    act(() => {
      locked.set(true);
    });
    expect(document.body.textContent).not.toMatch(/Test Patient|TST-000|12\.0/);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    act(() => {
      locked.set(false);
    });
    await waitFor(() => {
      expect(field().value).toBe('5');
    });
    expect(screen.getByText(/^Test Patient 1, TST-0001/)).toBeTruthy();
  });
});

describe('the history of a result (W-10)', () => {
  it('shows every version, newest first, for the test picked', async () => {
    inLabAs('auditor');
    const [num, bin, txt] = bench.tests;
    if (!num || !bin || !txt) throw new Error('no tests');
    shows({ ...bench, tests: [{ ...num, result: entered('45', { version: 2, flag: 'critical_high', range }) }, { ...bin, result: entered('positive') }, txt] }); // prettier-ignore
    const orders = one.orders.map((o) => ({ ...o, tests: o.tests.map((t) => ({ ...t, status: t.id === TXT ? ('pending' as const) : ('entered' as const) })) })); // prettier-ignore
    lists([{ ...one, orders }], `status=all&from=${TODAY}&to=${TODAY}`);
    api.answer(listResultVersions, { data: [entered('45', { version: 2, flag: 'critical_high', range, note: 'Synthetic note' }), entered('4.5', { flag: 'normal', range })] }, `${LAB}/order-tests/${NUM}/versions`); // prettier-ignore
    api.answer(listResultVersions, { data: [entered('positive')] }, `${LAB}/order-tests/${BIN}/versions`); // prettier-ignore
    open();
    await user.click(await screen.findByRole('button', { name: /^More for Test Patient 1/ }));
    expect(screen.queryByRole('menuitem', { name: /^Cancel/ })).toBeNull();
    await click('View history', 'menuitem');
    const drawer = within(
      await screen.findByRole('dialog', { name: 'Synthetic number · history' }),
    );
    await drawer.findByText('45 g/L');
    const all = drawer.getAllByRole('listitem').map((l) => l.textContent);
    expect(all[0]).toMatch(/^v2EnteredCritical high45 g\/LNote: Synthetic note.* by Test User 2$/);
    expect(all[1]).toMatch(
      /^v1ReplacedN · Normal4.5 g\/L.* by Test User 2, edited before approval$/,
    );
    expect(within(drawer.getByLabelText('Test')).getAllByRole('option')).toHaveLength(2);
    await user.selectOptions(drawer.getByLabelText('Test'), 'Synthetic binary');
    expect(await drawer.findByText('Positive')).toBeTruthy();
  });
});

it('the history says what happened to each version', async () => {
  inLabAs('auditor');
  const [num] = bench.tests;
  if (!num) throw new Error('no test');
  const at = '2030-01-09T06:00:00.000Z';
  const last = entered('5', { version: 2, steps: [{ step: 'check', by: 'Test User 3', at, doctor: null, comment: null }, { step: 'approve', by: 'Test User 4', at, doctor: null, comment: null }] }); // prettier-ignore
  shows({ ...bench, tests: [{ ...num, stage: 'released', result: last }] });
  const orders = one.orders.map((o) => ({ ...o, tests: o.tests.map((t) => ({ ...t, status: 'released' as const })) })); // prettier-ignore
  lists([{ ...one, orders }], `status=all&from=${TODAY}&to=${TODAY}`);
  api.answer(listResultVersions, { data: [last, entered('4', { steps: [{ step: 'return', by: 'Test User 3', at, doctor: null, comment: 'Synthetic comment' }] })] }, `${LAB}/order-tests/${NUM}/versions`); // prettier-ignore
  open();
  await user.click(await screen.findByRole('button', { name: /^More for Test Patient 1/ }));
  await click('View history', 'menuitem');
  await screen.findByText('“Synthetic comment”');
  const all = screen.getByRole('dialog').querySelectorAll('ol > li');
  expect(all[0]?.textContent).toMatch(/^v2Released5 g\/L.*Checked .* by Test User 3Approved .* by Test User 4$/); // prettier-ignore
  expect(all[1]?.textContent).toMatch(/^v1Sent back4 g\/L.* by Test User 2Sent back .* by Test User 3“Synthetic comment”$/); // prettier-ignore
});

describe('amending a released result (W-10, REQ-LAB-10, REQ-LAB-11)', () => {
  const AMEND = `POST ${LAB}/order-tests/${NUM}/amendments`;
  const [num] = bench.tests;
  if (!num) throw new Error('no test');
  const at = '2030-01-08T06:00:00.000Z';
  const done = (kind: 'approve' | 'return' | 'withdraw', by: string, comment: string | null = null) => ({ step: kind, by, at, doctor: null, comment }); // prettier-ignore
  const first = entered('5.5', { flag: 'normal', range, note: 'Old note', steps: [done('approve', 'Test User 4')] }); // prettier-ignore
  const time = { until: '2030-02-07T06:00:00.000Z', open: true, allowed: true };
  const released: BenchTest = { ...num, stage: 'released', result: first, amending: time };
  const second = entered('6.5', { version: 2, flag: 'normal', range, reason: 'Synthetic reason' });
  const waiting = (over: Partial<BenchTest> = {}): BenchTest => ({ ...released, stage: 'approve', result: second, amends: first, ...over }); // prettier-ignore
  /** The visit in the list and its history, with this one test. */
  async function look(t: BenchTest, role: RoleKey = 'pathologist', versions: object[] = []) {
    inLabAs(role);
    shows({ ...bench, tests: [t] });
    const status = t.stage === 'approve' ? 'entered' : t.stage;
    const orders = [{ id: id(901), name: 'Synthetic', isPackage: false, tests: [chip(NUM, 'Synthetic number', { status, amending: t.amends !== null })] }]; // prettier-ignore
    lists([{ ...one, orders }]);
    lists([{ ...one, orders }], `status=all&from=${TODAY}&to=${TODAY}`);
    api.on(`GET ${LAB}/order-tests/${NUM}/versions`, { body: { data: versions.length > 0 ? versions : [first] } }); // prettier-ignore
    open('/workbench?show=all');
    await user.click(await screen.findByRole('button', { name: /^More for Test Patient 1/ }));
    await click('View history', 'menuitem');
    await screen.findByText(/^Amendments close/);
  }
  const body = () => api.calls(AMEND).map((c) => c.body);
  const value = () => screen.getByLabelText<HTMLInputElement>('New result');

  it('shows what is released, takes a new result and a reason, and sends it to Approvals', async () => {
    await look(released);
    expect(screen.getByText(/^Amendments close on 7 Feb 2030\. After that, only a Lab Admin who is also a Doctor can amend\.$/)).toBeTruthy(); // prettier-ignore
    await click('Amend result');
    const dialog = within(screen.getByRole('dialog', { name: 'Amend Synthetic number' }));
    expect(dialog.getByText(/^Released 8 Jan 2030 by Test User 4\. Amendments close on 7 Feb 2030\.$/)).toBeTruthy(); // prettier-ignore
    expect(dialog.getByText('5.5 g/L').tagName).toBe('S');
    expect(dialog.getByText(/^This goes back to Approvals\. Once approved, the report is re-issued marked AMENDED\./)).toBeTruthy(); // prettier-ignore
    // Nothing typed yet: the old number isn't there to be sent again.
    expect(value().value).toBe('');
    expect(dialog.getByLabelText<HTMLTextAreaElement>('Note (optional)').value).toBe('Old note');
    await click('Submit amendment');
    expect(dialog.getByText('Type the result first.')).toBeTruthy();
    expect(dialog.getByText('Say why the result changes.')).toBeTruthy();
    expect(document.activeElement).toBe(value());
    await user.type(value(), '12');
    expect(dialog.getByText('H · High')).toBeTruthy();
    await user.type(dialog.getByLabelText('Reason'), 'Synthetic reason');
    api.on(AMEND, { body: { version: 2, flag: 'high', stage: 'approve' } });
    await click('Submit amendment');
    expect(await screen.findByText('Amendment submitted. It waits in Approvals.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /^Amend/ })).toBeNull();
    expect(body()).toEqual([
      { version: 1, value: '12', note: 'Old note', reason: 'Synthetic reason', confirmed: false },
    ]);
  });

  it('asks about a critical value, and says when nothing changed', async () => {
    await look(released);
    await click('Amend result');
    await user.type(value(), '45');
    await user.type(screen.getByLabelText('Reason'), 'x');
    api.on(AMEND, problem('VALIDATION_FAILED', { errors: [{ pointer: '/body/value', code: 'unchanged', message: 'x' }] })); // prettier-ignore
    await click('Submit amendment');
    expect(screen.getByRole('alertdialog').textContent).toContain('45 g/L is above the critical limit of 30.0 g/L.'); // prettier-ignore
    expect(body()).toEqual([]);
    await click("It's right, save");
    expect(await screen.findByText(/^This is what the released result says/)).toBeTruthy();
    expect(body()).toMatchObject([{ value: '45', confirmed: true }]);
  });

  it('keeps what was typed when someone else was first', async () => {
    await look(released);
    await click('Amend result');
    await user.type(value(), '7');
    await user.type(screen.getByLabelText('Reason'), 'x');
    api.on(AMEND, problem('VERSION_CONFLICT'));
    shows({ ...bench, tests: [waiting()] });
    await click('Submit amendment');
    expect(await screen.findByText(/^Someone else changed this amendment/)).toBeTruthy();
    expect(value().value).toBe('7');
    // Not on top of theirs, however often it is sent.
    await click('Submit amendment');
    await waitFor(() => {
      expect(body()).toMatchObject([{ version: 1 }, { version: 1 }]);
    });
  });

  it('a lock takes the patient and the results away and leaves what was typed (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    await look(released);
    await click('Amend result');
    await user.type(value(), '7');
    await user.type(screen.getByLabelText('Reason'), 'Half a reason');
    act(() => {
      locked.set(true);
    });
    expect(document.body.textContent).not.toMatch(/5\.5 g|Test Patient|TST-000/);
    // Nor what the lab wrote before.
    const kept = [...document.querySelectorAll('textarea')].map((t) => t.value);
    expect(kept).toEqual(['Half a reason', '']);
    await act(() => new Promise((done_) => setTimeout(done_, 20)));
    act(() => {
      locked.set(false);
    });
    expect(await screen.findByLabelText('New result')).toBeTruthy();
    expect(value().value).toBe('7');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Note (optional)').value).toBe('Old note');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Reason').value).toBe('Half a reason');
  });

  it('asks before typed work is lost', async () => {
    await look(released);
    await click('Amend result');
    await user.type(value(), '7');
    await click('Cancel');
    expect(screen.getByRole('alertdialog').textContent).toContain('Leave without saving?');
  });

  it('one that was sent back is changed or withdrawn', async () => {
    const back = { ...second, steps: [done('return', 'Test User 4', 'Synthetic comment')] };
    await look(waiting({ stage: 'returned', result: back }), 'pathologist', [back, first]);
    const drawer = within(screen.getByRole('dialog'));
    expect(drawer.getByText('Amendment sent back')).toBeTruthy();
    expect(screen.getByText('Until it is released, this result counts: 5.5 g/L')).toBeTruthy();
    const all = [...screen.getByRole('dialog').querySelectorAll('ol > li')].map((l) => l.textContent); // prettier-ignore
    expect(all[0]).toMatch(/^v2Sent backN · Normal6.5 g\/LReason: Synthetic reason.*“Synthetic comment”$/); // prettier-ignore
    expect(all[1]).toMatch(/^v1ReleasedN · Normal5.5 g\/L.* by Test User 2Approved .* by Test User 4$/); // prettier-ignore
    await click('Change amendment');
    expect(value().value).toBe('6.5');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Reason').value).toBe('Synthetic reason');
    await click('Cancel');
    await click('Withdraw amendment');
    api.on(`${AMEND}/withdraw`, { status: 204 });
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Withdraw amendment' })); // prettier-ignore
    expect(await screen.findByText('Amendment withdrawn. The released result stays.')).toBeTruthy();
    expect(api.calls(`${AMEND}/withdraw`).map((c) => c.body)).toEqual([{ version: 2 }]);
  });

  it('marks an amended and a withdrawn version', async () => {
    const amended = { ...second, steps: [done('approve', 'Test User 4')] };
    const gone = entered('7.5', { version: 3, reason: 'x', steps: [done('withdraw', 'Test User 5')] }); // prettier-ignore
    await look({ ...released, result: amended }, 'pathologist', [gone, amended, first]);
    const all = [...screen.getByRole('dialog').querySelectorAll('ol > li')].map((l) => l.textContent); // prettier-ignore
    expect(all[0]).toMatch(/^v3Withdrawn7.5 g\/L.*Withdrawn .* by Test User 5$/);
    expect(all[1]).toMatch(/^v2Amended/);
    expect(all[2]).toMatch(/^v1Released/);
  });

  it.each([
    ['a Technician', 'lab_technician', { ...time, allowed: false }, 'Ask a Doctor, a Lab Manager or a Lab Admin.'], // prettier-ignore
    ['a Doctor after the time', 'pathologist', { ...time, open: false, allowed: false }, 'Now only a Lab Admin who is also a Doctor can amend.'], // prettier-ignore
  ] as const)('%s can’t, and reads why', async (_, role, amending, why) => {
    const open_ = amending.open;
    const test_ = { ...released, amending };
    if (open_) await look(test_, role);
    else {
      inLabAs(role);
      shows({ ...bench, tests: [test_] });
      const orders = [{ id: id(901), name: 'Synthetic', isPackage: false, tests: [chip(NUM, 'x', { status: 'released' })] }]; // prettier-ignore
      lists([{ ...one, orders }], `status=all&from=${TODAY}&to=${TODAY}`);
      api.on(`GET ${LAB}/order-tests/${NUM}/versions`, { body: { data: [first] } });
      open('/workbench?show=all');
      await user.click(await screen.findByRole('button', { name: /^More for Test Patient 1/ }));
      await click('View history', 'menuitem');
    }
    expect(
      (await screen.findByText(new RegExp(why.replaceAll('.', '\\.')))).textContent,
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Amend result' })).toBeNull();
  });

  it('only reads on a phone (D-36)', async () => {
    screenOf(375);
    await look(released);
    expect(screen.queryByRole('button', { name: 'Amend result' })).toBeNull();
  });

  it('the bench offers no entry for an amendment, only the amendment', async () => {
    inLabAs('pathologist');
    const sentBack = { by: 'Test User 4', at, comment: 'Synthetic comment' };
    const orders = [{ id: id(901), name: 'Synthetic', isPackage: false, tests: [chip(NUM, 'Synthetic number', { status: 'returned', amending: true, sentBack })] }]; // prettier-ignore
    lists([{ ...one, orders }]);
    open();
    expect(await screen.findByText('Amendment sent back')).toBeTruthy();
    expect(screen.getByText('Synthetic number (amendment)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Enter|Re-enter|Change) results/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Open amendment of Test Patient 1/ })).toBeTruthy();
  });

  it('result entry passes over an amendment that waits', async () => {
    inLabAs('lab_technician');
    shows({ ...bench, tests: [waiting(), ...bench.tests.slice(1)] });
    open();
    await enter();
    expect(step()).toBe('Synthetic binary');
    await click(/^Synthetic number/);
    expect(screen.getByText(/^This is an amendment, so it can't be changed here/)).toBeTruthy();
  });
});

describe('the words for a range', () => {
  const r = (over: Partial<Range>) => ({ ...range, ...over });
  it.each([
    [r({}), '4.0 to 11.5', 'Any sex, 12 y and over'],
    [r({ low: null, fromMonths: 0 }), 'Up to 11.5', 'Any sex, any age'],
    [r({ high: null, sex: 'female', fromMonths: 0, toMonths: 12 }), '4.0 or more', 'Female, under 1 y'], // prettier-ignore
    [r({ sex: 'male', fromMonths: 6, toMonths: 18 }), '4.0 to 11.5', 'Male, 6 to under 18 mo'],
  ])('%#', (given, limits, who) => {
    expect([limitsLabel(given), whoLabel(given)]).toEqual([limits, who]);
  });
});
