// The bell (P1-15e). REQ-CMP-12, S-05.
import type { FastifyInstance } from 'fastify';
import {
  getNotifications,
  NOTIFICATION_DAYS,
  NOTIFICATION_KINDS,
  readNotifications,
  type NotificationKind,
  type Permission,
} from '@labflow/contracts';
import { notifications } from '@labflow/db';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { may } from './approvals.js';

/** Without one of these a kind isn't even looked up. */
const NEEDS: Readonly<Record<NotificationKind, readonly Permission[]>> = {
  to_check: ['results.check'],
  // Whoever checks may give the one approval. In two steps the queue leaves them out.
  to_approve: ['results.approve', 'results.check'],
  sent_back: ['results.enter'],
  payment_details: ['settings.manage'],
};

export function registerNotificationRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  add: typeof addRoute,
): void {
  add(app, deps, getNotifications, async ({ db, lab }) => {
    const kinds = new Set(
      NOTIFICATION_KINDS.filter((k) => NEEDS[k].some((p) => lab.permissions.has(p))),
    );
    const found = await notifications.list(db, kinds, may(lab), NOTIFICATION_DAYS);
    return { data: found.map((n) => ({ ...n, at: n.at.toISOString() })) };
  });
  add(app, deps, readNotifications, async ({ db, body }) => {
    await notifications.markRead(db, new Map(body.upTo.map((n) => [n.kind, n.at])));
    return null;
  });
}
