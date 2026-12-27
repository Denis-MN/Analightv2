// How many patients one person may be shown in an hour (SEC-C-71), and who hears
// about it when they reach that (SEC-C-72). Used by the patient search and by the
// list of past bookings (SEC-C-74): both show many patients at once, so they
// count together.
import { PATIENTS_SHOWN_PER_HOUR } from '@labflow/contracts';
import { patients, type TenantDb } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { LabContext } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { tellAdmins } from './tell-admins.js';

/**
 * Runs a look that counts. Refuses it when there is no room left in the hour.
 * look() must record what it showed, in this transaction.
 */
export async function withinPatientLimit<T>(
  db: TenantDb,
  email: EmailQueue,
  me: LabContext,
  look: () => Promise<{ readonly shown: number; readonly answer: T }>,
): Promise<T> {
  const before = await patients.shownLastHour(db);
  if (before.shown >= PATIENTS_SHOWN_PER_HOUR) {
    throw new AppError('PATIENT_SEARCH_LIMIT', undefined, { retryAfter: before.nextRoomSeconds });
  }
  const { shown, answer } = await look();
  // Told by the look that uses up the room. A refused one rolls back, and an
  // email with it.
  if (
    before.shown + patients.countsAs(shown) >= PATIENTS_SHOWN_PER_HOUR &&
    (await patients.recordLimitReached(db, me.labId))
  ) {
    await tellAdmins(db, email, me, ({ by, ...rest }) => ({
      kind: 'patient_limit_reached',
      ...rest,
      person: by,
    }));
  }
  return answer;
}
