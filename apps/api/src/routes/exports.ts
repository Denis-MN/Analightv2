// Files with many rows that leave the app (P1-15f). REQ-FIN-01, REQ-CMP-02, security/70.
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  ACTIVITY,
  ACTIVITY_AREA_LABELS,
  ACTIVITY_WORDS,
  EXPORT_ROWS_MOST,
  EXPORTS_AN_HOUR,
  exportActivity,
  exportInvoices,
  PRODUCT_NAME,
  type INVOICE_STATUSES,
} from '@labflow/contracts';
import {
  billing,
  exportWait,
  recordExport,
  searchActivity,
  tenancy,
  type TenantDb,
} from '@labflow/db';
import { csvOf } from '../http/csv.js';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { eventsOf } from './activity.js';

const STATUS: Readonly<Record<(typeof INVOICE_STATUSES)[number], string>> = {
  pending: 'Pending',
  sent: 'Sent',
  partially_paid: 'Partially paid',
  paid: 'Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
};
const THINGS = {
  patient: 'Patient',
  visit: 'Visit',
  invoice: 'Invoice',
  provider: 'Provider',
  provider_invoice: 'Provider invoice',
} as const;

async function mayExport(db: TenantDb): Promise<void> {
  const wait = await exportWait(db, EXPORTS_AN_HOUR);
  if (wait > 0) throw new AppError('EXPORT_LIMIT', undefined, { retryAfter: wait });
}
/** Never shown in place of the app, whoever asks for it. */
const asFile = (reply: FastifyReply, name: string): void => {
  reply.header('content-disposition', `attachment; filename="${name}.csv"`);
};

export function registerExportRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  add: typeof addRoute,
): void {
  add(app, deps, exportInvoices, async ({ db, lab, body, reply }) => {
    await mayExport(db);
    const found = await billing.exportInvoices(db, body, EXPORT_ROWS_MOST);
    if (found.length > EXPORT_ROWS_MOST) throw new AppError('EXPORT_TOO_LARGE');
    const { term, ...filters } = body;
    await recordExport(db, {
      action: 'export.invoices',
      entityType: 'lab',
      entityId: lab.labId,
      // That something was typed, never what.
      counts: { ...filters, searched: term !== '', rows: found.length },
    });
    asFile(reply, 'invoices');
    return {
      rows: found.length,
      csv: csvOf(
        ['Invoice', 'Date', 'Due date', 'Patient ID', 'Paid by', 'Total', 'Paid', 'Balance', 'Status'],
        found.map((n) => [
          n.number,
          n.issued,
          n.due,
          n.patientNumber,
          n.provider ?? 'Patient',
          n.total,
          n.paid,
          n.balance,
          STATUS[n.status as keyof typeof STATUS],
        ]),
      ),
    };
  }); // prettier-ignore

  add(app, deps, exportActivity, async ({ db, lab, body, reply }) => {
    await mayExport(db);
    const { events: only, area, views, ...rest } = body;
    const events = eventsOf({ events: only, area, views });
    const { lines, next } = await searchActivity(
      db,
      { ...rest, events, before: null },
      EXPORT_ROWS_MOST,
    );
    if (next !== null) throw new AppError('EXPORT_TOO_LARGE');
    const own = await tenancy.getLab(db);
    if (!own) throw new AppError('NOT_FOUND');
    await recordExport(db, {
      action: 'export.activity',
      entityType: 'lab',
      entityId: lab.labId,
      counts: { ...body, rows: lines.length },
    });
    // 2027-01-31 09:05:00, in the lab's own time.
    const when = new Intl.DateTimeFormat('sv-SE', {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: own.timezone,
    });
    asFile(reply, 'activity');
    return {
      rows: lines.length,
      csv: csvOf(
        ['When', 'Who', 'What', 'Times', 'Area', 'About', 'ID'],
        lines.map((l) => [
          when.format(l.at),
          l.by ?? PRODUCT_NAME,
          ACTIVITY_WORDS[l.event],
          l.times,
          ACTIVITY_AREA_LABELS[ACTIVITY[l.event]],
          l.target === null ? null : THINGS[l.target.kind],
          l.target?.id ?? null,
        ]),
      ),
    };
  });
}
