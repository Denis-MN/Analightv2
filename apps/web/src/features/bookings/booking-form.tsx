// New booking, and changing one (W-05). REQ-PAT-07. What is typed lives on the
// page, so it survives the lock of a shared computer. The patient is kept as an
// id: the name is loaded, and goes when the screen locks (SEC-C-51).
import type { createBooking, SentBodyOf } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useCleared, useSettled } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Field, TextArea } from '../../shared/ui/field.js';
import { PickField } from '../../shared/ui/pick-field.js';
import { ErrorNote, textLink } from '../../shared/ui/surface.js';
import { catalogueQuery, find, priceLabel } from '../../shared/data/catalogue.js';
import {
  ageLabel,
  patientQuery,
  phoneLabel,
  searchQuery,
  type ActiveLab,
} from '../../shared/data/patients.js';
import { sumOf } from '../../shared/data/bookings.js';

export interface BookingForm {
  readonly patientId: string | null;
  readonly date: string;
  readonly time: string;
  readonly tests: readonly string[];
  readonly notes: string;
}
export type BookingErrors = Partial<Record<keyof BookingForm, string>>;
export const EMPTY: BookingForm = { patientId: null, date: '', time: '', tests: [], notes: '' };
const FIELDS = ['patientId', 'date', 'time', 'tests', 'notes'] as const;
const MOST_TESTS = 50;

type Sent = SentBodyOf<typeof createBooking>;
export function check(
  form: BookingForm,
):
  | { readonly ok: true; readonly body: Sent }
  | { readonly ok: false; readonly errors: BookingErrors } {
  const { patientId, date, time, tests } = form;
  const notes = form.notes.trim();
  if (patientId === null || date === '' || time === '') {
    return {
      ok: false,
      errors: {
        ...(patientId === null ? { patientId: 'Pick a patient.' } : {}),
        ...(date === '' ? { date: 'Pick a date.' } : {}),
        ...(time === '' ? { time: 'Pick a time.' } : {}),
      },
    };
  }
  return {
    ok: true,
    body: { patientId, date, time, tests: [...tests], notes: notes === '' ? null : notes },
  };
}

/** What the API refused, by field. */
export function errorsFrom(
  refused: readonly { readonly pointer: string; readonly message?: string | undefined }[],
): BookingErrors {
  const found: BookingErrors = {};
  for (const { pointer, message } of refused) {
    const field = FIELDS.find((f) => pointer.split('/')[2] === f);
    if (field) found[field] = message ?? 'Check this.';
  }
  return found;
}

export function BookingCard({
  lab,
  form,
  errors,
  changing,
  busy,
  problem,
  today,
  cardRef,
  onChange,
  onSubmit,
  onClear,
}: {
  readonly lab: ActiveLab['lab'];
  readonly form: BookingForm;
  readonly errors: BookingErrors;
  /** A booking that exists. Whose it is can't change. */
  readonly changing: boolean;
  readonly busy: boolean;
  readonly problem: string | null;
  readonly today: string | undefined;
  readonly cardRef: RefObject<HTMLFormElement | null>;
  readonly onChange: (change: Partial<BookingForm>) => void;
  readonly onSubmit: () => void;
  readonly onClear: () => void;
}) {
  // To the first field that needs work, once for each try.
  const tried = useRef(false);
  useEffect(() => {
    if (!tried.current) return;
    const wrong = cardRef.current?.querySelector<HTMLElement>('[aria-invalid=true]');
    if (!wrong) return;
    tried.current = false;
    wrong.focus();
  }, [errors, cardRef]);
  return (
    <form
      ref={cardRef}
      noValidate
      aria-label={changing ? 'Change booking' : 'New booking'}
      className="flex min-w-0 flex-col gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        tried.current = true;
        onSubmit();
      }}
    >
      <h2 className="text-h3">{changing ? 'Change booking' : 'New booking'}</h2>
      {form.patientId === null ? (
        <FindPatient
          lab={lab}
          error={errors.patientId}
          onPick={(patientId) => {
            onChange({ patientId });
          }}
        />
      ) : (
        <Picked
          labId={lab.id}
          patientId={form.patientId}
          error={errors.patientId}
          onRemove={
            changing
              ? null
              : () => {
                  onChange({ patientId: null });
                }
          }
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field
          label="Date"
          type="date"
          min={today}
          value={form.date}
          error={errors.date}
          onChange={(e) => {
            onChange({ date: e.target.value });
          }}
        />
        <Field
          label="Time"
          type="time"
          value={form.time}
          error={errors.time}
          onChange={(e) => {
            onChange({ time: e.target.value });
          }}
        />
      </div>
      <Tests
        lab={lab}
        tests={form.tests}
        error={errors.tests}
        onChange={(tests) => {
          onChange({ tests });
        }}
      />
      <TextArea
        label="Notes"
        rows={3}
        maxLength={500}
        value={form.notes}
        error={errors.notes}
        onChange={(e) => {
          onChange({ notes: e.target.value });
        }}
      />
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClear}>
          {changing ? 'Cancel' : 'Clear'}
        </Button>
        <Button type="submit" busy={busy}>
          {changing ? 'Save changes' : 'Save booking'}
        </Button>
      </div>
    </form>
  );
}

