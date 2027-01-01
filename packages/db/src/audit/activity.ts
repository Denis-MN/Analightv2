// The activity log of a lab (P1-15d, migration 0045). REQ-CMP-02, W-29, security/68.
// `changes` holds names, results and money. It decides which event a line is, and never
// leaves the database.
import { sql, type SQL } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';
import { recordRead } from './store.js';

type When = (e: SQL) => SQL;
interface Rule<E extends string> {
  readonly event: E;
  readonly action: 'insert' | 'update';
  readonly when?: When;
}
/** The column changed. */
const changed =
  (column: string): When =>
  (e) =>
    sql`${e}.changes ? ${column}`;
/** The column is this now. */
const became =
  (column: string, value: string): When =>
  (e) =>
    sql`${e}.changes -> ${column} ->> 1 = ${value}`;
/** The column has a value now, and had none. */
const filled =
  (column: string): When =>
  (e) =>
    sql`(${e}.changes -> ${column} ->> 1) IS NOT NULL AND (${e}.changes -> ${column} ->> 0) IS NULL`;
const emptied =
  (column: string): When =>
  (e) =>
    sql`(${e}.changes -> ${column} ->> 1) IS NULL AND (${e}.changes -> ${column} ->> 0) IS NOT NULL`;
const above =
  (column: string, n: number): When =>
  (e) =>
    sql`(${e}.changes -> ${column} ->> 1)::int > ${n}::int`;

const made = <E extends string>(event: E, when?: When): Rule<E> => ({
  event,
  action: 'insert',
  ...(when && { when }),
});
const then = <E extends string>(event: E, when?: When): Rule<E> => ({
  event,
  action: 'update',
  ...(when && { when }),
});
const saved = <E extends string>(event: E) => [made(event), then(event)];

/** By table. The first rule that fits. A change that fits none is left out. */
const TABLES = {
  patients: [
    made('patient.registered'),
    then('patient.deactivated', filled('deactivated_at')),
    then('patient.reactivated', emptied('deactivated_at')),
    then('patient.changed'),
  ],
  bookings: [
    made('booking.made'),
    then('booking.arrived', became('status', 'arrived')),
    then('booking.cancelled', became('status', 'cancelled')),
    then('booking.changed', (e) => sql`NOT ${e}.changes ? 'status'`),
  ],
  visits: [made('visit.opened')],
  visit_payer_changes: [made('visit.payer_changed')],
  visit_request_forms: [made('visit.form_added'), then('visit.form_erased', filled('erased_at'))],
  orders: [then('order.cancelled', filled('cancelled_at'))],
  result_versions: [made('result.amended', filled('amendment_reason')), made('result.entered')],
  result_withdrawals: [made('result.withdrawn')],
  result_returns: [made('result.returned')],
  result_approvals: [
    made('result.checked', became('step', 'check')),
    made('result.approved', became('step', 'approve')),
    made('result.released'),
  ],
  report_versions: [made('report.issued')],
  invoice_adjustments: [made('invoice.price_changed')],
  invoices: [
    then('invoice.cancelled', filled('cancelled_at')),
    then('invoice.sent', filled('sent_at')),
  ],
  payments: [made('payment.recorded'), then('payment.voided', filled('voided_at'))],
  payment_splits: [made('payment.split_changed', above('round', 1))],
  provider_invoices: [
    made('provider_invoice.made'),
    then('provider_invoice.cancelled', filled('cancelled_at')),
  ],
  provider_invoice_links: [made('provider_invoice.sent')],
  providers: [
    made('provider.added'),
    then('provider.deactivated', filled('deactivated_at')),
    then('provider.reactivated', emptied('deactivated_at')),
    then('provider.changed'),
  ],
  catalog_items: [
    made('test.added'),
    then('test.deactivated', filled('deactivated_at')),
    then('test.reactivated', emptied('deactivated_at')),
    then('test.changed'),
  ],
  catalog_prices: [made('test.price_changed', above('number', 1))],
  catalog_imports: [made('test.imported')],
  test_categories: saved('category.changed'),
  test_subcategories: saved('category.changed'),
  invitations: [made('member.invited'), then('member.invite_withdrawn', filled('revoked_at'))],
  memberships: [
    made('member.joined'),
    then('member.removed', became('status', 'removed')),
    then('member.suspended', became('status', 'suspended')),
    then('member.reactivated', became('status', 'active')),
    then('member.signed_out', changed('lab_signout_at')),
    // Not when only its version moved, as it does with the roles.
    then(
      'member.changed',
      (e) =>
        sql`${e}.changes ?| ARRAY['display_name', 'title', 'registration_number', 'signature_file_id']`,
    ),
  ],
  membership_roles: saved('member.roles_changed'),
  membership_permission_grants: saved('member.permission_changed'),
  designated_doctors: [
    made('doctor.asked'),
    then('doctor.ended', filled('ended_at')),
    then('doctor.opted_in', filled('opted_in_at')),
  ],
  tenants: [then('settings.profile')],
  lab_branding_settings: saved('settings.branding'),
  lab_numbering_settings: saved('settings.numbering'),
  lab_payment_settings: saved('settings.payments'),
  lab_approval_settings: saved('settings.approval'),
  lab_role_settings: saved('settings.roles'),
  lab_security_settings: saved('settings.security'),
  privacy_notices: [
    then('settings.privacy_published', filled('published_at')),
    ...saved('settings.privacy_draft'),
  ],
} as const;
type TableEvent = (typeof TABLES)[keyof typeof TABLES][number]['event'];

