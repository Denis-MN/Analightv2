// One patient invoice (P1-12a). REQ-FIN-02, REQ-FIN-04 to 07, REQ-PRV-04.
import type { FastifyInstance } from 'fastify';
import {
  cancelInvoice,
  CASH_DUE_DAYS,
  changePayer,
  downloadInvoice,
  getInvoice,
  getMoneyCheck,
  INVOICES_PER_PAGE,
  recordPayment,
  searchInvoices,
  setDiscount,
  setLinePrice,
  voidPayment,
  type ErrorCode,
  type FieldError,
  type ResponseOf,
} from '@labflow/contracts';
import {
  billing,
  files,
  invoiceDocuments,
  moneyCheck,
  patients,
  providers,
  type TenantDb,
} from '@labflow/db';
import { downloadLink } from '../files/files.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import { isMfaFresh, type Session } from '../http/guards.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { withinPatientLimit } from './patient-limit.js';

type View = ResponseOf<typeof getInvoice>;

const iso = (at: string): string => new Date(at).toISOString();
const stamped = <T extends { at: string }>(s: T | null): T | null => s && { ...s, at: iso(s.at) };
const view = (n: billing.Invoice): View => ({
  ...n,
  status: n.status as View['status'],
  billTo: n.billTo && { ...n.billTo, kind: n.billTo.kind as NonNullable<View['billTo']>['kind'] },
  lines: n.lines.map((l) => ({ ...l, changed: stamped(l.changed) })),
  payerChanged: stamped(n.payerChanged),
  discount: stamped(n.discount),
  payments: n.payments.map((p) => ({
    ...p,
    method: p.method as View['payments'][number]['method'],
    recordedAt: iso(p.recordedAt),
    voided: stamped(p.voided),
  })),
  providerPayments: n.providerPayments.map((p) => ({
    ...p,
    method: p.method as View['providerPayments'][number]['method'],
  })),
  cancelled: stamped(n.cancelled),
});

const wrong = (field: string, code: string, message: string): FieldError => ({
  pointer: `/body/${field}`,
  code,
  message,
});
/** The invoice's number, never whose it is (security/54). */
const codeUsed = (on: string): FieldError =>
  wrong('reference', 'used', `This M-Pesa code is already on ${on}. Check the code.`);
const REFUSED: Readonly<Record<billing.BillingRefusal, ErrorCode | FieldError>> = {
  missing: 'NOT_FOUND',
  cancelled: 'INVOICE_STATE_CONFLICT',
  paid: 'INVOICE_PAID',
  billed: 'INVOICE_BILLED',
  on_credit: 'INVOICE_ON_CREDIT',
  voided: 'PAYMENT_VOIDED',
  over_balance: wrong('amount', 'over_balance', "That's more than the balance due."),
  paid_on: wrong(
    'paidOn',
    'not_that_day',
    'Pick today or an earlier day, at most 31 days before the invoice.',
  ),
  code_used: codeUsed('another payment'),
  same_payer: wrong('payment', 'same', 'They already pay for this visit.'),
  provider_inactive: wrong('payment/providerId', 'not_active', 'Pick an active provider.'),
  no_requester: wrong(
    'payment/keepFromRequester',
    'no_provider',
    'No provider asked for these tests.',
  ),
};
function refuse(why: billing.BillingRefusal): never {
  const answer = REFUSED[why];
  throw typeof answer === 'string'
    ? new AppError(answer)
    : new AppError('VALIDATION_FAILED', [answer]);
}
const done = (why: billing.BillingRefusal | null): null => (why === null ? null : refuse(why));

/** Asked after the change, when the database knows the total. Refusing takes the change back. */
async function freshForWriteOff(db: TenantDb, invoiceId: string, session: Session): Promise<null> {
  if (!isMfaFresh(session) && (await billing.chargesNothing(db, invoiceId))) {
    throw new AppError('MFA_REQUIRED');
  }
  return null;
}

