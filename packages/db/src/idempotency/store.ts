// Idempotency key store (P0-06, REQ-ORD-05, doc 06 section 2).
//
// Every function takes the TenantDb of the request's own withTenant()
// transaction. The lab comes from RLS and the user from the context, so a
// caller can't read or write another lab's or another person's keys.
// A row is written only when the request succeeds, in the same transaction as
// its work, so a failed request leaves nothing behind and can simply be retried.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export interface StoredResponse {
  readonly requestHash: string;
  readonly statusCode: number;
  readonly response: unknown;
}

export interface NewStoredResponse extends StoredResponse {
  readonly key: string;
}

/** The stored response for this user's key in the current lab, if any. */
export async function findStoredResponse(
  tx: TenantDb,
  key: string,
): Promise<StoredResponse | null> {
  const result = await tx.execute<{
    request_hash: string;
    status_code: number;
    response: unknown;
  }>(
    sql`SELECT request_hash, status_code, response
          FROM app.idempotency_keys
         WHERE user_id = app.current_user_id() AND key = ${key}`,
  );
  const row = result.rows[0];
  if (!row) return null;
  return { requestHash: row.request_hash, statusCode: row.status_code, response: row.response };
}

/**
 * Records the response. If another request with the same key committed first,
 * this fails with a unique violation: see isDuplicateKey().
 */
export async function saveStoredResponse(tx: TenantDb, entry: NewStoredResponse): Promise<void> {
  const body = entry.response === undefined ? null : JSON.stringify(entry.response);
  await tx.execute(
    sql`INSERT INTO app.idempotency_keys
          (tenant_id, user_id, key, request_hash, status_code, response)
        VALUES (app.current_tenant_id(), app.current_user_id(), ${entry.key},
                ${entry.requestHash}, ${entry.statusCode}, ${body}::jsonb)`,
  );
}

/** True when an error is the unique violation on (lab, user, key). */
export function isDuplicateKey(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth++) {
    if (typeof e !== 'object') return false;
    if ('code' in e && e.code === '23505') {
      return 'constraint' in e && e.constraint === 'idempotency_keys_key';
    }
    e = 'cause' in e ? e.cause : undefined;
  }
  return false;
}
