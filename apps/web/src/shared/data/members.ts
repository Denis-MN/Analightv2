// The members of one lab, for the Staff page (W-19) and to choose one of them (W-36).
import { listMembers, type AnswerOf } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type Member = AnswerOf<typeof listMembers>['data'][number];

/** Everything on the Staff page, so one call to invalidate brings it up to date. */
export const staffKey = (labId: string) => ['lab', labId, 'staff'] as const;

export const membersQuery = (labId: string) =>
  queryOptions({
    queryKey: [...staffKey(labId), 'members'],
    queryFn: async () => (await call(listMembers, { params: { labId } })).data,
  });
