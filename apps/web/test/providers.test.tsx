// @vitest-environment jsdom
// Providers (W-33, and the top of W-34) against a fake API. REQ-PRV-01, D-36.
// Synthetic names only (D-45, D-73).
import {
  getProvider,
  labContext,
  listProviders,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

type Provider = AnswerOf<typeof getProvider>;
const LIST = `/labs/${LAB_A}/providers`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ONE = `${LIST}/${id(1)}`;
const provider = (over: Partial<Provider> = {}): Provider => ({
  id: id(1),
  name: 'Test Provider 1',
  kind: 'insurance',
  contactName: 'Test Contact',
  contactPhone: '020 000 0000',
  billingEmail: 'billing1@example.test',
  address: null,
  termsDays: 60,
  inactive: null,
  version: 3,
  ...over,
});
const row = (n: number, kind: Provider['kind'], active = true) => ({
  id: id(n),
  name: `Test Provider ${String(n)}`,
  kind,
  termsDays: 30,
  active,
});

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;

function screenOf(px: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: px >= Number(/min-width: *(\d+)/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}
function open(path = '') {
  const client = makeClient();
  const history = createMemoryHistory({
    initialEntries: [`/l/test-lab-a/finance/providers${path}`],
  });
  const router = makeRouter(client, history);
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
function inLabAs(role: RoleKey, status: 'active' | 'suspended' = 'active'): void {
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
    `/labs/${LAB_A}/context`,
  );
}
const has = (...data: AnswerOf<typeof listProviders>['data']) =>
  api.answer(listProviders, { data }, LIST);
const click = (name: string | RegExp, role = 'button') =>
  user.click(screen.getByRole(role, { name }));
const names = () =>
  within(screen.getByRole('table'))
    .getAllByRole('link')
    .map((l) => l.textContent);

beforeAll(async () => {
  await import('../src/features/providers/providers-page.js');
  await import('../src/features/providers/provider-page.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  screenOf(1280);
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  user = userEvent.setup();
});
afterEach(() => {
  act(() => {
    clearToast();
  });
  cleanup();
  vi.unstubAllGlobals();
});

describe('the providers list (W-33)', () => {
  it('finds by name and type, and hides inactive ones, without asking again', async () => {
    inLabAs('finance_officer');
    has(row(1, 'insurance'), row(2, 'clinic'), row(3, 'clinic', false));
    const router = open();
    await screen.findByText('Showing 2 of 3 providers');
    expect(names()).toEqual(['Test Provider 1', 'Test Provider 2']);
    await click('Clinic');
    expect(names()).toEqual(['Test Provider 2']);
    await click('Show inactive', 'checkbox');
    expect(names()).toEqual(['Test Provider 2', 'Test Provider 3']);
    await user.type(screen.getByLabelText('Search providers'), 'zz');
    expect(screen.getByText(/^No provider matches "zz"/)).toBeTruthy();
    expect(api.calls(`GET ${LIST}`)).toHaveLength(1);
    expect(router.state.location.href).toBe('/l/test-lab-a/finance/providers');
  });

  it('adds one, marking what is wrong first', async () => {
    inLabAs('finance_officer');
    has();
    open();
    await screen.findByText(/^No providers yet/);
    await click('Add provider');
    const sheet = within(screen.getByRole('dialog', { name: 'Add provider' }));
    expect(sheet.getByLabelText<HTMLInputElement>('Pays in (days)').value).toBe('30');
    expect(sheet.queryByRole('switch')).toBeNull();
    await user.type(sheet.getByLabelText('Billing email (optional)'), 'nobody');
    await user.clear(sheet.getByLabelText('Pays in (days)'));
    await user.click(sheet.getByRole('button', { name: 'Add provider' }));
    for (const words of [
      "Enter the provider's name",
      'Pick a type',
      'Check the email address',
      'Enter the days as a whole number, from 1 to 365',
    ]) {
      expect(sheet.getByText(words)).toBeTruthy();
    }
    expect(api.calls(`POST ${LIST}`)).toHaveLength(0);
    await user.type(sheet.getByLabelText('Name'), 'Test Provider 1');
    await user.click(sheet.getByLabelText('Hospital'));
    await user.clear(sheet.getByLabelText('Billing email (optional)'));
    await user.type(sheet.getByLabelText('Pays in (days)'), '45');
    api.on(`POST ${LIST}`, problem('PROVIDER_NAME_TAKEN'));
    await user.click(sheet.getByRole('button', { name: 'Add provider' }));
    expect(await sheet.findByText(/^Your lab already has a provider/)).toBeTruthy();
    api.on(`POST ${LIST}`, { status: 201, body: provider() });
    has(row(1, 'hospital'));
    await user.click(sheet.getByRole('button', { name: 'Add provider' }));
    expect(await screen.findByText('Showing 1 of 1 provider')).toBeTruthy();
    expect(api.calls(`POST ${LIST}`).at(-1)?.body).toEqual({
      name: 'Test Provider 1',
      kind: 'hospital',
      contactName: null,
      contactPhone: null,
      billingEmail: null,
      address: null,
      termsDays: 45,
    });
  });

  it('is only to look at for others, in a suspended lab, and on phones', async () => {
    for (const [role, status, px] of [
      ['receptionist', 'active', 1280],
      ['auditor', 'active', 1280],
      ['finance_officer', 'suspended', 1280],
      ['finance_officer', 'active', 375],
    ] as const) {
      inLabAs(role, status);
      screenOf(px);
      has(row(1, 'doctor'));
      open();
      await screen.findByText('Showing 1 of 1 provider');
      expect(screen.queryByRole('button', { name: 'Add provider' })).toBeNull();
      cleanup();
    }
    inLabAs('lab_technician');
    open();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText('Showing 1 of 1 provider')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Providers' })).toBeNull();
  });
});

describe('one provider (W-34)', () => {
  it('shows the account, and makes it inactive with a reason', async () => {
    inLabAs('lab_admin');
    api.answer(getProvider, provider(), ONE);
    open(`/${id(1)}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Test Provider 1' })).toBeTruthy();
    expect(screen.getByText('60 days')).toBeTruthy();
    expect(screen.getByText('Statements to billing1@example.test')).toBeTruthy();
    expect(document.title).not.toContain('Test Provider');
    await click('Edit provider');
    await click('Active', 'switch');
    await click('Save');
    expect(screen.getByText('Say why, in a few words')).toBeTruthy();
    await user.type(screen.getByLabelText('Why is it inactive?'), 'Synthetic reason');
    const off = provider({
      inactive: { since: '2026-12-20T08:00:00.000Z', reason: 'Synthetic reason' },
      version: 4,
    });
    api.on(`PATCH ${ONE}`, () => {
      api.answer(getProvider, off, ONE);
      return { body: off };
    });
    await click('Save');
    expect(await screen.findByText(/^Inactive since 20 Dec 2026: Synthetic reason/)).toBeTruthy();
    // Only what changed is sent.
    expect(api.calls(`PATCH ${ONE}`)[0]?.body).toEqual({
      inactive: { reason: 'Synthetic reason' },
      version: 3,
    });
  });

  it("keeps what was typed on top of someone else's change", async () => {
    inLabAs('finance_officer');
    api.answer(getProvider, provider(), ONE);
    open(`/${id(1)}`);
    await screen.findByText('60 days');
    await click('Edit provider');
    await user.type(screen.getByLabelText('Address (optional)'), 'Test Town');
    api.on(`PATCH ${ONE}`, () => {
      api.answer(getProvider, provider({ termsDays: 90, version: 4 }), ONE);
      return problem('VERSION_CONFLICT');
    });
    await click('Save');
    await screen.findByRole('alert');
    expect(await screen.findByDisplayValue('90')).toBeTruthy();
    api.on(`PATCH ${ONE}`, { body: provider({ termsDays: 90, address: 'Test Town', version: 5 }) });
    await click('Save');
    await screen.findByText('Provider saved');
    expect(api.calls(`PATCH ${ONE}`).at(-1)?.body).toEqual({ address: 'Test Town', version: 4 });
  });

  it('asks for a fresh code to move the billing email, then saves it (SEC-C-76)', async () => {
    const me = meAs();
    api.on('GET /me', { body: { ...me, user: { ...me.user, mfaEnabled: true } } });
    inLabAs('finance_officer');
    api.answer(getProvider, provider(), ONE);
    api.on(`PATCH ${ONE}`, problem('MFA_REQUIRED'));
    open(`/${id(1)}`);
    await screen.findByText('60 days');
    await click('Edit provider');
    const box = screen.getByLabelText('Billing email (optional)');
    await user.clear(box);
    await user.type(box, 'billing2@example.test');
    await click('Save');
    const asked = within(await screen.findByRole('dialog', { name: "Confirm it's you" }));
    expect(asked.getByText(/^Changing a billing email needs a fresh code/)).toBeTruthy();
    const now = provider({ billingEmail: 'billing2@example.test', version: 4 });
    api.on('POST /auth/step-up', () => {
      api.on(`PATCH ${ONE}`, { body: now });
      api.answer(getProvider, now, ONE);
      return { body: { codesLeft: 8 } };
    });
    await user.type(asked.getByLabelText('Code'), '123456');
    await user.click(asked.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Statements to billing2@example.test')).toBeTruthy();
    expect(api.calls(`PATCH ${ONE}`).at(-1)?.body).toEqual({
      billingEmail: 'billing2@example.test',
      version: 3,
    });
  });

  it('says when there is no such provider', async () => {
    inLabAs('finance_officer');
    api.on(`GET ${ONE}`, problem('NOT_FOUND'));
    open(`/${id(1)}`);
    expect(await screen.findByText("We can't find that provider")).toBeTruthy();
  });
});
