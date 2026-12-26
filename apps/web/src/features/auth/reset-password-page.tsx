// P-07, screen 3: choose a new password with the link from the email. REQ-ACC-12, 13.
import { resetPassword } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { emailLink } from '../../shared/lib/email-link.js';
import { useTitle } from '../../shared/lib/hooks.js';
import { passwordProblem } from '../../shared/lib/password.js';
import { forgetData, signInNotice } from '../../shared/lib/session.js';
import { Button } from '../../shared/ui/button.js';
import { CardPage, ErrorNote } from '../../shared/ui/surface.js';
import { NewPassword } from '../../shared/ui/new-password.js';

export function ResetPasswordPage({ token }: { readonly token: string }) {
  useTitle('Choose a new password');
  const client = useQueryClient();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefused(null);
    setError(null);
    try {
      await call(resetPassword, { body: { token, password } });
      emailLink.set(null);
      // This browser's own session may have been one of those that just ended.
      forgetData(client);
      signInNotice.set({
        tone: 'good',
        text: 'Your new password is saved. Sign in with it.',
      });
      await navigate({ to: '/login', replace: true });
    } catch (e) {
      if (!isApiError(e)) setError('Something went wrong. Try again.');
      else if (e.code === 'TOKEN_INVALID') {
        emailLink.set(null);
        await navigate({ to: '/forgot-password', search: { link: 'expired' }, replace: true });
      } else {
        // The link still works after a refused password.
        const why = passwordProblem(e);
        if (why) setRefused(why);
        else setError(e.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <CardPage>
      <div>
        <h1 className="text-h1">Choose a new password</h1>
        <p className="text-muted">This ends every session you have open.</p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <NewPassword
          label="New password"
          value={password}
          onChange={(value) => {
            setPassword(value);
            setRefused(null);
          }}
          error={refused}
          mayHaveTwoStep
        />
        <Button type="submit" className="w-full" busy={busy} disabled={!password}>
          Save password
        </Button>
      </form>
    </CardPage>
  );
}
