// What took money off the books on a day (D-125, SEC-C-82, D-128). REQ-FIN-06, REQ-FIN-07.
// Takes the TenantDb of a withTenant() or withLabJob() transaction. Never a patient, a test
// or a reason. The database adds the money up.
import { sql, type SQL } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

export const MONEY_KINDS = [
  'voided_payment',
  'written_off',
  'cancelled_order',
  'moved_to_credit',
  'large_discount',
  'changed_split',
] as const;
/** On the card, not in the email (D-128, security on #78). */
const CARD_ONLY = sql`('large_discount', 'moved_to_credit', 'changed_split')`;
export type MoneyKind = (typeof MONEY_KINDS)[number];

export interface MoneyCheck {
  readonly day: string;
  readonly today: string;
  readonly count: number;
  readonly total: string;
  readonly kinds: readonly {
    readonly kind: MoneyKind;
    readonly count: number;
    readonly total: string;
    /** Who did them, by name. */
    readonly by: readonly string[];
  }[];
}

/** What the orders still on an invoice cost in the catalogue, at a moment. */
const listSum = (at: SQL): SQL => sql`(
  SELECT coalesce(sum(l.list_price), 0) FROM app.invoice_lines l
    JOIN app.orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
   WHERE l.tenant_id = n.tenant_id AND l.invoice_id = n.id
     AND (o.cancelled_at IS NULL OR o.cancelled_at > ${at}))`;

/**
 * One row for each thing done, on the lab's days from and to, both included.
 * Cancelling the last order cancels its invoice in the same moment: that is a cancelled
 * order, not a write off too. A price or discount that leaves nothing to pay is a write
 * off, as it is for the fresh code. One that takes off half or more of what the catalogue
 * asks is a large discount, and counts for what came off. An order taken off an invoice that was already
 * written off adds no money again.
 */
const events = (from: SQL, to: SQL): SQL => sql`
  days AS (
    SELECT t.timezone AS zone,
           (${from})::timestamp AT TIME ZONE t.timezone AS starts,
           ((${to}) + 1)::timestamp AT TIME ZONE t.timezone AS ends
      FROM app.tenants t WHERE t.id = app.current_tenant_id()),
  events AS (
    SELECT 'voided_payment' AS kind, p.voided_at AS at, p.amount, p.voided_by AS who
      FROM days d JOIN app.payments p ON p.voided_at >= d.starts AND p.voided_at < d.ends
    UNION ALL
    SELECT 'written_off', n.cancelled_at,
           CASE WHEN n.total > 0 THEN n.total ELSE ${listSum(sql`n.cancelled_at`)} END,
           n.cancelled_by
      FROM days d JOIN app.invoices n ON n.cancelled_at >= d.starts AND n.cancelled_at < d.ends
     WHERE NOT EXISTS (
       SELECT 1 FROM app.orders o
        WHERE o.tenant_id = n.tenant_id AND o.visit_id = n.visit_id
          AND o.cancelled_at = n.cancelled_at)
    UNION ALL
    SELECT CASE WHEN n.total = 0 THEN 'written_off' ELSE 'large_discount' END, a.made_at,
           s.amount - n.total, a.made_by
      FROM days d
      JOIN app.invoice_adjustments a ON a.made_at >= d.starts AND a.made_at < d.ends
      JOIN app.invoices n ON n.tenant_id = a.tenant_id AND n.id = a.invoice_id
     CROSS JOIN LATERAL (SELECT ${listSum(sql`'infinity'`)} AS amount) s
     WHERE n.cancelled_at IS NULL AND s.amount > 0 AND n.total <= s.amount / 2
       AND NOT EXISTS (
         SELECT 1 FROM app.invoice_adjustments later
          WHERE later.tenant_id = a.tenant_id AND later.invoice_id = a.invoice_id
            AND later.number > a.number)
    UNION ALL
    SELECT 'cancelled_order', o.cancelled_at,
           CASE WHEN n.cancelled_at < o.cancelled_at THEN 0 ELSE l.price END, o.cancelled_by
      FROM days d
      JOIN app.orders o ON o.cancelled_at >= d.starts AND o.cancelled_at < d.ends
      JOIN app.invoice_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
      JOIN app.invoices n ON n.tenant_id = l.tenant_id AND n.id = l.invoice_id
    UNION ALL
    SELECT 'moved_to_credit', c.made_at, n.total, c.made_by
      FROM days d
      JOIN app.visit_payer_changes c ON c.made_at >= d.starts AND c.made_at < d.ends
      JOIN app.invoices n ON n.tenant_id = c.tenant_id AND n.visit_id = c.visit_id
     WHERE c.payment_mode = 'credit' AND c.from_provider_id IS NULL
    UNION ALL
    -- A provider's payment shared out again, once for each time (SEC-B-38, security/60).
    SELECT 'changed_split', s.made_at, sum(s.amount), s.made_by
      FROM days d
      JOIN app.payment_splits s ON s.made_at >= d.starts AND s.made_at < d.ends
     WHERE s.round > 1
     GROUP BY s.payment_id, s.round, s.made_at, s.made_by)`;

