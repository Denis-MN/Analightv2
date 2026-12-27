// Type to search, then pick from a short list right below.
import { useId, type ReactNode } from 'react';
import { Field } from './field.js';

const SHOWN = 8;

export interface Pick {
  readonly id: string;
  /** Read aloud, for example "Add TST-1 Synthetic test". */
  readonly label: string;
  readonly content: ReactNode;
}

export function PickField({
  label,
  placeholder,
  typed,
  onTyped,
  picks,
  none,
  error,
  hint,
  autoFocus = false,
  disabled = false,
  onPick,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly typed: string;
  readonly onTyped: (typed: string) => void;
  /** Only what matches the words typed now: Enter takes the first. */
  readonly picks: readonly Pick[];
  /** Said when there is nothing to pick. */
  readonly none: ReactNode;
  readonly error?: string | undefined;
  readonly hint?: string;
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
  readonly onPick: (id: string) => void;
}) {
  const id = useId();
  const pick = (picked: string): void => {
    onPick(picked);
    onTyped('');
  };
  return (
    <div className="flex flex-col gap-3">
      <Field
        label={label}
        type="search"
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        maxLength={100}
        value={typed}
        error={error}
        hint={hint}
        autoFocus={autoFocus}
        disabled={disabled}
        aria-controls={`${id}-matches`}
        onChange={(e) => {
          onTyped(e.target.value);
        }}
        // Enter picks. It doesn't save the form around it.
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const [first] = picks;
          if (first) pick(first.id);
        }}
      />
      <div id={`${id}-matches`} aria-live="polite" className="empty:hidden">
        {picks.length > 0 ? (
          <ul className="rounded-md border border-line-strong">
            {picks.slice(0, SHOWN).map((p) => (
              <li key={p.id} className="border-b border-line last:border-0">
                <button
                  type="button"
                  aria-label={p.label}
                  onClick={() => {
                    pick(p.id);
                  }}
                  className="w-full px-3 py-2 text-left break-words hover:bg-sunken"
                >
                  {p.content}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          none
        )}
      </div>
    </div>
  );
}
