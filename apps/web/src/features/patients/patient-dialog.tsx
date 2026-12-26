// W-03: registering a patient, and editing one. REQ-PAT-01, 02, 03, D-35, D-105.
// What is typed lives here, not in the parts below, so it survives the lock of a
// shared computer. Everything loaded doesn't (SEC-C-51).
import {
  registerPatient,
  updatePatient,
  type AnswerOf,
  type patientFormInfo,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { ConfirmDialog, Dialog } from '../../shared/ui/dialog.js';
import { Checkbox } from '../../shared/ui/field.js';
import { NoticeText } from '../../shared/ui/notice.js';
import { ErrorNote, QuietNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import {
  dayLabel,
  formInfoQuery,
  patientQuery,
  patientsKey,
  type ActiveLab,
  type Patient,
} from './data.js';
import { PatientFields } from './fields.js';
import {
  changesBetween,
  check,
  EMPTY,
  ERROR_TEXT,
  fieldAt,
  formOf,
  type Details,
  type FormErrors,
  type PatientForm,
} from './form.js';
import { SimilarPatients } from './similar.js';

/** The frame both dialogs share. Asks before typed work is lost. */
function FormDialog({
  title,
  description,
  dirty,
  busy,
  problem,
  submitLabel,
  errors,
  onSubmit,
  onClose,
  children,
}: {
  readonly title: string;
  readonly description: ReactNode;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly problem: string | null;
  /** null: there is nothing to save yet. */
  readonly submitLabel: string | null;
  readonly errors: FormErrors;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // To the first field that needs work.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid=true],[data-wrong=true]')?.focus();
  }, [errors]);
  const close = (): void => {
    if (busy) return;
    if (dirty) setAsking(true);
    else onClose();
  };
  return (
    <Dialog title={title} description={description} place="form" onClose={close}>
      <form
        ref={form}
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event: SyntheticEvent) => {
          event.preventDefault();
          if (!busy) onSubmit();
        }}
      >
        {children}
        {problem && <ErrorNote>{problem}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={close}>
            Cancel
          </Button>
          {submitLabel && (
            <Button type="submit" busy={busy}>
              {submitLabel}
            </Button>
          )}
        </div>
      </form>
      {asking && (
        <ConfirmDialog
          title="Leave without saving?"
          text="What you typed is not saved yet."
          confirm="Leave"
          cancel="Keep typing"
          danger
          onConfirm={onClose}
          onCancel={() => {
            setAsking(false);
          }}
        />
      )}
    </Dialog>
  );
}

