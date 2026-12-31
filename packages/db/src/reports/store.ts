// Issued reports (P1-11b, migration 0036). REQ-REP-01, REQ-REP-04, REQ-REP-06,
// REQ-LAB-10, D-02, D-119. Every function takes the TenantDb of a withTenant()
// transaction. What a version says is written by the database, not here.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { LIVE, rows, start, time, TODAY } from '../results/parts.js';
import { nextNumber } from '../settings/numbers.js';
import type { TenantDb } from '../tenant/with-tenant.js';
import { checkHash, type CheckCodes } from './check-code.js';

/** Work for the worker: make this version's PDF. */
export const REPORT_TOPIC = 'report.render';
/** The most an outbox row may live. A download asks again after that. */
const TRY_HOURS = 72;

/** Asks the worker for the PDF, unless it was asked already. */
async function askForPdf(tx: TenantDb, versionId: string): Promise<void> {
  await tx.execute(
    sql`INSERT INTO app.outbox (id, tenant_id, topic, ref_id, sealed, expires_at)
        SELECT ${randomUUID()}::uuid, app.current_tenant_id(), ${REPORT_TOPIC}, ${versionId}::uuid,
               NULL, now() + make_interval(hours => ${TRY_HOURS})
         WHERE NOT EXISTS (SELECT 1 FROM app.outbox o
                            WHERE o.topic = ${REPORT_TOPIC} AND o.ref_id = ${versionId}
                              AND o.processed_at IS NULL)`,
  );
}

