// The bell (P1-15e, migration 0046). REQ-CMP-12, S-05. Worked out from what is here, so a
// notification never disagrees with the page it opens. Only how far someone read is stored.
import { sql, type SQL } from 'drizzle-orm';
import { waitingSince, type May } from '../results/approvals.js';
import { LIVE, NEWEST, rows, time } from '../results/parts.js';
import type { TenantDb } from '../tenant/with-tenant.js';

export type Kind = 'to_check' | 'to_approve' | 'sent_back' | 'payment_details';
export interface Notification {
  readonly kind: Kind;
  readonly at: Date;
  readonly unread: boolean;
  readonly count: number | null;
  readonly by: string | null;
}

/** Changes to the payment details that are shown at most. */
const CHANGES = 20;

/** Sent to people as whole milliseconds, so that is how they are compared. */
const ms = (at: SQL): SQL => sql`date_trunc('milliseconds', ${at})`;

/** One query for each kind that is asked for: kind, at, count, by. */
function sources(kinds: ReadonlySet<Kind>, may: May, days: number): SQL[] {
  const recent = (at: SQL) => sql`${at} > now() - make_interval(days => ${days})`;
  const all: Readonly<Record<Kind, SQL>> = {
    // The count is the one of the queue, however long something has waited.
    to_check: sql`SELECT 'to_check' AS kind, max(w.at) AS at, count(DISTINCT w.visit_id)::int AS count,
                         NULL::uuid AS who FROM (${waitingSince('check', may)}) w HAVING count(*) > 0`,
    to_approve: sql`SELECT 'to_approve', max(w.at), count(DISTINCT w.visit_id)::int, NULL::uuid
                      FROM (${waitingSince('approve', may)}) w HAVING count(*) > 0`,
    // To whoever entered the result, while it still waits for the correction.
    sent_back: sql`SELECT 'sent_back', max(b.returned_at), count(*)::int, NULL::uuid
                     FROM ${LIVE} JOIN ${NEWEST} r ON true
                     JOIN app.result_returns b ON b.tenant_id = r.tenant_id AND b.result_version_id = r.id
                    WHERE t.stage = 'returned' AND r.entered_by = app.current_user_id()
                      AND ${recent(sql`b.returned_at`)} HAVING count(*) > 0`,
    // When and who, from the log. Never what it was or is.
    payment_details: sql`(SELECT 'payment_details', e.occurred_at, NULL::int, e.actor_user_id
                            FROM audit.audit_events e
                           WHERE e.tenant_id = app.current_tenant_id()
                             AND e.entity_type = 'lab_payment_settings' AND ${recent(sql`e.occurred_at`)}
                           ORDER BY e.occurred_at DESC LIMIT ${CHANGES})`,
  };
  return [...kinds].map((k) => all[k]);
}

/** Newest first. Only the kinds asked for are looked up. */
export async function list(
  tx: TenantDb,
  kinds: ReadonlySet<Kind>,
  may: May,
  days: number,
): Promise<readonly Notification[]> {
  if (kinds.size === 0) return [];
  const found = await rows(
    tx,
    sql`SELECT n.kind, n.at, n.count, n.who,
               CASE WHEN n.who IS NOT NULL THEN coalesce(m.display_name, p.full_name, 'Someone else') END AS by,
               ${ms(sql`n.at`)} > coalesce(s.seen_at, '-infinity') AS unread
          FROM (${sql.join(sources(kinds, may, days), sql` UNION ALL `)}) n(kind, at, count, who)
          LEFT JOIN app.notification_reads s
            ON s.kind = n.kind AND s.user_id = app.current_user_id()
          LEFT JOIN app.memberships m ON m.user_id = n.who
          LEFT JOIN identity.lab_member_profiles() p ON p.user_id = n.who
         ORDER BY n.at DESC, n.kind`,
  );
  return found.map((r) => ({
    kind: r['kind'] as Kind,
    at: time(r['at']),
    unread: r['unread'] === true,
    count: r['count'] as number | null,
    by: r['by'] as string | null,
  }));
}

/** For the person at work. The database keeps it from going back, or ahead of the clock. */
export async function markRead(tx: TenantDb, upTo: ReadonlyMap<Kind, string>): Promise<void> {
  for (const [kind, at] of upTo) {
    await tx.execute(
      sql`INSERT INTO app.notification_reads AS n (tenant_id, user_id, kind, seen_at)
          VALUES (app.current_tenant_id(), app.current_user_id(), ${kind}, ${at}::timestamptz)
          ON CONFLICT (tenant_id, user_id, kind) DO UPDATE SET seen_at = excluded.seen_at
          WHERE n.seen_at < excluded.seen_at`,
    );
  }
}
