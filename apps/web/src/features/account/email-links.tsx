// The two pages an email change sends people to (A-01, EmailChangeLinks).
// REQ-ACC-08, SEC-C-60. Both wait for a click: mail scanners open links, and
// each link works once.
import { cancelEmailChange, confirmEmailChange, PRODUCT_NAME } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useTitle } from '../../shared/lib/hooks.js';
import { endLocally, meQuery } from '../../shared/lib/session.js';
import { actionError } from '../../shared/lib/step-up.js';
import { tellOtherTabs } from '../../shared/lib/tabs.js';
import { Button } from '../../shared/ui/button.js';
import { ButtonLink, CardPage, ErrorNote } from '../../shared/ui/surface.js';

type State = 'ready' | 'done' | 'bad_link';

function useLink(token: string | null, use: (token: string) => Promise<void>) {
  const [state, setState] = useState<State>(token === null ? 'bad_link' : 'ready');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async (): Promise<void> => {
    if (token === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await use(token);
      setState('done');
    } catch (e) {
      if (isApiError(e, 'TOKEN_INVALID')) setState('bad_link');
      else setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };
  return { state, error, busy, go };
}

export function ConfirmEmailChangePage({ token }: { readonly token: string | null }) {
  useTitle('Confirm your new email');
  const client = useQueryClient();
  const email = useQuery(meQuery).data?.user.email;
  const { state, error, busy, go } = useLink(token, async (t) => {
    await call(confirmEmailChange, { body: { token: t } });
    await client.invalidateQueries({ queryKey: meQuery.queryKey, exact: true });
  });
  if (state === 'bad_link') {
    return (
      <CardPage>
        <div>
          <h1 className="text-h1">This link no longer works</h1>
          <p className="text-muted">
            Links work once and last 24 hours, and only the newest one works. Your email hasn't
            changed. Start again from Your account.
          </p>
        </div>
        <ButtonLink to="/account/profile" variant="secondary">
          Go to your account
        </ButtonLink>
      </CardPage>
    );
  }
  if (state === 'done') {
    return (
      <CardPage>
        <div role="status">
          <CircleCheck aria-hidden className="mb-3 size-8 text-badge-green-fg" />
          <h1 className="text-h1">Email changed</h1>
          <p className="break-words text-muted">
            Your account now uses {email}. Sign in with it from now on. Your other devices were
            signed out.
          </p>
        </div>
        <ButtonLink to="/account/profile">Continue</ButtonLink>
      </CardPage>
    );
  }
  return (
    <CardPage>
      <div>
        <h1 className="text-h1">Confirm your new email</h1>
        <p className="break-words text-muted">
          You're signed in as {email}. Press the button to move this account to the address that got
          the link.
        </p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button className="w-full" busy={busy} onClick={() => void go()}>
        Use my new email
      </Button>
    </CardPage>
  );
}

export function CancelEmailChangePage({ token }: { readonly token: string | null }) {
  useTitle('Keep your email address');
  const client = useQueryClient();
  const { state, error, busy, go } = useLink(token, async (t) => {
    await call(cancelEmailChange, { body: { token: t }, quiet: true });
    // Every session just ended, this browser's too if it had one.
    if (client.getQueryData(meQuery.queryKey)) {
      endLocally(client);
      tellOtherTabs({ kind: 'signed_out' });
    }
  });
  if (state === 'bad_link') {
    return (
      <CardPage>
        <div>
          <h1 className="text-h1">This link no longer works</h1>
          <p className="text-muted">
            It lasts 7 days and works once. If your account was taken, contact {PRODUCT_NAME}{' '}
            support.
          </p>
        </div>
        <ButtonLink to="/login" variant="secondary">
          Go to sign in
        </ButtonLink>
      </CardPage>
    );
  }
  if (state === 'done') {
    return (
      <CardPage>
        <div role="status">
          <CircleCheck aria-hidden className="mb-3 size-8 text-badge-green-fg" />
          <h1 className="text-h1">Your address stays the same</h1>
          <p className="text-muted">
            This address is back on your account and every device was signed out. Set a new password
            before you sign in again: the old one no longer works. If you didn't ask for the change,
            someone knew it.
          </p>
        </div>
        <ButtonLink to="/forgot-password">Set a new password</ButtonLink>
      </CardPage>
    );
  }
  return (
    <CardPage below="No sign in needed. Nothing changes until you press the button.">
      <div>
        <h1 className="text-h1">Keep this address?</h1>
        <p className="text-muted">
          Someone asked to move your account to a different address. Keeping this one signs out
          every device. You'll then set a new password.
        </p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button className="w-full" busy={busy} onClick={() => void go()}>
        Keep this address
      </Button>
    </CardPage>
  );
}
