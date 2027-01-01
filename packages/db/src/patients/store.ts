// Patients and the lab's privacy notice (P1-05a, migration 0022). REQ-PAT-01 to
// 04, 06. Every function takes the TenantDb of a withTenant() transaction: RLS
// picks the lab, and the context says who is asking.
import { sql, type SQL } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import { recordOnce, recordRead } from '../audit/store.js';
import { nextNumber } from '../settings/numbers.js';
import type { TenantDb } from '../tenant/with-tenant.js';

type Row = Record<string, unknown>;
const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;
const date = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

// The privacy notice ------------------------------------------------------------------------

export interface NoticeTexts {
  readonly whoWeAre: string;
  readonly whatWeCollect: string;
  readonly whoSees: string;
  readonly providerLine: string;
  readonly howLong: string;
  readonly yourRights: string;
}
export interface LiveNotice {
  readonly id: string;
  readonly number: number;
  readonly sections: NoticeTexts;
  readonly publishedAt: Date;
  readonly publishedBy: string | null;
}
export interface NoticeDraft {
  readonly sections: NoticeTexts;
  readonly version: number;
}

const NOTICE = sql`n.id, n.number, n.version, n.published_at, p.full_name,
  json_build_object('whoWeAre', n.who_we_are, 'whatWeCollect', n.what_we_collect,
    'whoSees', n.who_sees, 'providerLine', n.provider_line, 'howLong', n.how_long,
    'yourRights', n.your_rights) AS sections
  FROM app.privacy_notices n
  LEFT JOIN identity.lab_member_profiles() p ON p.user_id = n.published_by`;

/** The version patients are given now. null: the lab has not published one. */
export async function liveNotice(tx: TenantDb): Promise<LiveNotice | null> {
  const [r] = await rows(
    tx,
    sql`SELECT ${NOTICE} WHERE n.published_at IS NOT NULL ORDER BY n.number DESC LIMIT 1`,
  );
  return r
    ? {
        id: r['id'] as string,
        number: r['number'] as number,
        sections: r['sections'] as NoticeTexts,
        publishedAt: date(r['published_at']),
        publishedBy: r['full_name'] as string | null,
      }
    : null;
}

export async function noticeDraft(tx: TenantDb): Promise<NoticeDraft | null> {
  const [r] = await rows(tx, sql`SELECT ${NOTICE} WHERE n.published_at IS NULL`);
  return r ? { sections: r['sections'] as NoticeTexts, version: r['version'] as number } : null;
}

/** version 0: there is no draft yet. False when someone else saved one first. */
export async function saveNoticeDraft(
  tx: TenantDb,
  s: NoticeTexts,
  version: number,
): Promise<boolean> {
  const query =
    version === 0
      ? sql`INSERT INTO app.privacy_notices
              (tenant_id, number, who_we_are, what_we_collect, who_sees, provider_line, how_long,
               your_rights, updated_by)
            SELECT app.current_tenant_id(), coalesce(max(n.number), 0) + 1, ${s.whoWeAre},
                   ${s.whatWeCollect}, ${s.whoSees}, ${s.providerLine}, ${s.howLong},
                   ${s.yourRights}, app.current_user_id()
              FROM app.privacy_notices n
            ON CONFLICT DO NOTHING`
      : sql`UPDATE app.privacy_notices
               SET who_we_are = ${s.whoWeAre}, what_we_collect = ${s.whatWeCollect},
                   who_sees = ${s.whoSees}, provider_line = ${s.providerLine},
                   how_long = ${s.howLong}, your_rights = ${s.yourRights},
                   version = version + 1, updated_by = app.current_user_id(), updated_at = now()
             WHERE published_at IS NULL AND version = ${version}`;
  return (await tx.execute(query)).rowCount === 1;
}

