// Staff data for one lab (W-19).
import type { labContext } from '@labflow/contracts';
import { listInvitations, listMembers, type AnswerOf } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../../shared/lib/api.js';

export type ActiveLab = AnswerOf<typeof labContext>;
export type Member = AnswerOf<typeof listMembers>['data'][number];
export type Invitation = AnswerOf<typeof listInvitations>['data'][number];

/** Everything on the Staff page, so one call to invalidate brings it up to date. */
export const staffKey = (labId: string) => ['lab', labId, 'staff'] as const;

export const membersQuery = (labId: string) =>
  queryOptions({
    queryKey: [...staffKey(labId), 'members'],
    queryFn: async () => (await call(listMembers, { params: { labId } })).data,
  });

export const invitationsQuery = (labId: string) =>
  queryOptions({
    queryKey: [...staffKey(labId), 'invitations'],
    queryFn: async () => (await call(listInvitations, { params: { labId } })).data,
  });

const HOUR = 3_600_000;
const day = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Africa/Nairobi',
});

export function expiryText(invitation: Invitation, now: number): string {
  const at = Date.parse(invitation.expiresAt);
  if (invitation.status === 'expired') return `Expired ${day.format(at)}`;
  if (invitation.status !== 'pending') return '';
  const hours = Math.floor((at - now) / HOUR);
  return hours < 1 ? 'Expires within an hour' : `Expires in ${String(hours)} h`;
}

/** Why a member can't be suspended or removed, or null. The API checks again. */
export const isLastAdmin = (member: Member, members: readonly Member[]): boolean =>
  member.status === 'active' &&
  member.roles.includes('lab_admin') &&
  !members.some(
    (m) => m.id !== member.id && m.status === 'active' && m.roles.includes('lab_admin'),
  );
