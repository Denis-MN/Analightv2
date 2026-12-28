// The designated Doctor of "No separate approval" (P1-10c, migration 0034). REQ-LAB-09,
// D-33. The database has the last word: only the Doctor themself can opt in, and when
// it ends the lab is back on One approval in the same transaction.
import { sql } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

export interface DesignatedDoctor {
  readonly id: string;
  readonly membershipId: string;
  readonly name: string;
  readonly email: string;
  readonly mine: boolean;
  readonly askedBy: string | null;
  readonly status: 'asked' | 'opted_in' | 'ended';
  /** When they were asked, opted in, or when it ended. */
  readonly since: Date;
  readonly reason: 'withdrew' | 'replaced' | 'lost' | null;
  /** They have the signature, title and registration number a report prints. */
  readonly ready: boolean;
  /** Asked, and not reminded in the last 24 hours. */
  readonly canRemind: boolean;
  /** It ended while the lab released under them, and nobody saved the settings since. */
  readonly fellBack: boolean;
}

/** The last one the lab asked, whatever came of it. null: it never asked anyone. */
export async function getDoctor(tx: TenantDb): Promise<DesignatedDoctor | null> {
  const { rows } = await tx.execute(
    sql`SELECT d.id, d.membership_id AS "membershipId", coalesce(m.display_name, p.full_name) AS name,
               p.email, m.user_id = app.current_user_id() AS mine, by.full_name AS "askedBy",
               CASE WHEN d.ended_at IS NOT NULL THEN 'ended'
                    WHEN d.opted_in_at IS NOT NULL THEN 'opted_in' ELSE 'asked' END AS status,
               coalesce(d.ended_at, d.opted_in_at, d.asked_at) AS since, d.end_reason AS reason,
               m.signature_file_id IS NOT NULL AND m.title IS NOT NULL
                 AND m.registration_number IS NOT NULL AS ready,
               d.ended_at IS NULL AND d.opted_in_at IS NULL
                 AND coalesce(d.reminded_at, d.asked_at) < now() - interval '24 hours'
                 AS "canRemind",
               -- Saved by the same transaction that ended it.
               EXISTS (SELECT 1 FROM app.lab_approval_settings s
                        WHERE s.mode_before = 'none' AND s.approval_mode = 'single'
                          AND s.updated_at = d.ended_at) AS "fellBack"
          FROM app.designated_doctors d
          JOIN app.memberships m ON m.tenant_id = d.tenant_id AND m.id = d.membership_id
          JOIN identity.lab_member_profiles() p ON p.user_id = m.user_id
          LEFT JOIN identity.lab_member_profiles() by ON by.user_id = d.asked_by
         ORDER BY d.ended_at IS NULL DESC, d.asked_at DESC, d.id LIMIT 1`,
  );
  const [r] = rows;
  if (!r) return null;
  return {
    ...(r as unknown as DesignatedDoctor),
    since: new Date(r['since'] as string | Date),
  };
}

/** The lab's own row before anything else, so changes here and to the mode take turns. */
const hold = (tx: TenantDb) => tx.execute(sql`SELECT 1 FROM app.tenants FOR NO KEY UPDATE`);

/**
 * asked: say so by email. quiet: asked, but they got an email in the last 24 hours. The
 * other two end the transaction: throw, so it rolls back.
 */
export async function askDoctor(
  tx: TenantDb,
  membershipId: string,
): Promise<'asked' | 'quiet' | 'not_a_doctor' | 'in_use'> {
  await hold(tx);
  const { rows } = await tx.execute(
    sql`SELECT EXISTS (SELECT 1 FROM app.lab_approval_settings s WHERE s.approval_mode = 'none')
                 AS "inUse",
               -- After a no of their own they may be asked again at once.
               EXISTS (SELECT 1 FROM app.designated_doctors d
                        WHERE d.membership_id = ${membershipId}
                          AND d.end_reason IS DISTINCT FROM 'withdrew'
                          AND coalesce(d.reminded_at, d.asked_at) > now() - interval '24 hours')
                 AS told`,
  );
  if (rows[0]?.['inUse'] === true) return 'in_use';
  await tx.execute(sql`UPDATE app.designated_doctors SET ended_at = now() WHERE ended_at IS NULL`);
  try {
    await tx.execute(
      sql`INSERT INTO app.designated_doctors (tenant_id, membership_id)
          VALUES (app.current_tenant_id(), ${membershipId})`,
    );
  } catch (error) {
    if (brokenConstraint(error) === 'designated_doctors_doctor') return 'not_a_doctor';
    throw error;
  }
  return rows[0]?.['told'] === true ? 'quiet' : 'asked';
}

/** False: they were reminded in the last 24 hours, or there is nothing to answer. */
export async function remindDoctor(tx: TenantDb, id: string): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.designated_doctors SET reminded_at = now()
         WHERE id = ${id} AND ended_at IS NULL AND opted_in_at IS NULL
           AND coalesce(reminded_at, asked_at) < now() - interval '24 hours'`,
  );
  return r.rowCount === 1;
}

const MINE = sql`membership_id = (SELECT m.id FROM app.memberships m
                                   WHERE m.user_id = app.current_user_id())`;

/** none: the lab isn't asking this person. Throw on anything but 'done'. */
export async function optIn(tx: TenantDb): Promise<'done' | 'none' | 'unsigned'> {
  await hold(tx);
  try {
    const r = await tx.execute(
      sql`UPDATE app.designated_doctors SET opted_in_at = now()
           WHERE ${MINE} AND ended_at IS NULL AND opted_in_at IS NULL`,
    );
    return r.rowCount === 1 ? 'done' : 'none';
  } catch (error) {
    if (brokenConstraint(error) === 'designated_doctors_signed') return 'unsigned';
    throw error;
  }
}

/** Also says no to a lab that is still asking. False: there is nothing to end. */
export async function withdraw(tx: TenantDb): Promise<boolean> {
  await hold(tx);
  const r = await tx.execute(
    sql`UPDATE app.designated_doctors SET ended_at = now() WHERE ${MINE} AND ended_at IS NULL`,
  );
  return r.rowCount === 1;
}

/** What every page of the lab needs to know about the steps (W-01, W-09, W-36). */
export async function approvalNews(
  tx: TenantDb,
): Promise<{ readonly queueOff: boolean; readonly lostDoctor: string | null }> {
  const { rows } = await tx.execute<{ queueOff: boolean }>(
    // Results entered before the lab chose "No separate approval" may still wait.
    sql`SELECT EXISTS (SELECT 1 FROM app.lab_approval_settings s WHERE s.approval_mode = 'none')
               AND NOT EXISTS (SELECT 1 FROM app.order_tests t
                                JOIN app.orders o ON o.tenant_id = t.tenant_id AND o.id = t.order_id
                               WHERE t.stage IN ('check', 'approve') AND o.cancelled_at IS NULL)
               AS "queueOff"`,
  );
  const doctor = await getDoctor(tx);
  return {
    queueOff: rows[0]?.queueOff === true,
    lostDoctor: doctor?.fellBack === true ? doctor.name : null,
  };
}

/** Who opted in, and if the lab releases under them now. null: nobody's yes stands. */
export async function releasesUnder(
  tx: TenantDb,
): Promise<{ readonly name: string; readonly now: boolean } | null> {
  const doctor = await getDoctor(tx);
  if (doctor?.status !== 'opted_in') return null;
  const { rows } = await tx.execute(
    sql`SELECT 1 FROM app.lab_approval_settings s WHERE s.approval_mode = 'none'`,
  );
  return { name: doctor.name, now: rows.length > 0 };
}
