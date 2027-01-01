// @vitest-environment jsdom
// The bell (S-05) against a fake API. REQ-CMP-12. Made-up people only (D-73).
import {
  getBenchOverview,
  getNotifications,
  labContext,
  permissionsOf,
  readNotifications,
  USUAL_NAMES,
  type AnswerOf,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { timeAgo } from '../src/shared/lib/days.js';
import { locked } from '../src/shared/lib/session.js';
import { FakeApi, LAB_A, labA, meAs, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const LIST = `GET ${LAB}/notifications`;
const READ = `POST ${LAB}/notifications/read`;
type Item = AnswerOf<typeof getNotifications>['data'][number];
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const item = (kind: Item['kind'], over: Partial<Item> = {}): Item => ({
  kind,
  at: ago(5),
  unread: true,
  count: null,
  by: null,
  ...over,
});

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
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

function open(role: RoleKey, data: Item[]) {
  withLabs(api, labA);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status: 'active' },
      membershipId: '00000000-0000-4000-8000-000000000099',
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
  api.answer(getNotifications, { data }, `${LAB}/notifications`);
  api.answer(
    getBenchOverview,
    { today: '2030-03-29', tests: { today: 0, waiting: 0 }, approval: { visits: 3, abnormal: 2 }, days: [] },
    `${LAB}/analytics/bench`,
  ); // prettier-ignore
  api.answer(readNotifications, null, `${LAB}/notifications/read`);
  const client = makeClient();
  const router = makeRouter(
    client,
    createMemoryHistory({ initialEntries: ['/l/test-lab-a/dashboard'] }),
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const panel = () => screen.findByRole('dialog', { name: 'Notifications' });

describe('the bell (S-05)', () => {
  it('says how many are unread, and what they are, with no patient', async () => {
    open('pathologist', [
      item('to_approve', { count: 3 }),
      item('sent_back', { count: 1, unread: false, at: ago(180) }),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const box = within(await panel());
    await waitFor(() => {
      const lines = box.getAllByRole('listitem').map((l) => l.textContent);
      expect(lines).toEqual([
        '3 visits are waiting for your approval5 min ago · 2 with abnormal resultsOpen approvalsUnread',
        '1 result was sent back for correction3 hours agoOpen Returned',
      ]);
    });
    await user.click(box.getByRole('button', { name: 'Unread (1)' }));
    expect(box.getAllByRole('listitem')).toHaveLength(1);
    // Asked in the background, so the bell never keeps a screen unlocked.
    expect(api.calls(LIST).every((c) => c.headers['x-labflow-background'] === '1')).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Notifications/);
  });

  it('marks all as read, each kind up to the newest shown', async () => {
    const [newest, older] = [ago(10), ago(900)];
    open('lab_admin', [
      item('payment_details', { at: newest, by: 'Test User 2' }),
      item('payment_details', { at: older, by: 'Test User 3' }),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Notifications, 2 unread' }));
    const box = within(await panel());
    expect(box.getByText('Payment details were changed by Test User 2')).toBeTruthy();
    api.answer(getNotifications, { data: [item('payment_details', { unread: false })] }, `${LAB}/notifications`); // prettier-ignore
    await user.click(box.getByRole('button', { name: 'Mark all as read' }));
    expect(api.calls(READ).map((c) => c.body)).toEqual([
      { upTo: [{ kind: 'payment_details', at: newest }] },
    ]);
    await waitFor(() => {
      expect(box.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
    });
  });

  it('opens the page it is about, and counts as read', async () => {
    const at = ago(5);
    const router = open('lab_technician', [item('sent_back', { count: 2, at })]);
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    await user.click(await screen.findByRole('link', { name: 'Open Returned' }));
    await waitFor(() => {
      expect(router.state.location.href).toBe('/l/test-lab-a/workbench?show=returned');
    });
    expect(api.calls(READ).map((c) => c.body)).toEqual([{ upTo: [{ kind: 'sent_back', at }] }]);
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull();
  });

  it('asks nothing for someone who can never get one', async () => {
    open('auditor', []);
    await user.click(await screen.findByRole('button', { name: 'Notifications' }));
    expect(within(await panel()).getByText('Nothing to tell you right now.')).toBeTruthy();
    expect(api.calls(LIST)).toHaveLength(0);
  });

  it('tells the time in a few words', () => {
    const now = Date.parse('2030-03-29T12:00:00Z');
    const said = [0.5, 1, 59, 60, 1439, 1440, 10_079, 10_080].map((m) =>
      timeAgo(new Date(now - m * 60_000).toISOString(), now),
    );
    expect(said).toEqual(['Just now', '1 min ago', '59 min ago', '1 hour ago', '23 hours ago', '1 day ago', '6 days ago', '22 Mar']); // prettier-ignore
  });
});
