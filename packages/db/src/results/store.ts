// Results and the bench (P1-09a, P1-10, migrations 0031, 0033 and 0035). REQ-LAB-01 to 06, REQ-LAB-10,
// REQ-LAB-11, REQ-LAB-15. Every function
// takes the TenantDb of a withTenant() transaction: RLS picks the lab, and the
// context says who is asking.
import { sql, type SQL } from 'drizzle-orm';
import { recordRead } from '../audit/store.js';
import type { Range } from '../catalog/store.js';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';
import {
  AMENDING,
  LIVE,
  NEWEST,
  rows,
  start,
  time,
  TODAY,
  VISIT,
  visitOf,
  wentOut,
  ZONE,
  type BenchVisit,
  type Row,
  RELEASE,
} from './parts.js';

export type { BenchVisit } from './parts.js';

export interface Worklist {
  readonly today: string;
  readonly pending: number;
  readonly oldest: Date | null;
  readonly returned: number;
  readonly completedToday: number;
  readonly visits: readonly (BenchVisit & {
    readonly orders: readonly {
      readonly id: string;
      readonly name: string;
      readonly isPackage: boolean;
      readonly tests: readonly {
        readonly id: string;
        readonly name: string;
        readonly categoryId: string;
        readonly specimen: string;
        readonly status: 'pending' | 'entered' | 'checked' | 'to_release' | 'returned' | 'released';
        readonly amending: boolean;
        readonly sentBack: {
          readonly by: string | null;
          readonly at: string;
          readonly comment: string;
        } | null;
      }[];
    }[];
  })[];
}
export interface ResultVersion {
  readonly version: number;
  readonly value: string;
  readonly flag: string | null;
  readonly range: Range | null;
  readonly note: string | null;
  /** Why a released result was amended. */
  readonly reason: string | null;
  readonly enteredBy: string | null;
  readonly enteredAt: Date;
  /** Oldest first. */
  readonly steps: readonly {
    readonly step: 'check' | 'approve' | 'release' | 'return' | 'withdraw';
    readonly by: string | null;
    /** release only: whose name the report carries. */
    readonly doctor: string | null;
    readonly at: Date;
    readonly comment: string | null;
  }[];
}
export interface BenchTest {
  readonly id: string;
  readonly package: string | null;
  readonly code: string;
  readonly name: string;
  readonly kind: 'number' | 'binary' | 'text';
  readonly unit: string | null;
  readonly specimen: string;
  /** All of them, as on the day it was ordered. */
  readonly ranges: readonly Range[];
  readonly stage: 'pending' | 'check' | 'approve' | 'release' | 'returned' | 'released';
  readonly result: ResultVersion | null;
  /** The released version that `result` would replace. */
  readonly amends: ResultVersion | null;
  /** null: never released. */
  readonly amendable: { readonly until: Date; readonly open: boolean } | null;
  readonly previous: {
    readonly value: string;
    readonly unit: string | null;
    readonly flag: string | null;
    readonly collectedOn: string;
  } | null;
}

/** Work for the bench: no result yet, or one the Technician still has to release. */
const WAITING = sql`(SELECT o.visit_id FROM ${LIVE} WHERE t.entered_at IS NULL
  UNION SELECT o.visit_id FROM ${LIVE} WHERE t.stage = ${RELEASE})`;
const RETURNED = sql`(SELECT o.visit_id FROM ${LIVE} WHERE t.stage = 'returned')`;
/**
 * Visits whose last result came from `from` up to `to`, the days in the lab. One with
 * a result that was sent back, or still has to be released, is not finished.
 */
const finished = (from: SQL, to: SQL): SQL =>
  sql`(SELECT o.visit_id FROM ${LIVE}
        WHERE t.entered_at >= ${start(from)} AND t.entered_at < ${start(sql`${to} + 1`)}
       EXCEPT
       SELECT o.visit_id FROM ${LIVE}
        WHERE t.entered_at IS NULL OR t.entered_at >= ${start(sql`${to} + 1`)}
           OR t.stage IN ('returned', ${RELEASE}))`;
