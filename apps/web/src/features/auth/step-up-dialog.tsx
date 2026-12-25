// S-07: a fresh code for a high-risk action. REQ-ACC-16.
import { me as meRoute, stepUp } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useWait, waitLabel } from '../../shared/lib/hooks.js';
import { meQuery } from '../../shared/lib/session.js';
import { actionError, stepUpRequest } from '../../shared/lib/step-up.js';
import { useStore } from '../../shared/lib/store.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { Field } from '../../shared/ui/field.js';
import { ErrorNote } from '../../shared/ui/surface.js';

export function StepUpDialog() {
  const request = useStore(stepUpRequest);
  const me = useQuery(meQuery).data;
  // Leaving the lab leaves the question unanswered.
  useEffect(
    () => () => {
      stepUpRequest.get()?.cancel();
    },
    [],
  );
  if (!request) return null;
  return me?.user.mfaEnabled === false ? (
    <TurnOnFirst onClose={request.cancel} />
  ) : (
    <CodeDialog reason={request.reason} onDone={request.done} onClose={request.cancel} />
  );
}

function TurnOnFirst({ onClose }: { readonly onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <Dialog
      title="Turn on two-step sign in first"
      description="This action needs a code from an authenticator app, and your account doesn't have one yet."
      onClose={onClose}
    >
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => void navigate({ to: '/account/security/mfa' })}>Turn it on</Button>
      </div>
    </Dialog>
  );
}

function CodeDialog({
  reason,
  onDone,
  onClose,
}: {
  readonly reason: string;
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, wait] = useWait();
  const input = useRef<HTMLInputElement>(null);

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    // The dialog sits inside other forms in React's tree, not in the page.
    event.stopPropagation();
    if (busy || left > 0) return;
    setBusy(true);
    setError(null);
    try {
      const typed = code.trim();
      await call(stepUp, { body: backup ? { backupCode: typed } : { code: typed } });
      onDone();
    } catch (e) {
      setCode('');
      if (isApiError(e, 'MFA_CODE_INVALID', 'VALIDATION_FAILED')) {
        setError(
          backup
            ? "That backup code didn't work. Each one works once."
            : "That code didn't work. Codes change every 30 seconds.",
        );
        // Too many wrong codes end the session. This finds out, and then the
        // app goes to sign in from one place.
        await call(meRoute).catch(() => undefined);
      } else if (isApiError(e, 'RATE_LIMITED')) wait(e.retryAfter ?? 30);
      else setError(actionError(e));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Confirm it's you" description={reason} onClose={onClose}>
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <Field
          ref={input}
          label={backup ? 'Backup code' : 'Code'}
          name="code"
          inputMode={backup ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          className="text-center font-mono text-2xl font-medium"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <LinkButton
            onClick={() => {
              setBackup(!backup);
              setCode('');
              setError(null);
            }}
          >
            {backup ? 'Use your authenticator app' : 'Use a backup code'}
          </LinkButton>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={busy} disabled={left > 0 || !code.trim()}>
              {left > 0 ? waitLabel(left) : 'Confirm'}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
