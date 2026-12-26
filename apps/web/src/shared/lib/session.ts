// The signed-in session as the web app sees it. The API decides everything;
// this keeps the screen in step with it.
import { lock as lockRoute, logout, me, myLabs } from '@labflow/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { call, isApiError, setCsrfToken } from './api.js';
import { emailLink, type LinkPage } from './email-link.js';
import { createStore } from './store.js';
import { tellOtherTabs } from './tabs.js';

/** null when signed out. Also answers while locked or waiting for a code. */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async () => {
    try {
      return await call(me, { quiet: true });
    } catch (error) {
      if (isApiError(error, 'UNAUTHENTICATED')) return null;
      throw error;
    }
  },
  staleTime: 60_000,
});

/** Opening a lab, or changing its settings, can shorten the time before the lock. */
export function setIdleLimit(client: QueryClient, idleMinutes: number): void {
  client.setQueryData(meQuery.queryKey, (now) =>
    now && now.session.idleMinutes !== idleMinutes
      ? { ...now, session: { ...now.session, idleMinutes } }
      : now,
  );
}

export const myLabsQuery = queryOptions({
  queryKey: ['me', 'labs'],
  queryFn: async () => (await call(myLabs)).data,
  staleTime: 60_000,
});

export type MyLab = Awaited<ReturnType<NonNullable<typeof myLabsQuery.queryFn>>>[number];

/** The lock screen covers everything while this is true. */
export const locked = createStore(false);
/** One line for the sign in page, for example after too many wrong tries. */
export const signInNotice = createStore<{
  readonly tone: 'good' | 'bad';
  readonly text: string;
} | null>(null);

/** Drops everything held for a lab or a person (REQ-ACC-05). */
export function forgetData(client: QueryClient): void {
  void client.cancelQueries();
  client.clear();
  try {
    sessionStorage.clear();
  } catch {
    // Storage is blocked, so there is nothing to clear.
  }
}

/** Links whose page goes on after a sign out: signing in, or out, is part of using them. */
const SURVIVES: ReadonlySet<LinkPage | undefined> = new Set([
  '/invite',
  '/confirm-email-change',
  '/cancel-email-change',
]);

/** Clears this tab after the session ended, here or in another tab. */
export function endLocally(client: QueryClient, notice: string | null = null): void {
  setCsrfToken(null);
  if (!SURVIVES.has(emailLink.get()?.page)) emailLink.set(null);
  forgetData(client);
  signInNotice.set(notice === null ? null : { tone: 'bad', text: notice });
  locked.set(false);
}

export async function signOut(client: QueryClient): Promise<void> {
  try {
    await call(logout, { quiet: true });
  } catch (error) {
    // Already signed out is fine. Anything else means the session may still be
    // open, so the person must see it and try again.
    if (!isApiError(error, 'UNAUTHENTICATED')) throw error;
  }
  endLocally(client);
  tellOtherTabs({ kind: 'signed_out' });
}

const LOCK_AGAIN_MS = 30_000;
let lockTimer: ReturnType<typeof setTimeout> | undefined;

/** Asks until the API says the session is locked, or the screen opens (SEC-C-41). */
async function tellApiToLock(): Promise<void> {
  clearTimeout(lockTimer);
  lockTimer = undefined;
  try {
    await call(lockRoute, { quiet: true });
  } catch (error) {
    if (!isApiError(error)) throw error;
    // Locked already, or no session left to lock.
    if (isApiError(error, 'SESSION_LOCKED', 'UNAUTHENTICATED')) return;
    if (locked.get()) lockTimer = setTimeout(() => void tellApiToLock(), LOCK_AGAIN_MS);
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (lockTimer !== undefined) void tellApiToLock();
  });
}
locked.subscribe(() => {
  if (locked.get()) return;
  clearTimeout(lockTimer);
  lockTimer = undefined;
});

/**
 * Covers the screen first, then tells the API. If the API can't be reached the
 * screen stays covered, and we keep trying.
 */
export async function lockNow(): Promise<void> {
  locked.set(true);
  tellOtherTabs({ kind: 'locked' });
  await tellApiToLock();
}
