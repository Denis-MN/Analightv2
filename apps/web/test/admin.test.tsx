// @vitest-environment jsdom
// Staff (W-19), Lab settings (W-20, W-25) and "Confirm it's you" (S-07), end to
// end against a fake API. REQ-ACC-02, 06, 08 to 11, 16, SET-01, SET-06.
import {
  getLabSettings,
  getBrandingSettings,
  getNumberingSettings,
  getPaymentSettings,
  getRoleSettings,
  getSecuritySettings,
  grantableRoles,
  labContext,
  listInvitations,
  listMembers,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type LocalRoleNames,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked, signInNotice } from '../src/shared/lib/session.js';
import { stepUpRequest } from '../src/shared/lib/step-up.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, LAB_B, labA, labB, meAs, problem, withLabs } from './fake-api.js';

type Member = AnswerOf<typeof listMembers>['data'][number];
type Invitation = AnswerOf<typeof listInvitations>['data'][number];
type Settings = AnswerOf<typeof getLabSettings>;

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LAB = `/labs/${LAB_A}`;
const HOUR = 3_600_000;

const person = (n: number, over: Partial<Member> = {}): Member => ({
  id: id(n),
  fullName: `Test User ${String(n)}`,
  email: `user${String(n)}@example.test`,
  mfaEnabled: false,
  status: 'active',
  roles: ['lab_technician'],
  addons: [],
  displayName: null,
  title: null,
  registrationNumber: null,
  joinedAt: '2026-12-01T08:00:00.000Z',
  version: 1,
  isYou: false,
  ...over,
});
const admin = person(1, { roles: ['lab_admin'], isYou: true, mfaEnabled: true });
const invited = (n: number, over: Partial<Invitation> = {}): Invitation => ({
  id: id(n),
  email: `invited${String(n)}@example.test`,
  roles: ['receptionist'],
  status: 'pending',
  invitedAt: '2026-12-24T08:00:00.000Z',
  expiresAt: new Date(Date.now() + 61.5 * HOUR).toISOString(),
  ...over,
});
const settings: Settings = {
  id: LAB_A,
  slug: labA.slug,
  name: labA.name,
  status: 'active',
  licenceNumber: 'TST-0001',
  licenceReviewRequired: false,
  phone: '+254 700 000 000',
  email: 'lab@example.test',
  address: 'Test Street 1',
  city: 'Test City',
  poBox: null,
  countryCode: 'KE',
  currency: 'KES',
  timezone: 'Africa/Nairobi',
  version: 3,
};

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;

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
function inLabAs(
  roles: RoleKey[],
  status: 'active' | 'suspended' = 'active',
  roleNames: LocalRoleNames = USUAL_NAMES,
  managerOn = true,
): void {
  withLabs(api, labA, labB);
  const permissions = permissionsOf(roles);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status },
      membershipId: admin.id,
      roles,
      roleNames,
      permissions: [...permissions],
      grantableRoles: grantableRoles(permissions).filter((r) => managerOn || r !== 'lab_manager'),
      idleMinutes: 15,
      approvalsOff: false,
      lostDoctor: null,
    },
    `${LAB}/context`,
  );
}
function staff(members: Member[], invitations: Invitation[] = []): void {
  api.answer(listMembers, { data: members }, `${LAB}/members`);
  api.answer(listInvitations, { data: invitations }, `${LAB}/invitations`);
}
const meWithCodes = () => {
  const me = meAs();
  return { ...me, user: { ...me.user, mfaEnabled: true } };
};
const click = (name: string | RegExp, role = 'button') =>
  user.click(screen.getByRole(role, { name }));