/** One save at a time. The fields the API refuses are marked, the rest is said below. */
function useSaving() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const run = async (save: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await save();
    } catch (error) {
      const found: FormErrors = {};
      for (const e of isApiError(error, 'VALIDATION_FAILED') ? error.fields : []) {
        const field = fieldAt(e.pointer.replace('/body/', ''));
        if (field) found[field] = field === 'born' && e.message ? e.message : ERROR_TEXT[field];
      }
      if (Object.keys(found).length > 0) setErrors(found);
      else setProblem(actionError(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, errors, setErrors, run };
}

const without = (errors: FormErrors, change: Partial<PatientForm>): FormErrors => {
  // Any change to the birth or the next of kin may answer the other's error.
  const names = Object.keys(change);
  if (names.includes('bornUnknown')) names.push('born', 'age');
  if (names.some((n) => n.startsWith('kin'))) names.push('kinName', 'kinRelation', 'kinPhone');
  if (names.includes('idType')) names.push('idNumber');
  return Object.fromEntries(Object.entries(errors).filter(([name]) => !names.includes(name)));
};

/** Why nobody can be registered yet, shown in place of the form (W-03). */
function notYet({ lab }: ActiveLab, info: AnswerOf<typeof patientFormInfo> | undefined) {
  if (lab.status !== 'active') {
    return {
      text: "This lab's licence is still being checked. Real patients can be registered once it's verified.",
    };
  }
  if (info?.nextNumber === null) {
    return {
      text: 'A Lab Admin has to choose the patient ID prefix first, in Lab settings, Numbering.',
      to: '/l/$labSlug/settings/numbering',
      label: 'Open Numbering',
    } as const;
  }
  if (info?.notice === null) {
    return {
      text: 'A Lab Admin has to publish the privacy notice first, in Lab settings, Privacy notice.',
      to: '/l/$labSlug/settings/privacy',
      label: 'Open Privacy notice',
    } as const;
  }
  return null;
}

export function RegisterDialog({
  active,
  onClose,
}: {
  readonly active: ActiveLab;
  readonly onClose: () => void;
}) {
  const { lab } = active;
  const client = useQueryClient();
  const cleared = useCleared();
  const [form, setForm] = useState(EMPTY);
  /** The number of the version they were given. */
  const [given, setGiven] = useState<number | null>(null);
  const [notGiven, setNotGiven] = useState(false);
  const [reading, setReading] = useState(false);
  const [newNotice, setNewNotice] = useState(false);
  const { busy, problem, errors, setErrors, run } = useSaving();
  const info = useQuery({ ...formInfoQuery(lab.id), enabled: !cleared });
  const last = useRef({ body: '', key: '' });
  const notice = info.data?.notice ?? null;
  // A new version needs a new yes.
  const agreed = notice !== null && given === notice.number;

  const send = async (details: Details, privacyNotice: number): Promise<void> => {
    const body = { ...details, privacyNotice };
    // The same details sent again are the same registration, so a lost answer
    // can't make two patients.
    const same = JSON.stringify(body);
    if (last.current.body !== same) last.current = { body: same, key: crypto.randomUUID() };
    try {
      const { patientNumber } = await call(registerPatient, {
        params: { labId: lab.id },
        body,
        idempotencyKey: last.current.key,
      });
      toast(`Registered. The patient ID is ${patientNumber}`);
      onClose();
      void client.invalidateQueries({ queryKey: patientsKey(lab.id) });
    } catch (error) {
      if (isApiError(error, 'PRIVACY_NOTICE_CHANGED')) {
        setGiven(null);
        setNewNotice(true);
        await client.invalidateQueries({ queryKey: formInfoQuery(lab.id).queryKey });
        return;
      }
      throw error;
    }
  };
  const submit = (): void => {
    const checked = check(form);
    setNotGiven(!agreed);
    if (agreed) setNewNotice(false);
    setErrors(checked.ok ? {} : checked.errors);
    if (checked.ok && agreed) void run(() => send(checked.details, notice.number));
  };

  if (cleared) return null;
  const next = info.data?.nextNumber ?? null;
  const missing = notYet(active, info.data);
  const ready = info.data !== undefined && missing === null;
  return (
    <FormDialog
      title="Register patient"
      description={
        next &&
        !missing && (
          <>
            Patient ID is given when you save: next is <span className="font-mono">{next}</span>
          </>
        )
      }
      dirty={JSON.stringify(form) !== JSON.stringify(EMPTY)}
      busy={busy}
      problem={problem ?? (info.error && !info.data ? actionError(info.error) : null)}
      submitLabel={ready ? 'Register' : null}
      errors={errors}
      onSubmit={submit}
      onClose={onClose}
    >
      {missing && (
        <>
          <QuietNote>{missing.text}</QuietNote>
          {missing.to && active.permissions.includes('settings.manage') && (
            <Link
              to={missing.to}
              params={{ labSlug: lab.slug }}
              className={`${textLink} self-start`}
            >
              {missing.label}
            </Link>
          )}
        </>
      )}
      {!missing && !info.data && !info.error && (
        <p role="status" className="text-muted">
          Loading…
        </p>
      )}
      {ready && (
        <>
          <PatientFields
            form={form}
            errors={errors}
            onChange={(change) => {
              setForm((now) => ({ ...now, ...change }));
              setErrors((now) => without(now, change));
            }}
            similar={<SimilarPatients lab={lab} form={form} onLeave={onClose} />}
          />
          {newNotice && (
            <div role="alert">
              <WarnNote>
                The privacy notice was just updated. Give the patient the new one, then save again.
              </WarnNote>
            </div>
          )}
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-line-strong p-4">
            <Checkbox
              label="Patient was given the lab's privacy notice"
              hint={
                notice
                  ? `Version ${String(notice.number)}, ${dayLabel(notice.publishedAt)}`
                  : undefined
              }
              error={
                notGiven && !agreed ? 'Confirm the patient was given the privacy notice' : null
              }
              checked={agreed}
              onChange={(e) => {
                setGiven(e.target.checked ? (notice?.number ?? null) : null);
              }}
            />
            <LinkButton
              onClick={() => {
                setReading(true);
              }}
            >
              View notice
            </LinkButton>
          </div>
        </>
      )}
      {reading && notice && (
        <Dialog
          place="side"
          title="Privacy notice"
          description={`${lab.name}, version ${String(notice.number)}`}
          onClose={() => {
            setReading(false);
          }}
        >
          <NoticeText sections={notice.sections} />
        </Dialog>
      )}
    </FormDialog>
  );
}

/** Holds only what was changed, on top of the loaded record. */
export function EditDialog({
  lab,
  patient,
  onClose,
}: {
  readonly lab: ActiveLab['lab'];
  /** undefined while a locked shared computer has let go of it. */
  readonly patient: Patient | undefined;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const [typed, setTyped] = useState<Partial<PatientForm>>({});
  const { busy, problem, errors, setErrors, run } = useSaving();
  if (!patient) return null;

  const saved = formOf(patient);
  const form: PatientForm = { ...saved, ...typed };
  const before = check(saved);
  const differs = (...names: (keyof PatientForm)[]) => names.some((n) => form[n] !== saved[n]);
  const { queryKey } = patientQuery(lab.id, patient.id);

  const submit = (): void => {
    const checked = check(form);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    const changes = before.ok ? changesBetween(before.details, checked.details) : checked.details;
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    void run(async () => {
      try {
        const now = await call(updatePatient, {
          params: { labId: lab.id, patientId: patient.id },
          body: { ...changes, version: patient.version },
        });
        client.setQueryData(queryKey, now);
        void client.invalidateQueries({ queryKey: [...patientsKey(lab.id), 'search'] });
        toast('Patient details saved');
        onClose();
      } catch (error) {
        // Someone else saved first. What was typed stays, on top of their changes.
        if (isApiError(error, 'VERSION_CONFLICT', 'PATIENT_STATE_CONFLICT')) {
          await client.invalidateQueries({ queryKey, exact: true });
        }
        throw error;
      }
    });
  };
  const { number, givenAt } = patient.privacyNotice;
  return (
    <FormDialog
      title="Edit patient"
      description={
        <>
          Patient ID <span className="font-mono">{patient.patientNumber}</span>
        </>
      }
      dirty={Object.keys(typed).length > 0 && differs(...(Object.keys(saved) as []))}
      busy={busy}
      problem={problem}
      submitLabel="Save"
      errors={errors}
      onSubmit={submit}
      onClose={onClose}
    >
      <PatientFields
        form={form}
        errors={errors}
        onChange={(change) => {
          setTyped((now) => ({ ...now, ...change }));
          setErrors((now) => without(now, change));
        }}
        similar={<SimilarPatients lab={lab} form={form} patient={patient} onLeave={onClose} />}
      />
      {differs('sex', 'born', 'bornUnknown', 'age', 'ageUnit') && (
        <QuietNote>
          Reference ranges on new results will use the new details. Released reports don't change.
        </QuietNote>
      )}
      <p className="text-muted">
        Privacy notice given, version {number}, {dayLabel(givenAt)}
      </p>
    </FormDialog>
  );
}
