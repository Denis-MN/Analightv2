// The PDF of an invoice, a patient's or a provider's (W-16). REQ-FIN-08, REQ-PRV-05, D-02.
import type { downloadInvoice, ResponseOf } from '@labflow/contracts';
import { files, invoiceDocuments, type TenantDb } from '@labflow/db';
import { downloadLink } from '../files/files.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';

export async function pdfLinkOf(
  db: TenantDb,
  storage: FileStorage,
  { labId }: { readonly labId: string },
  kind: 'patient' | 'provider',
  invoiceId: string,
  use: 'save' | 'print',
): Promise<ResponseOf<typeof downloadInvoice>> {
  const found = await invoiceDocuments.invoiceFile(db, kind, invoiceId);
  if (found === 'missing') throw new AppError('NOT_FOUND');
  if (found === 'not_active') throw new AppError('LAB_NOT_VERIFIED');
  if (found === 'preparing') return { state: 'preparing' };
  const file = await files.getFile(db, found.fileId);
  if (!file) throw new AppError('NOT_FOUND');
  const link = downloadLink(storage, labId, file, use);
  await files.recordDownload(db, file.id, file.kind);
  return { state: 'ready', url: link.url, expiresAt: link.expiresAt.toISOString() };
}
