// P-07, screens 1 and 2: ask for a reset link. REQ-ACC-13.
// The page says the same thing whether or not the address has an account.
import { forgotPassword } from '@labflow/contracts';
import { Link } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useTitle, useWait, waitLabel } from '../../shared/lib/hooks.js';
import { clock } from '../../shared/lib/idle.js';
import { Button } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { CardPage, ErrorNote, textLink } from '../../shared/ui/surface.js';
import { Captcha } from './captcha.js';

const RESEND_AFTER = 60;

export function ForgotPasswordPage({ badLink }: { readonly badLink: boolean }) {
  useTitle('Reset your password');
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(
    badLink ? 'That link has expired or was already used. Send a new one.' : null,
  );
  const [busy, setBusy] = useState(false);
  const [needsCaptcha, setNeedsCaptcha] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [blocked, block] = useWait();
  const [cooldown, coolDown] = useWait();

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || blocked > 0 || cooldown > 0) return;
    if (needsCaptcha && !captcha) {
      setError("Tick “I'm not a robot” first.");
      return;
    }
    const address = email.trim();
    setBusy(true);
    setError(null);
    try {
      await call(forgotPassword, { body: { email: address, ...(captcha ? { captcha } : {}) } });
      setSentTo(address);
      setNeedsCaptcha(false);
      coolDown(RESEND_AFTER);
    } catch (e) {
      if (!isApiError(e)) setError('Something went wrong. Try again.');
      else if (e.code === 'CAPTCHA_REQUIRED') {
        setNeedsCaptcha(true);
        setError("Tick “I'm not a robot”, then send again.");
      } else if (e.code === 'VALIDATION_FAILED') setError('Enter a full email address.');
      else if (e.code === 'RATE_LIMITED') {
        setError('Too many requests.');
        block(e.retryAfter ?? RESEND_AFTER);
      } else setError(e.message);
    } finally {
      // An answer works once.
      setCaptcha(null);
      setTries((n) => n + 1);
      setBusy(false);
    }
  };

  const robot = needsCaptcha && <Captcha key={tries} onSolved={setCaptcha} />;
  const back = (
    <Link to="/login" className={textLink}>
      Back to sign in
    </Link>
  );

  if (sentTo !== null) {
    return (
      <CardPage>
        <div role="status">
          <h1 className="text-h1">Check your email</h1>
          <p className="break-words text-muted">
            If an account exists for {sentTo}, we've sent a link to reset the password. It works
            once and lasts 30 minutes.
          </p>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <form className="flex flex-col gap-5" onSubmit={(e) => void submit(e)}>
          {robot}
          <Button
            type="submit"
            variant="secondary"
            className="w-full"
            busy={busy}
            disabled={blocked > 0 || cooldown > 0}
          >
            {blocked > 0
              ? waitLabel(blocked)
              : cooldown > 0
                ? `Resend in ${clock(cooldown)}`
                : 'Resend link'}
          </Button>
        </form>
        <p className="text-subtle">Can't find it? Look in your spam folder.</p>
        {back}
      </CardPage>
    );
  }
  return (
    <CardPage>
      <div>
        <h1 className="text-h1">Reset your password</h1>
        <p className="text-muted">We'll email you a link to choose a new one.</p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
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
        {robot}
        <Button
          type="submit"
          className="w-full"
          busy={busy}
          disabled={blocked > 0 || !email.trim()}
        >
          {blocked > 0 ? waitLabel(blocked) : 'Send reset link'}
        </Button>
      </form>
      {back}
    </CardPage>
  );
}
