// @vitest-environment jsdom
// Reset password (P-07), confirm email (P-05) and accept invite (P-08), end to
// end against a fake API. REQ-ACC-06, ACC-12, ACC-13, SEC-B-03, B-06, B-32.
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { maskEmail } from '../src/features/auth/invite-page.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { emailLink } from '../src/shared/lib/email-link.js';
import { strengthOf } from '../src/shared/lib/password.js';
import { locked, signInNotice } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, labA, loginPath, meAs, problem, withLabs } from './fake-api.js';

// The sum itself is tested in lib.test.ts.
vi.mock('altcha-lib', () => ({ solveChallenge: () => Promise.resolve({ counter: 1 }) }));

const TOKEN = 'synthetic-link-token-'.padEnd(43, 'x');
const PASSWORD = 'four synthetic words here';
const signedOut = problem('UNAUTHENTICATED');
let api: FakeApi;

function open(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const client = makeClient();
  const router = makeRouter(client, history);
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const refused = (code: string) =>
  problem('PASSWORD_REJECTED', { errors: [{ pointer: '/body/password', code, message: 'API' }] });
const alertText = async () => (await screen.findByRole('alert')).textContent;
/** Nothing the page asked for, or shows, may hold the token outside a POST body. */
function expectTokenHidden(router: ReturnType<typeof open>): void {
  expect(router.state.location.href).not.toContain(TOKEN);
  expect(document.body.innerHTML).not.toContain(TOKEN);
  for (const sent of api.sent) expect(sent.path).not.toContain(TOKEN);
}

beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  sessionStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  signInNotice.set(null);
  emailLink.set(null);
  api = new FakeApi().on('GET /me', signedOut).on('GET /auth/captcha', {
    body: {
      parameters: {
        algorithm: 'synthetic',
        nonce: 'n',
        salt: 's',
        cost: 1,
        keyLength: 1,
        keyPrefix: '0',
        expiresAt: 1,
      },
    },
  });
});
afterEach(() => {
  cleanup();
  clearToast();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('forgot password', () => {
  const send = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(await screen.findByLabelText('Email'), ' user1@example.test ');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
  };

  it('is one click from sign in, and never says if the account exists', async () => {
    const user = userEvent.setup();
    api.on('POST /auth/forgot-password', { status: 202, body: { status: 'check_email' } });
    open('/login');
    // Tab goes from the email straight to the password, not to the link.
    await user.click(await screen.findByLabelText('Email'));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText('Password'));
    await user.click(screen.getByRole('link', { name: 'Forgot password?' }));
    await send(user);
    expect(await screen.findByText(/^If an account exists for user1@example.test/)).toBeTruthy();
    expect(api.calls('POST /auth/forgot-password')[0]?.body).toEqual({
      email: 'user1@example.test',
    });
    const resend = screen.getByRole<HTMLButtonElement>('button', { name: /^Resend in (1:00|0:5)/ });
    expect(resend.disabled).toBe(true);
  });

  it('asks for the captcha when the API wants it, and sends the answer once', async () => {
    const user = userEvent.setup();
    api.on('POST /auth/forgot-password', problem('CAPTCHA_REQUIRED'));
    open('/forgot-password');
    await send(user);
    expect(await alertText()).toMatch(/I'm not a robot/);
    // Laki Health can't be reached: say that, and the box still works afterwards.
    const online = globalThis.fetch;
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    await user.click(screen.getByLabelText("I'm not a robot"));
    expect(await screen.findByText(/^Laki Health could not be reached/)).toBeTruthy();
    vi.stubGlobal('fetch', online);
    api.on('POST /auth/forgot-password', { status: 202, body: { status: 'check_email' } });
    await user.click(screen.getByLabelText("I'm not a robot"));
    await screen.findByText('Done.');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeTruthy();
    expect(api.calls('POST /auth/forgot-password')[1]?.body).toHaveProperty('captcha');
    expect(screen.queryByLabelText("I'm not a robot")).toBeNull();
  });

  it('counts down in minutes after too many requests', async () => {
    const user = userEvent.setup();
    api.on('POST /auth/forgot-password', {
      ...problem('RATE_LIMITED'),
      headers: { 'retry-after': '3600' },
    });
    open('/forgot-password');
    await send(user);
    expect(await screen.findByRole('button', { name: 'Try again in 60 minutes' })).toBeTruthy();
  });
});

describe('reset password', () => {
  const save = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(await screen.findByLabelText('New password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Save password' }));
  };

  it('hides the token at once, saves, and sends the person to sign in', async () => {
    const user = userEvent.setup();
    api.on('POST /auth/reset-password', { status: 204 });
    const router = open(`/reset-password#t=${TOKEN}`);
    await screen.findByLabelText('New password');
    expectTokenHidden(router);
    expect(router.history.length).toBe(1);
    await save(user);
    expect((await screen.findByText(/^Your new password is saved/)).getAttribute('role')).toBe(
      'status',
    );
    expect(router.state.location.pathname).toBe('/login');
    expect(api.calls('POST /auth/reset-password')[0]?.body).toEqual({
      token: TOKEN,
      password: PASSWORD,
    });
    expect(emailLink.get()).toBeNull();
  });

  it.each([
    ['too_short', 'Too short'],
    ['breached', 'This password has appeared in a data breach. Choose another.'],
    ['contains_personal', "Don't use your name, email or lab name."],
    ['too_long', 'API'],
  ])('says why a password was refused (%s), and lets them try again', async (code, words) => {
    const user = userEvent.setup();
    api.on('POST /auth/reset-password', refused(code));
    open(`/reset-password#t=${TOKEN}`);
    await save(user);
    expect(await screen.findByText(words)).toBeTruthy();
    const field = screen.getByLabelText<HTMLInputElement>('New password');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.value).toBe(PASSWORD);
    expect(screen.queryByText(/^Strength/)).toBeNull();
    expect(emailLink.get()?.token).toBe(TOKEN);
  });

  it.each(['/reset-password', '/reset-password#t=short', '/reset-password#other'])(
    'asks for a new link when %s has none',
    async (path) => {
      const router = open(path);
      expect(await alertText()).toBe('That link has expired or was already used. Send a new one.');
      expect(router.state.location.pathname).toBe('/forgot-password');
    },
  );

  it('asks for a new link when this one was used', async () => {
    const user = userEvent.setup();
    api.on('POST /auth/reset-password', problem('TOKEN_INVALID'));
    open(`/reset-password#t=${TOKEN}`);
    await save(user);
    expect(await alertText()).toMatch(/^That link has expired/);
  });
});

