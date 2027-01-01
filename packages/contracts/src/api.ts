// The API's route table (doc 06 section 3). Phase 0 routes are added here as
// their task lands. The API refuses to start with a route that is not listed.
import { z } from 'zod';
import { AUTH_ROUTES } from './auth.js';
import { searchActivity } from './activity.js';
import { exportActivity, exportInvoices } from './exports.js';
import { getNotifications, readNotifications } from './notifications.js';
import { BILLING_ROUTES } from './billing.js';
import { BOOKING_ROUTES } from './bookings.js';
import { CATALOG_IMPORT_ROUTES } from './catalog-import.js';
import { CATALOG_ROUTES } from './catalog.js';
import { FILE_ROUTES } from './files.js';
import { LAB_SETTINGS_ROUTES } from './lab-settings.js';
import { PATIENT_ROUTES } from './patients.js';
import {
  getBenchOverview,
  getDashboard,
  getDashboardLists,
  getWaitingApprovals,
} from './dashboard.js';
import { getFinanceOverview } from './finance.js';
import { PROVIDER_BILLING_ROUTES } from './provider-billing.js';
import { PROVIDER_ROUTES } from './providers.js';
import { APPROVAL_ROUTES } from './approvals.js';
import { REPORT_ROUTES } from './reports.js';
import { RESULT_ROUTES } from './results.js';
import { TREND_ROUTES } from './trends.js';
import { TENANCY_ROUTES } from './tenancy.js';
import { VISIT_ROUTES } from './visits.js';
import { defineRoute, type RouteContract } from './routes.js';

export const health = defineRoute({
  id: 'health',
  method: 'GET',
  path: '/health',
  summary: 'Liveness check. Says nothing about the database.',
  access: { kind: 'public' },
  response: z.strictObject({ status: z.literal('ok') }),
});

export const ready = defineRoute({
  id: 'ready',
  method: 'GET',
  path: '/ready',
  summary:
    'Readiness check: the database and the file storage answer. For the platform only. The web server does not pass it on.',
  access: { kind: 'public' },
  response: z.strictObject({ status: z.literal('ok') }),
});

export const csrfToken = defineRoute({
  id: 'csrfToken',
  method: 'GET',
  path: '/csrf',
  summary:
    'Returns the CSRF token for this browser and sets it as a cookie. Send it back as X-CSRF-Token on every POST, PUT, PATCH and DELETE.',
  access: { kind: 'public' },
  response: z.strictObject({ token: z.string() }),
});

export const API_ROUTES: readonly RouteContract[] = [
  health,
  ready,
  csrfToken,
  ...AUTH_ROUTES,
  ...TENANCY_ROUTES,
  ...LAB_SETTINGS_ROUTES,
  ...PATIENT_ROUTES,
  ...PROVIDER_ROUTES,
  ...CATALOG_ROUTES,
  ...CATALOG_IMPORT_ROUTES,
  ...BOOKING_ROUTES,
  ...VISIT_ROUTES,
  ...BILLING_ROUTES,
  ...PROVIDER_BILLING_ROUTES,
  getFinanceOverview,
  getDashboard,
  getDashboardLists,
  getBenchOverview,
  getWaitingApprovals,
  searchActivity,
  getNotifications,
  readNotifications,
  exportInvoices,
  exportActivity,
  ...RESULT_ROUTES,
  ...TREND_ROUTES,
  ...APPROVAL_ROUTES,
  ...REPORT_ROUTES,
  ...FILE_ROUTES,
];
