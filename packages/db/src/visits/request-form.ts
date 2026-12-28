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

// One at a time for each visit, so two at once leave one form and no error.
const oneAtATime = (visitId: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended('request-form ' || ${visitId}, 0))`;

/** Puts this file on the visit in place of what was there. null: takes it off. */
export async function setRequestForm(
  tx: TenantDb,
  visitId: string,
  fileId: string | null,
): Promise<void> {
  await tx.execute(oneAtATime(visitId));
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

export interface PastForm {
  readonly id: string;
  readonly addedAt: Date;
  readonly addedBy: string | null;
  readonly removedAt: Date | null;
  readonly erased: {
    readonly at: Date;
    readonly by: string | null;
    readonly reason: string;
  } | null;
}

/** Every form the visit ever had, latest first (D-116). */
export async function requestForms(tx: TenantDb, visitId: string): Promise<PastForm[]> {
  const { rows } = await tx.execute(
    sql`SELECT r.id, r.created_at, r.ended_at, r.erased_at, r.erase_reason,
               added.full_name AS added_by, erased.full_name AS erased_by
          FROM app.visit_request_forms r
          LEFT JOIN identity.lab_member_profiles() added ON added.user_id = r.added_by
          LEFT JOIN identity.lab_member_profiles() erased ON erased.user_id = r.erased_by
         WHERE r.visit_id = ${visitId}
         ORDER BY r.created_at DESC, r.id`,
  );
  const time = (value: unknown) => new Date(value as string | Date);
  return rows.map((r) => ({
    id: r['id'] as string,
    addedAt: time(r['created_at']),
    addedBy: r['added_by'] as string | null,
    removedAt: r['ended_at'] === null ? null : time(r['ended_at']),
    erased:
      r['erased_at'] === null
        ? null
        : {
            at: time(r['erased_at']),
            by: r['erased_by'] as string | null,
            reason: r['erase_reason'] as string,
          },
  }));
}

/**
 * Off the visit now, and on the erase job's list (migration 0032). Once erased, the
 * first reason stays. False: no such form in this lab.
 */
export async function eraseRequestForm(
  tx: TenantDb,
  formId: string,
  reason: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ visit_id: string }>(
    sql`SELECT visit_id FROM app.visit_request_forms WHERE id = ${formId}`,
  );
  if (!rows[0]) return false;
  await tx.execute(oneAtATime(rows[0].visit_id));
  await tx.execute(
    sql`UPDATE app.visit_request_forms
           SET ended_at = coalesce(ended_at, now()), erased_at = now(),
               erased_by = app.current_user_id(), erase_reason = ${reason}
         WHERE id = ${formId} AND erased_at IS NULL`,
  );
  return true;
}
