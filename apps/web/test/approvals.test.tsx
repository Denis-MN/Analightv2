// @vitest-environment jsdom
// The approvals page (W-09) and its settings (W-36) against a fake API. REQ-SET-05,
// REQ-SET-09, REQ-LAB-07, REQ-LAB-08, REQ-LAB-15, REQ-ACC-03, REQ-ACC-16, SEC-C-51,
// D-36. Made-up people only.
import {
  getApprovalPolicy,
  getVisitResults,
  labContext,
  listApprovals,
  permissionsOf,
  type LocalRoleNames,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import type { BenchTest, Queue, QueueList, VisitResults } from '../src/shared/data/results.js';
import type { ApprovalSettings } from '../src/features/settings/data.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { stepUpRequest } from '../src/shared/lib/step-up.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VISIT = id(801);
const APPROVE = `POST ${LAB}/visits/${VISIT}/approvals`;
const RETURN = `POST ${LAB}/visits/${VISIT}/returns`;
const RESULTS = `GET ${LAB}/visits/${VISIT}/results`;
const names: LocalRoleNames = { lab_manager: 'Test Quality Lead', pathologist: null };
const base = {
  visitId: VISIT,
  visitNumber: 'VIS-2030-0001',
  patient: { id: id(1), patientNumber: 'TST-0001', fullName: 'Test Patient 1', sex: 'female', age: { value: 40, unit: 'years', estimated: false } }, // prettier-ignore
  ordered: { date: '2030-01-09', time: '07:30' },
  collected: { date: '2030-01-09', time: '07:25' },
  requestedBy: null,
} as const;
const range = { sex: null, fromMonths: 0, toMonths: null, veryLow: '2.0', low: '4.0', high: '11.5', veryHigh: '30.0' }; // prettier-ignore
type Flag = Queue['data'][number]['tests'][number]['flag'];
/** Test n of the visit: its value, its flag, and what else is so. */
const result = (n: number, value: string, flag: Flag, over: Partial<BenchTest> = {}, more: object = {}): BenchTest => ({ id: id(900 + n), package: null, code: `TST-${String(n)}`, name: `Synthetic ${String(n)}`, kind: 'number', unit: 'g/L', specimen: 'Serum', range, stage: 'approve', previous: null, amends: null, amending: null, ...over, result: { version: 1, value, flag, range, note: null, reason: null, enteredBy: 'Test User 2', enteredAt: '2030-01-09T05:00:00.000Z', steps: [], ...more } }); // prettier-ignore
const six = [
  result(1, '5.1', 'normal'),
  result(2, '5.2', 'normal'),
  result(3, '45', 'critical_high', {}, { version: 3, note: 'Synthetic note' }),
  result(4, '5.4', 'normal'),
  result(5, '3.5', 'low', { previous: { value: '6.0', unit: 'g/L', flag: 'normal', collectedOn: '2029-12-01' } }), // prettier-ignore
  result(6, '5.6', 'normal'),
];
const COUNTS = { check: 0, approve: 1, returned: 0, approved: 0 };
const queued = (tests: readonly BenchTest[], others: readonly number[] = [], unfinished = 0): Queue['data'][number] => ({ ...base, since: '2030-01-09T05:20:00.000Z', unfinished, tests: tests.map((t) => ({ id: t.id, name: t.name, version: t.result?.version ?? 0, flag: t.result?.flag ?? null, amends: t.amends !== null, needsOther: others.some((n) => t.id === id(900 + n)) })) }); // prettier-ignore

/** What the list of one kind answers. */
const list = (status: QueueList, data: Queue['data'], over: Partial<Queue> = {}): void => {
  api.answer(listApprovals, { mode: 'single', canSign: true, counts: COUNTS, more: false, data, ...over }, `${LAB}/approvals?status=${status}`); // prettier-ignore
};
const shows = (tests: BenchTest[]): void => {
  const visit: VisitResults = { ...base, doctor: null, tests };
  api.answer(getVisitResults, visit, `${LAB}/visits/${VISIT}/results`);
};
/** The same visit in the list and behind it. */
const waits = (tests: BenchTest[], others: number[] = [], over: Partial<Queue> = {}): void => {
  list('approve', [queued(tests, others)], over);
  shows(tests);
};
const sent = (route: string) => api.calls(route).map((c) => c.body);

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
const screenOf = (width: number): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
};
function open(path = '/approvals') {
  const client = makeClient();
  const router = makeRouter(
    client,
    createMemoryHistory({ initialEntries: [`/l/test-lab-a${path}`] }),
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
function inLabAs(roles: RoleKey[], status: 'active' | 'suspended' = 'active'): void {
  withLabs(api, labA);
  api.answer(labContext, { lab: { id: LAB_A, slug: labA.slug, name: labA.name, status }, membershipId: id(99), roles, roleNames: names, permissions: [...permissionsOf(roles)], grantableRoles: [], idleMinutes: 15, approvalsOff: false, lostDoctor: null }, `${LAB}/context`); // prettier-ignore
}
const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const click = (name: string | RegExp, role = 'button') =>
  user.click(screen.getByRole(role, { name }));
/** Opens the visit in the list. */
async function look(): Promise<void> {
  await user.click(await screen.findByRole('button', { name: /^Test Patient 1/ }));
  await screen.findByRole('table');
}
const rowsOf = () => screen.getAllByRole('rowheader').map((h) => h.textContent);

beforeAll(async () => {
  await import('../src/features/approvals/approvals-page.js');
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
  api = new FakeApi();
  const me = meAs();
  api.on('GET /me', { body: { ...me, user: { ...me.user, mfaEnabled: true } } });
  waits(six);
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

describe('the approvals page (W-09)', () => {
  it('shows what waits without values, and every abnormal result first once opened', async () => {
    inLabAs(['pathologist']);
    open();
    const row = await screen.findByRole('button', { name: /^Test Patient 1/ });
    expect(row.textContent).toMatch(/6 results/);
    expect(row.textContent).toMatch(/Critical high.*L · Low.*Waiting 1 h$/);
    // Not opened: nobody looked at a value yet.
    expect(api.calls(RESULTS)).toHaveLength(0);
    expect(document.title).toMatch(/^Approvals · /);
    await look();
    expect(rowsOf()).toEqual(['Synthetic 3', 'Synthetic 5', 'Synthetic 1', 'Synthetic 2']);
    expect(screen.getByText('Showing 4 of 6 results, abnormal first')).toBeTruthy();
    expect(screen.getByText('Synthetic 3: Synthetic note')).toBeTruthy();
    expect(screen.getByText('6.0 g/L')).toBeTruthy();
    await click('Show all 6 results');
    expect(rowsOf()).toHaveLength(6);
    expect(api.calls(RESULTS)).toHaveLength(1);
  });

  it('never hides an abnormal result', async () => {
    inLabAs(['pathologist']);
    waits([...six.slice(0, 2), ...[7, 8, 9, 10, 11].map((n) => result(n, '20', 'high'))]);
    open();
    await look();
    expect(rowsOf()).toEqual([7, 8, 9, 10, 11].map((n) => `Synthetic ${String(n)}`));
  });

  it('approves the versions on the screen, after a fresh code, and the visit leaves', async () => {
    inLabAs(['pathologist']);
    api.on(APPROVE, problem('MFA_REQUIRED'));
    api.on('POST /auth/step-up', () => {
      api.on(APPROVE, () => {
        list('approve', [], { counts: { ...COUNTS, approve: 0, approved: 1 } });
        return { status: 204 };
      });
      return { body: { codesLeft: 8 } };
    });
    open();
    await look();
    await click('Approve visit (6 results)');
    const dialog = await screen.findByRole('dialog', { name: "Confirm it's you" });
    await user.type(within(dialog).getByLabelText('Code'), '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Nothing waiting for approval.')).toBeTruthy();
    expect(await screen.findByText('Approved. Results released.')).toBeTruthy();
    const body = sent(APPROVE).at(-1) as { step: string; tests: { id: string; version: number }[] };
    expect(body.step).toBe('approve');
    expect(body.tests).toHaveLength(6);
    expect(body.tests).toContainEqual({ id: id(903), version: 3 });
    // The visit is gone, so nobody looked at it again.
    expect(api.calls(RESULTS)).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(screen.getByRole('button', { name: 'Approved today · 1' })).toBeTruthy();
  });

  it('approves one result from its menu', async () => {
    inLabAs(['pathologist']);
    api.on(APPROVE, { status: 204 });
    open();
    await look();
    await click('More for Synthetic 5');
    await click('Approve this result', 'menuitem');
    await waitFor(() => {
      expect(sent(APPROVE)).toEqual([{ step: 'approve', tests: [{ id: id(905), version: 1 }] }]);
    });
    expect(await screen.findByText('Approved. 5 tests still to come.')).toBeTruthy();
  });

  it('approves nothing when a value changed, and shows the new one', async () => {
    inLabAs(['pathologist']);
    open();
    await look();
    api.on(APPROVE, () => {
      waits([result(3, '6.6', 'normal', {}, { version: 4, enteredAt: '2030-01-09T06:18:00.000Z' }), result(5, '3.5', 'low')]); // prettier-ignore
      return problem('VERSION_CONFLICT');
    });
    await click('Approve visit (6 results)');
    expect(await screen.findByText('6.6 g/L')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/^A result changed after you opened this visit\. Nothing was approved\./); // prettier-ignore
    // On the row itself, and only there.
    expect(screen.getAllByText(/^Changed by/)).toHaveLength(1);
    expect(screen.getByRole('row', { name: /^Synthetic 3/ }).textContent).toMatch(/Changed by Test User 2 at \d\d:18\. Check the new value\./); // prettier-ignore
    // Somebody else approved it all.
    api.on(APPROVE, () => {
      list('approve', []);
      return problem('RESULT_STEP_CONFLICT');
    });
    await click('Approve visit (2 results)');
    await screen.findByText('Nothing waiting for approval.');
    expect(screen.getByRole('alert').textContent).toMatch(/^Someone else already dealt with/);
  });

  it('says when another result changed while one was approved', async () => {
    inLabAs(['pathologist']);
    api.on(APPROVE, () => {
      waits([result(3, '6.6', 'normal', {}, { version: 4 }), result(1, '5.1', 'normal')]);
      return { status: 204 };
    });
    open();
    await look();
    await click('More for Synthetic 5');
    await click('Approve this result', 'menuitem');
    expect(await screen.findByText('6.6 g/L')).toBeTruthy();
    expect(screen.getAllByText(/^Changed by Test User 2 at/)).toHaveLength(1);
    await click('Approve visit (2 results)');
    await waitFor(() => {
      expect(sent(APPROVE).at(-1)).toMatchObject({ tests: [{ version: 4 }, { version: 1 }] });
    });
  });

  it('leaves out what this person entered (REQ-LAB-08)', async () => {
    inLabAs(['pathologist']);
    api.on(APPROVE, { status: 204 });
    waits(six, [3, 5]);
    open();
    await look();
    expect(screen.getByText('You entered 2 of these. Another Doctor must approve them.')).toBeTruthy(); // prettier-ignore
    await click('More for Synthetic 3');
    expect(screen.queryByRole('menuitem', { name: 'Approve this result' })).toBeNull();
    await user.keyboard('{Escape}');
    await click('Approve 4 results');
    await waitFor(() => {
      expect(sent(APPROVE)).toMatchObject([{ tests: [1, 2, 4, 6].map((n) => ({ id: id(900 + n) })) }]); // prettier-ignore
    });
    cleanup();
    waits(six, [1, 2, 3, 4, 5, 6]);
    open();
    await look();
    expect(screen.getByText('You entered these. Another Doctor must approve them.')).toBeTruthy();
    expect(button(/^Approve/)).toBeTruthy(); // The tab.
    expect(button(/^Approve \d|^Approve visit/)).toBeNull();
  });

  it('asks for a signature first', async () => {
    inLabAs(['pathologist']);
    waits(six, [], { canSign: false });
    open();
    await look();
    const link = screen.getByRole('link', { name: 'Add your signature, title and registration number first' }); // prettier-ignore
    expect(link.getAttribute('href')).toBe('/account/signatures');
    expect(button('Approve visit (6 results)')).toHaveProperty('disabled', true);
  });

  it('says when tests of the visit are still to come', async () => {
    inLabAs(['pathologist']);
    list('approve', [queued(six, [], 2)]);
    open();
    expect((await screen.findByRole('button', { name: /^Test Patient 1/ })).textContent).toMatch(/2 tests not entered yet/); // prettier-ignore
    await look();
    expect(button('Approve 6 results')).toBeTruthy();
  });

  it.each([
    ['a phone', 'active', 400],
    ['a suspended lab', 'suspended', 1440],
  ] as const)('only looks on %s (D-36)', async (_, status, width) => {
    inLabAs(['pathologist'], status);
    screenOf(width);
    open();
    await look();
    expect(button(/^Approve visit|^Send back|^More for/)).toBeNull();
  });

  it('is not there for a Lab Admin or a Technician (REQ-ACC-03)', async () => {
    for (const role of ['lab_admin', 'lab_technician', 'auditor'] as const) {
      inLabAs([role]);
      open();
      await screen.findByRole('navigation', { name: 'Main' });
      expect(screen.queryByRole('link', { name: 'Approvals' }), role).toBeNull();
      cleanup();
    }
    expect(api.sent.some((s) => s.path.includes('/approvals'))).toBe(false);
  });

  it('takes patient and results off a locked shared computer (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    inLabAs(['pathologist']);
    open();
    await look();
    await click('Send back for correction');
    await user.type(screen.getByLabelText('Note for the Technician'), 'Synthetic comment');
    act(() => {
      locked.set(true);
    });
    expect(document.body.textContent).not.toMatch(/Test Patient|TST-000|45 g|Synthetic 3/);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    act(() => {
      locked.set(false);
    });
    expect(await screen.findByRole('checkbox', { name: 'Synthetic 3' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>('Note for the Technician').value).toBe('Synthetic comment'); // prettier-ignore
  });
});

describe('Two-step (REQ-SET-09)', () => {
  const two = { mode: 'two_step', counts: { check: 1, approve: 0, returned: 0, approved: 0 } } as const; // prettier-ignore

  it('starts the Lab Manager on what to check, with the names of the lab', async () => {
    inLabAs(['lab_manager']);
    const tests = [result(1, '5.1', 'normal', { stage: 'check' })];
    list('approve', [], two);
    list('check', [queued(tests)], two);
    shows(tests);
    api.on(APPROVE, () => {
      list('check', [], two);
      return { status: 204 };
    });
    open();
    await look();
    expect(button(/^To approve/)).toBeNull();
    expect(screen.getByText('1 Test Quality Lead checks (you)').getAttribute('aria-current')).toBe('step'); // prettier-ignore
    expect(screen.getByText('2 Doctor approves')).toBeTruthy();
    await click('Mark visit checked (1 result)');
    expect(await screen.findByText('Checked. 1 result sent to the Doctor.')).toBeTruthy();
    expect(sent(APPROVE)).toMatchObject([{ step: 'check' }]);
  });

  it('shows the Doctor who checked', async () => {
    inLabAs(['pathologist']);
    const steps = [{ step: 'check', by: 'Test User 3', at: '2030-01-09T05:30:00.000Z', doctor: null, comment: null }]; // prettier-ignore
    waits([result(1, '5.1', 'normal', {}, { steps })], [1], { mode: 'two_step' });
    open();
    await look();
    expect(button(/^To check/)).toBeNull();
    expect(screen.getByText(/^Checked .* by Test User 3, Test Quality Lead$/)).toBeTruthy();
    expect(screen.getByText('You entered or checked this. Another Doctor must approve it.')).toBeTruthy(); // prettier-ignore
  });

  it('keeps the list of the other steps while one still waits there', async () => {
    inLabAs(['lab_manager']);
    waits(six, [], { mode: 'two_step', counts: { ...COUNTS, check: 2 } });
    list('check', []);
    open();
    expect(await screen.findByRole('button', { name: 'To check · 2' })).toBeTruthy();
    await click('To approve · 1');
    await look();
    expect(button('Approve visit (6 results)')).toBeTruthy();
  });
});

describe('sending back (REQ-LAB-15)', () => {
  it('needs a result and a note, and sends the versions on the screen', async () => {
    inLabAs(['pathologist']);
    api.on(RETURN, { status: 204 });
    open();
    await look();
    await click('Send back for correction');
    await screen.findByRole('dialog', { name: 'Send back for correction' });
    await click('Send back');
    expect(screen.getByText('Tick at least one result.')).toBeTruthy();
    expect(screen.getByText('Say what the Technician should do.')).toBeTruthy();
    await click('All 6 results', 'checkbox');
    expect(screen.getAllByRole<HTMLInputElement>('checkbox').every((c) => c.checked)).toBe(true);
    await click('All 6 results', 'checkbox');
    await click('Synthetic 3', 'checkbox');
    await user.type(screen.getByLabelText('Note for the Technician'), 'Synthetic comment');
    await click('Send back');
    expect(await screen.findByText("Sent back. 1 result in the Technician's Returned tab.")).toBeTruthy(); // prettier-ignore
    expect(sent(RETURN)).toEqual([{ comment: 'Synthetic comment', tests: [{ id: id(903), version: 3 }] }]); // prettier-ignore
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the note when it fails, and asks before it is lost', async () => {
    inLabAs(['pathologist']);
    api.on(RETURN, problem('RESULT_STEP_CONFLICT'));
    open();
    await look();
    await click('More for Synthetic 3');
    await click('Send back for correction', 'menuitem');
    expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Synthetic 3' })).checked).toBe(true); // prettier-ignore
    await user.type(screen.getByLabelText('Note for the Technician'), 'Synthetic comment');
    await click('Send back');
    expect(await screen.findByText(/^One of these results changed in the meantime/)).toBeTruthy();
    await user.keyboard('{Escape}');
    await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    await click('Keep typing');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Note for the Technician').value).toBe('Synthetic comment'); // prettier-ignore
  });

  it('lists what was sent back, with the note', async () => {
    inLabAs(['pathologist']);
    const steps = [{ step: 'return', by: 'Test User 3', at: '2030-01-09T05:30:00.000Z', doctor: null, comment: 'Synthetic comment' }]; // prettier-ignore
    const tests = [result(1, '5.1', 'normal', { stage: 'returned' }, { steps })];
    list('approve', [], { counts: { ...COUNTS, returned: 1 } });
    list('returned', [queued(tests)]);
    shows(tests);
    const router = open();
    await user.click(await screen.findByRole('button', { name: 'Sent back · 1' }));
    await look();
    expect(router.state.location.search).toEqual({ show: 'returned' });
    expect(screen.getByText(/“Synthetic comment”/)).toBeTruthy();
    expect(button(/^More for|^Send back for/)).toBeNull();
  });
});

describe('Settings, Result approval (W-36)', () => {
  const PAGE = `${LAB}/settings/approval-policy`;
  const policy = (over: Partial<ApprovalSettings> = {}): void => {
    api.answer(getApprovalPolicy, { mode: 'single', twoPeople: false, amendmentDays: 30, labManagerOn: true, doctor: null, fellBack: false, modeBefore: null, version: 0, changedAt: null, changedBy: null, ...over }, PAGE); // prettier-ignore
  };
  const radio = (name: string) => screen.findByRole<HTMLInputElement>('radio', { name });

  it('changes the steps, and says who did and from what', async () => {
    inLabAs(['lab_admin']);
    policy();
    const saved = { mode: 'two_step', twoPeople: false, amendmentDays: 14, labManagerOn: true, doctor: null, fellBack: false, modeBefore: 'single', version: 1, changedAt: '2030-01-09T06:00:00.000Z', changedBy: 'Test User 1' }; // prettier-ignore
    api.on(`PUT ${PAGE}`, { body: saved });
    open('/settings/approval');
    expect((await radio('One approval')).checked).toBe(true);
    expect(screen.getByText('Test Quality Lead checks')).toBeTruthy();
    expect(button('Save change')).toHaveProperty('disabled', true);
    await click('Two-step', 'radio');
    // Always so in Two-step, whatever the switch said.
    const people = screen.getByRole<HTMLInputElement>('switch', { name: 'Two-person rule' });
    expect([people.checked, people.disabled]).toEqual([true, true]);
    const days = screen.getByLabelText('Amendment window (days)');
    await user.clear(days);
    await user.type(days, '0');
    await click('Save change');
    expect(screen.getByText('Type a whole number from 1 to 365.')).toBeTruthy();
    await user.clear(days);
    await user.type(days, '14');
    await click('Save change');
    expect(await screen.findByText('Last changed 9 Jan 2030 by Test User 1, from One approval')).toBeTruthy(); // prettier-ignore
    expect(sent(`PUT ${PAGE}`)).toEqual([{ version: 0, mode: 'two_step', twoPeople: false, amendmentDays: 14 }]); // prettier-ignore
  });

  it('has no Two-step without a Lab Manager (REQ-ACC-22)', async () => {
    inLabAs(['lab_admin']);
    policy({ labManagerOn: false });
    open('/settings/approval');
    expect((await radio('Two-step')).disabled).toBe(true);
    expect(screen.getByText(/^Turn on the Test Quality Lead role first\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Roles' }).getAttribute('href')).toBe('/l/test-lab-a/settings/roles'); // prettier-ignore
    expect(screen.getByText('A Doctor approves each result before it is released.')).toBeTruthy();
  });

  it('can only be read by an Auditor', async () => {
    inLabAs(['auditor']);
    policy();
    open('/settings/approval');
    expect((await radio('One approval')).disabled).toBe(true);
    expect(button('Save change')).toBeNull();
  });
});
