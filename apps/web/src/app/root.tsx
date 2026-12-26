// The frame around every page: the lock screen, the idle rule and toasts.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Outlet, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { IdleGuard } from '../features/auth/idle-guard.js';
import { LockScreen } from '../features/auth/lock-screen.js';
import { handleSessionProblems } from '../shared/lib/api.js';
import { safeReturnTo } from '../shared/lib/return-to.js';
import { endLocally, locked, meQuery, myLabsQuery, signOut } from '../shared/lib/session.js';
import { useStore } from '../shared/lib/store.js';
import { onOtherTab } from '../shared/lib/tabs.js';
import { PortalProvider } from '../shared/ui/portal.js';
import { Toasts } from '../shared/ui/toast.js';

/** A locked or ended session shows the same way, whichever call found out. */
function useSessionEvents(): void {
  const client = useQueryClient();
  const router = useRouter();
  useEffect(() => {
    const toSignIn = (keepPlace: boolean): void => {
      const returnTo = keepPlace ? safeReturnTo(router.state.location.pathname) : undefined;
      void router.navigate({
        to: '/login',
        search: returnTo ? { returnTo } : {},
        replace: true,
      });
    };
    handleSessionProblems((code) => {
      if (code === 'SESSION_LOCKED') locked.set(true);
      else if (code === 'UNAUTHENTICATED') {
        endLocally(client, 'You were signed out. Sign in to continue.');
        toSignIn(true);
      } else {
        // LAB_SESSION_ENDED: a Lab Admin ended this person's access from open
        // sessions. Only a new sign in opens the lab again.
        const after = (): void => {
          endLocally(client, 'You were signed out of this lab. Sign in again to open it.');
          toSignIn(true);
        };
        signOut(client).then(after, after);
      }
    });
    return onOtherTab((event) => {
      if (event.kind === 'locked') locked.set(true);
      if (event.kind === 'unlocked') locked.set(false);
      if (event.kind === 'signed_out') {
        endLocally(client);
        toSignIn(false);
      }
    });
  }, [client, router]);
}

export function Root() {
  useSessionEvents();
  const isLocked = useStore(locked);
  const client = useQueryClient();
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const me = useQuery({ ...meQuery, enabled: false }).data;
  const labs = useQuery({ ...myLabsQuery, enabled: false }).data;
  const shared = me?.session.sharedComputer === true;
  useEffect(() => {
    if (!isLocked || !shared) return;
    // Someone else may sit down here next, so lab data leaves memory (SEC-C-42).
    // What was being typed stays: it lives in the page, not in the cache.
    const filters = { queryKey: ['lab'] };
    void client.cancelQueries(filters).then(() => {
      client.removeQueries(filters);
    });
  }, [client, isLocked, shared]);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const labName = labs?.find((l) => path.startsWith(`/l/${l.slug}/`))?.name ?? null;
  return (
    <>
      <div hidden={isLocked} className="h-full">
        <PortalProvider value={portal}>
          <Outlet />
          {me && me.session.state !== 'mfa_pending' && (
            <IdleGuard limitMs={me.session.idleMinutes * 60_000} />
          )}
          <Toasts />
        </PortalProvider>
        <div ref={setPortal} />
      </div>
      {isLocked && <LockScreen labName={labName} />}
    </>
  );
}
