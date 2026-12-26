// Reference ranges by sex and age (W-17, REQ-CAT-02, REQ-LAB-03, D-64).
import { useId } from 'react';
import { LinkButton } from '../../shared/ui/button.js';
import { Field, SelectField } from '../../shared/ui/field.js';
import { newRange, type FormErrors, type RangeForm } from './form.js';

const SEXES = [
  { value: '', label: 'Everyone' },
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
];
const AGES = [
  { value: 'years', label: 'Years' },
  { value: 'months', label: 'Months' },
];
/** As the contract. */
const MOST = 60;

export function Ranges({
  ranges,
  errors,
  disabled,
  onChange,
}: {
  readonly ranges: readonly RangeForm[];
  readonly errors: FormErrors;
  readonly disabled: boolean;
  readonly onChange: (ranges: readonly RangeForm[]) => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-3" aria-describedby={`${id}-hint`}>
      <legend className="mb-1 font-medium">Reference ranges</legend>
      <p id={`${id}-hint`} className="text-subtle">
        The patient's sex and age at collection pick the range. 'Other' uses Everyone. An age band
        goes up to, not including, the second age. Leave that empty for no end.
      </p>
      {ranges.length === 0 && (
        <p className="text-muted">No ranges, so results are not flagged high or low.</p>
      )}
      {ranges.map((r, i) => {
        const error = errors[`ranges/${String(i)}`];
        const name = `Range ${String(i + 1)}`;
        const text = (field: Exclude<keyof RangeForm, 'key'>) => ({
          value: r[field],
          disabled,
          onChange: (e: { target: { value: string } }) => {
            onChange(ranges.map((o) => (o === r ? { ...o, [field]: e.target.value } : o)));
          },
        });
        const limit = { inputMode: 'decimal', autoComplete: 'off', maxLength: 17 } as const;
        const age = { inputMode: 'numeric', autoComplete: 'off', maxLength: 4 } as const;
        return (
          <fieldset
            key={r.key}
            aria-describedby={error ? `${id}-${r.key}` : undefined}
            className={`flex flex-col gap-3 rounded-md border p-3 ${error ? 'border-danger' : 'border-line-strong'}`}
          >
            <legend className="sr-only">{name}</legend>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-[120px_1fr_1fr_108px]">
              <SelectField
                label="Sex"
                options={SEXES}
                data-wrong={error ? true : undefined}
                {...text('sex')}
              />
              <Field label="Age from" {...age} {...text('from')} />
              <Field label="Age to" placeholder="No end" {...age} {...text('to')} />
              <SelectField label="Ages in" options={AGES} {...text('ages')} />
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Field label="Low" {...limit} {...text('low')} />
              <Field label="High" {...limit} {...text('high')} />
              <Field label="Critical low" {...limit} {...text('veryLow')} />
              <Field label="Critical high" {...limit} {...text('veryHigh')} />
            </div>
            {error && (
              <p id={`${id}-${r.key}`} className="text-danger">
                {error}
              </p>
            )}
            {!disabled && (
              <LinkButton
                danger
                className="self-end"
                aria-label={`Remove ${name.toLowerCase()}`}
                onClick={() => {
                  onChange(ranges.filter((o) => o !== r));
                }}
              >
                Remove
              </LinkButton>
            )}
          </fieldset>
        );
      })}
      {!disabled && ranges.length < MOST && (
        <LinkButton
          className="self-start"
          onClick={() => {
            onChange([...ranges, newRange()]);
          }}
        >
          Add range
        </LinkButton>
      )}
    </fieldset>
  );
}
