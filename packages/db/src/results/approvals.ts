// Checking, approving and sending back (P1-10a, P1-10c, migrations 0033 and 0034). REQ-LAB-07, REQ-LAB-08,
// REQ-LAB-09, REQ-LAB-15, REQ-SET-09. The database has the last word on every rule here. This file
// asks first, so the answer says which rule it was.
import { sql, type SQL } from 'drizzle-orm';
import { recordRead } from '../audit/store.js';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';
import {
  AMENDING,
  LIVE,
  NAMED,
  NEWEST,
  RELEASE,
  rows,
  start,
  time,
  TODAY,
  VISIT,
  visitOf,
  type BenchVisit,
  type Named,
} from './parts.js';

export type Step = 'check' | 'approve';
/** The steps this person's roles allow (doc 04 §4.5). */
export interface May {
  readonly check: boolean;
  readonly approve: boolean;
}
export interface Waiting extends BenchVisit {
  readonly since: Date;
  readonly unfinished: number;
  readonly tests: readonly {
    readonly id: string;
    readonly name: string;
    readonly version: number;
    readonly flag: string | null;
    /** It would replace a released result. */
    readonly amends: boolean;
    readonly needsOther: boolean;
  }[];
}
export type QueueList = Step | 'returned' | 'approved';
export interface Queue {
  readonly mode: 'none' | 'single' | 'two_step';
  /** This person has what an approval prints about them. */
  readonly canSign: boolean;
  readonly counts: Readonly<Record<QueueList, number>>;
  readonly visits: readonly Waiting[];
}

/** Whoever checks may also give the one approval, but not the second of two steps. */
const allowed = (may: May): SQL => sql`CASE t.stage
  WHEN 'check' THEN ${may.check}::boolean
  WHEN 'approve' THEN ${may.approve}::boolean
    OR (${may.check}::boolean AND r.approval_mode <> 'two_step')
  ELSE true END`;

/** This person did an earlier step of a result that needs two people. */
const NEEDS_OTHER = sql`(r.two_people AND (r.entered_by = app.current_user_id() OR EXISTS (
  SELECT 1 FROM app.result_approvals mine
   WHERE mine.tenant_id = r.tenant_id AND mine.result_version_id = r.id
     AND mine.approved_by = app.current_user_id())))`;

/** The tests of one list, as t, with their order o and their result now r. */
const listed = (list: QueueList, may: May): SQL =>
  list === 'approved'
    ? sql`${LIVE} JOIN ${NEWEST} r ON true
          WHERE t.stage = 'released' AND r.id IN (
            SELECT a.result_version_id FROM app.result_approvals a
             WHERE a.step = 'approve' AND a.approved_at >= ${start(TODAY)})`
    : sql`${LIVE} JOIN ${NEWEST} r ON true WHERE t.stage = ${list} AND ${allowed(may)}`;

/** When the last thing happened to a result r that is listed. */
const SINCE = sql`coalesce(
  (SELECT b.returned_at FROM app.result_returns b
    WHERE b.tenant_id = r.tenant_id AND b.result_version_id = r.id),
  (SELECT max(a.approved_at) FROM app.result_approvals a
    WHERE a.tenant_id = r.tenant_id AND a.result_version_id = r.id),
  r.entered_at)`;

/** Each test that waits for a step this person may do: its visit, and since when. */
export const waitingSince = (step: Step, may: May): SQL =>
  sql`SELECT o.visit_id, ${SINCE} AS at FROM ${listed(step, may)}`;

