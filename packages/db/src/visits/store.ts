// Visits, orders and their invoice (P1-08a, migration 0028). REQ-ORD-01 to 05,
// REQ-ORD-07. Every function takes the TenantDb of a withTenant() transaction: RLS
// picks the lab, and the context says who is asking.
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { OrderableTest } from '../catalog/store.js';
import { nextNumber } from '../settings/numbers.js';
import type { TenantDb } from '../tenant/with-tenant.js';

type Row = Record<string, unknown>;
const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;

export interface NewVisit {
  readonly patientId: string;
  readonly bookingId: string | null;
  readonly date: string;
  readonly time: string;
  /** null: the patient (Self). */
  readonly requester: {
    readonly name: string;
    readonly providerId: string | null;
    readonly facility: string | null;
  } | null;
  /** null: cash. */
  readonly billTo: {
    readonly providerId: string;
    readonly memberNumber: string | null;
    readonly keepFromRequester: boolean;
  } | null;
  readonly orders: readonly {
    readonly itemId: string;
    readonly code: string;
    readonly name: string;
    readonly isPackage: boolean;
    readonly price: string;
    readonly tests: readonly { readonly test: OrderableTest; readonly specimen: string }[];
  }[];
  readonly cashDueDays: number;
}

export interface Visit {
  readonly id: string;
  readonly visitNumber: string;
  readonly patient: {
    readonly id: string;
    readonly patientNumber: string;
    readonly fullName: string;
  };
  readonly bookingId: string | null;
  readonly openedAt: Date;
  readonly openedBy: string | null;
  readonly collected: { readonly date: string; readonly time: string };
  readonly requester: NewVisit['requester'];
  readonly billTo:
    (NonNullable<NewVisit['billTo']> & { readonly name: string; readonly kind: string }) | null;
  readonly requestForm: { readonly addedAt: Date; readonly addedBy: string | null } | null;
  readonly orders: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly isPackage: boolean;
    readonly price: string;
    readonly cancelled: {
      readonly at: string;
      readonly by: string | null;
      readonly reason: string;
    } | null;
    /** One of its tests is entered at the bench. Never what was entered (REQ-ACC-23). */
    readonly started: boolean;
    readonly tests: readonly {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly specimen: string;
    }[];
  }[];
  readonly invoice: {
    readonly id: string;
    readonly invoiceNumber: string;
    readonly status: string;
    readonly issueDate: string;
    readonly dueDate: string | null;
    readonly total: string;
    readonly paid: string;
  };
}

export type VisitRefusal =
  | 'patient_inactive'
  | 'collected_later'
  | 'collected_before_birth'
  | 'wrong_booking'
  | 'booking_has_visit'
  | 'provider_inactive';
const REFUSALS: Readonly<Record<string, VisitRefusal>> = {
  visits_patient_active: 'patient_inactive',
  visits_collected: 'collected_later',
  visits_collected_after_birth: 'collected_before_birth',
  visits_booking_patient: 'wrong_booking',
  visits_booking_key: 'booking_has_visit',
  visits_provider_active: 'provider_inactive',
};
/** Why the database refused a visit, or null when it was something else. */
export const visitRefusal = (error: unknown): VisitRefusal | null =>
  REFUSALS[brokenConstraint(error) ?? ''] ?? null;

const ZONE = sql`(SELECT t.timezone FROM app.tenants t)`;

/**
 * Saves the visit, its orders, its bench tests and its invoice. Call it last: the
 * lab's other visits wait for these two numbers until the transaction ends.
 */
