// The photo of a paper request, kept with its visit (P1-08c, migration 0029).
// REQ-ORD-07, D-105. Takes the TenantDb of a withTenant() transaction.
import { sql } from 'drizzle-orm';
import { getFile, type FileRecord } from '../files/store.js';
import type { TenantDb } from '../tenant/with-tenant.js';

/** The file on the visit now, or null. Never a file of another kind. */
export async function requestForm(tx: TenantDb, visitId: string): Promise<FileRecord | null> {
  const { rows } = await tx.execute<{ file_id: string }>(
    sql`SELECT file_id FROM app.visit_request_forms
         WHERE visit_id = ${visitId} AND ended_at IS NULL`,
  );
  const file = rows[0] ? await getFile(tx, rows[0].file_id) : null;
  return file?.kind === 'request_form' ? file : null;
}

/** Puts this file on the visit in place of what was there. null: takes it off. */
export async function setRequestForm(
  tx: TenantDb,
  visitId: string,
  fileId: string | null,
): Promise<void> {
  // One at a time for each visit, so two at once leave one form and no error.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('request-form ' || ${visitId}, 0))`,
  );
  await tx.execute(
    sql`UPDATE app.visit_request_forms SET ended_at = now()
         WHERE visit_id = ${visitId} AND ended_at IS NULL`,
  );
  if (fileId === null) return;
  await tx.execute(
    sql`INSERT INTO app.visit_request_forms (tenant_id, visit_id, file_id, added_by)
        VALUES (app.current_tenant_id(), ${visitId}, ${fileId}, app.current_user_id())`,
  );
}

/** Forms this person uploaded to this lab in the last day. Files are never deleted. */
export async function requestFormsToday(tx: TenantDb): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM app.files
         WHERE kind = 'request_form' AND uploaded_by = app.current_user_id()
           AND created_at > now() - interval '1 day'`,
  );
  return rows[0]?.n ?? 0;
}
