// Issued reports (P1-11b). REQ-REP-01, REQ-REP-04, REQ-REP-06, REQ-LAB-10, D-40,
// D-119. Nobody issues a report by hand: approving or releasing results does. Screens:
// W-11 Reports, P-10 the public check.
import { z } from 'zod';
import { defineRoute } from './routes.js';

const ReportVersion = z.strictObject({
  id: z.uuid(),
  version: z.number().int().min(1),
  issuedAt: z.iso.datetime(),
  /** Some tests of the visit were still to come (D-119). */
  interim: z.boolean(),
  amended: z.boolean(),
  /** false: the PDF is still being made. */
  ready: z.boolean(),
  /** Who approved, or the designated Doctor. */
  approvedBy: z.array(z.string()),
  /** What an amended version changed, and why. */
  changes: z.array(z.strictObject({ test: z.string(), reason: z.string() })),
});

export const IssuedReport = z.strictObject({
  number: z.string(),
  /** Newest first. */
  versions: z.array(ReportVersion).min(1),
});

export const getVisitReport = defineRoute({
  id: 'getVisitReport',
  method: 'GET',
  path: '/labs/:labId/visits/:visitId/report',
  summary:
    'The report of one visit with every version, newest first. null: none yet. The first one is the current one, and the others are replaced (REQ-REP-04).',
  access: { kind: 'lab', permission: 'reports.read' },
  recordsView: true,
  response: z.strictObject({
    report: IssuedReport.nullable(),
  }),
});

export const REPORTS_PER_PAGE = 25;
/**
 * How far a visit is. released and amended have a report. waiting: a result waits to be
 * checked, approved or released. sent_back: one went back to the bench. not_released: the rest.
 */
export const REPORT_STATUSES = [
  'released',
  'amended',
  'waiting',
  'sent_back',
  'not_released',
] as const;

export const searchReports = defineRoute({
  id: 'searchReports',
  method: 'POST',
  path: '/labs/:labId/reports/search',
  summary:
    'The reports archive (REQ-REP-01), one row for each visit, newest first, 25 a page. The words match a patient name, patient ID or report number. They are in the body, never in an address or a log (SEC-B-06). No result values. Every search is recorded with how many it found, and counts toward the 3,000 patients an hour of the patient search (SEC-C-71, security/52).',
  access: { kind: 'lab', permission: 'reports.read' },
  reads: true,
  recordsItself: true,
  body: z.strictObject({
    term: z.string().trim().max(100).default(''),
    status: z.enum(REPORT_STATUSES).nullable().default(null),
    /** When the newest version went out, in the lab's own days. */
    released: z
      .discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('last'),
          days: z.union([z.literal(1), z.literal(7), z.literal(30)]),
        }),
        z.strictObject({ kind: z.literal('between'), from: z.iso.date(), to: z.iso.date() }),
      ])
      .nullable()
      .default(null),
    payment: z.enum(['cash', 'credit']).nullable().default(null),
    page: z.number().int().min(1).max(10_000).default(1),
  }),
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        visitId: z.uuid(),
        visitNumber: z.string(),
        patient: z.strictObject({
          id: z.uuid(),
          patientNumber: z.string(),
          fullName: z.string(),
        }),
        tests: z.array(z.string()),
        status: z.enum(REPORT_STATUSES),
        report: IssuedReport.nullable(),
      }),
    ),
    total: z.number().int(),
    page: z.number().int(),
  }),
});

export const downloadReport = defineRoute({
  id: 'downloadReport',
  method: 'GET',
  path: '/labs/:labId/report-versions/:reportVersionId/download',
  summary:
    'A private link to the PDF of one version, valid for 60 seconds. The same file every time (REQ-REP-04). preparing: it is being made, so ask again in a few seconds. Every download is recorded.',
  access: { kind: 'lab', permission: 'reports.download' },
  response: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('ready'), url: z.url(), expiresAt: z.iso.datetime() }),
    z.strictObject({ state: z.literal('preparing') }),
  ]),
});

export const getReportCheckLink = defineRoute({
  id: 'getReportCheckLink',
  method: 'GET',
  path: '/labs/:labId/report-versions/:reportVersionId/check-link',
  summary:
    'The address in the QR of one version, to copy. It opens the public check page, which says nothing about the patient. Every look is recorded.',
  access: { kind: 'lab', permission: 'reports.download' },
  recordsView: true,
  response: z.strictObject({ url: z.url() }),
});

/** What the QR ends with: 128 bits, as 22 letters, digits, - and _. */
export const CHECK_CODE = /^[A-Za-z0-9_-]{22}$/;

export const checkReport = defineRoute({
  id: 'checkReport',
  method: 'POST',
  path: '/report-checks',
  summary:
    'What the public page shows for the code in a QR (REQ-REP-06, D-40). Never anything about the patient. The code comes in the body, so it is in no log. NOT_FOUND for every code that opens nothing. Few tries for each address.',
  access: { kind: 'public' },
  body: z.strictObject({ code: z.string().max(100) }),
  response: z.strictObject({
    laboratory: z.string(),
    verified: z.boolean(),
    licenceNumber: z.string().nullable(),
    reportNumber: z.string(),
    /** In the lab's own time. */
    reportDate: z.iso.date(),
    /** A newer version exists. amended: it changed a result. replaced: it changed none (D-124). */
    status: z.enum(['valid', 'amended', 'replaced']),
    interim: z.boolean(),
  }),
});

export const REPORT_ROUTES = [
  getVisitReport,
  searchReports,
  downloadReport,
  getReportCheckLink,
  checkReport,
] as const;
