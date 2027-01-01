// One test of one patient over time (W-04, REQ-LAB-13). Results, so never useKept() (SEC-C-51).
import { getTrend, listPatientTests, type AnswerOf } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';
import { benchKey } from './results.js';

export type PatientTest = AnswerOf<typeof listPatientTests>['data'][number];
export type Trend = AnswerOf<typeof getTrend>;
export type TrendPoint = Trend['points'][number];

/** Each call is a look at the patient, and is recorded (SEC-B-15). */
export const patientTestsQuery = (labId: string, patientId: string) =>
  queryOptions({
    queryKey: [...benchKey(labId), 'patient-tests', patientId],
    queryFn: async () => (await call(listPatientTests, { params: { labId, patientId } })).data,
  });
export const trendQuery = (labId: string, patientId: string, testId: string, from: string | null) =>
  queryOptions({
    queryKey: [...benchKey(labId), 'trend', patientId, testId, from],
    queryFn: () =>
      call(getTrend, {
        params: { labId, patientId, testId },
        ...(from === null ? {} : { query: { from } }),
      }),
  });
