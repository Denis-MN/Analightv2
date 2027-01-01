// S-06: the lock screen. It covers the whole app; the page behind it is hidden
// but kept, so a half typed form is still there after unlocking.
import { unlock } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { LockKeyhole } from 'lucide-react';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useWait, waitLabel } from '../../shared/lib/hooks.js';
import { endLocally, locked, meQuery, signOut } from '../../shared/lib/session.js';
import { tellOtherTabs } from '../../shared/lib/tabs.js';
import { Button } from '../../shared/ui/button.js';
import { PasswordField } from '../../shared/ui/field.js';
import { CardPage, ErrorNote } from '../../shared/ui/surface.js';

export function LockScreen({ labName }: { readonly labName: string | null }) {
  const client = useQueryClient();
  const router = useRouter();
  const user = useQuery(meQuery).data?.user;
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, wait] = useWait();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);

  const toSignIn = (): void => {
    void router.navigate({ to: '/login', replace: true });
  };

  const refused = async (e: unknown): Promise<void> => {
    setPassword('');
    if (isApiError(e, 'LOGIN_FAILED', 'UNAUTHENTICATED')) {
      // The fifth wrong try ends the session. The API answers the same way,
      // so ask it who is signed in.
      const me = await client.query({ ...meQuery, staleTime: 0 }).catch(() => undefined);
      if (me === null) {
        endLocally(client, 'Too many wrong tries. Sign in again to continue.');
        tellOtherTabs({ kind: 'signed_out' });
        toSignIn();
        return;
      }
      setError("That password doesn't match.");
    } else if (isApiError(e)) {
      if (e.retryAfter !== null) wait(e.retryAfter);
      if (e.code !== 'RATE_LIMITED') setError(e.message);
    } else setError('Something went wrong. Try again.');
    input.current?.focus();
  };

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || left > 0) return;
    setBusy(true);
    setError(null);
    try {
      await call(unlock, { body: { password }, quiet: true });
    } catch (e) {
      await refused(e);
      setBusy(false);
      return;
    }
    tellOtherTabs({ kind: 'unlocked' });
    // This screen is gone from here on, so nothing below may change it.
    locked.set(false);
    // Not the two-step setup: asking again would make a new key under someone
    // who has just scanned the first one.
    await client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'mfa-setup' });
    await router.invalidate();
  };

  const firstName = user?.fullName.trim().split(/\s+/)[0];
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Locked"
      className="fixed inset-0 z-50 overflow-auto bg-bg"
    >
      <CardPage>
        <div className="flex flex-col items-center gap-2 text-center">
          <LockKeyhole aria-hidden className="size-8 text-muted" />
          <h2 className="text-h2">Locked</h2>
          {user && (
            <p className="text-muted">
              {labName ? `${labName} · ` : ''}
              {user.fullName} was signed in
            </p>
          )}
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
          <PasswordField
            ref={input}
            label="Password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
          />
          <Button type="submit" className="w-full" busy={busy} disabled={left > 0 || !password}>
            {left > 0 ? waitLabel(left) : firstName ? `Continue as ${firstName}` : 'Continue'}
          </Button>
        </form>
        <Button
          variant="secondary"
          className="w-full"
          onClick={() => {
            signOut(client).then(toSignIn, () => {
              setError("We couldn't sign you out. Check your connection and try again.");
            });
          }}
        >
          Switch user
        </Button>
      </CardPage>
    </div>
  );
}
