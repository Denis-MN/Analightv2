// The first page of a lab (W-01). The counts name nobody. The lists do, so never useKept().
import {
  getBenchOverview,
  getDashboard,
  getDashboardLists,
  getWaitingApprovals,
  type AnswerOf,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call, lastChange } from '../lib/api.js';

export type FrontDesk = AnswerOf<typeof getDashboard>;
export type BenchOverview = AnswerOf<typeof getBenchOverview>;
export type DashboardLists = AnswerOf<typeof getDashboardLists>;
export type WaitingApproval = AnswerOf<typeof getWaitingApprovals>['data'][number];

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

/**
 * Every answer with names is recorded and counts toward the hourly limit (security/68), so
 * one is good for a minute. Not after this person changed something: a payment, a booking.
 */
const forAMinute = {
  gcTime: 60_000,
  staleTime: (query: { readonly state: { readonly dataUpdatedAt: number } }) =>
    query.state.dataUpdatedAt > lastChange() ? 60_000 : 0,
};
export const dashboardListsQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'dashboard', 'lists'],
    queryFn: () => call(getDashboardLists, { params: { labId } }),
    ...forAMinute,
  });
export const waitingApprovalsQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'dashboard', 'approvals'],
    queryFn: () => call(getWaitingApprovals, { params: { labId } }),
    ...forAMinute,
  });
