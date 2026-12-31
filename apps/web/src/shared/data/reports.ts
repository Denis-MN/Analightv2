// Issued reports of one lab (W-06, W-11). Every key starts with
// ['lab', labId, 'reports'], so one call brings all of it up to date.
import { getVisitReport, type AnswerOf } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type IssuedReport = NonNullable<AnswerOf<typeof getVisitReport>['report']>;
export type ReportVersion = IssuedReport['versions'][number];

export const reportsKey = (labId: string) => ['lab', labId, 'reports'] as const;

/** Every look is recorded (SEC-B-15), so waiting for a PDF asks a few times only. */
const ASK_AGAIN_MS = [3_000, 5_000, 10_000, 20_000, 60_000];

export const visitReportQuery = (labId: string, visitId: string) =>
  queryOptions({
    queryKey: [...reportsKey(labId), 'visit', visitId],
    queryFn: async () => (await call(getVisitReport, { params: { labId, visitId } })).report,
    refetchInterval: ({ state }) =>
      state.data?.versions.some((v) => !v.ready) === true
        ? (ASK_AGAIN_MS[state.dataUpdateCount - 1] ?? false)
        : false,
  });

/** A PDF takes seconds. After this long something is wrong. */
const LATE_MS = 90_000;
export type PdfState = 'ready' | 'preparing' | 'late';
export const pdfState = (v: Pick<ReportVersion, 'ready' | 'issuedAt'>, now: number): PdfState =>
  v.ready ? 'ready' : now - Date.parse(v.issuedAt) > LATE_MS ? 'late' : 'preparing';
