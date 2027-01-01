// One invoice to a provider for many credit visits (P1-13a, migration 0041). REQ-PRV-05,
// W-35. Every function takes the TenantDb of a withTenant() transaction. Test names and
// prices, never a result (REQ-ACC-23). The database works out every sum.
import { sql, type SQL } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import { nextNumber } from '../settings/numbers.js';
import type { TenantDb } from '../tenant/with-tenant.js';

export interface BilledVisit {
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly visit: { readonly id: string; readonly visitNumber: string };
  readonly date: string;
  readonly patient: {
    readonly id: string;
    readonly patientNumber: string;
    readonly fullName: string;
  };
  readonly memberNumber: string | null;
  readonly tests: readonly {
    readonly code: string;
    readonly name: string;
    readonly listPrice: string;
    readonly price: string;
  }[];
  readonly discount: string;
  readonly total: string;
}

/** The visit of patient invoice n, as a provider invoice lists it. */
const VISIT = sql`jsonb_build_object(
  'invoiceId', n.id, 'invoiceNumber', n.invoice_number, 'date', n.issue_date,
  'visit', jsonb_build_object('id', v.id, 'visitNumber', v.visit_number),
  'patient', jsonb_build_object('id', p.id, 'patientNumber', p.patient_number,
    'fullName', p.full_name),
  'memberNumber', v.provider_member_number,
  'discount', n.discount::text, 'total', n.total::text,
  'tests', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', l.code, 'name', l.description,
                     'listPrice', l.list_price::text, 'price', l.price::text)
                     ORDER BY l.sort_order), '[]'::jsonb)
              FROM app.invoice_lines l
              JOIN app.orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
             WHERE l.tenant_id = n.tenant_id AND l.invoice_id = n.id
               AND o.cancelled_at IS NULL))`;
const VISIT_JOINS = sql`
  JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id
  JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id`;
/** Oldest first, as they are paid later (REQ-PRV-06). */
const OLDEST = sql`n.issue_date, n.created_at, n.id`;

/** On no live provider invoice, and something is owed. */
export const NOT_BILLED: SQL = sql`n.payment_mode = 'credit' AND n.cancelled_at IS NULL
  AND n.total > 0 AND NOT EXISTS (
    SELECT 1 FROM app.provider_invoice_items i
     WHERE i.tenant_id = n.tenant_id AND i.invoice_id = n.id AND i.live)`;

/** most + 1 at most, so the caller can tell that there are more. */
export async function billable(
  tx: TenantDb,
  providerId: string,
  days: { readonly from: string | null; readonly to: string | null },
  most: number,
): Promise<BilledVisit[]> {
  const { rows } = await tx.execute<{ visit: BilledVisit }>(
    sql`SELECT ${VISIT} AS visit FROM app.invoices n ${VISIT_JOINS}
         WHERE n.bill_to_provider_id = ${providerId} AND ${NOT_BILLED}
           AND n.issue_date >= coalesce(${days.from}::date, '-infinity')
           AND n.issue_date <= coalesce(${days.to}::date, 'infinity')
         ORDER BY ${OLDEST} LIMIT ${most + 1}`,
  );
  return rows.map((r) => r.visit);
}

/** Why nothing was made. After any of them the transaction can't go on. */
export type ProviderInvoiceRefusal = 'changed' | 'not_active' | 'cancelled';
const REFUSALS: Readonly<Record<string, ProviderInvoiceRefusal>> = {
  provider_invoice_items_once: 'changed',
  provider_invoice_items_same_provider: 'changed',
  provider_invoice_items_owed: 'changed',
  provider_invoices_lab_active: 'not_active',
  provider_invoices_step: 'cancelled',
};
async function refusable<T>(work: () => Promise<T>): Promise<T | ProviderInvoiceRefusal> {
  try {
    return await work();
  } catch (error) {
    const why = REFUSALS[brokenConstraint(error) ?? ''];
    if (!why) throw error;
    return why;
  }
}

/**
 * changed: one of them is billed, moved, cancelled or not in this lab, or they no longer
 * add up to what the person saw.
 */
