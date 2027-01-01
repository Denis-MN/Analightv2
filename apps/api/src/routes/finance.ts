// The Finance overview (P1-15a). REQ-DSH-02, W-13.
import type { FastifyInstance } from 'fastify';
import {
  FINANCE_DAYS,
  getFinanceOverview,
  OVERDUE_SHOWN,
  type ResponseOf,
} from '@labflow/contracts';
import { financeOverview } from '@labflow/db';
import type { addRoute, RouteDeps } from '../http/routes.js';

export function registerFinanceRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  add: typeof addRoute,
): void {
  add(app, deps, getFinanceOverview, async ({ db, lab }) => {
    const found = await financeOverview(db, FINANCE_DAYS, OVERDUE_SHOWN);
    // Financial analytics can be given to someone who may not see providers (REQ-ACC-24).
    const named = lab.permissions.has('providers.read');
    return {
      ...found,
      days: [...found.days],
      periods: [...found.periods] as ResponseOf<typeof getFinanceOverview>['periods'],
      overdue: {
        ...found.overdue,
        longest: found.overdue.longest.map((o) =>
          o.kind === 'provider' && !named ? { ...o, owedBy: null, providerId: null } : o,
        ),
      },
    };
  });
}