/** One more than `most` visits when there are more. */
export async function queue(tx: TenantDb, list: QueueList, may: May, most: number): Promise<Queue> {
  const count = (l: QueueList) =>
    sql`(SELECT count(DISTINCT o.visit_id)::int FROM ${listed(l, may)})`;
  const [head] = await rows(
    tx,
    sql`SELECT coalesce((SELECT s.approval_mode FROM app.lab_approval_settings s), 'single') AS mode,
               EXISTS (SELECT 1 FROM app.memberships m
                        WHERE m.user_id = app.current_user_id()
                          AND m.signature_file_id IS NOT NULL AND m.title IS NOT NULL
                          AND m.registration_number IS NOT NULL) AS can_sign`,
  );
  const [counts] = await rows(
    tx,
    sql`SELECT ${count('check')} AS "check", ${count('approve')} AS approve,
               ${count('returned')} AS returned, ${count('approved')} AS approved`,
  );
  const step = list === 'check' || list === 'approve';
  const found = await rows(
    tx,
    sql`SELECT ${VISIT}, q.first_at, q.last_at, q.tests,
               (SELECT count(*)::int FROM ${LIVE}
                 WHERE t.tenant_id = v.tenant_id AND o.visit_id = v.id
                   AND t.stage IN ('pending', 'returned')
                   AND NOT ${AMENDING}) AS unfinished
          FROM (SELECT x.visit_id, min(x.at) AS first_at, max(x.at) AS last_at,
                       jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name,
                         'version', x.version_no, 'flag', x.flag, 'amends', x.amends, 'needsOther', x.needs_other)
                         ORDER BY x.order_sort, x.test_sort) AS tests
                  FROM (SELECT o.visit_id, t.id, t.snapshot->>'name' AS name, r.version_no, r.flag,
                               o.sort_order AS order_sort, t.sort_order AS test_sort,
                               ${step ? NEEDS_OTHER : sql`false`} AS needs_other,
                               r.amendment_reason IS NOT NULL AS amends,
                               ${SINCE} AS at
                          FROM ${listed(list, may)}) x
                 GROUP BY x.visit_id) q
          JOIN app.visits v ON v.id = q.visit_id
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
         ORDER BY ${list === 'approved' ? sql`q.last_at DESC` : sql`q.first_at`}, v.id
         LIMIT ${most + 1}`,
  );
  return {
    mode: head?.['mode'] as Queue['mode'],
    canSign: head?.['can_sign'] === true,
    counts: counts as unknown as Queue['counts'],
    visits: found.map((r) => ({
      ...visitOf(r),
      since: time(list === 'approved' ? r['last_at'] : r['first_at']),
      unfinished: r['unfinished'] as number,
      tests: r['tests'] as Waiting['tests'],
    })),
  };
}

/** What waits for an approval by this person, as the queue counts it. null: no such step here. */
export async function waitingFor(
  tx: TenantDb,
  may: May,
): Promise<{ readonly visits: number; readonly abnormal: number } | null> {
  const [r] = await rows(
    tx,
    sql`SELECT count(DISTINCT o.visit_id)::int AS visits,
               count(DISTINCT o.visit_id) FILTER (WHERE r.flag <> 'normal')::int AS abnormal,
               (SELECT s.approval_mode FROM app.lab_approval_settings s) AS mode
          FROM ${listed('approve', may)}`,
  );
  const visits = r?.['visits'] as number;
  return visits === 0 && r?.['mode'] === 'none'
    ? null
    : { visits, abnormal: r?.['abnormal'] as number };
}

export interface LongestWaiting {
  readonly visitId: string;
  readonly patient: Named;
  readonly tests: readonly string[];
  readonly abnormal: boolean;
  readonly since: Date;
}
/** The first visits of the queue for an approval, in its order. */
export async function longestWaiting(
  tx: TenantDb,
  may: May,
  most: number,
): Promise<readonly LongestWaiting[]> {
  const found = await rows(
    tx,
    sql`SELECT q.*, ${NAMED} AS patient
          FROM (SELECT x.visit_id, min(x.at) AS since, bool_or(x.flagged) AS abnormal,
                       jsonb_agg(x.name ORDER BY x.order_sort, x.test_sort) AS tests
                  FROM (SELECT o.visit_id, t.snapshot->>'name' AS name, o.sort_order AS order_sort,
                               t.sort_order AS test_sort,
                               coalesce(r.flag <> 'normal', false) AS flagged, ${SINCE} AS at
                          FROM ${listed('approve', may)}) x
                 GROUP BY x.visit_id) q
          JOIN app.visits v ON v.id = q.visit_id
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
         ORDER BY q.since, v.id LIMIT ${most}`,
  );
  return found.map((r) => ({
    visitId: r['visit_id'] as string,
    patient: r['patient'] as Named,
    tests: r['tests'] as string[],
    abnormal: r['abnormal'] === true,
    since: time(r['since']),
  }));
}

/** That the queue was opened, and how many visits it showed. */
export const recordQueue = (tx: TenantDb, labId: string, shown: number) =>
  recordRead(tx, {
    action: 'read.list_approvals',
    entityType: 'lab',
    entityId: labId,
    counts: { shown },
  });

