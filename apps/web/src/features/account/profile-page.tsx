// A-01 Profile: own name and phone, email, and the name each lab prints.
// REQ-ACC-08, ACC-19, SEC-B-01.
import { updateMe } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { LockKeyhole } from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import type { MyLab } from '../../shared/lib/session.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { Badge, Card, ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { ChangeEmailDialog } from './change-email.js';
import { signatureQuery, useAccount } from './data.js';

export function AccountProfile() {
  const { me, labs, refreshMe, codeFirst } = useAccount();
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me) return null;
  const { user } = me;

  const change = async (): Promise<void> => {
    setError(null);
    try {
      await codeFirst('Changing your email asks for a fresh code first.');
      setChanging(true);
    } catch (e) {
      setError(actionError(e));
    }
  };

  return (
    <>
      <ProfileForm
        key={`${user.fullName}|${user.phone ?? ''}`}
        fullName={user.fullName}
        phone={user.phone ?? ''}
        onSaved={refreshMe}
      />
      <Card title="Email">
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 font-medium break-words">{user.email}</span>
          {user.emailVerified && <Badge tone="green">Confirmed</Badge>}
          <Button variant="secondary" className="ml-auto" onClick={() => void change()}>
            Change email
          </Button>
        </div>
        <p className="text-subtle">
          After a change, this address gets a link to undo it. The link works for 7 days.
        </p>
      </Card>
      {labs.length > 0 && (
        <Card title="Name on reports">
          {labs.map((lab) => (
            <ReportName key={lab.id} lab={lab} />
          ))}
        </Card>
      )}
      {changing && (
        <ChangeEmailDialog
          email={user.email}
          onClose={() => {
            setChanging(false);
          }}
        />
      )}
    </>
  );
}

function ProfileForm({
  fullName,
  phone,
  onSaved,
}: {
  readonly fullName: string;
  readonly phone: string;
  readonly onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(fullName);
  const [number, setNumber] = useState(phone);
  const [wrong, setWrong] = useState<{ fullName?: string; phone?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changes = {
    ...(name.trim() === fullName ? {} : { fullName: name.trim() }),
    ...(number.trim() === phone ? {} : { phone: number.trim() || null }),
  };
  const dirty = Object.keys(changes).length > 0;

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || !dirty) return;
    setError(null);
    if (!name.trim()) {
      setWrong({ fullName: 'Enter your full name.' });
      return;
    }
    setWrong({});
    setBusy(true);
    try {
      await call(updateMe, { body: changes });
      toast('Profile saved');
      await onSaved();
    } catch (e) {
      const on = (field: string): boolean =>
        isApiError(e, 'VALIDATION_FAILED') && e.fields.some((f) => f.pointer === `/body/${field}`);
      if (on('fullName')) setWrong({ fullName: 'Check your name.' });
      else if (on('phone')) {
        setWrong({
          phone: 'Enter a phone number. Digits and spaces only, with + in front if you like.',
        });
      } else setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Profile">
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field
          label="Full name"
          name="name"
          autoComplete="name"
          required
          maxLength={200}
          value={name}
          error={wrong.fullName}
          onChange={(e) => {
            setName(e.target.value);
            setWrong({});
          }}
        />
        <Field
          label="Phone"
          name="phone"
          type="tel"
          autoComplete="tel"
          maxLength={20}
          hint="Optional. Not used to sign in."
          value={number}
          error={wrong.phone}
          onChange={(e) => {
            setNumber(e.target.value);
            setWrong({});
          }}
        />
        <p className="text-subtle">Saved changes are logged.</p>
        <SaveRow
          dirty={dirty}
          busy={busy}
          onCancel={() => {
            setName(fullName);
            setNumber(phone);
            setWrong({});
          }}
        />
      </Card>
    </form>
  );
}

/** Set by the lab, so it is locked here (REQ-ACC-08). */
function ReportName({ lab }: { readonly lab: MyLab }) {
  const now = useQuery(signatureQuery(lab.id));
  const value = now.data
    ? [now.data.name, now.data.title].filter(Boolean).join(', ')
    : now.error
      ? 'Not available'
      : 'Loading…';
  return (
    <Field
      label={lab.name}
      value={value}
      disabled
      hint={now.error ? actionError(now.error) : 'Ask a Lab Admin there to change it.'}
      adornment={<LockKeyhole aria-hidden className="size-4 text-muted" />}
    />
  );
}
