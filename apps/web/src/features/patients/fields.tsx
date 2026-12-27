// The fields of the patient dialog, for registering and editing (W-03).
import { SEXES } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { PROVIDER_LABELS, usualProvidersQuery } from '../../shared/data/providers.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Checkbox, Field, RadioCards, SelectField } from '../../shared/ui/field.js';
import { Badge, ErrorNote, QuietNote } from '../../shared/ui/surface.js';
import {
  ageLabel,
  ID_LABELS,
  optionsOf,
  RELATION_LABELS,
  SEX_LABELS,
  type Patient,
} from '../../shared/data/patients.js';
import { ageOn, dayFrom, type FormErrors, type PatientForm } from './form.js';

const RELATIONS = [{ value: '', label: 'Pick one' }, ...optionsOf(RELATION_LABELS)];
const ID_OPTIONS = [{ value: '', label: 'None shown' }, ...optionsOf(ID_LABELS)];
const UNITS = [
  { value: 'years', label: 'Years' },
  { value: 'months', label: 'Months' },
];

const PAYERS = [
  { value: 'cash', label: 'Cash' },
  { value: 'credit', label: 'Credit' },
];

export function PatientFields({
  labId,
  payerNow = null,
  form,
  errors,
  onChange,
  similar,
}: {
  readonly labId: string;
  /** The saved one. It stays on offer after it became inactive. */
  readonly payerNow?: Patient['usualPayer'];
  readonly form: PatientForm;
  readonly errors: FormErrors;
  readonly onChange: (change: Partial<PatientForm>) => void;
  /** Shown above the phone. */
  readonly similar: ReactNode;
}) {
  const age = ageOn(dayFrom(form.born));
  const text = (name: Exclude<keyof PatientForm, 'bornUnknown'>) => ({
    value: form[name],
    error: errors[name],
    // A shared computer must not suggest the last patient's details.
    autoComplete: 'off',
    onChange: (e: { target: { value: string } }) => {
      onChange({ [name]: e.target.value });
    },
  });
  return (
    <>
      <Field label="Full name" maxLength={200} {...text('fullName')} />
      <RadioCards
        legend="Sex"
        className="sm:grid-cols-3"
        options={SEXES.map((value) => ({ value, label: SEX_LABELS[value] }))}
        value={form.sex}
        error={errors.sex}
        onChange={(sex) => {
          onChange({ sex });
        }}
      />
      <div className="flex flex-col gap-3">
        {form.bornUnknown ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Age" inputMode="numeric" maxLength={3} {...text('age')} />
            <SelectField label="Years or months" options={UNITS} {...text('ageUnit')} />
          </div>
        ) : (
          <Field
            label="Date of birth"
            placeholder="DD/MM/YYYY"
            maxLength={10}
            labelEnd={age && <Badge tone="blue">{ageLabel(age)}</Badge>}
            {...text('born')}
          />
        )}
        <Checkbox
          label="Date of birth unknown"
          checked={form.bornUnknown}
          onChange={(e) => {
            onChange({ bornUnknown: e.target.checked });
          }}
        />
      </div>
      {similar}
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Phone" type="tel" className="font-mono" maxLength={30} {...text('phone')} />
        <Field label="Email (optional)" type="email" maxLength={254} {...text('email')} />
      </div>
      <Field
        label="Residence"
        hint="Estate or village, and town."
        maxLength={200}
        {...text('residence')}
      />
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 font-medium">Next of kin (optional)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Next of kin name" maxLength={200} {...text('kinName')} />
          <SelectField label="Relation" options={RELATIONS} {...text('kinRelation')} />
          <Field
            label="Next of kin phone"
            type="tel"
            className="font-mono"
            maxLength={30}
            {...text('kinPhone')}
          />
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="ID type"
          options={ID_OPTIONS}
          hint="Optional. Only if the patient shows it."
          value={form.idType}
          onChange={(e) => {
            // A number of one kind is never kept for another.
            onChange({ idType: e.target.value, idNumber: '' });
          }}
        />
        {form.idType !== '' && (
          <Field label="ID number" className="font-mono" maxLength={40} {...text('idNumber')} />
        )}
      </div>
      <RadioCards
        legend="Usually pays"
        className="sm:grid-cols-2"
        options={PAYERS}
        value={form.payer}
        onChange={(payer) => {
          onChange({ payer });
        }}
      />
      {form.payer === 'credit' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <UsualProvider
            labId={labId}
            payerNow={payerNow}
            value={form.providerId}
            error={errors.providerId}
            onChange={(providerId) => {
              // A number from one provider is never kept for another.
              onChange({ providerId, memberNumber: '' });
            }}
          />
          <Field
            label="Member number (optional)"
            hint="If the provider gives one."
            className="font-mono"
            maxLength={40}
            {...text('memberNumber')}
          />
        </div>
      )}
    </>
  );
}

function UsualProvider({
  labId,
  payerNow,
  value,
  error,
  onChange,
}: {
  readonly labId: string;
  readonly payerNow: Patient['usualPayer'];
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (providerId: string) => void;
}) {
  const { data, error: failed } = useQuery(usualProvidersQuery(labId));
  if (failed && !data) return <ErrorNote>{actionError(failed)}</ErrorNote>;
  const gone = payerNow && data && !data.some((p) => p.id === payerNow.providerId);
  if (data?.length === 0 && !gone) {
    return (
      <QuietNote>
        No providers yet. A Lab Admin or a Finance Officer adds them, in Providers.
      </QuietNote>
    );
  }
  return (
    <SelectField
      label="Usual provider"
      disabled={!data}
      options={[
        { value: '', label: data ? 'Pick one' : 'Loading…' },
        ...(data ?? []).map((p) => ({
          value: p.id,
          label: `${p.name} · ${PROVIDER_LABELS[p.kind]}`,
        })),
        ...(gone ? [{ value: payerNow.providerId, label: `${payerNow.name} (inactive)` }] : []),
      ]}
      value={data ? value : ''}
      error={error}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  );
}