/** Tables that say nothing of their own here. A new table must be in one of the two lists. */
export const QUIET_TABLES = [
  // Written with a booking, a visit, a test or an invoice that has its own line.
  'booking_items',
  'order_tests',
  'invoice_lines',
  'panel_components',
  'reference_ranges',
  'provider_invoice_items',
  'reports',
  // Made by the system.
  'files',
  'invoice_documents',
  'tenant_counters',
  'daily_money_emails',
  // How far someone read.
  'notification_reads',
] as const;
export const TOLD_TABLES = Object.keys(TABLES);

/** Events that are no change to a row. The first that fits. */
const ACTIONS = [
  { event: 'trend.exported', when: (e: SQL) => sql`${e}.action = 'export.trend'` },
  { event: 'invoices.exported', when: (e: SQL) => sql`${e}.action = 'export.invoices'` },
  { event: 'activity.exported', when: (e: SQL) => sql`${e}.action = 'export.activity'` },
  {
    event: 'patient.limit_reached',
    when: (e: SQL) => sql`${e}.action = 'read.patient_limit_reached'`,
  },
] as const;
/** Written beside another line about the same look. */
const QUIET_ACTIONS = sql`('read.provider_invoice_counted', 'read.provider_invoice_patients', 'read.price_email_sent')`;
/** Lists that show many patients. They are kept under the lab. */
const PEOPLE = sql`('read.search_patients', 'read.find_similar_patients', 'read.list_bookings',
  'read.list_past_bookings', 'read.list_worklist', 'read.list_past_worklist', 'read.list_approvals',
  'read.search_reports', 'read.search_invoices', 'read.list_billable_patients',
  'read.list_provider_patients', 'read.dashboard')`;

const looksOf: When = (e) => sql`CASE
  WHEN ${e}.action IN ${QUIET_ACTIONS} THEN NULL
  WHEN ${e}.action IN ${PEOPLE} THEN 'view.patients'
  WHEN ${e}.entity_type = 'patient' THEN 'view.patient'
  WHEN ${e}.entity_type = 'visit' THEN 'view.visit'
  WHEN ${e}.entity_type IN ('order_test', 'test') THEN 'view.result'
  WHEN ${e}.entity_type = 'report_version' THEN 'view.report'
  WHEN ${e}.entity_type IN ('invoice', 'provider_invoice') THEN 'view.invoice'
  WHEN ${e}.entity_type = 'provider' THEN 'view.provider'
  ELSE 'view.page' END`;
type ViewEvent =
  | 'view.patient'
  | 'view.patients'
  | 'view.visit'
  | 'view.result'
  | 'view.report'
  | 'view.invoice'
  | 'view.provider'
  | 'view.page';
