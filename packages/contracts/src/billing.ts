// One patient invoice: prices, discount, payments, void and cancel (P1-12a).
// REQ-FIN-02, REQ-FIN-04 to 07, REQ-PRV-04. Screen: W-15.
//
// Everyone with billing.read sees these answers. They hold test names and prices, and
// never a result (REQ-ACC-23). The server works out every sum.
import { z } from 'zod';
import { PROVIDER_PAYMENT_METHODS } from './provider-billing.js';
import { PROVIDER_KINDS } from './providers.js';
import { defineRoute } from './routes.js';
import { line } from './text.js';
import { INVOICE_STATUSES } from './visits.js';

export const PAYMENT_METHODS = ['cash', 'mpesa', 'card', 'bank'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** A payment may be dated up to this many days before its invoice: paid ahead. */
export const PAID_AHEAD_DAYS = 31;

const money = z.string().regex(/^\d{1,12}\.\d{2}$/);
/** What a person types: whole shillings, or with one or two decimals. */
const typedMoney = z.string().regex(/^\d{1,8}(\.\d{1,2})?$/);
const moreThanZero = typedMoney.refine((s) => Number(s) > 0, 'more than zero');
const why = line(200).pipe(z.string().min(3));
const stamp = { at: z.iso.datetime(), by: z.string().nullable(), reason: z.string() };

const invoice = z.strictObject({
  id: z.uuid(),
  invoiceNumber: z.string(),
  /** Overdue from the day after the due date, for as long as anything is owed. */
  status: z.enum(INVOICE_STATUSES),
  visit: z.strictObject({ id: z.uuid(), visitNumber: z.string() }),
  patient: z.strictObject({ id: z.uuid(), patientNumber: z.string(), fullName: z.string() }),
  /** null: the patient pays. */
  billTo: z
    .strictObject({
      providerId: z.uuid(),
      name: z.string(),
      kind: z.enum(PROVIDER_KINDS),
      memberNumber: z.string().nullable(),
    })
    .nullable(),
  /** The last time who pays was changed. from: the provider before, or null for cash. */
  payerChanged: z.strictObject({ ...stamp, from: z.string().nullable() }).nullable(),
  /** The provider invoice it is on. From then on prices, tests and who pays stand (REQ-PRV-04). */
  providerInvoice: z.strictObject({ id: z.uuid(), invoiceNumber: z.string() }).nullable(),
  /** The provider who asked for the tests. keptFrom: the patient asked not to share (D-87). */
  requester: z.strictObject({ name: z.string(), keptFrom: z.boolean() }).nullable(),
  issueDate: z.iso.date(),
  /** null: on credit. */
  dueDate: z.iso.date().nullable(),
  lines: z.array(
    z.strictObject({
      id: z.uuid(),
      /** The catalogue's category, to group by. */
      category: z.string(),
      code: z.string(),
      name: z.string(),
      isPackage: z.boolean(),
      /** The catalogue's price on the day it was ordered. */
      listPrice: money,
      price: money,
      /** Who agreed another price for this invoice, and why (REQ-FIN-04). */
      changed: z.strictObject(stamp).nullable(),
      /** Its order is cancelled, so it doesn't count (D-114). */
      cancelled: z.boolean(),
    }),
  ),
  subtotal: money,
  discount: z
    .strictObject({
      kind: z.enum(['percent', 'amount']),
      value: money,
      label: z.string(),
      at: z.iso.datetime(),
      by: z.string().nullable(),
      /** What comes off. Never more than the subtotal. */
      amount: money,
    })
    .nullable(),
  total: money,
  paid: money,
  balance: money,
  /** Oldest first, voided ones too (REQ-FIN-06). */
  payments: z.array(
    z.strictObject({
      id: z.uuid(),
      amount: money,
      method: z.enum(PAYMENT_METHODS),
      reference: z.string().nullable(),
      paidOn: z.iso.date(),
      recordedAt: z.iso.datetime(),
      recordedBy: z.string().nullable(),
      voided: z.strictObject(stamp).nullable(),
    }),
  ),
  /** What the provider paid for this visit, through its own invoice. Oldest first. */
  providerPayments: z.array(
    z.strictObject({
      id: z.uuid(),
      invoiceNumber: z.string(),
      amount: money,
      method: z.enum(PROVIDER_PAYMENT_METHODS),
      reference: z.string(),
      paidOn: z.iso.date(),
      /** Who recorded it. */
      by: z.string().nullable(),
      /** Who shared it out again later. null: nobody did. */
      splitChangedBy: z.string().nullable(),
    }),
  ),
  cancelled: z.strictObject(stamp).nullable(),
  /** The day it is in the lab now. The last day a payment can be dated. */
  today: z.iso.date(),
});

const INVOICE = '/labs/:labId/invoices/:invoiceId';
const adjusts = { kind: 'lab', permission: 'billing.adjust' } as const;

export const getInvoice = defineRoute({
  id: 'getInvoice',
  method: 'GET',
  path: INVOICE,
  summary:
    'One patient invoice: lines, discount, payments and what is still owed. Never a result. Every look is recorded (SEC-B-15).',
  access: { kind: 'lab', permission: 'billing.read' },
  recordsView: true,
  response: invoice,
});

export const downloadInvoice = defineRoute({
  id: 'downloadInvoice',
  method: 'POST',
  path: `${INVOICE}/pdf`,
  summary:
    'A private link to the PDF of the invoice as it is now, valid for 60 seconds (REQ-FIN-08). The same file while nothing on it changed. preparing: it is being made, so ask again in a few seconds. For someone who may record payments this hands it to the patient, so a pending invoice becomes sent (D-46). Only a verified lab gives out invoices (D-02). Every download is recorded. print: the link opens in the browser instead of saving the file.',
  access: { kind: 'lab', permission: 'billing.read' },
  body: z.strictObject({ use: z.enum(['save', 'print']) }),
  response: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('ready'), url: z.url(), expiresAt: z.iso.datetime() }),
    z.strictObject({ state: z.literal('preparing') }),
  ]),
});

