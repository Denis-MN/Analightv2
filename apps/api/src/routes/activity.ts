// The activity log of a lab (P1-15d). REQ-CMP-02, W-29, security/68.
import type { FastifyInstance } from 'fastify';
import {
  ACTIVITY,
  ACTIVITY_EVENTS,
  ACTIVITY_PER_PAGE,
  isView,
  searchActivity as contract,
  type ActivityArea,
  type ActivityEvent,
} from '@labflow/contracts';
import { recordActivitySearch, searchActivity } from '@labflow/db';
import type { addRoute, RouteDeps } from '../http/routes.js';

/** The events that filters ask for. */
export const eventsOf = (ask: {
  readonly events: readonly ActivityEvent[] | null;
  readonly area: ActivityArea | null;
  readonly views: boolean;
}): ActivityEvent[] =>
  ACTIVITY_EVENTS.filter(
    (e) =>
      (ask.events === null ? ask.views || !isView(e) : ask.events.includes(e)) &&
      (ask.area === null || ACTIVITY[e] === ask.area),
  );

export function registerActivityRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  add: typeof addRoute,
): void {
  add(app, deps, contract, async ({ db, lab, body }) => {
    const { events: only, area, views, ...rest } = body;
    const events = eventsOf({ events: only, area, views });
    const { lines, next } = await searchActivity(db, { ...rest, events }, ACTIVITY_PER_PAGE);
    await recordActivitySearch(db, lab.labId, { ...body, listed: lines.length });
    return { data: lines.map((l) => ({ ...l, at: l.at.toISOString() })), next };
  });
}
