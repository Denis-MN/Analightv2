// @vitest-environment jsdom
// The web shell end to end against a fake API: sign in, picker, switcher, lock.
// REQ-TEN-02, ACC-04, ACC-05, ACC-12, ACC-14, ACC-15, ACC-18.
import { getMoneyCheck, labContext, type AnswerOf, type Permission } from '@labflow/contracts';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked, signInNotice } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import {
  FakeApi,
  LAB_A,
  LAB_B,
  labA,
  labB,
  loginPath,
  meAs,
  problem,
  withLabs,
} from './fake-api.js';

let api: FakeApi;
let client: QueryClient;

function open(path: string) {
  client = makeClient();
  const router = makeRouter(client, createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const signedOut = problem('UNAUTHENTICATED');
const signedIn = (): void => {
  api.on('GET /me', { body: meAs() });
};

beforeAll(async () => {
  await Promise.all([import('../src/features/settings/settings-page.js')]);
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  signInNotice.set(null);
  api = new FakeApi();
});
afterEach(() => {
  cleanup();
  clearToast();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function typeSignIn(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(await screen.findByLabelText('Email'), 'user1@example.test');
  await user.type(screen.getByLabelText('Password'), 'not a real one');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('sign in (P-06)', () => {
  it('sends a signed-out person to sign in, then back to the page they wanted', async () => {
    const user = userEvent.setup();
    withLabs(api, labA, labB).on('GET /me', signedOut);
    const router = open('/l/test-lab-b/dashboard');
    api.on(loginPath, () => {
      signedIn();
      return { body: { next: 'done', csrfToken: 'csrf-signed-in' } };
    });
    await typeSignIn(user);
    expect(
      await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
    ).toBeTruthy();
    expect(router.state.location.pathname).toBe('/l/test-lab-b/dashboard');
    const sent = api.calls(loginPath)[0];
    expect(sent?.headers['X-CSRF-Token'] ?? sent?.headers['x-csrf-token']).toBe('csrf-signed-out');
    expect(sent?.body).toMatchObject({ email: 'user1@example.test', sharedComputer: false });
  });

  it('says the same thing for any wrong sign in and keeps what was typed', async () => {
    const user = userEvent.setup();
    api.on('GET /me', signedOut).on(loginPath, problem('LOGIN_FAILED'));
    open('/login');
    await typeSignIn(user);
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That email and password don't match.",
    );
    expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('user1@example.test');
    expect(screen.queryByLabelText("I'm not a robot")).toBeNull();
  });

  it('counts down after too many tries and asks for the captcha', async () => {
    const user = userEvent.setup();
    api.on('GET /me', signedOut).on(loginPath, {
      ...problem('RATE_LIMITED', { captchaRequired: true }),
      headers: { 'retry-after': '30' },
    });
    open('/login');
    await typeSignIn(user);
    const button = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Try again in 30 seconds',
    });
    expect(button.disabled).toBe(true);
    expect(screen.getByLabelText("I'm not a robot")).toBeTruthy();
  });

  it('asks for a code, clears a wrong one, and takes a backup code', async () => {
    const user = userEvent.setup();
    withLabs(api, labA).on('GET /me', { body: meAs('mfa_pending') });
    api.on('POST /auth/mfa/verify', problem('MFA_CODE_INVALID'));
    open('/login');
    const code = await screen.findByLabelText<HTMLInputElement>('Code');
    await user.type(code, '123 456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That code didn't work. Codes change every 30 seconds.",
    );
    expect(code.value).toBe('');
    expect(document.activeElement).toBe(code);

    await user.click(screen.getByRole('button', { name: 'Use a backup code instead' }));
    await user.type(screen.getByLabelText('Backup code'), 'TEST-CODE');
    api.on('POST /auth/mfa/verify', () => {
      signedIn();
      return { body: { next: 'done', csrfToken: 'csrf-2', codesLeft: 7 } };
    });
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(
      await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
    ).toBeTruthy();
    expect(api.calls('POST /auth/mfa/verify').at(-1)?.body).toEqual({ backupCode: 'TEST-CODE' });
  });

  it('goes back to the password after the session ends on wrong codes', async () => {
    const user = userEvent.setup();
    api.on('GET /me', { body: meAs('mfa_pending') });
    open('/login');
    await user.type(await screen.findByLabelText('Code'), '123456');
    api.on('POST /auth/mfa/verify', problem('MFA_CODE_INVALID')).on('GET /me', signedOut);
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/^Too many wrong tries/);
  });
});

describe('choosing a lab (S-03, S-04)', () => {
  it('skips the picker with one lab, and the switcher is not a button', async () => {
    withLabs(api, labA);
    signedIn();
    const router = open('/labs');
    expect(
      await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
    ).toBeTruthy();
    expect(router.state.location.pathname).toBe('/l/test-lab-a/dashboard');
    expect(screen.queryByRole('button', { name: /Switch lab/ })).toBeNull();
  });

  it('lists several labs, last used first', async () => {
    withLabs(api, labA, labB);
    signedIn();
    localStorage.setItem('labflow.lastLab', LAB_B);
    open('/labs');
    await screen.findByRole('heading', { name: 'Choose where to work' });
    const cards = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(cards[0]).toMatch(/Test Lab B.*Lab Technician.*Last used/);
    expect(cards[1]).toMatch(/Test Lab A.*Receptionist/);
  });

  it('explains what to do with no lab', async () => {
    withLabs(api);
    signedIn();
    open('/labs');
    expect(await screen.findByRole('heading', { name: "You're not in a lab yet" })).toBeTruthy();
    expect(screen.getByText('user1@example.test')).toBeTruthy();
  });

  it('remembers the last lab, but not on a shared computer', async () => {
    withLabs(api, labA);
    signedIn();
    open('/labs');
    await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / });
    expect(localStorage.getItem('labflow.lastLab')).toBe(LAB_A);
    cleanup();
    api.on('GET /me', { body: meAs('active', true) });
    open('/labs');
    await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / });
    expect(localStorage.length).toBe(0);
  });
});

