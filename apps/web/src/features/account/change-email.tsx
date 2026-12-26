// A-01 Change email. The answer is the same whether or not the address can be
// used, so nobody learns who has an account. REQ-ACC-08, SEC-B-32.
import { requestEmailChange } from '@labflow/contracts';
import { useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { passwordProblem } from '../../shared/lib/password.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { Field, PasswordField } from '../../shared/ui/field.js';
import { ErrorNote } from '../../shared/ui/surface.js';

const REASON = 'Changing your email asks for a fresh code first.';

export function ChangeEmailDialog({
  email,
  onClose,
}: {
  readonly email: string;
  readonly onClose: () => void;
}) {
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [wrongEmail, setWrongEmail] = useState<string | null>(null);
  const [wrongPassword, setWrongPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setWrongPassword(null);
    if (newEmail.trim().toLowerCase() === email.toLowerCase()) {
      setWrongEmail('This is your address already.');
      return;
    }
    setBusy(true);
    try {
      const body = { newEmail: newEmail.trim(), currentPassword: password };
      await withFreshCode(REASON, () => call(requestEmailChange, { body }));
      setPassword('');
      setSent(true);
    } catch (e) {
      if (!isApiError(e)) setError(actionError(e));
      else if (e.code === 'VALIDATION_FAILED') setWrongEmail('Enter a full email address.');
      else if (e.code === 'PASSWORD_REJECTED') {
        setWrongPassword(passwordProblem(e, 'currentPassword') ?? e.message);
      } else if (e.code === 'RATE_LIMITED') {
        setError("You've asked too many times. Try again in an hour.");
      } else setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Dialog title="Check your new inbox" onClose={onClose}>
        <p role="status" className="break-words">
          If that address can be used, we sent it a link. Open it while signed in to finish. Until
          then, keep signing in with {email}.
        </p>
        <Button className="self-end" onClick={onClose}>
          Done
        </Button>
      </Dialog>
    );
  }
  return (
    <Dialog title="Change email" onClose={onClose}>
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <Field
          label="New email"
          name="new-email"
          type="email"
          autoComplete="email"
          required
          maxLength={254}
          value={newEmail}
          error={wrongEmail}
          onChange={(e) => {
            setNewEmail(e.target.value);
            setWrongEmail(null);
          }}
        />
        <PasswordField
          label="Current password"
          name="current-password"
          autoComplete="current-password"
          required
          maxLength={256}
          value={password}
          error={wrongPassword}
          onChange={(e) => {
            setPassword(e.target.value);
            setWrongPassword(null);
          }}
        />
        <ul className="flex list-disc flex-col gap-1 pl-5 text-muted">
          <li>The new address gets a link. It works once, for 24 hours, while you're signed in.</li>
          <li>Your current address gets a link to undo the change. It works for 7 days.</li>
          <li>A new request replaces the last one.</li>
        </ul>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!newEmail.trim() || !password}>
            Send link
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
