// The activity log of a lab (P1-15d). REQ-CMP-02, W-29, security/68.
import type { FastifyInstance } from 'fastify';
import {
  ACTIVITY,
  ACTIVITY_EVENTS,
  ACTIVITY_PER_PAGE,
  isView,
  searchActivity as contract,
} from '@labflow/contracts';
import { recordActivitySearch, searchActivity } from '@labflow/db';
import type { addRoute, RouteDeps } from '../http/routes.js';

export function registerActivityRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  add: typeof addRoute,
): void {
  add(app, deps, contract, async ({ db, lab, body }) => {
    const { events: only, area, views, ...rest } = body;
    const events = ACTIVITY_EVENTS.filter(
      (e) =>
        (only === null ? views || !isView(e) : only.includes(e)) &&
        (area === null || ACTIVITY[e] === area),
    );
    const { lines, next } = await searchActivity(db, { ...rest, events }, ACTIVITY_PER_PAGE);
    await recordActivitySearch(db, lab.labId, { ...body, listed: lines.length });
    return { data: lines.map((l) => ({ ...l, at: l.at.toISOString() })), next };
  });
}
