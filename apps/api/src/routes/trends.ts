// One test of one patient over time (P1-14). REQ-LAB-13, REQ-ACC-23.
import type { FastifyInstance } from 'fastify';
import {
  exportTrend,
  getTrend,
  listPatientTests,
  TREND_EXPORTS_MOST,
  TREND_POINTS_MOST,
  type ResponseOf,
} from '@labflow/contracts';
import { exportWait, recordExport, trends } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';

type Point = ResponseOf<typeof getTrend>['points'][number];

/** What the chart draws. An age group that gives the same limits is no change, nor is 4 for 4.0. */
const limits = ({ range }: trends.TrendPoint): string =>
  JSON.stringify([range?.low, range?.high].map((l) => (l ? Number(l) : null)));

export function registerTrendRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  add: typeof addRoute,
): void {
  add(app, deps, listPatientTests, async ({ db, params: { patientId } }) => {
    const data = await trends.patientTests(db, patientId);
    if (data === null) throw new AppError('NOT_FOUND');
    return { data };
  });

  add(app, deps, getTrend, async ({ db, params: { patientId, testId }, query }) => {
    const tests = await trends.patientTests(db, patientId);
    const known = tests?.find((t) => t.id === testId);
    if (!known) throw new AppError('NOT_FOUND');
    const { id, code, name, kind, unit } = known;
    const found = await trends.trend(db, patientId, testId, query.from ?? null, TREND_POINTS_MOST);
    const oldestFirst = found.slice(0, TREND_POINTS_MOST).reverse();
    const points = oldestFirst.map((p, i): Point => {
      const before = oldestFirst[i - 1];
      return {
        ...p,
        flag: p.flag as Point['flag'],
        changed: [
          ...(before && before.unit !== p.unit ? (['unit'] as const) : []),
          ...(before && limits(before) !== limits(p) ? (['range'] as const) : []),
        ],
      };
    });
    return { test: { id, code, name, kind, unit }, more: found.length > TREND_POINTS_MOST, points };
  });

  add(app, deps, exportTrend, async ({ db, params: { patientId, testId }, body }) => {
    const facts = await trends.exportFacts(db, patientId);
    if (!facts) throw new AppError('NOT_FOUND');
    // Nothing with the lab's name on it leaves before it is verified (D-02).
    if (!facts.active) throw new AppError('LAB_NOT_VERIFIED');
    const wait = await exportWait(db, TREND_EXPORTS_MOST);
    if (wait > 0) throw new AppError('RATE_LIMITED', undefined, { retryAfter: wait });
    const found = await trends.trend(db, patientId, testId, body.from, TREND_POINTS_MOST);
    if (found.length === 0) throw new AppError('NOT_FOUND');
    await recordExport(db, {
      action: 'export.trend',
      entityType: 'patients',
      entityId: patientId,
      counts: {
        testId,
        format: body.format,
        from: body.from,
        results: Math.min(found.length, TREND_POINTS_MOST),
      },
    });
    const { lab, patientNumber, exported } = facts;
    return { lab, patientNumber, exported };
  });
}
