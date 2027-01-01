// What happened in the lab (P1-15d). REQ-CMP-02, REQ-DSH-01. Screen: W-29.
//
// The audit log keeps what was there before and after: names, results, prices. None of that
// is ever sent here. Each line becomes one of these events, with who, when and the id of the
// thing (security/68).
import { z } from 'zod';
import type { MoneyKind } from './billing.js';
import { defineRoute } from './routes.js';

export const ACTIVITY_AREAS = [
  'patients',
  'bookings',
  'visits',
  'results',
  'reports',
  'billing',
  'providers',
  'catalogue',
  'staff',
  'settings',
] as const;
export type ActivityArea = (typeof ACTIVITY_AREAS)[number];

/** Every event there is, and its area. */
export const ACTIVITY = {
  'patient.registered': 'patients',
  'patient.changed': 'patients',
  'patient.deactivated': 'patients',
  'patient.reactivated': 'patients',
  'patient.limit_reached': 'patients',
  'booking.made': 'bookings',
  'booking.changed': 'bookings',
  'booking.arrived': 'bookings',
  'booking.cancelled': 'bookings',
  'visit.opened': 'visits',
  'visit.payer_changed': 'visits',
  'visit.form_added': 'visits',
  'visit.form_erased': 'visits',
  'order.cancelled': 'visits',
  'result.entered': 'results',
  'result.amended': 'results',
  'result.withdrawn': 'results',
  'result.returned': 'results',
  'result.checked': 'results',
  'result.approved': 'results',
  'result.released': 'results',
  'trend.exported': 'results',
  'report.issued': 'reports',
  'invoices.exported': 'billing',
  'invoice.price_changed': 'billing',
  'invoice.sent': 'billing',
  'invoice.cancelled': 'billing',
  'payment.recorded': 'billing',
  'payment.voided': 'billing',
  'payment.split_changed': 'billing',
  'provider_invoice.made': 'billing',
  'provider_invoice.sent': 'billing',
  'provider_invoice.cancelled': 'billing',
  'provider.added': 'providers',
  'provider.changed': 'providers',
  'provider.deactivated': 'providers',
  'provider.reactivated': 'providers',
  'test.added': 'catalogue',
  'test.changed': 'catalogue',
  'test.price_changed': 'catalogue',
  'test.deactivated': 'catalogue',
  'test.reactivated': 'catalogue',
  'test.imported': 'catalogue',
  'category.changed': 'catalogue',
  'member.invited': 'staff',
  'member.invite_withdrawn': 'staff',
  'member.joined': 'staff',
  'member.changed': 'staff',
  'member.suspended': 'staff',
  'member.reactivated': 'staff',
  'member.removed': 'staff',
  'member.signed_out': 'staff',
  'member.roles_changed': 'staff',
  'member.permission_changed': 'staff',
  'doctor.asked': 'staff',
  'doctor.opted_in': 'staff',
  'doctor.ended': 'staff',
  'settings.profile': 'settings',
  'settings.branding': 'settings',
  'settings.numbering': 'settings',
  'settings.payments': 'settings',
  'settings.approval': 'settings',
  'settings.roles': 'settings',
  'settings.security': 'settings',
  'settings.privacy_draft': 'settings',
  'settings.privacy_published': 'settings',
  'activity.exported': 'settings',
  // Someone looked. Only when asked for: these are most of the log.
  'view.patient': 'patients',
  'view.patients': 'patients',
  'view.visit': 'visits',
  'view.result': 'results',
  'view.report': 'reports',
  'view.invoice': 'billing',
  'view.provider': 'providers',
  'view.page': 'settings',
} as const satisfies Readonly<Record<string, ActivityArea>>;
export type ActivityEvent = keyof typeof ACTIVITY;
export const ACTIVITY_EVENTS = Object.keys(ACTIVITY) as [ActivityEvent, ...ActivityEvent[]];
export const isView = (event: ActivityEvent): boolean => event.startsWith('view.');

/** The events behind a line of the daily money card (D-125). */
export const MONEY_EVENTS: Readonly<Record<MoneyKind, readonly ActivityEvent[]>> = {
  voided_payment: ['payment.voided'],
  written_off: ['invoice.cancelled', 'invoice.price_changed'],
  cancelled_order: ['order.cancelled'],
  moved_to_credit: ['visit.payer_changed'],
  large_discount: ['invoice.price_changed'],
  changed_split: ['payment.split_changed'],
};

export const ACTIVITY_PER_PAGE = 50;
/** The most days one search may look through. */
export const ACTIVITY_DAYS = 366;

export const activityFilters = {
  /** Days in the lab, both included. */
  from: z.iso.date(),
  to: z.iso.date(),
  membershipId: z.uuid().nullable().default(null),
  area: z.enum(ACTIVITY_AREAS).nullable().default(null),
  events: z.array(z.enum(ACTIVITY_EVENTS)).min(1).max(10).nullable().default(null),
  views: z.boolean().default(false),
};
/** From before To, and a year at most. */
export const inDays = <T extends z.ZodType<{ from: string; to: string }>>(body: T): T =>
  body
    .refine((b) => b.from <= b.to, { path: ['to'], error: 'Choose a day after From.' })
    .refine((b) => Date.parse(b.to) - Date.parse(b.from) < ACTIVITY_DAYS * 86_400_000, {
      path: ['from'],
      error: 'Choose a year or less.',
    });

export const searchActivity = defineRoute({
  id: 'searchActivity',
  method: 'POST',
  path: '/labs/:labId/activity/search',
  summary:
    'What happened in the lab, newest first, 50 at a time (REQ-CMP-02). Who, when, what and the id of the thing. Never what was written, before or after: no patient name, result, amount or reason. The same thing done many times in one request is one line. Every search is recorded with its filters (security/68).',
  access: { kind: 'lab', permission: 'audit.read' },
  reads: true,
  recordsItself: true,
  body: inDays(
    z.strictObject({
      ...activityFilters,
      /** next of the page before. */
      before: z
        .string()
        .regex(/^\d{1,18}$/)
        .nullable()
        .default(null),
    }),
  ),
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        id: z.string(),
        at: z.iso.datetime(),
        event: z.enum(ACTIVITY_EVENTS),
        /** In one request. */
        times: z.int(),
        /** null: the system did it. */
        by: z.string().nullable(),
        target: z
          .strictObject({
            kind: z.enum(['patient', 'visit', 'invoice', 'provider', 'provider_invoice']),
            id: z.uuid(),
            /** provider_invoice only: its page is under the provider. */
            providerId: z.uuid().nullable(),
          })
          .nullable(),
      }),
    ),
    /** Older ones start here. null: there are none. */
    next: z.string().nullable(),
  }),
});
