// What the file sweep asks about one lab (P0-10b, SEC-C-36). Runs inside
// withLabJob(), so another lab's records are never seen.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

/** False while the lab is being restored: its records may not be back yet. */
export async function sweepAllowed(tx: TenantDb): Promise<boolean> {
  const { rows } = await tx.execute(
    sql`SELECT 1 FROM app.tenants WHERE id = app.current_tenant_id() AND status <> 'restoring'`,
  );
  return rows.length === 1;
}

/** Those of the given storage keys that have a record in this lab. */
export async function recordedKeys(tx: TenantDb, keys: readonly string[]): Promise<Set<string>> {
  const { rows } = await tx.execute<{ storage_key: string }>(
    sql`SELECT f.storage_key FROM app.files f
          JOIN jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb) k (key)
            ON k.key = f.storage_key`,
  );
  return new Set(rows.map((r) => r.storage_key));
}
