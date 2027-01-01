// One test of one patient over time (P1-14). REQ-LAB-13, REQ-ACC-23.
import type { FastifyInstance } from 'fastify';
import { getTrend, listPatientTests, TREND_POINTS_MOST, type ResponseOf } from '@labflow/contracts';
import { trends } from '@labflow/db';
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
}
