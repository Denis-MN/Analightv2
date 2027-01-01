// Events the API writes itself. Changes to rows are recorded by the database.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export interface ReadEvent {
  /** read.something. The database refuses any other kind from the API (SEC-C-20). */
  readonly action: `read.${string}`;
  readonly entityType: string;
  readonly entityId: string;
  /**
   * Counts. Never the words someone looked for. The invoice search adds its filters and
   * the ids of the patients it showed, which Security agreed to (security/54).
   */
  readonly counts?: Readonly<Record<string, unknown>>;
}

/** Someone looked at something. In the same transaction: no record, no answer. */
export async function recordRead(tx: TenantDb, event: ReadEvent): Promise<void> {
  await tx.execute(
    sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type, entity_id, changes)
        VALUES (app.current_tenant_id(), ${event.action}, ${event.entityType}, ${event.entityId},
                ${event.counts ? JSON.stringify(event.counts) : null}::jsonb)`,
  );
}

/**
 * Records that something was done for this person in this lab, such as an email
 * about them, unless the log already has it from the last `hours`. True when it was
 * recorded now. One at a time for each person, so two at once can't both be first.
 */
export async function recordOnce(
  tx: TenantDb,
  { action, labId, hours }: Pick<ReadEvent, 'action'> & { labId: string; hours: number },
): Promise<boolean> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(
          ${action} || ' ' || app.current_tenant_id() || ' ' || app.current_user_id(), 0))`,
  );
  const { rows } = await tx.execute(
    sql`SELECT 1 FROM audit.audit_events e
         WHERE e.entity_type = 'lab' AND e.entity_id = app.current_tenant_id()
           AND e.occurred_at > now() - make_interval(hours => ${hours})
           AND e.action = ${action} AND e.actor_user_id = app.current_user_id()
         LIMIT 1`,
  );
  if (rows.length > 0) return false;
  await recordRead(tx, { action, entityType: 'lab', entityId: labId });
  return true;
}