function FindPatient({
  lab,
  error,
  onPick,
}: {
  readonly lab: ActiveLab['lab'];
  readonly error: string | undefined;
  readonly onPick: (id: string) => void;
}) {
  const cleared = useCleared();
  const [typed, setTyped] = useState('');
  const term = useSettled(typed.trim());
  // Two characters or more: every search counts toward the hourly limit (SEC-C-71).
  const asking = term.length > 1 && term === typed.trim() && !cleared;
  const found = useQuery({
    ...searchQuery(lab.id, { term, includeDeactivated: false, page: 1 }),
    enabled: asking,
  });
  const picks = asking ? (found.data?.data ?? []) : [];
  return (
    <PickField
      label="Patient"
      placeholder="Name, patient ID or phone"
      typed={typed}
      onTyped={setTyped}
      error={error}
      picks={picks.map((p) => ({
        id: p.id,
        label: `Book ${p.fullName}, ${p.patientNumber}`,
        content: (
          <>
            {p.fullName}
            <span className="text-small block text-muted">
              <span className="font-mono">{p.patientNumber}</span> · {ageLabel(p.age)} ·{' '}
              <span className="font-mono">{phoneLabel(p.phone)}</span>
            </span>
          </>
        ),
      }))}
      none={
        asking && found.error ? (
          <ErrorNote>{actionError(found.error)}</ErrorNote>
        ) : asking && found.data ? (
          <p className="text-muted">
            No patient matches.{' '}
            <Link to="/l/$labSlug/patients" params={{ labSlug: lab.slug }} className={textLink}>
              Register them first
            </Link>
          </p>
        ) : null
      }
      onPick={onPick}
    />
  );
}

function Picked({
  labId,
  patientId,
  error,
  onRemove,
}: {
  readonly labId: string;
  readonly patientId: string;
  readonly error: string | undefined;
  readonly onRemove: (() => void) | null;
}) {
  const cleared = useCleared();
  const query = useQuery({ ...patientQuery(labId, patientId), enabled: !cleared });
  const p = cleared ? undefined : query.data;
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-muted">Patient</span>
      <div className="flex items-start justify-between gap-3 rounded-sm bg-sunken px-3 py-2">
        {p ? (
          <span className="min-w-0 break-words">
            {p.fullName}
            <span className="text-small block font-mono text-muted">{p.patientNumber}</span>
          </span>
        ) : (
          <span role="status" className="text-muted">
            {query.error ? actionError(query.error) : 'Loading…'}
          </span>
        )}
        {onRemove && (
          <LinkButton aria-label="Pick another patient" onClick={onRemove}>
            Change
          </LinkButton>
        )}
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function Tests({
  lab,
  tests,
  error,
  onChange,
}: {
  readonly lab: ActiveLab['lab'];
  readonly tests: readonly string[];
  readonly error: string | undefined;
  readonly onChange: (tests: readonly string[]) => void;
}) {
  const [typed, setTyped] = useState('');
  const { data } = useQuery(catalogueQuery(lab.id));
  const items = data?.items ?? [];
  const chosen = tests.flatMap((id) => items.find((i) => i.id === id) ?? []);
  // Without a price it can't be ordered, so it can't be booked.
  const free = items.filter((i) => i.active && i.price !== null && !tests.includes(i.id));
  const nothing = data !== undefined && free.length === 0 && tests.length === 0;
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="sr-only">Tests</legend>
      <PickField
        label="Add a test"
        placeholder="Name or code"
        typed={typed}
        onTyped={setTyped}
        error={error}
        disabled={nothing || tests.length >= MOST_TESTS}
        picks={(typed.trim() === '' ? [] : find(free, typed, null, false)).map((t) => ({
          id: t.id,
          label: `Add ${t.code} ${t.name}`,
          content: (
            <span className="flex justify-between gap-3">
              <span className="min-w-0 break-words">
                <span className="font-mono font-semibold">{t.code}</span> {t.name}
              </span>
              <span className="shrink-0 text-muted">{t.price !== null && priceLabel(t.price)}</span>
            </span>
          ),
        }))}
        none={
          nothing ? (
            <p className="text-muted">Add tests in Catalogue first.</p>
          ) : (
            typed.trim() !== '' &&
            data && (
              <p className="text-muted">No test with a price matches, or it is already added.</p>
            )
          )
        }
        onPick={(id) => {
          onChange([...tests, id]);
        }}
      />
      {chosen.length > 0 && (
        <>
          <ul aria-label="Booked tests" className="flex flex-wrap gap-2">
            {chosen.map((t) => (
              <li
                key={t.id}
                className="flex max-w-full items-center gap-1 rounded-full bg-primary-subtle py-1 pr-1 pl-3 text-primary-strong"
              >
                <span className="min-w-0 break-words">{t.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${t.name}`}
                  onClick={() => {
                    onChange(tests.filter((o) => o !== t.id));
                  }}
                  className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-surface"
                >
                  <X aria-hidden className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          <p role="status" className="text-muted">
            Estimated {priceLabel(sumOf(chosen.map((t) => t.price)))}. Final price is set when the
            visit opens.
          </p>
        </>
      )}
    </fieldset>
  );
}
