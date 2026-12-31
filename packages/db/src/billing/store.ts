// One patient invoice (P1-12a, migration 0037). REQ-FIN-02, REQ-FIN-04 to 07, REQ-PRV-04.
// Every function takes the TenantDb of a withTenant() transaction. The database works
// out every sum: nothing here adds money up.
import { sql } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

interface Stamp {
  readonly at: string;
  readonly by: string | null;
  readonly reason: string;
}
export interface Invoice {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly status: string;
  readonly visit: { readonly id: string; readonly visitNumber: string };
  readonly patient: {
    readonly id: string;
    readonly patientNumber: string;
    readonly fullName: string;
  };
  readonly billTo: {
    readonly providerId: string;
    readonly name: string;
    readonly kind: string;
    readonly memberNumber: string | null;
  } | null;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly lines: readonly {
    readonly id: string;
    readonly category: string;
    readonly code: string;
    readonly name: string;
    readonly isPackage: boolean;
    readonly listPrice: string;
    readonly price: string;
    readonly changed: Stamp | null;
    readonly cancelled: boolean;
  }[];
  readonly subtotal: string;
  readonly discount: {
    readonly kind: 'percent' | 'amount';
    readonly value: string;
    readonly label: string;
    readonly at: string;
    readonly by: string | null;
    readonly amount: string;
  } | null;
  readonly total: string;
  readonly paid: string;
  readonly balance: string;
  readonly payments: readonly {
    readonly id: string;
    readonly amount: string;
    readonly method: string;
    readonly reference: string | null;
    readonly paidOn: string;
    readonly recordedAt: string;
    readonly recordedBy: string | null;
    readonly voided: Stamp | null;
  }[];
  readonly cancelled: Stamp | null;
  readonly today: string;
}

export async function getInvoice(tx: TenantDb, id: string): Promise<Invoice | null> {
  const { rows } = await tx.execute<{ invoice: Invoice }>(
    sql`WITH people AS (SELECT user_id, full_name FROM identity.lab_member_profiles())
        SELECT jsonb_build_object(
                 'id', n.id, 'invoiceNumber', n.invoice_number,
                 'status', app.invoice_status(n, app.lab_today(n.tenant_id)),
                 'visit', jsonb_build_object('id', v.id, 'visitNumber', v.visit_number),
                 'patient', jsonb_build_object('id', p.id, 'patientNumber', p.patient_number,
                   'fullName', p.full_name),
                 'billTo', CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('providerId', b.id,
                   'name', b.name, 'kind', b.kind, 'memberNumber', v.provider_member_number) END,
                 'issueDate', n.issue_date, 'dueDate', n.due_date,
                 'today', app.lab_today(n.tenant_id),
                 'subtotal', (n.total + n.discount)::text, 'total', n.total::text,
                 'paid', n.amount_paid::text, 'balance', (n.total - n.amount_paid)::text,
                 'discount', d.discount, 'lines', l.lines, 'payments', y.payments,
                 'cancelled', CASE WHEN n.cancelled_at IS NOT NULL THEN jsonb_build_object(
                   'at', n.cancelled_at, 'reason', n.cancel_reason,
                   'by', (SELECT full_name FROM people WHERE user_id = n.cancelled_by)) END)
                 AS invoice
          FROM app.invoices n
          JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
          LEFT JOIN app.providers b ON b.tenant_id = n.tenant_id AND b.id = n.bill_to_provider_id
          LEFT JOIN LATERAL (
            SELECT CASE WHEN a.kind <> 'discount_none' THEN jsonb_build_object(
                     'kind', replace(a.kind, 'discount_', ''), 'value', a.value::text,
                     'label', a.reason, 'at', a.made_at, 'amount', n.discount::text,
                     'by', (SELECT full_name FROM people WHERE user_id = a.made_by)) END AS discount
              FROM app.invoice_adjustments a
             WHERE a.tenant_id = n.tenant_id AND a.invoice_id = n.id AND a.invoice_line_id IS NULL
             ORDER BY a.number DESC LIMIT 1) d ON true
          CROSS JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object('id', l.id, 'category', c.name, 'code', l.code,
                     'name', l.description, 'isPackage', o.is_package,
                     'listPrice', l.list_price::text, 'price', l.price::text,
                     'cancelled', o.cancelled_at IS NOT NULL,
                     'changed', CASE WHEN l.price <> l.list_price THEN (
                       SELECT jsonb_build_object('at', a.made_at, 'reason', a.reason,
                                'by', (SELECT full_name FROM people WHERE user_id = a.made_by))
                         FROM app.invoice_adjustments a
                        WHERE a.tenant_id = l.tenant_id AND a.invoice_line_id = l.id
                        ORDER BY a.number DESC LIMIT 1) END) ORDER BY l.sort_order) AS lines
              FROM app.invoice_lines l
              JOIN app.orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
              JOIN app.catalog_items i ON i.tenant_id = o.tenant_id AND i.id = o.catalog_item_id
              JOIN app.test_categories c ON c.tenant_id = i.tenant_id AND c.id = i.category_id
             WHERE l.tenant_id = n.tenant_id AND l.invoice_id = n.id) l
          CROSS JOIN LATERAL (
            SELECT coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'amount', y.amount::text,
                     'method', y.method, 'reference', y.reference, 'paidOn', y.paid_on,
                     'recordedAt', y.recorded_at,
                     'recordedBy', (SELECT full_name FROM people WHERE user_id = y.recorded_by),
                     'voided', CASE WHEN y.voided_at IS NOT NULL THEN jsonb_build_object(
                       'at', y.voided_at, 'reason', y.void_reason,
                       'by', (SELECT full_name FROM people WHERE user_id = y.voided_by)) END)
                     ORDER BY y.recorded_at, y.id), '[]'::jsonb) AS payments
              FROM app.payments y
             WHERE y.tenant_id = n.tenant_id AND y.invoice_id = n.id) y
         WHERE n.id = ${id}`,
  );
  return rows[0]?.invoice ?? null;
}

