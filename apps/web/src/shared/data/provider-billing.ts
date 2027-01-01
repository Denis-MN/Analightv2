// Invoices to providers (W-34, W-35). Patient names, so never useKept(). Every key starts
// like the patient invoices', so a change of one brings the other up to date.
import {
  getProviderActivity,
  getProviderBalances,
  getProviderInvoice,
  listAllProviderInvoices,
  listBillable,
  listProviderInvoices,
  listProviderPatients,
  type AnswerOf,
  type PROVIDER_INVOICE_STATUSES,
  type ProviderPaymentMethod,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';
import { billingKey } from './billing.js';

export type ProviderInvoice = AnswerOf<typeof getProviderInvoice>;
export type ProviderInvoiceRow = AnswerOf<typeof listProviderInvoices>['data'][number];
export type ProviderBalances = AnswerOf<typeof getProviderBalances>;
export type ProviderActivity = AnswerOf<typeof getProviderActivity>;
export type BillableVisit = AnswerOf<typeof listBillable>['data'][number];
export type Dates = Readonly<Record<'from' | 'to', string>>;
/** from and to, when someone picked them. */
export type Days = Readonly<Record<string, string>>;

/** Each call counts the patients it shows (SEC-C-71), so not again for every small thing. */
export const billableQuery = (labId: string, providerId: string, days: Days) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'billable', providerId, days],
    queryFn: () =>
      call(listBillable, {
        params: { labId, providerId },
        ...(Object.keys(days).length > 0 ? { query: days } : {}),
      }),
    staleTime: 60_000,
  });
export const providerBalancesQuery = (labId: string) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'provider-balances'],
    queryFn: () => call(getProviderBalances, { params: { labId } }),
  });
/** Patient names: counted too, and never useKept(). */
export const providerPatientsQuery = (labId: string, providerId: string, days: Dates) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'provider-patients', providerId, days],
    queryFn: () => call(listProviderPatients, { params: { labId, providerId }, query: days }),
    staleTime: 60_000,
  });
export const providerActivityQuery = (labId: string, providerId: string, days: Dates) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'provider-activity', providerId, days],
    queryFn: () => call(getProviderActivity, { params: { labId, providerId }, query: days }),
  });
/** Of every provider. */
export const allProviderInvoicesQuery = (labId: string) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'provider-invoices'],
    queryFn: () => call(listAllProviderInvoices, { params: { labId } }),
  });
export const providerInvoicesQuery = (labId: string, providerId: string) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'provider-invoices', providerId],
    queryFn: async () => (await call(listProviderInvoices, { params: { labId, providerId } })).data,
  });
export const providerInvoiceQuery = (labId: string, providerInvoiceId: string) =>
  queryOptions({
    queryKey: [...billingKey(labId), 'provider-invoice', providerInvoiceId],
    queryFn: () => call(getProviderInvoice, { params: { labId, providerInvoiceId } }),
  });

export const PROVIDER_INVOICE_STATUS: Readonly<
  Record<
    (typeof PROVIDER_INVOICE_STATUSES)[number],
    { readonly label: string; readonly tone: 'amber' | 'blue' | 'green' | 'red' | 'neutral' }
  >
> = {
  issued: { label: 'Issued', tone: 'blue' },
  partially_paid: { label: 'Partially paid', tone: 'amber' },
  paid: { label: 'Paid', tone: 'green' },
  overdue: { label: 'Overdue', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};
export const PROVIDER_METHOD: Readonly<
  Record<ProviderPaymentMethod, { readonly label: string; readonly reference: string }>
> = {
  cheque: { label: 'Cheque', reference: 'Cheque number' },
  bank: { label: 'Bank transfer', reference: 'Bank reference' },
  mpesa: { label: 'M-Pesa', reference: 'M-Pesa code' },
};

/** Whole cents, so sums are exact. */
export const centsOf = (money: string): number => Math.round(Number(money) * 100);
export const moneyOf = (cents: number): string => (cents / 100).toFixed(2);
export const visitsLabel = (n: number): string => `${String(n)} ${n === 1 ? 'visit' : 'visits'}`;
/** The visits ticked on the provider's page, on the way to its next invoice. Ids, in memory. */
export const pickedKey = (labId: string, providerId: string) =>
  [...billingKey(labId), 'picked', providerId] as const;
