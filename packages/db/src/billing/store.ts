// Patient invoices (P1-12, migration 0037). REQ-FIN-01 to 07, REQ-PRV-04.
// Every function takes the TenantDb of a withTenant() transaction. The database works
// out every sum: nothing here adds money up.
import { sql, type SQL } from 'drizzle-orm';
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
  readonly payerChanged: (Stamp & { readonly from: string | null }) | null;
  readonly providerInvoice: { readonly id: string; readonly invoiceNumber: string } | null;
  readonly requester: { readonly name: string; readonly keptFrom: boolean } | null;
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
  readonly providerPayments: readonly {
    readonly id: string;
    readonly invoiceNumber: string;
    readonly amount: string;
    readonly method: string;
    readonly reference: string;
    readonly paidOn: string;
    readonly by: string | null;
    readonly splitChangedBy: string | null;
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
                 'payerChanged', m.moved,
                 'providerInvoice', (
                   SELECT jsonb_build_object('id', o.id, 'invoiceNumber', o.invoice_number)
                     FROM app.provider_invoice_items i
                     JOIN app.provider_invoices o ON o.tenant_id = i.tenant_id
                      AND o.id = i.provider_invoice_id
                    WHERE i.tenant_id = n.tenant_id AND i.invoice_id = n.id AND i.live),
                 'providerPayments', (
                   SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id,
                            'invoiceNumber', o.invoice_number, 'amount', s.amount::text,
                            'method', y.method, 'reference', y.reference, 'paidOn', y.paid_on,
                            'by', (SELECT full_name FROM people WHERE user_id = y.recorded_by),
                            'splitChangedBy', CASE WHEN s.round > 1 THEN (
                              SELECT full_name FROM people WHERE user_id = s.made_by) END)
                            ORDER BY y.recorded_at, s.id), '[]'::jsonb)
                     FROM app.payment_splits s
                     JOIN app.payments y ON y.tenant_id = s.tenant_id AND y.id = s.payment_id
                     JOIN app.provider_invoices o ON o.tenant_id = y.tenant_id
                      AND o.id = y.provider_invoice_id
                    WHERE s.tenant_id = n.tenant_id AND s.invoice_id = n.id AND s.live),
                 'requester', CASE WHEN v.requested_by_provider_id IS NOT NULL THEN
                   jsonb_build_object('name', v.requested_by,
                     'keptFrom', v.withhold_from_provider) END,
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
          LEFT JOIN LATERAL (
            SELECT jsonb_build_object('at', c.made_at, 'reason', c.reason, 'from', f.name,
                     'by', (SELECT full_name FROM people WHERE user_id = c.made_by)) AS moved
              FROM app.visit_payer_changes c
              LEFT JOIN app.providers f ON f.tenant_id = c.tenant_id AND f.id = c.from_provider_id
             WHERE c.tenant_id = v.tenant_id AND c.visit_id = v.id
             ORDER BY c.number DESC LIMIT 1) m ON true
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

export interface InvoiceSearch {
  readonly term: string;
  readonly status: string | null;
  readonly payment: 'cash' | 'credit' | null;
  readonly providerId: string | null;
  readonly issued:
    | { readonly kind: 'this'; readonly period: 'day' | 'week' | 'month' }
    | { readonly kind: 'between'; readonly from: string; readonly to: string }
    | null;
  readonly page: number;
}
export interface InvoiceRow {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly status: string;
  readonly patient: {
    readonly id: string;
    readonly patientNumber: string;
    readonly fullName: string;
  };
  readonly billTo: { readonly providerId: string; readonly name: string } | null;
  readonly providerInvoice: { readonly id: string; readonly invoiceNumber: string } | null;
  readonly issueDate: string;
  readonly total: string;
  readonly balance: string;
}
/** A row of the file. No name of a patient. */
export interface InvoiceExportRow {
  readonly number: string;
  readonly issued: string;
  readonly due: string | null;
  readonly patientNumber: string;
  /** null: the patient. */
  readonly provider: string | null;
  readonly total: string;
  readonly paid: string;
  readonly balance: string;
  readonly status: string;
}
export interface InvoiceSums {
  readonly invoiced: string;
  readonly collected: string;
  readonly owedByPatients: string;
  readonly overdue: number;
  readonly onCredit: string;
  readonly creditVisits: number;
}