/** Why nothing was written. After any of them the transaction can't go on. */
export type BillingRefusal =
  | 'missing'
  | 'cancelled'
  | 'paid'
  | 'on_credit'
  | 'over_balance'
  | 'paid_on'
  | 'code_used'
  | 'voided';
const REFUSALS: Readonly<Record<string, BillingRefusal>> = {
  invoices_step: 'cancelled',
  invoice_adjustments_line_live: 'cancelled',
  invoices_paid_total: 'paid',
  invoices_cancelled_unpaid: 'paid',
  invoices_paid_within_total: 'over_balance',
  payments_cash_visit: 'on_credit',
  payments_paid_on: 'paid_on',
  payments_mpesa_once: 'code_used',
};
/** Rows written, or why the database refused. Its rules decide, also between two people at once. */
async function writes(work: () => Promise<{ rows: unknown[] }>): Promise<BillingRefusal | null> {
  try {
    return (await work()).rows.length === 0 ? 'missing' : null;
  } catch (error) {
    const why = REFUSALS[brokenConstraint(error) ?? ''];
    if (!why) throw error;
    return why;
  }
}

/** Holds the invoice, so a payment or another change waits. Prices stand once anything is paid. */
async function adjustable(tx: TenantDb, id: string): Promise<BillingRefusal | null> {
  const { rows } = await tx.execute<{ cancelled: boolean; paid: boolean }>(
    sql`SELECT cancelled_at IS NOT NULL AS cancelled, amount_paid > 0 AS paid
          FROM app.invoices WHERE id = ${id} FOR NO KEY UPDATE`,
  );
  const [r] = rows;
  if (!r) return 'missing';
  return r.cancelled ? 'cancelled' : r.paid ? 'paid' : null;
}

