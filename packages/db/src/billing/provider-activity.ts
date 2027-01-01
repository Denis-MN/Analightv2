// What providers owe, and what one of them did in a period (P1-13g). REQ-PRV-07, W-33, W-34.
// Every function takes the TenantDb of a withTenant() transaction. Counts and sums only:
// no patient, no test and no result (REQ-ACC-23). The database works out every sum.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';
import { NOT_BILLED } from './provider-invoices.js';

/** A visit billed to a provider. Its day is the day of its invoice, as in every list. */
const ON_CREDIT = sql`n.payment_mode = 'credit' AND n.bill_to_provider_id IS NOT NULL
  AND n.cancelled_at IS NULL`;
/** A provider invoice that something is still owed on. */
const OWED = sql`b.cancelled_at IS NULL AND b.amount_paid < b.total`;
/** What a provider paid, voided payments left out. */
const PAID = sql`app.payments y
  JOIN app.provider_invoices b ON b.tenant_id = y.tenant_id AND b.id = y.provider_invoice_id`;

export interface ProviderBalance {
  readonly providerId: string;
  readonly patientsThisMonth: number;
  readonly owed: string;
  readonly overdue: string;
}
export interface ProviderBalances {
  readonly owed: string;
  readonly overdue: string;
  readonly overdueProviders: number;
  readonly notBilled: string;
  readonly notBilledVisits: number;
  readonly collectedThisMonth: string;
  readonly providers: readonly ProviderBalance[];
}

/** As of the lab's day today. Providers with nothing to say are left out of the list. */
export async function providerBalances(tx: TenantDb): Promise<ProviderBalances> {
  const { rows } = await tx.execute<{ answer: ProviderBalances }>(
    sql`WITH day AS (SELECT app.lab_today(app.current_tenant_id()) AS today),
      owed AS (
        SELECT b.provider_id, sum(b.total - b.amount_paid) AS owed,
               coalesce(sum(b.total - b.amount_paid) FILTER (WHERE b.due_date < day.today), 0) AS overdue
          FROM app.provider_invoices b, day WHERE ${OWED} GROUP BY b.provider_id),
      seen AS (
        SELECT n.bill_to_provider_id AS provider_id, count(DISTINCT v.patient_id)::int AS patients
          FROM app.invoices n
          JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id, day
         WHERE ${ON_CREDIT} AND n.issue_date BETWEEN date_trunc('month', day.today)::date AND day.today
         GROUP BY n.bill_to_provider_id),
      waiting AS (
        SELECT coalesce(sum(n.total), 0) AS total, count(*)::int AS visits
          FROM app.invoices n WHERE ${NOT_BILLED}),
      paid AS (
        SELECT coalesce(sum(y.amount), 0) AS total FROM ${PAID}, day
         WHERE y.voided_at IS NULL
           AND y.paid_on BETWEEN date_trunc('month', day.today)::date AND day.today)
      SELECT jsonb_build_object(
        'owed', (SELECT coalesce(sum(owed), 0)::numeric(18, 2)::text FROM owed),
        'overdue', (SELECT coalesce(sum(overdue), 0)::numeric(18, 2)::text FROM owed),
        'overdueProviders', (SELECT count(*) FROM owed WHERE overdue > 0),
        'notBilled', waiting.total::numeric(18, 2)::text, 'notBilledVisits', waiting.visits,
        'collectedThisMonth', paid.total::numeric(18, 2)::text,
        'providers', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('providerId', provider_id,
                   'patientsThisMonth', coalesce(patients, 0),
                   'owed', coalesce(owed, 0)::numeric(18, 2)::text,
                   'overdue', coalesce(overdue, 0)::numeric(18, 2)::text)), '[]'::jsonb)
            FROM owed FULL JOIN seen USING (provider_id))) AS answer
        FROM waiting, paid`,
  );
  const [r] = rows;
  if (!r) throw new Error('sums always have a row');
  return r.answer;
}

export interface ProviderPatient {
  readonly id: string;
  readonly patientNumber: string;
  readonly fullName: string;
  readonly visits: number;
  readonly amount: string;
}
/** Whose visits it pays for in the period, most money first. most + 1 at most. */
export async function providerPatients(
  tx: TenantDb,
  providerId: string,
  { from, to }: { readonly from: string; readonly to: string },
  most: number,
): Promise<ProviderPatient[]> {
  const { rows } = await tx.execute<{ patient: ProviderPatient }>(
    sql`SELECT jsonb_build_object('id', p.id, 'patientNumber', p.patient_number,
                 'fullName', p.full_name, 'visits', count(*),
                 'amount', sum(n.total)::numeric(18, 2)::text) AS patient
          FROM app.invoices n
          JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
         WHERE ${ON_CREDIT} AND n.bill_to_provider_id = ${providerId}
           AND n.issue_date BETWEEN ${from}::date AND ${to}::date
         GROUP BY p.id, p.patient_number, p.full_name
         ORDER BY sum(n.total) DESC, p.patient_number LIMIT ${most + 1}`,
  );
  return rows.map((r) => r.patient);
}

