// What making a report and an invoice PDF share (P1-11b, P1-12d, ADR-011).
import { randomUUID } from 'node:crypto';
import { files, type TenantDb } from '@labflow/db';
import { finishOutbox, lockOutbox, type Outcome, type WorkerDatabase } from '@labflow/db/worker';
import { s3Request, sha256Hex, StorageError, versionOf, type S3Options } from '@labflow/storage';
import { JobRefused } from './refused.js';
import type { JobPayload } from './topics.js';

const PDF = 'application/pdf';
const MOST_BYTES = 5 * 1024 * 1024;
/** The row is locked meanwhile, so nothing here may wait long. */
export const STORAGE_MS = 5000;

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

/** The pictures a PDF names, each with the bytes on record. */
export async function pictures(
  db: TenantDb,
  storage: S3Options,
  ids: readonly string[],
): Promise<Map<string, Uint8Array>> {
  const found = new Map<string, Uint8Array>();
  for (const id of ids) {
    const file = await files.getFile(db, id);
    if (file?.kind !== 'signature' && file?.kind !== 'logo') {
      throw new StorageError('a picture of the PDF is missing');
    }
    found.set(id, await readPicture(storage, file));
  }
  return found;
}

/** Stores a new PDF of the lab and gives its id. Nobody uploaded it. */
export async function storePdf(
  db: TenantDb,
  storage: S3Options,
  tenantId: string,
  kind: 'report_pdf' | 'invoice_pdf',
  pdf: Uint8Array,
): Promise<string> {
  if (pdf.length > MOST_BYTES) throw new Error('the PDF is too large');
  const id = randomUUID();
  const month = new Date().toISOString().slice(0, 7).replace('-', '/');
  const storageKey = `tenants/${tenantId}/${kind}/${month}/${id}.pdf`;
  const put = await s3Request(storage, {
    method: 'PUT',
    key: storageKey,
    headers: { 'content-type': PDF },
    body: pdf,
  });
  await put.body?.cancel();
  if (!put.ok) throw new StorageError(`object storage refused the file (${String(put.status)})`);
  // Without one, another file could take its place and nobody would know (SEC-C-81).
  const storageVersion = versionOf(put);
  if (storageVersion === null) throw new StorageError('the bucket keeps no versions');
  await files.insertFile(db, {
    id,
    kind,
    storageKey,
    mimeType: PDF,
    sizeBytes: pdf.length,
    sha256: sha256Hex(pdf),
    storageVersion,
  });
  return id;
}

/** One job of the lab it names: `make` runs once, while the outbox row is held. */
export async function renderPdf(
  labs: WorkerDatabase,
  job: JobPayload,
  jobId: string,
  make: (db: TenantDb, tenantId: string, refId: string) => Promise<void>,
): Promise<Outcome | null> {
  if (!('tenantId' in job)) throw new JobRefused('WRONG_QUEUE');
  const { tenantId, outboxId, topic } = job;
  return labs.withLabJob({ tenantId, jobId }, async (db) => {
    const row = await lockOutbox(db, outboxId, topic);
    if (!row) throw new JobRefused('OUTBOX_NOT_FOUND');
    if (row.finished) return null;
    const outcome: Outcome = row.expired ? 'expired' : 'done';
    if (!row.expired) await make(db, tenantId, row.refId);
    await finishOutbox(db, outboxId, topic, outcome);
    return outcome;
  });
}

/** It won't run again. The next person who asks for the PDF starts a new job. */
export async function giveUpPdf(
  labs: WorkerDatabase,
  job: JobPayload,
  jobId: string,
): Promise<void> {
  if (!('tenantId' in job)) return;
  await labs.withLabJob({ tenantId: job.tenantId, jobId }, (db) =>
    finishOutbox(db, job.outboxId, job.topic, 'gave_up'),
  );
}
