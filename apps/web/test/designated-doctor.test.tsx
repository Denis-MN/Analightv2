// @vitest-environment jsdom
// "No separate approval" on the screens: W-36, A-01 Responsibilities, W-08, W-09 and the
// banner. REQ-SET-09, REQ-LAB-09, REQ-ACC-16, D-33, D-36. Made-up people only.
import {
  getApprovalPolicy,
  getMyResponsibility,
  getVisitResults,
  labContext,
  listMembers,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import type { ApprovalSettings } from '../src/features/settings/data.js';
import type { BenchTest, BenchVisit } from '../src/shared/data/results.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { drName } from '../src/shared/lib/labels.js';
import { locked } from '../src/shared/lib/session.js';
import { stepUpRequest } from '../src/shared/lib/step-up.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2030-01-08T09:00:00.000Z';
const VISIT = id(801);
const RELEASE = `POST ${LAB}/visits/${VISIT}/releases`;
const POLICY = `${LAB}/settings/approval-policy`;
const CHOOSE = `PUT ${POLICY}/designated-doctor`;
const MINE = `${LAB}/me/designated-doctor`;
type Doctor = NonNullable<ApprovalSettings['doctor']>;
type Mine = AnswerOf<typeof getMyResponsibility>;

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
const screenOf = (width: number): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
};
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
type Context = AnswerOf<typeof labContext>;
function inLabAs(
  roles: RoleKey[],
  over: Partial<Pick<Context, 'approvalsOff' | 'lostDoctor'>> = {},
  status: 'active' | 'suspended' = 'active',
): void {
  withLabs(api, { ...labA, roles, status });
  api.answer(labContext, { lab: { id: LAB_A, slug: labA.slug, name: labA.name, status }, membershipId: id(99), roles, roleNames: USUAL_NAMES, permissions: [...permissionsOf(roles)], grantableRoles: [], idleMinutes: 15, approvalsOff: false, lostDoctor: null, ...over }, `${LAB}/context`); // prettier-ignore
}
const button = (name: string | RegExp) => screen.queryByRole<HTMLButtonElement>('button', { name });
const click = async (name: string | RegExp) => {
  await user.click(await screen.findByRole('button', { name }));
};
const sent = (route: string) => api.calls(route).map((c) => c.body);
/** Refuses until a fresh code was given, as the API does (SEC-C-63). */
function needsFreshCode(route: string, body: unknown): void {
  api.on(route, problem('MFA_REQUIRED')).on('POST /auth/step-up', () => {
    api.on(route, { body });
    return { body: { codesLeft: 8 } };
  });
}
const giveCode = async () => {
  await user.type(await screen.findByLabelText('Code'), '123456');
  await click('Confirm');
};

