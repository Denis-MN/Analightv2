// Bookings (P1-06a, migration 0025). REQ-PAT-07, REQ-PAT-08. Every function takes
// the TenantDb of a withTenant() transaction: RLS picks the lab, and the context
// says who is asking. Days and times go in and out as the lab's own.
import { sql, type SQL } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

type Row = Record<string, unknown>;
const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;

export interface BookingDetails {
  readonly date: string;
  readonly time: string;
  readonly tests: readonly string[];
  readonly notes: string | null;
}
export interface Booking {
  readonly id: string;
  readonly patient: {
    readonly id: string;
    readonly patientNumber: string;
    readonly fullName: string;
    readonly active: boolean;
  };
  readonly date: string;
  readonly time: string;
  readonly status: 'scheduled' | 'arrived' | 'completed' | 'cancelled';
  readonly tests: readonly { readonly id: string; readonly code: string; readonly name: string }[];
  readonly notes: string | null;
  readonly cancelReason: string | null;
  /** The visit it opened. */
  readonly visitId: string | null;
  readonly version: number;
}

/** The lab's time zone. One value for the whole query. */
const ZONE = sql`(SELECT t.timezone FROM app.tenants t)`;
const moment = (date: string, time: string): SQL =>
  sql`((${date}::date + ${time}::time) AT TIME ZONE ${ZONE})`;

/** Whether the database refused because the patient is deactivated. */
export const patientInactive = (error: unknown): boolean =>
  brokenConstraint(error) === 'bookings_patient_active';

/** The day and the time in the lab now. */
export async function clock(
  tx: TenantDb,
): Promise<{ readonly today: string; readonly now: string }> {
  const [r] = await rows(
    tx,
    sql`SELECT to_char(now() AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS today,
               to_char(now() AT TIME ZONE ${ZONE}, 'HH24:MI') AS now`,
  );
  return { today: r?.['today'] as string, now: r?.['now'] as string };
}

const select = async (tx: TenantDb, which: SQL): Promise<Booking[]> => {
  const found = await rows(
    tx,
    sql`SELECT b.id, b.patient_id, b.status, b.notes, b.cancel_reason, b.version,
               (SELECT v.id FROM app.visits v
                 WHERE v.tenant_id = b.tenant_id AND v.booking_id = b.id) AS visit_id,
               to_char(b.scheduled_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD') AS day,
               to_char(b.scheduled_at AT TIME ZONE ${ZONE}, 'HH24:MI') AS time,
               p.patient_number, p.full_name, p.deactivated_at IS NULL AS active,
               coalesce(
                 (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'code', i.code, 'name', i.name)
                                   ORDER BY i.code)
                    FROM app.booking_items bi
                    JOIN app.catalog_items i
                      ON i.tenant_id = bi.tenant_id AND i.id = bi.catalog_item_id
                   WHERE bi.tenant_id = b.tenant_id AND bi.booking_id = b.id
                     AND bi.ended_at IS NULL), '[]') AS tests
          FROM app.bookings b
          JOIN app.patients p ON p.tenant_id = b.tenant_id AND p.id = b.patient_id
         ${which}`,
  );
  return found.map((r) => ({
    id: r['id'] as string,
    patient: {
      id: r['patient_id'] as string,
      patientNumber: r['patient_number'] as string,
      fullName: r['full_name'] as string,
      active: r['active'] === true,
    },
    date: r['day'] as string,
    time: r['time'] as string,
    status: r['status'] as Booking['status'],
    tests: r['tests'] as Booking['tests'],
    notes: r['notes'] as string | null,
    cancelReason: r['cancel_reason'] as string | null,
    visitId: r['visit_id'] as string | null,
    version: r['version'] as number,
  }));
};

/** Both days included. */
export const listBookings = (tx: TenantDb, from: string, to: string): Promise<Booking[]> =>
  select(
    tx,
    sql`WHERE b.scheduled_at >= ${moment(from, '00:00')}
          AND b.scheduled_at < ((${to}::date + 1)::timestamp AT TIME ZONE ${ZONE})
        ORDER BY b.scheduled_at, b.booked_at, b.id`,
  );

export const patientBookings = (
  tx: TenantDb,
  patientId: string,
  most: number,
): Promise<Booking[]> =>
  select(
    tx,
    sql`WHERE b.patient_id = ${patientId} ORDER BY b.scheduled_at DESC, b.id LIMIT ${most}`,
  );

export async function getBooking(tx: TenantDb, id: string): Promise<Booking | null> {
  return (await select(tx, sql`WHERE b.id = ${id}`))[0] ?? null;
}

const addTests = (tx: TenantDb, bookingId: string, tests: readonly string[]) =>
  tx.execute(
    sql`INSERT INTO app.booking_items (tenant_id, booking_id, catalog_item_id)
        SELECT app.current_tenant_id(), ${bookingId}, t.id::uuid
          FROM jsonb_array_elements_text(${JSON.stringify(tests)}::jsonb) t (id)
        ON CONFLICT (tenant_id, booking_id, catalog_item_id) WHERE ended_at IS NULL DO NOTHING`,
  );

export async function createBooking(
  tx: TenantDb,
  patientId: string,
  d: BookingDetails,
): Promise<string> {
  const [r] = await rows(
    tx,
    sql`INSERT INTO app.bookings (tenant_id, patient_id, scheduled_at, notes, booked_by)
        VALUES (app.current_tenant_id(), ${patientId}, ${moment(d.date, d.time)}, ${d.notes},
                app.current_user_id())
        RETURNING id`,
  );
  const id = r?.['id'] as string;
  await addTests(tx, id, d.tests);
  return id;
}

/** False when it changed since, is no longer scheduled, or isn't there. */
export async function updateBooking(
  tx: TenantDb,
  id: string,
  d: BookingDetails,
  version: number,
): Promise<boolean> {
  // First, so two changes at once wait for each other.
  const r = await tx.execute(
    sql`UPDATE app.bookings
           SET scheduled_at = ${moment(d.date, d.time)}, notes = ${d.notes},
               version = version + 1, updated_at = now()
         WHERE id = ${id} AND version = ${version} AND status = 'scheduled'`,
  );
  if (r.rowCount !== 1) return false;
  await tx.execute(
    sql`UPDATE app.booking_items SET ended_at = now()
         WHERE booking_id = ${id} AND ended_at IS NULL
           AND NOT ${JSON.stringify(d.tests)}::jsonb ? catalog_item_id::text`,
  );
  await addTests(tx, id, d.tests);
  return true;
}

/** False when it is no longer scheduled, or isn't there. */
export async function arriveBooking(tx: TenantDb, id: string): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.bookings
           SET status = 'arrived', arrived_at = now(), arrived_by = app.current_user_id(),
               version = version + 1, updated_at = now()
         WHERE id = ${id} AND status = 'scheduled'`,
  );
  return r.rowCount === 1;
}

export async function cancelBooking(tx: TenantDb, id: string, reason: string): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.bookings
           SET status = 'cancelled', cancelled_at = now(), cancelled_by = app.current_user_id(),
               cancel_reason = ${reason}, version = version + 1, updated_at = now()
         WHERE id = ${id} AND status = 'scheduled'`,
  );
  return r.rowCount === 1;
}
