// The approval queue, and releasing without one (P1-10). REQ-LAB-07 to 09, REQ-LAB-15, REQ-SET-09. The
// lab's choice of steps is in lab-settings.ts.
import type { FastifyInstance } from 'fastify';
import {
  approveResults,
  APPROVALS_MOST,
  listApprovals,
  releaseResults,
  returnResults,
  type ErrorCode,
  type ResponseOf,
} from '@labflow/contracts';
import { approvals, reports, type CheckCodes } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, LabContext, RouteDeps } from '../http/routes.js';
import { visitView } from './results.js';

type QueueView = ResponseOf<typeof listApprovals>;

/** The steps this person's roles allow. */
export const may = ({ permissions }: LabContext): approvals.May => ({
  check: permissions.has('results.check'),
  approve: permissions.has('results.approve'),
});

const REFUSED: Readonly<Record<approvals.Refused, ErrorCode>> = {
  unknown: 'NOT_FOUND',
  changed: 'VERSION_CONFLICT',
  step: 'RESULT_STEP_CONFLICT',
  forbidden: 'FORBIDDEN',
  two_people: 'TWO_PEOPLE_RULE',
  unsigned: 'SIGNATURE_NEEDED',
};
const orThrow = (refused: approvals.Refused | null): null => {
  if (refused) throw new AppError(REFUSED[refused]);
  return null;
};

export function registerApprovalRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  codes: CheckCodes,
  add: typeof addRoute,
): void {
  add(app, deps, listApprovals, async ({ db, lab, query }) => {
    const found = await approvals.queue(db, query.status, may(lab), APPROVALS_MOST);
    const data = found.visits.slice(0, APPROVALS_MOST);
    await approvals.recordQueue(db, lab.labId, data.length);
    return {
      mode: found.mode,
      canSign: found.canSign,
      counts: found.counts,
      more: found.visits.length > APPROVALS_MOST,
      data: data.map((v) => ({
        ...visitView(v),
        since: v.since.toISOString(),
        unfinished: v.unfinished,
        tests: v.tests as QueueView['data'][number]['tests'],
      })),
    };
  });

  add(app, deps, approveResults, async ({ db, lab, params: { visitId }, body }) => {
    orThrow(await approvals.approve(db, visitId, body.step, body.tests, may(lab)));
    // The results and the report that carries them go out together, or neither does.
    if (body.step === 'approve') await reports.issueReport(db, visitId, codes);
    return null;
  });

  add(app, deps, releaseResults, async ({ db, params: { visitId }, body }) => {
    const refused = await approvals.release(db, visitId, body.tests);
    // Not this person's signature: the designated Doctor's.
    if (refused === 'unsigned') throw new AppError('DOCTOR_NOT_READY');
    orThrow(refused);
    await reports.issueReport(db, visitId, codes);
    return null;
  });

  add(app, deps, returnResults, async ({ db, lab, params: { visitId }, body }) =>
    orThrow(await approvals.sendBack(db, visitId, body.comment, body.tests, may(lab))),
  );
}
