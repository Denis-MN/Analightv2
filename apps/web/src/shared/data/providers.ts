// Providers (W-33, W-34, W-03). No patient data here. Every key starts with
// ['lab', labId, 'providers'], so one call brings all of it up to date.
import {
  getProvider,
  listProviders,
  listUsualProviders,
  type AnswerOf,
  type ProviderKind,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type Provider = AnswerOf<typeof getProvider>;
export type ProviderRow = AnswerOf<typeof listProviders>['data'][number];

export const providersKey = (labId: string) => ['lab', labId, 'providers'] as const;

export const providersQuery = (labId: string) =>
  queryOptions({
    queryKey: [...providersKey(labId), 'all'],
    queryFn: async () => (await call(listProviders, { params: { labId } })).data,
  });
export const providerQuery = (labId: string, providerId: string) =>
  queryOptions({
    queryKey: [...providersKey(labId), 'one', providerId],
    queryFn: () => call(getProvider, { params: { labId, providerId } }),
  });
/** The active ones, for anyone who sees patients. */
export const usualProvidersQuery = (labId: string) =>
  queryOptions({
    queryKey: [...providersKey(labId), 'usual'],
    queryFn: async () => (await call(listUsualProviders, { params: { labId } })).data,
  });

export const PROVIDER_LABELS: Readonly<Record<ProviderKind, string>> = {
  insurance: 'Insurance',
  hospital: 'Hospital',
  clinic: 'Clinic',
  doctor: 'Doctor',
};
export const daysLabel = (n: number): string => `${String(n)} ${n === 1 ? 'day' : 'days'}`;
