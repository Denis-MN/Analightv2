// W-36 Result approval. REQ-SET-05, REQ-SET-09, REQ-LAB-08, REQ-LAB-11, REQ-LAB-15,
// REQ-LAB-09, REQ-ACC-16.
import {
  AMENDMENT_DAYS_MOST,
  roleLabel,
  updateApprovalPolicy,
  type ApprovalMode,
  type LocalRoleNames,
} from '@labflow/contracts';
import { Link } from '@tanstack/react-router';
import { Fragment, useId, useState, type SyntheticEvent } from 'react';
import { call } from '../../shared/lib/api.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Checkbox, Field, Switch } from '../../shared/ui/field.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { Card, QuietNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { approvalQuery, lastChanged, type ApprovalSettings } from './data.js';
import { DesignatedDoctor } from './designated-doctor.js';
import { useSave } from './save.js';

const MODES: Readonly<Record<ApprovalMode, string>> = {
  none: 'No separate approval',
  single: 'One approval',
  two_step: 'Two-step',
};
const DAYS = `Type a whole number from 1 to ${String(AMENDMENT_DAYS_MOST)}.`;

export function ApprovalForm({
  lab,
  names,
  saved,
  readOnly,
  onSaved,
}: {
  readonly lab: { readonly id: string; readonly slug: string };
  readonly names: LocalRoleNames;
  readonly saved: ApprovalSettings;
  readonly readOnly: boolean;
  /** Other parts of the app show what the steps mean for them. */
  readonly onSaved: () => Promise<void>;
}) {
  const id = useId();
  const [mode, setMode] = useState(saved.mode);
  const [twoPeople, setTwoPeople] = useState(saved.twoPeople);
  const [days, setDays] = useState(String(saved.amendmentDays));
  const [wrong, setWrong] = useState<string | null>(null);
  const { save, busy, problem } = useSave({
    queryKey: approvalQuery(lab.id).queryKey,
    onSaved,
    send: (body: { mode: ApprovalMode; twoPeople: boolean; amendmentDays: number }) =>
      withFreshCode(
        'Changing how results are approved needs a fresh code from your authenticator app.',
        () =>
          call(updateApprovalPolicy, {
            params: { labId: lab.id },
            body: { version: saved.version, ...body },
          }),
      ),
  });
  const technician = roleLabel('lab_technician', names);
  const manager = roleLabel('lab_manager', names);
  const doctor = roleLabel('pathologist', names);
  const either = saved.labManagerOn ? `${doctor} or ${manager}` : doctor;
  const optedIn = saved.doctor?.status === 'opted_in';
  const cards = [
    {
      mode: 'none',
      about: `The ${technician} releases results. Reports carry the ${technician} and your designated ${doctor}.`,
      steps: [`${technician} enters`, `${technician} releases`],
      off: !optedIn,
    },
    {
      mode: 'single',
      about: `A ${either} approves each result before it is released.`,
      steps: [`${technician} enters`, `${either} approves`],
      off: false,
    },
    {
      mode: 'two_step',
      about: `The ${manager} checks, then a ${doctor} approves. Best for labs with a quality officer.`,
      steps: [`${technician} enters`, `${manager} checks`, `${doctor} approves`],
      off: !saved.labManagerOn,
    },
  ] as const;
  const typed = days.trim();
  const dirty =
    mode !== saved.mode || twoPeople !== saved.twoPeople || typed !== String(saved.amendmentDays);

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || readOnly) return;
    const amendmentDays = /^\d{1,3}$/.test(typed) ? Number(typed) : 0;
    if (amendmentDays < 1 || amendmentDays > AMENDMENT_DAYS_MOST) {
      setWrong(DAYS);
      return;
    }
    const refused = await save({ mode, twoPeople, amendmentDays });
    if (refused.length > 0) setWrong(DAYS);
  };
  const changed = lastChanged(saved);
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Result approval">
        <p className="text-muted">Choose how results are checked before a report is released.</p>
        {problem}
        <fieldset className="flex flex-col gap-3">
          <legend className="sr-only">How results are checked</legend>
          {cards.map((c) => (
            <label
              key={c.mode}
              className="flex gap-3 rounded-md border-2 border-line p-4 has-checked:border-primary has-disabled:bg-sunken"
            >
              <input
                type="radio"
                name={id}
                value={c.mode}
                checked={mode === c.mode}
                disabled={readOnly || c.off}
                aria-labelledby={`${id}-${c.mode}`}
                aria-describedby={`${id}-${c.mode}-about`}
                className="mt-1 size-4 shrink-0 accent-primary"
                onChange={() => {
                  setMode(c.mode);
                }}
              />
              <span className="flex min-w-0 flex-col gap-2">
                <span id={`${id}-${c.mode}`} className="font-semibold">
                  {MODES[c.mode]}
                </span>
                <span id={`${id}-${c.mode}-about`} className="flex flex-col gap-2">
                  <span className="text-muted">{c.about}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {c.steps.map((s, i) => (
                      <Fragment key={s}>
                        {i > 0 && (
                          <span aria-hidden className="text-subtle">
                            →
                          </span>
                        )}
                        <span className="text-small rounded-full bg-badge-neutral-bg px-3 py-1 text-badge-neutral-fg">
                          {s}
                        </span>
                      </Fragment>
                    ))}
                  </span>
                  {c.off && c.mode === 'none' && (
                    <span className="text-badge-amber-fg">
                      Needs a designated {doctor} to opt in first.
                      {saved.doctor?.status !== 'ended' && ' None has yet.'}
                    </span>
                  )}
                  {c.off && c.mode === 'two_step' && (
                    <span className="text-badge-amber-fg">
                      Turn on the {manager} role first.{' '}
                      <Link
                        to="/l/$labSlug/settings/roles"
                        params={{ labSlug: lab.slug }}
                        className={textLink}
                      >
                        Open Roles
                      </Link>
                    </span>
                  )}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <QuietNote>
          A change applies to results entered after you save. Results already entered keep the steps
          they started with. Saving asks for your 6-digit code.
        </QuietNote>
        {saved.fellBack && (
          <>
            <WarnNote>
              Your designated {doctor}&apos;s opt-in ended, so your lab went back to One approval.
              Results that were not released yet wait for an approval.
            </WarnNote>
            {!readOnly && (
              <Button
                variant="secondary"
                className="self-start"
                disabled={busy || dirty}
                onClick={() =>
                  void save({
                    mode: saved.mode,
                    twoPeople: saved.twoPeople,
                    amendmentDays: saved.amendmentDays,
                  })
                }
              >
                Keep One approval
              </Button>
            )}
          </>
        )}
      </Card>
      <DesignatedDoctor
        labId={lab.id}
        saved={saved}
        role={doctor}
        readOnly={readOnly}
        onSaved={onSaved}
      />
      <Card title="Rules for every mode">
        <div className="max-w-md">
          <Field
            label="Amendment window (days)"
            inputMode="numeric"
            autoComplete="off"
            maxLength={3}
            value={days}
            disabled={readOnly}
            error={wrong}
            hint={`Days after release. After that, only someone who is both Lab Admin and ${doctor} can amend.`}
            onChange={(e) => {
              setDays(e.target.value);
              setWrong(null);
            }}
          />
        </div>
        <Switch
          label="Two-person rule"
          hint={
            mode === 'two_step'
              ? 'Always on in Two-step: three different people enter, check and approve.'
              : mode === 'none'
                ? 'Not used in No separate approval: whoever enters a result can release it.'
                : "The person who entered a result can't approve it."
          }
          checked={mode === 'two_step' || (mode === 'single' && twoPeople)}
          disabled={readOnly || mode !== 'single'}
          onChange={(e) => {
            setTwoPeople(e.target.checked);
          }}
        />
        <Checkbox
          label="Approvers can send results back for correction"
          hint="Always on."
          checked
          disabled
          readOnly
        />
      </Card>
      {!readOnly && (
        <SaveRow
          dirty={dirty}
          busy={busy}
          label="Save change"
          note={
            changed && saved.modeBefore !== null
              ? `${changed}, from ${MODES[saved.modeBefore]}`
              : changed
          }
          onCancel={() => {
            setMode(saved.mode);
            setTwoPeople(saved.twoPeople);
            setDays(String(saved.amendmentDays));
            setWrong(null);
          }}
        />
      )}
    </form>
  );
}
