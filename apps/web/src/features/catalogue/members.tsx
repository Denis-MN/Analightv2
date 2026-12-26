// The tests in a package (W-17, REQ-CAT-01). Never another package.
import { useState } from 'react';
import { LinkButton } from '../../shared/ui/button.js';
import { PickField } from '../../shared/ui/pick-field.js';
import { Badge } from '../../shared/ui/surface.js';
import { find, testsLabel, type Row } from '../../shared/data/catalogue.js';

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
        <PickField
          label="Add a test"
          placeholder="Name or code"
          typed={typed}
          onTyped={setTyped}
          picks={matches.map((t) => ({
            id: t.id,
            label: `Add ${t.code} ${t.name}`,
            content: (
              <>
                <span className="font-mono font-semibold">{t.code}</span> {t.name}
              </>
            ),
          }))}
          none={
            typed.trim() !== '' && (
              <p className="text-muted">No active test matches, or it is already in the package.</p>
            )
          }
          error={error}
          disabled={disabled || tests.length >= MOST}
          onPick={(id) => {
            onChange([...tests, id]);
          }}
        />
      )}
    </fieldset>
  );
}
