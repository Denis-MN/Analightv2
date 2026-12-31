// Patient invoices of one lab (W-15). Patient names, so never useKept().
import { getInvoice, type AnswerOf, type PaymentMethod } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type Invoice = AnswerOf<typeof getInvoice>;

export const billingKey = (labId: string) => ['lab', labId, 'billing'] as const;

/** Each call is a look at the patient, and is recorded (SEC-B-15). */
export const invoiceQuery = (labId: string, invoiceId: string) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'invoice', invoiceId],
    queryFn: () => call(getInvoice, { params: { labId, invoiceId } }),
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