/** One more than `most` visits when there are more. Oldest first. */
export async function worklist(
  tx: TenantDb,
  which:
    | { readonly status: 'pending' }
    | { readonly status: 'returned' }
    | { readonly status: 'completed' | 'all'; readonly from: string; readonly to: string },
  most: number,
): Promise<Worklist> {
  const [head] = await rows(
    tx,
    sql`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS today,
               (SELECT count(*)::int FROM ${finished(TODAY, TODAY)} f) AS done,
               (SELECT count(*)::int FROM app.visits v WHERE v.id IN ${RETURNED}) AS returned,
               w.pending, w.oldest
          FROM (SELECT count(*)::int AS pending, min(v.opened_at) AS oldest
                  FROM app.visits v WHERE v.id IN ${WAITING}) w`,
  );
  const day = (d: string) => sql`${d}::date`;
  const filter =
    which.status === 'pending'
      ? sql`v.id IN ${WAITING}`
      : which.status === 'returned'
        ? sql`v.id IN ${RETURNED}`
        : which.status === 'completed'
          ? sql`v.id IN ${finished(day(which.from), day(which.to))}`
          : sql`v.opened_at >= ${start(day(which.from))}
              AND v.opened_at < ${start(sql`${day(which.to)} + 1`)}
              AND EXISTS (SELECT 1 FROM app.orders o
                           WHERE o.tenant_id = v.tenant_id AND o.visit_id = v.id
                             AND o.cancelled_at IS NULL)`;
  const found = await rows(
    tx,
    sql`WITH people AS MATERIALIZED (SELECT * FROM identity.lab_member_profiles())
        SELECT ${VISIT},
               (SELECT jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name,
                         'isPackage', o.is_package,
                         'tests', (SELECT jsonb_agg(jsonb_build_object('id', t.id,
                                     'name', t.snapshot->>'name',
                                     'categoryId', t.snapshot->>'categoryId',
                                     'specimen', t.specimen,
                                     'status', CASE
                                       WHEN t.stage IN ('pending', 'returned', 'released') THEN t.stage
                                       WHEN t.stage = ${RELEASE} THEN 'to_release'
                                       WHEN t.stage = 'approve' AND r.approval_mode = 'two_step'
                                         THEN 'checked'
                                       ELSE 'entered' END,
                                     'amending', ${AMENDING},
                                     'sentBack', CASE WHEN b.id IS NOT NULL THEN jsonb_build_object(
                                       'by', w.full_name, 'at', b.returned_at,
                                       'comment', b.comment) END) ORDER BY t.sort_order)
                                     FROM app.order_tests t
                                     LEFT JOIN ${NEWEST} r ON t.stage IN ('approve', 'returned')
                                     LEFT JOIN app.result_returns b ON b.tenant_id = r.tenant_id
                                       AND b.result_version_id = r.id
                                     LEFT JOIN people w ON w.user_id = b.returned_by
                                    WHERE t.tenant_id = o.tenant_id AND t.order_id = o.id))
                       ORDER BY o.sort_order)
                  FROM app.orders o
                 WHERE o.tenant_id = v.tenant_id AND o.visit_id = v.id
                   AND o.cancelled_at IS NULL) AS orders
          FROM app.visits v
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
         WHERE ${filter}
         ORDER BY v.opened_at, v.id
         LIMIT ${most + 1}`,
  );
  return {
    today: head?.['today'] as string,
    pending: head?.['pending'] as number,
    oldest: head?.['oldest'] ? time(head['oldest']) : null,
    returned: head?.['returned'] as number,
    completedToday: head?.['done'] as number,
    visits: found.map((r) => ({
      ...visitOf(r),
      orders: r['orders'] as Worklist['visits'][number]['orders'],
    })),
  };
}