export interface Seen {
  readonly id: string;
  /** The version on the screen. */
  readonly version: number;
}
/**
 * unknown: one is not a result of this visit. changed: one has a newer version. step:
 * one waits for another step, or for none. forbidden: for a step this person may not do.
 */
export type Refused = 'unknown' | 'changed' | 'step' | 'forbidden' | 'two_people' | 'unsigned';

/** The versions behind what was on the screen, held until the transaction ends. */
async function take(
  tx: TenantDb,
  visitId: string,
  seen: readonly Seen[],
  may: May,
  step: Step | 'release' | null,
): Promise<readonly string[] | Refused> {
  const ids = sql.join(
    seen.map((s) => sql`${s.id}::uuid`),
    sql`, `,
  );
  // Always in the same order, so two people at work on one visit never wait for each
  // other. On its own: the read after it sees what the one before us did.
  await tx.execute(
    sql`SELECT 1 FROM app.order_tests t WHERE t.id IN (${ids}) ORDER BY t.id FOR NO KEY UPDATE`,
  );
  const found = await rows(
    tx,
    sql`SELECT t.id, t.stage, r.id AS version_id, r.version_no, ${allowed(may)} AS allowed,
               ${NEEDS_OTHER} AS needs_other
          FROM ${LIVE} JOIN ${NEWEST} r ON true
         WHERE o.visit_id = ${visitId} AND t.id IN (${ids})`,
  );
  const now = new Map(found.map((r) => [r['id'] as string, r]));
  const all = seen.map((s) => ({ seen: s, now: now.get(s.id) }));
  if (all.some((x) => !x.now)) return 'unknown';
  if (all.some((x) => x.now?.['version_no'] !== x.seen.version)) return 'changed';
  const waits = step === null ? ['check', 'approve'] : [step];
  if (all.some((x) => !waits.includes(x.now?.['stage'] as string))) return 'step';
  if (all.some((x) => x.now?.['allowed'] !== true)) return 'forbidden';
  if (step !== null && all.some((x) => x.now?.['needs_other'] === true)) return 'two_people';
  return all.map((x) => x.now?.['version_id'] as string);
}
const values = (versions: readonly string[], more: SQL): SQL =>
  sql.join(
    versions.map((id) => sql`(app.current_tenant_id(), ${id}, ${more})`),
    sql`, `,
  );

/** null: done, all of them. Anything else ends the transaction: throw, so it rolls back. */
export async function approve(
  tx: TenantDb,
  visitId: string,
  step: Step,
  seen: readonly Seen[],
  may: May,
): Promise<Refused | null> {
  const taken = await take(tx, visitId, seen, may, step);
  if (typeof taken === 'string') return taken;
  try {
    // Who, their name, title, number and signature are the database's to say.
    await tx.execute(
      sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step)
          VALUES ${values(taken, sql`${step}`)}`,
    );
    return null;
  } catch (error) {
    if (brokenConstraint(error) === 'result_approvals_signed') return 'unsigned';
    throw error;
  }
}

/**
 * The Technician releases, under the Doctor who opted in (REQ-LAB-09). As approve().
 * unsigned: the Doctor's signature, title or number is gone.
 */
export async function release(
  tx: TenantDb,
  visitId: string,
  seen: readonly Seen[],
): Promise<Refused | null> {
  // The opt-in first and then the tests, the same way round as when it ends.
  await tx.execute(sql`SELECT 1 FROM app.designated_doctors WHERE ended_at IS NULL FOR SHARE`);
  const taken = await take(tx, visitId, seen, { check: false, approve: false }, 'release');
  if (typeof taken === 'string') return taken;
  try {
    await tx.execute(
      sql`INSERT INTO app.result_approvals (tenant_id, result_version_id, step)
          VALUES ${values(taken, sql`${RELEASE}`)}`,
    );
    return null;
  } catch (error) {
    if (brokenConstraint(error) === 'result_approvals_doctor_signed') return 'unsigned';
    throw error;
  }
}

/** As approve(). */
export async function sendBack(
  tx: TenantDb,
  visitId: string,
  comment: string,
  seen: readonly Seen[],
  may: May,
): Promise<Refused | null> {
  const taken = await take(tx, visitId, seen, may, null);
  if (typeof taken === 'string') return taken;
  await tx.execute(
    sql`INSERT INTO app.result_returns (tenant_id, result_version_id, comment)
        VALUES ${values(taken, sql`${comment}`)}`,
  );
  return null;
}
