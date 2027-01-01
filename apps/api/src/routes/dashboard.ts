// The first page of a lab (P1-15b). REQ-DSH-01, REQ-DSH-03, W-01.
import type { FastifyInstance } from 'fastify';
import {
  DASHBOARD_DAYS,
  getBenchOverview,
  getDashboard,
  type Permission,
} from '@labflow/contracts';
import { benchOverview, frontDesk, type DashboardPart } from '@labflow/db';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { may } from './approvals.js';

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
  add: typeof addRoute,
): void {
  add(app, deps, getDashboard, ({ db, lab }) =>
    frontDesk(db, new Set(PARTS.filter((p) => lab.permissions.has(NEEDS[p])))),
  );
  add(app, deps, getBenchOverview, async ({ db, lab }) => {
    const found = await benchOverview(db, Math.max(...DASHBOARD_DAYS), may(lab));
    return { ...found, days: [...found.days] };
  });
}
