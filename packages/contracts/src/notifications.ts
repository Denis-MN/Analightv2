// The bell (P1-15e). REQ-CMP-12, REQ-DSH-03. Screen: S-05.
//
// Counts, moments and staff names. Never a patient, a test or a result: how many of the
// waiting visits are abnormal is asked from the bench, which needs results.approve.
import { z } from 'zod';
import { defineRoute } from './routes.js';

export const NOTIFICATION_KINDS = [
  'to_check',
  'to_approve',
  'sent_back',
  'payment_details',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
/** Older ones are gone. */
export const NOTIFICATION_DAYS = 90;

const kind = z.enum(NOTIFICATION_KINDS);
const at = z.iso.datetime();

export const getNotifications = defineRoute({
  id: 'getNotifications',
  method: 'GET',
  path: '/labs/:labId/notifications',
  summary:
    'What this person should know, newest first (REQ-CMP-12). Each kind needs its own permission: results.check, results.approve, results.enter, settings.manage. Visits that wait are counted as the approval queue counts them. Ask in the background.',
  access: { kind: 'lab', permission: 'profile.self' },
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        kind,
        /** The newest thing it is about. */
        at,
        unread: z.boolean(),
        /** Visits that wait, or tests sent back. null: one thing that happened. */
        count: z.int().nullable(),
        /** The staff member who did it. */
        by: z.string().nullable(),
      }),
    ),
  }),
});

export const readNotifications = defineRoute({
  id: 'readNotifications',
  method: 'POST',
  path: '/labs/:labId/notifications/read',
  summary:
    'Marks notifications as read, for this person on every device. Each kind up to the moment that was shown, so one that just came in stays unread.',
  access: { kind: 'lab', permission: 'profile.self' },
  body: z.strictObject({
    upTo: z.array(z.strictObject({ kind, at })).min(1).max(NOTIFICATION_KINDS.length),
  }),
  response: z.null(),
  status: 204,
});
