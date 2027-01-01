import { Eye, EyeOff } from 'lucide-react';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';

interface FieldProps extends Omit<ComponentProps<'input'>, 'id'> {
  readonly label: string;
  /** The label is only read aloud, for a field in a table with its own headings. */
  readonly labelHidden?: boolean;
  /** On the label row, at the right. */
  readonly labelEnd?: ReactNode;
  readonly error?: string | null | undefined;
  /** Read out as soon as it appears, where the field keeps the focus. */
  readonly errorRole?: 'alert';
  readonly hint?: ReactNode;
  /** Drawn inside the input, on the right. */
  readonly adornment?: ReactNode;
}

export function Field({
  label,
  labelHidden = false,
  labelEnd,
  error,
  errorRole,
  hint,
  adornment,
  className = '',
  ...input
}: FieldProps) {
  const id = useId();
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="relative flex flex-col gap-1">
      <label htmlFor={id} className={labelHidden ? 'sr-only' : 'font-medium text-muted'}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          className={`h-(--control-height) w-full rounded-sm border bg-surface px-3 disabled:bg-sunken disabled:text-muted pointer-coarse:h-(--control-height-touch) ${error ? 'border-danger' : 'border-line-strong'} ${adornment ? 'pr-12' : ''} ${className}`}
          {...input}
        />
        {adornment && (
          <span className="absolute inset-y-0 right-0 grid w-11 place-items-center">
            {adornment}
          </span>
        )}
      </div>
      {error && (
        <p id={`${id}-error`} role={errorRole} className="text-danger">
          {error}
        </p>
      )}
      {hint && (
        <p id={`${id}-hint`} className="text-subtle">
          {hint}
        </p>
      )}
      {/* Last, so Tab goes from one field to the next before it gets here. */}
      {labelEnd && <span className="absolute top-0 right-0">{labelEnd}</span>}
    </div>
  );
}

/** Plain text on more than one line. */
export function TextArea({
  label,
  hint,
  error,
  ...area
}: Omit<ComponentProps<'textarea'>, 'id'> & {
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | null | undefined;
}) {
  const id = useId();
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium text-muted">
        {label}
      </label>
      <textarea
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={`w-full resize-y rounded-sm border bg-surface px-3 py-2 disabled:bg-sunken disabled:text-muted ${error ? 'border-danger' : 'border-line-strong'}`}
        {...area}
      />
      {error && (
        <p id={`${id}-error`} className="text-danger">
          {error}
        </p>
      )}
      {hint && (
        <p id={`${id}-hint`} className="text-subtle">
          {hint}
        </p>
      )}
    </div>
  );
}

export function PasswordField(props: Omit<FieldProps, 'type' | 'adornment'>) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <Field
      {...props}
      type={shown ? 'text' : 'password'}
      adornment={
        <button
          type="button"
          aria-label={shown ? 'Hide password' : 'Show password'}
          onClick={() => {
            setShown(!shown);
          }}
          className="grid size-9 place-items-center rounded-sm text-muted hover:text-ink"
        >
          <Icon aria-hidden className="size-5" />
        </button>
      }
    />
  );
}

export function SelectField({
  label,
  labelHidden = false,
  options,
  hint,
  error,
  ...select
}: Omit<ComponentProps<'select'>, 'id'> & {
  readonly error?: string | null | undefined;
  readonly label: string;
  readonly labelHidden?: boolean;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={labelHidden ? 'sr-only' : 'font-medium text-muted'}>
        {label}
      </label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') ||
          undefined
        }
        className={`h-(--control-height) w-full rounded-sm border bg-surface px-3 disabled:bg-sunken disabled:text-muted pointer-coarse:h-(--control-height-touch) ${error ? 'border-danger' : 'border-line-strong'}`}
        {...select}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {error && (
        <p id={`${id}-error`} className="text-danger">
          {error}
        </p>
      )}
      {hint && (
        <p id={`${id}-hint`} className="text-subtle">
          {hint}
        </p>
      )}
    </div>
  );
}

interface CheckboxProps extends Omit<ComponentProps<'input'>, 'id' | 'type'> {
  readonly label: string;
  readonly hint?: string | undefined;
}

export function Checkbox({
  label,
  hint,
  error,
  ...input
}: CheckboxProps & { readonly error?: string | null | undefined }) {
  const id = useId();
  return (
    <div className="flex gap-3">
      <input
        id={id}
        type="checkbox"
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') ||
          undefined
        }
        className="mt-0.5 size-4 shrink-0 accent-primary"
        {...input}
      />
      <div>
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="text-subtle">
            {hint}
          </p>
        )}
        {error && (
          <p id={`${id}-error`} className="text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** One choice of a few, each in its own card. */
export function RadioCards({
  legend,
  options,
  value,
  error,
  className,
  onChange,
}: {
  readonly legend: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly value: string;
  readonly error?: string | null | undefined;
  /** How many columns. */
  readonly className: string;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <fieldset aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="mb-1 font-medium text-muted">{legend}</legend>
      <div className={`grid gap-3 ${className}`}>
        {options.map((o) => (
          <label
            key={o.value}
            className="flex items-center gap-3 rounded-md border border-line-strong p-3 font-medium has-checked:border-primary has-checked:bg-primary-subtle"
          >
            <input
              type="radio"
              name={id}
              value={o.value}
              checked={value === o.value}
              data-wrong={error ? true : undefined}
              className="size-4 accent-primary"
              onChange={() => {
                onChange(o.value);
              }}
            />
            {o.label}
          </label>
        ))}
      </div>
      {error && (
        <p id={`${id}-error`} className="mt-1 text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** On or off, for a setting. The whole row can be pressed (design/tokens, Switch). */
export function Switch({ label, hint, ...input }: CheckboxProps) {
  const id = useId();
  return (
    <label className="flex gap-3 has-disabled:opacity-50">
      <input
        type="checkbox"
        role="switch"
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="relative h-6 w-10 shrink-0 appearance-none rounded-full bg-line-strong transition-colors duration-150 before:absolute before:top-[3px] before:left-[3px] before:size-[18px] before:rounded-full before:bg-surface before:transition-transform before:duration-150 checked:bg-primary checked:before:translate-x-4 motion-reduce:transition-none motion-reduce:before:transition-none forced-colors:appearance-auto forced-colors:before:hidden"
        {...input}
      />
      <span className="flex flex-col">
        <span id={`${id}-label`} className="font-medium">
          {label}
        </span>
        {hint && (
          <span id={`${id}-hint`} className="text-subtle">
            {hint}
          </span>
        )}
      </span>
    </label>
  );
}