export interface ProviderActivity {
  readonly today: string;
  readonly patients: number;
  readonly visits: number;
  readonly pending: string;
  readonly overdue: string;
  readonly collected: string;
  readonly notBilled: string;
  readonly notBilledVisits: number;
  readonly months: readonly { readonly month: string; readonly collected: string }[];
  /** As of today, whatever the period. */
  readonly aging: {
    readonly notDue: string;
    readonly late1To30: string;
    readonly late31To60: string;
    readonly late61To90: string;
    readonly lateOver90: string;
  };
}

/** from and to are days in the lab, both included. */
export async function providerActivity(
  tx: TenantDb,
  providerId: string,
  { from, to }: { readonly from: string; readonly to: string },
): Promise<ProviderActivity> {
  const { rows } = await tx.execute<{ answer: ProviderActivity }>(
    sql`WITH day AS (SELECT app.lab_today(app.current_tenant_id()) AS today),
      seen AS (
        SELECT count(DISTINCT v.patient_id)::int AS patients, count(*)::int AS visits
          FROM app.invoices n
          JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id
         WHERE ${ON_CREDIT} AND n.bill_to_provider_id = ${providerId}
           AND n.issue_date BETWEEN ${from}::date AND ${to}::date),
      waiting AS (
        SELECT coalesce(sum(n.total), 0) AS total, count(*)::int AS visits
          FROM app.invoices n
         WHERE ${NOT_BILLED} AND n.bill_to_provider_id = ${providerId}
           AND n.issue_date BETWEEN ${from}::date AND ${to}::date),
      owed AS (
        SELECT b.issue_date, b.total - b.amount_paid AS owed, day.today - b.due_date AS late
          FROM app.provider_invoices b, day WHERE ${OWED} AND b.provider_id = ${providerId}),
      pending AS (
        SELECT coalesce(sum(owed), 0) AS total,
               coalesce(sum(owed) FILTER (WHERE late > 0), 0) AS overdue
          FROM owed WHERE issue_date BETWEEN ${from}::date AND ${to}::date),
      aging AS (
        SELECT coalesce(sum(owed) FILTER (WHERE late <= 0), 0) AS a,
               coalesce(sum(owed) FILTER (WHERE late BETWEEN 1 AND 30), 0) AS b,
               coalesce(sum(owed) FILTER (WHERE late BETWEEN 31 AND 60), 0) AS c,
               coalesce(sum(owed) FILTER (WHERE late BETWEEN 61 AND 90), 0) AS d,
               coalesce(sum(owed) FILTER (WHERE late > 90), 0) AS e
          FROM owed),
      paid AS (
        SELECT date_trunc('month', y.paid_on)::date AS month, sum(y.amount) AS total
          FROM ${PAID}
         WHERE y.voided_at IS NULL AND b.provider_id = ${providerId}
           AND y.paid_on BETWEEN ${from}::date AND ${to}::date
         GROUP BY 1),
      months AS (
        SELECT m::date AS month, coalesce(paid.total, 0) AS total
          FROM generate_series(date_trunc('month', ${from}::date::timestamp),
                               ${to}::date::timestamp, '1 month') AS m
          LEFT JOIN paid ON paid.month = m::date)
      SELECT jsonb_build_object(
        'today', day.today, 'patients', seen.patients, 'visits', seen.visits,
        'pending', pending.total::numeric(18, 2)::text,
        'overdue', pending.overdue::numeric(18, 2)::text,
        'collected', (SELECT coalesce(sum(total), 0)::numeric(18, 2)::text FROM paid),
        'notBilled', waiting.total::numeric(18, 2)::text, 'notBilledVisits', waiting.visits,
        'months', (SELECT jsonb_agg(jsonb_build_object('month', to_char(month, 'YYYY-MM'),
                            'collected', total::numeric(18, 2)::text) ORDER BY month) FROM months),
        'aging', jsonb_build_object('notDue', a::numeric(18, 2)::text,
          'late1To30', b::numeric(18, 2)::text, 'late31To60', c::numeric(18, 2)::text,
          'late61To90', d::numeric(18, 2)::text, 'lateOver90', e::numeric(18, 2)::text)) AS answer
        FROM day, seen, waiting, pending, aging`,
  );
  const [r] = rows;
  if (!r) throw new Error('sums always have a row');
  return r.answer;
}