describe('confirm email', () => {
  it('does nothing until the person clicks, and never signs them in (SEC-C-50)', async () => {
    const user = userEvent.setup();
    api.on('POST /auth/verify-email', { body: { status: 'confirmed' } });
    const router = open(`/verify-email#t=${TOKEN}`);
    const button = await screen.findByRole('button', { name: 'Confirm my email' });
    expectTokenHidden(router);
    expect(api.calls('POST /auth/verify-email')).toHaveLength(0);
    await user.click(button);
    expect(await screen.findByRole('heading', { name: 'Email confirmed' })).toBeTruthy();
    await user.click(screen.getByRole('link', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('explains a link that no longer works', async () => {
    const user = userEvent.setup();
    api.on('POST /auth/verify-email', problem('TOKEN_INVALID'));
    open(`/verify-email#t=${TOKEN}`);
    await user.click(await screen.findByRole('button', { name: 'Confirm my email' }));
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeTruthy();
    expect(screen.getByText(/^Links work once and last 24 hours\./)).toBeTruthy();
  });
});

describe('accept invite', () => {
  const invite = (over: object = {}) =>
    api.on('POST /invitations/preview', {
      body: {
        state: 'live',
        labName: 'Test Lab A',
        inviterName: 'Test User 2',
        roles: ['receptionist', 'pathologist'],
        email: 'user1@example.test',
        expiresAt: '2030-01-04T09:30:00.000Z',
        ...over,
      },
    });
  const joins = () =>
    withLabs(api, labA).on('POST /invitations/accept', {
      body: { lab: { id: labA.id, slug: labA.slug, name: labA.name, status: labA.status } },
    });

  it('creates the account, sends the person to confirm and sign in, then joins', async () => {
    const user = userEvent.setup();
    invite();
    api.on('POST /auth/register', { status: 202, body: { status: 'check_email' } });
    const router = open(`/invite#t=${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Join Test Lab A' })).toBeTruthy();
    expectTokenHidden(router);
    expect(screen.getByText('Doctor')).toBeTruthy();
    expect(screen.getByText('This invite expires on Friday 4 January at 12:30.')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Email').disabled).toBe(true);
    await user.type(screen.getByLabelText('Full name'), 'Test User');
    await user.type(screen.getByLabelText('Password'), PASSWORD);
    await user.click(screen.getByLabelText("I'm not a robot"));
    await screen.findByText('Done.');
    await user.click(screen.getByRole('button', { name: 'Create account and join' }));

    const next = await screen.findByRole('button', { name: 'Sign in to join' });
    expect(api.calls('POST /auth/register')[0]?.body).toMatchObject({
      fullName: 'Test User',
      email: 'user1@example.test',
      password: PASSWORD,
    });
    joins();
    api.on(loginPath, () => {
      api.on('GET /me', { body: meAs() });
      return { body: { next: 'done', csrfToken: 'csrf-new' } };
    });
    await user.click(next);
    await user.type(await screen.findByLabelText('Email'), 'user1@example.test');
    await user.type(screen.getByLabelText('Password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.click(await screen.findByRole('button', { name: 'Accept and join Test Lab A' }));
    expect(
      await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
    ).toBeTruthy();
    expect(screen.getByText("You've joined Test Lab A")).toBeTruthy();
    expect(api.calls('POST /invitations/accept')[0]?.body).toEqual({ token: TOKEN });
    expect(emailLink.get()).toBeNull();
  });

  it('moves on by itself when they sign in from another tab', async () => {
    invite();
    open(`/invite#t=${TOKEN}`);
    await screen.findByRole('button', { name: 'Create account and join' });
    api.on('GET /me', { body: meAs() });
    const other = new BroadcastChannel('labflow-session');
    other.postMessage({ kind: 'signed_in' });
    expect(await screen.findByRole('button', { name: /^Accept and join/ })).toBeTruthy();
    other.close();
  });

  it('comes back to the invite after signing in', async () => {
    const user = userEvent.setup();
    invite();
    const router = open(`/invite#t=${TOKEN}`);
    await user.click(await screen.findByRole('link', { name: 'Sign in to accept' }));
    api.on(loginPath, () => {
      api.on('GET /me', { body: meAs() });
      return { body: { next: 'done', csrfToken: 'csrf-new' } };
    });
    await user.type(await screen.findByLabelText('Email'), 'user1@example.test');
    await user.type(screen.getByLabelText('Password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('button', { name: /^Accept and join/ })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/invite');
  });

  it('shows only part of the address to someone else, who can sign out and go on', async () => {
    const user = userEvent.setup();
    invite({ email: 'someone@example.test' });
    api.on('GET /me', { body: meAs() });
    open(`/invite#t=${TOKEN}`);
    expect(await screen.findByText(/This invite is for s•••••e@example\.test/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('someone@');
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
    api.on('POST /auth/logout', () => {
      api.on('GET /me', signedOut);
      return { status: 204 };
    });
    await user.click(screen.getByRole('button', { name: 'Sign out and continue' }));
    expect(await screen.findByRole('button', { name: 'Create account and join' })).toBeTruthy();
  });

  it.each([
    ['expired', { state: 'expired' }, 'This invite has expired'],
    ['used', { state: 'used' }, 'This invite is no longer active'],
  ])('explains an invite that is %s', async (_name, over, heading) => {
    invite(over);
    open(`/invite#t=${TOKEN}`);
    expect(await screen.findByRole('heading', { name: heading })).toBeTruthy();
  });

  it('explains a link we do not know, one that ended meanwhile, and none at all', async () => {
    const user = userEvent.setup();
    api.on('POST /invitations/preview', problem('TOKEN_INVALID'));
    open(`/invite#t=${TOKEN}`);
    expect(await screen.findByText(/no longer active/)).toBeTruthy();
    cleanup();

    invite();
    api.on('GET /me', { body: meAs() });
    api.on('POST /invitations/accept', problem('INVITATION_INACTIVE'));
    open(`/invite#t=${TOKEN}`);
    await user.click(await screen.findByRole('button', { name: /^Accept and join/ }));
    expect(await screen.findByText(/no longer active/)).toBeTruthy();
    cleanup();

    emailLink.set(null);
    open('/invite');
    expect(await screen.findByText(/Use the link in the invite email/)).toBeTruthy();
  });
});

describe('small rules', () => {
  it('rates a password only as a help', () => {
    expect(strengthOf('', false).level).toBe(0);
    expect(strengthOf('short', false).label).toBe('Too short');
    expect(strengthOf('twelve chars', false).label).toBe('Too short');
    expect(strengthOf('twelve chars', true).level).toBe(2);
    expect(strengthOf('aaaaaaaaaaaaaaaaaaaaaaaa', false).label).toBe('Easy to guess');
    expect(strengthOf('three plain word', false).label).toBe('Good');
    expect(strengthOf(PASSWORD, false).label).toBe('Strong');
  });
  it('hides most of an address', () => {
    expect(maskEmail('ab@example.test')).toBe('a•••••@example.test');
  });
});

describe('locking (security/22)', () => {
  const inLab = async (shared: boolean) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    withLabs(api, labA).on('GET /me', { body: meAs('active', shared) });
    const router = open('/l/test-lab-a/dashboard');
    await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / });
    return router.options.context.client;
  };
  const lock = () => {
    act(() => {
      screen.getByRole('button', { name: 'Lock screen' }).click();
    });
  };
  const calls = () => api.calls('POST /auth/lock').length;
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('asks again every 30 seconds until the API has locked (SEC-C-41)', async () => {
    await inLab(false);
    api.on('POST /auth/lock', problem('INTERNAL_ERROR'));
    lock();
    await wait(1_000);
    expect(calls()).toBe(1);
    await wait(30_000);
    expect(calls()).toBe(2);
    api.on('POST /auth/lock', { status: 204 });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await wait(1_000);
    expect(calls()).toBe(3);
    await wait(90_000);
    expect(calls()).toBe(3);
  });

  it('stops asking once the screen is open again', async () => {
    await inLab(false);
    api.on('POST /auth/lock', problem('INTERNAL_ERROR'));
    lock();
    await wait(1_000);
    act(() => {
      locked.set(false);
    });
    await wait(90_000);
    expect(calls()).toBe(1);
  });

  it.each([true, false])(
    'drops lab data only on a shared computer: %s (SEC-C-42)',
    async (shared) => {
      const client = await inLab(shared);
      client.setQueryData(['lab', labA.id, 'synthetic'], 'lab data');
      api.on('POST /auth/lock', { status: 204 });
      lock();
      await waitFor(() => {
        expect(client.getQueryData(['lab', labA.id, 'synthetic'])).toBe(
          shared ? undefined : 'lab data',
        );
      });
      expect(client.getQueryData(['me'])).toBeDefined();
      expect(screen.getByText(/Test Lab A · Test User was signed in/)).toBeTruthy();

      // Opening it again brings the page back, with fresh lab data if it was dropped.
      api.on('POST /auth/unlock', { status: 204 });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: PASSWORD } });
      fireEvent.click(screen.getByRole('button', { name: /^Continue/ }));
      expect(
        await screen.findByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
      ).toBeTruthy();
      await waitFor(() => {
        expect(client.getQueryData(['lab', labA.id, 'context'])).toBeDefined();
      });
    },
  );
});