const VERSION = sql`r.version_no, r.result_value, r.flag, r.range_used, r.note, r.amendment_reason,
  r.entered_at,
  by.full_name AS entered_by_name,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('step', s.step, 'by', s.who, 'at', s.at,
                                                'doctor', s.doctor,
                                                'comment', s.comment) ORDER BY s.at, s.step DESC), '[]')
     FROM (SELECT a.step, a.approver_name AS who, a.approved_at AS at, NULL AS comment,
                  a.doctor_name AS doctor
             FROM app.result_approvals a
            WHERE a.tenant_id = r.tenant_id AND a.result_version_id = r.id
           UNION ALL
           SELECT 'return', p2.full_name, b.returned_at, b.comment, NULL
             FROM app.result_returns b
             LEFT JOIN identity.lab_member_profiles() p2 ON p2.user_id = b.returned_by
            WHERE b.tenant_id = r.tenant_id AND b.result_version_id = r.id
           UNION ALL
           SELECT 'withdraw', p3.full_name, w.withdrawn_at, NULL, NULL
             FROM app.result_withdrawals w
             LEFT JOIN identity.lab_member_profiles() p3 ON p3.user_id = w.withdrawn_by
            WHERE w.tenant_id = r.tenant_id AND w.result_version_id = r.id) s) AS steps`;
const versionOf = (r: Row): ResultVersion => ({
  version: r['version_no'] as number,
  value: r['result_value'] as string,
  flag: r['flag'] as string | null,
  range: r['range_used'] as Range | null,
  note: r['note'] as string | null,
  reason: r['amendment_reason'] as string | null,
  enteredBy: r['entered_by_name'] as string | null,
  enteredAt: time(r['entered_at']),
  steps: (r['steps'] as (Omit<ResultVersion['steps'][number], 'at'> & { at: string })[]).map(
    (step) => ({ ...step, at: time(step.at) }),
  ),
});
/** The tests of a visit, or of one order test only. */
async function tests(tx: TenantDb, which: SQL): Promise<(BenchTest & BenchVisit)[]> {
  const found = await rows(
    tx,
    sql`SELECT ${VISIT}, t.id, t.snapshot, t.specimen, t.stage, o.name AS order_name, o.is_package,
               ${VERSION}, before.*, ${AMENDING} AS amending,
               app.amendable_until(t.id) AS amend_until,
               app.amendable_until(t.id) >= now() AS amend_open
          FROM app.order_tests t
          JOIN app.orders o ON o.tenant_id = t.tenant_id AND o.id = t.order_id
          JOIN app.visits v ON v.tenant_id = o.tenant_id AND v.id = o.visit_id
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
          LEFT JOIN ${NEWEST} r ON true
          LEFT JOIN identity.lab_member_profiles() by ON by.user_id = r.entered_by
          LEFT JOIN LATERAL (
            SELECT r2.result_value AS old_value, r2.flag AS old_flag,
                   t2.snapshot->>'unit' AS old_unit,
                   to_char(v2.collected_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS old_day
              FROM app.visits v2
              JOIN app.orders o2 ON o2.tenant_id = v2.tenant_id AND o2.visit_id = v2.id
              JOIN app.order_tests t2 ON t2.tenant_id = o2.tenant_id AND t2.order_id = o2.id
              JOIN app.result_versions r2
                ON r2.tenant_id = t2.tenant_id AND r2.order_test_id = t2.id
             WHERE v2.tenant_id = v.tenant_id AND v2.patient_id = v.patient_id
               AND v2.id <> v.id AND v2.collected_at < v.collected_at
               AND t2.catalog_item_id = t.catalog_item_id
               AND (t2.stage <> 'returned' OR ${wentOut(sql`r2`)})
             -- The one that went out counts, not an amendment after it.
             ORDER BY v2.collected_at DESC, ${wentOut(sql`r2`)} DESC, r2.version_no DESC LIMIT 1) before ON true
         WHERE o.cancelled_at IS NULL AND ${which}
         ORDER BY o.sort_order, t.sort_order`,
  );
  // What went out, where an amendment would replace it.
  const amending = found.filter((r) => r['amending'] === true).map((r) => sql`${r['id']}::uuid`);
  const out = new Map(
    amending.length === 0
      ? []
      : (
          await rows(
            tx,
            sql`SELECT DISTINCT ON (r.order_test_id) r.order_test_id, ${VERSION}
                  FROM app.result_versions r
                  LEFT JOIN identity.lab_member_profiles() by ON by.user_id = r.entered_by
                 WHERE r.order_test_id IN (${sql.join(amending, sql`, `)}) AND ${wentOut(sql`r`)}
                 ORDER BY r.order_test_id, r.version_no DESC`,
          )
        ).map((r) => [r['order_test_id'], versionOf(r)] as const),
  );
  return found.map((r) => {
    const test = r['snapshot'] as {
      code: string;
      name: string;
      kind: BenchTest['kind'];
      unit: string | null;
      ranges: Range[];
    };
    return {
      ...visitOf(r),
      id: r['id'] as string,
      package: r['is_package'] === true ? (r['order_name'] as string) : null,
      code: test.code,
      name: test.name,
      kind: test.kind,
      unit: test.unit,
      specimen: r['specimen'] as string,
      ranges: test.ranges,
      stage: r['stage'] as BenchTest['stage'],
      result: r['version_no'] === null ? null : versionOf(r),
      amends: out.get(r['id']) ?? null,
      amendable:
        r['amend_until'] === null
          ? null
          : { until: time(r['amend_until']), open: r['amend_open'] === true },
      previous:
        r['old_value'] === null
          ? null
          : {
              value: r['old_value'] as string,
              unit: r['old_unit'] as string | null,
              flag: r['old_flag'] as string | null,
              collectedOn: r['old_day'] as string,
            },
    };
  });
}

