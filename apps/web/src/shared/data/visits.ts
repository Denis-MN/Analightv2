// Visits of one lab (W-04, W-06). Patient names, so never useKept(). Every key
// starts with ['lab', labId, 'visits'], so one call brings all of it up to date.
import {
  getVisit,
  listPatientVisits,
  type AnswerOf,
  type INVOICE_STATUSES,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type Visit = AnswerOf<typeof getVisit>;

export const visitsKey = (labId: string) => ['lab', labId, 'visits'] as const;

/** Each call is a look at the patient, and is recorded (SEC-B-15). */
export const visitQuery = (labId: string, visitId: string) =>
  queryOptions({
    queryKey: [...visitsKey(labId), 'one', visitId],
    queryFn: () => call(getVisit, { params: { labId, visitId } }),
  });
export const patientVisitsQuery = (labId: string, patientId: string) =>
  queryOptions({
    queryKey: [...visitsKey(labId), 'patient', patientId],
    queryFn: async () => (await call(listPatientVisits, { params: { labId, patientId } })).data,
  });

export const INVOICE_STATUS: Readonly<
  Record<
    (typeof INVOICE_STATUSES)[number],
    { readonly label: string; readonly tone: 'amber' | 'blue' | 'green' | 'red' | 'neutral' }
  >
> = {
  pending: { label: 'Pending', tone: 'neutral' },
  sent: { label: 'Sent', tone: 'blue' },
  partially_paid: { label: 'Partially paid', tone: 'amber' },
  paid: { label: 'Paid', tone: 'green' },
  overdue: { label: 'Overdue', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};