export function registerBillingRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  storage: FileStorage,
  add: typeof addRoute,
): void {
  add(app, deps, getMoneyCheck, async ({ db, query: { from } }) => {
    const found = await moneyCheck.moneyCheck(db, from ?? null);
    return { ...found, kinds: found.kinds.map((k) => ({ ...k, by: [...k.by] })) };
  });

  add(app, deps, getInvoice, async ({ db, params: { invoiceId } }) => {
    const invoice = await billing.getInvoice(db, invoiceId);
    if (!invoice) throw new AppError('NOT_FOUND');
    return view(invoice);
  });

  add(app, deps, downloadInvoice, async ({ db, lab, params: { invoiceId }, body: { use } }) => {
    const found = await invoiceDocuments.invoiceFile(db, invoiceId);
    if (found === 'missing') throw new AppError('NOT_FOUND');
    if (found === 'not_active') throw new AppError('LAB_NOT_VERIFIED');
    if (found === 'preparing') return { state: 'preparing' as const };
    const file = await files.getFile(db, found.fileId);
    if (!file) throw new AppError('NOT_FOUND');
    const link = downloadLink(storage, lab.labId, file, use);
    await files.recordDownload(db, file.id, file.kind);
    // Whoever takes payments hands it to the patient (D-46). An Auditor or a Doctor who
    // looks at it changes nothing.
    if (lab.permissions.has('billing.payments.record')) {
      await invoiceDocuments.markSent(db, invoiceId);
    }
    return { state: 'ready' as const, url: link.url, expiresAt: link.expiresAt.toISOString() };
  });

  add(app, deps, searchInvoices, async ({ db, body, lab }) => {
    const { found, total, sums } = await withinPatientLimit(db, email, lab, async () => {
      const answer = await billing.searchInvoices(db, body, INVOICES_PER_PAGE);
      const shown = answer.found.length;
      const { status, payment, providerId, issued, page } = body;
      await patients.recordInvoiceSearch(db, lab.labId, {
        shown,
        total: answer.total,
        patients: [...new Set(answer.found.map((n) => n.patient.id))],
        filters: { status, payment, providerId, issued, page },
      });
      return { shown, answer };
    });
    return {
      data: found.map((n) => ({ ...n, status: n.status as View['status'] })),
      total,
      page: body.page,
      sums,
    };
  });

  add(app, deps, setLinePrice, async ({ db, params: { invoiceId, lineId }, body, session }) => {
    done(await billing.setLinePrice(db, invoiceId, lineId, body));
    return freshForWriteOff(db, invoiceId, session);
  });

  add(app, deps, setDiscount, async ({ db, params: { invoiceId }, body, session }) => {
    done(await billing.setDiscount(db, invoiceId, body.discount));
    return body.discount && freshForWriteOff(db, invoiceId, session);
  });

  add(app, deps, changePayer, async ({ db, params: { invoiceId }, body: { payment, reason } }) => {
    // Another lab's provider is as unknown as one that isn't there.
    if (payment.mode === 'credit' && !(await providers.getProvider(db, payment.providerId))) {
      if (!(await billing.getInvoice(db, invoiceId))) throw new AppError('NOT_FOUND');
      refuse('provider_inactive');
    }
    return done(
      await billing.changePayer(db, invoiceId, {
        provider: payment.mode === 'cash' ? null : { ...payment, id: payment.providerId },
        cashDueDays: CASH_DUE_DAYS,
        reason,
      }),
    );
  });

  add(app, deps, recordPayment, async ({ db, params: { invoiceId }, body }) => {
    // M-Pesa writes its codes in capitals. One code, however it was typed.
    const reference =
      body.method === 'mpesa' ? (body.reference?.toUpperCase() ?? null) : body.reference;
    if (body.method === 'mpesa' && reference !== null) {
      const on = await billing.codeUsedOn(db, reference);
      if (on !== null) throw new AppError('VALIDATION_FAILED', [codeUsed(on)]);
    }
    const saved = await billing.recordPayment(db, invoiceId, { ...body, reference });
    return typeof saved === 'string' ? refuse(saved) : saved;
  });

  add(app, deps, voidPayment, async ({ db, params: { paymentId }, body }) =>
    done(await billing.voidPayment(db, paymentId, body.reason)),
  );

  add(app, deps, cancelInvoice, async ({ db, params: { invoiceId }, body }) =>
    done(await billing.cancelInvoice(db, invoiceId, body.reason)),
  );
}
