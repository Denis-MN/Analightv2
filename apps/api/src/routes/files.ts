// File downloads (P0-09, REQ-TEN-05). Contract in @labflow/contracts (files.ts).
import type { FastifyInstance } from 'fastify';
import {
  downloadFile,
  FILE_DOWNLOAD_PERMISSION,
  FILE_KINDS,
  type FileKind,
} from '@labflow/contracts';
import { files } from '@labflow/db';
import { downloadLink } from '../files/files.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import { type addRoute, type RouteDeps } from '../http/routes.js';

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
}
