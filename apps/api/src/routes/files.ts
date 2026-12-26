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
import { PictureRefusedError, type PictureProblem, type Pictures } from '../pictures/client.js';
import type { FileStorage } from '../files/storage.js';
import type { EmailQueue } from '../identity/email.js';
import { AppError } from '../http/errors.js';
import { isMfaFresh, type Session } from '../http/guards.js';
import { type addRoute, type RouteDeps } from '../http/routes.js';

/** Files are kept for ever, so one person can't fill the storage. */
export const SIGNATURES_PER_DAY = 20;

const SIGNATURE_MESSAGES: Readonly<Record<PictureProblem, string>> = {
  too_big: 'Choose a PNG or JPG under 1 MB.',
  not_an_image: 'Choose a PNG or JPG under 1 MB.',
  blank: "We can't see a signature in this picture. Use dark ink on white.",
  too_small: 'Choose a bigger picture.',
};

const isKind = (k: string): k is FileKind => (FILE_KINDS as readonly string[]).includes(k);

export function registerFileRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  storage: FileStorage,
  pictures: Pictures,
  email: EmailQueue,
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
  const person = async (db: TenantDb, membershipId: string) => {
    const own = await tenancy.getMember(db, membershipId);
    if (!own) throw new AppError('NOT_FOUND');
    return own;
  };
  const mine = async (db: TenantDb, membershipId: string, labId: string) => {
    const own = await person(db, membershipId);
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

  /**
   * It is drawn on clinical reports, so a stolen open session must not swap it
   * quietly (SEC-C-63): a fresh code when two-step is on, and always an email.
   */
  const confirmed = async (db: TenantDb, membershipId: string, session: Session) => {
    const own = await person(db, membershipId);
    if (own.mfaEnabled && !isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
    return own;
  };
  const tell = async (db: TenantDb, to: string, change: 'added' | 'replaced' | 'removed') => {
    const labName = (await tenancy.getLab(db))?.name;
    if (labName === undefined) throw new AppError('LAB_NOT_FOUND');
    const at = new Date().toISOString();
    await email.identityFromLab(db, { kind: 'signature_changed', to, at, labName, change });
  };

  add(app, deps, setMySignature, async ({ db, lab, session, body }) => {
    const own = await confirmed(db, lab.membershipId, session);
    if ((await files.signaturesToday(db)) >= SIGNATURES_PER_DAY) {
      throw new AppError('RATE_LIMITED', undefined, { retryAfter: 3600 });
    }
    let bytes: Uint8Array;
    try {
      bytes = await pictures.cleanSignature(Buffer.from(body.image, 'base64'));
    } catch (error) {
      if (!(error instanceof PictureRefusedError)) throw error;
      throw new AppError('VALIDATION_FAILED', [
        {
          pointer: '/body/image',
          code: error.problem,
          message: SIGNATURE_MESSAGES[error.problem],
        },
      ]);
    }
    const file = await storeFile(db, storage, { tenantId: lab.labId, kind: 'signature', bytes });
    const had = await files.ownSignature(db);
    await files.setOwnSignature(db, file.id);
    await tell(db, own.email, had ? 'replaced' : 'added');
    return mine(db, lab.membershipId, lab.labId);
  });

  add(app, deps, removeMySignature, async ({ db, lab, session }) => {
    const own = await confirmed(db, lab.membershipId, session);
    if (!(await files.ownSignature(db))) return null;
    await files.setOwnSignature(db, null);
    await tell(db, own.email, 'removed');
    return null;
  });
}