/** Empty: no such visit, or all of it is cancelled. */
export const visitTests = (tx: TenantDb, visitId: string) => tests(tx, sql`v.id = ${visitId}`);
/** null: no such test, or its order is cancelled. */
export const benchTest = async (tx: TenantDb, id: string) =>
  (await tests(tx, sql`t.id = ${id}`))[0] ?? null;

/** Newest first. Also of a cancelled order, which then has none. */
export async function versions(tx: TenantDb, orderTestId: string): Promise<ResultVersion[] | null> {
  const known = await rows(tx, sql`SELECT 1 FROM app.order_tests WHERE id = ${orderTestId}`);
  if (known.length === 0) return null;
  const found = await rows(
    tx,
    sql`SELECT ${VERSION} FROM app.result_versions r
          LEFT JOIN identity.lab_member_profiles() by ON by.user_id = r.entered_by
         WHERE r.order_test_id = ${orderTestId} ORDER BY r.version_no DESC`,
  );
  return found.map(versionOf);
}

export interface NewResult {
  readonly kind: BenchTest['kind'];
  readonly value: string;
  readonly flag: string | null;
  readonly range: Range | null;
  readonly note: string | null;
}

/**
 * conflict: someone else saved in the meantime. cancelled: the order. released: only an
 * amendment can correct it (REQ-LAB-10). The other three are for amendments. closed: the
 * time for it is over (REQ-LAB-11). unchanged: it says what the released one says.
 */
export type NotSaved =
  'conflict' | 'cancelled' | 'released' | 'not_released' | 'closed' | 'unchanged';
const RULES: Readonly<Record<string, NotSaved>> = {
  result_versions_order_live: 'cancelled',
  result_versions_released: 'released',
  result_versions_not_released: 'not_released',
  result_versions_window: 'closed',
};

