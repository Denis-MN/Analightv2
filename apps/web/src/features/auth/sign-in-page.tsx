// P-06: sign in, then a two-step code when it is on. REQ-ACC-12, 14, 15, 18.
import { login, mfaVerify, PRODUCT_NAME } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { call, isApiError, setCsrfToken } from '../../shared/lib/api.js';
import { useTitle, useWait, waitLabel } from '../../shared/lib/hooks.js';
import {
  endLocally,
  forgetData,
  meQuery,
  signInNotice,
  signOut,
} from '../../shared/lib/session.js';
import { useStore } from '../../shared/lib/store.js';
import { tellOtherTabs } from '../../shared/lib/tabs.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Checkbox, Field, PasswordField } from '../../shared/ui/field.js';
import { CardPage, ErrorNote, GoodNote, textLink } from '../../shared/ui/surface.js';
import { Captcha } from './captcha.js';

const WRONG = "That email and password don't match.";
const TRY_AGAIN = 'Something went wrong. Try again.';
const TOO_MANY = 'Too many wrong tries. Sign in again to continue.';

export function SignInPage({
  waitingForCode,
  returnTo,
}: {
  readonly waitingForCode: boolean;
  readonly returnTo: string | undefined;
}) {
  const [step, setStep] = useState<'password' | 'code'>(waitingForCode ? 'code' : 'password');
  const client = useQueryClient();
  const navigate = useNavigate();
  const done = (): void => {
    // A different person may have used this tab before.
    forgetData(client);
    signInNotice.set(null);
    tellOtherTabs({ kind: 'signed_in' });
    void navigate({ to: returnTo ?? '/labs', replace: true });
  };
  return step === 'password' ? (
    <PasswordStep
      onNext={(next) => {
        if (next === 'mfa') setStep('code');
        else done();
      }}
    />
  ) : (
    <CodeStep
      onDone={done}
      onBack={() => {
        setStep('password');
      }}
    />
  );
}

function PasswordStep({ onNext }: { readonly onNext: (next: 'mfa' | 'done') => void }) {
  useTitle('Sign in');
  const notice = useStore(signInNotice);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsCaptcha, setNeedsCaptcha] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [left, wait] = useWait();

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || left > 0) return;
    signInNotice.set(null);
    if (needsCaptcha && !captcha) {
      setError("Tick “I'm not a robot” first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const answer = await call(login, {
        body: {
          email: email.trim(),
          password,
          sharedComputer: shared,
          ...(captcha ? { captcha } : {}),
        },
      });
      setCsrfToken(answer.csrfToken);
      onNext(answer.next);
    } catch (e) {
      setCaptcha(null);
      setTries((n) => n + 1);
      if (!isApiError(e)) setError(TRY_AGAIN);
      else {
        if (e.captchaRequired || e.code === 'CAPTCHA_REQUIRED') setNeedsCaptcha(true);
        if (e.retryAfter !== null) wait(e.retryAfter);
        // An email that isn't one gets the same words as a wrong one.
        if (e.code === 'LOGIN_FAILED' || e.code === 'VALIDATION_FAILED') setError(WRONG);
        else if (e.code !== 'RATE_LIMITED') setError(e.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <CardPage below="Joining a team? Ask your Lab Admin to send you an invite.">
      <div>
        <h1 className="text-h1">Sign in</h1>
        <p className="text-muted">Use the email your lab invited you with.</p>
      </div>
      {error !== null ? (
        <ErrorNote>{error}</ErrorNote>
      ) : notice?.tone === 'good' ? (
        <GoodNote>{notice.text}</GoodNote>
      ) : (
        notice && <ErrorNote>{notice.text}</ErrorNote>
      )}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <Field
          label="Email"
          type="email"
          name="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
        <PasswordField
          label="Password"
          labelEnd={
            <Link to="/forgot-password" className={textLink}>
              Forgot password?
            </Link>
          }
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
        <Checkbox
          label="This is a shared computer"
          hint="Signs you out after 4 hours and never remembers you."
          checked={shared}
          onChange={(e) => {
            setShared(e.target.checked);
          }}
        />
        {needsCaptcha && <Captcha key={tries} onSolved={setCaptcha} />}
        <Button
          type="submit"
          className="w-full"
          busy={busy}
          disabled={left > 0 || !email || !password}
        >
          {left > 0 ? waitLabel(left) : 'Sign in'}
        </Button>
      </form>
    </CardPage>
  );
}

function CodeStep({
  onDone,
  onBack,
}: {
  readonly onDone: () => void;
  readonly onBack: () => void;
}) {
  useTitle('Enter your code');
  const client = useQueryClient();
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, wait] = useWait();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, [backup]);

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || left > 0) return;
    setBusy(true);
    setError(null);
    try {
      const typed = code.trim();
      const answer = await call(mfaVerify, {
        body: backup ? { backupCode: typed } : { code: typed },
        quiet: true,
      });
      setCsrfToken(answer.csrfToken);
      onDone();
    } catch (e) {
      setCode('');
      if (isApiError(e, 'MFA_CODE_INVALID', 'VALIDATION_FAILED', 'UNAUTHENTICATED')) {
        // After too many wrong codes the API ends the session.
        const me = await client.query({ ...meQuery, staleTime: 0 }).catch(() => undefined);
        if (me === null) {
          endLocally(client, TOO_MANY);
          onBack();
          return;
        }
        setError(
          backup
            ? "That backup code didn't work. Each one works once."
            : "That code didn't work. Codes change every 30 seconds.",
        );
      } else if (isApiError(e)) {
        if (e.retryAfter !== null) wait(e.retryAfter);
        if (e.code !== 'RATE_LIMITED') setError(e.message);
      } else setError(TRY_AGAIN);
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <CardPage>
      <div>
        <h1 className="text-h1">Enter your code</h1>
        <p className="text-muted">
          {backup
            ? 'Type one of the backup codes you saved. Each one works once.'
            : `Open your authenticator app and type the 6 digit code for ${PRODUCT_NAME}.`}
        </p>
      </div>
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
        <Button type="submit" className="w-full" busy={busy} disabled={left > 0 || !code.trim()}>
          {left > 0 ? waitLabel(left) : 'Verify'}
        </Button>
      </form>
      <div className="flex flex-wrap justify-between gap-2">
        <LinkButton
          onClick={() => {
            setBackup(!backup);
            setCode('');
            setError(null);
          }}
        >
          {backup ? 'Use your authenticator app instead' : 'Use a backup code instead'}
        </LinkButton>
        <LinkButton
          onClick={() => {
            signOut(client).then(onBack, () => {
              setError(TRY_AGAIN);
            });
          }}
        >
          Cancel
        </LinkButton>
      </div>
      <p className="text-subtle">
        Lost your phone and your backup codes? Contact {PRODUCT_NAME} support. Your Lab Admin can't
        reset this for you.
      </p>
    </CardPage>
  );
}
