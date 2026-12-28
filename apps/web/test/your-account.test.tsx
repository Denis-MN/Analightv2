// @vitest-environment jsdom
// Your account (A-01), end to end against a fake API.
// REQ-ACC-08, 10, 12, 15 to 19, SEC-B-32, SEC-C-60, SEC-C-63.
import {
  getMySignature,
  myAddons,
  mySessions,
  type AnswerOf,
  type ErrorCode,
  type myLabs,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { deviceName } from '../src/features/account/data.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { emailLink } from '../src/shared/lib/email-link.js';
import { locked, signInNotice } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, LAB_B, labA, labB, meAs, problem, withLabs } from './fake-api.js';

type Lab = AnswerOf<typeof myLabs>['data'][number];
type Mine = AnswerOf<typeof getMySignature>;
type User = ReturnType<typeof userEvent.setup>;

const TOKEN = 'synthetic-link-token-'.padEnd(43, 'x');
const PASSWORD = 'four synthetic words here';
const CODES = Array.from({ length: 8 }, (_, i) => `synth-code${String(i)}`);
const PNG = 'data:image/png;base64,AAAA';
let api: FakeApi;
let user: User;

const person = (extra: Partial<ReturnType<typeof meAs>['user']> = {}, mfaFresh = false) => {
  const base = meAs();
  return {
    user: { ...base.user, ...extra },
    session: { ...base.session, mfaFresh },
  };
};
const TWO_STEP = {
  mfaEnabled: true,
  mfaEnabledAt: '2026-02-03T09:00:00.000Z',
  backupCodesLeft: 3,
};
const signature = (extra: Partial<Mine> = {}): Mine => ({
  name: 'Test User',
  title: 'Dr',
  registrationNumber: 'T-001',
  signature: null,
  ...extra,
});
const wrong = (field: string, code: string, message = 'API words') =>
  problem('PASSWORD_REJECTED', { errors: [{ pointer: `/body/${field}`, code, message }] });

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
const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>('button', { name });
const press = async (name: string | RegExp) => {
  await user.click(await button(name));
};
/** Refuses until a fresh code was given, as the API does (SEC-C-63). */
function needsFreshCode(route: string, answer: Parameters<FakeApi['on']>[1]): void {
  let fresh = false;
  api
    .on('POST /auth/step-up', () => {
      fresh = true;
      return { body: { codesLeft: 8 } };
    })
    .on(route, (sent) => {
      if (!fresh) return problem('MFA_REQUIRED');
      return typeof answer === 'function' ? answer(sent) : answer;
    });
}
const giveCode = async () => {
  await user.type(await screen.findByLabelText('Code'), '123456');
  await press('Confirm');
};
const labs = (...list: Lab[]) => withLabs(api, ...list);

beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  sessionStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  signInNotice.set(null);
  emailLink.set(null);
  user = userEvent.setup();
  api = new FakeApi().on('GET /me', { body: person() });
  labs(labA, labB);
  for (const id of [LAB_A, LAB_B]) {
    api.answer(getMySignature, signature(), `/labs/${id}/me/signature`);
  }
});
afterEach(() => {
  cleanup();
  clearToast();
  vi.unstubAllGlobals();
});