export async function createVisit(tx: TenantDb, v: NewVisit): Promise<string> {
  const id = randomUUID();
  const orders = v.orders.map((o, i) => ({ ...o, id: randomUUID(), place: i + 1 }));
  const tests = orders.flatMap((o) =>
    o.tests.map(({ test: { id: itemId, ...snapshot }, specimen }, i) => ({
      orderId: o.id,
      itemId,
      snapshot,
      specimen,
      place: i + 1,
    })),
  );
  const lines = orders.map(({ id: orderId, itemId, code, name, isPackage, price, place }) => ({
    orderId,
    itemId,
    code,
    name,
    isPackage,
    price,
    place,
  }));
  const visitNumber = await nextNumber(tx, 'visit');
  await tx.execute(
    sql`INSERT INTO app.visits (id, tenant_id, visit_number, patient_id, booking_id, opened_by,
          collected_at, requested_by, requested_by_provider_id, facility, payment_mode,
          bill_to_provider_id, provider_member_number, withhold_from_provider)
        VALUES (${id}, app.current_tenant_id(), ${visitNumber}, ${v.patientId}, ${v.bookingId},
          app.current_user_id(), (${v.date}::date + ${v.time}::time) AT TIME ZONE ${ZONE},
          ${v.requester?.name ?? null}, ${v.requester?.providerId ?? null},
          ${v.requester?.facility ?? null}, ${v.billTo ? 'credit' : 'cash'},
          ${v.billTo?.providerId ?? null}, ${v.billTo?.memberNumber ?? null},
          ${v.billTo?.keepFromRequester ?? false})`,
  );
  const line = sql`jsonb_to_recordset(${JSON.stringify(lines)}::jsonb) AS o ("orderId" uuid,
        "itemId" uuid, code text, name text, "isPackage" boolean, price numeric, place integer)`;
  await tx.execute(
    sql`INSERT INTO app.orders (id, tenant_id, visit_id, catalog_item_id, code, name, is_package,
          sort_order)
        SELECT o."orderId", app.current_tenant_id(), ${id}, o."itemId", o.code, o.name,
               o."isPackage", o.place FROM ${line}`,
  );
  await tx.execute(
    sql`INSERT INTO app.order_tests (tenant_id, order_id, catalog_item_id, snapshot, specimen,
          sort_order)
        SELECT app.current_tenant_id(), t."orderId", t."itemId", t.snapshot, t.specimen, t.place
          FROM jsonb_to_recordset(${JSON.stringify(tests)}::jsonb) AS t ("orderId" uuid,
            "itemId" uuid, snapshot jsonb, specimen text, place integer)`,
  );
  const invoiceNumber = await nextNumber(tx, 'invoice');
  const [invoice] = await rows(
    tx,
    sql`INSERT INTO app.invoices (tenant_id, invoice_number, visit_id, payment_mode,
          bill_to_provider_id, issue_date, due_date, total, created_by)
        SELECT v.tenant_id, ${invoiceNumber}, v.id, v.payment_mode, v.bill_to_provider_id, d.today,
               CASE v.payment_mode WHEN 'cash' THEN d.today + ${v.cashDueDays}::int END,
               (SELECT sum(o.price) FROM ${line}), app.current_user_id()
          FROM app.visits v, (SELECT (now() AT TIME ZONE ${ZONE})::date AS today) d
         WHERE v.id = ${id}
        RETURNING id`,
  );
  await tx.execute(
    sql`INSERT INTO app.invoice_lines (tenant_id, invoice_id, order_id, code, description,
          list_price, price, sort_order)
        SELECT app.current_tenant_id(), ${invoice?.['id'] as string}, o."orderId", o.code, o.name,
               o.price, o.price, o.place FROM ${line}`,
  );
  return id;
}

