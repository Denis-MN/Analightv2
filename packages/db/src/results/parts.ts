// What the bench and the approval queue share. Not part of the package's API.
import { sql, type SQL } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export type Row = Record<string, unknown>;
export const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;

/** The lab's time zone. One value for the whole query. */
export const ZONE = sql`(SELECT t.timezone FROM app.tenants t)`;
export const time = (value: unknown): Date => new Date(value as string | Date);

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

/** Who a row is about, and no more. */
export interface Named {
  readonly id: string;
  readonly patientNumber: string;
  readonly fullName: string;
}
export const NAMED = sql`jsonb_build_object(
  'id', p.id, 'patientNumber', p.patient_number, 'fullName', p.full_name)`;

export const VISIT = sql`v.id AS visit_id, v.visit_number, v.requested_by,
  to_char(v.opened_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS opened_day,
  to_char(v.opened_at AT TIME ZONE ${ZONE}, 'HH24:MI') AS opened_time,
  to_char(v.collected_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS collected_day,
  to_char(v.collected_at AT TIME ZONE ${ZONE}, 'HH24:MI') AS collected_time,
  p.id AS patient_id, p.patient_number, p.full_name, p.sex, p.birth_estimated,
  (extract(year FROM age((v.collected_at AT TIME ZONE ${ZONE})::date, p.birth_date)) * 12
    + extract(month FROM age((v.collected_at AT TIME ZONE ${ZONE})::date, p.birth_date)))::int
    AS age_months`;
export const visitOf = (r: Row): BenchVisit => ({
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
export const LIVE = sql`app.order_tests t JOIN app.orders o
  ON o.tenant_id = t.tenant_id AND o.id = t.order_id AND o.cancelled_at IS NULL`;
/** When a day starts in the lab. */
export const start = (day: SQL): SQL => sql`((${day})::timestamp AT TIME ZONE ${ZONE})`;
export const TODAY = sql`(now() AT TIME ZONE ${ZONE})::date`;

/** The stage and the step. A value, so no query here looks like transaction control. */
export const RELEASE = 'release';

/** A version went out: approved, or released without a separate approval. */
export const wentOut = (version: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM app.result_approvals gone
   WHERE gone.tenant_id = ${version}.tenant_id AND gone.result_version_id = ${version}.id
     AND gone.step IN ('approve', ${RELEASE}))`;

/**
 * Joined to a test t: its result now, as r. In a released test that is the version that
 * went out, not an amendment that was withdrawn after it.
 */
export const NEWEST = sql`LATERAL (
  SELECT * FROM app.result_versions x
   WHERE x.tenant_id = t.tenant_id AND x.order_test_id = t.id
     AND (t.stage <> 'released' OR ${wentOut(sql`x`)})
   ORDER BY x.version_no DESC LIMIT 1)`;

/** Work is under way on a test t that was released before: an amendment (REQ-LAB-10). */
export const AMENDING = sql`(t.stage NOT IN ('pending', 'released')
  AND app.last_release(t.id) IS NOT NULL)`;
