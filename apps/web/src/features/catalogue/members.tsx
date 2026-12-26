// The tests in a package (W-17, REQ-CAT-01). Never another package.
import { useId, useState } from 'react';
import { LinkButton } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { Badge } from '../../shared/ui/surface.js';
import { find, testsLabel, type Row } from './data.js';

const SUGGESTED = 8;
const MOST = 100;

export function Members({
  items,
  tests,
  error,
  disabled,
  onChange,
}: {
  readonly items: readonly Row[];
  readonly tests: readonly string[];
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (tests: readonly string[]) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const chosen = tests.flatMap((t) => items.find((i) => i.id === t) ?? []);
  const free = items.filter((i) => i.kind !== 'package' && !tests.includes(i.id));
  const matches = typed.trim() === '' ? [] : find(free, typed, null, false);
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 font-medium">Tests in this package</legend>
      {chosen.length > 0 && (
        <ul aria-label="Tests in this package" className="flex flex-col">
          {chosen.map((t) => (
            <li
              key={t.id}
              className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-0"
            >
              <span className="min-w-0 break-words">
                <span className="font-mono font-semibold">{t.code}</span> {t.name}{' '}
                {!t.active && <Badge tone="neutral">Inactive</Badge>}
              </span>
              {!disabled && (
                <LinkButton
                  danger
                  aria-label={`Remove ${t.name}`}
                  onClick={() => {
                    onChange(tests.filter((o) => o !== t.id));
                  }}
                >
                  Remove
                </LinkButton>
              )}
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="text-muted">
        {testsLabel(chosen.length)} {chosen.length === 1 ? 'goes' : 'go'} to the bench
      </p>
      {(!disabled || error) && (
        <Field
          label="Add a test"
          type="search"
          placeholder="Name or code"
          autoComplete="off"
          maxLength={100}
          value={typed}
          error={error}
          disabled={disabled || tests.length >= MOST}
          aria-controls={`${id}-matches`}
          onChange={(e) => {
            setTyped(e.target.value);
          }}
          // Enter adds the first match. It doesn't save the package.
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            const [first] = matches;
            if (!first) return;
            onChange([...tests, first.id]);
            setTyped('');
          }}
        />
      )}
      <div id={`${id}-matches`} aria-live="polite">
        {typed.trim() !== '' && matches.length === 0 && (
          <p className="text-muted">No active test matches, or it is already in the package.</p>
        )}
        {matches.length > 0 && (
          <ul className="rounded-md border border-line-strong">
            {matches.slice(0, SUGGESTED).map((t) => (
              <li key={t.id} className="border-b border-line last:border-0">
                <button
                  type="button"
                  aria-label={`Add ${t.code} ${t.name}`}
                  onClick={() => {
                    onChange([...tests, t.id]);
                    setTyped('');
                  }}
                  className="w-full px-3 py-2 text-left break-words hover:bg-sunken"
                >
                  <span className="font-mono font-semibold">{t.code}</span> {t.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </fieldset>
  );
}