export async function publishNotice(tx: TenantDb, version: number): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.privacy_notices
           SET published_at = now(), published_by = app.current_user_id(), updated_at = now()
         WHERE published_at IS NULL AND version = ${version}`,
  );
  return r.rowCount === 1;
}

// Patients ------------------------------------------------------------------------------------

export type Birth =
  | { readonly kind: 'date'; readonly date: string }
  | { readonly kind: 'age'; readonly value: number; readonly unit: 'years' | 'months' };

export interface PatientDetails {
  readonly fullName: string;
  readonly sex: string;
  readonly birth: Birth;
  readonly phone: string;
  readonly email: string | null;
  readonly residence: string;
  readonly nextOfKin: {
    readonly name: string;
    readonly relation: string;
    readonly phone: string | null;
  } | null;
  readonly identity: { readonly type: string; readonly number: string } | null;
  /** null: pays cash. */
  readonly usualPayer: { readonly providerId: string; readonly memberNumber: string | null } | null;
}
type Changes = { readonly [K in keyof PatientDetails]?: PatientDetails[K] | undefined };

export interface Patient {
  readonly id: string;
  readonly patientNumber: string;
  readonly fullName: string;
  readonly sex: string;
  /** null when only an age is known. */
  readonly dateOfBirth: string | null;
  readonly ageMonths: number;
  readonly phone: string;
  readonly email: string | null;
  readonly residence: string;
  readonly nextOfKin: PatientDetails['nextOfKin'];
  readonly identity: PatientDetails['identity'];
  readonly usualPayer: {
    readonly providerId: string;
    readonly name: string;
    readonly kind: string;
    readonly active: boolean;
    readonly memberNumber: string | null;
  } | null;
  readonly noticeNumber: number;
  readonly noticeGivenAt: Date;
  readonly registeredAt: Date;
  readonly registeredBy: string | null;
  readonly deactivatedAt: Date | null;
  readonly deactivationReason: string | null;
  readonly deactivationNote: string | null;
  readonly version: number;
}

export interface PatientRow {
  readonly id: string;
  readonly patientNumber: string;
  readonly fullName: string;
  readonly sex: string;
  readonly ageMonths: number;
  readonly ageEstimated: boolean;
  readonly phone: string;
  readonly active: boolean;
  readonly registeredAt: Date;
}

/** Today where the lab is. One value for the whole query. */
const TODAY = sql`(SELECT (now() AT TIME ZONE t.timezone)::date FROM app.tenants t)`;
const AGE_MONTHS = sql`(extract(year FROM age(${TODAY}, pt.birth_date)) * 12
  + extract(month FROM age(${TODAY}, pt.birth_date)))::int AS age_months`;

const birthDate = (b: Birth): SQL =>
  b.kind === 'date'
    ? sql`${b.date}::date`
    : sql`(${TODAY} - make_interval(${b.unit === 'years' ? sql`years` : sql`months`} => ${b.value}::int))::date`;

/** Columns to values, for the details that are given. */
function columns(d: Changes): [string, SQL][] {
  const set: [string, SQL][] = [];
  const put = (name: string, value: string | null) => set.push([name, sql`${value}`]);
  if (d.fullName !== undefined) put('full_name', d.fullName);
  if (d.sex !== undefined) put('sex', d.sex);
  if (d.birth !== undefined) {
    set.push(['birth_date', birthDate(d.birth)]);
    set.push(['birth_estimated', sql`${d.birth.kind === 'age'}`]);
  }
  if (d.phone !== undefined) put('phone', d.phone);
  if (d.email !== undefined) put('email', d.email);
  if (d.residence !== undefined) put('residence', d.residence);
  if (d.nextOfKin !== undefined) {
    put('kin_name', d.nextOfKin?.name ?? null);
    put('kin_relation', d.nextOfKin?.relation ?? null);
    put('kin_phone', d.nextOfKin?.phone ?? null);
  }
  if (d.identity !== undefined) {
    put('id_type', d.identity?.type ?? null);
    put('id_number', d.identity?.number ?? null);
  }
  if (d.usualPayer !== undefined) {
    put('usual_provider_id', d.usualPayer?.providerId ?? null);
    put('provider_member_number', d.usualPayer?.memberNumber ?? null);
  }
  return set;
}

export type PatientRefusal =
  'lab_not_active' | 'no_prefix' | 'born_in_future' | 'born_too_early' | 'provider_inactive';

const REFUSALS: Readonly<Record<string, PatientRefusal>> = {
  patients_lab_active: 'lab_not_active',
  lab_numbering_settings_missing: 'no_prefix',
  patients_birth_future: 'born_in_future',
  patients_birth: 'born_too_early',
  patients_provider_active: 'provider_inactive',
};

/** Why the database refused a patient, or null when it was something else. */
export const patientRefusal = (error: unknown): PatientRefusal | null =>
  REFUSALS[brokenConstraint(error) ?? ''] ?? null;

export async function registerPatient(
  tx: TenantDb,
  details: PatientDetails,
  noticeId: string,
): Promise<{ readonly id: string; readonly patientNumber: string }> {
  // Late, because the rest of the lab waits for this number until we commit.
  const patientNumber = await nextNumber(tx, 'patient');
  const set = columns(details);
  const [r] = await rows(
    tx,
    sql`INSERT INTO app.patients
          (tenant_id, patient_number, privacy_notice_id, registered_by,
           ${sql.join(
             set.map(([name]) => sql.identifier(name)),
             sql`, `,
           )})
        VALUES (app.current_tenant_id(), ${patientNumber}, ${noticeId}, app.current_user_id(),
           ${sql.join(
             set.map(([, value]) => value),
             sql`, `,
           )})
        RETURNING id`,
  );
  return { id: r?.['id'] as string, patientNumber };
}

export async function getPatient(tx: TenantDb, id: string): Promise<Patient | null> {
  const [r] = await rows(
    tx,
    sql`SELECT pt.*, to_char(pt.birth_date, 'YYYY-MM-DD') AS born, ${AGE_MONTHS},
               n.number AS notice_number, p.full_name AS registered_by_name,
               pv.name AS provider_name, pv.kind AS provider_kind,
               pv.deactivated_at IS NULL AS provider_active
          FROM app.patients pt
          JOIN app.privacy_notices n ON n.tenant_id = pt.tenant_id AND n.id = pt.privacy_notice_id
          LEFT JOIN app.providers pv ON pv.tenant_id = pt.tenant_id AND pv.id = pt.usual_provider_id
          LEFT JOIN identity.lab_member_profiles() p ON p.user_id = pt.registered_by
         WHERE pt.id = ${id}`,
  );
  if (!r) return null;
  const text = (name: string) => r[name] as string;
  const maybe = (name: string) => r[name] as string | null;
  const deactivatedAt = r['deactivated_at'];
  return {
    id: text('id'),
    patientNumber: text('patient_number'),
    fullName: text('full_name'),
    sex: text('sex'),
    dateOfBirth: r['birth_estimated'] === true ? null : text('born'),
    ageMonths: r['age_months'] as number,
    phone: text('phone'),
    email: maybe('email'),
    residence: text('residence'),
    nextOfKin:
      maybe('kin_name') === null
        ? null
        : { name: text('kin_name'), relation: text('kin_relation'), phone: maybe('kin_phone') },
    identity:
      maybe('id_type') === null ? null : { type: text('id_type'), number: text('id_number') },
    usualPayer:
      maybe('usual_provider_id') === null
        ? null
        : {
            providerId: text('usual_provider_id'),
            name: text('provider_name'),
            kind: text('provider_kind'),
            active: r['provider_active'] === true,
            memberNumber: maybe('provider_member_number'),
          },
    noticeNumber: r['notice_number'] as number,
    noticeGivenAt: date(r['privacy_notice_given_at']),
    registeredAt: date(r['registered_at']),
    registeredBy: maybe('registered_by_name'),
    deactivatedAt: deactivatedAt === null ? null : date(deactivatedAt),
    deactivationReason: maybe('deactivation_reason'),
    deactivationNote: maybe('deactivation_note'),
    version: r['version'] as number,
  };
}

/** False when it changed since, is deactivated, or isn't there. */
export async function updatePatient(
  tx: TenantDb,
  id: string,
  changes: Changes,
  version: number,
): Promise<boolean> {
  const set = columns(changes).map(([name, value]) => sql`${sql.identifier(name)} = ${value}`);
  const r = await tx.execute(
    sql`UPDATE app.patients
           SET ${sql.join([...set, sql`version = version + 1`, sql`updated_at = now()`], sql`, `)}
         WHERE id = ${id} AND version = ${version} AND deactivated_at IS NULL`,
  );
  return r.rowCount === 1;
}

/** False when it already is, or isn't there. */
export async function deactivatePatient(
  tx: TenantDb,
  id: string,
  reason: string,
  note: string | null,
): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.patients
           SET deactivated_at = now(), deactivated_by = app.current_user_id(),
               deactivation_reason = ${reason}, deactivation_note = ${note},
               version = version + 1, updated_at = now()
         WHERE id = ${id} AND deactivated_at IS NULL`,
  );
  return r.rowCount === 1;
}

