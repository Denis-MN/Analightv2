// Confirms an email address with the link from the email (P-05, REQ-ACC-06).
//
// It waits for a click. Mail scanners open links, and a page that confirmed by
// itself would let them use up the link, or sign someone in without asking.
import { verifyEmail } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { call, isApiError, setCsrfToken } from '../../shared/lib/api.js';
import { emailLink } from '../../shared/lib/email-link.js';
import { useTitle } from '../../shared/lib/hooks.js';
import { forgetData } from '../../shared/lib/session.js';
import { tellOtherTabs } from '../../shared/lib/tabs.js';
import { Button } from '../../shared/ui/button.js';
import { ButtonLink, CardPage, ErrorNote } from '../../shared/ui/surface.js';

export function VerifyEmailPage({ token }: { readonly token: string | null }) {
  useTitle('Confirm your email');
  const client = useQueryClient();
  const navigate = useNavigate();
  const [state, setState] = useState<'ready' | 'confirmed' | 'bad_link'>(
    token === null ? 'bad_link' : 'ready',
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const confirm = async (): Promise<void> => {
    if (token === null) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await call(verifyEmail, { body: { token } });
      setCsrfToken(answer.csrfToken);
      // Someone else may have been signed in here before.
      forgetData(client);
      if (answer.next === 'mfa') {
        emailLink.set(null);
        await navigate({ to: '/login', replace: true });
        return;
      }
      tellOtherTabs({ kind: 'signed_in' });
      setState('confirmed');
    } catch (e) {
      if (isApiError(e, 'TOKEN_INVALID')) setState('bad_link');
      else setError(isApiError(e) ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (state === 'bad_link') {
    return (
      <CardPage>
        <div>
          <h1 className="text-h1">This link doesn't work any more</h1>
          <p className="text-muted">
            It has expired or was already used. Sign in, and if your email still needs confirming
            we'll send you a new link.
          </p>
        </div>
        <ButtonLink to="/login">Sign in</ButtonLink>
      </CardPage>
    );
  }
  if (state === 'confirmed') {
    return (
      <CardPage>
        <div role="status">
          <h1 className="text-h1">Your email is confirmed</h1>
          <p className="text-muted">
            Joining a lab? Go back to the page with your invite, or open the invite email again.
          </p>
        </div>
        <ButtonLink to="/labs">Continue</ButtonLink>
      </CardPage>
    );
  }
  return (
    <CardPage>
      <div>
        <h1 className="text-h1">Confirm your email</h1>
        <p className="text-muted">One click, and your account is ready.</p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button className="w-full" busy={busy} onClick={() => void confirm()}>
        Confirm my email
      </Button>
    </CardPage>
  );
}
