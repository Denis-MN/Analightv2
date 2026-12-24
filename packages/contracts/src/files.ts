// Files (P0-09, REQ-TEN-05, ADR-016, architecture/05 layer 8).
import { z } from 'zod';
import type { Permission } from './permissions.js';
import { defineRoute } from './routes.js';

export const FILE_KINDS = [
  'report_pdf',
  'invoice_pdf',
  'signature',
  'logo',
  'licence_certificate',
  'export',
] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/** Download links stop working after this many seconds (REQ-TEN-05). */
export const FILE_LINK_SECONDS = 60;

/**
 * What a member needs to get a download link for each kind. Null: nobody gets
 * a link this way. Signatures are only drawn into reports, licence
 * certificates are only shown as images (SEC-B-33), and exports need their own
 * route with fresh MFA. A new kind has to be added here, or it doesn't compile.
 */
export const FILE_DOWNLOAD_PERMISSION: Readonly<Record<FileKind, Permission | null>> = {
  report_pdf: 'reports.download',
  invoice_pdf: 'billing.read',
  signature: null,
  logo: 'profile.self',
  licence_certificate: null,
  export: null,
};

export const downloadFile = defineRoute({
  id: 'downloadFile',
  method: 'GET',
  path: '/labs/:labId/files/:fileId/download',
  summary:
    "A private link to one file, valid for 60 seconds. The permission depends on the kind of file. A file the caller may not have looks the same as one that doesn't exist (REQ-TEN-05).",
  access: { kind: 'lab', permission: 'profile.self' },
  response: z.strictObject({ url: z.url(), expiresAt: z.iso.datetime() }),
});

export const FILE_ROUTES = [downloadFile] as const;
