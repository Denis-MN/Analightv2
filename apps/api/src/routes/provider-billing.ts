// One invoice to a provider for many credit visits (P1-13a). REQ-PRV-05, REQ-ACC-23.
import type { FastifyInstance } from 'fastify';
import {
  cancelProviderInvoice,
  createProviderInvoice,
  getProviderInvoice,
  listBillable,
  listProviderInvoices,
  PROVIDER_INVOICES_MOST,
  VISITS_PER_PROVIDER_INVOICE,
  type ErrorCode,
  type ResponseOf,
} from '@labflow/contracts';
import { patients, providerInvoices, providers, type TenantDb } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { withinPatientLimit } from './patient-limit.js';

type View = ResponseOf<typeof getProviderInvoice>;
type Visit = View['items'][number];

const REFUSED: Readonly<Record<providerInvoices.ProviderInvoiceRefusal, ErrorCode>> = {
  changed: 'BILLABLE_CHANGED',
  not_active: 'LAB_NOT_VERIFIED',
  cancelled: 'INVOICE_STATE_CONFLICT',
};
const iso = (at: string): string => new Date(at).toISOString();
const visit = (v: providerInvoices.BilledVisit): Visit => ({ ...v, tests: [...v.tests] });
const status = (s: string) => s as View['status'];

export function registerProviderBillingRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  const known = async (db: TenantDb, id: string): Promise<void> => {
    if (!(await providers.getProvider(db, id))) throw new AppError('NOT_FOUND');
  };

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

  add(app, deps, createProviderInvoice, async ({ db, body }) => {
    await known(db, body.providerId);
    const made = await providerInvoices.createProviderInvoice(db, body);
    if (typeof made === 'string') throw new AppError(REFUSED[made]);
    return made;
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

  add(app, deps, getProviderInvoice, async ({ db, lab, params: { providerInvoiceId } }) => {
    const read = async () => {
      const found = await providerInvoices.getProviderInvoice(db, providerInvoiceId);
      if (!found) throw new AppError('NOT_FOUND');
      return found;
    };
    // Each one counts once an hour. Opening it again is free, also at the limit.
    const p = (await patients.providerInvoiceCounted(db, providerInvoiceId))
      ? await read()
      : await withinPatientLimit(db, email, lab, async () => {
          const answer = await read();
          const shown = people(answer.items);
          await patients.recordProviderInvoice(db, lab.labId, answer.id, shown);
          return { shown, answer };
        });
    return {
      ...p,
      status: status(p.status),
      provider: { ...p.provider, kind: p.provider.kind as View['provider']['kind'] },
      createdAt: iso(p.createdAt),
      cancelled: p.cancelled && { ...p.cancelled, at: iso(p.cancelled.at) },
      items: p.items.map(visit),
    };
  });

  add(app, deps, cancelProviderInvoice, async ({ db, params: { providerInvoiceId }, body }) => {
    const done = await providerInvoices.cancelProviderInvoice(db, providerInvoiceId, body.reason);
    if (done === 'missing') throw new AppError('NOT_FOUND');
    if (done !== 'done') throw new AppError(REFUSED[done]);
    return null;
  });
}