const TODAY = sql`app.lab_today(app.current_tenant_id())`;

/** day: null is today in the lab. Every kind is there, also with none. */
export async function moneyCheck(tx: TenantDb, day: string | null): Promise<MoneyCheck> {
  const on = day === null ? TODAY : sql`${day}::date`;
  const { rows } = await tx.execute<{
    day: string;
    today: string;
    kind: MoneyKind | null;
    count: number;
    total: string;
    by: string[];
  }>(
    sql`WITH ${events(on, on)}
        SELECT (${on})::text AS day, ${TODAY}::text AS today, e.kind, count(*)::int AS count,
               coalesce(sum(e.amount), 0)::numeric(14, 2)::text AS total,
               coalesce(array_agg(DISTINCT p.full_name ORDER BY p.full_name)
                          FILTER (WHERE p.full_name IS NOT NULL), '{}') AS by
          FROM events e
          LEFT JOIN identity.lab_member_profiles() p ON p.user_id = e.who
         GROUP BY GROUPING SETS ((e.kind), ())`,
  );
  const all = rows.find((r) => r.kind === null);
  if (!all) throw new Error('the daily money check returned nothing');
  return {
    day: all.day,
    today: all.today,
    count: all.count,
    total: all.total,
    kinds: MONEY_KINDS.map((kind) => {
      const r = rows.find((x) => x.kind === kind);
      return { kind, count: r?.count ?? 0, total: r?.total ?? '0.00', by: r?.by ?? [] };
    }),
  };
}

/** How far back a day is still told, after the worker was down. */
const DAYS_BACK = 7;

/** Worker only. Days that are over, had something for the email, and were not told. */
export async function moneyDaysToTell(tx: TenantDb): Promise<string[]> {
  const { rows } = await tx.execute<{ day: string }>(
    sql`WITH ${events(sql`${TODAY} - ${DAYS_BACK}::int`, sql`${TODAY} - 1`)}
        SELECT DISTINCT (e.at AT TIME ZONE d.zone)::date::text AS day
          FROM events e CROSS JOIN days d
         WHERE e.kind NOT IN ${CARD_ONLY}
           AND NOT EXISTS (SELECT 1 FROM app.daily_money_emails m
                            WHERE m.day = (e.at AT TIME ZONE d.zone)::date)
         ORDER BY day`,
  );
  return rows.map((r) => r.day);
}

/** Worker only. false: another worker told it. Do it in the transaction that asks for the emails. */
export async function tellMoneyDay(tx: TenantDb, day: string): Promise<boolean> {
  const { rows } = await tx.execute(
    sql`INSERT INTO app.daily_money_emails (tenant_id, day)
        VALUES (app.current_tenant_id(), ${day}::date)
        ON CONFLICT ON CONSTRAINT daily_money_emails_once DO NOTHING RETURNING id`,
  );
  return rows.length > 0;
}
