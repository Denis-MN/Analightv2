// app.outbox: work a lab's change asks for (P0-10a, REQ-TEN-06, architecture/23
// section 3). A row is written inside withTenant(), so it commits or rolls back
// with the change. A trigger leaves a pointer for the worker.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';
import { INVITATION_TOPIC, type EmailSealer, type InvitationEmail } from './email.js';

/** Asks for an invitation email. Call it in the transaction that made the invitation. */
export async function queueInvitationEmail(
  tx: TenantDb,
  sealer: EmailSealer,
  o: { invitationId: string; ttlSeconds: number; email: InvitationEmail },
): Promise<void> {
  const id = randomUUID();
  await tx.execute(
    sql`INSERT INTO app.outbox (id, tenant_id, topic, ref_id, sealed, expires_at)
        VALUES (${id}, app.current_tenant_id(), ${INVITATION_TOPIC}, ${o.invitationId},
                ${sealer.seal(id, INVITATION_TOPIC, o.email)},
                now() + make_interval(secs => ${o.ttlSeconds}))`,
  );
}

export type Outcome = 'done' | 'expired' | 'cancelled' | 'gave_up';

export interface OutboxRow {
  readonly refId: string;
  readonly sealed: string | null;
  readonly finished: boolean;
  readonly expired: boolean;
}

/** Worker only. Locks the row until the transaction ends. null: not in this lab. */
export async function lockOutbox(
  tx: TenantDb,
  id: string,
  topic: string,
): Promise<OutboxRow | null> {
  const result = await tx.execute<{
    ref_id: string;
    sealed: string | null;
    finished: boolean;
    expired: boolean;
  }>(
    sql`SELECT ref_id, sealed, processed_at IS NOT NULL AS finished,
               expires_at <= clock_timestamp() AS expired
          FROM app.outbox WHERE id = ${id} AND topic = ${topic} FOR UPDATE`,
  );
  const r = result.rows[0];
  return r ? { refId: r.ref_id, sealed: r.sealed, finished: r.finished, expired: r.expired } : null;
}

/** Worker only. Marks the row finished and erases what it held, in one statement. */
export async function finishOutbox(
  tx: TenantDb,
  id: string,
  topic: string,
  outcome: Outcome,
): Promise<void> {
  await tx.execute(
    sql`UPDATE app.outbox SET sealed = NULL, processed_at = now(), outcome = ${outcome}
         WHERE id = ${id} AND topic = ${topic} AND processed_at IS NULL`,
  );
}