/** Every value is bound. The words are only letters here, never a pattern (security/54). */
function matching(search: Omit<InvoiceSearch, 'page'>): {
  readonly matches: SQL;
  readonly only: SQL;
} {
  const words = search.term.split(/\s+/).filter(Boolean);
  const { issued } = search;
  const where = [sql`true`];
  if (words.length > 0) {
    where.push(
      sql`(${sql.join(
        words.map((w) => sql`strpos(p.search_name, app.search_text(${w})) > 0`),
        sql` AND `,
      )} OR strpos(p.patient_number, upper(${search.term})) > 0
         OR strpos(n.invoice_number, upper(${search.term})) > 0)`,
    );
  }
  if (search.payment !== null) where.push(sql`n.payment_mode = ${search.payment}`);
  if (search.providerId !== null) where.push(sql`n.bill_to_provider_id = ${search.providerId}`);
  if (issued?.kind === 'this') {
    where.push(sql`n.issue_date >= date_trunc(${issued.period}, t.today::timestamp)::date
      AND n.issue_date <= t.today`);
  }
  if (issued?.kind === 'between') {
    where.push(sql`n.issue_date BETWEEN ${issued.from}::date AND ${issued.to}::date`);
  }
  // OFFSET 0: the day is worked out once, not for every invoice. Five times faster (REQ-NFR-01).
  const matches = sql`
    SELECT n.id, n.invoice_number, n.issue_date, n.due_date, n.created_at, n.total, n.amount_paid,
           n.payment_mode, n.bill_to_provider_id, i.id IS NOT NULL AS billed,
           i.provider_invoice_id, p.id AS patient_id, p.patient_number, p.full_name,
           app.invoice_status(n, t.today) AS status,
           CASE WHEN n.cancelled_at IS NULL THEN n.total - n.amount_paid ELSE 0 END AS balance
      FROM (SELECT app.lab_today(app.current_tenant_id()) AS today OFFSET 0) t
     CROSS JOIN app.invoices n
      JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id
      JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
      LEFT JOIN app.provider_invoice_items i ON i.tenant_id = n.tenant_id
       AND i.invoice_id = n.id AND i.live
     WHERE ${sql.join(where, sql` AND `)}`;
  const only = search.status === null ? sql`true` : sql`f.status = ${search.status}`;
  return { matches, only };
}

export async function searchInvoices(
  tx: TenantDb,
  search: InvoiceSearch,
  perPage: number,
): Promise<{
  readonly found: readonly InvoiceRow[];
  readonly total: number;
  readonly sums: InvoiceSums;
}> {
  const { matches, only } = matching(search);
  const money = (of: SQL, when: SQL) =>
    sql`(coalesce(sum(${of}) FILTER (WHERE ${when}), 0)::numeric(18, 2))::text`;
  const cash = sql`f.payment_mode = 'cash'`;
  const credit = sql`f.payment_mode = 'credit' AND NOT f.billed`;
  const { rows: summed } = await tx.execute<{ total: number; sums: InvoiceSums }>(
    sql`SELECT count(*)::int AS total, jsonb_build_object(
                 'invoiced', ${money(sql`f.total`, sql`f.status <> 'cancelled'`)},
                 'collected', ${money(sql`f.amount_paid`, sql`true`)},
                 'owedByPatients', ${money(sql`f.balance`, cash)},
                 'overdue', count(*) FILTER (WHERE f.status = 'overdue'),
                 'onCredit', ${money(sql`f.balance`, credit)},
                 'creditVisits', count(*) FILTER (WHERE ${credit} AND f.balance > 0)) AS sums
          FROM (${matches}) f WHERE ${only}`,
  );
  const { rows: found } = await tx.execute<{ invoice: InvoiceRow }>(
    sql`SELECT jsonb_build_object(
                 'id', f.id, 'invoiceNumber', f.invoice_number, 'status', f.status,
                 'patient', jsonb_build_object('id', f.patient_id,
                   'patientNumber', f.patient_number, 'fullName', f.full_name),
                 'billTo', CASE WHEN b.id IS NOT NULL THEN
                   jsonb_build_object('providerId', b.id, 'name', b.name) END,
                 'providerInvoice', CASE WHEN o.id IS NOT NULL THEN
                   jsonb_build_object('id', o.id, 'invoiceNumber', o.invoice_number) END,
                 'issueDate', f.issue_date, 'total', f.total::text,
                 'balance', f.balance::numeric(14, 2)::text) AS invoice
          FROM (${matches}) f
          LEFT JOIN app.providers b ON b.id = f.bill_to_provider_id
          LEFT JOIN app.provider_invoices o ON o.id = f.provider_invoice_id
         WHERE ${only}
         ORDER BY f.issue_date DESC, f.created_at DESC, f.id
         LIMIT ${perPage} OFFSET ${(search.page - 1) * perPage}`,
  );
  const [all] = summed;
  if (!all) throw new Error('A count always has a row');
  return { found: found.map((r) => r.invoice), ...all };
}

