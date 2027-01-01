// The first page of a lab (P1-15b). REQ-DSH-01, REQ-DSH-03, REQ-ACC-04, REQ-ACC-23. Screen: W-01.
//
// The counts never name a person. The short lists do, so each answer with them is recorded
// (security/68). What someone may not see is null, whatever their role is called. Anything
// about results is in an answer of its own, behind results.read or results.approve.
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

/** Rows of each list. */
export const DASHBOARD_ROWS = { approvals: 3, reports: 5, balances: 5, bookings: 5 } as const;

const row = {
  patient: z.strictObject({ id: z.uuid(), patientNumber: z.string(), fullName: z.string() }),
};
const tests = z.array(z.string());

export const getDashboardLists = defineRoute({
  id: 'getDashboardLists',
  method: 'GET',
  path: '/labs/:labId/analytics/dashboard/lists',
  summary:
    'The short lists of the first page (W-01), five rows each at most. Each needs its own permission and is null without it: reports.read; billing.read and billing.payments.record; bookings.read. Names and sums, never a value. Every answer is recorded with how many rows it showed, and the rows count toward the 3,000 patients an hour (security/68).',
  access: { kind: 'lab', permission: 'profile.self' },
  recordsItself: true,
  response: z.strictObject({
    /** The newest version of each report, newest first. */
    reports: z
      .array(
        z.strictObject({
          ...row,
          visitId: z.uuid(),
          number: z.string(),
          issuedAt: z.iso.datetime(),
          tests,
        }),
      )
      .nullable(),
    /** Visits opened today whose patient still owes, newest first. total: all of them. */
    balances: z
      .strictObject({
        total: z.int(),
        data: z.array(
          z.strictObject({
            ...row,
            invoiceId: z.uuid(),
            invoiceNumber: z.string(),
            balance: z.string(),
          }),
        ),
      })
      .nullable(),
    /** Booked for today and not here yet, by time. total: all of them. */
    bookings: z
      .strictObject({
        total: z.int(),
        data: z.array(z.strictObject({ ...row, id: z.uuid(), time: z.string(), tests })),
      })
      .nullable(),
  }),
});

export const getWaitingApprovals = defineRoute({
  id: 'getWaitingApprovals',
  method: 'GET',
  path: '/labs/:labId/analytics/bench/approvals',
  summary:
    'The three visits that wait longest for an approval by this person (REQ-DSH-03), in the order of the queue. Flagged or not, never a value. Recorded and counted like the other lists of the first page (security/68).',
  access: { kind: 'lab', permission: 'results.approve' },
  recordsItself: true,
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        ...row,
        visitId: z.uuid(),
        tests,
        abnormal: z.boolean(),
        since: z.iso.datetime(),
      }),
    ),
  }),
});