/** One change at a time for each test, so what is read next and the row after it agree. */
const holdResult = (tx: TenantDb, orderTestId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('result ' || ${orderTestId}, 0))`);

/**
 * Saves the next version after `seen` and gives its number. The same again saves
 * nothing: a save that is repeated after its answer was lost, or Enter on a result
 * nobody changed. After it was sent back the same value is a new version: they looked
 * again (REQ-LAB-15). reason: null for the bench, and never null for an amendment.
 */
export async function saveResult(
  tx: TenantDb,
  orderTestId: string,
  seen: number,
  next: NewResult,
  reason: string | null = null,
): Promise<number | NotSaved> {
  await holdResult(tx, orderTestId);
  const says = (r: SQL) =>
    sql`(${r}.result_value = ${next.value} AND ${r}.note IS NOT DISTINCT FROM ${next.note}::text)`;
  const [now] = await rows(
    tx,
    // r: the result now. A withdrawn amendment after it has a number, and nothing more.
    sql`SELECT r.version_no, r.entered_by = app.current_user_id() AS mine,
               ${says(sql`r`)} AND r.amendment_reason IS NOT DISTINCT FROM ${reason}::text AS same,
               t.stage, (SELECT max(n.version_no) FROM app.result_versions n
                          WHERE n.order_test_id = t.id) AS last_no,
               (SELECT ${says(sql`g`)} FROM app.result_versions g
                 WHERE g.order_test_id = t.id AND ${wentOut(sql`g`)}
                 ORDER BY g.version_no DESC LIMIT 1) AS says_released
          FROM app.order_tests t JOIN ${NEWEST} r ON true WHERE t.id = ${orderTestId}`,
  );
  const latest = (now?.['version_no'] ?? 0) as number;
  const last = (now?.['last_no'] ?? 0) as number;
  const same = now?.['same'] === true;
  // Withdrawn ones make a gap between what an amender saw and the number they got.
  const follows = reason === null ? latest === seen + 1 : latest > seen;
  if (
    same &&
    ((latest === seen && now['stage'] !== 'returned') || (follows && now['mine'] === true))
  ) {
    return latest;
  }
  if (latest !== seen) return 'conflict';
  if (reason !== null && now?.['says_released'] === true) return 'unchanged';
  try {
    await tx.execute(
      sql`INSERT INTO app.result_versions (tenant_id, order_test_id, version_no, kind,
            result_value, numeric_value, flag, range_used, note, amendment_reason, entered_by)
          VALUES (app.current_tenant_id(), ${orderTestId}, ${last + 1}, ${next.kind},
            ${next.value}, ${next.kind === 'number' ? next.value : null}::numeric, ${next.flag},
            ${next.range ? JSON.stringify(next.range) : null}::jsonb, ${next.note}, ${reason},
            app.current_user_id())`,
    );
  } catch (error) {
    const rule = brokenConstraint(error);
    const why = rule === null ? undefined : RULES[rule];
    if (why) return why;
    throw error;
  }
  return last + 1;
}

/**
 * Takes back an amendment that waits or was sent back. Every version since the released
 * one goes with it. conflict: someone saved another. step: none waits any more.
 */
export async function withdrawAmendment(
  tx: TenantDb,
  orderTestId: string,
  seen: number,
): Promise<'unknown' | 'conflict' | 'step' | null> {
  await holdResult(tx, orderTestId);
  const [now] = await rows(
    tx,
    sql`SELECT r.id, r.version_no, ${AMENDING} AS amending
          FROM ${LIVE} LEFT JOIN ${NEWEST} r ON true WHERE t.id = ${orderTestId}`,
  );
  if (!now) return 'unknown';
  if (now['amending'] !== true) return 'step';
  if (now['version_no'] !== seen) return 'conflict';
  try {
    await tx.execute(
      sql`INSERT INTO app.result_withdrawals (tenant_id, result_version_id, withdrawn_by)
          VALUES (app.current_tenant_id(), ${now['id']}, app.current_user_id())`,
    );
    return null;
  } catch (error) {
    // Approved a moment ago.
    if (brokenConstraint(error) === 'result_withdrawals_step') return 'step';
    throw error;
  }
}

/** Of a test that exists. */
export async function stageOf(tx: TenantDb, orderTestId: string): Promise<BenchTest['stage']> {
  const [t] = await rows(tx, sql`SELECT stage FROM app.order_tests WHERE id = ${orderTestId}`);
  return t?.['stage'] as BenchTest['stage'];
}

/** That the bench was opened, and how many visits it showed. past: as for bookings. */
export const recordWorklist = (tx: TenantDb, labId: string, shown: number, past: boolean) =>
  recordRead(tx, {
    action: past ? 'read.list_past_worklist' : 'read.list_worklist',
    entityType: 'lab',
    entityId: labId,
    counts: { shown },
  });
