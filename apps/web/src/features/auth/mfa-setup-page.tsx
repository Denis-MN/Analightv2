// O-07: turn on two-step sign in, then save the backup codes. REQ-ACC-15, 17.
import { mfaActivate, mfaEnroll } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useTitle, useWait, waitLabel } from '../../shared/lib/hooks.js';
import { Button } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { CardPage, ErrorNote } from '../../shared/ui/surface.js';
import { AuthenticatorKey, BackupCodes } from '../../shared/ui/authenticator.js';

export function MfaSetupPage({ returnTo }: { readonly returnTo: string | undefined }) {
  useTitle('Two-step sign in');
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const client = useQueryClient();
  const navigate = useNavigate();
  return (
    <CardPage width="max-w-[520px]">
      {codes ? (
        <BackupCodes
          codes={codes}
          onDone={() => {
            void client.invalidateQueries();
            void navigate({ to: returnTo ?? '/labs', replace: true, ignoreBlocker: true });
          }}
        />
      ) : (
        <TurnOn onCodes={setCodes} />
      )}
    </CardPage>
  );
}

function TurnOn({ onCodes }: { readonly onCodes: (codes: readonly string[]) => void }) {
  // Each call makes a new secret, so it runs once per visit and is never kept.
  const setup = useQuery({
    queryKey: ['mfa-setup'],
    queryFn: () => call(mfaEnroll),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
  });
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, wait] = useWait();

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || left > 0) return;
    setBusy(true);
    setError(null);
    try {
      onCodes((await call(mfaActivate, { body: { code: code.trim() } })).backupCodes);
    } catch (e) {
      setCode('');
      if (isApiError(e, 'MFA_CODE_INVALID', 'VALIDATION_FAILED')) {
        setError("That code didn't work. Check the time on your phone is correct.");
      } else if (isApiError(e)) {
        if (e.retryAfter !== null) wait(e.retryAfter);
        setError(e.message);
      } else setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div>
        <h1 className="text-h2">Turn on two-step sign in</h1>
        <p className="text-muted">
          Lab Admins and Auditors need it to open a working lab. Doctors set it up before their
          first approval. Everyone else can turn it on too.
        </p>
      </div>
      {setup.error && (
        <ErrorNote>
          {isApiError(setup.error) ? setup.error.message : 'Something went wrong. Try again.'}
        </ErrorNote>
      )}
      <ol className="flex list-decimal flex-col gap-2 pl-5">
        <li>Install an authenticator app on your phone.</li>
        <li>Scan this code with the app, or type the key.</li>
        <li>Type the 6 digit code the app shows.</li>
      </ol>
      <div className="flex min-h-[168px] flex-wrap items-center gap-5">
        {setup.data && <AuthenticatorKey qrImage={setup.data.qrImage} secret={setup.data.key} />}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <Field
          label="Code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          className="font-mono"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
          }}
        />
        <Button type="submit" busy={busy} disabled={left > 0 || !code.trim() || !setup.data}>
          {left > 0 ? waitLabel(left) : 'Turn on'}
        </Button>
      </form>
    </>
  );
}
