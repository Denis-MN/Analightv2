import { getLabSettings, type AnswerOf } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../../shared/lib/api.js';

export type LabSettings = AnswerOf<typeof getLabSettings>;

export const settingsQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'settings'],
    queryFn: () => call(getLabSettings, { params: { labId } }),
  });