export type Told = TableEvent | (typeof ACTIONS)[number]['event'] | ViewEvent;

/** Which event a line e is. null: none to show. */
const eventOf: When = (e) => sql`CASE
  ${sql.join(
    ACTIONS.map((a) => sql`WHEN ${a.when(e)} THEN ${a.event}::text`),
    sql` `,
  )}
  WHEN ${e}.action LIKE 'read.%' THEN ${looksOf(e)}
  ELSE CASE ${e}.entity_type
  ${sql.join(
    Object.entries(TABLES).map(
      ([table, rules]) =>
        sql`WHEN ${table} THEN CASE ${sql.join(
          (rules as readonly Rule<string>[]).map(
            (r) =>
              sql`WHEN ${e}.action = ${r.action} AND ${r.when?.(e) ?? sql`true`} THEN ${r.event}::text`,
          ),
          sql` `,
        )} END`,
    ),
    sql` `,
  )} END END`;

/** Without reading `changes`: a line e that can't be one of these is skipped at once. */
function maybe(events: readonly Told[]): SQL {
  const wanted = new Set<string>(events);
  const either: SQL[] = ACTIONS.filter((a) => wanted.has(a.event)).map((a) => a.when(sql`e`));
  if (events.some((e) => e.startsWith('view.'))) either.push(sql`e.action LIKE 'read.%'`);
  for (const action of ['insert', 'update'] as const) {
    const tables = Object.entries(TABLES)
      .filter(([, rules]) => rules.some((r) => r.action === action && wanted.has(r.event)))
      .map(([table]) => sql`${table}`);
    if (tables.length > 0) {
      either.push(sql`(e.action = ${action} AND e.entity_type IN (${sql.join(tables, sql`, `)}))`);
    }
  }
  return sql`(${sql.join(either, sql` OR `)})`;
}

const to = (kind: string, id: SQL, providerId: SQL = sql`NULL`): SQL =>
  sql`jsonb_build_object('kind', ${kind}::text, 'id', ${id}, 'providerId', ${providerId})`;
const visitOf = (versionId: SQL): SQL => sql`(
  SELECT o.visit_id FROM app.result_versions r
    JOIN app.order_tests t ON t.tenant_id = r.tenant_id AND t.id = r.order_test_id
    JOIN app.orders o ON o.tenant_id = t.tenant_id AND o.id = t.order_id
   WHERE r.id = ${versionId})`;
const providerInvoice = (id: SQL): SQL =>
  sql`(SELECT ${to('provider_invoice', sql`n.id`, sql`n.provider_id`)} FROM app.provider_invoices n WHERE n.id = ${id})`;
const paid = (paymentId: SQL): SQL => sql`(
  SELECT CASE WHEN y.provider_invoice_id IS NULL THEN ${to('invoice', sql`y.invoice_id`)}
              ELSE ${providerInvoice(sql`y.provider_invoice_id`)} END
    FROM app.payments y WHERE y.id = ${paymentId})`;