export async function reactivatePatient(tx: TenantDb, id: string): Promise<boolean> {
  const r = await tx.execute(
    sql`UPDATE app.patients
           SET deactivated_at = NULL, deactivated_by = NULL, deactivation_reason = NULL,
               deactivation_note = NULL, version = version + 1, updated_at = now()
         WHERE id = ${id} AND deactivated_at IS NOT NULL`,
  );
  return r.rowCount === 1;
}

/** The digits every way of writing a phone number shares: no 0 or 254 in front. */
function phoneDigits(term: string): string | null {
  if (!/^[+\d\s().-]+$/.test(term)) return null;
  const digits = term.replace(/\D/g, '');
  return digits.replace(/^(?:254|0)(?=\d)/, '') || null;
}

/**
 * Every word must be in the name, or the whole term in the patient ID or phone.
 * strpos() and not LIKE, so nothing typed is a wildcard.
 */
export async function searchPatients(
  tx: TenantDb,
  search: { readonly term: string; readonly includeDeactivated: boolean; readonly page: number },
  perPage: number,
): Promise<{ readonly found: PatientRow[]; readonly total: number }> {
  const words = search.term.split(/\s+/).filter(Boolean);
  const digits = phoneDigits(search.term);
  const matches =
    words.length === 0
      ? sql`true`
      : sql`(${sql.join(
          words.map((w) => sql`strpos(pt.search_name, app.search_text(${w})) > 0`),
          sql` AND `,
        )} OR strpos(pt.patient_number, upper(${search.term})) > 0
           ${digits === null ? sql`` : sql`OR strpos(pt.phone, ${digits}) > 0`})`;
  const where = search.includeDeactivated ? matches : sql`pt.deactivated_at IS NULL AND ${matches}`;
  const [count] = await rows(
    tx,
    sql`SELECT count(*)::int AS n FROM app.patients pt WHERE ${where}`,
  );
  const found = await rows(
    tx,
    sql`SELECT pt.id, pt.patient_number, pt.full_name, pt.sex, pt.birth_estimated, pt.phone,
               pt.deactivated_at IS NULL AS active, pt.registered_at, ${AGE_MONTHS}
          FROM app.patients pt WHERE ${where}
         ORDER BY pt.registered_at DESC, pt.id
         LIMIT ${perPage} OFFSET ${(search.page - 1) * perPage}`,
  );
  return {
    total: (count?.['n'] ?? 0) as number,
    found: found.map((r) => ({
      id: r['id'] as string,
      patientNumber: r['patient_number'] as string,
      fullName: r['full_name'] as string,
      sex: r['sex'] as string,
      ageMonths: r['age_months'] as number,
      ageEstimated: r['birth_estimated'] === true,
      phone: r['phone'] as string,
      active: r['active'] === true,
      registeredAt: date(r['registered_at']),
    })),
  };
}

