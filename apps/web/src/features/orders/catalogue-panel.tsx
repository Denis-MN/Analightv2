// What can be ordered (W-06). REQ-ORD-01. The whole catalogue is here, so
// searching never asks the server.
import { Link } from '@tanstack/react-router';
import { useDeferredValue, useState } from 'react';
import {
  find,
  kindLabel,
  priceLabel,
  type ActiveLab,
  type Catalogue,
  type Row,
} from '../../shared/data/catalogue.js';
import { Button } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { Badge, Card, textLink } from '../../shared/ui/surface.js';
import { countOf } from './cart.js';

const ROWS = 100;

const about = (i: Row): string =>
  [
    i.testCount === null ? kindLabel(i) : `Package · ${countOf(i.testCount, 'bench test')}`,
    i.turnaroundHours === null ? null : `${String(i.turnaroundHours)} h`,
  ]
    .filter(Boolean)
    .join(' · ');

export function CataloguePanel({
  active: { lab, permissions },
  catalogue,
  added,
  full,
  onAdd,
}: {
  readonly active: ActiveLab;
  readonly catalogue: Catalogue;
  readonly added: ReadonlySet<string>;
  readonly full: boolean;
  readonly onAdd: (item: Row) => void;
}) {
  const [typed, setTyped] = useState('');
  const words = useDeferredValue(typed);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  if (!catalogue.items.some((i) => i.active)) {
    return (
      <Card title="Catalogue">
        <p>
          No tests in your catalogue yet.{' '}
          {permissions.includes('catalog.edit') ? (
            <Link to="/l/$labSlug/catalogue" params={{ labSlug: lab.slug }} className={textLink}>
              Add tests in Catalogue
            </Link>
          ) : (
            'Add tests in Catalogue.'
          )}
        </p>
      </Card>
    );
  }
  const found = find(catalogue.items, words, categoryId, false);
  const chips = [{ id: null, name: 'All' }, ...catalogue.categories];
  return (
    <Card title="Catalogue">
      <Field
        label="Search tests"
        type="search"
        placeholder="Name or code"
        autoComplete="off"
        spellCheck={false}
        maxLength={100}
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
        }}
      />
      <div role="group" aria-label="Category" className="flex flex-wrap gap-2">
        {chips.map((c) => (
          <button
            key={c.id ?? 'all'}
            type="button"
            aria-pressed={categoryId === c.id}
            onClick={() => {
              setCategoryId(c.id);
            }}
            className="max-w-full rounded-full border border-line-strong px-3 py-1 font-medium break-words aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
          >
            {c.name}
          </button>
        ))}
      </div>
      {found.length === 0 ? (
        <p role="status" className="text-muted">
          No test matches.
        </p>
      ) : (
        <ul aria-label="Tests" className="flex flex-col">
          {found.slice(0, ROWS).map((i) => (
            <li
              key={i.id}
              className="flex min-h-12 items-center gap-4 border-b border-line py-2 last:border-0"
            >
              <span className="w-20 shrink-0 font-mono font-semibold break-words">{i.code}</span>
              <span className="min-w-0 flex-1 break-words">
                {i.name} {i.kind === 'package' && <Badge tone="violet">Package</Badge>}
                <span className="text-small block text-muted">{about(i)}</span>
              </span>
              <span className="shrink-0 text-right font-mono">
                {i.price !== null && priceLabel(i.price)}
              </span>
              <Button
                variant="secondary"
                className="w-24 shrink-0"
                aria-label={
                  i.price === null
                    ? `No price for ${i.name}`
                    : added.has(i.id)
                      ? `Added ${i.name}`
                      : `Add ${i.name}`
                }
                title={i.price === null ? 'Set a price in Catalogue first' : undefined}
                disabled={i.price === null || added.has(i.id) || full}
                onClick={() => {
                  onAdd(i);
                }}
              >
                {i.price === null ? 'No price' : added.has(i.id) ? 'Added' : 'Add'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {found.length > ROWS && (
        <p className="text-muted">
          Showing the first {ROWS} of {found.length} tests. Search to find the others.
        </p>
      )}
    </Card>
  );
}
