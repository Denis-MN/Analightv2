// One invoice to a provider for many credit visits (P1-13a). REQ-PRV-05. Screens: W-34, W-35.
//
// These answers hold test names and prices, and never a result (REQ-ACC-23). The server
// works out every sum.
import { z } from 'zod';
import { pdfLink, pdfUse } from './pdf-link.js';
import { PROVIDER_KINDS } from './providers.js';
import { defineRoute } from './routes.js';
import { line } from './text.js';

/** On one provider invoice, and in one list to pick from. */
export const VISITS_PER_PROVIDER_INVOICE = 500;
export const PROVIDER_INVOICES_MOST = 500;
export const PROVIDER_INVOICE_STATUSES = [
  'issued',
  'partially_paid',
  'paid',
  'overdue',
  'cancelled',
] as const;
export const PROVIDER_PAYMENT_METHODS = ['cheque', 'bank', 'mpesa'] as const;
export type ProviderPaymentMethod = (typeof PROVIDER_PAYMENT_METHODS)[number];

/** Why a link to an invoice stopped. */
export const LINK_ENDS = [
  'replaced',
  'cancelled',
  'email_changed',
  'provider_inactive',
  'tries',
] as const;

const money = z.string().regex(/^\d{1,12}\.\d{2}$/);
const sum = z.string().regex(/^\d{1,16}\.\d{2}$/);
/** What a person types: whole shillings, or with one or two decimals. More than zero. */
const typedMoney = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,2})?$/)
  .refine((s) => Number(s) > 0, 'more than zero');
const why = line(200).pipe(z.string().min(3));
const stamp = z.strictObject({
  at: z.iso.datetime(),
  by: z.string().nullable(),
  reason: z.string(),
});
const splits = z
  .array(z.strictObject({ invoiceId: z.uuid(), amount: typedMoney }))
  .min(1)
  .max(VISITS_PER_PROVIDER_INVOICE)
  .refine((s) => new Set(s.map((x) => x.invoiceId)).size === s.length, 'each once');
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
    z.strictObject({
      /** Of the patient invoice, to change its price. */
      lineId: z.uuid(),
      code: z.string(),
      name: z.string(),
      listPrice: money,
      price: money,
    }),
  ),
  discount: money,
  total: money,
});
const row = {
  id: z.uuid(),
  invoiceNumber: z.string(),
  /** Overdue from the day after the due date, for as long as anything is owed. */
  status: z.enum(PROVIDER_INVOICE_STATUSES),
  /** The first and last visit on it. */
  periodFrom: z.iso.date(),
  periodTo: z.iso.date(),
  issueDate: z.iso.date(),
  dueDate: z.iso.date(),
  visits: z.int(),
  total: sum,
  paid: sum,
  balance: sum,
};
const makes = { kind: 'lab', permission: 'billing.provider_invoices.manage' } as const;
const PROVIDER = '/labs/:labId/providers/:providerId';
const PROVIDER_INVOICE = '/labs/:labId/provider-invoices/:providerInvoiceId';

/** As the pages W-33 and W-34. Not billing.read, which every role has. */
const reads = { kind: 'lab', permission: 'providers.read' } as const;

export const getProviderBalances = defineRoute({
  id: 'getProviderBalances',
  method: 'GET',
  path: '/labs/:labId/provider-balances',
  summary:
    'What providers owe the lab as of today, in all and for each (REQ-PRV-07, W-33). Counts and sums only, no patient. A provider with nothing owed and no patient this month is left out.',
  access: reads,
  response: z.strictObject({
    owed: sum,
    overdue: sum,
    overdueProviders: z.int(),
    notBilled: sum,
    notBilledVisits: z.int(),
    collectedThisMonth: sum,
    providers: z.array(
      z.strictObject({
        providerId: z.uuid(),
        patientsThisMonth: z.int(),
        owed: sum,
        overdue: sum,
      }),
    ),
  }),
});

/** The longest period to ask about, two years. */
export const ACTIVITY_DAYS_MOST = 731;
const period = z.strictObject({ from: z.iso.date(), to: z.iso.date() }).refine(({ from, to }) => {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  return days >= 0 && days <= ACTIVITY_DAYS_MOST;
}, 'from before to, two years at most');

export const getProviderActivity = defineRoute({
  id: 'getProviderActivity',
  method: 'GET',
  path: `${PROVIDER}/activity`,
  summary:
    'One provider in a period (REQ-PRV-07, W-34). from and to are days in the lab, both included, two years at most. Counts and sums only, no patient. pending is what is still owed on provider invoices issued in the period. aging is everything owed as of today, by days past the due date.',
  access: reads,
  query: period,
  response: z.strictObject({
    today: z.iso.date(),
    patients: z.int(),
    visits: z.int(),
    pending: sum,
    overdue: sum,
    collected: sum,
    notBilled: sum,
    notBilledVisits: z.int(),
    /** Every month the period touches, with what was paid in it. */
    months: z.array(z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/), collected: sum })),
    aging: z.strictObject({
      notDue: sum,
      late1To30: sum,
      late31To60: sum,
      late61To90: sum,
      lateOver90: sum,
    }),
  }),
});

