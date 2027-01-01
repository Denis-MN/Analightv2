// The PDFs of a patient invoice (P1-12d, migration 0038) and of a provider invoice (P1-13d,
// migration 0043). REQ-FIN-02, REQ-FIN-08, REQ-PRV-05, D-46.
// Every function takes the TenantDb of a withTenant() transaction. What a PDF says is
// written by the database, not here.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

/** Work for the worker: make this document's PDF. */
export const INVOICE_TOPIC = 'invoice.render';
/** The most an outbox row may live. Asking again after that starts a new job. */
const TRY_HOURS = 72;

async function askForPdf(tx: TenantDb, documentId: string): Promise<void> {
  await tx.execute(
    sql`INSERT INTO app.outbox (id, tenant_id, topic, ref_id, sealed, expires_at)
        SELECT ${randomUUID()}::uuid, app.current_tenant_id(), ${INVOICE_TOPIC},
               ${documentId}::uuid, NULL, now() + make_interval(hours => ${TRY_HOURS})
         WHERE NOT EXISTS (SELECT 1 FROM app.outbox o
                            WHERE o.topic = ${INVOICE_TOPIC} AND o.ref_id = ${documentId}
                              AND o.processed_at IS NULL)`,
  );
}

/** The two kinds of invoice: its table, its column here, and what it says now. */
const KINDS = {
  patient: {
    table: sql`app.invoices`,
    column: sql`invoice_id`,
    says: (id: string) => sql`app.invoice_snapshot(${id})`,
  },
  provider: {
    table: sql`app.provider_invoices`,
    column: sql`provider_invoice_id`,
    says: (id: string) => sql`app.provider_invoice_snapshot(${id})`,
  },
} as const;

/**
 * The PDF of the invoice as it is now. The last one made is given again while nothing on it
 * changed. preparing: the worker makes it now. not_active: only a verified lab gives out
 * invoices (D-02), and the transaction can't go on.
 */
export async function invoiceFile(
  tx: TenantDb,
  kind: keyof typeof KINDS,
  invoiceId: string,
): Promise<{ readonly fileId: string } | 'preparing' | 'missing' | 'not_active'> {
  const { table, column, says } = KINDS[kind];
  // One person at a time for each invoice. The next one sees what the first asked for.
  const { rows: held } = await tx.execute(
    sql`SELECT 1 FROM ${table} WHERE id = ${invoiceId} FOR NO KEY UPDATE`,
  );
  if (held.length === 0) return 'missing';
  const { rows } = await tx.execute<{ id: string; file_id: string | null; same: boolean }>(
    sql`SELECT d.id, d.file_id,
               d.snapshot - 'generated' = ${says(invoiceId)} - 'generated' AS same
          FROM app.invoice_documents d
         WHERE d.${column} = ${invoiceId}
         ORDER BY d.number DESC LIMIT 1`,
  );
  const [last] = rows;
  if (last?.same && last.file_id !== null) return { fileId: last.file_id };
  let id = last?.same ? last.id : undefined;
  if (id === undefined) {
    id = randomUUID();
    try {
      // The number, what it says, who and when are the database's to say.
      await tx.execute(
        sql`INSERT INTO app.invoice_documents (id, tenant_id, ${column}, number, snapshot, made_by)
            VALUES (${id}, app.current_tenant_id(), ${invoiceId}, 0, '{}', app.current_user_id())`,
      );
    } catch (error) {
      if (brokenConstraint(error) === 'invoice_documents_lab_active') return 'not_active';
      throw error;
    }
  }
  await askForPdf(tx, id);
  return 'preparing';
}

/** Handed to the patient (D-46). Once, and never on a cancelled invoice. */
export async function markSent(tx: TenantDb, invoiceId: string): Promise<void> {
  await tx.execute(
    sql`UPDATE app.invoices SET sent_at = now()
         WHERE id = ${invoiceId} AND sent_at IS NULL AND cancelled_at IS NULL`,
  );
}

/**
 * Worker only: what to print, as the database wrote it. null: not in this lab. Locked
 * until the transaction ends, so two jobs can't both make it.
 */
export async function documentToPrint(tx: TenantDb, documentId: string) {
  const { rows } = await tx.execute<{ snapshot: unknown; made_at: string; ready: boolean }>(
    sql`SELECT snapshot, made_at, file_id IS NOT NULL AS ready
          FROM app.invoice_documents WHERE id = ${documentId} FOR UPDATE`,
  );
  const [r] = rows;
  return r ? { snapshot: r.snapshot, madeAt: new Date(r.made_at), ready: r.ready } : null;
}

/** Worker only: adds the PDF, once. */
export async function addInvoiceFile(
  tx: TenantDb,
  documentId: string,
  fileId: string,
): Promise<void> {
  await tx.execute(
    sql`UPDATE app.invoice_documents SET file_id = ${fileId}
         WHERE id = ${documentId} AND file_id IS NULL`,
  );
}