describe('the frame', () => {
  it('opens on Profile, and names every page', async () => {
    const router = open('/account');
    expect(await screen.findByRole('heading', { name: 'Your account' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/account/profile');
    const nav = screen.getByRole('navigation', { name: 'Your account' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual([
      'Profile',
      'Sign in and security',
      'Devices and sessions',
      'Signatures',
      'Responsibilities',
      'My labs',
    ]);
    expect(screen.getByRole('link', { name: 'Choose a lab' })).toBeTruthy();
  });

  it('asks a signed out person to sign in, then comes back', async () => {
    api.on('GET /me', problem('UNAUTHENTICATED'));
    const router = open('/account/sessions');
    await screen.findByLabelText('Email');
    expect(router.state.location.search).toEqual({ returnTo: '/account/sessions' });
  });
});

describe('profile', () => {
  it('saves only what changed, and shows the name each lab prints as locked', async () => {
    api.on('PATCH /me', { body: { fullName: 'Test User', phone: '+254 700 000 000' } });
    open('/account/profile');
    expect((await button('Save')).disabled).toBe(true);
    await user.type(screen.getByLabelText('Phone'), '+254 700 000 000');
    await press('Save');
    expect(await screen.findByText('Profile saved')).toBeTruthy();
    expect(api.calls('PATCH /me')[0]?.body).toEqual({ phone: '+254 700 000 000' });
    const printed = await screen.findByLabelText<HTMLInputElement>('Test Lab A');
    await waitFor(() => {
      expect(printed.value).toBe('Test User, Dr');
    });
    expect(printed.disabled).toBe(true);
  });

  it('needs a name', async () => {
    open('/account/profile');
    await user.clear(await screen.findByLabelText('Full name'));
    await press('Save');
    expect(await screen.findByText('Enter your full name.')).toBeTruthy();
    expect(api.calls('PATCH /me')).toHaveLength(0);
  });
});

describe('change email', () => {
  const fill = async (address: string) => {
    await user.type(await screen.findByLabelText('New email'), address);
    await user.type(screen.getByLabelText('Current password'), PASSWORD);
    await press('Send link');
  };

  it('never says whether the new address can be used', async () => {
    api.on('POST /me/email-change', { status: 202, body: { status: 'check_email' } });
    open('/account/profile');
    await press('Change email');
    await fill('user2@example.test');
    expect(await screen.findByText(/^If that address can be used, we sent it a link/)).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(PASSWORD);
  });

  it('shows a wrong password by the field, and a plain line at the limit', async () => {
    api.on('POST /me/email-change', wrong('currentPassword', 'wrong_password'));
    open('/account/profile');
    await press('Change email');
    await fill('user2@example.test');
    await waitFor(() => {
      expect(screen.getByLabelText('Current password').getAttribute('aria-invalid')).toBe('true');
    });
    api.on('POST /me/email-change', problem('RATE_LIMITED'));
    await press('Send link');
    expect(await screen.findByText(/Try again in an hour/)).toBeTruthy();
  });

  it('asks for a fresh code before the form when two-step is on', async () => {
    api.on('GET /me', { body: person(TWO_STEP) });
    open('/account/profile');
    await press('Change email');
    expect(
      await screen.findByText('Changing your email asks for a fresh code first.'),
    ).toBeTruthy();
    expect(screen.queryByLabelText('New email')).toBeNull();
  });
});

describe('the links in email change emails', () => {
  const hidden = (router: ReturnType<typeof open>) => {
    expect(router.state.location.href).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    for (const sent of api.sent) expect(sent.path).not.toContain(TOKEN);
  };

  it('confirm: waits for a click, then shows the new address', async () => {
    api.on('POST /me/email-change/confirm', () => {
      api.on('GET /me', { body: person({ email: 'user2@example.test' }) });
      return { body: { status: 'changed' } };
    });
    const router = open(`/confirm-email-change#t=${TOKEN}`);
    await button('Use my new email');
    hidden(router);
    expect(api.calls('POST /me/email-change/confirm')).toHaveLength(0);
    await press('Use my new email');
    expect(await screen.findByRole('heading', { name: 'Email changed' })).toBeTruthy();
    expect(screen.getByText(/now uses user2@example\.test/)).toBeTruthy();
    expect(api.calls('POST /me/email-change/confirm')[0]?.body).toEqual({ token: TOKEN });
  });

  it('confirm: signs in first, and the link is not lost', async () => {
    api.on('GET /me', problem('UNAUTHENTICATED'));
    const router = open(`/confirm-email-change#t=${TOKEN}`);
    await screen.findByLabelText('Email');
    expect(router.state.location.search).toEqual({ returnTo: '/confirm-email-change' });
    expect(emailLink.get()).toEqual({ page: '/confirm-email-change', token: TOKEN });
    hidden(router);
  });

  it('cancel: needs no sign in, waits for a click, then offers a new password', async () => {
    api
      .on('GET /me', problem('UNAUTHENTICATED'))
      .on('POST /auth/cancel-email-change', { body: { status: 'cancelled' } });
    const router = open(`/cancel-email-change#t=${TOKEN}`);
    await button('Keep this address');
    hidden(router);
    expect(api.calls('POST /auth/cancel-email-change')).toHaveLength(0);
    await press('Keep this address');
    expect(
      await screen.findByRole('heading', { name: 'Your address stays the same' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Set a new password' }).getAttribute('href')).toBe(
      '/forgot-password',
    );
  });

  it.each([
    ['/confirm-email-change', 'POST /me/email-change/confirm', 'Use my new email'],
    ['/cancel-email-change', 'POST /auth/cancel-email-change', 'Keep this address'],
  ])('%s says so when the link is used up or missing', async (page, route, label) => {
    api.on(route, problem('TOKEN_INVALID'));
    open(`${page}#t=${TOKEN}`);
    await press(label);
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeTruthy();
    cleanup();
    emailLink.set(null);
    open(page);
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeTruthy();
  });
});

describe('sign in and security', () => {
  it('changes the password, and forgets what was typed', async () => {
    api.on('PUT /me/password', wrong('newPassword', 'too_short'));
    open('/account/security');
    await user.type(await screen.findByLabelText('Current password'), PASSWORD);
    await user.type(screen.getByLabelText('New password'), 'other synthetic words here');
    await press('Save password');
    await waitFor(() => {
      expect(screen.getByLabelText('New password').getAttribute('aria-invalid')).toBe('true');
    });
    api.on('PUT /me/password', { status: 204 });
    await press('Save password');
    expect(await screen.findByText(/^Password saved/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Current password').value).toBe('');
    expect(screen.getByLabelText<HTMLInputElement>('New password').value).toBe('');
  });

  it('offers to turn two-step on when it is off', async () => {
    open('/account/security');
    expect(await screen.findByText('Off')).toBeTruthy();
    expect(screen.queryByText('Backup codes')).toBeNull();
    expect(await button('Turn on')).toBeTruthy();
  });

  it('makes new backup codes after a fresh code, and shows them once', async () => {
    api.on('GET /me', { body: person(TWO_STEP) });
    needsFreshCode('POST /me/backup-codes', { body: { backupCodes: CODES } });
    open('/account/security');
    expect(await screen.findByText('3 of 8 left')).toBeTruthy();
    await press('Make new codes');
    await giveCode();
    expect(await screen.findByRole('heading', { name: 'Save your backup codes' })).toBeTruthy();
    expect(screen.getByText('synth-code0')).toBeTruthy();
    await user.click(screen.getByLabelText("I've saved them somewhere safe"));
    await press('Done');
    expect(await screen.findByText('Password')).toBeTruthy();
    expect(screen.queryByText('synth-code0')).toBeNull();
  });

  it('has no turn off for a role that needs two-step', async () => {
    api.on('GET /me', { body: person(TWO_STEP) });
    labs({ ...labA, roles: ['lab_admin'] });
    open('/account/security');
    expect(await screen.findByText(/need two-step sign in, so you can't turn it off/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  });

  it('turns off with the password, and explains a weak one', async () => {
    api.on('GET /me', { body: person(TWO_STEP, true) });
    api.on('POST /me/mfa/turn-off', wrong('currentPassword', 'too_short'));
    open('/account/security');
    await press('Turn off');
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Current password'), PASSWORD);
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByText(/^Your password is too weak on its own/)).toBeTruthy();
    api.on('POST /me/mfa/turn-off', () => {
      api.on('GET /me', { body: person() });
      return { status: 204 };
    });
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByText('Two-step sign in is off')).toBeTruthy();
    expect(await screen.findByText('Off')).toBeTruthy();
  });
});

describe('devices and sessions', () => {
  const session = (n: number, extra: object = {}) => ({
    id: `00000000-0000-4000-8000-0000000000d${String(n)}`,
    current: false,
    sharedComputer: false,
    userAgent: null,
    lastLab: null,
    createdAt: '2026-01-02T06:00:00.000Z',
    lastActiveAt: '2026-01-02T07:30:00.000Z',
    ...extra,
  });
  const mine = session(1, { current: true, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/1' });
  const other = session(2, { sharedComputer: true, lastLab: 'Test Lab B' });

  it('lists devices in words, and signs one out', async () => {
    api.answer(mySessions, { sessions: [mine, other] });
    api.on(`DELETE /me/sessions/${other.id}`, () => {
      api.answer(mySessions, { sessions: [mine] });
      return { status: 204 };
    });
    open('/account/sessions');
    expect(await screen.findByText('Chrome on Windows')).toBeTruthy();
    expect(screen.getByText('This device')).toBeTruthy();
    expect(screen.getByText('Shared computer')).toBeTruthy();
    // 07:30 UTC, in East Africa Time.
    expect(screen.getByText('2 Jan 2026, 10:30')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign out Chrome on Windows' })).toBeNull();
    await press('Sign out Unknown device');
    expect(await screen.findByText('Unknown device is signed out')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText('Shared computer')).toBeNull();
    });
    expect((await button('Sign out everywhere else')).disabled).toBe(true);
  });

  it.each([
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/1 Safari/1 Edg/1', 'Edge on Windows'],
    ['Mozilla/5.0 (Linux; Android 14) Chrome/1 Mobile Safari/1', 'Chrome on Android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17 like Mac OS X) Version/1 Safari/1', 'Safari on iPhone'],
    ['Mozilla/5.0 (X11; Linux x86_64) Firefox/1', 'Firefox on Linux'],
    ['<b>something</b>', 'Unknown device'],
    [null, 'Unknown device'],
  ])('names %s', (agent, words) => {
    expect(deviceName(agent)).toBe(words);
  });
});

describe('signatures', () => {
  const route = (method: string) => `${method} /labs/${LAB_B}/me/signature`;
  const saved = signature({
    signature: { image: PNG, uploadedAt: '2026-01-05T09:00:00.000Z' },
  });
  const picker = () => screen.findByLabelText<HTMLInputElement>('Signature picture for Test Lab B');
  const file = (type = 'image/png', size = 4) =>
    new File([new Uint8Array(size)], 'synthetic', { type });

  it('has a card only for labs with result work, and uploads after a fresh code', async () => {
    api.on('GET /me', { body: person(TWO_STEP) });
    needsFreshCode(route('PUT'), { body: saved });
    open('/account/signatures');
    const input = await picker();
    // A receptionist signs nothing.
    expect(screen.queryByRole('heading', { name: 'Test Lab A' })).toBeNull();
    expect(screen.getByText('Missing')).toBeTruthy();
    await user.upload(input, file());
    await giveCode();
    expect(await screen.findByText('In use')).toBeTruthy();
    expect(api.calls(route('PUT')).at(-1)?.body).toEqual({ image: 'AAAAAA==' });
    expect(screen.getByAltText('Your signature in Test Lab B').getAttribute('src')).toBe(PNG);
    expect(screen.getByText('Uploaded 5 Jan 2026')).toBeTruthy();
  });

  it('refuses a wrong type or a big file before sending it', async () => {
    open('/account/signatures');
    const input = await picker();
    for (const bad of [file('image/gif'), file('image/png', 1_048_577)]) {
      fireEvent.change(input, { target: { files: [bad] } });
      expect(await screen.findByText('Choose a PNG or JPG under 1 MB.')).toBeTruthy();
    }
    expect(api.calls(route('PUT'))).toHaveLength(0);
  });

  it('warns a person who approves, and asks before removing', async () => {
    labs({ ...labB, roles: ['pathologist'] });
    api.answer(getMySignature, saved, `/labs/${LAB_B}/me/signature`);
    api.on(route('DELETE'), () => {
      api.answer(getMySignature, signature(), `/labs/${LAB_B}/me/signature`);
      return { status: 204 };
    });
    open('/account/signatures');
    await press('Remove');
    const dialog = await screen.findByRole('alertdialog');
    expect(api.calls(route('DELETE'))).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(
      await screen.findByText("Until you add one, you can't approve results in Test Lab B."),
    ).toBeTruthy();
  });

  it('is read only in a suspended lab', async () => {
    labs({ ...labB, status: 'suspended' });
    open('/account/signatures');
    expect(await screen.findByText(/suspended and read only/)).toBeTruthy();
    expect(screen.queryByLabelText('Signature picture for Test Lab B')).toBeNull();
  });
});

describe('my labs', () => {
  const leave = `POST /labs/${LAB_B}/me/leave`;

  it('blocks the only Lab Admin and a suspended lab, and says why', async () => {
    labs({ ...labA, roles: ['lab_admin'], onlyLabAdmin: true }, { ...labB, status: 'suspended' });
    open('/account/labs');
    expect((await button('Leave Test Lab A')).disabled).toBe(true);
    expect((await button('Leave Test Lab B')).disabled).toBe(true);
    expect(screen.getByText(/^You're the only Lab Admin of Test Lab A/)).toBeTruthy();
  });

  it('shows extra permissions, who gave them and why, and how each ended (REQ-ACC-24)', async () => {
    const given = {
      endsOn: null,
      reason: '<b>why</b>',
      grantedAt: '2026-12-01T09:00:00.000Z',
      grantedBy: 'Test User 1',
      endedAt: null,
    };
    const gone = '2026-12-20T09:00:00.000Z';
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    api.answer(
      myAddons,
      {
        data: [
          { ...given, id: id(1), permission: 'catalog.manage', state: 'active' },
          { ...given, id: id(2), permission: 'billing.payments.record', state: 'active', endsOn: '2030-01-31' }, // prettier-ignore
          { ...given, id: id(3), permission: 'bookings.manage', state: 'taken_away', endedAt: gone }, // prettier-ignore
        ],
      },
      `/labs/${LAB_A}/me/addons`,
    );
    open('/account/labs');
    expect(await screen.findByText(/Record payments until 31 Jan 2030/)).toBeTruthy();
    expect(screen.getByText(/Manage bookings, taken away 20 Dec 2026/)).toBeTruthy();
    expect(screen.getAllByText('Given 1 Dec 2026 by Test User 1: <b>why</b>')).toHaveLength(3);
    expect(screen.getAllByRole('heading', { name: 'Extra permissions' })).toHaveLength(1);
  });

  it('leaves after a yes, and a second yes for the last approver', async () => {
    api.on(leave, (sent) => {
      if (!(sent.body as { confirmLastApprover?: true }).confirmLastApprover) {
        return problem('LAST_APPROVER');
      }
      labs(labA);
      return { status: 204 };
    });
    const router = open('/account/labs');
    await press('Leave Test Lab B');
    const dialog = await screen.findByRole('dialog');
    const yes = () => within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Leave lab' });
    await user.click(yes());
    await within(dialog).findByText(/^You're the last person who can approve results/);
    expect(yes().disabled).toBe(true);
    await user.click(within(dialog).getByLabelText('I understand. Leave anyway.'));
    await user.click(yes());
    expect(await screen.findByText('You left Test Lab B')).toBeTruthy();
    await waitFor(() => {
      expect(router.state.location.pathname).not.toBe('/account/labs');
    });
  });

  it('asks a Lab Admin for a fresh code first (SEC-C-68)', async () => {
    api.on('GET /me', { body: person(TWO_STEP) });
    needsFreshCode(leave, () => {
      labs(labA);
      return { status: 204 };
    });
    open('/account/labs');
    await press('Leave Test Lab B');
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Leave lab' }),
    );
    expect(await screen.findByText(/^Leaving a lab you run needs a fresh code/)).toBeTruthy();
    await giveCode();
    expect(await screen.findByText('You left Test Lab B')).toBeTruthy();
  });

  it.each<ErrorCode>(['LAST_LAB_ADMIN', 'RATE_LIMITED'])('shows %s in the dialog', async (code) => {
    api.on(leave, problem(code));
    open('/account/labs');
    await press('Leave Test Lab B');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Leave lab' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
  });
});
