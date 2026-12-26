// The fields of the patient dialog, for registering and editing (W-03).
import { useId, type ReactNode } from 'react';
import { SEXES } from '@labflow/contracts';
import { Checkbox, Field, SelectField } from '../../shared/ui/field.js';
import { Badge } from '../../shared/ui/surface.js';
import {
  ageLabel,
  ID_LABELS,
  optionsOf,
  RELATION_LABELS,
  SEX_LABELS,
} from '../../shared/data/patients.js';
import { ageOn, dayFrom, type FormErrors, type PatientForm } from './form.js';

const RELATIONS = [{ value: '', label: 'Pick one' }, ...optionsOf(RELATION_LABELS)];
const ID_OPTIONS = [{ value: '', label: 'None shown' }, ...optionsOf(ID_LABELS)];
const UNITS = [
  { value: 'years', label: 'Years' },
  { value: 'months', label: 'Months' },
];

export function PatientFields({
  form,
  errors,
  onChange,
  similar,
}: {
  readonly form: PatientForm;
  readonly errors: FormErrors;
  readonly onChange: (change: Partial<PatientForm>) => void;
  /** Shown above the phone. */
  readonly similar: ReactNode;
}) {
  const group = useId();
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
      <fieldset aria-describedby={errors.sex ? `${group}-sex` : undefined}>
        <legend className="mb-1 font-medium text-muted">Sex</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {SEXES.map((sex) => (
            <label
              key={sex}
              className="flex items-center gap-3 rounded-md border border-line-strong p-3 font-medium has-checked:border-primary has-checked:bg-primary-subtle"
            >
              <input
                type="radio"
                name={group}
                value={sex}
                checked={form.sex === sex}
                data-wrong={errors.sex ? true : undefined}
                className="size-4 accent-primary"
                onChange={() => {
                  onChange({ sex });
                }}
              />
              {SEX_LABELS[sex]}
            </label>
          ))}
        </div>
        {errors.sex && (
          <p id={`${group}-sex`} className="mt-1 text-danger">
            {errors.sex}
          </p>
        )}
      </fieldset>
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
    </>
  );
}