export function createProviderInvoice(
  tx: TenantDb,
  o: {
    readonly providerId: string;
    readonly invoiceIds: readonly string[];
    readonly expectedTotal: string;
  },
): Promise<{ readonly id: string } | ProviderInvoiceRefusal> {
  return refusable(async () => {
    const number = await nextNumber(tx, 'provider_invoice');
    const { rows: made } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.provider_invoices (tenant_id, invoice_number, provider_id, issue_date,
            due_date, created_by)
          VALUES (app.current_tenant_id(), ${number},
            ${o.providerId}, current_date, current_date, app.current_user_id())
          RETURNING id`,
    );
    const id = made[0]?.id;
    if (!id) throw new Error('an insert always has a row');
    // In one order, so two people who pick the same visits wait and don't block each other.
    const { rows: items } = await tx.execute(
      sql`INSERT INTO app.provider_invoice_items (tenant_id, provider_invoice_id, invoice_id, amount)
          SELECT n.tenant_id, ${id}, n.id, 0 FROM app.invoices n
           WHERE n.id = ANY (${sql.param(`{${o.invoiceIds.join(',')}}`)}::uuid[])
           ORDER BY n.id
          RETURNING id`,
    );
    const { rows: sums } = await tx.execute<{ same: boolean }>(
      sql`SELECT total = ${o.expectedTotal}::numeric AS same
            FROM app.provider_invoices WHERE id = ${id}`,
    );
    return items.length === o.invoiceIds.length && sums[0]?.same === true ? { id } : 'changed';
  });
}

export interface ProviderInvoiceRow {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly status: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly visits: number;
  readonly total: string;
}
const ROW = sql`'id', b.id, 'invoiceNumber', b.invoice_number,
  'status', app.provider_invoice_status(b, app.lab_today(b.tenant_id)),
  'periodFrom', b.period_from, 'periodTo', b.period_to,
  'issueDate', b.issue_date, 'dueDate', b.due_date, 'total', b.total::text,
  'visits', (SELECT count(*) FROM app.provider_invoice_items i
              WHERE i.tenant_id = b.tenant_id AND i.provider_invoice_id = b.id)`;

/** Newest first. No patient is in it. */
export async function listProviderInvoices(
  tx: TenantDb,
  providerId: string,
  most: number,
): Promise<ProviderInvoiceRow[]> {
  const { rows } = await tx.execute<{ row: ProviderInvoiceRow }>(
    sql`SELECT jsonb_build_object(${ROW}) AS row FROM app.provider_invoices b
         WHERE b.provider_id = ${providerId}
         ORDER BY b.issue_date DESC, b.created_at DESC, b.id LIMIT ${most}`,
  );
  return rows.map((r) => r.row);
}

export interface ProviderInvoice extends ProviderInvoiceRow {
  readonly provider: { readonly id: string; readonly name: string; readonly kind: string };
  readonly today: string;
  readonly createdAt: string;
  readonly createdBy: string | null;
  readonly cancelled: {
    readonly at: string;
    readonly by: string | null;
    readonly reason: string;
  } | null;
  readonly items: readonly BilledVisit[];
}

export async function getProviderInvoice(
  tx: TenantDb,
  id: string,
): Promise<ProviderInvoice | null> {
  const { rows } = await tx.execute<{ invoice: ProviderInvoice }>(
    sql`WITH people AS (SELECT user_id, full_name FROM identity.lab_member_profiles())
        SELECT jsonb_build_object(${ROW},
                 'provider', jsonb_build_object('id', r.id, 'name', r.name, 'kind', r.kind),
                 'today', app.lab_today(b.tenant_id), 'createdAt', b.created_at,
                 'createdBy', (SELECT full_name FROM people WHERE user_id = b.created_by),
                 'cancelled', CASE WHEN b.cancelled_at IS NOT NULL THEN jsonb_build_object(
                   'at', b.cancelled_at, 'reason', b.cancel_reason,
                   'by', (SELECT full_name FROM people WHERE user_id = b.cancelled_by)) END,
                 'items', (
                   SELECT coalesce(jsonb_agg(${VISIT} ORDER BY ${OLDEST}), '[]'::jsonb)
                     FROM app.provider_invoice_items i
                     JOIN app.invoices n ON n.tenant_id = i.tenant_id AND n.id = i.invoice_id
                     ${VISIT_JOINS}
                    WHERE i.tenant_id = b.tenant_id AND i.provider_invoice_id = b.id)) AS invoice
          FROM app.provider_invoices b
          JOIN app.providers r ON r.tenant_id = b.tenant_id AND r.id = b.provider_id
         WHERE b.id = ${id}`,
  );
  return rows[0]?.invoice ?? null;
}

/** Its visits can go on another one. */
export const cancelProviderInvoice = (
  tx: TenantDb,
  id: string,
  reason: string,
): Promise<'done' | 'missing' | ProviderInvoiceRefusal> =>
  refusable(async () => {
    const { rows } = await tx.execute(
      sql`UPDATE app.provider_invoices
             SET cancelled_at = now(), cancelled_by = app.current_user_id(),
                 cancel_reason = ${reason}
           WHERE id = ${id} RETURNING id`,
    );
    return rows.length === 0 ? 'missing' : 'done';
  });
