// Storing files and handing out download links (P0-09, REQ-TEN-05, ADR-016).
//
// storeFile() is the only way a file gets in. It picks the key itself, checks
// the bytes against what the kind allows and records the file in the caller's
// withTenant() transaction. Upload routes arrive with the features that need
// them (logo and signature re-encoding, certificates), each on top of this.
import { randomUUID } from 'node:crypto';
import { FILE_LINK_SECONDS, type FileKind } from '@labflow/contracts';
import { files, type FileRecord, type TenantDb } from '@labflow/db';
import { sha256Hex } from '@labflow/storage';
import type { FileStorage } from './storage.js';

const PDF = 'application/pdf';
const PNG = 'image/png';
const JPEG = 'image/jpeg';
type Mime = typeof PDF | typeof PNG | typeof JPEG;

const EXTENSION: Readonly<Record<Mime, string>> = { [PDF]: 'pdf', [PNG]: 'png', [JPEG]: 'jpg' };
const MB = 1024 * 1024;

/** What each kind may be. Null: nothing can store it yet. */
export const FILE_RULES: Readonly<
  Record<FileKind, { readonly types: readonly Mime[]; readonly maxBytes: number } | null>
> = {
  report_pdf: { types: [PDF], maxBytes: 5 * MB },
  invoice_pdf: { types: [PDF], maxBytes: 5 * MB },
  signature: { types: [PNG, JPEG], maxBytes: MB },
  logo: { types: [PNG, JPEG], maxBytes: MB },
  licence_certificate: { types: [PDF, PNG, JPEG], maxBytes: 5 * MB },
  export: null,
  // As the picture service makes it: always a JPEG.
  request_form: { types: [JPEG], maxBytes: 3 * MB },
};

/** Given out as a document, so always the version on record (SEC-C-81). */
const ISSUED: readonly FileKind[] = ['report_pdf', 'invoice_pdf'];

export class FileRefusedError extends Error {
  override readonly name = 'FileRefusedError';
}

/** The type the bytes really are, whatever a caller or a file name claims. */
export function sniff(bytes: Uint8Array): Mime | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return PDF;
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return PNG;
  if (starts(0xff, 0xd8, 0xff)) return JPEG;
  return null;
}

/**
 * Uploads first, then records. If the transaction rolls back, a private object
 * with no record is left behind, which nobody can reach. The other order could
 * leave a record pointing at nothing.
 */
export async function storeFile(
  db: TenantDb,
  storage: FileStorage,
  input: { readonly tenantId: string; readonly kind: FileKind; readonly bytes: Uint8Array },
): Promise<FileRecord> {
  const rule = FILE_RULES[input.kind];
  if (!rule) throw new FileRefusedError('this kind of file can not be stored yet');
  if (input.bytes.length === 0 || input.bytes.length > rule.maxBytes) {
    throw new FileRefusedError('file size not allowed');
  }
  const mimeType = sniff(input.bytes);
  if (!mimeType || !rule.types.includes(mimeType)) {
    throw new FileRefusedError('file type not allowed');
  }
  const id = randomUUID();
  const month = new Date().toISOString().slice(0, 7).replace('-', '/');
  const storageKey = `tenants/${input.tenantId}/${input.kind}/${month}/${id}.${EXTENSION[mimeType]}`;
  const version = await storage.put({
    tenantId: input.tenantId,
    key: storageKey,
    body: input.bytes,
    mimeType,
  });
  const record: FileRecord = {
    id,
    kind: input.kind,
    storageKey,
    mimeType,
    sizeBytes: input.bytes.length,
    sha256: sha256Hex(input.bytes),
    storageVersion: ISSUED.includes(input.kind) ? version : null,
  };
  await files.insertFile(db, record);
  return record;
}

/** What our own worker makes. Anything a person uploaded is only ever saved. */
const OPENS: readonly string[] = ['invoice_pdf'] satisfies FileKind[];

/** A 60 second link. The name says the kind and a short id, never who it is about. */
export function downloadLink(
  storage: FileStorage,
  tenantId: string,
  file: FileRecord,
  use: 'save' | 'print' = 'save',
) {
  if (use === 'print' && !OPENS.includes(file.kind)) {
    throw new FileRefusedError('this kind of file only downloads');
  }
  const extension = file.storageKey.slice(file.storageKey.lastIndexOf('.') + 1);
  return storage.signedDownload({
    tenantId,
    key: file.storageKey,
    mimeType: file.mimeType,
    filename: `${file.kind.replaceAll('_', '-')}-${file.id.slice(0, 8)}.${extension}`,
    expiresInSeconds: FILE_LINK_SECONDS,
    inline: use === 'print',
    version: file.storageVersion,
  });
}
