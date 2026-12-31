// Typing one result, in the entry dialog (W-08) and in an amendment (W-10). REQ-LAB-02,
// REQ-LAB-03, REQ-LAB-12.
import { flagOf, isCritical, numberResult, type ResultFlag } from '@labflow/contracts';
import { useId } from 'react';
import { valueLabel, type BenchTest } from '../../shared/data/results.js';
import { ConfirmDialog } from '../../shared/ui/dialog.js';
import { RadioCards, TextArea } from '../../shared/ui/field.js';
import { Flag } from '../../shared/ui/flag.js';

export const flagFor = (t: BenchTest, value: string): ResultFlag | null => {
  const number = t.kind === 'number' ? numberResult(value) : null;
  return number !== null && t.range ? flagOf(number, t.range) : null;
};
/** What is sent for what was typed, or what is wrong with it. */
export function checkedResult(
  t: BenchTest,
  typed: string,
): { readonly value: string } | { readonly wrong: string } {
  const text = typed.trim();
  if (text === '') {
    return {
      wrong: t.kind === 'binary' ? 'Choose Positive or Negative.' : 'Type the result first.',
    };
  }
  const value = t.kind === 'number' ? numberResult(text) : text;
  return value === null ? { wrong: 'Type a number, for example 4.5.' } : { value };
}

export function ResultField({
  test: t,
  label,
  value,
  error,
  onChange,
}: {
  readonly test: BenchTest;
  readonly label: string;
  readonly value: string;
  readonly error: string | null;
  readonly onChange: (value: string) => void;
}) {
  if (t.kind === 'binary') {
    return (
      <RadioCards
        legend={label}
        className="sm:grid-cols-2"
        options={[
          { value: 'positive', label: 'Positive' },
          { value: 'negative', label: 'Negative' },
        ]}
        value={value}
        error={error}
        onChange={onChange}
      />
    );
  }
  if (t.kind === 'text') {
    return (
      <TextArea
        label={label}
        rows={6}
        maxLength={4000}
        value={value}
        error={error}
        hint="Plain text."
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    );
  }
  const flag = flagFor(t, value);
  return (
    <NumberField
      label={label}
      value={value}
      unit={t.unit}
      error={error}
      flag={flag}
      warn={isCritical(flag) ? 'Check this value.' : null}
      onChange={onChange}
    />
  );
}

/** Before a value beyond the critical limits is saved. */
export function CriticalDialog({
  test: t,
  value,
  onConfirm,
  onCancel,
}: {
  readonly test: BenchTest;
  readonly value: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const limit =
    flagFor(t, value) === 'critical_low'
      ? `below the critical limit of ${valueLabel(t.range?.veryLow ?? '', t.kind, t.unit)}`
      : `above the critical limit of ${valueLabel(t.range?.veryHigh ?? '', t.kind, t.unit)}`;
  return (
    <ConfirmDialog
      title="Check this value"
      text={`${valueLabel(numberResult(value) ?? '', t.kind, t.unit)} is ${limit}. Save it only if it is right.`}
      confirm="It's right, save"
      cancel="Change it"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

function NumberField({
  label,
  value,
  unit,
  error,
  flag,
  warn,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly unit: string | null;
  readonly error: string | null;
  readonly flag: ResultFlag | null;
  readonly warn: string | null;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium text-muted">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          maxLength={24}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-unit ${id}-says`}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          className={`h-11 w-44 rounded-sm border bg-surface px-3 font-mono text-[18px] ${error ? 'border-danger' : 'border-line-strong'}`}
        />
        <span id={`${id}-unit`} className="font-mono text-muted">
          {unit}
        </span>
        <span aria-live="polite">{flag && <Flag flag={flag} />}</span>
      </div>
      <p id={`${id}-says`} aria-live="polite" className="text-danger empty:hidden">
        {error ?? warn}
      </p>
    </div>
  );
}
