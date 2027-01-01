// Counts for the first page of a lab (W-01). No person in them.
import { getBenchOverview, getDashboard, type AnswerOf } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type FrontDesk = AnswerOf<typeof getDashboard>;
export type BenchOverview = AnswerOf<typeof getBenchOverview>;

export const dashboardQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'dashboard', 'desk'],
    queryFn: () => call(getDashboard, { params: { labId } }),
  });
export const benchOverviewQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'dashboard', 'bench'],
    queryFn: () => call(getBenchOverview, { params: { labId } }),
  });
