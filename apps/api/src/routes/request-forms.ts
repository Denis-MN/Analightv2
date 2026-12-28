// The photo of a paper request (P1-08c). REQ-ORD-07, D-105, SEC-B-33, security/43.
// It came from outside the lab, so what was sent is never kept: the picture service
// makes a new picture of it, and only that is stored and shown.
import type { FastifyInstance } from 'fastify';
import {
  eraseRequestForm,
  getRequestForm,
  listRequestForms,
  removeRequestForm,
  setRequestForm,
} from '@labflow/contracts';
import { visits, type TenantDb } from '@labflow/db';
import { storeFile } from '../files/files.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { PictureRefusedError, type PictureProblem, type Pictures } from '../pictures/client.js';

/** Files are kept for ever, so one person can't fill the storage. */
export const REQUEST_FORMS_PER_DAY = 300;

const MESSAGES: Readonly<Record<PictureProblem, string>> = {
  too_big: 'This picture is too big. Take a new photo.',
  not_an_image: 'Choose a JPG or PNG.',
  blank: "We can't see anything in this picture. Take a new photo.",
  too_small: 'This picture is too small to read. Take a new photo.',
};

export function registerRequestFormRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  storage: FileStorage,
  pictures: Pictures,
  add: typeof addRoute,
): void {
  const visitOf = async (db: TenantDb, id: string): Promise<visits.Visit> => {
    const visit = await visits.getVisit(db, id);
    if (!visit) throw new AppError('NOT_FOUND');
    return visit;
  };

  add(app, deps, getRequestForm, async ({ db, lab, params: { visitId } }) => {
    // It can say why the tests were asked for. Finance has orders.read for the bill
    // and doesn't need that (REQ-ACC-23). The same answer as when there is none.
    if (!lab.permissions.has('orders.create') && !lab.permissions.has('results.read')) {
      throw new AppError('NOT_FOUND');
    }
    const file = await visits.requestForm(db, visitId);
    if (!file) throw new AppError('NOT_FOUND');
    const bytes = await storage.get({ tenantId: lab.labId, key: file.storageKey });
    return { image: `data:${file.mimeType};base64,${Buffer.from(bytes).toString('base64')}` };
  });

  add(app, deps, setRequestForm, async ({ db, lab, params: { visitId }, body }) => {
    await visitOf(db, visitId);
    if ((await visits.requestFormsToday(db)) >= REQUEST_FORMS_PER_DAY) {
      throw new AppError('RATE_LIMITED', undefined, { retryAfter: 3600 });
    }
    let bytes: Uint8Array;
    try {
      bytes = await pictures.cleanRequestForm(Buffer.from(body.image, 'base64'));
    } catch (error) {
      if (!(error instanceof PictureRefusedError)) throw error;
      const { problem } = error;
      throw new AppError('VALIDATION_FAILED', [
        { pointer: '/body/image', code: problem, message: MESSAGES[problem] },
      ]);
    }
    const file = await storeFile(db, storage, {
      tenantId: lab.labId,
      kind: 'request_form',
      bytes,
    });
    await visits.setRequestForm(db, visitId, file.id);
    return null;
  });

  add(app, deps, removeRequestForm, async ({ db, params: { visitId } }) => {
    await visitOf(db, visitId);
    await visits.setRequestForm(db, visitId, null);
    return null;
  });

  add(app, deps, listRequestForms, async ({ db, params: { visitId } }) => {
    await visitOf(db, visitId);
    const data = (await visits.requestForms(db, visitId)).map((f) => ({
      ...f,
      addedAt: f.addedAt.toISOString(),
      removedAt: f.removedAt?.toISOString() ?? null,
      erased: f.erased && { ...f.erased, at: f.erased.at.toISOString() },
    }));
    return { data };
  });

  // The API can't delete a file. The worker's erase job does, with its own key.
  add(app, deps, eraseRequestForm, async ({ db, params: { formId }, body }) => {
    if (!(await visits.eraseRequestForm(db, formId, body.reason))) throw new AppError('NOT_FOUND');
    return null;
  });
}