/** Where to read more about a line f. What that page shows is recorded there. */
const TARGET = sql`CASE
  WHEN f.entity_type IN ('patients', 'patient') THEN ${to('patient', sql`f.entity_id`)}
  WHEN f.entity_type = 'bookings'
    THEN (SELECT ${to('patient', sql`b.patient_id`)} FROM app.bookings b WHERE b.id = f.entity_id)
  WHEN f.entity_type IN ('visits', 'visit') THEN ${to('visit', sql`f.entity_id`)}
  WHEN f.entity_type = 'visit_payer_changes'
    THEN (SELECT ${to('visit', sql`c.visit_id`)} FROM app.visit_payer_changes c WHERE c.id = f.entity_id)
  WHEN f.entity_type = 'visit_request_forms'
    THEN (SELECT ${to('visit', sql`c.visit_id`)} FROM app.visit_request_forms c WHERE c.id = f.entity_id)
  WHEN f.entity_type = 'orders'
    THEN (SELECT ${to('visit', sql`o.visit_id`)} FROM app.orders o WHERE o.id = f.entity_id)
  WHEN f.entity_type = 'order_test'
    THEN (SELECT ${to('visit', sql`o.visit_id`)} FROM app.order_tests t
            JOIN app.orders o ON o.tenant_id = t.tenant_id AND o.id = t.order_id
           WHERE t.id = f.entity_id)
  WHEN f.entity_type = 'result_versions' THEN ${to('visit', visitOf(sql`f.entity_id`))}
  WHEN f.entity_type = 'result_approvals'
    THEN (SELECT ${to('visit', visitOf(sql`a.result_version_id`))} FROM app.result_approvals a WHERE a.id = f.entity_id)
  WHEN f.entity_type = 'result_returns'
    THEN (SELECT ${to('visit', visitOf(sql`a.result_version_id`))} FROM app.result_returns a WHERE a.id = f.entity_id)
  WHEN f.entity_type = 'result_withdrawals'
    THEN (SELECT ${to('visit', visitOf(sql`a.result_version_id`))} FROM app.result_withdrawals a WHERE a.id = f.entity_id)
  WHEN f.entity_type IN ('report_versions', 'report_version')
    THEN (SELECT ${to('visit', sql`r.visit_id`)} FROM app.report_versions x
            JOIN app.reports r ON r.tenant_id = x.tenant_id AND r.id = x.report_id
           WHERE x.id = f.entity_id)
  WHEN f.entity_type IN ('invoices', 'invoice') THEN ${to('invoice', sql`f.entity_id`)}
  WHEN f.entity_type = 'invoice_adjustments'
    THEN (SELECT ${to('invoice', sql`a.invoice_id`)} FROM app.invoice_adjustments a WHERE a.id = f.entity_id)
  WHEN f.entity_type = 'payments' THEN ${paid(sql`f.entity_id`)}
  WHEN f.entity_type = 'payment_splits'
    THEN (SELECT ${paid(sql`s.payment_id`)} FROM app.payment_splits s WHERE s.id = f.entity_id)
  WHEN f.entity_type IN ('provider_invoices', 'provider_invoice') THEN ${providerInvoice(sql`f.entity_id`)}
  WHEN f.entity_type = 'provider_invoice_links'
    THEN (SELECT ${providerInvoice(sql`l.provider_invoice_id`)} FROM app.provider_invoice_links l WHERE l.id = f.entity_id)
  WHEN f.entity_type IN ('providers', 'provider') THEN ${to('provider', sql`f.entity_id`)}
  END`;

export interface ActivitySearch {
  readonly from: string;
  readonly to: string;
  readonly membershipId: string | null;
  /** Only these. */
  readonly events: readonly Told[];
  readonly before: string | null;
}
export interface ActivityLine {
  readonly id: string;
  readonly at: Date;
  readonly event: Told;
  readonly times: number;
  readonly by: string | null;
  readonly target: {
    readonly kind: 'patient' | 'visit' | 'invoice' | 'provider' | 'provider_invoice';
    readonly id: string;
    readonly providerId: string | null;
  } | null;
}

const ZONE = sql`(SELECT t.timezone FROM app.tenants t WHERE t.id = app.current_tenant_id())`;
type Row = Record<string, unknown>;
const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;
const listOf = (values: readonly string[], type: SQL): SQL =>
  sql`(${sql.join(
    values.map((v) => sql`${v}::${type}`),
    sql`, `,
  )})`;

/** Lines read at a time. */
const BATCH = 500;
/** How often, before a page is given as it is. A file may take longer than a page. */
const batchesFor = (most: number): number => Math.max(20, Math.ceil(most / 50));

interface Group {
  readonly id: string;
  readonly event: Told;
  times: number;
}

/**
 * Newest first. The same thing done many times in one request is one line: its newest.
 * next: where the page after this one starts. null: there is none.
 *
 * This is the largest table there is, so each question is a plain walk along the index on
 * time, with fixed ends, and the lines of one request are put together here.
 */
