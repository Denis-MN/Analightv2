// Patient invoices of one lab (W-14, W-15). Patient names, so never useKept().
import {
  getFinanceOverview,
  getInvoice,
  searchInvoices,
  type AnswerOf,
  type PaymentMethod,
  type SentBodyOf,
  type MoneyKind,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type FinanceOverview = AnswerOf<typeof getFinanceOverview>;
export type Invoice = AnswerOf<typeof getInvoice>;

export const billingKey = (labId: string) => ['lab', labId, 'billing'] as const;

/** Starts like the invoices' keys, so a payment brings it up to date. */
export const financeQuery = (labId: string) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'finance'],
    queryFn: () => call(getFinanceOverview, { params: { labId } }),
  });

/** Each call is a look at the patient, and is recorded (SEC-B-15). */
export const invoiceQuery = (labId: string, invoiceId: string) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'invoice', invoiceId],
    queryFn: () => call(getInvoice, { params: { labId, invoiceId } }),
  });

export type InvoiceSearch = SentBodyOf<typeof searchInvoices>;
export type InvoicesFound = AnswerOf<typeof searchInvoices>;
// The words typed are part of the key. Keys live in memory only (SEC-B-06).
export const invoiceSearchQuery = (labId: string, search: InvoiceSearch) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'search', search],
    queryFn: ({ signal }) => call(searchInvoices, { params: { labId }, body: search, signal }),
  });

export const METHOD: Readonly<
  Record<PaymentMethod, { readonly label: string; readonly reference: string }>
> = {
  mpesa: { label: 'M-Pesa', reference: 'M-Pesa code' },
  cash: { label: 'Cash', reference: 'Receipt number' },
  card: { label: 'Card', reference: 'Card slip number' },
  bank: { label: 'Bank', reference: 'Bank reference' },
};

/** What the API takes for "1,500" or "1500.5", or null when it isn't an amount. */
export function amountOf(typed: string): string | null {
  const plain = typed.replace(/[,\s]/g, '');
  return /^\d{1,8}(\.\d{1,2})?$/.test(plain) ? plain : null;
}
/** "1500" for 1500.00, to type over. */
export const plainAmount = (money: string): string => money.replace(/\.00$/, '');
/** A day some days later, or earlier. Days only, so no time zone is in it. */
export const plusDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The lines of the daily money card (D-125), and what the activity log is asked for. */
export const MONEY_LABELS: Readonly<Record<MoneyKind, string>> = {
  voided_payment: 'Voided payments',
  written_off: 'Written off',
  cancelled_order: 'Cancelled orders',
  moved_to_credit: 'Moved from cash to credit',
  large_discount: 'Large discounts (50% or more)',
  changed_split: 'Payment splits changed',
};
