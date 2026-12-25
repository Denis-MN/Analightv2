// Confirms an email address with the link from the email (P-05, REQ-ACC-06).
//
// It waits for a click. Mail scanners open links, and a page that confirmed by
// itself would let them use up the link. Confirming never signs anyone in (SEC-C-50).
import { verifyEmail } from '@labflow/contracts';
import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useTitle } from '../../shared/lib/hooks.js';
import { Button } from '../../shared/ui/button.js';
import { ButtonLink, CardPage, ErrorNote } from '../../shared/ui/surface.js';

export function VerifyEmailPage({ token }: { readonly token: string | null }) {
  useTitle('Confirm your email');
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
      await call(verifyEmail, { body: { token } });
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
          <h1 className="text-h1">This link no longer works</h1>
          <p className="text-muted">
            Links work once and last 24 hours. Sign in, and if your email still needs confirming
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
          <CircleCheck aria-hidden className="mb-3 size-8 text-badge-green-fg" />
          <h1 className="text-h1">Email confirmed</h1>
          <p className="text-muted">
            Sign in to continue. Joining a lab? Go back to the page with your invite, or open the
            invite email again.
          </p>
        </div>
        <ButtonLink to="/login">Sign in</ButtonLink>
      </CardPage>
    );
  }
  return (
    <CardPage>
      <div>
        <h1 className="text-h1">Confirm your email</h1>
        <p className="text-muted">Press the button to finish.</p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button className="w-full" busy={busy} onClick={() => void confirm()}>
        Confirm my email
      </Button>
    </CardPage>
  );
}
