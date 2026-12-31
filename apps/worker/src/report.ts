// Makes the PDF of one issued report version (P1-11b, ADR-011, REQ-REP-01 to 04,
// security/48, security/49).
//
// What it prints was written by the database when the version was issued. This reads
// that, the signatures and the logo it names, and nothing else. It adds the file once.
// A crash between storing and COMMIT leaves a file nobody can reach, which the sweep
// clears. The next try makes the same PDF again.
import { randomUUID } from 'node:crypto';
import { files, reports, type CheckCodes, type TenantDb } from '@labflow/db';
import { finishOutbox, lockOutbox, type Outcome, type WorkerDatabase } from '@labflow/db/worker';
import {
  drawPdf,
  filesOf,
  layOutReport,
  pictureSize,
  reportFrom,
  type Snapshot,
} from '@labflow/pdf';
import { s3Request, sha256Hex, StorageError, type S3Options } from '@labflow/storage';
import { JobRefused } from './refused.js';
import type { JobPayload } from './topics.js';

export interface ReportDeps {
  readonly labs: WorkerDatabase;
  /** The files bucket, with a key that reads signatures and logos and writes reports. */
  readonly storage: S3Options;
  readonly codes: CheckCodes;
}

const PDF = 'application/pdf';
const MOST_BYTES = 5 * 1024 * 1024;
/** The row is locked meanwhile, so nothing here may wait long. */
const STORAGE_MS = 5000;

async function readPicture(storage: S3Options, file: files.FileRecord): Promise<Uint8Array> {
  const response = await s3Request(storage, { method: 'GET', key: file.storageKey });
  if (!response.ok) {
    await response.body?.cancel();
    throw new StorageError(`object storage has no such file (${String(response.status)})`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Someone else's signature on a report would be worse than no report.
  if (sha256Hex(bytes) !== file.sha256) throw new StorageError('a picture is not as recorded');
  return bytes;
}

async function pictures(
  db: TenantDb,
  storage: S3Options,
  ids: readonly string[],
): Promise<Map<string, Uint8Array>> {
  const found = new Map<string, Uint8Array>();
  for (const id of ids) {
    const file = await files.getFile(db, id);
    if (file?.kind !== 'signature' && file?.kind !== 'logo') {
      throw new StorageError('a picture of the report is missing');
    }
    found.set(id, await readPicture(storage, file));
  }
  return found;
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
  if (pdf.length > MOST_BYTES) throw new Error('the report is too large');
  const id = randomUUID();
  const month = new Date().toISOString().slice(0, 7).replace('-', '/');
  const storageKey = `tenants/${tenantId}/report_pdf/${month}/${id}.pdf`;
  const put = await s3Request(storage, {
    method: 'PUT',
    key: storageKey,
    headers: { 'content-type': PDF },
    body: pdf,
  });
  await put.body?.cancel();
  if (!put.ok) throw new StorageError(`object storage refused the file (${String(put.status)})`);
  await files.insertFile(db, {
    id,
    kind: 'report_pdf',
    storageKey,
    mimeType: PDF,
    sizeBytes: pdf.length,
    sha256: sha256Hex(pdf),
  });
  await reports.addReportFile(db, versionId, id);
}

export async function renderReport(
  deps: ReportDeps,
  job: JobPayload,
  jobId: string,
): Promise<Outcome | null> {
  if (!('tenantId' in job)) throw new JobRefused('WRONG_QUEUE');
  const { tenantId, outboxId, topic } = job;
  return deps.labs.withLabJob({ tenantId, jobId }, async (db) => {
    const row = await lockOutbox(db, outboxId, topic);
    if (!row) throw new JobRefused('OUTBOX_NOT_FOUND');
    if (row.finished) return null;
    let outcome: Outcome = 'expired';
    if (!row.expired) {
      const version = await reports.versionToPrint(db, row.refId);
      if (!version) throw new JobRefused('REPORT_NOT_FOUND');
      if (!version.ready) await makePdf(db, deps, tenantId, row.refId, version);
      outcome = 'done';
    }
    await finishOutbox(db, outboxId, topic, outcome);
    return outcome;
  });
}

/** It won't run again. The next person who asks for the PDF starts a new job. */
export async function giveUpReport(
  { labs }: Pick<ReportDeps, 'labs'>,
  job: JobPayload,
  jobId: string,
): Promise<void> {
  if (!('tenantId' in job)) return;
  await labs.withLabJob({ tenantId: job.tenantId, jobId }, (db) =>
    finishOutbox(db, job.outboxId, job.topic, 'gave_up'),
  );
}
