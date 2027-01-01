// Makes the PDF of one issued report version (P1-11b, ADR-011, REQ-REP-01 to 04,
// security/48, security/49).
//
// What it prints was written by the database when the version was issued. This reads
// that, the signatures and the logo it names, and nothing else. It adds the file once.
// A crash between storing and COMMIT leaves a file nobody can reach, which the sweep
// clears. The next try makes the same PDF again.
import { reports, type CheckCodes, type TenantDb } from '@labflow/db';
import type { Outcome, WorkerDatabase } from '@labflow/db/worker';
import {
  drawPdf,
  filesOf,
  layOutReport,
  pictureSize,
  reportFrom,
  type Snapshot,
} from '@labflow/pdf';
import type { S3Options } from '@labflow/storage';
import { pictures, renderPdf, STORAGE_MS, storePdf } from './pdf.js';
import { JobRefused } from './refused.js';
import type { JobPayload } from './topics.js';

export interface ReportDeps {
  readonly labs: WorkerDatabase;
  /** The files bucket, with a key that reads signatures and logos and writes PDFs. */
  readonly storage: S3Options;
  readonly codes: CheckCodes;
}

async function makePdf(
  db: TenantDb,
  deps: ReportDeps,
  tenantId: string,
  versionId: string,
  version: NonNullable<Awaited<ReturnType<typeof reports.versionToPrint>>>,
): Promise<void> {
  const storage = { ...deps.storage, timeoutMs: STORAGE_MS };
  const snapshot = version.snapshot as Snapshot;
  const drawn = await pictures(db, storage, filesOf(snapshot));
  const report = reportFrom(snapshot, {
    number: version.number,
    version: version.version,
    amended: version.amended,
    checkUrl: deps.codes.linkOf(versionId),
    sizes: new Map([...drawn].map(([id, bytes]) => [id, pictureSize(bytes)])),
  });
  const pdf = await drawPdf(layOutReport(report), {
    // No patient's name: a reader shows this as the window's title.
    title: `Report ${version.number}, version ${String(version.version)}`,
    author: snapshot.lab.name,
    made: version.issuedAt,
    pictures: drawn,
  });
  const id = await storePdf(db, storage, tenantId, 'report_pdf', pdf);
  await reports.addReportFile(db, versionId, id);
}

export const renderReport = (
  deps: ReportDeps,
  job: JobPayload,
  jobId: string,
): Promise<Outcome | null> =>
  renderPdf(deps.labs, job, jobId, async (db, tenantId, versionId) => {
    const version = await reports.versionToPrint(db, versionId);
    if (!version) throw new JobRefused('REPORT_NOT_FOUND');
    if (!version.ready) await makePdf(db, deps, tenantId, versionId, version);
  });
