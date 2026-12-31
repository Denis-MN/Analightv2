// A-01 Sign in and security: password, two-step sign in, backup codes.
// REQ-ACC-12, 15, 16, 17.
import {
  changePassword,
  confirmMoveMfa,
  MFA_ROLES,
  moveMfa,
  newBackupCodes,
  turnOffMfa,
  type AnswerOf,
  PRODUCT_NAME,
} from '@labflow/contracts';
import { useNavigate } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useWait, waitLabel } from '../../shared/lib/hooks.js';
import { passwordProblem } from '../../shared/lib/password.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { Field, PasswordField } from '../../shared/ui/field.js';
import { Badge, Card, ErrorNote, QuietNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { AuthenticatorKey, BackupCodes } from '../../shared/ui/authenticator.js';
import { NewPassword } from '../../shared/ui/new-password.js';
import { dayText, useAccount } from './data.js';

const MOVE_REASON =
  'Moving two-step sign in needs a fresh code from your current app, or a backup code.';
const FEW_CODES = 3;

type NewPhone = AnswerOf<typeof moveMfa>;

export function AccountSecurity() {
  const { me, labs, refreshMe, codeFirst } = useAccount();
  const navigate = useNavigate();
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const [phone, setPhone] = useState<NewPhone | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  const { user } = me;

  // One at a time on the page: a new phone, then its codes, then back here.
  if (codes) {
    return (
      <section className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <BackupCodes
          codes={codes}
          heading="h2"
          onDone={() => {
            setCodes(null);
          }}
        />
      </section>
    );
  }
  const show = (next: readonly string[]): void => {
    setPhone(null);
    setCodes(next);
    void refreshMe();
  };
  if (phone) {
    return (
      <NewPhoneCard
        phone={phone}
        onCodes={show}
        onCancel={() => {
          setPhone(null);
        }}
      />
    );
  }

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };
  const needed = labs.some((l) => l.roles.some((r) => MFA_ROLES.includes(r)));

  return (
    <>
      <PasswordCard twoStep={user.mfaEnabled} />
      <Card
        title="Two-step sign in"
        end={
          <Badge tone={user.mfaEnabled ? 'green' : 'amber'}>{user.mfaEnabled ? 'On' : 'Off'}</Badge>
        }
      >
        {error && <ErrorNote>{error}</ErrorNote>}
        {user.mfaEnabled ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p>
                Authenticator app
                {user.mfaEnabledAt && `, set up ${dayText(user.mfaEnabledAt)}`}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setPhone(await withFreshCode(MOVE_REASON, () => call(moveMfa)));
                    })
                  }
                >
                  Move to a new phone
                </Button>
                {!needed && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await codeFirst('Turning off two-step sign in needs a fresh code.');
                        setTurningOff(true);
                      })
                    }
                  >
                    Turn off
                  </Button>
                )}
              </div>
            </div>
            {needed && (
              <p className="text-subtle">
                Lab Admins, Doctors and Auditors need two-step sign in, so you can't turn it off.
              </p>
            )}
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted">Your password alone protects your account.</p>
            <Button
              onClick={() =>
                void navigate({
                  to: '/account/security/mfa',
                  search: { returnTo: '/account/security' },
                })
              }
            >
              Turn on
            </Button>
          </div>
        )}
      </Card>
      {user.mfaEnabled && (
        <Card
          title="Backup codes"
          end={
            <Badge tone={user.backupCodesLeft <= FEW_CODES ? 'amber' : 'neutral'}>
              {user.backupCodesLeft} of 8 left
            </Badge>
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted">
              Use one if you lose your phone. New codes stop the old ones at once.
            </p>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const made = await withFreshCode(
                    'Making new backup codes needs a fresh code.',
                    () => call(newBackupCodes),
                  );
                  show(made.backupCodes);
                })
              }
            >
              Make new codes
            </Button>
          </div>
        </Card>
      )}
      <QuietNote>
        Lost your phone and your backup codes? Only {PRODUCT_NAME} support can reset two-step sign
        in, after checking it's you. Your Lab Admin can't.
      </QuietNote>
      {turningOff && (
        <TurnOffDialog
          onDone={() => {
            setTurningOff(false);
            toast('Two-step sign in is off');
            void refreshMe();
          }}
          onClose={() => {
            setTurningOff(false);
          }}
        />
      )}
    </>
  );
}

