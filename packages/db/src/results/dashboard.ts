// The first page of a lab (P1-15b, P1-15c). REQ-DSH-01, REQ-DSH-03, W-01. Counts, and short
// lists with names. Never a value.
import { sql, type SQL } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';
import { waitingFor, type May } from './approvals.js';
import { LIVE, NAMED, RELEASE, rows, start, time, TODAY, ZONE, type Named } from './parts.js';

export interface FrontDesk {
  readonly today: string;
  readonly hour: number;
  readonly started: boolean;
  readonly patients: { readonly today: number; readonly new: number } | null;
  readonly unpaid: { readonly owed: string; readonly invoices: number } | null;
  readonly bookings: number | null;
  readonly cash: string | null;
}
export type Part = 'patients' | 'unpaid' | 'bookings' | 'cash';

const PARTS: Readonly<Record<Part, SQL>> = {
  patients: sql`(SELECT jsonb_build_object('today', count(DISTINCT p.id),
      'new', count(DISTINCT p.id) FILTER (WHERE p.registered_at >= ${start(TODAY)}))
    FROM app.visits v JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
   WHERE v.opened_at >= ${start(TODAY)})`,
  unpaid: sql`(SELECT jsonb_build_object(
      'owed', coalesce(sum(n.total - n.amount_paid), 0)::numeric(18, 2)::text, 'invoices', count(*))
    FROM app.invoices n
   WHERE n.payment_mode = 'cash' AND n.cancelled_at IS NULL AND n.amount_paid < n.total)`,
  bookings: sql`(SELECT to_jsonb(count(*)) FROM app.bookings b
   WHERE b.status <> 'cancelled' AND b.scheduled_at >= ${start(TODAY)}
     AND b.scheduled_at < ${start(sql`${TODAY} + 1`)})`,
  cash: sql`(SELECT to_jsonb(coalesce(sum(y.amount), 0)::numeric(18, 2)::text) FROM app.payments y
   WHERE y.method = 'cash' AND y.voided_at IS NULL AND y.paid_on = ${TODAY})`,
};

/** Only the parts asked for are read. The others are null. */
export async function frontDesk(tx: TenantDb, parts: ReadonlySet<Part>): Promise<FrontDesk> {
  const part = (p: Part): SQL => (parts.has(p) ? PARTS[p] : sql`'null'::jsonb`);
  const [r] = await rows(
    tx,
    sql`SELECT jsonb_build_object(
          'today', to_char(${TODAY}, 'YYYY-MM-DD'),
          'hour', extract(hour FROM now() AT TIME ZONE ${ZONE})::int,
          'started', EXISTS (SELECT 1 FROM app.visits),
          'patients', ${part('patients')}, 'unpaid', ${part('unpaid')},
          'bookings', ${part('bookings')}, 'cash', ${part('cash')}) AS answer`,
  );
  return r?.['answer'] as FrontDesk;
}

export interface BenchOverview {
  readonly today: string;
  readonly tests: { readonly today: number; readonly waiting: number };
  readonly approval: { readonly visits: number; readonly abnormal: number } | null;
  readonly days: readonly { readonly date: string; readonly released: number }[];
}

export async function benchOverview(tx: TenantDb, days: number, may: May): Promise<BenchOverview> {
  const first = sql`${TODAY} - ${days - 1}::int`;
  const [r] = await rows(
    tx,
    sql`WITH gone AS (
          SELECT (a.approved_at AT TIME ZONE ${ZONE})::date AS day, count(*)::int AS released
            FROM app.result_approvals a
           WHERE a.step IN ('approve', ${RELEASE}) AND a.approved_at >= ${start(first)}
           GROUP BY 1)
        SELECT jsonb_build_object(
          'today', to_char(${TODAY}, 'YYYY-MM-DD'),
          'tests', jsonb_build_object(
            'today', (SELECT count(*) FROM ${LIVE}
                        JOIN app.visits v ON v.tenant_id = o.tenant_id AND v.id = o.visit_id
                       WHERE v.opened_at >= ${start(TODAY)}),
            'waiting', (SELECT count(*) FROM ${LIVE}
                         WHERE t.entered_at IS NULL OR t.stage IN ('returned', ${RELEASE}))),
          'days', (SELECT jsonb_agg(jsonb_build_object('date', to_char(f.day, 'YYYY-MM-DD'),
                      'released', coalesce(gone.released, 0)) ORDER BY f.day)
                     FROM (SELECT ${first} + n AS day FROM generate_series(0, ${days - 1}::int) n) f
                     LEFT JOIN gone ON gone.day = f.day)) AS answer`,
  );
  const answer = r?.['answer'] as Omit<BenchOverview, 'approval'>;
  return { ...answer, approval: may.approve ? await waitingFor(tx, may) : null };
}

