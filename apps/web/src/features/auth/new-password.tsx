// The new password field with its strength meter (P-07, P-08).
import { strengthOf } from '../../shared/lib/password.js';
import { PasswordField } from '../../shared/ui/field.js';

export function NewPassword({
  label,
  value,
  onChange,
  error,
  mayHaveTwoStep = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error: string | null;
  readonly mayHaveTwoStep?: boolean;
}) {
  // A password the API refused is not "Strong", however long it is.
  const { level, label: words } = strengthOf(error === null ? value : '', mayHaveTwoStep);
  return (
    <div className="flex flex-col gap-2">
      <PasswordField
        label={label}
        name="new-password"
        autoComplete="new-password"
        required
        maxLength={256}
        value={value}
        error={error}
        hint={
          mayHaveTwoStep
            ? 'Use three or four random words. At least 15 characters, or 10 if two-step sign in is on.'
            : 'Use three or four random words. At least 15 characters.'
        }
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      <div aria-hidden className="flex gap-1">
        {[1, 2, 3, 4].map((n) => (
          <span
            key={n}
            className={`h-1 flex-1 rounded-full ${n <= level ? 'bg-success' : 'bg-line'}`}
          />
        ))}
      </div>
      <p aria-live="polite" className="text-small min-h-4 text-muted">
        {words && `Strength: ${words}`}
      </p>
    </div>
  );
}
