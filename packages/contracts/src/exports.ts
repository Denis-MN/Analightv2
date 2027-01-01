// Files with many rows that leave the app (P1-15f). REQ-FIN-01, REQ-CMP-02, security/70.
// Screens: W-13, W-14, W-29.
//
// Made when asked for and never stored. No patient name, ever: the patient ID is enough to
// match. Fresh two-step, because a file that has left can't be called back.
import { z } from 'zod';
import { activityFilters, inDays } from './activity.js';
import { invoiceFilters } from './billing.js';
import { defineRoute } from './routes.js';

export const EXPORT_ROWS_MOST = 5000;
/** For each person in a lab, trend charts included. */
export const EXPORTS_AN_HOUR = 10;

/** The whole file, and its rows without the heading. */
const file = z.strictObject({ csv: z.string(), rows: z.int() });

export const exportInvoices = defineRoute({
  id: 'exportInvoices',
  method: 'POST',
  path: '/labs/:labId/invoices/export',
  summary:
    'The patient invoices that match, as CSV, newest first: number, dates, patient ID, who pays, total, paid, balance, status. No patient name, test or result. Fresh MFA. Recorded with its filters and the count, never the words. EXPORT_TOO_LARGE over 5,000 rows, EXPORT_LIMIT after 10 files in an hour.',
  // Not billing.read: every role has that, to see an invoice (security/70).
  access: { kind: 'lab', permission: 'analytics.financial' },
  stepUp: true,
  body: z.strictObject(invoiceFilters),
  response: file,
});

export const exportActivity = defineRoute({
  id: 'exportActivity',
  method: 'POST',
  path: '/labs/:labId/activity/export',
  summary:
    'The activity log that matches, as CSV: when, who, what, how many times, area, and the kind and id of the thing. Never what was written. Limits and record as exportInvoices.',
  access: { kind: 'lab', permission: 'audit.read' },
  stepUp: true,
  body: inDays(z.strictObject(activityFilters)),
  response: file,
});
