// The active lab: found by the slug in the URL, then opened by its id
// (REQ-TEN-02, architecture/07 section 3). Every query for a lab starts with
// ['lab', labId], so nothing cached for one lab can answer for another.
import { labContext, type Permission } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { call } from '../../shared/lib/api.js';

export const labContextQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'context'],
    queryFn: () => call(labContext, { params: { labId } }),
    staleTime: 60_000,
  });

export type ActiveLab = Awaited<
  ReturnType<NonNullable<ReturnType<typeof labContextQuery>['queryFn']>>
>;

const LabContext = createContext<ActiveLab | null>(null);
export const LabProvider = LabContext.Provider;

export function useLab(): ActiveLab {
  const lab = useContext(LabContext);
  if (!lab) throw new Error('useLab() is for pages inside a lab');
  return lab;
}

/** Whether the person may do this in the active lab. For showing or hiding only. */
export function useCan(): (permission: Permission) => boolean {
  const { permissions } = useLab();
  return (permission) => permissions.includes(permission);
}
