// The bell (S-05). REQ-CMP-12. Counts and staff names only, never a patient.
import { getNotifications, readNotifications, type AnswerOf } from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';

export type Notification = AnswerOf<typeof getNotifications>['data'][number];

/** In the background, so a bell that looks every minute never keeps a screen unlocked. */
export const notificationsQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'notifications'],
    queryFn: () => call(getNotifications, { params: { labId }, background: true }),
    refetchInterval: 60_000,
    retry: false,
  });

/** Each kind up to the newest of these. */
export async function markRead(labId: string, seen: readonly Notification[]): Promise<void> {
  const upTo = new Map<Notification['kind'], string>();
  for (const { kind, at } of seen) {
    const known = upTo.get(kind);
    if (known === undefined || known < at) upTo.set(kind, at);
  }
  if (upTo.size === 0) return;
  await call(readNotifications, {
    params: { labId },
    body: { upTo: [...upTo].map(([kind, at]) => ({ kind, at })) },
  });
}