describe('inside a lab (S-01, S-02)', () => {
  it('shows not found for a lab the person is not in, and never asks for it', async () => {
    withLabs(api, labA);
    signedIn();
    open('/l/someone-elses-lab/dashboard');
    expect(await screen.findByRole('heading', { name: "We can't find that page" })).toBeTruthy();
    expect(api.sent.filter((s) => s.path.startsWith('/labs/'))).toEqual([]);
  });

  it('keeps nothing from the old lab after a switch (REQ-ACC-05)', async () => {
    const user = userEvent.setup();
    withLabs(api, labA, labB);
    signedIn();
    const router = open('/l/test-lab-a/dashboard');
    await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / });
    client.setQueryData(['lab', LAB_A, 'patients'], ['Test Patient 1']);
    await user.click(screen.getByRole('button', { name: /Switch lab/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Test Lab B/ }));
    expect(await screen.findByText('Now working in Test Lab B')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/l/test-lab-b/dashboard');
    const labsHeld = client
      .getQueryCache()
      .getAll()
      .filter((q) => q.queryKey[0] === 'lab')
      .map((q) => q.queryKey[1]);
    expect(new Set(labsHeld)).toEqual(new Set([LAB_B]));
  });

  it('does not say a switch worked when the lab first needs two-step sign in', async () => {
    const user = userEvent.setup();
    withLabs(api, labA, labB);
    signedIn();
    api
      .on(`GET /labs/${LAB_B}/context`, problem('MFA_ENROLMENT_REQUIRED'))
      .on('POST /auth/mfa/enroll', {
        body: { qrImage: 'data:image/svg+xml;base64,PHN2Zy8+', key: 'TEST TEST' },
      });
    open('/l/test-lab-a/dashboard');
    await user.click(await screen.findByRole('button', { name: /Switch lab/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Test Lab B/ }));
    await screen.findByRole('heading', { name: 'Turn on two-step sign in' });
    expect(screen.queryByText('Now working in Test Lab B')).toBeNull();
  });

  it('sends someone who needs two-step sign in to set it up, and remembers the page', async () => {
    withLabs(api, labA);
    signedIn();
    api
      .on(`GET /labs/${LAB_A}/context`, problem('MFA_ENROLMENT_REQUIRED'))
      .on('POST /auth/mfa/enroll', {
        body: { qrImage: 'data:image/svg+xml;base64,PHN2Zy8+', key: 'TEST TEST' },
      });
    const router = open('/l/test-lab-a/dashboard');
    expect(await screen.findByRole('heading', { name: 'Turn on two-step sign in' })).toBeTruthy();
    expect(router.state.location.search).toEqual({ returnTo: '/l/test-lab-a/dashboard' });
  });

  it('marks the current page and has a name for every control', async () => {
    withLabs(api, labA, labB);
    signedIn();
    open('/l/test-lab-a/dashboard');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const link = within(nav).getByRole('link', { name: 'Dashboard' });
    expect(link.getAttribute('aria-current')).toBe('page');
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-label') ?? button.textContent).not.toBe('');
    }
  });

  it('names an icon on a long press, without going there', async () => {
    withLabs(api, labA);
    signedIn();
    const router = open('/l/test-lab-a/settings/profile');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const link = within(nav).getByRole('link', { name: 'Dashboard' });
    const at = router.state.location.pathname;

    fireEvent.pointerDown(link, { pointerType: 'touch' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect((await screen.findByRole('tooltip')).textContent).toBe('Dashboard');
    expect(fireEvent.contextMenu(link)).toBe(false);
    fireEvent.pointerUp(link, { pointerType: 'touch' });
    fireEvent.click(link);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(router.state.location.pathname).toBe(at);

    // A short tap goes there as always, and a mouse keeps its own menu.
    expect(fireEvent.contextMenu(link)).toBe(true);
    fireEvent.pointerDown(link, { pointerType: 'touch' });
    fireEvent.pointerUp(link, { pointerType: 'touch' });
    fireEvent.click(link);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/l/test-lab-a/dashboard');
    });
  });
});