/** The API wants a code until step-up has worked, then answers. */
function needsCode(route: string, answer: Parameters<FakeApi['on']>[1]): void {
  api.on(route, problem('MFA_REQUIRED'));
  api.on('POST /auth/step-up', () => {
    api.on(route, answer);
    return { body: { codesLeft: 8 } };
  });
}
async function typeCode(): Promise<void> {
  const dialog = await screen.findByRole('dialog', { name: "Confirm it's you" });
  await user.type(within(dialog).getByLabelText('Code'), '123456');
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

beforeAll(async () => {
  await Promise.all([
    import('../src/features/staff/staff-page.js'),
    import('../src/features/settings/settings-page.js'),
  ]);
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  signInNotice.set(null);
  stepUpRequest.set(null);
  user = userEvent.setup();
  api = new FakeApi().on('GET /me', { body: meWithCodes() });
});
afterEach(() => {
  cleanup();
  clearToast();
  vi.unstubAllGlobals();
});

describe('staff (W-19)', () => {
  const openStaff = async () => {
    const router = open('/l/test-lab-a/staff');
    await screen.findByRole('heading', { name: 'Members' });
    return router;
  };

  it('lists members and invitations', async () => {
    inLabAs(['lab_admin']);
    staff(
      [admin, person(2, { status: 'suspended', roles: ['pathologist'] })],
      [
        invited(11),
        invited(12, { status: 'expired', expiresAt: '2026-12-02T08:00:00.000Z' }),
        invited(13, { status: 'accepted' }),
      ],
    );
    await openStaff();
    expect(screen.getByText('2 members · 1 invitation')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Staff' }).getAttribute('aria-current')).toBe('page');
    expect(
      screen.getByRole('row', { name: /Test User 1 ?\(you\).*Lab Admin.*Active/ }),
    ).toBeTruthy();
    expect(screen.getByRole('row', { name: /Test User 2.*Doctor.*Suspended/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /invited11.*Pending.*Expires in 61 h/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /invited12.*Expired 2 Dec/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /invite to invited13/ })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Revoke the invite to invited12@example.test' }),
    ).toBeNull();
  });

  it('never shows one lab in another after a switch (REQ-TEN-02)', async () => {
    inLabAs(['lab_admin']);
    staff([admin, person(2)]);
    const router = await openStaff();
    expect(screen.getByText('Test User 2')).toBeTruthy();
    const permissions = permissionsOf(['lab_admin']);
    api.answer(
      labContext,
      {
        lab: { id: LAB_B, slug: labB.slug, name: labB.name, status: 'active' },
        membershipId: id(90),
        roles: ['lab_admin'],
        roleNames: USUAL_NAMES,
        permissions: [...permissions],
        grantableRoles: grantableRoles(permissions),
        idleMinutes: 15,
        approvalsOff: false,
        lostDoctor: null,
      },
      `/labs/${LAB_B}/context`,
    );
    // Lab B's lists don't load, so anything on the page would be lab A's.
    api.on(`GET /labs/${LAB_B}/members`, problem('INTERNAL_ERROR'));
    api.on(`GET /labs/${LAB_B}/invitations`, problem('INTERNAL_ERROR'));
    await act(() => router.navigate({ to: '/l/$labSlug/staff', params: { labSlug: labB.slug } }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByText('Test User 2')).toBeNull();
  });

  it('shows an Auditor everything and no way to change it', async () => {
    inLabAs(['auditor']);
    staff([admin], [invited(11)]);
    await openStaff();
    expect(screen.queryByRole('button', { name: /Invite|Manage|Resend|Revoke/ })).toBeNull();
  });

  it('is view only on a phone (D-36) and in a suspended lab', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    inLabAs(['lab_admin']);
    staff([admin], [invited(11)]);
    await openStaff();
    expect(screen.queryByRole('button', { name: /Invite|Manage|Resend|Revoke/ })).toBeNull();
    cleanup();
    vi.unstubAllGlobals();
    vi.stubGlobal('scrollTo', vi.fn());
    api = new FakeApi().on('GET /me', { body: meWithCodes() });
    inLabAs(['lab_admin'], 'suspended');
    staff([admin], [invited(11)]);
    await openStaff();
    expect(screen.queryByRole('button', { name: /Invite|Manage|Resend|Revoke/ })).toBeNull();
  });

  it('is closed to people without the permission', async () => {
    inLabAs(['receptionist']);
    open('/l/test-lab-a/staff');
    expect(await screen.findByText(/You don't have access to this page/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Staff' })).toBeNull();
    expect(api.calls(`GET ${LAB}/members`)).toHaveLength(0);
  });

  it('invites people after a fresh code, with nothing typed twice', async () => {
    inLabAs(['lab_admin']);
    staff([admin]);
    await openStaff();
    expect(screen.getByText('No one else here yet. Invite your team.')).toBeTruthy();
    await click('Invite');
    await click('Send 1 invite');
    expect(screen.getByText('Enter an email address.')).toBeTruthy();
    expect(screen.getByText('Add at least one role.')).toBeTruthy();

    await user.type(screen.getByLabelText('Email'), 'new1@example.test');
    await click('Add role');
    await click('Receptionist', 'menuitem');
    await click('+ Add another person');
    await user.type(screen.getByLabelText('Email 2'), 'new1@example.test');
    for (const second of screen.getAllByRole('button', { name: 'Add role' }).slice(1)) {
      await user.click(second);
    }
    await click('Lab Admin', 'menuitem');
    await click('Send 2 invites');
    expect(screen.getByText('This address is already here.')).toBeTruthy();
    await user.clear(screen.getByLabelText('Email 2'));
    await user.type(screen.getByLabelText('Email 2'), 'new2@example.test');

    const route = `POST ${LAB}/invitations`;
    needsCode(route, { status: 201, body: { data: [invited(11), invited(12)] } });
    await click('Send 2 invites');
    expect(
      await screen.findByText(/^Giving someone the Lab Admin role needs a fresh/),
    ).toBeTruthy();
    await typeCode();
    expect(await screen.findByText('2 invites sent')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    const sent = api.calls(route);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toEqual({
      invitations: [
        { email: 'new1@example.test', roles: ['receptionist'] },
        { email: 'new2@example.test', roles: ['lab_admin'] },
      ],
    });
    // One key for one set of invites, so a retry can't send them twice.
    expect(sent[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]?.headers['idempotency-key']).toBe(sent[0]?.headers['idempotency-key']);
  });

  it('puts an address the API refuses next to its field, and says when the limit is reached', async () => {
    inLabAs(['lab_admin']);
    staff([admin]);
    await openStaff();
    await click('Invite people');
    await user.type(screen.getByLabelText('Email'), 'nope');
    await click('Add role');
    // Only roles the API says this person may give.
    expect(screen.getAllByRole('menuitem')).toHaveLength(7);
    await click('Auditor', 'menuitem');
    const route = `POST ${LAB}/invitations`;
    api.on(
      route,
      problem('VALIDATION_FAILED', {
        errors: [{ pointer: '/body/invitations/0/email', code: 'invalid', message: 'x' }],
      }),
    );
    await click('Send 1 invite');
    expect(await screen.findByText('Enter a full email address.')).toBeTruthy();
    api.on(route, problem('INVITE_LIMIT_REACHED'));
    await click('Send 1 invite');
    expect(await screen.findByText(/^You've sent the most invites allowed today/)).toBeTruthy();
  });

  it('resends with a code and revokes without one', async () => {
    inLabAs(['lab_admin']);
    staff([admin], [invited(11)]);
    await openStaff();
    needsCode(`POST ${LAB}/invitations/${id(11)}/resend`, { status: 201, body: invited(12) });
    await click(/^Resend/);
    await typeCode();
    expect(await screen.findByText(/^New invite sent/)).toBeTruthy();
    api.on(`POST ${LAB}/invitations/${id(11)}/revoke`, {
      body: invited(11, { status: 'revoked' }),
    });
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Revoke/ }).disabled).toBe(
        false,
      );
    });
    staff([admin], [invited(11, { status: 'revoked' })]);
    await click(/^Revoke/);
    expect(await screen.findByText(/^Invite cancelled/)).toBeTruthy();
    expect(await screen.findByRole('row', { name: /invited11.*Revoked/ })).toBeTruthy();
  });

  it('never lets an admin edit name, email or two-step sign in, and saves report details', async () => {
    inLabAs(['lab_admin']);
    staff([admin, person(2, { version: 4 })]);
    await openStaff();
    await click('Manage Test User 2');
    for (const label of ['Name', 'Email', 'Two-step sign in']) {
      expect(screen.getByLabelText<HTMLInputElement>(label).disabled).toBe(true);
    }
    const route = `PATCH ${LAB}/members/${id(2)}`;
    api.on(route, problem('VERSION_CONFLICT'));
    await user.type(screen.getByLabelText('Title'), 'Test Title');
    await click('Save details');
    expect(await screen.findByText(/^Someone else changed this/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Test Title');
    staff([admin, person(2, { version: 5, title: 'Newer' })]);
    await click('Load the latest');
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Newer');
    });
    api.on(route, { body: person(2, { version: 6 }) });
    await user.clear(screen.getByLabelText('Title'));
    await click('Save details');
    expect(await screen.findByText('Report details saved for Test User 2')).toBeTruthy();
    expect(api.calls(route)[1]?.body).toEqual({
      version: 5,
      displayName: null,
      title: null,
      registrationNumber: null,
    });
  });

  it('changes roles with a code, and asks before the last approver goes', async () => {
    inLabAs(['lab_admin']);
    staff([admin, person(2, { roles: ['pathologist'] })]);
    await openStaff();
    await click('Manage Test User 2');
    await click('Change roles');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save roles' }).disabled).toBe(
      true,
    );
    await click('Doctor', 'checkbox');
    expect(screen.getByText('Tick at least one role.')).toBeTruthy();
    await click('Lab Technician', 'checkbox');
    const route = `PUT ${LAB}/members/${id(2)}/roles`;
    needsCode(route, (sent) =>
      (sent.body as { confirmLastApprover?: boolean }).confirmLastApprover
        ? { body: person(2) }
        : problem('LAST_APPROVER'),
    );
    await click('Save roles');
    await typeCode();
    const ask = await screen.findByRole('alertdialog', { name: 'No one left to approve results' });
    expect(ask.textContent).toMatch(/Reports can't be released without a Doctor/);
    await click('Continue anyway');
    expect(await screen.findByText('Roles saved for Test User 2')).toBeTruthy();
    expect(api.calls(route).at(-1)?.body).toEqual({
      roles: ['lab_technician'],
      confirmLastApprover: true,
    });
  });

  it('explains roles that can’t go together, and offers the way out (D-85)', async () => {
    inLabAs(['lab_admin']);
    staff([admin, person(2, { roles: ['lab_technician'] })]);
    await openStaff();
    await click('Manage Test User 2');
    await click('Change roles');
    await click('Finance Officer', 'checkbox');
    const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save roles' });
    expect(screen.getByRole('alert').textContent).toMatch(
      /^Lab Technician and Finance Officer can't go together\./,
    );
    expect(save().disabled).toBe(true);
    // A Lab Admin may hold both.
    await click('Lab Admin', 'checkbox');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(save().disabled).toBe(false);
    await click('Lab Admin', 'checkbox');
    await click('Use Technician plus Receptionist');
    expect(screen.queryByRole('alert')).toBeNull();
    const route = `PUT ${LAB}/members/${id(2)}/roles`;
    api.on(route, { body: person(2) });
    await click('Save roles');
    await screen.findByText('Roles saved for Test User 2');
    expect(api.calls(route).at(-1)?.body).toEqual({ roles: ['lab_technician', 'receptionist'] });
  });

  it('does not send an invite with roles that can’t go together (D-85)', async () => {
    inLabAs(['lab_admin']);
    staff([admin]);
    await openStaff();
    await click('Invite people');
    await user.type(screen.getByLabelText('Email'), 'one@example.test');
    for (const role of ['Doctor', 'Finance Officer']) {
      await click('Add role');
      await user.click(await screen.findByRole('menuitem', { name: role }));
    }
    expect(screen.getByText(/^Doctor and Finance Officer can't go together\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /plus Receptionist/ })).toBeNull();
    await click('Send 1 invite');
    expect(api.calls(`POST ${LAB}/invitations`)).toHaveLength(0);
  });

  it('asks for a code before a Lab Admin loses access (SEC-C-66)', async () => {
    inLabAs(['lab_admin']);
    staff([admin, person(2, { roles: ['lab_admin'] })]);
    await openStaff();
    await click('Manage Test User 2');
    for (const [button, yes, path, answer] of [
      ['Suspend', 'Suspend', 'suspend', { body: person(2, { roles: ['lab_admin'] }) }],
      ['Remove from lab', 'Remove', 'remove', { status: 204 }],
    ] as const) {
      const route = `POST ${LAB}/members/${id(2)}/${path}`;
      needsCode(route, answer);
      await click(button);
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: yes }));
      expect(await screen.findByText(/^Taking access away from a Lab Admin/)).toBeTruthy();
      await typeCode();
      await vi.waitFor(() => {
        expect(api.calls(route)).toHaveLength(2);
      });
      await vi.waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });
    }
  });

  it('suspends and removes only after a yes', async () => {
    inLabAs(['lab_admin']);
    staff([admin, person(2)]);
    await openStaff();
    await click('Manage Test User 2');
    const suspend = `POST ${LAB}/members/${id(2)}/suspend`;
    api.on(suspend, { body: person(2, { status: 'suspended' }) });
    await click('Suspend');
    await click('Cancel');
    expect(api.calls(suspend)).toHaveLength(0);
    await click('Suspend');
    staff([admin, person(2, { status: 'suspended' })]);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Suspend' }),
    );
    expect(await screen.findByRole('button', { name: 'Reactivate' })).toBeTruthy();
    api.on(`POST ${LAB}/members/${id(2)}/remove`, { status: 204 });
    await click('Remove from lab');
    staff([admin]);
    await click('Remove');
    expect(await screen.findByText('Test User 2 is no longer in this lab')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('protects the last Lab Admin, and your own access', async () => {
    inLabAs(['lab_admin']);
    staff([
      person(2, { roles: ['lab_admin'] }),
      { ...admin, roles: ['lab_admin'], status: 'suspended' },
    ]);
    await openStaff();
    await click('Manage Test User 2');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Suspend' }).disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Remove from lab' }).disabled,
    ).toBe(true);
    expect(screen.getByText('Add another Lab Admin first. A lab always needs one.')).toBeTruthy();
    await click('Close');
    await click('Manage Test User 1');
    expect(screen.queryByRole('button', { name: /Change roles|Suspend|Remove/ })).toBeNull();
  });
});

