// Results and the bench (P1-09a, migration 0031). REQ-LAB-01 to 06. Every function
// takes the TenantDb of a withTenant() transaction: RLS picks the lab, and the
// context says who is asking.
import { sql, type SQL } from 'drizzle-orm';
import { recordRead } from '../audit/store.js';
import type { Range } from '../catalog/store.js';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

type Row = Record<string, unknown>;
const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;

/** The lab's time zone. One value for the whole query. */
const ZONE = sql`(SELECT t.timezone FROM app.tenants t)`;
const time = (value: unknown): Date => new Date(value as string | Date);

export interface BenchVisit {
  readonly visitId: string;
  readonly visitNumber: string;
  readonly patient: {
    readonly id: string;
    readonly patientNumber: string;
    readonly fullName: string;
    readonly sex: string;
    /** On the day the sample was taken. */
    readonly ageMonths: number;
    readonly ageEstimated: boolean;
  };
  readonly ordered: { readonly date: string; readonly time: string };
  readonly collected: { readonly date: string; readonly time: string };
  readonly requestedBy: string | null;
}
export interface Worklist {
  readonly today: string;
  readonly pending: number;
  readonly oldest: Date | null;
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
        readonly status: 'pending' | 'entered';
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
  readonly enteredBy: string | null;
  readonly enteredAt: Date;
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
  readonly result: ResultVersion | null;
  readonly previous: {
    readonly value: string;
    readonly unit: string | null;
    readonly flag: string | null;
    readonly collectedOn: string;
  } | null;
}

const VISIT = sql`v.id AS visit_id, v.visit_number, v.requested_by,
  to_char(v.opened_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS opened_day,
  to_char(v.opened_at AT TIME ZONE ${ZONE}, 'HH24:MI') AS opened_time,
  to_char(v.collected_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS collected_day,
  to_char(v.collected_at AT TIME ZONE ${ZONE}, 'HH24:MI') AS collected_time,
  p.id AS patient_id, p.patient_number, p.full_name, p.sex, p.birth_estimated,
  (extract(year FROM age((v.collected_at AT TIME ZONE ${ZONE})::date, p.birth_date)) * 12
    + extract(month FROM age((v.collected_at AT TIME ZONE ${ZONE})::date, p.birth_date)))::int
    AS age_months`;
const visitOf = (r: Row): BenchVisit => ({
  visitId: r['visit_id'] as string,
  visitNumber: r['visit_number'] as string,
  patient: {
    id: r['patient_id'] as string,
    patientNumber: r['patient_number'] as string,
    fullName: r['full_name'] as string,
    sex: r['sex'] as string,
    // Only an estimated date of birth can be after the sample.
    ageMonths: Math.max(0, r['age_months'] as number),
    ageEstimated: r['birth_estimated'] === true,
  },
  ordered: { date: r['opened_day'] as string, time: r['opened_time'] as string },
  collected: { date: r['collected_day'] as string, time: r['collected_time'] as string },
  requestedBy: r['requested_by'] as string | null,
});

/** The tests of orders that are not cancelled. */
const LIVE = sql`app.order_tests t JOIN app.orders o
  ON o.tenant_id = t.tenant_id AND o.id = t.order_id AND o.cancelled_at IS NULL`;
const WAITING = sql`(SELECT o.visit_id FROM ${LIVE} WHERE t.entered_at IS NULL)`;
/** Visits whose last result came from `from` up to `to`, the days in the lab. */
const finished = (from: SQL, to: SQL): SQL =>
  sql`(SELECT o.visit_id FROM ${LIVE}
        WHERE t.entered_at >= ${start(from)} AND t.entered_at < ${start(sql`${to} + 1`)}
       EXCEPT
       SELECT o.visit_id FROM ${LIVE}
        WHERE t.entered_at IS NULL OR t.entered_at >= ${start(sql`${to} + 1`)})`;
/** When a day starts in the lab. */
const start = (day: SQL): SQL => sql`((${day})::timestamp AT TIME ZONE ${ZONE})`;
const TODAY = sql`(now() AT TIME ZONE ${ZONE})::date`;

