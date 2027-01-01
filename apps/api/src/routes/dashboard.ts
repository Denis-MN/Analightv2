// The first page of a lab (P1-15b, P1-15c). REQ-DSH-01, REQ-DSH-03, W-01.
import type { FastifyInstance } from 'fastify';
import {
  DASHBOARD_DAYS,
  DASHBOARD_ROWS,
  getBenchOverview,
  getDashboard,
  getDashboardLists,
  getWaitingApprovals,
  type Permission,
} from '@labflow/contracts';
import {
  approvals,
  benchOverview,
  expectedToday,
  frontDesk,
  owedToday,
  patients,
  recentReports,
  type DashboardPart,
} from '@labflow/db';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { may } from './approvals.js';
import { withinPatientLimit } from './patient-limit.js';

/** What each part needs. Without it the part isn't even read. */
const NEEDS: Readonly<Record<DashboardPart, Permission>> = {
  patients: 'patients.read',
  unpaid: 'billing.read',
  bookings: 'bookings.read',
  cash: 'billing.payments.record',
};
const PARTS = Object.keys(NEEDS) as DashboardPart[];

export function registerDashboardRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  add(app, deps, getDashboard, ({ db, lab }) =>
    frontDesk(db, new Set(PARTS.filter((p) => lab.permissions.has(NEEDS[p])))),
  );
  add(app, deps, getBenchOverview, async ({ db, lab }) => {
    const found = await benchOverview(db, Math.max(...DASHBOARD_DAYS), may(lab));
    return { ...found, days: [...found.days] };
  });

  add(app, deps, getDashboardLists, async ({ db, lab }) => {
    const can = (...needs: Permission[]): boolean => needs.every((p) => lab.permissions.has(p));
    const sees = {
      reports: can('reports.read'),
      balances: can('billing.read', 'billing.payments.record'),
      bookings: can('bookings.read'),
    };
    if (!Object.values(sees).includes(true)) {
      return { reports: null, balances: null, bookings: null };
    }
    return withinPatientLimit(db, email, lab, async () => {
      const reports = sees.reports ? await recentReports(db, DASHBOARD_ROWS.reports) : null;
      const balances = sees.balances ? await owedToday(db, DASHBOARD_ROWS.balances) : null;
      const bookings = sees.bookings ? await expectedToday(db, DASHBOARD_ROWS.bookings) : null;
      const counts = {
        ...(reports && { reports: reports.length }),
        ...(balances && { balances: balances.data.length }),
        ...(bookings && { bookings: bookings.data.length }),
      };
      await patients.recordDashboard(db, lab.labId, counts);
      return {
        shown: Object.values(counts).reduce((sum, n) => sum + n, 0),
        answer: {
          reports:
            reports?.map((r) => ({
              ...r,
              issuedAt: r.issuedAt.toISOString(),
              tests: [...r.tests],
            })) ?? null,
          balances: balances && { total: balances.total, data: [...balances.data] },
          bookings: bookings && {
            total: bookings.total,
            data: bookings.data.map((b) => ({ ...b, tests: [...b.tests] })),
          },
        },
      };
    });
  });
  add(app, deps, getWaitingApprovals, ({ db, lab }) =>
    withinPatientLimit(db, email, lab, async () => {
      const found = await approvals.longestWaiting(db, may(lab), DASHBOARD_ROWS.approvals);
      await patients.recordDashboard(db, lab.labId, { approvals: found.length });
      return {
        shown: found.length,
        answer: {
          data: found.map((v) => ({
            ...v,
            tests: [...v.tests],
            since: v.since.toISOString(),
          })),
        },
      };
    }),
  );
}