async function select(tx: TenantDb, which: SQL): Promise<Visit[]> {
  const found = await rows(
    tx,
    sql`SELECT v.*, p.patient_number, p.full_name, by.full_name AS opened_by_name,
               f.created_at AS form_at, form_by.full_name AS form_by_name,
               to_char(v.collected_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS collected_day,
               to_char(v.collected_at AT TIME ZONE ${ZONE}, 'HH24:MI') AS collected_time,
               b.name AS bill_to_name, b.kind AS bill_to_kind,
               n.id AS invoice_id, n.invoice_number, n.total::text AS total,
               n.amount_paid::text AS paid,
               app.invoice_status(n, app.lab_today(n.tenant_id)) AS status,
               to_char(n.issue_date, 'YYYY-MM-DD') AS issued, to_char(n.due_date, 'YYYY-MM-DD') AS due,
               (SELECT jsonb_agg(jsonb_build_object('id', o.id, 'code', o.code, 'name', o.name,
                         'isPackage', o.is_package, 'price', l.price::text,
                         'cancelled', CASE WHEN o.cancelled_at IS NOT NULL THEN
                           jsonb_build_object('at', o.cancelled_at, 'by', gone_by.full_name,
                             'reason', o.cancel_reason) END,
                         'started', EXISTS (SELECT 1 FROM app.order_tests t
                                     WHERE t.tenant_id = o.tenant_id AND t.order_id = o.id
                                       AND t.entered_at IS NOT NULL),
                         'tests', (SELECT jsonb_agg(jsonb_build_object('id', t.id,
                                     'code', t.snapshot->>'code', 'name', t.snapshot->>'name',
                                     'specimen', t.specimen) ORDER BY t.sort_order)
                                     FROM app.order_tests t
                                    WHERE t.tenant_id = o.tenant_id AND t.order_id = o.id))
                       ORDER BY o.sort_order)
                  FROM app.orders o
                  JOIN app.invoice_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
                  LEFT JOIN identity.lab_member_profiles() gone_by ON gone_by.user_id = o.cancelled_by
                 WHERE o.tenant_id = v.tenant_id AND o.visit_id = v.id) AS orders
          FROM app.visits v
          JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
          JOIN app.invoices n ON n.tenant_id = v.tenant_id AND n.visit_id = v.id
          LEFT JOIN app.providers b ON b.tenant_id = v.tenant_id AND b.id = v.bill_to_provider_id
          LEFT JOIN identity.lab_member_profiles() by ON by.user_id = v.opened_by
          LEFT JOIN app.visit_request_forms f
            ON f.tenant_id = v.tenant_id AND f.visit_id = v.id AND f.ended_at IS NULL
          LEFT JOIN identity.lab_member_profiles() form_by ON form_by.user_id = f.added_by
         ${which}`,
  );
  return found.map((r) => {
    const text = (name: string) => r[name] as string;
    const maybe = (name: string) => r[name] as string | null;
    const requestedBy = maybe('requested_by');
    const billTo = maybe('bill_to_provider_id');
    return {
      id: text('id'),
      visitNumber: text('visit_number'),
      patient: {
        id: text('patient_id'),
        patientNumber: text('patient_number'),
        fullName: text('full_name'),
      },
      bookingId: maybe('booking_id'),
      openedAt: new Date(r['opened_at'] as string | Date),
      openedBy: maybe('opened_by_name'),
      collected: { date: text('collected_day'), time: text('collected_time') },
      requester:
        requestedBy === null
          ? null
          : {
              name: requestedBy,
              providerId: maybe('requested_by_provider_id'),
              facility: maybe('facility'),
            },
      billTo:
        billTo === null
          ? null
          : {
              providerId: billTo,
              name: text('bill_to_name'),
              kind: text('bill_to_kind'),
              memberNumber: maybe('provider_member_number'),
              keepFromRequester: r['withhold_from_provider'] === true,
            },
      requestForm:
        r['form_at'] === null
          ? null
          : {
              addedAt: new Date(r['form_at'] as string | Date),
              addedBy: maybe('form_by_name'),
            },
      orders: r['orders'] as Visit['orders'],
      invoice: {
        id: text('invoice_id'),
        invoiceNumber: text('invoice_number'),
        status: text('status'),
        issueDate: text('issued'),
        dueDate: maybe('due'),
        total: text('total'),
        paid: text('paid'),
      },
    };
  });
}

export async function getVisit(tx: TenantDb, id: string): Promise<Visit | null> {
  return (await select(tx, sql`WHERE v.id = ${id}`))[0] ?? null;
}

export const patientVisits = (tx: TenantDb, patientId: string, most: number): Promise<Visit[]> =>
  select(tx, sql`WHERE v.patient_id = ${patientId} ORDER BY v.opened_at DESC, v.id LIMIT ${most}`);

export * from './cancel.js';
export * from './request-form.js';
