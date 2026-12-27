// The cart (W-06). REQ-ORD-02, REQ-ORD-03, REQ-PRV-02, D-105.
import { X } from 'lucide-react';
import { useState, type ReactNode, type Ref } from 'react';
import { priceLabel } from '../../shared/data/catalogue.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { SelectField } from '../../shared/ui/field.js';
import { WarnNote } from '../../shared/ui/surface.js';
import { benchTests, changedPrices, countOf, subtotalOf, type CartLine } from './cart.js';

export function CartPanel({
  cart,
  specimens,
  errors,
  billedTo,
  problem,
  busy,
  ready,
  panelRef,
  onSpecimen,
  onRemove,
  onConfirm,
}: {
  readonly cart: readonly CartLine[];
  readonly specimens: readonly string[];
  readonly errors: Readonly<Record<string, string>>;
  /** Credit: who pays. null: cash. */
  readonly billedTo: string | null;
  readonly problem: ReactNode;
  readonly busy: boolean;
  /** Everything it needs is loaded. */
  readonly ready: boolean;
  readonly panelRef: Ref<HTMLElement>;
  readonly onSpecimen: (itemId: string, testIds: readonly string[], specimen: string) => void;
  readonly onRemove: (itemId: string) => void;
  readonly onConfirm: () => void;
}) {
  const changed = changedPrices(cart);
  return (
    <section
      ref={panelRef}
      aria-label="Cart"
      className="flex min-w-0 flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm min-[1100px]:sticky min-[1100px]:top-4 min-[1100px]:max-h-[calc(100vh-32px)] min-[1100px]:overflow-y-auto"
    >
      <div>
        <h2 className="text-h3">Cart</h2>
        <p role="status" className="text-muted">
          {countOf(cart.length, 'item')} · {countOf(benchTests(cart), 'bench test')}
        </p>
      </div>
      {cart.length > 0 && (
        <ul className="flex flex-col">
          {cart.map((l) => (
            <CartItem
              key={l.itemId}
              line={l}
              specimens={specimens}
              error={errors[l.itemId]}
              onSpecimen={(testIds, specimen) => {
                onSpecimen(l.itemId, testIds, specimen);
              }}
              onRemove={() => {
                onRemove(l.itemId);
              }}
            />
          ))}
        </ul>
      )}
      <p className="flex justify-between gap-3 text-h3">
        Subtotal <span className="font-mono">{priceLabel(subtotalOf(cart))}</span>
      </p>
      {billedTo === null ? (
        <p className="text-muted">
          Confirming creates the invoice for this visit, due in 7 days. The final total is set on
          the server.
        </p>
      ) : (
        <div className="rounded-sm bg-badge-blue-bg px-3 py-2 text-badge-blue-fg">
          <p className="font-semibold break-words">Credit: billed to {billedTo}</p>
          <p>
            Nothing to collect from the patient. Finance agrees the prices before it goes on the
            provider's statement.
          </p>
        </div>
      )}
      <div aria-live="polite" className="flex flex-col gap-4 empty:hidden">
        {changed > 0 && (
          <WarnNote>
            Prices changed for {countOf(changed, 'test')}. New subtotal{' '}
            {priceLabel(subtotalOf(cart))}.
          </WarnNote>
        )}
        {problem}
      </div>
      <Button
        className="w-full"
        busy={busy}
        disabled={cart.length === 0 || !ready}
        title={cart.length === 0 ? 'Add at least one test' : undefined}
        onClick={onConfirm}
      >
        Confirm order
      </Button>
      {cart.length === 0 && <p className="text-center text-muted">Add at least one test.</p>}
    </section>
  );
}

function CartItem({
  line: l,
  specimens,
  error,
  onSpecimen,
  onRemove,
}: {
  readonly line: CartLine;
  readonly specimens: readonly string[];
  readonly error: string | undefined;
  readonly onSpecimen: (testIds: readonly string[], specimen: string) => void;
  readonly onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const tests = l.tests ?? [];
  const kinds = new Set(tests.map((t) => t.specimen));
  const several = kinds.size > 1;
  const pick = (name: string, ids: readonly string[], value: string | null, wrong?: string) => (
    <SelectField
      label={`Specimen for ${name}`}
      labelHidden
      options={[
        ...(value === null ? [{ value: '', label: 'Choose' }] : []),
        ...[...new Set([...(value === null ? [] : [value]), ...specimens])].map((s) => ({
          value: s,
          label: s,
        })),
      ]}
      value={value ?? ''}
      error={wrong}
      onChange={(e) => {
        onSpecimen(ids, e.target.value);
      }}
    />
  );
  return (
    <li className="flex flex-col gap-2 border-b border-line py-3 first:pt-0 last:border-0">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium break-words">{l.name}</p>
          <p className="text-small text-muted">
            {l.isPackage
              ? l.tests
                ? `Package, ${countOf(tests.length, 'test')} ${tests.length === 1 ? 'goes' : 'go'} to the bench`
                : 'Loading the tests in it…'
              : 'Single test'}
          </p>
        </div>
        <span className="shrink-0 pt-px font-mono">{!l.gone && priceLabel(l.price)}</span>
        <button
          type="button"
          aria-label={`Remove ${l.name}`}
          onClick={onRemove}
          className="grid size-7 shrink-0 place-items-center rounded-sm text-muted hover:bg-sunken pointer-coarse:size-11"
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {!l.gone && tests.length > 0 && !several && (
        // One for all of them, which is nearly always right.
        <>
          {pick(
            l.name,
            tests.map((t) => t.id),
            tests[0]?.specimen ?? null,
            error,
          )}
        </>
      )}
      {!l.gone && several && (
        <>
          <p className="flex justify-between gap-3">
            <span>Specimens: {countOf(kinds.size - (kinds.has(null) ? 1 : 0), 'kind')}</span>
            <LinkButton
              aria-expanded={open}
              aria-label={`${open ? 'Close' : 'Change'} the specimens of ${l.name}`}
              onClick={() => {
                setOpen(!open);
              }}
            >
              {open ? 'Close' : 'Change'}
            </LinkButton>
          </p>
          {(open || kinds.has(null)) && (
            <ul className="flex flex-col gap-2 rounded-sm bg-sunken p-3">
              {tests.map((t) => (
                <li key={t.id} className="flex flex-col gap-1">
                  <span className="break-words">{t.name}</span>
                  {pick(
                    t.name,
                    [t.id],
                    t.specimen,
                    error && t.specimen === null ? error : undefined,
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && (l.gone || (several && !kinds.has(null))) && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {l.gone && !error && (
        <p className="text-danger">This can't be ordered any more. Remove it.</p>
      )}
    </li>
  );
}
