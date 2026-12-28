// What the erase job asks about one lab (D-116, migration 0032). Runs inside
// withLabJob(), so another lab's records are never seen.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

/** Forms a Lab Admin erased whose picture is still in storage. */
export async function picturesToErase(
  tx: TenantDb,
): Promise<{ readonly formId: string; readonly storageKey: string }[]> {
  const { rows } = await tx.execute<{ id: string; storage_key: string }>(
    sql`SELECT r.id, f.storage_key
          FROM app.visit_request_forms r
          JOIN app.files f ON f.tenant_id = r.tenant_id AND f.id = r.file_id
         WHERE r.erased_at IS NOT NULL AND r.picture_deleted_at IS NULL
           AND f.kind = 'request_form'
         ORDER BY r.erased_at`,
  );
  return rows.map((r) => ({ formId: r.id, storageKey: r.storage_key }));
}

export async function pictureErased(tx: TenantDb, formId: string): Promise<void> {
  await tx.execute(
    sql`UPDATE app.visit_request_forms SET picture_deleted_at = now()
         WHERE id = ${formId} AND picture_deleted_at IS NULL`,
  );
}
