// Makes the PDF of one invoice document, a patient's (P1-12d) or a provider's (P1-13d).
// ADR-011, REQ-FIN-08, REQ-PRV-05.
//
// What it prints was written by the database when someone asked for it. This reads that
// and the logo it names, and nothing else. It adds the file once.
import { invoiceDocuments } from '@labflow/db';
import type { Outcome } from '@labflow/db/worker';
import {
  drawPdf,
  invoiceFiles,
  layOutInvoice,
  layOutProviderInvoice,
  pictureSize,
  type InvoiceSnapshot,
  type ProviderInvoiceSnapshot,
} from '@labflow/pdf';
import { pictures, renderPdf, STORAGE_MS, storePdf } from './pdf.js';
import { JobRefused } from './refused.js';
import type { ReportDeps } from './report.js';
import type { JobPayload } from './topics.js';

export const renderInvoice = (
  deps: Pick<ReportDeps, 'labs' | 'storage'>,
  job: JobPayload,
  jobId: string,
): Promise<Outcome | null> =>
  renderPdf(deps.labs, job, jobId, async (db, tenantId, documentId) => {
    const found = await invoiceDocuments.documentToPrint(db, documentId);
    if (!found) throw new JobRefused('INVOICE_NOT_FOUND');
    if (found.ready) return;
    const storage = { ...deps.storage, timeoutMs: STORAGE_MS };
    const snapshot = found.snapshot as InvoiceSnapshot | ProviderInvoiceSnapshot;
    const drawn = await pictures(db, storage, invoiceFiles(snapshot));
    const sizes = new Map([...drawn].map(([id, bytes]) => [id, pictureSize(bytes)]));
    const pdf = await drawPdf(
      'for' in snapshot ? layOutProviderInvoice(snapshot, sizes) : layOutInvoice(snapshot, sizes),
      {
        // No patient's name: a reader shows this as the window's title.
        title: `Invoice ${snapshot.number}`,
        author: snapshot.lab.name,
        made: found.madeAt,
        pictures: drawn,
      },
    );
    const id = await storePdf(db, storage, tenantId, 'invoice_pdf', pdf);
    await invoiceDocuments.addInvoiceFile(db, documentId, id);
  });
