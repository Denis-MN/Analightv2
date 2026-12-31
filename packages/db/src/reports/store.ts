// Issued reports (P1-11b, migration 0036). REQ-REP-01, REQ-REP-04, REQ-REP-06,
// REQ-LAB-10, D-02, D-119. Every function takes the TenantDb of a withTenant()
// transaction. What a version says is written by the database, not here.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { rows, time } from '../results/parts.js';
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

/** null: nothing of this visit was reported yet. */
export async function visitReport(tx: TenantDb, visitId: string): Promise<IssuedReport | null> {
  const found = await rows(
    tx,
    sql`SELECT r.report_number, v.id, v.version_no, v.issued_at, v.interim, v.amended,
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
         WHERE r.visit_id = ${visitId}
         ORDER BY v.version_no DESC`,
  );
  const [first] = found;
  if (!first) return null;
  return {
    number: first['report_number'] as string,
    versions: found.map((r) => ({
      id: r['id'] as string,
      version: r['version_no'] as number,
      issuedAt: time(r['issued_at']),
      interim: r['interim'] === true,
      amended: r['amended'] === true,
      ready: r['ready'] === true,
      approvedBy: (r['approved_by'] ?? []) as string[],
      changes: (r['changes'] ?? []) as IssuedVersion['changes'],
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
