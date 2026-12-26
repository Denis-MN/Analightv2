// File downloads (P0-09, REQ-TEN-05). Contract in @labflow/contracts (files.ts).
import type { FastifyInstance } from 'fastify';
import {
  downloadFile,
  FILE_DOWNLOAD_PERMISSION,
  FILE_KINDS,
  getMySignature,
  removeMySignature,
  setMySignature,
  type FileKind,
} from '@labflow/contracts';
import { files, tenancy, type TenantDb } from '@labflow/db';
import { downloadLink, storeFile } from '../files/files.js';
import { cleanSignature, SignatureRefusedError } from '../files/signature.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import { type addRoute, type RouteDeps } from '../http/routes.js';

/** Files are kept for ever, so one person can't fill the storage. */
export const SIGNATURES_PER_DAY = 20;

const SIGNATURE_MESSAGES = {
  too_big: 'Choose a PNG or JPG under 1 MB.',
  not_an_image: 'Choose a PNG or JPG under 1 MB.',
  blank: "We can't see a signature in this picture. Use dark ink on white.",
} as const;

const isKind = (k: string): k is FileKind => (FILE_KINDS as readonly string[]).includes(k);

export function registerFileRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  storage: FileStorage,
  add: typeof addRoute,
): void {
  add(app, deps, downloadFile, async ({ db, lab, params }) => {
    const file = await files.getFile(db, params.fileId);
    const needs = file && isKind(file.kind) ? FILE_DOWNLOAD_PERMISSION[file.kind] : null;
    // Missing, another lab's, or not allowed: the same answer.
    if (!file || !needs || !lab.permissions.has(needs)) throw new AppError('NOT_FOUND');
    const link = downloadLink(storage, lab.labId, file);
    await files.recordDownload(db, file.id, file.kind);
    return { url: link.url, expiresAt: link.expiresAt.toISOString() };
  });

  // Your own signature in this lab (P1-01b, REQ-ACC-19). The picture goes to its
  // owner inside the answer, never as a link, and to nobody else.
  const mine = async (db: TenantDb, membershipId: string, labId: string) => {
    const own = await tenancy.getMember(db, membershipId);
    if (!own) throw new AppError('NOT_FOUND');
    const found = await files.ownSignature(db);
    const bytes = found
      ? await storage.get({ tenantId: labId, key: found.file.storageKey })
      : new Uint8Array();
    return {
      name: own.displayName ?? own.fullName,
      title: own.title,
      registrationNumber: own.registrationNumber,
      signature: found
        ? {
            image: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`,
            uploadedAt: found.uploadedAt.toISOString(),
          }
        : null,
    };
  };

  add(app, deps, getMySignature, ({ db, lab }) => mine(db, lab.membershipId, lab.labId));

  add(app, deps, setMySignature, async ({ db, lab, body }) => {
    if ((await files.signaturesToday(db)) >= SIGNATURES_PER_DAY) {
      throw new AppError('RATE_LIMITED', undefined, { retryAfter: 3600 });
    }
    let bytes: Uint8Array;
    try {
      bytes = await cleanSignature(Buffer.from(body.image, 'base64'));
    } catch (error) {
      if (!(error instanceof SignatureRefusedError)) throw error;
      throw new AppError('VALIDATION_FAILED', [
        {
          pointer: '/body/image',
          code: error.problem,
          message: SIGNATURE_MESSAGES[error.problem],
        },
      ]);
    }
    const file = await storeFile(db, storage, { tenantId: lab.labId, kind: 'signature', bytes });
    await files.setOwnSignature(db, file.id);
    return mine(db, lab.membershipId, lab.labId);
  });

  add(app, deps, removeMySignature, async ({ db }) => {
    await files.setOwnSignature(db, null);
    return null;
  });
}
