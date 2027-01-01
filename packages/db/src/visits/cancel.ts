// Cancelling an order (P1-08d, migrations 0030 and 0037). REQ-ORD-06, D-114. Takes the
// TenantDb of a withTenant() transaction.
import { sql } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

/**
 * Takes the order off the invoice. The last one cancels the invoice, with the same
 * reason. An invoice Finance already cancelled stays as it was (REQ-FIN-07). paid: Finance must void the payment first. conflict: already cancelled.
 * has_results: not pending any more. After that answer the transaction can't go on.
 */
export async function cancelOrder(
  tx: TenantDb,
  orderId: string,
  reason: string,
): Promise<'done' | 'missing' | 'paid' | 'billed' | 'conflict' | 'has_results'> {
  // The invoice first: two orders of one visit, or a payment, wait for each other here.
  const { rows } = await tx.execute<{ id: string; paid: boolean; cancelled: boolean }>(
    sql`SELECT n.id, n.amount_paid > 0 AS paid, n.cancelled_at IS NOT NULL AS cancelled
          FROM app.orders o
          JOIN app.invoices n ON n.tenant_id = o.tenant_id AND n.visit_id = o.visit_id
         WHERE o.id = ${orderId}
           FOR UPDATE OF n`,
  );
  const invoice = rows[0];
  if (!invoice) return 'missing';
  if (invoice.paid) return 'paid';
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
    if (brokenConstraint(error) === 'invoices_billed') return 'billed';
    throw error;
  }
  if (cancelled.rows.length === 0) return 'conflict';
  if (invoice.cancelled) return 'done';
  // The database works the total out again, whatever it is told.
  await tx.execute(
    sql`UPDATE app.invoices n
           SET total = n.total,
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