/** As the list, for a file. One more than `most` rows when there are more. */
export async function exportInvoices(
  tx: TenantDb,
  search: Omit<InvoiceSearch, 'page'>,
  most: number,
): Promise<readonly InvoiceExportRow[]> {
  const { matches, only } = matching(search);
  const { rows } = await tx.execute<{ line: InvoiceExportRow }>(
    sql`SELECT jsonb_build_object(
                 'number', f.invoice_number, 'issued', f.issue_date, 'due', f.due_date,
                 'patientNumber', f.patient_number, 'provider', b.name,
                 'total', f.total::text, 'paid', f.amount_paid::text,
                 'balance', f.balance::numeric(14, 2)::text, 'status', f.status) AS line
          FROM (${matches}) f
          LEFT JOIN app.providers b ON b.id = f.bill_to_provider_id
         WHERE ${only}
         ORDER BY f.issue_date DESC, f.created_at DESC, f.id
         LIMIT ${most + 1}`,
  );
  return rows.map((r) => r.line);
}

/** Why nothing was written. After any of them the transaction can't go on. */
export type BillingRefusal =
  | 'missing'
  | 'cancelled'
  | 'paid'
  | 'billed'
  | 'on_credit'
  | 'over_balance'
  | 'paid_on'
  | 'code_used'
  | 'voided'
  | 'same_payer'
  | 'provider_inactive'
  | 'no_requester';
const REFUSALS: Readonly<Record<string, BillingRefusal>> = {
  invoices_step: 'cancelled',
  invoice_adjustments_line_live: 'cancelled',
  invoices_billed: 'billed',
  invoices_paid_total: 'paid',
  invoices_cancelled_unpaid: 'paid',
  invoices_paid_within_total: 'over_balance',
  payments_cash_visit: 'on_credit',
  payments_paid_on: 'paid_on',
  payments_mpesa_once: 'code_used',
  visit_payer_changes_invoice_live: 'cancelled',
  visit_payer_changes_unpaid: 'paid',
  visit_payer_changes_changes: 'same_payer',
  visit_payer_changes_provider_active: 'provider_inactive',
  visits_withhold: 'no_requester',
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

/** Cash to credit, back, or to another provider. Until anything is paid (REQ-PRV-02, W-15). */
export const changePayer = (
  tx: TenantDb,
  invoiceId: string,
  to: {
    readonly provider: {
      readonly id: string;
      readonly memberNumber: string | null;
      readonly keepFromRequester: boolean;
    } | null;
    readonly cashDueDays: number;
    readonly reason: string;
  },
): Promise<BillingRefusal | null> =>
  writes(() =>
    tx.execute(
      sql`INSERT INTO app.visit_payer_changes (tenant_id, visit_id, number, payment_mode,
            bill_to_provider_id, provider_member_number, due_date, withhold_from_provider, reason,
            made_by)
          SELECT n.tenant_id, n.visit_id, 0, ${to.provider ? 'credit' : 'cash'},
                 ${to.provider?.id ?? null}::uuid, ${to.provider?.memberNumber ?? null},
                 CASE WHEN ${to.provider === null} THEN
                   app.lab_today(n.tenant_id) + ${to.cashDueDays}::int END,
                 ${to.provider?.keepFromRequester ?? false}, ${to.reason}, app.current_user_id()
            FROM app.invoices n WHERE n.id = ${invoiceId}
          RETURNING id`,
    ),
  );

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
    sql`SELECT coalesce(n.invoice_number, o.invoice_number) AS number
          FROM app.payments y
          LEFT JOIN app.invoices n ON n.tenant_id = y.tenant_id AND n.id = y.invoice_id
          LEFT JOIN app.provider_invoices o ON o.tenant_id = y.tenant_id
           AND o.id = y.provider_invoice_id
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
