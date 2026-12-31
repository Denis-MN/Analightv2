// Issued reports and the public check (P1-11b). REQ-REP-01, REQ-REP-04, REQ-REP-06,
// D-40, security/49. Issuing is in approvals.ts and visits.ts, with what causes it.
import type { FastifyInstance } from 'fastify';
import {
  CHECK_CODE,
  checkReport,
  downloadReport,
  getReportCheckLink,
  getVisitReport,
} from '@labflow/contracts';
import { checkHash, files, reports, visits } from '@labflow/db';
import { downloadLink } from '../files/files.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { IP_REPORT_CHECK, retryAfterSeconds, throttleKeys } from '../identity/throttle.js';
import type { IdentityDeps } from './auth.js';

export function registerReportRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  identity: IdentityDeps,
  storage: FileStorage,
  add: typeof addRoute,
): void {
  const tk = throttleKeys(identity.keys);

  add(app, deps, getVisitReport, async ({ db, params: { visitId } }) => {
    if (!(await visits.getVisit(db, visitId))) throw new AppError('NOT_FOUND');
    const found = await reports.visitReport(db, visitId);
    return {
      report: found && {
        number: found.number,
        versions: found.versions.map((v) => ({
          ...v,
          issuedAt: v.issuedAt.toISOString(),
          approvedBy: [...v.approvedBy],
          changes: [...v.changes],
        })),
      },
    };
  });

  add(app, deps, downloadReport, async ({ db, lab, params: { reportVersionId } }) => {
    const found = await reports.reportFile(db, reportVersionId);
    if (found === 'missing') throw new AppError('NOT_FOUND');
    if (found === 'preparing') return { state: 'preparing' as const };
    const file = await files.getFile(db, found.fileId);
    if (!file) throw new AppError('NOT_FOUND');
    const link = downloadLink(storage, lab.labId, file);
    await files.recordDownload(db, file.id, file.kind);
    return { state: 'ready' as const, url: link.url, expiresAt: link.expiresAt.toISOString() };
  });

  add(app, deps, getReportCheckLink, async ({ db, params: { reportVersionId } }) => {
    if (!(await reports.isIssued(db, reportVersionId))) throw new AppError('NOT_FOUND');
    return { url: identity.checkCodes.linkOf(reportVersionId) };
  });

  add(app, deps, checkReport, async ({ body, request }) => {
    const found = await deps.database.withIdentity(request.id, async (s) => {
      // Counted first, whatever the code looks like.
      const tries = await s.throttleHit(tk.ipReportCheck(request.ip), IP_REPORT_CHECK);
      const wait = retryAfterSeconds(tries.notBefore, new Date());
      return wait > 0
        ? { wait, report: null }
        : {
            wait,
            report: CHECK_CODE.test(body.code) ? await s.checkReport(checkHash(body.code)) : null,
          };
    });
    // After the count is saved: throwing inside would take it back.
    if (found.wait > 0) throw new AppError('RATE_LIMITED', undefined, { retryAfter: found.wait });
    if (!found.report) throw new AppError('NOT_FOUND');
    const { labName, labVerified, ...rest } = found.report;
    return { laboratory: labName, verified: labVerified, ...rest };
  });
}
