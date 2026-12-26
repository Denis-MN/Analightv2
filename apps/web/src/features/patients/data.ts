// Patient data for one lab (W-02 to W-04). Every key starts with
// ['lab', labId, 'patients'], so one call brings all of it up to date.
import {
  findSimilarPatients,
  getPatient,
  patientFormInfo,
  searchPatients,
  type AnswerOf,
  type DEACTIVATION_REASONS,
  type ID_TYPES,
  type KIN_RELATIONS,
  type labContext,
  type SentBodyOf,
  type SEXES,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../../shared/lib/api.js';

export type ActiveLab = AnswerOf<typeof labContext>;
export type Patient = AnswerOf<typeof getPatient>;
export type PatientRow = AnswerOf<typeof searchPatients>['data'][number];
type Search = SentBodyOf<typeof searchPatients>;
type LookFor = SentBodyOf<typeof findSimilarPatients>;

export const patientsKey = (labId: string) => ['lab', labId, 'patients'] as const;

// The words typed are part of the key. Keys live in memory only (SEC-B-06).
export const searchQuery = (labId: string, search: Search) =>
  queryOptions({
    queryKey: [...patientsKey(labId), 'search', search],
    queryFn: ({ signal }) => call(searchPatients, { params: { labId }, body: search, signal }),
  });

export const similarQuery = (labId: string, lookFor: LookFor) =>
  queryOptions({
    queryKey: [...patientsKey(labId), 'similar', lookFor],
    queryFn: async ({ signal }) =>
      (await call(findSimilarPatients, { params: { labId }, body: lookFor, signal })).data,
  });

export const formInfoQuery = (labId: string) =>
  queryOptions({
    queryKey: [...patientsKey(labId), 'form'],
    queryFn: () => call(patientFormInfo, { params: { labId } }),
  });

/** Each call is a look at the record, and is recorded (SEC-B-15). */
export const patientQuery = (labId: string, patientId: string) =>
  queryOptions({
    queryKey: [...patientsKey(labId), 'one', patientId],
    queryFn: () => call(getPatient, { params: { labId, patientId } }),
  });

export const SEX_LABELS: Readonly<Record<(typeof SEXES)[number], string>> = {
  female: 'Female',
  male: 'Male',
  other: 'Other',
};
export const RELATION_LABELS: Readonly<Record<(typeof KIN_RELATIONS)[number], string>> = {
  parent: 'Parent',
  spouse: 'Spouse or partner',
  child: 'Child',
  sibling: 'Brother or sister',
  guardian: 'Guardian',
  other: 'Other',
};
export const ID_LABELS: Readonly<Record<(typeof ID_TYPES)[number], string>> = {
  national_id: 'National ID',
  passport: 'Passport',
  birth_certificate: 'Birth certificate',
  alien_number: 'Alien number',
};
export const REASON_LABELS: Readonly<Record<(typeof DEACTIVATION_REASONS)[number], string>> = {
  duplicate: 'Duplicate record',
  patient_request: 'Patient request',
  mistake: 'Entered by mistake',
  other: 'Other',
};
export const optionsOf = (labels: Readonly<Record<string, string>>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/** "34 y", "8 mo", and "~34 y" when it was worked out from an age (D-47). */
export const ageLabel = ({ value, unit, estimated }: Patient['age']): string =>
  `${estimated ? '~' : ''}${String(value)} ${unit === 'years' ? 'y' : 'mo'}`;

/** "+254 700 000 001". Numbers of other countries stay as they are. */
export const phoneLabel = (phone: string): string =>
  phone.replace(/^(\+254)(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4');

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const dayLabel = (moment: string): string => day.format(new Date(moment));