export async function setLinePrice(
  tx: TenantDb,
  invoiceId: string,
  lineId: string,
  { price, reason }: { price: string; reason: string },
): Promise<BillingRefusal | null> {
  return (
    (await adjustable(tx, invoiceId)) ??
    writes(() =>
      tx.execute(
        sql`INSERT INTO app.invoice_adjustments (tenant_id, invoice_id, invoice_line_id, number,
              kind, value, reason, made_by)
            SELECT l.tenant_id, l.invoice_id, l.id, 0, 'price', ${price}, ${reason},
                   app.current_user_id()
              FROM app.invoice_lines l WHERE l.id = ${lineId} AND l.invoice_id = ${invoiceId}
            RETURNING id`,
      ),
    )
  );
}

export async function setDiscount(
  tx: TenantDb,
  invoiceId: string,
  discount: { kind: 'percent' | 'amount'; value: string; label: string } | null,
): Promise<BillingRefusal | null> {
  return (
    (await adjustable(tx, invoiceId)) ??
    writes(() =>
      tx.execute(
        sql`INSERT INTO app.invoice_adjustments (tenant_id, invoice_id, number, kind, value,
              reason, made_by)
            VALUES (app.current_tenant_id(), ${invoiceId}, 0,
              ${`discount_${discount?.kind ?? 'none'}`}, ${discount?.value ?? '0'},
              ${discount?.label ?? null}, app.current_user_id())
            RETURNING id`,
      ),
    )
  );
}

/** Nothing left to charge: what was done to it is a write off (REQ-ACC-16). */
export async function chargesNothing(tx: TenantDb, id: string): Promise<boolean> {
  const { rows } = await tx.execute<{ free: boolean }>(
    sql`SELECT total = 0 AS free FROM app.invoices WHERE id = ${id}`,
  );
  return rows[0]?.free === true;
}

/** The invoice an M-Pesa code already paid. The unique index still decides between two at once. */
export async function codeUsedOn(tx: TenantDb, reference: string): Promise<string | null> {
  const { rows } = await tx.execute<{ number: string }>(
    sql`SELECT n.invoice_number AS number
          FROM app.payments y
          JOIN app.invoices n ON n.tenant_id = y.tenant_id AND n.id = y.invoice_id
         WHERE y.method = 'mpesa' AND y.reference = ${reference} AND y.voided_at IS NULL`,
  );
  return rows[0]?.number ?? null;
}

export async function recordPayment(
  tx: TenantDb,
  invoiceId: string,
  p: { amount: string; method: string; reference: string | null; paidOn: string },
): Promise<{ id: string } | BillingRefusal> {
  let id = '';
  const refused = await writes(async () => {
    const saved = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.payments (tenant_id, invoice_id, amount, method, reference, paid_on,
            recorded_by)
          SELECT n.tenant_id, n.id, ${p.amount}, ${p.method}, ${p.reference}, ${p.paidOn},
                 app.current_user_id()
            FROM app.invoices n WHERE n.id = ${invoiceId}
          RETURNING id`,
    );
    id = saved.rows[0]?.id ?? '';
    return saved;
  });
  return refused ?? { id };
}

export async function voidPayment(
  tx: TenantDb,
  id: string,
  reason: string,
): Promise<BillingRefusal | null> {
  // The payment's own row: two people who void it wait for each other here.
  const { rows } = await tx.execute<{ voided: boolean }>(
    sql`SELECT voided_at IS NOT NULL AS voided FROM app.payments WHERE id = ${id}
           FOR NO KEY UPDATE`,
  );
  if (rows[0]?.voided) return 'voided';
  return writes(() =>
    tx.execute(
      sql`UPDATE app.payments
             SET voided_at = now(), voided_by = app.current_user_id(), void_reason = ${reason}
           WHERE id = ${id} RETURNING id`,
    ),
  );
}

/** The orders stay on the visit (REQ-FIN-07). */
export const cancelInvoice = (
  tx: TenantDb,
  id: string,
  reason: string,
): Promise<BillingRefusal | null> =>
  writes(() =>
    tx.execute(
      sql`UPDATE app.invoices
             SET cancelled_at = now(), cancelled_by = app.current_user_id(),
                 cancel_reason = ${reason}
           WHERE id = ${id} RETURNING id`,
    ),
  );
