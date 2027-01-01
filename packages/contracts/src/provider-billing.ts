// One invoice to a provider for many credit visits (P1-13a). REQ-PRV-05. Screens: W-34, W-35.
//
// These answers hold test names and prices, and never a result (REQ-ACC-23). The server
// works out every sum.
import { z } from 'zod';
import { PROVIDER_KINDS } from './providers.js';
import { defineRoute } from './routes.js';
import { line } from './text.js';

/** On one provider invoice, and in one list to pick from. */
export const VISITS_PER_PROVIDER_INVOICE = 500;
export const PROVIDER_INVOICES_MOST = 500;
export const PROVIDER_INVOICE_STATUSES = ['issued', 'overdue', 'cancelled'] as const;

const money = z.string().regex(/^\d{1,12}\.\d{2}$/);
const visit = z.strictObject({
  /** The patient invoice of the visit. */
  invoiceId: z.uuid(),
  invoiceNumber: z.string(),
  visit: z.strictObject({ id: z.uuid(), visitNumber: z.string() }),
  date: z.iso.date(),
  patient: z.strictObject({ id: z.uuid(), patientNumber: z.string(), fullName: z.string() }),
  memberNumber: z.string().nullable(),
  /** Cancelled ones are left out. */
  tests: z.array(
    z.strictObject({ code: z.string(), name: z.string(), listPrice: money, price: money }),
  ),
  discount: money,
  total: money,
});
const row = {
  id: z.uuid(),
  invoiceNumber: z.string(),
  /** Overdue from the day after the due date. */
  status: z.enum(PROVIDER_INVOICE_STATUSES),
  /** The first and last visit on it. */
  periodFrom: z.iso.date(),
  periodTo: z.iso.date(),
  issueDate: z.iso.date(),
  dueDate: z.iso.date(),
  visits: z.int(),
  total: money,
};
const makes = { kind: 'lab', permission: 'billing.provider_invoices.manage' } as const;
const PROVIDER = '/labs/:labId/providers/:providerId';
const PROVIDER_INVOICE = '/labs/:labId/provider-invoices/:providerInvoiceId';

export const listBillable = defineRoute({
  id: 'listBillable',
  method: 'GET',
  path: `${PROVIDER}/billable`,
  summary:
    "The provider's credit visits on no provider invoice yet, oldest first, 500 at most. from and to are days in the lab, both included. more: there are others, so pick fewer days. Every look is recorded (SEC-B-15), and counts toward the 3,000 patients an hour of the patient search (SEC-C-71).",
  access: makes,
  recordsView: true,
  query: z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional() }),
  response: z.strictObject({ data: z.array(visit), more: z.boolean() }),
});

export const createProviderInvoice = defineRoute({
  id: 'createProviderInvoice',
  method: 'POST',
  path: '/labs/:labId/provider-invoices',
  summary:
    "Makes one invoice for the chosen visits of a provider, with the next PRV number (REQ-PRV-05). Due by the provider's terms. From then on the prices, tests and payer of those visits stand. BILLABLE_CHANGED when one of them was billed or changed since, or they don't add up to expectedTotal. Only a verified lab gives out invoices (D-02). The Idempotency-Key stops a double.",
  access: makes,
  idempotent: true,
  body: z.strictObject({
    providerId: z.uuid(),
    /** Patient invoices, as the list has them. */
    invoiceIds: z
      .array(z.uuid())
      .min(1)
      .max(VISITS_PER_PROVIDER_INVOICE)
      .refine((ids) => new Set(ids).size === ids.length, 'each once'),
    /** What the person saw and agreed to. */
    expectedTotal: money,
  }),
  status: 201,
  response: z.strictObject({ id: z.uuid() }),
});

export const listProviderInvoices = defineRoute({
  id: 'listProviderInvoices',
  method: 'GET',
  path: `${PROVIDER}/provider-invoices`,
  summary: "The provider's invoices, newest first, the last 500. No patient is in it.",
  access: { kind: 'lab', permission: 'billing.read' },
  response: z.strictObject({ data: z.array(z.strictObject(row)) }),
});

export const getProviderInvoice = defineRoute({
  id: 'getProviderInvoice',
  method: 'GET',
  path: PROVIDER_INVOICE,
  summary:
    'One provider invoice with each visit, its tests and prices. Never a result. Every look is recorded (SEC-B-15). Its patients count toward the 3,000 an hour, once an hour for each person (SEC-C-71).',
  access: { kind: 'lab', permission: 'billing.read' },
  recordsView: true,
  response: z.strictObject({
    ...row,
    provider: z.strictObject({ id: z.uuid(), name: z.string(), kind: z.enum(PROVIDER_KINDS) }),
    /** The day it is in the lab now. */
    today: z.iso.date(),
    createdAt: z.iso.datetime(),
    createdBy: z.string().nullable(),
    cancelled: z
      .strictObject({ at: z.iso.datetime(), by: z.string().nullable(), reason: z.string() })
      .nullable(),
    items: z.array(visit),
  }),
});

export const cancelProviderInvoice = defineRoute({
  id: 'cancelProviderInvoice',
  method: 'POST',
  path: `${PROVIDER_INVOICE}/cancel`,
  summary:
    'Cancels a provider invoice for good, with a reason. Its visits can go on another one. Fresh MFA (REQ-ACC-16).',
  access: makes,
  stepUp: true,
  body: z.strictObject({ reason: line(200).pipe(z.string().min(3)) }),
  status: 204,
  response: z.null(),
});

export const PROVIDER_BILLING_ROUTES = [
  listBillable,
  createProviderInvoice,
  listProviderInvoices,
  getProviderInvoice,
  cancelProviderInvoice,
] as const;
