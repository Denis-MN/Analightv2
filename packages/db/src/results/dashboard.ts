// Counts for the first page of a lab (P1-15b). REQ-DSH-01, REQ-DSH-03, W-01. Never a person
// or a value.
import { sql, type SQL } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';
import { waitingFor, type May } from './approvals.js';
import { LIVE, RELEASE, rows, start, TODAY, ZONE } from './parts.js';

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
