// File records (P0-09, REQ-TEN-05, ADR-016).
//
// Every function takes the TenantDb of a withTenant() transaction, so a file
// of another lab is simply not found. Rows are never changed or deleted.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export interface FileRecord {
  readonly id: string;
  readonly kind: string;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  /** Which version of the object. null: whichever is there. Never for a PDF (SEC-C-81). */
  readonly storageVersion: string | null;
}

/** Records a stored object. The lab and the person come from the context. */
export async function insertFile(tx: TenantDb, file: FileRecord): Promise<void> {
  await tx.execute(
    sql`INSERT INTO app.files
          (id, tenant_id, kind, storage_key, mime_type, size_bytes, sha256, storage_version,
           uploaded_by)
        VALUES (${file.id}, app.current_tenant_id(), ${file.kind}::app.file_kind,
                ${file.storageKey}, ${file.mimeType}, ${file.sizeBytes}, ${file.sha256},
                ${file.storageVersion}, app.current_user_id())`,
  );
}

/** A file of the current lab, or null. */
export async function getFile(tx: TenantDb, id: string): Promise<FileRecord | null> {
  const result = await tx.execute<{
    id: string;
    kind: string;
    storage_key: string;
    mime_type: string;
    size_bytes: string | number;
    sha256: string;
    storage_version: string | null;
  }>(
    sql`SELECT id, kind::text AS kind, storage_key, mime_type, size_bytes, sha256, storage_version
          FROM app.files WHERE id = ${id}`,
  );
  const r = result.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    kind: r.kind,
    storageKey: r.storage_key,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    sha256: r.sha256,
    storageVersion: r.storage_version,
  };
}

/** The caller's own signature in this lab, or null (P1-01b). */
export async function ownSignature(
  tx: TenantDb,
): Promise<{ readonly file: FileRecord; readonly uploadedAt: Date } | null> {
  const { rows } = await tx.execute<{ id: string; at: string | Date }>(
    sql`SELECT f.id, f.created_at AS at FROM app.memberships m
          JOIN app.files f ON f.tenant_id = m.tenant_id AND f.id = m.signature_file_id
         WHERE m.user_id = app.current_user_id()`,
  );
  const r = rows[0];
  const file = r ? await getFile(tx, r.id) : null;
  return r && file ? { file, uploadedAt: new Date(r.at) } : null;
}

/** Points the caller's membership at this file, or at none. The file stays. */
export async function setOwnSignature(tx: TenantDb, fileId: string | null): Promise<void> {
  await tx.execute(
    sql`UPDATE app.memberships
           SET signature_file_id = ${fileId}::uuid, updated_at = now()
         WHERE user_id = app.current_user_id() AND status = 'active'`,
  );
}

/** Signatures the caller uploaded to this lab in the last day. Files are never deleted. */
export async function signaturesToday(tx: TenantDb): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM app.files
         WHERE kind = 'signature' AND uploaded_by = app.current_user_id()
           AND created_at > now() - interval '1 day'`,
  );
  return rows[0]?.n ?? 0;
}

/** Logos anyone uploaded to this lab in the last day. */
export async function logosToday(tx: TenantDb): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM app.files
         WHERE kind = 'logo' AND created_at > now() - interval '1 day'`,
  );
  return rows[0]?.n ?? 0;
}

/** Writes the audit event for a download link. Who and when are stamped by the database. */
export async function recordDownload(tx: TenantDb, fileId: string, kind: string): Promise<void> {
  await tx.execute(
    sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type, entity_id, changes)
        VALUES (app.current_tenant_id(), 'read.file_link', 'files', ${fileId},
                ${JSON.stringify({ kind })}::jsonb)`,
  );
}
