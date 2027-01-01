// One invoice to a provider for many credit visits (P1-13a). REQ-PRV-05, REQ-ACC-23.
import type { FastifyInstance } from 'fastify';
import {
  cancelProviderInvoice,
  changePaymentSplit,
  createProviderInvoice,
  downloadProviderInvoice,
  getProviderActivity,
  getProviderBalances,
  getProviderInvoice,
  listAllProviderInvoices,
  listBillable,
  listProviderInvoices,
  listProviderPatients,
  PROVIDER_INVOICES_MOST,
  PROVIDER_PATIENTS_MOST,
  recordProviderPayment,
  VISITS_PER_PROVIDER_INVOICE,
  type ErrorCode,
  type FieldError,
  type ResponseOf,
} from '@labflow/contracts';
import {
  billing,
  patients,
  providerActivity,
  providerInvoices,
  providers,
  type TenantDb,
} from '@labflow/db';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import type { addRoute, LabContext, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { pdfLinkOf } from './invoice-pdf.js';
import { withinPatientLimit } from './patient-limit.js';

type View = ResponseOf<typeof getProviderInvoice>;
type Visit = ResponseOf<typeof listBillable>['data'][number];

const wrong = (field: string, code: string, message: string): FieldError => ({
  pointer: `/body/${field}`,
  code,
  message,
});
/** The invoice's number, never whose it is (security/54). */
const codeUsed = (on: string): FieldError =>
  wrong('reference', 'used', `This M-Pesa code is already on ${on}. Check the code.`);
const REFUSED: Readonly<Record<providerInvoices.ProviderInvoiceRefusal, ErrorCode | FieldError>> = {
  changed: 'BILLABLE_CHANGED',
  not_active: 'LAB_NOT_VERIFIED',
  cancelled: 'INVOICE_STATE_CONFLICT',
  paid: 'INVOICE_PAID',
  voided: 'PAYMENT_VOIDED',
  over_balance: wrong('amount', 'over_balance', "That's more than the balance due."),
  paid_on: wrong(
    'paidOn',
    'not_that_day',
    'Pick today or an earlier day, at most 31 days before the invoice.',
  ),
  code_used: codeUsed('another payment'),
  split_sum: wrong('split', 'sum', 'The split must equal the payment.'),
  split_over: wrong('split', 'over', 'One of these visits gets more than it owes.'),
  split_elsewhere: wrong('split', 'elsewhere', "One of these visits isn't on this invoice."),
};
function refuse(why: providerInvoices.ProviderInvoiceRefusal | 'missing'): never {
  if (why === 'missing') throw new AppError('NOT_FOUND');
  const answer = REFUSED[why];
  throw typeof answer === 'string'
    ? new AppError(answer)
    : new AppError('VALIDATION_FAILED', [answer]);
}
const stamped = <S extends { readonly at: string }>(s: S | null): S | null =>
  s && { ...s, at: iso(s.at) };
const iso = (at: string): string => new Date(at).toISOString();
const visit = (v: providerInvoices.BilledVisit): Visit => ({ ...v, tests: [...v.tests] });
const status = (s: string) => s as View['status'];

export function registerProviderBillingRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  storage: FileStorage,
  add: typeof addRoute,
): void {
  const known = async (db: TenantDb, id: string): Promise<void> => {
    if (!(await providers.getProvider(db, id))) throw new AppError('NOT_FOUND');
  };

  add(app, deps, getProviderBalances, async ({ db }) => {
    const all = await providerActivity.providerBalances(db);
    return { ...all, providers: [...all.providers] };
  });

  add(app, deps, getProviderActivity, async ({ db, params: { providerId }, query }) => {
    await known(db, providerId);
    const found = await providerActivity.providerActivity(db, providerId, query);
    return { ...found, months: [...found.months] };
  });

  /** A patient with two visits is shown once. */
  const people = (visits: readonly providerInvoices.BilledVisit[]): number =>
    new Set(visits.map((v) => v.patient.id)).size;

  add(app, deps, listBillable, async ({ db, lab, params: { providerId }, query: { from, to } }) => {
    await known(db, providerId);
    const days = { from: from ?? null, to: to ?? null };
    const most = VISITS_PER_PROVIDER_INVOICE;
    return withinPatientLimit(db, email, lab, async () => {
      const found = await providerInvoices.billable(db, providerId, days, most);
      const data = found.slice(0, most);
      const shown = people(data);
      await patients.recordBillable(db, lab.labId, shown);
      return { shown, answer: { data: data.map(visit), more: found.length > most } };
    });
  });

  add(app, deps, listProviderPatients, async ({ db, lab, params: { providerId }, query }) => {
    await known(db, providerId);
    const most = PROVIDER_PATIENTS_MOST;
    return withinPatientLimit(db, email, lab, async () => {
      const found = await providerActivity.providerPatients(db, providerId, query, most);
      const data = found.slice(0, most);
      await patients.recordProviderPatients(db, lab.labId, data.length);
      return { shown: data.length, answer: { data, more: found.length > most } };
    });
  });

  add(app, deps, createProviderInvoice, async ({ db, body }) => {
    await known(db, body.providerId);
    const made = await providerInvoices.createProviderInvoice(db, body);
    return typeof made === 'string' ? refuse(made) : made;
  });

  add(app, deps, listProviderInvoices, async ({ db, params: { providerId } }) => {
    await known(db, providerId);
    const found = await providerInvoices.listProviderInvoices(
      db,
      providerId,
      PROVIDER_INVOICES_MOST,
    );
    return { data: found.map((p) => ({ ...p, status: status(p.status) })) };
  });

  add(app, deps, listAllProviderInvoices, async ({ db }) => {
    const most = PROVIDER_INVOICES_MOST;
    const found = await providerInvoices.listAllProviderInvoices(db, most);
    return {
      data: found.slice(0, most).map((p) => ({ ...p, status: status(p.status) })),
      more: found.length > most,
    };
  });

  /** Its patients count once an hour. Opening it again is free, also at the limit. */
  const opened = async (
    db: TenantDb,
    lab: LabContext,
    id: string,
  ): Promise<providerInvoices.ProviderInvoice> => {
    const read = async () => {
      const found = await providerInvoices.getProviderInvoice(db, id);
      if (!found) throw new AppError('NOT_FOUND');
      return found;
    };
    return (await patients.providerInvoiceCounted(db, id))
      ? read()
      : withinPatientLimit(db, email, lab, async () => {
          const answer = await read();
          const shown = people(answer.items);
          await patients.recordProviderInvoice(db, lab.labId, answer.id, shown);
          return { shown, answer };
        });
  };

  add(app, deps, downloadProviderInvoice, async ({ db, lab, params, body: { use } }) => {
    await opened(db, lab, params.providerInvoiceId);
    return pdfLinkOf(db, storage, lab, 'provider', params.providerInvoiceId, use);
  });

  add(app, deps, getProviderInvoice, async ({ db, lab, params: { providerInvoiceId } }) => {
    const p = await opened(db, lab, providerInvoiceId);
    return {
      ...p,
      status: status(p.status),
      provider: { ...p.provider, kind: p.provider.kind as View['provider']['kind'] },
      createdAt: iso(p.createdAt),
      cancelled: stamped(p.cancelled),
      sent: p.sent && {
        ...p.sent,
        at: iso(p.sent.at),
        until: iso(p.sent.until),
        openedAt: p.sent.openedAt === null ? null : iso(p.sent.openedAt),
        ended: p.sent.ended as NonNullable<View['sent']>['ended'],
      },
      items: p.items.map((i) => ({ ...visit(i), paid: i.paid })),
      payments: p.payments.map((y) => ({
        ...y,
        method: y.method as View['payments'][number]['method'],
        recordedAt: iso(y.recordedAt),
        voided: stamped(y.voided),
        split: [...y.split],
        splitChanged: stamped(y.splitChanged),
      })),
    };
  });

  add(app, deps, cancelProviderInvoice, async ({ db, params: { providerInvoiceId }, body }) => {
    const done = await providerInvoices.cancelProviderInvoice(db, providerInvoiceId, body.reason);
    return done === 'done' ? null : refuse(done);
  });

  add(app, deps, recordProviderPayment, async ({ db, params: { providerInvoiceId }, body }) => {
    // M-Pesa writes its codes in capitals. One code, however it was typed.
    const reference = body.method === 'mpesa' ? body.reference.toUpperCase() : body.reference;
    if (body.method === 'mpesa') {
      const on = await billing.codeUsedOn(db, reference);
      if (on !== null) throw new AppError('VALIDATION_FAILED', [codeUsed(on)]);
    }
    const payment = { ...body, reference };
    const saved = await providerInvoices.recordProviderPayment(db, providerInvoiceId, payment);
    return typeof saved === 'string' ? refuse(saved) : saved;
  });

  add(app, deps, changePaymentSplit, async ({ db, params: { paymentId }, body }) => {
    const done = await providerInvoices.changePaymentSplit(db, paymentId, body.split, body.reason);
    return done === 'done' ? null : refuse(done);
  });
}
