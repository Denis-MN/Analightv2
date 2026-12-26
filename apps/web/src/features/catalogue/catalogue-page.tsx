// W-17: tests, packages and prices. REQ-CAT-01 to 05, REQ-ACC-24, D-36.
// The whole catalogue is here, so searching never asks the server.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useDeferredValue, useState } from 'react';
import { useKept, useRoomy, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass } from '../../shared/ui/button.js';
import { Checkbox, Field } from '../../shared/ui/field.js';
import { LeaveDialog } from '../../shared/ui/form-dialog.js';
import { Badge, ErrorNote, textLink } from '../../shared/ui/surface.js';
import {
  catalogueQuery,
  find,
  kindLabel,
  priceLabel,
  testsLabel,
  type ActiveLab,
  type Catalogue,
  type Row,
} from '../../shared/data/catalogue.js';
import { Editor } from './editor.js';
import { ImportSheet } from './import-sheet.js';

const ROWS = 100;
const NEW = 'new';

export function CataloguePage({ active }: { readonly active: ActiveLab }) {
  useTitle('Catalogue');
  const { lab, permissions } = active;
  const wide = useWide();
  const roomy = useRoomy();
  const { data, error, refetch } = useQuery(catalogueQuery(lab.id));
  const catalogue = useKept(data);
  /** The id of the open test, or NEW. */
  const [open, setOpen] = useState<string | null>(null);
  /** The one to open once typed work is let go. */
  const [next, setNext] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  /** After an import: only the tests it added or changed. */
  const [only, setOnly] = useState<ReadonlySet<string> | null>(null);

  const changes = wide && lab.status !== 'suspended';
  const canEdit = changes && permissions.includes('catalog.edit');
  const canPrice = changes && permissions.includes('catalog.manage');
  const choose = (id: string): void => {
    if (id === open) return;
    if (dirty) setNext(id);
    else setOpen(id);
  };
  const add = (
    <Button
      onClick={() => {
        choose(NEW);
      }}
    >
      Add test
    </Button>
  );
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1">Catalogue</h1>
          <p className="text-muted">Your tests, packages and prices.</p>
        </div>
        {canEdit && catalogue && catalogue.categories.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setImporting(true);
              }}
            >
              Import CSV
            </Button>
            {add}
          </div>
        )}
      </div>
      {error && !catalogue && (
        <>
          <ErrorNote>{actionError(error)}</ErrorNote>
          <Button className="self-start" onClick={() => void refetch()}>
            Try again
          </Button>
        </>
      )}
      {!catalogue && !error && (
        <p role="status" className="text-muted">
          Loading…
        </p>
      )}
      {catalogue?.categories.length === 0 && (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <p role="status">
            {canEdit
              ? 'No tests yet. Start with the categories you group them by, such as the sections of your reports.'
              : 'No tests yet. A Lab Admin adds them.'}
          </p>
          {canEdit && (
            <Link
              to="/l/$labSlug/catalogue/categories"
              params={{ labSlug: lab.slug }}
              className={buttonClass('primary')}
            >
              Add categories
            </Link>
          )}
        </div>
      )}
      {catalogue && catalogue.categories.length > 0 && (
        <div className="flex items-start gap-5">
          <Tests
            // New for each import, so an old search can't hide what came in.
            key={only ? [...only].join() : 'all'}
            lab={lab}
            wide={wide}
            catalogue={catalogue}
            only={only}
            onAll={() => {
              setOnly(null);
            }}
            canEdit={canEdit}
            open={open}
            categoryId={categoryId}
            onCategory={setCategoryId}
            onOpen={choose}
          />
          {open !== null && (
            <Editor
              key={open}
              lab={lab}
              catalogue={catalogue}
              itemId={open === NEW ? null : open}
              categoryId={categoryId}
              place={roomy ? 'panel' : 'side'}
              canEdit={canEdit}
              canPrice={canPrice}
              onDirty={setDirty}
              onClose={() => {
                setOpen(null);
              }}
            />
          )}
        </div>
      )}
      {importing && canEdit && (
        <ImportSheet
          lab={lab}
          onSee={(ids) => {
            setOnly(new Set(ids));
            setCategoryId(null);
            setImporting(false);
          }}
          onClose={() => {
            setImporting(false);
          }}
        />
      )}
      {next !== null && (
        <LeaveDialog
          onLeave={() => {
            setOpen(next);
            setNext(null);
          }}
          onStay={() => {
            setNext(null);
          }}
        />
      )}
    </>
  );
}

