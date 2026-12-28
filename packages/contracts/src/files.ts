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
  'request_form',
] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/** Download links stop working after this many seconds (REQ-TEN-05). */
export const FILE_LINK_SECONDS = 60;

/**
 * What a member needs to get a download link for each kind. Null: nobody gets
 * a link this way. Signatures are only drawn into reports, licence
 * certificates and request forms are only shown as images (SEC-B-33), and exports need their own
 * route with fresh MFA. A new kind has to be added here, or it doesn't compile.
 */
export const FILE_DOWNLOAD_PERMISSION: Readonly<Record<FileKind, Permission | null>> = {
  report_pdf: 'reports.download',
  invoice_pdf: 'billing.read',
  signature: null,
  logo: 'profile.self',
  licence_certificate: null,
  export: null,
  request_form: null,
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
/** The same for a photo of a paper request. The browser makes it smaller first (D-105). */
export const REQUEST_FORM_MAX_BYTES = 1024 * 1024;
/** The same for a lab's logo, which must also be this wide to print well (REQ-SET-02). */
export const LOGO_MAX_BYTES = 1024 * 1024;
export const LOGO_MIN_WIDTH = 600;
const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;
/** A file on its way in, in base64. */
export const base64File = (maxBytes: number) =>
  z
    .string()
    .min(1)
    .max(base64Length(maxBytes))
    .regex(/^[A-Za-z0-9+/]+={0,2}$/);
/** A picture on its way in. */
export const pictureUpload = base64File(SIGNATURE_MAX_BYTES);
/** Room for one picture and a little text. */
export const PICTURE_BODY_BYTES = base64Length(SIGNATURE_MAX_BYTES) + 8192;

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
    image: pictureUpload,
  }),
  maxBodyBytes: PICTURE_BODY_BYTES,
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