export async function searchActivity(
  tx: TenantDb,
  { from, to: until, membershipId, events, before }: ActivitySearch,
  most: number,
): Promise<{ readonly lines: readonly ActivityLine[]; readonly next: string | null }> {
  const nothing = { lines: [], next: null };
  const [ends] = await rows(
    tx,
    sql`SELECT ((${from}::date)::timestamp AT TIME ZONE ${ZONE})::text AS first,
               ((${until}::date + 1)::timestamp AT TIME ZONE ${ZONE})::text AS past,
               (SELECT m.user_id FROM app.memberships m
                 WHERE m.tenant_id = app.current_tenant_id() AND m.id = ${membershipId}::uuid) AS who,
               (SELECT b.occurred_at::text FROM audit.audit_events b
                 WHERE b.tenant_id = app.current_tenant_id() AND b.id = ${before}::bigint) AS at`,
  );
  const who = ends?.['who'] ?? null;
  let at: unknown = ends?.['at'] ?? null;
  let id = before;
  if (events.length === 0) return nothing;
  if ((membershipId !== null && who === null) || (before !== null && at === null)) return nothing;

  const batches = batchesFor(most);
  const groups = new Map<string, Group>();
  let next: string | null = null;
  for (let batch = 0; batch < batches && next === null; batch += 1) {
    const found = await rows(
      tx,
      sql`SELECT e.id::text AS id, e.occurred_at::text AS at, e.request_id, ${eventOf(sql`e`)} AS event
            FROM audit.audit_events e
           WHERE e.tenant_id = app.current_tenant_id()
             AND e.occurred_at >= ${ends?.['first']}::timestamptz
             AND e.occurred_at < ${ends?.['past']}::timestamptz
             ${who === null ? sql`` : sql`AND e.actor_user_id = ${who}::uuid`}
             ${id === null ? sql`` : sql`AND (e.occurred_at, e.id) < (${at}::timestamptz, ${id}::bigint)`}
             AND ${maybe(events)} AND ${eventOf(sql`e`)} IN ${listOf(events, sql`text`)}
           ORDER BY e.occurred_at DESC, e.id DESC LIMIT ${BATCH}`,
    );
    for (const r of found) {
      const event = r['event'] as Told;
      const key = `${(r['request_id'] ?? r['id']) as string} ${event}`;
      const group = groups.get(key);
      if (group) group.times += 1;
      else if (groups.size === most) {
        next = id;
        break;
      } else groups.set(key, { id: r['id'] as string, event, times: 1 });
      id = r['id'] as string;
      at = r['at'];
    }
    if (found.length < BATCH) break;
    // Given as it is. The next page goes on from here.
    if (batch === batches - 1) next = id;
  }
  if (groups.size === 0) return { ...nothing, next };

  const shown = [...groups.values()];
  const about = new Map(
    (
      await rows(
        tx,
        sql`SELECT f.id::text AS id, f.occurred_at, ${TARGET} AS target,
                   coalesce(m.display_name, p.full_name) AS by_name,
                   f.actor_user_id IS NULL AS by_system
              FROM audit.audit_events f
              LEFT JOIN app.memberships m ON m.tenant_id = f.tenant_id AND m.user_id = f.actor_user_id
              LEFT JOIN identity.lab_member_profiles() p ON p.user_id = f.actor_user_id
             WHERE f.tenant_id = app.current_tenant_id()
               AND f.id IN ${listOf(
                 shown.map((g) => g.id),
                 sql`bigint`,
               )}`,
      )
    ).map((r) => [r['id'] as string, r]),
  );
  return {
    next,
    lines: shown.flatMap((g) => {
      const r = about.get(g.id);
      return r
        ? {
            id: g.id,
            at: new Date(r['occurred_at'] as string | Date),
            event: g.event,
            times: g.times,
            by: r['by_system'] === true ? null : ((r['by_name'] ?? 'Someone else') as string),
            target: r['target'] as ActivityLine['target'],
          }
        : [];
    }),
  };
}

/** That someone read the log, and with which filters. */
export const recordActivitySearch = (
  tx: TenantDb,
  labId: string,
  seen: Readonly<Record<string, unknown>>,
) =>
  recordRead(tx, {
    action: 'read.search_activity',
    entityType: 'lab',
    entityId: labId,
    counts: seen,
  });
