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

/** The most a signature picture may weigh before we clean it (A-01). */
export const SIGNATURE_MAX_BYTES = 1024 * 1024;
const BASE64_MAX = Math.ceil(SIGNATURE_MAX_BYTES / 3) * 4;

const MySignature = z.strictObject({
  /** How the person is named on this lab's reports. A Lab Admin sets these. */
  name: z.string(),
  title: z.string().nullable(),
  registrationNumber: z.string().nullable(),
  signature: z
    .strictObject({
      /** A data: URL of a PNG, for an <img>. */
      image: z.string(),
      uploadedAt: z.iso.datetime(),
    })
    .nullable(),
});

export const getMySignature = defineRoute({
  id: 'getMySignature',
  method: 'GET',
  path: '/labs/:labId/me/signature',
  summary: "The signed-in person's own signature in this lab. Nobody else can ask for it.",
  access: { kind: 'lab', permission: 'profile.self' },
  response: MySignature,
});

export const setMySignature = defineRoute({
  id: 'setMySignature',
  method: 'PUT',
  path: '/labs/:labId/me/signature',
  summary:
    'Adds or replaces your own signature in this lab: a PNG or JPEG up to 1 MB, in base64. It is made into a new trimmed PNG. Needs a fresh code when two-step sign in is on, and sends an email (SEC-C-63). Released reports keep the old one (REQ-ACC-19).',
  access: { kind: 'lab', permission: 'profile.self' },
  body: z.strictObject({
    image: z
      .string()
      .min(1)
      .max(BASE64_MAX)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }),
  maxBodyBytes: BASE64_MAX + 1024,
  response: MySignature,
});

export const removeMySignature = defineRoute({
  id: 'removeMySignature',
  method: 'DELETE',
  path: '/labs/:labId/me/signature',
  summary:
    'New reports stop carrying your signature. Released reports keep it. Needs a fresh code when two-step sign in is on, and sends an email (SEC-C-63).',
  access: { kind: 'lab', permission: 'profile.self' },
  status: 204,
  response: z.null(),
});

export const FILE_ROUTES = [
  downloadFile,
  getMySignature,
  setMySignature,
  removeMySignature,
] as const;