export const INVOICES_PER_PAGE = 25;
/** Sums of many invoices. */
const sum = z.string().regex(/^\d{1,16}\.\d{2}$/);

export const searchInvoices = defineRoute({
  id: 'searchInvoices',
  method: 'POST',
  path: '/labs/:labId/invoices/search',
  summary:
    'The patient invoices (REQ-FIN-01, REQ-FIN-03), newest first, 25 a page, with the sums of all that match. The words match an invoice number, patient name or patient ID. They are in the body, never in an address or a log (SEC-B-06). No test names and no results. Every search is recorded with its filters and the patients it showed, and counts toward the 3,000 patients an hour of the patient search (SEC-C-71, security/54).',
  access: { kind: 'lab', permission: 'billing.read' },
  reads: true,
  recordsItself: true,
  body: z.strictObject({
    term: z.string().trim().max(100).default(''),
    status: z.enum(INVOICE_STATUSES).nullable().default(null),
    payment: z.enum(['cash', 'credit']).nullable().default(null),
    providerId: z.uuid().nullable().default(null),
    /** The day it was issued, in the lab's own days. A week starts on Monday. */
    issued: z
      .discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('this'), period: z.enum(['day', 'week', 'month']) }),
        z.strictObject({ kind: z.literal('between'), from: z.iso.date(), to: z.iso.date() }),
      ])
      .nullable()
      .default(null),
    page: z.number().int().min(1).max(10_000).default(1),
  }),
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        id: z.uuid(),
        invoiceNumber: z.string(),
        status: z.enum(INVOICE_STATUSES),
        patient: z.strictObject({
          id: z.uuid(),
          patientNumber: z.string(),
          fullName: z.string(),
        }),
        /** null: the patient pays. */
        billTo: z.strictObject({ providerId: z.uuid(), name: z.string() }).nullable(),
        issueDate: z.iso.date(),
        total: money,
        /** Nothing is owed on a cancelled one. */
        balance: money,
      }),
    ),
    total: z.number().int(),
    page: z.number().int(),
    /** Of everything that matches, not only this page. Cancelled ones count for nothing. */
    sums: z.strictObject({
      invoiced: sum,
      collected: sum,
      owedByPatients: sum,
      /** How many of those are past their due date. */
      overdue: z.number().int(),
      /** Credit visits on no provider invoice yet. */
      onCredit: sum,
      creditVisits: z.number().int(),
    }),
  }),
});

export const setLinePrice = defineRoute({
  id: 'setLinePrice',
  method: 'PUT',
  path: `${INVOICE}/lines/:lineId/price`,
  summary:
    'Another price for one line of this invoice, with a reason. The catalogue never changes (REQ-FIN-04, REQ-PRV-04). INVOICE_PAID once anything is paid, INVOICE_STATE_CONFLICT when the invoice or the order is cancelled. MFA_REQUIRED when nothing is left to pay and the code is not fresh: that is a write off (REQ-ACC-16).',
  access: adjusts,
  body: z.strictObject({ price: typedMoney, reason: why }),
  status: 204,
  response: z.null(),
});

export const setDiscount = defineRoute({
  id: 'setDiscount',
  method: 'PUT',
  path: `${INVOICE}/discount`,
  summary:
    'The discount on this invoice, as a percentage or an amount, with its name. null takes it off. It never makes the total less than 0 (REQ-FIN-04). Refused as for a price, and a fresh code when nothing is left to pay.',
  access: adjusts,
  body: z.strictObject({
    discount: z
      .discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('percent'),
          value: moreThanZero.refine((s) => Number(s) <= 100, 'at most 100'),
          label: why,
        }),
        z.strictObject({ kind: z.literal('amount'), value: moreThanZero, label: why }),
      ])
      .nullable(),
  }),
  status: 204,
  response: z.null(),
});

