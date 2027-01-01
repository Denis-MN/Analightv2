// @vitest-environment jsdom
// The activity log (W-29) against a fake API. REQ-CMP-02. Made-up people only (D-73).
import {
  labContext,
  listMembers,
  permissionsOf,
  searchActivity,
  USUAL_NAMES,
  type AnswerOf,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { todayHere } from '../src/shared/lib/days.js';
import { locked } from '../src/shared/lib/session.js';
import { FakeApi, LAB_A, labA, meAs, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const SEARCH = `POST ${LAB}/activity/search`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Found = AnswerOf<typeof searchActivity>;
const line = (n: number, over: Partial<Found['data'][number]>): Found['data'][number] => ({
  id: String(n),
  at: '2030-03-29T09:00:00.000Z',
  event: 'visit.opened',
  times: 1,
  by: 'Test User 1',
  target: null,
  ...over,
});
const found: Found = {
  next: '7',
  data: [
    line(9, { event: 'payment.voided', target: { kind: 'invoice', id: id(1), providerId: null } }),
    line(8, { event: 'result.entered', times: 3, target: { kind: 'visit', id: id(2), providerId: null } }),
    line(7, { event: 'settings.branding', by: null }),
  ],
}; // prettier-ignore

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
beforeAll(async () => {
  await import('../src/features/settings/settings-page.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  user = userEvent.setup();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(role: RoleKey, search = '') {
  withLabs(api, labA);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status: 'active' },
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
  api.answer(listMembers, { data: [] }, `${LAB}/members`);
  api.answer(searchActivity, found, `${LAB}/activity/search`);
  const client = makeClient();
  const router = makeRouter(
    client,
    createMemoryHistory({ initialEntries: [`/l/test-lab-a/settings/activity${search}`] }),
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
const asked = () => api.calls(SEARCH).at(-1)?.body;
const rows = async () =>
  within(await screen.findByRole('table', { name: 'Activity' })).getAllByRole('row').slice(1); // prettier-ignore

describe('the activity log (W-29)', () => {
  it('says who did what, and links to the page that shows it', async () => {
    open('auditor');
    const [voided, entered, branding] = await rows();
    expect(voided?.textContent).toContain('Test User 1Voided a payment');
    expect(voided?.textContent).toContain('Billing');
    if (!voided) throw new Error('no line');
    const link = within(voided).getByRole('link', { name: 'Open the invoice' });
    expect(link.getAttribute('href')).toBe(`/l/test-lab-a/finance/invoices/${id(1)}`);
    expect(entered?.textContent).toContain('Entered a result (3 times)');
    expect(branding?.textContent).toContain('Laki HealthChanged the branding');
    expect(asked()).toMatchObject({ to: todayHere(), views: false, events: null, before: null });
  });

  it('asks again for each filter, from the first page', async () => {
    open('lab_admin');
    await rows();
    await user.click(screen.getByRole('button', { name: 'Older' }));
    expect(asked()).toMatchObject({ before: '7' });
    await user.selectOptions(screen.getByLabelText('Area'), 'Staff');
    expect(asked()).toMatchObject({ before: null, area: 'staff' });
    await user.click(screen.getByLabelText('Show views as well'));
    expect(asked()).toMatchObject({ area: 'staff', views: true });
  });

  it('opens on a day and a kind from the daily money card', async () => {
    open('lab_admin', '?day=2030-03-29&kind=voided_payment');
    await rows();
    expect(asked()).toMatchObject({ from: '2030-03-29', to: '2030-03-29', events: ['payment.voided'] }); // prettier-ignore
    expect(screen.getByText('Only: Voided payments')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show everything' }));
    expect(asked()).toMatchObject({ events: null });
  });

  it('is not for anyone else', async () => {
    open('pathologist');
    await screen.findByRole('heading', { level: 1 });
    expect(api.calls(SEARCH)).toHaveLength(0);
    expect(screen.queryByText('Activity log')).toBeNull();
  });
});
