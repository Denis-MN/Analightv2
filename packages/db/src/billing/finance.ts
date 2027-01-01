// Money collected and owed (P1-15a). REQ-DSH-02, REQ-PRV-07, W-13. Sums, numbers and a
// patient's ID: no name of a patient, no test and no result. The database works out every sum.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';
import { NOT_BILLED } from './provider-invoices.js';

type Method = 'mpesa' | 'cash' | 'bank' | 'card';
export interface FinanceOverview {
  readonly today: string;
  readonly collected: {
    readonly today: string;
    readonly paymentsToday: number;
    readonly week: string;
    readonly weekChange: number | null;
  };
  readonly patients: { readonly owed: string; readonly invoices: number };
  readonly providers: { readonly owed: string; readonly overdueInvoices: number };
  readonly notBilled: {
    readonly total: string;
    readonly visits: number;
    readonly providers: number;
  };
  readonly days: readonly { readonly date: string; readonly collected: string }[];
  readonly periods: readonly {
    readonly days: number;
    readonly collected: string;
    readonly methods: Readonly<Record<Method, string>>;
  }[];
  readonly overdue: {
    readonly invoices: number;
    readonly longest: readonly {
      readonly kind: 'patient' | 'provider';
      readonly id: string;
      readonly invoiceNumber: string;
      readonly owedBy: string;
      readonly providerId: string | null;
      readonly balance: string;
      readonly daysOverdue: number;
    }[];
  };
}

/** As of the lab's day today. Periods are in days, the longest one last. */
export async function financeOverview(
  tx: TenantDb,
  periods: readonly number[],
  overdueShown: number,
): Promise<FinanceOverview> {
  const longest = Math.max(...periods);
  const { rows } = await tx.execute<{ answer: FinanceOverview }>(
    sql`WITH day AS MATERIALIZED (
        SELECT d.today, date_trunc('week', d.today::timestamp)::date AS monday
          FROM (SELECT app.lab_today(app.current_tenant_id()) AS today) d),
      paid AS MATERIALIZED (
        SELECT y.paid_on, y.amount, CASE y.method WHEN 'cheque' THEN 'bank' ELSE y.method END AS method
          FROM app.payments y, day
         WHERE y.voided_at IS NULL
           AND y.paid_on BETWEEN day.today - ${Math.max(longest, 14)}::int AND day.today),
      came AS (
        SELECT coalesce(sum(amount) FILTER (WHERE paid_on = today), 0) AS today,
               count(*) FILTER (WHERE paid_on = today)::int AS payments,
               coalesce(sum(amount) FILTER (WHERE paid_on >= monday), 0) AS week,
               coalesce(sum(amount) FILTER (WHERE paid_on BETWEEN monday - 7 AND today - 7), 0) AS before
          FROM day LEFT JOIN paid ON true),
      -- Overdue is the same as in the list: past its day, and something is still owed.
      owed AS MATERIALIZED (
        SELECT 'patient' AS kind, n.id, n.invoice_number, n.visit_id, NULL::uuid AS provider_id,
               n.total - n.amount_paid AS balance, day.today - n.due_date AS late
          FROM app.invoices n, day
         WHERE n.payment_mode = 'cash' AND n.cancelled_at IS NULL AND n.amount_paid < n.total
        UNION ALL
        SELECT 'provider', b.id, b.invoice_number, NULL, b.provider_id,
               b.total - b.amount_paid, day.today - b.due_date
          FROM app.provider_invoices b, day
         WHERE b.cancelled_at IS NULL AND b.amount_paid < b.total),
      waiting AS (
        SELECT coalesce(sum(n.total), 0) AS total, count(*)::int AS visits,
               count(DISTINCT n.bill_to_provider_id)::int AS providers
          FROM app.invoices n WHERE ${NOT_BILLED}),
      longest AS (
        SELECT o.* FROM owed o WHERE o.late > 0
         ORDER BY o.late DESC, o.balance DESC, o.id LIMIT ${overdueShown})
      SELECT jsonb_build_object(
        'today', day.today,
        'collected', jsonb_build_object(
          'today', came.today::numeric(18, 2)::text, 'paymentsToday', came.payments,
          'week', came.week::numeric(18, 2)::text,
          'weekChange', round((came.week - came.before) * 100 / nullif(came.before, 0))),
        'patients', (SELECT jsonb_build_object(
            'owed', coalesce(sum(balance), 0)::numeric(18, 2)::text, 'invoices', count(*))
          FROM owed WHERE kind = 'patient'),
        'providers', (SELECT jsonb_build_object(
            'owed', coalesce(sum(balance), 0)::numeric(18, 2)::text,
            'overdueInvoices', count(*) FILTER (WHERE late > 0))
          FROM owed WHERE kind = 'provider'),
        'notBilled', jsonb_build_object('total', waiting.total::numeric(18, 2)::text,
          'visits', waiting.visits, 'providers', waiting.providers),
        'days', (SELECT jsonb_agg(jsonb_build_object('date', f.date,
              'collected', f.total::numeric(18, 2)::text) ORDER BY f.date)
          FROM (SELECT day.today - ago AS date,
                       coalesce((SELECT sum(amount) FROM paid WHERE paid_on = day.today - ago), 0) AS total
                  FROM generate_series(0, ${longest - 1}::int) ago) f),
        'periods', (SELECT jsonb_agg(f.period ORDER BY f.days) FROM (
          SELECT p.days::int AS days, jsonb_build_object('days', p.days::int,
              'collected', coalesce(sum(y.amount), 0)::numeric(18, 2)::text,
              'methods', jsonb_build_object(
                'mpesa', coalesce(sum(y.amount) FILTER (WHERE y.method = 'mpesa'), 0)::numeric(18, 2)::text,
                'cash', coalesce(sum(y.amount) FILTER (WHERE y.method = 'cash'), 0)::numeric(18, 2)::text,
                'bank', coalesce(sum(y.amount) FILTER (WHERE y.method = 'bank'), 0)::numeric(18, 2)::text,
                'card', coalesce(sum(y.amount) FILTER (WHERE y.method = 'card'), 0)::numeric(18, 2)::text)) AS period
            FROM jsonb_array_elements_text(${JSON.stringify(periods)}::jsonb) p (days)
            LEFT JOIN paid y ON y.paid_on > day.today - p.days::int
           GROUP BY p.days) f),
        'overdue', jsonb_build_object(
          'invoices', (SELECT count(*) FROM owed WHERE late > 0),
          'longest', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'kind', l.kind, 'id', l.id, 'invoiceNumber', l.invoice_number,
                'owedBy', coalesce(r.name, p.patient_number), 'providerId', l.provider_id,
                'balance', l.balance::numeric(18, 2)::text, 'daysOverdue', l.late)
                ORDER BY l.late DESC, l.balance DESC, l.id), '[]'::jsonb)
            FROM longest l
            LEFT JOIN app.providers r ON r.id = l.provider_id
            LEFT JOIN app.visits v ON v.id = l.visit_id
            LEFT JOIN app.patients p ON p.id = v.patient_id))) AS answer
        FROM day, came, waiting`,
  );
  const [r] = rows;
  if (!r) throw new Error('sums always have a row');
  return r.answer;
}