function Tests({
  lab,
  wide,
  catalogue,
  only,
  onAll,
  canEdit,
  open,
  categoryId,
  onCategory,
  onOpen,
}: {
  readonly lab: ActiveLab['lab'];
  readonly wide: boolean;
  readonly catalogue: Catalogue;
  readonly only: ReadonlySet<string> | null;
  readonly onAll: () => void;
  readonly canEdit: boolean;
  readonly open: string | null;
  readonly categoryId: string | null;
  readonly onCategory: (id: string | null) => void;
  readonly onOpen: (id: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [inactive, setInactive] = useState(only !== null);
  const [shown, setShown] = useState(ROWS);
  const words = useDeferredValue(typed);
  const items = only ? catalogue.items.filter((i) => only.has(i.id)) : catalogue.items;
  const matching = find(items, words, null, inactive);
  const found = find(matching, '', categoryId, true);
  const chips = [
    { id: null, name: 'All tests', count: matching.length },
    ...catalogue.categories.map(({ id, name }) => ({
      id,
      name,
      count: matching.filter((i) => i.categoryId === id).length,
    })),
  ];
  const groups = new Map(
    catalogue.categories.flatMap((c) => [
      [c.id, c.name] as const,
      ...c.subcategories.map((s) => [s.id, `${c.name} · ${s.name}`] as const),
    ]),
  );
  const under = (i: Row): string =>
    i.testCount === null
      ? (groups.get(i.subcategoryId ?? i.categoryId) ?? '')
      : `Package of ${String(i.testCount)}`;
  const rows = found.slice(0, shown);
  const List = wide ? TestTable : Cards;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-[22px]">
      <div role="group" aria-label="Categories" className="flex flex-wrap items-center gap-2">
        {chips.map((c) => (
          <button
            key={c.id ?? 'all'}
            type="button"
            aria-pressed={categoryId === c.id}
            onClick={() => {
              onCategory(c.id);
              setShown(ROWS);
            }}
            className="max-w-full rounded-full border border-line-strong bg-surface px-3 py-1.5 text-left font-medium break-words hover:bg-sunken aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
          >
            {c.name} ({c.count})
          </button>
        ))}
        <Link
          to="/l/$labSlug/catalogue/categories"
          params={{ labSlug: lab.slug }}
          className={`${textLink} px-2`}
        >
          {canEdit ? 'Manage categories' : 'See categories'}
        </Link>
      </div>
      <section
        aria-label="Find tests"
        className="flex flex-wrap items-end gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="min-w-[200px] flex-1">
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
              setShown(ROWS);
            }}
          />
        </div>
        <div className="pb-2">
          <Checkbox
            label="Show inactive"
            checked={inactive}
            onChange={(e) => {
              setInactive(e.target.checked);
              setShown(ROWS);
            }}
          />
        </div>
      </section>
      <section
        aria-label="Tests"
        className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        {only && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-medium">Only the tests you just imported.</p>
            <Button variant="secondary" onClick={onAll}>
              Show all tests
            </Button>
          </div>
        )}
        {rows.length > 0 && <List rows={rows} under={under} open={open} onOpen={onOpen} />}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="break-words text-muted">
            {rows.length > 0
              ? `Showing ${String(rows.length)} of ${testsLabel(found.length)}`
              : words.trim() !== ''
                ? `No test matches "${words.trim()}". Check the spelling, or show inactive tests.`
                : catalogue.items.length === 0
                  ? 'No tests yet.'
                  : 'No tests here.'}
          </p>
          {found.length > shown && (
            <Button
              variant="secondary"
              onClick={() => {
                setShown(shown + ROWS);
              }}
            >
              Show more
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}

interface ListProps {
  readonly rows: readonly Row[];
  readonly under: (row: Row) => string;
  readonly open: string | null;
  readonly onOpen: (id: string) => void;
}
const CELL = 'px-3 py-2 first:pl-0 last:pr-0';
const Status = ({ active }: { readonly active: boolean }) =>
  active ? <Badge tone="green">Active</Badge> : <Badge tone="neutral">Inactive</Badge>;
const Price = ({ price }: { readonly price: string | null }) =>
  price === null ? (
    <span className="font-medium text-danger">No price</span>
  ) : (
    <span className="tabular-nums">{priceLabel(price)}</span>
  );
/** Reaches over the whole row, so a click anywhere on it opens the test. */
const Name = ({ row, onOpen }: { readonly row: Row; readonly onOpen: (id: string) => void }) => (
  <button
    type="button"
    onClick={() => {
      onOpen(row.id);
    }}
    className={`${textLink} text-left break-words after:absolute after:inset-0`}
  >
    {row.name}
  </button>
);

function TestTable({ rows, under, open, onOpen }: ListProps) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[540px] border-collapse text-left">
        <thead>
          <tr className="border-b border-line">
            {['Code', 'Test', 'Result type', 'Price', 'Status'].map((name) => (
              <th
                key={name}
                scope="col"
                className={`text-small text-subtle ${CELL} ${name === 'Price' ? 'text-right' : ''}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr
              key={i.id}
              className={`relative border-b border-line last:border-0 hover:bg-sunken ${i.id === open ? 'bg-primary-subtle' : ''}`}
            >
              <td className={`font-mono font-semibold ${CELL}`}>{i.code}</td>
              <td className={CELL}>
                <Name row={i} onOpen={onOpen} />
                <span className="text-small block break-words text-muted">{under(i)}</span>
              </td>
              <td className={CELL}>{kindLabel(i)}</td>
              <td className={`text-right whitespace-nowrap ${CELL}`}>
                <Price price={i.price} />
              </td>
              <td className={CELL}>
                <Status active={i.active} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cards({ rows, under, onOpen }: ListProps) {
  return (
    <ul className="flex flex-col">
      {rows.map((i) => (
        <li
          key={i.id}
          className="relative flex items-start justify-between gap-3 border-b border-line py-3 last:border-0"
        >
          <span className="min-w-0">
            <Name row={i} onOpen={onOpen} />
            <span className="text-small block font-mono text-muted">{i.code}</span>
            <span className="block break-words text-muted">{under(i)}</span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <Price price={i.price} />
            {!i.active && <Status active={false} />}
          </span>
        </li>
      ))}
    </ul>
  );
}
