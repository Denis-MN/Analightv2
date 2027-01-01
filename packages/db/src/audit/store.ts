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
  await insertEvent(tx, event);
}
async function insertEvent(
  tx: TenantDb,
  event: Omit<ReadEvent, 'action'> & { readonly action: string },
): Promise<void> {
  await tx.execute(
    sql`INSERT INTO audit.audit_events (tenant_id, action, entity_type, entity_id, changes)
        VALUES (app.current_tenant_id(), ${event.action}, ${event.entityType}, ${event.entityId},
                ${event.counts ? JSON.stringify(event.counts) : null}::jsonb)`,
  );
}

/**
 * Seconds until this person may take something out again: `most` an hour, of every kind
 * together (security/65, security/70). Read
 * from the log, so what is counted is what is recorded. One at a time for each person.
 */
export async function exportWait(tx: TenantDb, most: number): Promise<number> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(
          'export ' || app.current_tenant_id() || ' ' || app.current_user_id(), 0))`,
  );
  const { rows } = await tx.execute<{ wait: number }>(
    sql`SELECT greatest(1, ceil(extract(epoch FROM
                 e.occurred_at + interval '1 hour' - clock_timestamp())))::int AS wait
          FROM audit.audit_events e
         WHERE e.tenant_id = app.current_tenant_id() AND e.action LIKE 'export.%'
           AND e.actor_user_id = app.current_user_id()
           AND e.occurred_at > clock_timestamp() - interval '1 hour'
         ORDER BY e.occurred_at DESC OFFSET ${most - 1} LIMIT 1`,
  );
  return rows[0]?.wait ?? 0;
}

/** Someone took something out of the app. No record, no export. */
export async function recordExport(
  tx: TenantDb,
  event: Omit<ReadEvent, 'action'> & { readonly action: `export.${string}` },
): Promise<void> {
  await insertEvent(tx, event);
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
