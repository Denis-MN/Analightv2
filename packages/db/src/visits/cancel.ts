// Cancelling an order (P1-08d, migration 0030). REQ-ORD-06, D-114. Takes the
// TenantDb of a withTenant() transaction.
import { sql } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

const OPEN = ['pending', 'sent', 'overdue'];
const PAID = ['partially_paid', 'paid'];

/**
 * Takes the order off the invoice. The last one cancels the invoice, with the same
 * reason. paid: Finance must void the payment first. conflict: already cancelled.
 * has_results: not pending any more. After that answer the transaction can't go on.
 */
export async function cancelOrder(
  tx: TenantDb,
  orderId: string,
  reason: string,
): Promise<'done' | 'missing' | 'paid' | 'conflict' | 'has_results'> {
  // The invoice first: two orders of one visit, or a payment, wait for each other here.
  const { rows } = await tx.execute<{ id: string; status: string }>(
    sql`SELECT n.id, n.status
          FROM app.orders o
          JOIN app.invoices n ON n.tenant_id = o.tenant_id AND n.visit_id = o.visit_id
         WHERE o.id = ${orderId}
           FOR UPDATE OF n`,
  );
  const invoice = rows[0];
  if (!invoice) return 'missing';
  if (PAID.includes(invoice.status)) return 'paid';
  if (!OPEN.includes(invoice.status)) return 'conflict';
  let cancelled;
  try {
    cancelled = await tx.execute(
      sql`UPDATE app.orders
           SET cancelled_at = now(), cancelled_by = app.current_user_id(), cancel_reason = ${reason}
         WHERE id = ${orderId} AND cancelled_at IS NULL
        RETURNING id`,
    );
  } catch (error) {
    if (brokenConstraint(error) === 'orders_pending_only') return 'has_results';
    throw error;
  }
  if (cancelled.rows.length === 0) return 'conflict';
  await tx.execute(
    sql`UPDATE app.invoices n
           SET total = app.invoice_sum(n.tenant_id, n.id),
               status = CASE WHEN live.found THEN n.status ELSE 'cancelled' END,
               cancelled_at = CASE WHEN NOT live.found THEN now() END,
               cancelled_by = CASE WHEN NOT live.found THEN app.current_user_id() END,
               cancel_reason = CASE WHEN NOT live.found THEN ${reason}::text END
          FROM (SELECT EXISTS (
                  SELECT 1 FROM app.orders o
                    JOIN app.invoices i ON i.tenant_id = o.tenant_id AND i.visit_id = o.visit_id
                   WHERE i.id = ${invoice.id} AND o.cancelled_at IS NULL) AS found) live
         WHERE n.id = ${invoice.id}`,
  );
  return 'done';
}
