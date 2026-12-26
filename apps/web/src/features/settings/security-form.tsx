// W-26 Security. REQ-SET-08, REQ-ACC-18, SEC-B-17.
import { IDLE_MINUTES, updateSecuritySettings } from '@labflow/contracts';
import { Link } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';
import { call } from '../../shared/lib/api.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { Checkbox, SelectField } from '../../shared/ui/field.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { Card, textLink, WarnNote } from '../../shared/ui/surface.js';
import { lastChanged, securityQuery, type SecuritySettings } from './data.js';
import { useSave } from './save.js';

type Minutes = (typeof IDLE_MINUTES)[number];
const RECOMMENDED: Minutes = 15;
const choice = (value: number): Minutes => IDLE_MINUTES.find((m) => m === value) ?? RECOMMENDED;

export function SecurityForm({
  lab,
  saved,
  readOnly,
  onSaved,
}: {
  readonly lab: { readonly id: string; readonly slug: string };
  readonly saved: SecuritySettings;
  readonly readOnly: boolean;
  /** The time before the lock may have changed for this session too. */
  readonly onSaved: () => Promise<void>;
}) {
  const [minutes, setMinutes] = useState(choice(saved.idleMinutes));
  const [everyone, setEveryone] = useState(saved.requireMfa);
  const { save, busy, problem } = useSave({
    queryKey: securityQuery(lab.id).queryKey,
    send: (body: { idleMinutes: Minutes; requireMfa: boolean }) =>
      withFreshCode(
        'Changing security settings needs a fresh code from your authenticator app.',
        () =>
          call(updateSecuritySettings, {
            params: { labId: lab.id },
            body: { version: saved.version, ...body },
          }),
      ),
    onSaved,
  });

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || readOnly) return;
    await save({ idleMinutes: minutes, requireMfa: everyone });
  };
  const { staff, withoutMfa } = saved;
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Security">
        {problem}
        <SelectField
          label="Lock after inactivity"
          hint="A shorter time starts at once. A longer one starts when each person next signs in."
          disabled={readOnly}
          value={minutes}
          options={IDLE_MINUTES.map((m) => ({
            value: String(m),
            label: `${String(m)} minutes${m === RECOMMENDED ? ' (recommended)' : ''}`,
          }))}
          onChange={(e) => {
            setMinutes(choice(Number(e.target.value)));
          }}
        />
        <Checkbox
          role="switch"
          label="Require two-step sign in for all staff"
          hint="Lab Admins and Doctors always need it."
          disabled={readOnly}
          checked={everyone}
          onChange={(e) => {
            setEveryone(e.target.checked);
          }}
        />
        {withoutMfa > 0 && (
          <WarnNote>
            {withoutMfa} of {staff} staff {withoutMfa === 1 ? "hasn't" : "haven't"} set up two-step
            sign in.{' '}
            {saved.requireMfa
              ? 'They set it up before they can open this lab.'
              : 'If you turn this on, they set it up before they can open this lab again.'}{' '}
            <Link
              to="/l/$labSlug/staff"
              params={{ labSlug: lab.slug }}
              search={{ twoStep: 'off' }}
              className={textLink}
            >
              See who
            </Link>
          </WarnNote>
        )}
      </Card>
      {!readOnly && (
        <SaveRow
          dirty={minutes !== choice(saved.idleMinutes) || everyone !== saved.requireMfa}
          busy={busy}
          note={lastChanged(saved)}
          onCancel={() => {
            setMinutes(choice(saved.idleMinutes));
            setEveryone(saved.requireMfa);
          }}
        />
      )}
    </form>
  );
}
