// W-18: how tests are grouped, and in which order. REQ-CAT-03, D-36.
import {
  createCategory,
  createSubcategory,
  orderCategories,
  renameCategory,
  renameSubcategory,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GripVertical } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useKept, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass, LinkButton } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import {
  catalogueKey,
  catalogueQuery,
  testsLabel,
  type ActiveLab,
  type Category,
} from '../../shared/data/catalogue.js';
import { indexOf, moveTo, samePlace, siblings, type Place } from './order.js';

/** What the small dialog is for. */
type Naming =
  | { readonly kind: 'category' }
  | { readonly kind: 'subcategory'; readonly of: Category }
  | { readonly kind: 'rename'; readonly place: Place; readonly name: string };

export function CategoriesPage({ active }: { readonly active: ActiveLab }) {
  useTitle('Categories');
  const { lab, permissions } = active;
  const wide = useWide();
  const client = useQueryClient();
  const { data, error, refetch } = useQuery(catalogueQuery(lab.id));
  const catalogue = useKept(data);
  const [naming, setNaming] = useState<Naming | null>(null);
  /** The order while something is being moved or saved. */
  const [draft, setDraft] = useState<Category[] | null>(null);
  const [held, setHeld] = useState<Place | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Read aloud, for moving with the keyboard. */
  const [said, setSaid] = useState('');

  const canEdit = wide && lab.status !== 'suspended' && permissions.includes('catalog.edit');
  const saved = catalogue?.categories ?? [];
  const shown = draft ?? saved;
  const nameAt = (place: Place): string =>
    siblings(shown, place)[indexOf(shown, place)]?.name ?? '';

  const letGo = (): void => {
    setHeld(null);
    setDraft(null);
  };
  const drop = async (order: Category[]): Promise<void> => {
    setHeld(null);
    if (order === saved) {
      setDraft(null);
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const { categories } = await call(orderCategories, {
        params: { labId: lab.id },
        body: {
          categories: order.map((c) => ({
            id: c.id,
            subcategories: c.subcategories.map((s) => s.id),
          })),
        },
      });
      client.setQueryData(catalogueQuery(lab.id).queryKey, (old) => old && { ...old, categories });
      setSaid('Order saved');
    } catch (e) {
      setProblem(
        isApiError(e, 'VERSION_CONFLICT')
          ? 'Someone else changed the categories. This is how they are now. Move it again.'
          : actionError(e),
      );
      await client.invalidateQueries({ queryKey: catalogueKey(lab.id) });
    } finally {
      setDraft(null);
      setSaving(false);
    }
  };
  const move = (place: Place, to: number): void => {
    const next = moveTo(shown, place, to);
    if (next === shown) return;
    setDraft(next);
    const { length } = siblings(next, place);
    setSaid(`${nameAt(place)}, place ${String(to + 1)} of ${String(length)}`);
  };

  const handle = (place: Place): ReactNode => {
    if (!canEdit) return null;
    const name = nameAt(place);
    const isHeld = samePlace(held, place);
    return (
      <button
        type="button"
        draggable={!saving}
        aria-label={`Move ${name}`}
        aria-pressed={isHeld}
        aria-describedby="reorder-help"
        aria-disabled={saving || undefined}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          // Firefox needs something to carry. Never a name.
          e.dataTransfer.setData('text/plain', '');
          setHeld(place);
        }}
        onDragEnd={() => {
          // Dropped on a row was saved there. Anywhere else, nothing moves.
          if (held && !saving) letGo();
        }}
        onKeyDown={(e) => {
          if (saving) return;
          if (e.key === ' ' || (e.key === 'Enter' && isHeld)) {
            e.preventDefault();
            if (isHeld) void drop(shown);
            else {
              setHeld(place);
              setSaid(`${name} picked up. Use the arrows to move it, then Space to put it down.`);
            }
          } else if (isHeld && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            move(place, indexOf(shown, place) + (e.key === 'ArrowUp' ? -1 : 1));
          } else if (isHeld && e.key === 'Escape') {
            letGo();
            setSaid(`${name} put back`);
          }
        }}
        onBlur={() => {
          if (isHeld && !saving) letGo();
        }}
        className="grid size-9 shrink-0 cursor-grab place-items-center rounded-sm text-muted hover:bg-sunken aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
      >
        <GripVertical aria-hidden className="size-5" />
      </button>
    );
  };
  /** A row takes only what belongs in its own list. */
  const target = (place: Place) => {
    const fits =
      held !== null &&
      (held.subcategoryId === null
        ? place.subcategoryId === null
        : place.subcategoryId !== null && held.categoryId === place.categoryId);
    if (!fits) return {};
    return {
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        // Past the middle only, or a short row and a tall one swap back and forth.
        const { top, height } = e.currentTarget.getBoundingClientRect();
        const to = indexOf(shown, place);
        const middle = top + height / 2;
        if (to > indexOf(shown, held) ? e.clientY >= middle : e.clientY <= middle) move(held, to);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        void drop(shown);
      },
    };
  };
  const row = (place: Place, name: string, count: number, bold: boolean) => (
    <div
      className={`flex items-center gap-2 rounded-sm py-1 ${samePlace(held, place) ? 'bg-primary-subtle' : ''}`}
    >
      {handle(place)}
      <span className={`min-w-0 flex-1 break-words ${bold ? 'font-semibold' : ''}`}>{name}</span>
      <span className="shrink-0 text-muted">{testsLabel(count)}</span>
      {canEdit && (
        <LinkButton
          aria-label={`Rename ${name}`}
          className="px-2"
          onClick={() => {
            setNaming({ kind: 'rename', place, name });
          }}
        >
          Rename
        </LinkButton>
      )}
    </div>
  );
  const items = catalogue?.items ?? [];
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1">Categories</h1>
          <p className="text-muted">
            {canEdit
              ? 'Group your tests. Drag to change the order on screens and reports.'
              : 'How your tests are grouped, in the order on screens and reports.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/l/$labSlug/catalogue"
            params={{ labSlug: lab.slug }}
            className={buttonClass('secondary')}
          >
            Back to catalogue
          </Link>
          {canEdit && catalogue && (
            <Button
              onClick={() => {
                setNaming({ kind: 'category' });
              }}
            >
              Add category
            </Button>
          )}
        </div>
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
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <p role="status" className="sr-only">
        {said}
      </p>
      <p id="reorder-help" hidden>
        Press Space to pick it up, the arrows to move it, and Space again to put it down. Escape
        puts it back.
      </p>
      {catalogue && (
        <section
          aria-label="Categories"
          aria-busy={saving}
          className="rounded-lg border border-line bg-surface p-6 shadow-sm"
        >
          {shown.length === 0 && (
            <p>
              No categories yet.
              {canEdit && ' Add your first one, such as a section of your reports.'}
            </p>
          )}
          <ol className="flex flex-col gap-4">
            {shown.map((c) => {
              const place = { categoryId: c.id, subcategoryId: null };
              return (
                <li
                  key={c.id}
                  {...target(place)}
                  className="border-b border-line pb-4 last:border-0 last:pb-0"
                >
                  {row(place, c.name, items.filter((i) => i.categoryId === c.id).length, true)}
                  <ol aria-label={`Subcategories of ${c.name}`} className="flex flex-col pl-9">
                    {c.subcategories.map((s) => {
                      const at = { categoryId: c.id, subcategoryId: s.id };
                      const count = items.filter((i) => i.subcategoryId === s.id).length;
                      return (
                        <li key={s.id} {...target(at)}>
                          {row(at, s.name, count, false)}
                        </li>
                      );
                    })}
                  </ol>
                  {canEdit && (
                    <LinkButton
                      className="mt-1 ml-11 text-left break-words"
                      onClick={() => {
                        setNaming({ kind: 'subcategory', of: c });
                      }}
                    >
                      + Add subcategory to {c.name}
                    </LinkButton>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      )}
      {naming && (
        <NameDialog
          labId={lab.id}
          naming={naming}
          onClose={() => {
            setNaming(null);
          }}
        />
      )}
    </>
  );
}

function NameDialog({
  labId,
  naming,
  onClose,
}: {
  readonly labId: string;
  readonly naming: Naming;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const before = naming.kind === 'rename' ? naming.name : '';
  const [name, setName] = useState(before);
  const [errors, setErrors] = useState<{ readonly name?: string }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = () => {
    const body = { name };
    if (naming.kind === 'category') return call(createCategory, { params: { labId }, body });
    if (naming.kind === 'subcategory') {
      return call(createSubcategory, { params: { labId, categoryId: naming.of.id }, body });
    }
    const { categoryId, subcategoryId } = naming.place;
    return subcategoryId === null
      ? call(renameCategory, { params: { labId, categoryId }, body })
      : call(renameSubcategory, { params: { labId, subcategoryId }, body });
  };
  const submit = async (): Promise<void> => {
    if (name === before && before !== '') {
      onClose();
      return;
    }
    if (!createCategory.body.safeParse({ name }).success) {
      setErrors({ name: 'Enter a name, 60 characters at most' });
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const now = await send();
      await client.invalidateQueries({ queryKey: catalogueKey(labId) });
      toast(naming.kind === 'rename' ? `Renamed to ${now.name}` : `${now.name} added`);
      onClose();
    } catch (error) {
      if (isApiError(error, 'CATALOG_NAME_TAKEN', 'VALIDATION_FAILED')) {
        setErrors({ name: error.fields[0]?.message ?? error.message });
      } else setProblem(actionError(error));
      setBusy(false);
    }
  };
  return (
    <FormDialog
      title={
        naming.kind === 'category'
          ? 'Add category'
          : naming.kind === 'subcategory'
            ? `Add subcategory to ${naming.of.name}`
            : `Rename ${naming.name}`
      }
      place="small"
      dirty={name !== before}
      busy={busy}
      problem={problem}
      submitLabel={naming.kind === 'rename' ? 'Rename' : 'Add'}
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <Field
        label="Name"
        autoComplete="off"
        maxLength={60}
        value={name}
        error={errors.name}
        onChange={(e) => {
          setName(e.target.value);
          setErrors({});
        }}
      />
    </FormDialog>
  );
}