export const changePayer = defineRoute({
  id: 'changePayer',
  method: 'PUT',
  path: `${INVOICE}/payer`,
  summary:
    'Who pays for this visit: the patient, or a provider for all of it (REQ-PRV-02). With a reason, and only while nothing is paid. Moved to cash, it is due in 7 days. INVOICE_PAID once anything is paid, INVOICE_STATE_CONFLICT when the invoice is cancelled. A wish not to share with the provider who asked stays, whoever pays (D-87).',
  access: adjusts,
  body: z.strictObject({
    payment: z.discriminatedUnion('mode', [
      z.strictObject({ mode: z.literal('cash') }),
      z.strictObject({
        mode: z.literal('credit'),
        providerId: z.uuid(),
        memberNumber: line(40).nullable(),
        /** true: the patient asked for it now. false leaves it as it is. */
        keepFromRequester: z.boolean(),
      }),
    ]),
    reason: why,
  }),
  status: 204,
  response: z.null(),
});

export const recordPayment = defineRoute({
  id: 'recordPayment',
  method: 'POST',
  path: `${INVOICE}/payments`,
  summary:
    'Writes down what the patient paid, all of it or a part (REQ-FIN-05). An M-Pesa payment needs its code, and a code pays once in a lab. Never more than is owed. INVOICE_ON_CREDIT when a provider pays. The Idempotency-Key stops a double.',
  access: { kind: 'lab', permission: 'billing.payments.record' },
  idempotent: true,
  body: z
    .strictObject({
      amount: moreThanZero,
      method: z.enum(PAYMENT_METHODS),
      /** The M-Pesa code, or the number on the slip or receipt. */
      reference: line(60).nullable(),
      /** In the lab's time zone. Not later than today. */
      paidOn: z.iso.date(),
    })
    .refine((p) => p.method !== 'mpesa' || /^[A-Za-z0-9]{8,12}$/.test(p.reference ?? ''), {
      path: ['reference'],
      error: 'an M-Pesa code',
    }),
  status: 201,
  response: z.strictObject({ id: z.uuid() }),
});

export const voidPayment = defineRoute({
  id: 'voidPayment',
  method: 'POST',
  path: '/labs/:labId/payments/:paymentId/void',
  summary:
    'Voids a payment, with a reason. It stays in the history, and the invoice owes it again (REQ-FIN-06). PAYMENT_VOIDED when someone already did. Fresh MFA (REQ-ACC-16).',
  access: { kind: 'lab', permission: 'billing.payments.void' },
  stepUp: true,
  body: z.strictObject({ reason: why }),
  status: 204,
  response: z.null(),
});

export const cancelInvoice = defineRoute({
  id: 'cancelInvoice',
  method: 'POST',
  path: `${INVOICE}/cancel`,
  summary:
    'Cancels an invoice nothing is paid on, for good, with a reason. The orders stay on the visit (REQ-FIN-07). INVOICE_PAID when anything is paid. Fresh MFA (REQ-ACC-16).',
  access: { kind: 'lab', permission: 'billing.cancel' },
  stepUp: true,
  body: z.strictObject({ reason: why }),
  status: 204,
  response: z.null(),
});

const MONEY_KINDS = [
  'voided_payment',
  'written_off',
  'cancelled_order',
  'moved_to_credit',
  'large_discount',
  'changed_split',
] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number];

export const getMoneyCheck = defineRoute({
  id: 'getMoneyCheck',
  method: 'GET',
  path: '/labs/:labId/money-check',
  summary:
    'What took money off the books on a day: voided payments, write offs, cancelled orders, and cash visits moved to credit (D-125, SEC-C-82, D-128). How many, how much and who, by kind. Never a patient, a test or a reason. from is the one day it is about. Without it, today in the lab. written_off is a cancelled invoice, or a price or discount that leaves nothing to pay.',
  access: { kind: 'lab', permission: 'audit.read' },
  query: z.strictObject({ from: z.iso.date().optional() }),
  response: z.strictObject({
    day: z.iso.date(),
    today: z.iso.date(),
    count: z.int().min(0),
    total: money,
    kinds: z.array(
      z.strictObject({
        kind: z.enum(MONEY_KINDS),
        count: z.int().min(0),
        total: money,
        by: z.array(z.string()),
      }),
    ),
  }),
});

export const BILLING_ROUTES = [
  getMoneyCheck,
  getInvoice,
  downloadInvoice,
  searchInvoices,
  setLinePrice,
  setDiscount,
  changePayer,
  recordPayment,
  voidPayment,
  cancelInvoice,
] as const;