beforeAll(async () => {
  await Promise.all([
    import('../src/features/worklist/workbench-page.js'),
    import('../src/features/approvals/approvals-page.js'),
  ]);
});
beforeAll(async () => {
  await Promise.all([import('../src/features/settings/settings-page.js')]);
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  screenOf(1440);
  vi.useFakeTimers({ now: new Date('2030-01-09T06:20:00.000Z'), toFake: ['Date'] });
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  stepUpRequest.set(null);
  const me = meAs();
  api = new FakeApi().on('GET /me', { body: { ...me, user: { ...me.user, mfaEnabled: true } } });
  user = userEvent.setup();
});
afterEach(() => {
  act(() => {
    clearToast();
    locked.set(false);
    stepUpRequest.set(null);
  });
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('writes "Dr." once', () => {
  expect([drName('Test User 1'), drName('Dr Test User 1'), drName('Drake Test')]).toEqual([
    'Dr. Test User 1',
    'Dr Test User 1',
    'Dr. Drake Test',
  ]);
});

describe('Settings, the designated Doctor (W-36)', () => {
  const doctor = (over: Partial<Doctor> = {}): Doctor => ({ membershipId: id(51), name: 'Test User 1', status: 'asked', since: AT, reason: null, ready: true, canRemind: false, ...over }); // prettier-ignore
  const policy = (over: Partial<ApprovalSettings> = {}): ApprovalSettings => ({ mode: 'single', twoPeople: true, amendmentDays: 30, labManagerOn: true, doctor: null, fellBack: false, modeBefore: null, version: 0, changedAt: null, changedBy: null, ...over }); // prettier-ignore
  const shows = (over: Partial<ApprovalSettings> = {}) =>
    api.answer(getApprovalPolicy, policy(over), POLICY);
  const none = () => screen.findByRole<HTMLInputElement>('radio', { name: 'No separate approval' });
  const NEEDS = 'Needs a designated Doctor to opt in first. None has yet.';
  const member = (n: number, roles: RoleKey[], status: 'active' | 'suspended' = 'active') => ({ id: id(50 + n), fullName: `Test User ${String(n)}`, email: `user${String(n)}@example.test`, mfaEnabled: true, status, roles, addons: [], displayName: null, title: null, registrationNumber: null, joinedAt: AT, version: 0, isYou: false }); // prettier-ignore
  const settings = '/l/test-lab-a/settings/approval';

  it('asks one of the active Doctors, after a fresh code', async () => {
    inLabAs(['lab_admin']);
    shows();
    api.answer(
      listMembers,
      {
        data: [
          member(1, ['pathologist']),
          member(2, ['lab_technician']),
          member(3, ['pathologist'], 'suspended'),
        ],
      },
      `${LAB}/members`,
    );
    needsFreshCode(CHOOSE, policy({ doctor: doctor() }));
    open(settings);
    expect((await none()).disabled).toBe(true);
    expect(screen.getByText(NEEDS)).toBeTruthy();
    await click('Choose Doctor');
    const dialog = await screen.findByRole('dialog', { name: 'Choose your designated Doctor' });
    const field = await within(dialog).findByLabelText('Doctor');
    expect(
      within(field)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Choose', 'Test User 1']);
    await user.selectOptions(field, 'Test User 1');
    await click('Send request');
    await giveCode();
    expect(await screen.findByText('Not opted in')).toBeTruthy();
    expect(sent(CHOOSE).at(-1)).toEqual({ membershipId: id(51) });
    // Asking is not a yes.
    expect((await none()).disabled).toBe(true);
    expect(button('Send reminder')?.disabled).toBe(true);
  });

  it('reminds the same person', async () => {
    inLabAs(['lab_admin']);
    shows({ doctor: doctor({ canRemind: true }) });
    api.on(CHOOSE, { body: policy({ doctor: doctor() }) });
    open(settings);
    await click('Send reminder');
    expect(await screen.findByText('Reminder sent')).toBeTruthy();
    expect(sent(CHOOSE)).toEqual([{ membershipId: id(51) }]);
  });

  it('can be saved once a Doctor opted in, without the two-person rule', async () => {
    inLabAs(['lab_admin']);
    const yes = doctor({ status: 'opted_in' });
    shows({ doctor: yes });
    api.on(`PUT ${POLICY}`, {
      body: policy({ mode: 'none', doctor: yes, modeBefore: 'single', version: 1 }),
    });
    open(settings);
    await user.click(await none());
    expect(screen.queryByText(NEEDS)).toBeNull();
    expect(screen.getByText('Opted in on 8 Jan 2030')).toBeTruthy();
    const people = screen.getByRole<HTMLInputElement>('switch', { name: 'Two-person rule' });
    expect([people.checked, people.disabled]).toEqual([false, true]);
    await click('Save change');
    expect(await screen.findByText(/^Your lab releases results under this Doctor/)).toBeTruthy();
    expect(sent(`PUT ${POLICY}`)).toMatchObject([{ version: 0, mode: 'none' }]);
    // Not while the lab uses them.
    expect(button(/^Choose/)).toBeNull();
  });

  it('says that it went back to One approval, and lets the lab keep that', async () => {
    inLabAs(['lab_admin']);
    const gone = doctor({ status: 'ended', reason: 'withdrew' });
    shows({ fellBack: true, doctor: gone, version: 2 });
    api.on(`PUT ${POLICY}`, { body: policy({ doctor: gone, version: 3 }) });
    open(settings);
    expect(await screen.findByText('Withdrew on 8 Jan 2030')).toBeTruthy();
    expect(screen.getByText(/went back to One approval/)).toBeTruthy();
    // Someone had, so not "None has yet".
    expect(screen.getByText('Needs a designated Doctor to opt in first.')).toBeTruthy();
    await click('Keep One approval');
    await waitFor(() => {
      expect(button('Keep One approval')).toBeNull();
    });
    expect(sent(`PUT ${POLICY}`)).toEqual([{ version: 2, mode: 'single', twoPeople: true, amendmentDays: 30 }]); // prettier-ignore
  });

  it('can only be read by an Auditor', async () => {
    inLabAs(['auditor']);
    shows({ doctor: doctor({ canRemind: true }) });
    open(settings);
    expect(await screen.findByText('Not opted in')).toBeTruthy();
    expect([button('Send reminder'), button(/^Choose/)]).toEqual([null, null]);
  });
});

describe('Your account, Responsibilities (A-01)', () => {
  const mine = (over: Partial<Mine> = {}): Mine => ({ status: 'asked', since: AT, askedBy: 'Test Admin', ready: true, inUse: false, ...over }); // prettier-ignore
  const PAGE = '/account/responsibilities';

  it('accepts only with the tick and a fresh code', async () => {
    inLabAs(['pathologist']);
    api.answer(getMyResponsibility, mine(), MINE);
    needsFreshCode(`POST ${MINE}/opt-in`, mine({ status: 'opted_in' }));
    open(PAGE);
    expect(
      await screen.findByText(/^Test Admin asks you to be the designated Doctor/),
    ).toBeTruthy();
    expect(button('Accept')?.disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'I accept responsibility' }));
    await click('Accept');
    await giveCode();
    expect(await screen.findByText('Accepted')).toBeTruthy();
    expect(sent(`POST ${MINE}/opt-in`).at(-1)).toEqual({ accept: true });
  });

  it('cannot accept without a signature, and still can say no', async () => {
    inLabAs(['pathologist']);
    api.answer(getMyResponsibility, mine({ ready: false }), MINE);
    api.on(`POST ${MINE}/withdraw`, { body: mine({ status: 'ended' }) });
    open(PAGE);
    expect(await screen.findByText(/^Reports need your signature/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(true);
    await click('Say no');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Say no' })); // prettier-ignore
    expect(await screen.findByText(/^You stopped being asked/)).toBeTruthy();
  });

  it('withdraws after a question that says what happens', async () => {
    inLabAs(['pathologist']);
    api.answer(getMyResponsibility, mine({ status: 'opted_in', inUse: true }), MINE);
    api.on(`POST ${MINE}/withdraw`, { body: mine({ status: 'ended' }) });
    open(PAGE);
    await click('Withdraw');
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText(/goes back to One approval at once/)).toBeTruthy();
    expect(api.calls(`POST ${MINE}/withdraw`)).toHaveLength(0);
    await user.click(within(ask).getByRole('button', { name: 'Withdraw' }));
    expect(await screen.findByText('You withdrew from Test Lab A')).toBeTruthy();
  });

  it('has nothing for someone who approves nothing, and asks nothing', async () => {
    inLabAs(['lab_technician']);
    open(PAGE);
    expect(await screen.findByText(/^You don't approve results in any lab/)).toBeTruthy();
    expect(api.calls(`GET ${MINE}`)).toHaveLength(0);
  });

  it('changes nothing in a suspended lab', async () => {
    inLabAs(['pathologist'], {}, 'suspended');
    api.answer(getMyResponsibility, mine({ status: 'opted_in' }), MINE);
    open(PAGE);
    expect(await screen.findByText(/^This lab is suspended and read only/)).toBeTruthy();
    expect(button('Withdraw')).toBeNull();
  });
});

describe('releasing at the bench (W-07, W-08)', () => {
  const base = {
    visitId: VISIT,
    visitNumber: 'VIS-2030-0001',
    patient: { id: id(1), patientNumber: 'TST-0001', fullName: 'Test Patient 1', sex: 'female', age: { value: 40, unit: 'years', estimated: false } }, // prettier-ignore
    ordered: { date: '2030-01-09', time: '07:30' },
    collected: { date: '2030-01-09', time: '07:25' },
    requestedBy: null,
  } as const;
  const result = (n: number, value: string, over: Partial<BenchTest> = {}): BenchTest => ({ id: id(900 + n), package: null, code: `TST-${String(n)}`, name: `Synthetic ${String(n)}`, kind: 'number', unit: 'g/L', specimen: 'Serum', range: null, stage: 'release', previous: null, amends: null, amending: null, result: { version: n, value, flag: null, range: null, note: null, reason: null, enteredBy: 'Test User 2', enteredAt: AT, steps: [] }, ...over }); // prettier-ignore
  /** The same visit in the list and behind it. */
  const bench = (tests: BenchTest[]): void => {
    const card: BenchVisit = { ...base, orders: tests.map((t) => ({ id: t.id, name: t.name, isPackage: false, tests: [{ id: t.id, name: t.name, categoryId: id(601), specimen: 'Serum', amending: false, sentBack: null, status: t.stage === 'release' ? 'to_release' : t.stage === 'pending' ? 'pending' : 'entered' }] })) }; // prettier-ignore
    api.on(`GET ${LAB}/worklist?status=pending`, { body: { today: '2030-01-09', counts: { pending: 1, oldest: AT, returned: 0, completedToday: 0 }, more: false, data: [card] } }); // prettier-ignore
    api.answer(getVisitResults, { ...base, doctor: 'Test User 1', tests }, `${LAB}/visits/${VISIT}/results`); // prettier-ignore
  };
  const start = (tests: BenchTest[]): void => {
    inLabAs(['lab_technician'], { approvalsOff: true });
    api.on(`GET ${LAB}/catalog`, { body: { categories: [], items: [], specimens: [] } });
    bench(tests);
    open('/l/test-lab-a/workbench');
  };

  it('lists what goes out and under whose name, and releases those versions', async () => {
    start([result(1, '5.1'), result(2, '5.2')]);
    api.on(RELEASE, { status: 204 });
    await click(/^Release results of Test Patient 1/);
    expect(await screen.findByText(/^These results go on the report under Dr\. Test User 1\./)).toBeTruthy(); // prettier-ignore
    const list = screen.getByRole('list', { name: 'To release' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((l) => l.textContent),
    ).toEqual(['Synthetic 15.1 g/L', 'Synthetic 25.2 g/L']);
    // Enter right after the last result releases nothing.
    await user.keyboard('{Enter}');
    expect(api.calls(RELEASE)).toHaveLength(0);
    await click('Release results');
    expect(await screen.findByText('2 results released')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent(RELEASE)).toEqual([{ tests: [{ id: id(901), version: 1 }, { id: id(902), version: 2 }] }]); // prettier-ignore
  });

  it('leaves out what waits for an approval', async () => {
    start([result(1, '5.1'), result(2, '5.2', { stage: 'approve' })]);
    api.on(RELEASE, { status: 204 });
    await click(/^Release results of/);
    expect(await screen.findByText(/^1 result of this visit waits for an approval/)).toBeTruthy();
    await click('Release results');
    await waitFor(() => {
      expect(sent(RELEASE)).toEqual([{ tests: [{ id: id(901), version: 1 }] }]);
    });
  });

  it('shows the newest results when something changed in the meantime', async () => {
    start([result(1, '5.1')]);
    api.on(RELEASE, () => {
      bench([result(1, '6.3')]);
      return problem('VERSION_CONFLICT');
    });
    await click(/^Release results of/);
    await click('Release results');
    expect(await screen.findByText(/so nothing was released/)).toBeTruthy();
    expect(await screen.findByText('6.3 g/L')).toBeTruthy();
  });

  it("says why when the Doctor's signature is missing", async () => {
    start([result(1, '5.1')]);
    const refusal = problem('DOCTOR_NOT_READY');
    api.on(RELEASE, refusal);
    await click(/^Release results of/);
    await click('Release results');
    expect((await screen.findByRole('alert')).textContent).toBe(
      (refusal.body as { detail: string }).detail,
    );
  });

  it('is not offered on a phone (D-36)', async () => {
    screenOf(375);
    start([result(1, '5.1')]);
    await screen.findByRole('listitem', { name: /^Test Patient 1/ });
    expect(button(/^Release results/)).toBeNull();
  });
});

describe('a lab without a separate approval (W-09)', () => {
  it('has no Approvals page, on any screen, and old links say why', async () => {
    inLabAs(['pathologist'], { approvalsOff: true });
    open('/l/test-lab-a/approvals');
    expect(await screen.findByText("Your lab doesn't use separate approval. Technicians release results.")).toBeTruthy(); // prettier-ignore
    expect(screen.queryByRole('link', { name: 'Approvals' })).toBeNull();
    expect(api.sent.filter((s) => s.path.includes('/approvals'))).toEqual([]);
    cleanup();
    screenOf(375);
    open('/l/test-lab-a/approvals');
    await click('More');
    expect(screen.queryByRole('link', { name: 'Approvals' })).toBeNull();
  });

  it('tells a Lab Admin on every page that the Doctor is gone', async () => {
    inLabAs(['lab_admin'], { lostDoctor: 'Test User 1' });
    open('/l/test-lab-a/approvals');
    expect(await screen.findByText(/^Dr\. Test User 1 is no longer your designated Doctor/)).toBeTruthy(); // prettier-ignore
    expect(screen.getByRole('link', { name: 'Open Result approval' }).getAttribute('href')).toBe('/l/test-lab-a/settings/approval'); // prettier-ignore
  });
});