const SEARCHED = 'read.search_patients';
/** A list of bookings that were all before yesterday (SEC-C-74). */
const PAST_BOOKINGS = 'read.list_past_bookings';
const PAST_WORKLIST = 'read.list_past_worklist';
/** The reports archive shows patients too (security/52). */
const SEARCHED_REPORTS = 'read.search_reports';
/** So does the invoice list (security/54). */
const SEARCHED_INVOICES = 'read.search_invoices';
/** So do a provider's visits to bill, and a provider invoice (security/60). */
const BILLABLE = 'read.list_billable_patients';
const PROVIDER_INVOICE = 'read.provider_invoice_patients';
/** And the patients a provider pays for. */
const PROVIDER_PATIENTS = 'read.list_provider_patients';
/** And the lists of the first page (security/68). */
const DASHBOARD = 'read.dashboard';
const COUNTED_INVOICE = 'read.provider_invoice_counted';
const LIMIT_REACHED = 'read.patient_limit_reached';

/** A look that shows nobody counts as one. The query below says the same. */
export const countsAs = (shown: number): number => Math.max(1, shown);

/**
 * How many patients this person's searches and lists of past bookings showed in
 * the last hour (SEC-C-71, SEC-C-74), and the seconds until the oldest of them
 * stops counting. Read from the audit log, so what is counted is what is
 * recorded. One look at a time for each person, so many at once can't slip past.
 */