function PasswordCard({ twoStep }: { readonly twoStep: boolean }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [wrongCurrent, setWrongCurrent] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, wait] = useWait();

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || left > 0) return;
    setBusy(true);
    setError(null);
    setWrongCurrent(null);
    setRefused(null);
    try {
      await call(changePassword, { body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      toast('Password saved. Your other devices are signed out.');
    } catch (e) {
      const why = isApiError(e) ? passwordProblem(e, 'currentPassword') : null;
      const refusedFor = isApiError(e) ? passwordProblem(e, 'newPassword') : null;
      setWrongCurrent(why);
      setRefused(refusedFor);
      if (why === null && refusedFor === null) setError(actionError(e));
      if (isApiError(e, 'RATE_LIMITED')) wait(e.retryAfter ?? 30);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Password">
        {error && <ErrorNote>{error}</ErrorNote>}
        <PasswordField
          label="Current password"
          name="current-password"
          autoComplete="current-password"
          required
          maxLength={256}
          value={current}
          error={wrongCurrent}
          onChange={(e) => {
            setCurrent(e.target.value);
            setWrongCurrent(null);
          }}
        />
        <NewPassword
          label="New password"
          value={next}
          error={refused}
          mayHaveTwoStep={twoStep}
          onChange={(value) => {
            setNext(value);
            setRefused(null);
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-subtle">Saving signs you out on your other devices.</p>
          <Button type="submit" busy={busy} disabled={left > 0 || !current || !next}>
            {left > 0 ? waitLabel(left) : 'Save password'}
          </Button>
        </div>
      </Card>
    </form>
  );
}

/** The old phone keeps working until this one gives a code. */
function NewPhoneCard({
  phone,
  onCodes,
  onCancel,
}: {
  readonly phone: NewPhone;
  readonly onCodes: (codes: readonly string[]) => void;
  readonly onCancel: () => void;
}) {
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
      const body = { code: code.trim() };
      onCodes((await withFreshCode(MOVE_REASON, () => call(confirmMoveMfa, { body }))).backupCodes);
    } catch (e) {
      setCode('');
      if (isApiError(e, 'MFA_CODE_INVALID', 'VALIDATION_FAILED')) {
        setError("That code didn't work. Use the code from your new phone.");
      } else {
        if (isApiError(e, 'RATE_LIMITED')) wait(e.retryAfter ?? 30);
        setError(actionError(e));
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Move to a new phone">
      <p className="text-muted">
        Your old phone works until you finish, within 15 minutes. Then it stops, you get new backup
        codes, and your other devices are signed out.
      </p>
      <ol className="flex list-decimal flex-col gap-2 pl-5">
        <li>Install an authenticator app on your new phone.</li>
        <li>Scan this code with the app, or type the key.</li>
        <li>Type the 6 digit code the app shows.</li>
      </ol>
      <div className="flex flex-wrap items-center gap-5">
        <AuthenticatorKey qrImage={phone.qrImage} secret={phone.key} />
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <Field
          label="Code from your new phone"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          className="font-mono"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
          }}
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={left > 0 || !code.trim()}>
            {left > 0 ? waitLabel(left) : 'Move'}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function TurnOffDialog({
  onDone,
  onClose,
}: {
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [wrong, setWrong] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setWrong(null);
    try {
      const body = { currentPassword: password };
      await withFreshCode('Turning off two-step sign in needs a fresh code.', () =>
        call(turnOffMfa, { body }),
      );
      onDone();
    } catch (e) {
      const field = isApiError(e, 'PASSWORD_REJECTED') ? e.fields[0] : undefined;
      if (field?.code === 'wrong_password') setWrong(field.message);
      else if (field) {
        // Right, but not strong enough to protect the account alone (REQ-ACC-12).
        setError(
          'Your password is too weak on its own. Change it to one with at least 15 characters first, then turn this off.',
        );
      } else setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Turn off two-step sign in?"
      description="Only your password will protect your account. Your backup codes stop and your other devices are signed out."
      onClose={onClose}
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <PasswordField
          label="Current password"
          name="current-password"
          autoComplete="current-password"
          required
          maxLength={256}
          value={password}
          error={wrong}
          onChange={(e) => {
            setPassword(e.target.value);
            setWrong(null);
          }}
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy} disabled={!password}>
            Turn off
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