describe('two-step setup (O-07)', () => {
  it('shows the codes once and waits until they are saved', async () => {
    const user = userEvent.setup();
    const codes = Array.from({ length: 8 }, (_, i) => `TEST-000${String(i)}`);
    withLabs(api, labA);
    signedIn();
    api
      .on('POST /auth/mfa/enroll', {
        body: { qrImage: 'data:image/svg+xml;base64,PHN2Zy8+', key: 'TEST TEST' },
      })
      .on('POST /auth/mfa/activate', problem('MFA_CODE_INVALID'));
    open('/account/security/mfa');
    await screen.findByRole('img', { name: 'QR code for your authenticator app' });
    await user.type(screen.getByLabelText('Code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/time on your phone/);
    api.on('POST /auth/mfa/activate', { body: { backupCodes: codes } });
    await user.type(screen.getByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('TEST-0007')).toBeTruthy();
    const done = screen.getByRole<HTMLButtonElement>('button', { name: 'Done' });
    expect(done.disabled).toBe(true);
    await user.click(screen.getByLabelText("I've saved them somewhere safe"));
    await user.click(done);
    expect(
      await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
    ).toBeTruthy();
    expect(api.calls('POST /auth/mfa/enroll')).toHaveLength(1);
  });
});

describe('lock and idle (S-06, REQ-ACC-18)', () => {
  const inLab = async () => {
    withLabs(api, labA);
    signedIn();
    api.on('POST /auth/lock', () => {
      api.on('GET /me', { body: meAs('locked') });
      return { status: 204 };
    });
    const router = open('/l/test-lab-a/dashboard');
    await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / });
    return router;
  };

  it('covers the page, keeps it, and opens again with the password', async () => {
    const user = userEvent.setup();
    await inLab();
    await user.click(screen.getByRole('button', { name: 'Lock screen' }));
    expect(await screen.findByRole('dialog', { name: 'Locked' })).toBeTruthy();
    // Hidden from people and screen readers, but still there.
    expect(
      screen.queryByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', { name: /^Good (morning|afternoon|evening), /, hidden: true }),
    ).toBeTruthy();
    expect(screen.getByText(/Test Lab A · Test User was signed in/)).toBeTruthy();
    api.on('POST /auth/unlock', () => {
      signedIn();
      return { status: 204 };
    });
    await user.type(screen.getByLabelText('Password'), 'not a real one');
    await user.click(screen.getByRole('button', { name: 'Continue as Test' }));
    expect(
      await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(api.calls('GET /me').length).toBeGreaterThan(1);
    });
    expect(screen.queryByRole('dialog', { name: 'Locked' })).toBeNull();
  });

  it('stays covered when the lock call fails', async () => {
    const user = userEvent.setup();
    await inLab();
    api.on('POST /auth/lock', problem('INTERNAL_ERROR'));
    await user.click(screen.getByRole('button', { name: 'Lock screen' }));
    expect(await screen.findByRole('dialog', { name: 'Locked' })).toBeTruthy();
  });

  it('goes to sign in after the last wrong password', async () => {
    const user = userEvent.setup();
    const router = await inLab();
    await user.click(screen.getByRole('button', { name: 'Lock screen' }));
    api.on('POST /auth/unlock', problem('LOGIN_FAILED'));
    await user.type(await screen.findByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: /Continue/ }));
    expect((await screen.findByRole('alert')).textContent).toBe("That password doesn't match.");
    api.on('GET /me', signedOut);
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: /Continue/ }));
    expect(await screen.findByText(/^Too many wrong tries/)).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
    expect(client.getQueryData(['lab', LAB_A, 'context'])).toBeUndefined();
  });

  it('shows the lock screen when any call finds the session locked', async () => {
    withLabs(api, labA).on('GET /me/labs', problem('SESSION_LOCKED'));
    signedIn();
    open('/labs');
    expect(await screen.findByRole('dialog', { name: 'Locked' })).toBeTruthy();
  });

  it('warns 2 minutes before, then locks', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await inLab();
    await act(() => vi.advanceTimersByTimeAsync(13 * 60_000 + 2_000));
    const warning = screen.getByRole('alertdialog', { name: 'Still there?' });
    expect(warning.textContent).toMatch(/This screen locks in 1:5\d to protect patient data/);
    expect(document.activeElement?.textContent).toBe('Stay signed in');
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(screen.getByRole('dialog', { name: 'Locked' })).toBeTruthy();
    expect(api.calls('POST /auth/lock')).toHaveLength(1);
  });

  it('locks after the time the lab chose (REQ-SET-08)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    withLabs(api, labA);
    api.answer(
      labContext,
      {
        lab: { id: labA.id, slug: labA.slug, name: labA.name, status: labA.status },
        membershipId: '00000000-0000-4000-8000-0000000000e1',
        roles: labA.roles,
        roleNames: labA.roleNames,
        permissions: ['profile.self'],
        grantableRoles: [],
        idleMinutes: 5,
        approvalsOff: false,
        lostDoctor: null,
      },
      `/labs/${LAB_A}/context`,
    );
    signedIn();
    api.on('POST /auth/lock', { status: 204 });
    open('/l/test-lab-a/dashboard');
    await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / });
    await act(() => vi.advanceTimersByTimeAsync(3 * 60_000 + 2_000));
    expect(screen.getByRole('alertdialog', { name: 'Still there?' })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(screen.getByRole('dialog', { name: 'Locked' })).toBeTruthy();
  });

  it('stays open when asked to, and tells the API', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await inLab();
    await act(() => vi.advanceTimersByTimeAsync(13 * 60_000 + 2_000));
    // Counted at the click: a part of the page that comes late may ask once more, before or after.
    const before = api.calls('GET /me').length;
    act(() => {
      screen.getByRole('button', { name: 'Stay signed in' }).click();
    });
    expect(api.calls('GET /me').length).toBe(before + 1);
    await act(() => vi.advanceTimersByTimeAsync(3 * 60_000));
    expect(screen.queryByRole('dialog', { name: 'Locked' })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('signing out', () => {
  it('forgets everything held in the tab', async () => {
    const user = userEvent.setup();
    withLabs(api, labA);
    signedIn();
    const router = open('/labs');
    await user.click(await screen.findByRole('button', { name: 'Your account, Test User' }));
    api.on('POST /auth/logout', () => {
      api.on('GET /me', signedOut);
      return { status: 204 };
    });
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
    expect(client.getQueryData(['me', 'labs'])).toBeUndefined();
  });

  it('says so when the API could not be reached, and stays signed in', async () => {
    const user = userEvent.setup();
    withLabs(api, labA);
    signedIn();
    const router = open('/labs');
    await user.click(await screen.findByRole('button', { name: 'Your account, Test User' }));
    api.on('POST /auth/logout', problem('INTERNAL_ERROR'));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByText(/We couldn't sign you out/)).toBeTruthy();
    expect(router.state.location.pathname).toBe('/l/test-lab-a/dashboard');
  });
});

describe("today's voids, write offs and cancellations (W-01, D-125)", () => {
  const PATH = `/labs/${LAB_A}/money-check`;
  const inLab = (...permissions: Permission[]) =>
    withLabs(api, labA).answer(
      labContext,
      {
        lab: { id: labA.id, slug: labA.slug, name: labA.name, status: labA.status },
        membershipId: '00000000-0000-4000-8000-0000000000e1',
        roles: labA.roles,
        roleNames: labA.roleNames,
        permissions: ['profile.self', ...permissions],
        grantableRoles: [],
        idleMinutes: 15,
        approvalsOff: false,
        lostDoctor: null,
      },
      `/labs/${LAB_A}/context`,
    );
  const none = { count: 0, total: '0.00', by: [] };
  const check = (more: Partial<AnswerOf<typeof getMoneyCheck>> = {}) => ({
    day: '2030-01-10',
    today: '2030-01-10',
    count: 5,
    total: '2470.00',
    kinds: [
      { kind: 'voided_payment' as const, count: 2, total: '1500.00', by: ['Test User 1', 'Test User 2'] }, // prettier-ignore
      { kind: 'written_off' as const, ...none },
      { kind: 'cancelled_order' as const, ...none },
      { kind: 'moved_to_credit' as const, count: 1, total: '250.00', by: ['Test User 1'] },
      { kind: 'large_discount' as const, count: 1, total: '600.00', by: ['Test User 2'] },
      { kind: 'changed_split' as const, count: 1, total: '120.00', by: ['Test User 1'] },
    ],
    ...more,
  });

  it('shows a Lab Admin what there was, how much, and who', async () => {
    signedIn();
    inLab('audit.read').answer(getMoneyCheck, check(), PATH);
    open('/l/test-lab-a/dashboard');
    expect(await screen.findByText('5 today')).toBeTruthy();
    const rows = screen.getAllByRole('row').map((r) => r.textContent);
    expect(rows).toEqual([
      'KindCountTotalByActivity',
      'Voided payments2KES 1,500Test User 1, Test User 2View Voided payments',
      'Moved from cash to credit1KES 250Test User 1View Moved from cash to credit',
      'Large discounts (50% or more)1KES 600Test User 2View Large discounts (50% or more)',
      'Payment splits changed1KES 120Test User 1View Payment splits changed',
    ]);
    expect(screen.getByText(/^Only Lab Admins and Auditors see this/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Show today' })).toBeNull();
  });

  it('opens the day the email names, and goes back to today', async () => {
    signedIn();
    inLab('audit.read')
      .answer(getMoneyCheck, check({ day: '2030-01-09' }), `${PATH}?from=2030-01-09`)
      .answer(getMoneyCheck, check({ count: 0, total: '0.00', kinds: [] }), PATH);
    open('/l/test-lab-a/dashboard?day=2030-01-09');
    expect(
      await screen.findByRole('heading', {
        name: 'Voids, write offs and cancellations on 9 Jan 2030',
      }),
    ).toBeTruthy();
    expect(screen.getByText('5 that day')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Show today' }));
    expect(await screen.findByText('Nothing voided, written off or cancelled today.')).toBeTruthy();
  });

  it('is not there for anyone else, and nothing is asked', async () => {
    signedIn();
    inLab('billing.read');
    open('/l/test-lab-a/dashboard');
    await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / });
    expect(screen.queryByText(/voids, write offs/i)).toBeNull();
    expect(api.calls(`GET ${PATH}`)).toEqual([]);
  });
});
