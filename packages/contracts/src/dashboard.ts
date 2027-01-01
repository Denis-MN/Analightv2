// The first page of a lab (P1-15b). REQ-DSH-01, REQ-DSH-03, REQ-ACC-04, REQ-ACC-23. Screen: W-01.
//
// Counts and sums only, never a person. What someone may not see is null, whatever their role
// is called. Anything about results is in an answer of its own, behind results.read.
import { z } from 'zod';
import { defineRoute } from './routes.js';

/** The periods of the chart, in days. Today is the last one. */
export const DASHBOARD_DAYS = [7, 14, 30, 90] as const;

export const getDashboard = defineRoute({
  id: 'getDashboard',
  method: 'GET',
  path: '/labs/:labId/analytics/dashboard',
  summary:
    'Today at the front desk, in counts (REQ-DSH-01). Each part needs its own permission and is null without it: patients.read, billing.read, bookings.read, billing.payments.record.',
  access: { kind: 'lab', permission: 'profile.self' },
  response: z.strictObject({
    today: z.iso.date(),
    /** 0 to 23, in the lab. */
    hour: z.int(),
    /** The lab opened a visit before. */
    started: z.boolean(),
    /** With a visit opened today. new: registered today as well. */
    patients: z.strictObject({ today: z.int(), new: z.int() }).nullable(),
    /** Cash invoices, as in the invoice list. */
    unpaid: z.strictObject({ owed: z.string(), invoices: z.int() }).nullable(),
    /** Cancelled ones left out. */
    bookings: z.int().nullable(),
    /** Payments in cash with today's date, voided ones left out. */
    cash: z.string().nullable(),
  }),
});

export const getBenchOverview = defineRoute({
  id: 'getBenchOverview',
  method: 'GET',
  path: '/labs/:labId/analytics/bench',
  summary:
    'The work of the bench, in counts (REQ-DSH-01, REQ-DSH-03). No value and no patient. approval: null without results.approve, and in a lab without a separate approval once nothing waits.',
  access: { kind: 'lab', permission: 'results.read' },
  response: z.strictObject({
    today: z.iso.date(),
    /** Tests ordered today, and every test that waits for the bench. */
    tests: z.strictObject({ today: z.int(), waiting: z.int() }),
    /** Visits, as the approval queue counts them for this person. */
    approval: z.strictObject({ visits: z.int(), abnormal: z.int() }).nullable(),
    /** Results released on each of the last 90 days, oldest first. */
    days: z.array(z.strictObject({ date: z.iso.date(), released: z.int() })),
  }),
});
