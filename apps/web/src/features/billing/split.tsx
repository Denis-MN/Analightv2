// How a provider's payment is shared over its patient invoices (W-35). REQ-PRV-06.
import type { ReactNode } from 'react';
import { amountOf, plainAmount } from '../../shared/data/billing.js';
import { priceLabel } from '../../shared/data/catalogue.js';
import { centsOf, moneyOf, type ProviderInvoice } from '../../shared/data/provider-billing.js';
import { LinkButton } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';

export interface Share {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly patient: string;
  /** What it owes, in cents. */
  readonly owes: number;
}
/** What is typed for each patient invoice. */
export type Typed = Readonly<Record<string, string>>;

/** back: a payment about to be shared again, whose own part is free to use. */
export const sharesOf = (
  n: ProviderInvoice,
  back: ProviderInvoice['payments'][number] | null = null,
): readonly Share[] =>
  n.items.map((i) => ({
    id: i.invoiceId,
    invoiceNumber: i.invoiceNumber,
    patient: i.patient.fullName,
    owes:
      centsOf(i.total) -
      centsOf(i.paid) +
      centsOf(back?.split.find((s) => s.invoiceId === i.invoiceId)?.amount ?? '0'),
  }));

/** Fills each patient invoice before the next. The server does the same. */
export function oldestFirst(shares: readonly Share[], amount: number): Typed {
  let left = amount;
  const typed: Record<string, string> = {};
  for (const s of shares) {
    const part = Math.min(left, s.owes);
    if (part <= 0) continue;
    typed[s.id] = plainAmount(moneyOf(part));
    left -= part;
  }
  return typed;
}

const partOf = (typed: string | undefined): number | null => {
  if (typed === undefined || typed.trim() === '') return 0;
  const amount = amountOf(typed);
  return amount === null ? null : centsOf(amount);
};
const wrongPart = (s: Share, typed: Typed): string | null => {
  const part = partOf(typed[s.id]);
  if (part === null) return 'Enter an amount like 1500 or 1500.50';
  return part > s.owes ? `It owes only ${priceLabel(moneyOf(s.owes))}.` : null;
};
const sumOf = (shares: readonly Share[], typed: Typed): number =>
  shares.reduce((sum, s) => sum + (partOf(typed[s.id]) ?? 0), 0);

/** What to send, or null while something in it is wrong. */
export function splitOf(
  shares: readonly Share[],
  typed: Typed,
  amount: number,
): { readonly invoiceId: string; readonly amount: string }[] | null {
  if (shares.some((s) => wrongPart(s, typed) !== null)) return null;
  if (sumOf(shares, typed) !== amount) return null;
  return shares.flatMap((s) => {
    const part = partOf(typed[s.id]) ?? 0;
    return part > 0 ? [{ invoiceId: s.id, amount: moneyOf(part) }] : [];
  });
}

export function SplitFields({
  shares,
  typed,
  amount,
  tried,
  all,
  onAll,
  onChange,
  children,
}: {
  readonly shares: readonly Share[];
  readonly typed: Typed;
  /** In cents. */
  readonly amount: number;
  /** Someone tried to save, so say what is wrong. */
  readonly tried: boolean;
  /** Also the ones that get nothing. */
  readonly all: boolean;
  readonly onAll: () => void;
  readonly onChange: (typed: Typed) => void;
  readonly children?: ReactNode;
}) {
  const owing = shares.filter((s) => s.owes > 0);
  const shown = all ? owing : owing.filter((s) => typed[s.id] !== undefined);
  const others = owing.length - shown.length;
  const sum = sumOf(shares, typed);
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 font-medium text-muted">How it's split</legend>
      {children}
      <ul className="flex flex-col gap-3">
        {shown.map((s) => (
          <li key={s.id} className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-mono">{s.invoiceNumber}</p>
              <p className="break-words text-muted">
                {s.patient}, owes {priceLabel(moneyOf(s.owes))}
              </p>
            </div>
            <div className="w-32 shrink-0">
              <Field
                label={`Amount for ${s.invoiceNumber}`}
                labelHidden
                inputMode="decimal"
                className="text-right font-mono"
                value={typed[s.id] ?? ''}
                error={tried ? wrongPart(s, typed) : null}
                onChange={(e) => {
                  onChange({ ...typed, [s.id]: e.target.value });
                }}
              />
            </div>
          </li>
        ))}
      </ul>
      {others > 0 && (
        <p className="text-muted">
          {others === 1
            ? '1 other patient invoice gets nothing.'
            : `${String(others)} other patient invoices get nothing.`}{' '}
          <LinkButton onClick={onAll}>Show {others === 1 ? 'it' : 'them'}</LinkButton>
        </p>
      )}
      <p
        role={tried && sum !== amount ? 'alert' : undefined}
        className={tried && sum !== amount ? 'text-danger' : 'font-medium'}
      >
        {tried && sum !== amount
          ? `The split adds up to ${priceLabel(moneyOf(sum))}. It must equal the payment, ${priceLabel(moneyOf(amount))}.`
          : `Split: ${priceLabel(moneyOf(sum))} of ${priceLabel(moneyOf(amount))}`}
      </p>
    </fieldset>
  );
}