export interface RecentReport {
  readonly visitId: string;
  readonly number: string;
  readonly issuedAt: Date;
  readonly patient: Named;
  readonly tests: readonly string[];
}
/** The newest version of each report, newest first. */
export async function recentReports(tx: TenantDb, most: number): Promise<readonly RecentReport[]> {
  const found = await rows(
    tx,
    sql`SELECT r.visit_id, r.report_number, x.issued_at, ${NAMED} AS patient,
               (SELECT jsonb_agg(t.e ->> 'name' ORDER BY t.place)
                  FROM jsonb_array_elements(x.snapshot -> 'tests') WITH ORDINALITY t(e, place)) AS tests
          FROM app.report_versions x
          JOIN app.reports r ON r.tenant_id = x.tenant_id AND r.id = x.report_id
          JOIN app.visits v ON v.tenant_id = r.tenant_id AND v.id = r.visit_id
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
         WHERE NOT EXISTS (SELECT 1 FROM app.report_versions newer
                            WHERE newer.tenant_id = x.tenant_id AND newer.report_id = x.report_id
                              AND newer.version_no > x.version_no)
         ORDER BY x.issued_at DESC, x.id LIMIT ${most}`,
  );
  return found.map((r) => ({
    visitId: r['visit_id'] as string,
    number: r['report_number'] as string,
    issuedAt: time(r['issued_at']),
    patient: r['patient'] as Named,
    tests: (r['tests'] ?? []) as string[],
  }));
}

/** Some of them, and how many there are in all. */
export interface Some<T> {
  readonly total: number;
  readonly data: readonly T[];
}
const some = <T>(found: readonly Record<string, unknown>[]): Some<T> => ({
  total: (found[0]?.['total'] ?? 0) as number,
  data: found.map((r) => r['answer'] as T),
});

export interface OwedToday {
  readonly patient: Named;
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly balance: string;
}
/** Visits opened today whose patient still owes. What a provider pays is not here. */
export const owedToday = async (tx: TenantDb, most: number): Promise<Some<OwedToday>> =>
  some(
    await rows(
      tx,
      sql`SELECT count(*) OVER ()::int AS total, jsonb_build_object('patient', ${NAMED},
                 'invoiceId', n.id, 'invoiceNumber', n.invoice_number,
                 'balance', (n.total - n.amount_paid)::numeric(14, 2)::text) AS answer
            FROM app.invoices n
            JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id
            JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
           WHERE v.opened_at >= ${start(TODAY)} AND n.payment_mode = 'cash'
             AND n.cancelled_at IS NULL AND n.amount_paid < n.total
           ORDER BY v.opened_at DESC, v.id LIMIT ${most}`,
    ),
  );

export interface ExpectedToday {
  readonly patient: Named;
  readonly id: string;
  readonly time: string;
  readonly tests: readonly string[];
}
/** Booked for today and not here yet, the late ones too. */
export const expectedToday = async (tx: TenantDb, most: number): Promise<Some<ExpectedToday>> =>
  some(
    await rows(
      tx,
      sql`SELECT count(*) OVER ()::int AS total, jsonb_build_object('patient', ${NAMED}, 'id', b.id,
                 'time', to_char(b.scheduled_at AT TIME ZONE ${ZONE}, 'HH24:MI'),
                 'tests', coalesce((
                   SELECT jsonb_agg(i.name ORDER BY i.code)
                     FROM app.booking_items bi
                     JOIN app.catalog_items i
                       ON i.tenant_id = bi.tenant_id AND i.id = bi.catalog_item_id
                    WHERE bi.tenant_id = b.tenant_id AND bi.booking_id = b.id
                      AND bi.ended_at IS NULL), '[]')) AS answer
            FROM app.bookings b
            JOIN app.patients p ON p.tenant_id = b.tenant_id AND p.id = b.patient_id
           WHERE b.status = 'scheduled' AND b.scheduled_at >= ${start(TODAY)}
             AND b.scheduled_at < ${start(sql`${TODAY} + 1`)}
           ORDER BY b.scheduled_at, b.booked_at, b.id LIMIT ${most}`,
    ),
  );