export const PROVIDER_PATIENTS_MOST = 500;
export const listProviderPatients = defineRoute({
  id: 'listProviderPatients',
  method: 'GET',
  path: `${PROVIDER}/patients`,
  summary:
    'The patients whose credit visits this provider pays for in the period, with how many visits and what they come to (W-34). Most money first, 500 at most. Never a test or a result. Every look is recorded (SEC-B-15), and counts toward the 3,000 patients an hour (SEC-C-71).',
  access: reads,
  recordsView: true,
  query: period,
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        id: z.uuid(),
        patientNumber: z.string(),
        fullName: z.string(),
        visits: z.int(),
        amount: sum,
      }),
    ),
    more: z.boolean(),
  }),
});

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

export const listAllProviderInvoices = defineRoute({
  id: 'listAllProviderInvoices',
  method: 'GET',
  path: '/labs/:labId/provider-invoices',
  summary:
    'The invoices of every provider, newest first, the last 500 (W-14). more: there are older ones, on the page of each provider. No patient is in it.',
  access: reads,
  response: z.strictObject({
    data: z.array(
      z.strictObject({ ...row, provider: z.strictObject({ id: z.uuid(), name: z.string() }) }),
    ),
    more: z.boolean(),
  }),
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
    cancelled: stamp.nullable(),
    /** The last time it was sent to the provider (D-120). live: the link still works. */
    sent: z
      .strictObject({
        at: z.iso.datetime(),
        to: z.string(),
        by: z.string().nullable(),
        until: z.iso.datetime(),
        live: z.boolean(),
        openedAt: z.iso.datetime().nullable(),
        ended: z.enum(LINK_ENDS).nullable(),
      })
      .nullable(),
    /** paid: what was split to it. */
    items: z.array(z.strictObject({ ...visit.shape, paid: money })),
    /** Oldest first, voided ones too (REQ-FIN-06). */
    payments: z.array(
      z.strictObject({
        id: z.uuid(),
        amount: money,
        method: z.enum(PROVIDER_PAYMENT_METHODS),
        reference: z.string(),
        paidOn: z.iso.date(),
        recordedAt: z.iso.datetime(),
        recordedBy: z.string().nullable(),
        voided: stamp.nullable(),
        /** As it is now, or as it was when the payment was voided. In the order of the items. */
        split: z.array(z.strictObject({ invoiceId: z.uuid(), amount: money })),
        /** The last time the split was changed. */
        splitChanged: stamp.nullable(),
      }),
    ),
  }),
});

export const downloadProviderInvoice = defineRoute({
  id: 'downloadProviderInvoice',
  method: 'POST',
  path: `${PROVIDER_INVOICE}/pdf`,
  summary:
    'A private link to the PDF of the provider invoice as it is now, valid for 60 seconds (REQ-PRV-05). The same file while nothing on it changed. preparing: it is being made, so ask again in a few seconds. Only a verified lab gives out invoices (D-02). Every download is recorded, and its patients count like opening it on screen (SEC-C-71).',
  access: { kind: 'lab', permission: 'billing.read' },
  body: pdfUse,
  response: pdfLink,
});

export const sendProviderInvoice = defineRoute({
  id: 'sendProviderInvoice',
  method: 'POST',
  path: `${PROVIDER_INVOICE}/send`,
  summary:
    "Emails the provider's billing address that this invoice is ready, with a link that works for 48 hours (D-120). The email holds no patient, test or sum. The link opens the PDF as it is now, after a code sent to the same address. Sending again ends the link before. preparing: the PDF is being made and nothing was sent yet, so ask again in a few seconds. PROVIDER_NO_ADDRESS without a billing email. 5 an hour for each provider, then RATE_LIMITED.",
  access: makes,
  response: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('sent'), to: z.string(), until: z.iso.datetime() }),
    z.strictObject({ state: z.literal('preparing') }),
  ]),
});

// The page of the link (P-12). Nobody is signed in. Any link that can't be used gets the same
// NOT_FOUND: unknown, used, ended or too old (security/50). 10 requests a minute from one
// address. The token is never in an address, only in a body.
const token = z.string().max(100);
const visitor = { kind: 'public' } as const;
const LINK = '/provider-invoice-link';