export async function shownLastHour(
  tx: TenantDb,
): Promise<{ readonly shown: number; readonly nextRoomSeconds: number }> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(
          'patient-search ' || app.current_tenant_id() || ' ' || app.current_user_id(), 0))`,
  );
  const [r] = await rows(
    tx,
    sql`SELECT coalesce(sum(greatest(1, (e.changes->>'shown')::int)), 0)::int AS shown,
               greatest(1, ceil(extract(epoch FROM
                 min(e.occurred_at) + interval '1 hour' - clock_timestamp())))::int AS wait
          FROM audit.audit_events e
         WHERE e.entity_type = 'lab' AND e.entity_id = app.current_tenant_id()
           AND e.occurred_at > now() - interval '1 hour'
           AND e.action IN (${SEARCHED}, ${PAST_BOOKINGS}, ${PAST_WORKLIST}, ${SEARCHED_REPORTS},
                            ${SEARCHED_INVOICES}, ${BILLABLE}, ${PROVIDER_INVOICE},
                            ${PROVIDER_PATIENTS}, ${DASHBOARD})
           AND e.actor_user_id = app.current_user_id()`,
  );
  return {
    shown: (r?.['shown'] ?? 0) as number,
    nextRoomSeconds: (r?.['wait'] ?? 1) as number,
  };
}

/** That a search happened and how many it found. Never the words (SEC-C-71). */
export const recordSearch = (tx: TenantDb, labId: string, shown: number, total: number) =>
  recordRead(tx, {
    action: SEARCHED,
    entityType: 'lab',
    entityId: labId,
    counts: { shown, total },
  });

export const recordReportSearch = (tx: TenantDb, labId: string, shown: number, total: number) =>
  recordRead(tx, {
    action: SEARCHED_REPORTS,
    entityType: 'lab',
    entityId: labId,
    counts: { shown, total },
  });

/** Also which filters, and whose invoices it showed. Never the words. */
export const recordInvoiceSearch = (
  tx: TenantDb,
  labId: string,
  seen: {
    readonly shown: number;
    readonly total: number;
    readonly patients: readonly string[];
    readonly filters: Readonly<Record<string, unknown>>;
  },
) =>
  recordRead(tx, {
    action: SEARCHED_INVOICES,
    entityType: 'lab',
    entityId: labId,
    counts: seen,
  });

/** How many rows each list of the first page showed (security/68). Never a name. */
export const recordDashboard = (
  tx: TenantDb,
  labId: string,
  lists: Readonly<Record<string, number>>,
) =>
  recordRead(tx, {
    action: DASHBOARD,
    entityType: 'lab',
    entityId: labId,
    counts: { ...lists, shown: Object.values(lists).reduce((sum, n) => sum + n, 0) },
  });

/** How many patients a provider's visits to bill showed (security/60). */
export const recordBillable = (tx: TenantDb, labId: string, shown: number) =>
  recordRead(tx, { action: BILLABLE, entityType: 'lab', entityId: labId, counts: { shown } });

export const recordProviderPatients = (tx: TenantDb, labId: string, shown: number) =>
  recordRead(tx, {
    action: PROVIDER_PATIENTS,
    entityType: 'lab',
    entityId: labId,
    counts: { shown },
  });

/** This person already opened it in the last hour, and it counted then (security/60). */
export async function providerInvoiceCounted(tx: TenantDb, id: string): Promise<boolean> {
  const found = await rows(
    tx,
    sql`SELECT 1 FROM audit.audit_events e
         WHERE e.entity_type = 'provider_invoice' AND e.entity_id = ${id}
           AND e.occurred_at > now() - interval '1 hour'
           AND e.action = ${COUNTED_INVOICE} AND e.actor_user_id = app.current_user_id()
         LIMIT 1`,
  );
  return found.length > 0;
}

/** How many patients it showed, and that this one counted. Opening it again is free for an hour. */
export async function recordProviderInvoice(
  tx: TenantDb,
  labId: string,
  id: string,
  shown: number,
): Promise<void> {
  const entityType = 'provider_invoice';
  await recordRead(tx, { action: COUNTED_INVOICE, entityType, entityId: id });
  await recordRead(tx, {
    action: PROVIDER_INVOICE,
    entityType: 'lab',
    entityId: labId,
    counts: { shown },
  });
}

/**
 * That a list of bookings was opened and how many it showed (SEC-C-74). Only a
 * list of past ones counts toward the hour: today's is open all day.
 */
export const recordBookingsList = (tx: TenantDb, labId: string, shown: number, past: boolean) =>
  recordRead(tx, {
    action: past ? PAST_BOOKINGS : 'read.list_bookings',
    entityType: 'lab',
    entityId: labId,
    counts: { shown },
  });

/**
 * That this person was shown the most an hour allows (SEC-C-72). False when that
 * is already in the log for the last 24 hours.
 */
export const recordLimitReached = (tx: TenantDb, labId: string): Promise<boolean> =>
  recordOnce(tx, { action: LIMIT_REACHED, labId, hours: 24 });

export interface SimilarPatient {
  readonly id: string;
  readonly fullName: string;
  readonly patientNumber: string;
  readonly sex: string;
  readonly ageMonths: number;
  readonly ageEstimated: boolean;
  readonly samePhone: boolean;
}

/** Active patients with this phone, or this name and date of birth. */
export async function similarPatients(
  tx: TenantDb,
  to: {
    readonly phone: string | null;
    readonly fullName: string | null;
    readonly birthDate: string | null;
    readonly exceptId: string | null;
  },
  most: number,
): Promise<SimilarPatient[]> {
  const found = await rows(
    tx,
    sql`SELECT pt.id, pt.full_name, pt.patient_number, pt.sex, pt.birth_estimated, ${AGE_MONTHS},
               pt.phone IS NOT DISTINCT FROM ${to.phone}::text AS same_phone
          FROM app.patients pt
         WHERE pt.deactivated_at IS NULL AND pt.id IS DISTINCT FROM ${to.exceptId}::uuid
           AND (pt.phone = ${to.phone}::text
                OR (pt.search_name = app.search_text(${to.fullName}::text)
                    AND pt.birth_date = ${to.birthDate}::date AND NOT pt.birth_estimated))
         ORDER BY same_phone DESC, pt.registered_at DESC, pt.id LIMIT ${most}`,
  );
  return found.map((r) => ({
    id: r['id'] as string,
    fullName: r['full_name'] as string,
    patientNumber: r['patient_number'] as string,
    sex: r['sex'] as string,
    ageMonths: r['age_months'] as number,
    ageEstimated: r['birth_estimated'] === true,
    samePhone: r['same_phone'] === true,
  }));
}