describe("confirm it's you (S-07, REQ-ACC-16)", () => {
  const askForCode = async () => {
    inLabAs(['lab_admin']);
    staff([admin], [invited(11)]);
    const router = open('/l/test-lab-a/staff');
    await screen.findByRole('heading', { name: 'Invitations' });
    needsCode(`POST ${LAB}/invitations/${id(11)}/resend`, { status: 201, body: invited(12) });
    await click(/^Resend/);
    await screen.findByRole('dialog');
    return router;
  };
  const resends = () => api.calls(`POST ${LAB}/invitations/${id(11)}/resend`).length;

  it('changes nothing when cancelled', async () => {
    await askForCode();
    await click('Cancel');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(resends()).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes a backup code, and says when a code is wrong', async () => {
    await askForCode();
    const works = { body: { codesLeft: 7 } };
    api.on('POST /auth/step-up', problem('MFA_CODE_INVALID'));
    await typeCode();
    expect(await screen.findByText(/^That code didn't work/)).toBeTruthy();
    expect(resends()).toBe(1);
    api.on('POST /auth/step-up', () => {
      api.on(`POST ${LAB}/invitations/${id(11)}/resend`, { status: 201, body: invited(12) });
      return works;
    });
    await click('Use a backup code');
    await user.type(screen.getByLabelText('Backup code'), 'synthetic-code');
    await click('Confirm');
    expect(await screen.findByText(/^New invite sent/)).toBeTruthy();
    expect(api.calls('POST /auth/step-up')[1]?.body).toEqual({ backupCode: 'synthetic-code' });
    expect(resends()).toBe(2);
  });

  it('goes to sign in when too many wrong codes ended the session', async () => {
    const router = await askForCode();
    api.on('POST /auth/step-up', () => {
      api.on('GET /me', problem('UNAUTHENTICATED'));
      return problem('MFA_CODE_INVALID');
    });
    await typeCode();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
    expect(stepUpRequest.get()).toBeNull();
  });

  it('sends someone without two-step sign in to turn it on', async () => {
    api.on('GET /me', { body: meAs() });
    const router = await askForCode();
    api.on('POST /auth/mfa/enroll', problem('RATE_LIMITED'));
    await click('Turn it on');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/account/security/mfa');
    });
  });
});