/** One more than `most` visits when there are more. Oldest first. */
export async function worklist(
  tx: TenantDb,
  which:
    | { readonly status: 'pending' }
    | { readonly status: 'completed' | 'all'; readonly from: string; readonly to: string },
  most: number,
): Promise<Worklist> {
  const [head] = await rows(
    tx,
    sql`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS today,
               (SELECT count(*)::int FROM ${finished(TODAY, TODAY)} f) AS done,
               w.pending, w.oldest
          FROM (SELECT count(*)::int AS pending, min(v.opened_at) AS oldest
                  FROM app.visits v WHERE v.id IN ${WAITING}) w`,
  );
  const day = (d: string) => sql`${d}::date`;
  const filter =
    which.status === 'pending'
      ? sql`v.id IN ${WAITING}`
      : which.status === 'completed'
        ? sql`v.id IN ${finished(day(which.from), day(which.to))}`
        : sql`v.opened_at >= ${start(day(which.from))}
              AND v.opened_at < ${start(sql`${day(which.to)} + 1`)}
              AND EXISTS (SELECT 1 FROM app.orders o
                           WHERE o.tenant_id = v.tenant_id AND o.visit_id = v.id
                             AND o.cancelled_at IS NULL)`;
  const found = await rows(
    tx,
    sql`SELECT ${VISIT},
               (SELECT jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name,
                         'isPackage', o.is_package,
                         'tests', (SELECT jsonb_agg(jsonb_build_object('id', t.id,
                                     'name', t.snapshot->>'name',
                                     'categoryId', t.snapshot->>'categoryId',
                                     'specimen', t.specimen,
                                     'status', CASE WHEN t.entered_at IS NULL
                                       THEN 'pending' ELSE 'entered' END) ORDER BY t.sort_order)
                                     FROM app.order_tests t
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
    completedToday: head?.['done'] as number,
    visits: found.map((r) => ({
      ...visitOf(r),
      orders: r['orders'] as Worklist['visits'][number]['orders'],
    })),
  };
}

const VERSION = sql`r.version_no, r.result_value, r.flag, r.range_used, r.note, r.entered_at,
  by.full_name AS entered_by_name`;
const versionOf = (r: Row): ResultVersion => ({
  version: r['version_no'] as number,
  value: r['result_value'] as string,
  flag: r['flag'] as string | null,
  range: r['range_used'] as Range | null,
  note: r['note'] as string | null,
  enteredBy: r['entered_by_name'] as string | null,
  enteredAt: time(r['entered_at']),
});
const NEWEST = sql`LATERAL (
  SELECT * FROM app.result_versions x
   WHERE x.tenant_id = t.tenant_id AND x.order_test_id = t.id
   ORDER BY x.version_no DESC LIMIT 1)`;

/** The tests of a visit, or of one order test only. */
async function tests(tx: TenantDb, which: SQL): Promise<(BenchTest & BenchVisit)[]> {
  const found = await rows(
    tx,
    sql`SELECT ${VISIT}, t.id, t.snapshot, t.specimen, o.name AS order_name, o.is_package,
               ${VERSION}, before.*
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
             ORDER BY v2.collected_at DESC, r2.version_no DESC LIMIT 1) before ON true
         WHERE o.cancelled_at IS NULL AND ${which}
         ORDER BY o.sort_order, t.sort_order`,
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
      result: r['version_no'] === null ? null : versionOf(r),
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
 * Saves the next version after `seen` and gives its number. The same again saves
 * nothing: a save that is repeated after its answer was lost, or Enter on a result
 * nobody changed. conflict: someone else saved in the meantime. cancelled: the order.
 */
export async function saveResult(
  tx: TenantDb,
  orderTestId: string,
  seen: number,
  next: NewResult,
): Promise<number | 'conflict' | 'cancelled'> {
  // One save at a time for each test, so the check below and the row agree.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('result ' || ${orderTestId}, 0))`,
  );
  const [now] = await rows(
    tx,
    sql`SELECT version_no, entered_by = app.current_user_id() AS mine,
               result_value = ${next.value} AND note IS NOT DISTINCT FROM ${next.note}::text AS same
          FROM app.result_versions WHERE order_test_id = ${orderTestId}
         ORDER BY version_no DESC LIMIT 1`,
  );
  const latest = (now?.['version_no'] ?? 0) as number;
  const same = now?.['same'] === true;
  if (same && (latest === seen || (latest === seen + 1 && now['mine'] === true))) return latest;
  if (latest !== seen) return 'conflict';
  try {
    await tx.execute(
      sql`INSERT INTO app.result_versions (tenant_id, order_test_id, version_no, kind,
            result_value, numeric_value, flag, range_used, note, entered_by)
          VALUES (app.current_tenant_id(), ${orderTestId}, ${latest + 1}, ${next.kind},
            ${next.value}, ${next.kind === 'number' ? next.value : null}::numeric, ${next.flag},
            ${next.range ? JSON.stringify(next.range) : null}::jsonb, ${next.note},
            app.current_user_id())`,
    );
  } catch (error) {
    if (brokenConstraint(error) === 'result_versions_order_live') return 'cancelled';
    throw error;
  }
  return latest + 1;
}

/** That the bench was opened, and how many visits it showed. past: as for bookings. */
export const recordWorklist = (tx: TenantDb, labId: string, shown: number, past: boolean) =>
  recordRead(tx, {
    action: past ? 'read.list_past_worklist' : 'read.list_worklist',
    entityType: 'lab',
    entityId: labId,
    counts: { shown },
  });
