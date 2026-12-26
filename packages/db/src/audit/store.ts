// Events the API writes itself. Changes to rows are recorded by the database.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export interface ReadEvent {
  /** read.something. The database refuses any other kind from the API (SEC-C-20). */
  readonly action: `read.${string}`;
  readonly entityType: string;
  readonly entityId: string;
}

/** Someone looked at something. In the same transaction: no record, no answer. */
export async function recordRead(tx: TenantDb, event: ReadEvent): Promise<void> {
  await tx.execute(
    sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type, entity_id)
        VALUES (app.current_tenant_id(), ${event.action}, ${event.entityType}, ${event.entityId})`,
  );
}