describe('lab settings (W-20, W-25)', () => {
  const route = `PATCH ${LAB}/settings`;
  const openSettings = async (page = '', values = settings) => {
    api.answer(getLabSettings, values, `${LAB}/settings`);
    const router = open(`/l/test-lab-a/settings${page}`);
    await screen.findByRole('heading', { name: page === '/region' ? 'Region' : 'Profile' });
    return router;
  };
  const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;

  it('opens on Profile and saves only what changed', async () => {
    inLabAs(['lab_admin']);
    const router = await openSettings();
    expect(router.state.location.pathname).toBe('/l/test-lab-a/settings/profile');
    expect(screen.getByText('Verified')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await user.clear(screen.getByLabelText('City'));
    await click('Save');
    expect(
      screen.getByText("This field can't be emptied once set. Change it instead."),
    ).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
    await user.type(screen.getByLabelText('City'), 'New City');
    await user.clear(screen.getByLabelText('Licence number'));
    await user.type(screen.getByLabelText('Licence number'), 'TST-0002');
    const after = {
      ...settings,
      city: 'New City',
      licenceNumber: 'TST-0002',
      licenceReviewRequired: true,
      version: 4,
    };
    api.on(route, () => {
      api.answer(getLabSettings, after, `${LAB}/settings`);
      return { body: after };
    });
    await click('Save');
    expect(await screen.findByText('Settings saved')).toBeTruthy();
    expect(screen.getByText('In review')).toBeTruthy();
    expect(api.calls(route)[0]?.body).toEqual({
      version: 3,
      city: 'New City',
      licenceNumber: 'TST-0002',
    });
  });

  it('puts what the API refuses next to its field, and keeps typed values after a conflict', async () => {
    inLabAs(['lab_admin']);
    await openSettings();
    await user.type(screen.getByLabelText('Phone'), 'x');
    api.on(
      route,
      problem('VALIDATION_FAILED', {
        errors: [{ pointer: '/body/phone', code: 'invalid', message: 'x' }],
      }),
    );
    await click('Save');
    expect(await screen.findByText(/^Enter a phone number/)).toBeTruthy();
    api.on(route, problem('VERSION_CONFLICT'));
    await click('Save');
    expect(await screen.findByText(/^Someone else changed this/)).toBeTruthy();
    expect(value('Phone')).toBe('+254 700 000 000x');
    api.answer(getLabSettings, { ...settings, phone: '0700', version: 9 }, `${LAB}/settings`);
    await click('Load the latest');
    await waitFor(() => {
      expect(value('Phone')).toBe('0700');
    });
  });

  it('saves one field of a lab that has not filled in the rest yet', async () => {
    inLabAs(['lab_admin']);
    const empty = { licenceNumber: null, phone: null, email: null, address: null, city: null };
    await openSettings('', { ...settings, ...empty });
    await user.type(screen.getByLabelText('City'), 'New City');
    api.on(route, { body: { ...settings, ...empty, city: 'New City', version: 4 } });
    await click('Save');
    expect(await screen.findByText('Settings saved')).toBeTruthy();
    expect(api.calls(route)[0]?.body).toEqual({ version: 3, city: 'New City' });
  });

  it('asks before unsaved changes are lost', async () => {
    inLabAs(['lab_admin']);
    const router = await openSettings();
    await user.type(screen.getByLabelText('P.O. Box'), '1');
    await click('Dashboard', 'link');
    expect(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).toBeTruthy();
    await click('Stay on this page');
    expect(value('P.O. Box')).toBe('1');
    // The lab stays open too when someone stops the way to the list of labs.
    await click(/Switch lab/);
    await click('All my labs', 'menuitem');
    await user.click(await screen.findByRole('button', { name: 'Stay on this page' }));
    expect(value('P.O. Box')).toBe('1');
    await click('Region', 'link');
    await user.click(await screen.findByRole('button', { name: 'Leave' }));
    expect(await screen.findByRole('heading', { name: 'Region' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/l/test-lab-a/settings/region');
  });

  it('changes the region and previews it', async () => {
    inLabAs(['lab_admin']);
    await openSettings('/region');
    expect(screen.getByText(/^Collected .* · Total KES 3,450\.00$/)).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Currency'), 'UGX');
    expect(screen.getByText(/Total UGX 3,450\.00$/)).toBeTruthy();
    api.on(route, { body: { ...settings, currency: 'UGX', version: 4 } });
    await click('Save');
    expect(await screen.findByText('Settings saved')).toBeTruthy();
    expect(api.calls(route)[0]?.body).toEqual({ version: 3, currency: 'UGX' });
  });

  it('keeps a value that is not on our list', async () => {
    inLabAs(['lab_admin']);
    await openSettings('/region', { ...settings, timezone: 'Europe/London', countryCode: 'GB' });
    expect(value('Time zone')).toBe('Europe/London');
    expect(value('Country')).toBe('GB');
  });

  it('is read only for an Auditor and closed to others', async () => {
    inLabAs(['auditor']);
    await openSettings();
    expect(screen.getByLabelText<HTMLInputElement>('Lab name').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    cleanup();
    inLabAs(['lab_technician']);
    open('/l/test-lab-a/settings');
    expect(await screen.findByText(/You don't have access to this page/)).toBeTruthy();
  });

  it('keeps typed work when a shared computer locks (SEC-C-42)', async () => {
    const shared = meAs('active', true);
    api.on('GET /me', { body: shared });
    inLabAs(['lab_admin']);
    await openSettings();
    await user.type(screen.getByLabelText('P.O. Box'), '42');
    api.on('POST /auth/lock', { status: 204 }).on('POST /auth/unlock', { status: 204 });
    await click('Lock screen');
    await screen.findByRole('dialog', { name: 'Locked' });
    await act(() => new Promise((done) => setTimeout(done, 20)));
    await user.type(screen.getByLabelText('Password'), 'not a real one');
    await click(/^Continue/);
    expect(await screen.findByRole('heading', { name: 'Profile' })).toBeTruthy();
    expect(value('P.O. Box')).toBe('42');
    await waitFor(() => {
      expect(api.calls(`GET ${LAB}/settings`)).toHaveLength(2);
    });
    expect(value('P.O. Box')).toBe('42');
  });
});

describe('payments (W-22, REQ-SET-03, SEC-B-27)', () => {
  const url = `${LAB}/settings/payments`;
  const route = `PUT ${url}`;
  type Payments = AnswerOf<typeof getPaymentSettings>;
  const none: Payments = {
    mpesa: { kind: 'none' },
    bank: null,
    version: 0,
    changedAt: null,
    changedBy: null,
  };
  const openPayments = async (values = none) => {
    api.answer(getPaymentSettings, values, url);
    open('/l/test-lab-a/settings/payments');
    await screen.findByRole('heading', { name: 'M-Pesa' });
  };

  it('sets a Paybill with a fixed account, asks for a code, and shows the invoice line', async () => {
    inLabAs(['lab_admin']);
    await openPayments();
    expect(screen.getByText(/^No payment details yet/)).toBeTruthy();
    expect(screen.getByText(/every Lab Admin gets an email/)).toBeTruthy();
    await click('Paybill', 'radio');
    await user.type(screen.getByLabelText('Paybill number'), '12');
    await user.selectOptions(screen.getByLabelText('Account number on invoices'), 'fixed');
    await click('Save');
    expect(screen.getByText('Enter the Paybill number, 5 to 8 digits.')).toBeTruthy();
    expect(screen.getByText(/^Enter the account number\./)).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
    await user.clear(screen.getByLabelText('Paybill number'));
    await user.type(screen.getByLabelText('Paybill number'), '000000');
    await user.type(screen.getByLabelText('Account number'), 'TEST 1');
    expect(screen.getByText('M-Pesa Paybill 000000. Account number: TEST 1.')).toBeTruthy();
    const mpesa = {
      kind: 'paybill' as const,
      number: '000000',
      reference: { kind: 'fixed' as const, account: 'TEST 1' },
    };
    needsCode(route, {
      body: {
        mpesa,
        bank: null,
        version: 1,
        changedAt: '2026-12-26T09:00:00.000Z',
        changedBy: 'Test User 1',
      },
    });
    await click('Save');
    await typeCode();
    expect(await screen.findByText('Settings saved')).toBeTruthy();
    expect(screen.getByText('Last changed 26 Dec 2026 by Test User 1')).toBeTruthy();
    expect(api.calls(route).at(-1)?.body).toEqual({ version: 0, mpesa, bank: null });
  });

  it('wants all the bank details or none, and marks what the API refuses', async () => {
    inLabAs(['lab_admin']);
    await openPayments({ ...none, mpesa: { kind: 'till', number: '00000' }, version: 2 });
    await user.type(screen.getByLabelText('Bank'), 'Test Bank');
    await click('Save');
    expect(screen.getAllByText('Fill in this field, or empty all the bank fields.')).toHaveLength(
      2,
    );
    await user.type(screen.getByLabelText('Account name'), 'Test Lab A');
    await user.type(screen.getByLabelText('Bank account number'), '000-000');
    api.on(
      route,
      problem('VALIDATION_FAILED', {
        errors: [{ pointer: '/body/bank/accountName', code: 'invalid', message: 'x' }],
      }),
    );
    await click('Save');
    expect(await screen.findByText('Check this field.')).toBeTruthy();
    expect(screen.getByLabelText('Account name').getAttribute('aria-invalid')).toBe('true');
    expect(api.calls(route)[0]?.body).toEqual({
      version: 2,
      mpesa: { kind: 'till', number: '00000' },
      bank: {
        name: 'Test Bank',
        branch: null,
        accountName: 'Test Lab A',
        accountNumber: '000-000',
      },
    });
  });

  it('is read only for an Auditor', async () => {
    inLabAs(['auditor']);
    await openPayments({ ...none, mpesa: { kind: 'till', number: '00000' }, version: 1 });
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Till number' }).disabled).toBe(
      true,
    );
    expect(screen.getByLabelText('Paybill').closest('fieldset')?.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('branding (W-21, REQ-SET-02)', () => {
  const url = `${LAB}/settings/branding`;
  const route = `PUT ${url}`;
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const fresh: AnswerOf<typeof getBrandingSettings> = {
    logo: null,
    reportHeader: null,
    reportFooter: 'Synthetic footer',
    invoiceFooter: null,
    letterhead: { name: 'Test Lab A', address: 'Test Street 1', contact: 'lab@example.test' },
    version: 1,
    changedAt: null,
    changedBy: null,
  };
  const openBranding = async (values = fresh) => {
    api.answer(getBrandingSettings, values, url);
    open('/l/test-lab-a/settings/branding');
    await screen.findByRole('heading', { name: 'Logo' });
  };
  const file = (type = 'image/png', size = 4) =>
    new File([new Uint8Array(size)], 'synthetic', { type });
  const report = () => within(screen.getByRole('figure', { name: 'Report' }));

  it('shows what is typed and chosen on paper at once, and saves it with a code', async () => {
    inLabAs(['lab_admin']);
    await openBranding();
    expect(report().getByText('Test Lab A')).toBeTruthy();
    expect(report().getByText('Synthetic footer')).toBeTruthy();
    await user.type(screen.getByLabelText('Report header'), 'One{Enter}<b>Two</b>');
    await user.type(screen.getByLabelText('Invoice footer'), 'Synthetic thanks');
    // Plain text: the tags are shown, not used (REQ-LAB-12).
    expect(
      report()
        .getByText(/<b>Two<\/b>/)
        .querySelector('b'),
    ).toBeNull();
    const invoice = within(screen.getByRole('figure', { name: 'Bottom of an invoice' }));
    expect(invoice.getByText('Synthetic thanks')).toBeTruthy();
    await user.upload(screen.getByLabelText('Logo file'), file());
    const image = await report().findByAltText('Logo of Test Lab A');
    expect(image.getAttribute('src')).toBe('data:image/png;base64,AAAAAA==');
    needsCode(route, {
      body: { ...fresh, logo: PNG, reportHeader: 'One\n<b>Two</b>', version: 2 },
    });
    await click('Save');
    await typeCode();
    expect(await screen.findByText('Settings saved')).toBeTruthy();
    expect(api.calls(route).at(-1)?.body).toEqual({
      version: 1,
      logo: 'AAAAAA==',
      reportHeader: 'One\n<b>Two</b>',
      reportFooter: 'Synthetic footer',
      invoiceFooter: 'Synthetic thanks',
    });
    expect(report().getByAltText('Logo of Test Lab A').getAttribute('src')).toBe(PNG);
  });

  it('leaves the logo out when it did not change, and can remove it', async () => {
    inLabAs(['lab_admin']);
    await openBranding({ ...fresh, logo: PNG });
    api.on(route, { body: { ...fresh, logo: PNG, reportFooter: null, version: 2 } });
    await user.clear(screen.getByLabelText('Report footer'));
    await click('Save');
    await screen.findByText('Settings saved');
    expect(api.calls(route).at(-1)?.body).toEqual({
      version: 1,
      reportHeader: null,
      reportFooter: null,
      invoiceFooter: null,
    });
    await click('Remove');
    expect(screen.getByText(/^No logo yet/)).toBeTruthy();
    await click('Save');
    await vi.waitFor(() => {
      expect(api.calls(route).at(-1)?.body).toMatchObject({ version: 2, logo: null });
    });
  });

  it('refuses a wrong file or too many lines here, and says what the API found', async () => {
    inLabAs(['lab_admin']);
    await openBranding();
    const input = screen.getByLabelText<HTMLInputElement>('Logo file');
    // Dropped files skip the picker's own filter, so this one does too.
    const anyFile = userEvent.setup({ applyAccept: false });
    for (const wrong of [file('image/gif'), file('image/png', 1_048_577)]) {
      await anyFile.upload(input, wrong);
      expect(await screen.findByText('Choose a PNG or JPG under 1 MB.')).toBeTruthy();
    }
    await user.type(screen.getByLabelText('Report header'), 'a{Enter}b{Enter}c');
    await click('Save');
    expect(screen.getByText('Use 2 lines at most.')).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
    await user.clear(screen.getByLabelText('Report header'));
    await user.upload(input, file());
    await report().findByAltText('Logo of Test Lab A');
    api.on(
      route,
      problem('VALIDATION_FAILED', {
        errors: [{ pointer: '/body/logo', code: 'too_small', message: 'Synthetic: too small.' }],
      }),
    );
    await click('Save');
    expect(await screen.findByText('Synthetic: too small.')).toBeTruthy();
  });

  it('is read only for an Auditor', async () => {
    inLabAs(['auditor']);
    await openBranding({ ...fresh, logo: PNG });
    expect(screen.getByLabelText<HTMLInputElement>('Report header').disabled).toBe(true);
    for (const name of ['Save', 'Remove', 'Replace logo']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

describe('numbering (W-23, REQ-SET-04)', () => {
  const url = `${LAB}/settings/numbering`;
  const route = `PUT ${url}`;
  const fresh: AnswerOf<typeof getNumberingSettings> = {
    patientPrefix: null,
    locked: false,
    next: {
      patient: null,
      invoice: 'INV-2026-0001',
      providerInvoice: 'PRV-2026-0001',
      report: 'RPT-2026-0001',
    },
    version: 0,
    changedAt: null,
    changedBy: null,
  };
  const openNumbering = async (values = fresh) => {
    api.answer(getNumberingSettings, values, url);
    open('/l/test-lab-a/settings/numbering');
    await screen.findByRole('heading', { name: 'Patient IDs' });
  };
  const box = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

  it('chooses the prefix, shows the first ID, and says when another lab has it', async () => {
    inLabAs(['lab_admin']);
    await openNumbering();
    expect(screen.getByText(/^Once your first patient is registered/)).toBeTruthy();
    await user.type(box('Patient ID prefix'), 'z');
    await click('Save');
    expect(screen.getByText('Use 2 to 5 letters, A to Z.')).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
    await user.type(box('Patient ID prefix'), 'z');
    expect(box('Patient ID prefix').value).toBe('ZZ');
    expect(box('Next patient ID').value).toBe('ZZ-0001');
    api.on(route, problem('PREFIX_TAKEN'));
    await click('Save');
    expect(await screen.findByText(/^Another lab uses this prefix/)).toBeTruthy();
    api.on(route, {
      body: {
        ...fresh,
        patientPrefix: 'ZZ',
        next: { ...fresh.next, patient: 'ZZ-0001' },
        version: 1,
      },
    });
    await click('Save');
    expect(await screen.findByText('Settings saved')).toBeTruthy();
    expect(api.calls(route).at(-1)?.body).toEqual({ version: 0, patientPrefix: 'ZZ' });
  });

  it('is fixed once a patient has a number, and the counters always are', async () => {
    inLabAs(['lab_admin']);
    await openNumbering({
      ...fresh,
      patientPrefix: 'ZZ',
      locked: true,
      next: { ...fresh.next, patient: 'ZZ-0043' },
      version: 1,
    });
    for (const [name, value] of [
      ['Patient ID prefix', 'ZZ'],
      ['Next patient ID', 'ZZ-0043'],
      ['Next invoice', 'INV-2026-0001'],
      ['Next provider invoice', 'PRV-2026-0001'],
      ['Next report', 'RPT-2026-0001'],
    ] as const) {
      expect([box(name).value, box(name).disabled], name).toEqual([value, true]);
    }
    expect(screen.getByText(/^The prefix is fixed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('is read only for an Auditor', async () => {
    inLabAs(['auditor']);
    await openNumbering();
    expect(box('Patient ID prefix').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('security (W-26, REQ-SET-08)', () => {
  const url = `${LAB}/settings/security`;
  const route = `PUT ${url}`;
  const saved: AnswerOf<typeof getSecuritySettings> = {
    idleMinutes: 15,
    requireMfa: false,
    staff: 3,
    withoutMfa: 2,
    version: 0,
    changedAt: null,
    changedBy: null,
  };
  const openSecurity = async () => {
    api.answer(getSecuritySettings, saved, url);
    open('/l/test-lab-a/settings/security');
    await screen.findByRole('heading', { name: 'Security' });
  };

  it('changes both settings with a code, and the shorter lock applies here at once', async () => {
    inLabAs(['lab_admin']);
    await openSecurity();
    expect(screen.getByText(/2 of 3 staff haven't set up two-step sign in/)).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Lock after inactivity'), '5 minutes');
    await click('Require two-step sign in for all staff', 'switch');
    needsCode(route, () => {
      const permissions = permissionsOf(['lab_admin']);
      api.answer(
        labContext,
        {
          lab: { id: LAB_A, slug: labA.slug, name: labA.name, status: 'active' },
          membershipId: admin.id,
          roles: ['lab_admin'],
          roleNames: USUAL_NAMES,
          permissions: [...permissions],
          grantableRoles: grantableRoles(permissions),
          idleMinutes: 5,
          approvalsOff: false,
          lostDoctor: null,
        },
        `${LAB}/context`,
      );
      return { body: { ...saved, idleMinutes: 5, requireMfa: true, version: 1 } };
    });
    await click('Save');
    await typeCode();
    expect(await screen.findByText('Settings saved')).toBeTruthy();
    expect(api.calls(route).at(-1)?.body).toEqual({
      version: 0,
      idleMinutes: 5,
      requireMfa: true,
    });
    const later = Date.now() + 3 * 60_000 + 2_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(
      await screen.findByRole('alertdialog', { name: 'Still there?' }, { timeout: 3_000 }),
    ).toBeTruthy();
    vi.mocked(Date.now).mockRestore();
  });

  it('lists who has not set it up', async () => {
    inLabAs(['lab_admin']);
    staff([person(1, { mfaEnabled: true }), person(2), person(3, { status: 'suspended' })]);
    await openSecurity();
    await click('See who', 'link');
    await screen.findByRole('heading', { name: 'Members' });
    expect(screen.getByText('Test User 2')).toBeTruthy();
    expect(screen.queryByText('Test User 1')).toBeNull();
    expect(screen.queryByText('Test User 3')).toBeNull();
    await click('Show everyone', 'link');
    expect(await screen.findByText('Test User 1')).toBeTruthy();
  });
});

describe('Settings, Roles (W-37, REQ-ACC-22)', () => {
  type Roles = AnswerOf<typeof getRoleSettings>;
  const route = `PUT ${LAB}/settings/roles`;
  const fresh: Roles = {
    labManagerOn: true,
    labManagerName: null,
    doctorName: null,
    labManagerHolders: 0,
    version: 0,
    changedAt: null,
    changedBy: null,
  };
  const openRoles = async (saved: Roles = fresh) => {
    api.answer(getRoleSettings, saved, `${LAB}/settings/roles`);
    const router = open('/l/test-lab-a/settings/roles');
    await screen.findByText(/^Seven roles/);
    return router;
  };
  const managerName = () => screen.getByLabelText<HTMLInputElement>('Name for Lab Manager');
  const doctorName = () => screen.getByLabelText<HTMLInputElement>('Name for Doctor');

  it('renames a role without a code, and an empty name is the usual one', async () => {
    inLabAs(['lab_admin']);
    await openRoles({ ...fresh, labManagerName: 'Test Lead' });
    expect(screen.getAllByText('Always on')).toHaveLength(6);
    api.on(route, { body: { ...fresh, doctorName: 'Test Reader', version: 1 } });
    await user.clear(managerName());
    await user.clear(doctorName());
    await user.type(doctorName(), '  Test Reader ');
    await click('Save');
    await screen.findByText('Settings saved');
    expect(api.calls(route).at(-1)?.body).toEqual({
      version: 0,
      labManagerOn: true,
      labManagerName: null,
      doctorName: 'Test Reader',
    });
    expect(managerName().value).toBe('Lab Manager');
  });

  it('refuses hidden characters that turn the reading order around (SEC-C-69)', async () => {
    inLabAs(['lab_admin']);
    await openRoles();
    fireEvent.change(doctorName(), { target: { value: 'Test \u202eReader' } });
    await click('Save');
    expect(screen.getByText(/^This has hidden characters/)).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
  });

  it('refuses a name that is too short or already used', async () => {
    inLabAs(['lab_admin']);
    await openRoles();
    await user.clear(doctorName());
    await user.type(doctorName(), 'X');
    await click('Save');
    expect(screen.getByText('Use 2 to 30 characters.')).toBeTruthy();
    await user.clear(doctorName());
    await user.type(doctorName(), 'lab  ADMIN');
    await click('Save');
    expect(screen.getByText('Another role already has this name.')).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
  });

  it('turns Lab Manager off with a fresh code', async () => {
    inLabAs(['lab_admin']);
    await openRoles();
    needsCode(route, { body: { ...fresh, labManagerOn: false, version: 1 } });
    await click('Use Lab Manager', 'switch');
    await click('Save');
    await typeCode();
    await screen.findByText('Settings saved');
    expect(api.calls(route).at(-1)?.body).toMatchObject({ labManagerOn: false });
  });

  it('will not turn it off while people hold it, and shows who', async () => {
    inLabAs(['lab_admin']);
    staff([admin, person(2, { roles: ['lab_manager'] }), person(3)]);
    await openRoles({ ...fresh, labManagerHolders: 1 });
    await click('Use Lab Manager', 'switch');
    expect(screen.getByRole('alert').textContent).toContain(
      '1 person holds Lab Manager. Change their roles first.',
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await click('Cancel');
    expect(screen.queryByRole('alert')).toBeNull();
    await click('Use Lab Manager', 'switch');
    await click('See who', 'link');
    await click('Leave');
    await screen.findByText(/Only people who hold Lab Manager/);
    expect(screen.getByRole('row', { name: /Test User 2/ })).toBeTruthy();
    expect(screen.queryByRole('row', { name: /Test User 3/ })).toBeNull();
  });

  it('an Auditor reads it and changes nothing', async () => {
    inLabAs(['auditor']);
    await openRoles();
    expect(managerName().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it("shows the lab's own names on the Staff page, and hides Lab Manager when it is off", async () => {
    inLabAs(['lab_admin'], 'active', { lab_manager: null, pathologist: 'Test Reader' }, false);
    staff([admin, person(2, { roles: ['pathologist'] })]);
    open('/l/test-lab-a/staff');
    expect(await screen.findByRole('row', { name: /Test User 2.*Test Reader/ })).toBeTruthy();
    await click('Manage Test User 2');
    await click('Change roles');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Test Reader' }).checked).toBe(
      true,
    );
    // Six roles, and one extra permission.
    expect(screen.getAllByRole('checkbox')).toHaveLength(6);
    expect(screen.queryByRole('checkbox', { name: 'Lab Manager' })).toBeNull();
  });
});

describe('extra permissions (W-19, REQ-ACC-24, D-84)', () => {
  const route = `PUT ${LAB}/members/${id(2)}/roles`;
  const openSheet = async (member: Partial<Member>) => {
    inLabAs(['lab_admin']);
    staff([admin, person(2, member)]);
    open('/l/test-lab-a/staff');
    await screen.findByText('Test User 2');
    await click('Manage Test User 2');
    await click('Change roles');
  };
  const tick = (name: string) => user.click(screen.getByRole('checkbox', { name }));

  it('gives one with an end date and a reason, after a fresh code', async () => {
    await openSheet({ roles: ['lab_manager'] });
    expect(screen.getByText('Approving results is never an extra permission.')).toBeTruthy();
    // A Lab Manager manages bookings by role.
    expect(screen.queryByRole('checkbox', { name: 'Manage bookings' })).toBeNull();
    await tick('Record payments');
    await tick('Edit catalogue prices');
    fireEvent.change(screen.getByLabelText('Last day for record payments (optional)'), {
      target: { value: '2030-01-31' },
    });
    await click('Save roles');
    expect(screen.getByText('Say why they need it. They will see this too.')).toBeTruthy();
    expect(api.calls(route)).toHaveLength(0);
    needsCode(route, { body: person(2, { roles: ['lab_manager'] }) });
    await user.type(screen.getByLabelText('Reason for the change'), 'Synthetic reason');
    await click('Save roles');
    await typeCode();
    await screen.findByText('Roles saved for Test User 2');
    expect(api.calls(route).at(-1)?.body).toEqual({
      roles: ['lab_manager'],
      addons: [
        { permission: 'billing.payments.record', endsOn: '2030-01-31' },
        { permission: 'catalog.manage', endsOn: null },
      ],
      reason: 'Synthetic reason',
    });
  });

  it('offers no payments to a technician, and says when a change ends one', async () => {
    await openSheet({
      roles: ['lab_manager'],
      addons: [
        { permission: 'billing.payments.record', endsOn: '2030-01-31', reason: 'Synthetic reason' },
      ],
    });
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Record payments' }).checked,
    ).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save roles' }).disabled).toBe(
      true,
    );
    await tick('Lab Manager');
    await tick('Lab Technician');
    expect(screen.queryByRole('checkbox', { name: 'Record payments' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Record payments ends when you save');
    api.on(route, { body: person(2) });
    await click('Save roles');
    await screen.findByText('Roles saved for Test User 2');
    // Taking away needs no reason.
    expect(api.calls(route).at(-1)?.body).toEqual({ roles: ['lab_technician'], addons: [] });
  });

  it('leaves them alone when only the roles change', async () => {
    await openSheet({ roles: ['receptionist'] });
    api.on(route, { body: person(2) });
    await tick('Lab Technician');
    await click('Save roles');
    await screen.findByText('Roles saved for Test User 2');
    expect(api.calls(route).at(-1)?.body).toEqual({ roles: ['lab_technician', 'receptionist'] });
  });

  it('shows them, with the reason, in the drawer', async () => {
    inLabAs(['lab_admin']);
    staff([
      admin,
      person(2, {
        addons: [{ permission: 'catalog.manage', endsOn: '2030-01-31', reason: '<b>why</b>' }],
      }),
    ]);
    open('/l/test-lab-a/staff');
    await screen.findByText('Test User 2');
    await click('Manage Test User 2');
    const list = within(screen.getByRole('list', { name: 'Extra permissions' }));
    expect(list.getByText(/Edit catalogue prices until 31 Jan 2030/)).toBeTruthy();
    expect(list.getByText('<b>why</b>')).toBeTruthy();
  });
});
