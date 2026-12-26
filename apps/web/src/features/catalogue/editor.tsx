// W-17: one test or package. REQ-CAT-01 to 05, REQ-LAB-02, REQ-ACC-24, D-105.
// Someone with only "Edit catalogue prices" changes the price and nothing else.
import {
  createCatalogItem,
  deactivateCatalogItem,
  reactivateCatalogItem,
  setCatalogPrice,
  TEST_KINDS,
  updateCatalogItem,
  type TestKind,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useKept } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { ConfirmDialog } from '../../shared/ui/dialog.js';
import { Field, SelectField, TextArea } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { QuietNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import {
  catalogueKey,
  dayLabel,
  itemQuery,
  KIND_LABELS,
  type ActiveLab,
  type Catalogue,
  type Item,
} from '../../shared/data/catalogue.js';
import {
  check,
  emptyTest,
  errorText,
  fieldAt,
  formOf,
  priceOf,
  type FormErrors,
  type TestForm,
} from './form.js';
import { Members } from './members.js';
import { Ranges } from './ranges.js';

const OTHER = '+';
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function Editor({
  lab,
  catalogue,
  itemId,
  categoryId,
  place,
  canEdit,
  canPrice,
  onDirty,
  onClose,
}: {
  readonly lab: ActiveLab['lab'];
  readonly catalogue: Catalogue;
  /** null: a new one. */
  readonly itemId: string | null;
  /** The one the list shows, for a new test. */
  readonly categoryId: string | null;
  readonly place: 'panel' | 'side';
  readonly canEdit: boolean;
  readonly canPrice: boolean;
  readonly onDirty: (dirty: boolean) => void;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const loading = useQuery({ ...itemQuery(lab.id, itemId ?? ''), enabled: itemId !== null });
  const item = useKept(loading.data);
  const [blank] = useState(() => emptyTest(categoryId ?? ''));
  /** Only what was changed, on top of the saved test. */
  const [typed, setTyped] = useState<Partial<TestForm>>({});
  const [errors, setErrors] = useState<FormErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [turning, setTurning] = useState(false);

  const saved = item ? formOf(item) : blank;
  const form: TestForm = { ...saved, ...typed };
  const dirty = !same(form, saved);
  useEffect(() => {
    onDirty(dirty);
    return () => {
      onDirty(false);
    };
  }, [dirty, onDirty]);

  const change = (what: Partial<TestForm>): void => {
    setTyped((now) => ({ ...now, ...what }));
    setErrors((now) =>
      Object.fromEntries(
        Object.entries(now).filter(
          ([key]) => !Object.keys(what).some((k) => key === k || key.startsWith(`${k}/`)),
        ),
      ),
    );
  };

  const run = async (work: () => Promise<Item>, done: string, close: boolean): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const now = await work();
      client.setQueryData(itemQuery(lab.id, now.id).queryKey, now);
      void client.invalidateQueries({ queryKey: catalogueKey(lab.id) });
      toast(done);
      if (close) onClose();
    } catch (error) {
      const found: Record<string, string> = {};
      for (const e of isApiError(error, 'VALIDATION_FAILED') ? error.fields : []) {
        const path = e.pointer.replace('/body/', '');
        found[fieldAt(path)] ??= e.message || errorText(path, 'Check this field');
      }
      if (isApiError(error, 'CATALOG_CODE_TAKEN')) found['code'] = error.message;
      if (Object.keys(found).length > 0) setErrors(found);
      else if (isApiError(error, 'VERSION_CONFLICT')) {
        // What was typed stays, on top of their changes.
        await client.invalidateQueries({ queryKey: catalogueKey(lab.id) });
        setProblem(
          'Someone else changed this test. What you typed is still here. Check it, then save again.',
        );
      } else setProblem(actionError(error));
    } finally {
      setBusy(false);
    }
  };

  const savePrice = (now: Item): void => {
    const price = priceOf(form.price);
    if (setCatalogPrice.body.shape.price.safeParse(price).success) {
      const body = { price, version: now.version };
      const params = { labId: lab.id, itemId: now.id };
      void run(() => call(setCatalogPrice, { params, body }), 'Price saved', true);
    } else setErrors({ price: errorText('price', '') });
  };
  const submit = (): void => {
    if (item && !dirty) onClose();
    else if (item && !canEdit) savePrice(item);
    else {
      const checked = check(form);
      setErrors(checked.ok ? {} : checked.errors);
      if (!checked.ok) return;
      const { details } = checked;
      void run(
        () =>
          item
            ? call(updateCatalogItem, {
                params: { labId: lab.id, itemId: item.id },
                body: { ...details, version: item.version },
              })
            : call(createCatalogItem, { params: { labId: lab.id }, body: details }),
        item ? `${details.code} saved` : `${details.code} added`,
        true,
      );
    }
  };
  const turn = async (now: Item): Promise<void> => {
    const params = { labId: lab.id, itemId: now.id };
    const route = now.active ? deactivateCatalogItem : reactivateCatalogItem;
    await run(
      () => call(route, { params, body: {} }),
      `${now.code} is ${now.active ? 'inactive' : 'active again'}`,
      false,
    );
    setTurning(false);
  };

  const ready = itemId === null || item !== undefined;
  const isPackage = form.kind === 'package';
  const text = (name: 'code' | 'name' | 'unit' | 'explanation' | 'turnaround' | 'price') => ({
    value: form[name],
    error: errors[name === 'turnaround' ? 'turnaroundHours' : name],
    disabled: !(name === 'price' ? canEdit || canPrice : canEdit),
    autoComplete: 'off',
    onChange: (e: { target: { value: string } }) => {
      change({ [name]: e.target.value });
    },
  });
  const category = catalogue.categories.find((c) => c.id === form.categoryId);
  // A test can't become a package, or a package a test.
  const kinds = TEST_KINDS.filter((k) => !item || (k === 'package') === (item.kind === 'package'));
  const specimens = catalogue.specimens.includes(saved.specimen)
    ? catalogue.specimens
    : [...catalogue.specimens, saved.specimen].filter(Boolean);
  return (
    <>
      <FormDialog
        title={item ? item.name : itemId === null ? 'Add test' : 'Test'}
        {...(item && {
          description: (
            <>
              <span className="font-mono">{item.code}</span>
              {!item.active && ' · Inactive'}
            </>
          ),
        })}
        place={place}
        dirty={dirty}
        busy={busy}
        problem={problem ?? (loading.error && !item ? actionError(loading.error) : null)}
        submitLabel={
          !ready || !(canEdit || canPrice)
            ? null
            : !canEdit
              ? 'Save price'
              : isPackage
                ? 'Save package'
                : 'Save test'
        }
        errors={errors}
        extra={
          item &&
          canEdit && (
            <Button
              variant={item.active ? 'dangerOutline' : 'secondary'}
              disabled={busy}
              onClick={() => {
                setTurning(true);
              }}
            >
              {item.active ? 'Make inactive' : 'Make active'}
            </Button>
          )
        }
        onSubmit={submit}
        onClose={onClose}
      >
        {!ready && !loading.error && (
          <p role="status" className="text-muted">
            Loading…
          </p>
        )}
        {ready && (
          <>
            {!canEdit && canPrice && (
              <QuietNote>You can change the price. A Lab Admin changes the rest.</QuietNote>
            )}
            <div className="grid gap-3 sm:grid-cols-[140px_1fr]">
              <Field
                label="Code"
                className="font-mono"
                spellCheck={false}
                maxLength={20}
                {...text('code')}
              />
              <Field label="Name" maxLength={120} {...text('name')} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField
                label="Category"
                options={[
                  { value: '', label: 'Pick one' },
                  ...catalogue.categories.map((c) => ({ value: c.id, label: c.name })),
                ]}
                value={form.categoryId}
                error={errors['categoryId']}
                disabled={!canEdit}
                onChange={(e) => {
                  change({ categoryId: e.target.value, subcategoryId: '' });
                }}
              />
              <SelectField
                label="Subcategory"
                options={[
                  { value: '', label: 'None' },
                  ...(category?.subcategories ?? []).map((s) => ({ value: s.id, label: s.name })),
                ]}
                value={form.subcategoryId}
                error={errors['subcategoryId']}
                disabled={!canEdit}
                onChange={(e) => {
                  change({ subcategoryId: e.target.value });
                }}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <Field
                  label="Price (KES)"
                  inputMode="decimal"
                  hint="Without a price it can't be ordered."
                  maxLength={20}
                  {...text('price')}
                />
                {item?.priceSet && (
                  <p className="text-subtle">
                    Changed {dayLabel(item.priceSet.at)}
                    {item.priceSet.by && ` by ${item.priceSet.by}`}
                  </p>
                )}
              </div>
              <Field
                label="Turnaround in hours (optional)"
                inputMode="numeric"
                maxLength={4}
                {...text('turnaround')}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField
                label="Result type"
                options={kinds.map((k) => ({ value: k, label: KIND_LABELS[k] }))}
                value={form.kind}
                error={errors['kind']}
                disabled={!canEdit || kinds.length === 1}
                onChange={(e) => {
                  change({ kind: e.target.value as TestKind });
                }}
              />
              {form.kind === 'number' && <Field label="Unit" maxLength={30} {...text('unit')} />}
            </div>
            {!isPackage && (
              <>
                <SelectField
                  label="Default specimen"
                  options={[
                    { value: '', label: 'None' },
                    ...specimens.map((s) => ({ value: s, label: s })),
                    { value: OTHER, label: 'Another one…' },
                  ]}
                  hint="Filled in when this test is ordered. Staff can change it per visit."
                  value={form.otherSpecimen ? OTHER : form.specimen}
                  disabled={!canEdit}
                  onChange={(e) => {
                    const other = e.target.value === OTHER;
                    change({ otherSpecimen: other, specimen: other ? '' : e.target.value });
                  }}
                />
                {form.otherSpecimen && (
                  <Field
                    label="Name of the specimen"
                    maxLength={60}
                    autoComplete="off"
                    value={form.specimen}
                    error={errors['specimen']}
                    onChange={(e) => {
                      change({ specimen: e.target.value });
                    }}
                  />
                )}
              </>
            )}
            {form.kind === 'number' && (
              <Ranges
                ranges={form.ranges}
                errors={errors}
                disabled={!canEdit}
                onChange={(ranges) => {
                  change({ ranges });
                }}
              />
            )}
            {isPackage && (
              <Members
                items={catalogue.items}
                tests={form.tests}
                error={errors['tests']}
                disabled={!canEdit}
                onChange={(tests) => {
                  change({ tests });
                }}
              />
            )}
            <TextArea
              label="Explanation on the report (optional)"
              rows={3}
              maxLength={2000}
              {...text('explanation')}
            />
            {item && item.inPackages.length > 0 && (
              <p className="break-words text-muted">
                In these packages: {item.inPackages.map((p) => p.name).join(', ')}
              </p>
            )}
            {(canEdit || canPrice) && (
              <QuietNote>
                Changes apply to new orders. Old orders and reports keep the details they had.
              </QuietNote>
            )}
          </>
        )}
      </FormDialog>
      {turning && item && (
        <ConfirmDialog
          title={item.active ? `Make ${item.code} inactive?` : `Make ${item.code} active again?`}
          text={
            item.active
              ? "It can't be ordered any more. Old orders and reports keep it, and you can make it active again."
              : 'It can be ordered again, at the price it has now.'
          }
          confirm={item.active ? 'Make inactive' : 'Make active'}
          danger={item.active}
          busy={busy}
          onConfirm={() => void turn(item)}
          onCancel={() => {
            setTurning(false);
          }}
        />
      )}
    </>
  );
}