export const openInvoiceLink = defineRoute({
  id: 'openInvoiceLink',
  method: 'POST',
  path: LINK,
  summary: 'Which lab sent this link, and until when it works. Sends nothing and uses nothing.',
  access: visitor,
  body: z.strictObject({ token }),
  response: z.strictObject({
    laboratory: z.string(),
    until: z.iso.datetime(),
    codesLeft: z.int(),
  }),
});

export const sendInvoiceCode = defineRoute({
  id: 'sendInvoiceCode',
  method: 'POST',
  path: `${LINK}/code`,
  summary:
    'Emails a 6 digit code to the address the link was sent to. It works for 10 minutes, and ends the code before. 3 for each link, a minute apart. sent: false when it is too soon or none are left.',
  access: visitor,
  body: z.strictObject({ token }),
  response: z.strictObject({ sent: z.boolean(), codesLeft: z.int(), waitSeconds: z.int() }),
});

const opened = {
  /** The PDF, for 60 seconds. */
  url: z.url(),
  downloadsLeft: z.int(),
  /** The last moment to download again. */
  until: z.iso.datetime(),
};
export const unlockInvoiceLink = defineRoute({
  id: 'unlockInvoiceLink',
  method: 'POST',
  path: `${LINK}/open`,
  summary:
    'Opens the invoice with the code, and uses the link. grant downloads it again from the same page for 15 minutes. wrong: the fifth wrong code ends the link. expired: no code was sent in the last 10 minutes, and nothing is counted.',
  access: visitor,
  body: z.strictObject({ token, code: z.string().regex(/^\d{6}$/) }),
  response: z.discriminatedUnion('state', [
    z.strictObject({
      state: z.literal('open'),
      laboratory: z.string(),
      invoiceNumber: z.string(),
      grant: z.string(),
      ...opened,
    }),
    z.strictObject({ state: z.literal('wrong'), triesLeft: z.int() }),
    z.strictObject({ state: z.literal('expired') }),
  ]),
});

export const downloadInvoiceAgain = defineRoute({
  id: 'downloadInvoiceAgain',
  method: 'POST',
  path: `${LINK}/download`,
  summary: 'The same PDF again, with the grant, within 15 minutes and 5 times in all.',
  access: visitor,
  body: z.strictObject({ token, grant: z.string().max(100) }),
  response: z.strictObject(opened),
});

export const cancelProviderInvoice = defineRoute({
  id: 'cancelProviderInvoice',
  method: 'POST',
  path: `${PROVIDER_INVOICE}/cancel`,
  summary:
    'Cancels a provider invoice nothing is paid on, for good, with a reason. Its visits can go on another one. Fresh MFA (REQ-ACC-16).',
  access: makes,
  stepUp: true,
  body: z.strictObject({ reason: why }),
  status: 204,
  response: z.null(),
});

export const recordProviderPayment = defineRoute({
  id: 'recordProviderPayment',
  method: 'POST',
  path: `${PROVIDER_INVOICE}/payments`,
  summary:
    'Writes down what a provider paid on its invoice, all of it or a part, with the cheque number, bank reference or M-Pesa code (REQ-PRV-06). split: how it is shared over the patient invoices, to the last cent. null: oldest first. Never more than is owed. An M-Pesa code pays once in a lab. The Idempotency-Key stops a double.',
  access: makes,
  idempotent: true,
  body: z
    .strictObject({
      amount: typedMoney,
      method: z.enum(PROVIDER_PAYMENT_METHODS),
      reference: line(60),
      /** In the lab's time zone. Not later than today. */
      paidOn: z.iso.date(),
      split: splits.nullable(),
    })
    .refine((p) => p.method !== 'mpesa' || /^[A-Za-z0-9]{8,12}$/.test(p.reference), {
      path: ['reference'],
      error: 'an M-Pesa code',
    }),
  status: 201,
  response: z.strictObject({ id: z.uuid() }),
});

export const changePaymentSplit = defineRoute({
  id: 'changePaymentSplit',
  method: 'PUT',
  path: '/labs/:labId/payments/:paymentId/split',
  summary:
    "Shares a provider's payment out again over the patient invoices of the same provider invoice, with a reason (REQ-PRV-06). It must add up to the payment. The split before stays in the history. Fresh MFA (SEC-B-38).",
  access: makes,
  stepUp: true,
  body: z.strictObject({ split: splits, reason: why }),
  status: 204,
  response: z.null(),
});

export const PROVIDER_BILLING_ROUTES = [
  listBillable,
  createProviderInvoice,
  listProviderInvoices,
  listAllProviderInvoices,
  getProviderInvoice,
  downloadProviderInvoice,
  getProviderBalances,
  getProviderActivity,
  listProviderPatients,
  sendProviderInvoice,
  openInvoiceLink,
  sendInvoiceCode,
  unlockInvoiceLink,
  downloadInvoiceAgain,
  cancelProviderInvoice,
  recordProviderPayment,
  changePaymentSplit,
] as const;