/** One person at a time for each visit. The next one sees what the first issued. */
const takeTurn = (tx: TenantDb, visitId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('report ' || ${visitId}, 0))`);

const newest = async (tx: TenantDb, visitId: string) =>
  (
    await rows(
      tx,
      sql`SELECT r.id, v.interim
            FROM app.reports r
            LEFT JOIN LATERAL (
              SELECT x.interim FROM app.report_versions x
               WHERE x.tenant_id = r.tenant_id AND x.report_id = r.id
               ORDER BY x.version_no DESC LIMIT 1) v ON true
           WHERE r.visit_id = ${visitId}`,
    )
  )[0];

async function addVersion(tx: TenantDb, visitId: string, codes: CheckCodes): Promise<void> {
  let reportId = (await newest(tx, visitId))?.['id'] as string | undefined;
  if (reportId === undefined) {
    reportId = randomUUID();
    await tx.execute(
      sql`INSERT INTO app.reports (id, tenant_id, visit_id, report_number)
          VALUES (${reportId}, app.current_tenant_id(), ${visitId}, ${await nextNumber(tx, 'report')})`,
    );
  }
  const id = randomUUID();
  // The number, what it says, who and when are the database's to say.
  const [made] = await rows(
    tx,
    sql`INSERT INTO app.report_versions (id, tenant_id, report_id, version_no, interim, amended,
                                         snapshot, check_hash, issued_by)
        VALUES (${id}, app.current_tenant_id(), ${reportId}, 1, false, false, '{}',
                ${checkHash(codes.codeOf(id))}, app.current_user_id())
        RETURNING interim`,
  );
  await askForPdf(tx, id);
  // W-05: the booking is done once nothing is left to come.
  if (made?.['interim'] === false) {
    await tx.execute(
      sql`UPDATE app.bookings b
             SET status = 'completed', version = b.version + 1, updated_at = now()
            FROM app.visits v
           WHERE v.id = ${visitId} AND b.tenant_id = v.tenant_id AND b.id = v.booking_id
             AND b.status = 'arrived'`,
    );
  }
}

/** Only a verified lab issues reports (D-02, REQ-REP-07). The database refuses it too. */
async function mayIssue(tx: TenantDb): Promise<boolean> {
  const [lab] = await rows(tx, sql`SELECT t.status::text AS status FROM app.tenants t`);
  return lab?.['status'] === 'active';
}

/**
 * Results of this visit just went out: the report gets a new version. Call it in the
 * transaction that let them out. A lab that isn't verified yet gets none.
 */
export async function issueReport(
  tx: TenantDb,
  visitId: string,
  codes: CheckCodes,
): Promise<boolean> {
  if (!(await mayIssue(tx))) return false;
  await takeTurn(tx, visitId);
  await addVersion(tx, visitId, codes);
  return true;
}

/**
 * An order of this visit was cancelled. If its report was interim only because of
 * that order, nothing else would ever finish it. So this does.
 */
export async function finishReport(
  tx: TenantDb,
  orderId: string,
  codes: CheckCodes,
): Promise<boolean> {
  const [order] = await rows(tx, sql`SELECT o.visit_id FROM app.orders o WHERE o.id = ${orderId}`);
  if (!order || !(await mayIssue(tx))) return false;
  const visitId = order['visit_id'] as string;
  await takeTurn(tx, visitId);
  if ((await newest(tx, visitId))?.['interim'] !== true) return false;
  const [now] = await rows(
    tx,
    sql`SELECT jsonb_array_length(s -> 'waiting') AS waiting FROM app.report_snapshot(${visitId}) s`,
  );
  if (now?.['waiting'] !== 0) return false;
  await addVersion(tx, visitId, codes);
  return true;
}

export interface IssuedVersion {
  readonly id: string;
  readonly version: number;
  readonly issuedAt: Date;
  readonly interim: boolean;
  readonly amended: boolean;
  /** The PDF is there. */
  readonly ready: boolean;
  /** Who approved, or the designated Doctor. */
  readonly approvedBy: readonly string[];
  readonly changes: readonly { readonly test: string; readonly reason: string }[];
}
export interface IssuedReport {
  readonly number: string;
  /** Newest first. */
  readonly versions: readonly IssuedVersion[];
}

/** The reports of these visits, by visit. A visit without one is not in it. */
async function reportsOf(
  tx: TenantDb,
  visitIds: readonly string[],
): Promise<ReadonlyMap<string, IssuedReport>> {
  if (visitIds.length === 0) return new Map();
  const found = await rows(
    tx,
    sql`SELECT r.visit_id, r.report_number, v.id, v.version_no, v.issued_at, v.interim, v.amended,
               v.file_id IS NOT NULL AS ready,
               (SELECT jsonb_agg(DISTINCT t #>> '{approvedBy,name}')
                  FROM jsonb_array_elements(v.snapshot -> 'tests') t) AS approved_by,
               CASE WHEN v.amended THEN (
                 SELECT jsonb_agg(jsonb_build_object('test', t.e ->> 'name', 'reason', t.e ->> 'reason')
                                  ORDER BY t.place)
                   FROM jsonb_array_elements(v.snapshot -> 'tests') WITH ORDINALITY t(e, place)
                  WHERE t.e ->> 'reason' IS NOT NULL) END AS changes
          FROM app.reports r
          JOIN app.report_versions v ON v.tenant_id = r.tenant_id AND v.report_id = r.id
         WHERE r.visit_id IN (${sql.join(
           visitIds.map((v) => sql`${v}::uuid`),
           sql`, `,
         )})
         ORDER BY r.visit_id, v.version_no DESC`,
  );
  const reports = new Map<string, { number: string; versions: IssuedVersion[] }>();
  for (const r of found) {
    const visitId = r['visit_id'] as string;
    const report = reports.get(visitId) ?? { number: r['report_number'] as string, versions: [] };
    reports.set(visitId, report);
    report.versions.push({
      id: r['id'] as string,
      version: r['version_no'] as number,
      issuedAt: time(r['issued_at']),
      interim: r['interim'] === true,
      amended: r['amended'] === true,
      ready: r['ready'] === true,
      approvedBy: (r['approved_by'] ?? []) as string[],
      changes: (r['changes'] ?? []) as IssuedVersion['changes'],
    });
  }
  return reports;
}

/** null: nothing of this visit was reported yet. */
export const visitReport = async (tx: TenantDb, visitId: string): Promise<IssuedReport | null> =>
  (await reportsOf(tx, [visitId])).get(visitId) ?? null;

export interface ArchiveSearch {
  readonly term: string;
  readonly status: string | null;
  readonly released:
    | { readonly kind: 'last'; readonly days: number }
    | { readonly kind: 'between'; readonly from: string; readonly to: string }
    | null;
  readonly payment: string | null;
  readonly page: number;
}
export interface ArchiveRow {
  readonly visitId: string;
  readonly visitNumber: string;
  readonly patient: {
    readonly id: string;
    readonly patientNumber: string;
    readonly fullName: string;
  };
  readonly tests: readonly string[];
  readonly status: string;
  readonly report: IssuedReport | null;
}

/** One row for each visit with something ordered, the newest first (REQ-REP-01). No result. */
export async function searchReports(
  tx: TenantDb,
  search: ArchiveSearch,
  perPage: number,
): Promise<{ readonly found: readonly ArchiveRow[]; readonly total: number }> {
  const words = search.term.split(/\s+/).filter(Boolean);
  const { released } = search;
  const where = [
    // Every order cancelled before anything went out: nothing to report.
    sql`(last.issued_at IS NOT NULL OR t.tests > 0)`,
  ];
  if (words.length > 0) {
    where.push(
      sql`(${sql.join(
        words.map((w) => sql`strpos(p.search_name, app.search_text(${w})) > 0`),
        sql` AND `,
      )} OR strpos(p.patient_number, upper(${search.term})) > 0
         OR strpos(r.report_number, upper(${search.term})) > 0)`,
    );
  }
  if (search.payment !== null) where.push(sql`v.payment_mode = ${search.payment}`);
  if (released?.kind === 'last') {
    where.push(sql`last.issued_at >= ${start(sql`${TODAY} - ${released.days - 1}::int`)}`);
  }
  if (released?.kind === 'between') {
    where.push(sql`last.issued_at >= ${start(sql`${released.from}::date`)}
      AND last.issued_at < ${start(sql`${released.to}::date + 1`)}`);
  }
  const visits = sql`
    SELECT v.id, v.visit_number, p.id AS patient_id, p.patient_number, p.full_name,
           coalesce(last.issued_at, v.opened_at) AS newest,
           CASE WHEN last.amended THEN 'amended'
                WHEN last.issued_at IS NOT NULL THEN 'released'
                WHEN t.returned THEN 'sent_back'
                WHEN t.waiting THEN 'waiting'
                ELSE 'not_released' END AS status
      FROM app.visits v
      JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
      LEFT JOIN app.reports r ON r.tenant_id = v.tenant_id AND r.visit_id = v.id
      LEFT JOIN LATERAL (
        SELECT max(x.issued_at) AS issued_at, bool_or(x.amended) AS amended
          FROM app.report_versions x
         WHERE x.tenant_id = r.tenant_id AND x.report_id = r.id) last ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS tests, bool_or(t.stage = 'returned') AS returned,
               bool_or(t.stage NOT IN ('pending', 'returned', 'released')) AS waiting
          FROM ${LIVE} WHERE o.tenant_id = v.tenant_id AND o.visit_id = v.id) t ON true
     WHERE ${sql.join(where, sql` AND `)}`;
  const only = search.status === null ? sql`true` : sql`f.status = ${search.status}`;
  const [count] = await rows(tx, sql`SELECT count(*)::int AS n FROM (${visits}) f WHERE ${only}`);
  const found = await rows(
    tx,
    sql`SELECT f.*,
               (SELECT jsonb_agg(t.snapshot ->> 'name' ORDER BY o.sort_order, t.sort_order)
                  FROM ${LIVE} WHERE o.visit_id = f.id) AS tests
          FROM (${visits}) f WHERE ${only}
         ORDER BY f.newest DESC, f.id
         LIMIT ${perPage} OFFSET ${(search.page - 1) * perPage}`,
  );
  const reports = await reportsOf(
    tx,
    found.map((r) => r['id'] as string),
  );
  return {
    total: (count?.['n'] ?? 0) as number,
    found: found.map((r) => ({
      visitId: r['id'] as string,
      visitNumber: r['visit_number'] as string,
      patient: {
        id: r['patient_id'] as string,
        patientNumber: r['patient_number'] as string,
        fullName: r['full_name'] as string,
      },
      tests: (r['tests'] ?? []) as string[],
      status: r['status'] as string,
      report: reports.get(r['id'] as string) ?? null,
    })),
  };
}

/**
 * The PDF of one version. missing: no such version in this lab. preparing: the worker
 * makes it now. If it gave up before, this asks again.
 */
export async function reportFile(
  tx: TenantDb,
  versionId: string,
): Promise<{ readonly fileId: string } | 'preparing' | 'missing'> {
  const [r] = await rows(
    tx,
    sql`SELECT v.file_id FROM app.report_versions v WHERE v.id = ${versionId}`,
  );
  if (!r) return 'missing';
  if (r['file_id'] !== null) return { fileId: r['file_id'] as string };
  await askForPdf(tx, versionId);
  return 'preparing';
}

export const isIssued = async (tx: TenantDb, versionId: string): Promise<boolean> =>
  (await rows(tx, sql`SELECT 1 FROM app.report_versions v WHERE v.id = ${versionId}`)).length > 0;

/**
 * Worker only: what to print, as the database wrote it. null: not in this lab. Locked
 * until the transaction ends, so two jobs can't both make it.
 */
export async function versionToPrint(tx: TenantDb, versionId: string) {
  const [r] = await rows(
    tx,
    sql`SELECT r.report_number, v.version_no, v.issued_at, v.amended, v.snapshot,
               v.file_id IS NOT NULL AS ready
          FROM app.report_versions v
          JOIN app.reports r ON r.tenant_id = v.tenant_id AND r.id = v.report_id
         WHERE v.id = ${versionId}
           FOR UPDATE OF v`,
  );
  return r
    ? {
        number: r['report_number'] as string,
        version: r['version_no'] as number,
        issuedAt: time(r['issued_at']),
        amended: r['amended'] === true,
        snapshot: r['snapshot'],
        ready: r['ready'] === true,
      }
    : null;
}

/** Worker only: adds the PDF, once. */
export async function addReportFile(
  tx: TenantDb,
  versionId: string,
  fileId: string,
): Promise<void> {
  await tx.execute(
    sql`UPDATE app.report_versions SET file_id = ${fileId} WHERE id = ${versionId} AND file_id IS NULL`,
  );
}
