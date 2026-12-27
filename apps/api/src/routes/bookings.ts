// Bookings (P1-06a). REQ-PAT-07, REQ-PAT-08.
import type { FastifyInstance } from 'fastify';
import {
  arriveBooking,
  BOOKING_DAYS,
  cancelBooking,
  createBooking,
  listBookings,
  listPatientBookings,
  updateBooking,
  type BodyOf,
  type FieldError,
  type ResponseOf,
} from '@labflow/contracts';
import { bookings, catalog, patients, type TenantDb } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { withinPatientLimit } from './patient-limit.js';

const PATIENT_MOST = 100;
const DAY = 86_400_000;

type Details = Omit<BodyOf<typeof updateBooking>, 'version'>;
type View = ResponseOf<typeof updateBooking>;

const view = (b: bookings.Booking): View => ({ ...b, tests: [...b.tests] });

const activePatient = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (bookings.patientInactive(error)) throw new AppError('PATIENT_DEACTIVATED');
    throw error;
  }
};

/** What the shape alone can't tell. before: the booking being changed. */
async function check(db: TenantDb, d: Details, before?: bookings.Booking): Promise<void> {
  const errors: FieldError[] = [];
  const { today, now } = await bookings.clock(db);
  const moved = d.date !== before?.date || d.time !== before.time;
  // Both are fixed length, so the order of the text is the order in time.
  if (moved && `${d.date} ${d.time}` < `${today} ${now}`) {
    errors.push({
      pointer: d.date < today ? '/body/date' : '/body/time',
      code: 'past',
      message: 'Pick a time from now on.',
    });
  }
  const had = new Set(before?.tests.map((t) => t.id));
  const added = d.tests.filter((id) => !had.has(id));
  const items = new Map(
    (added.length > 0 ? await catalog.listItems(db) : []).map((i) => [i.id, i]),
  );
  d.tests.forEach((id, i) => {
    const pointer = `/body/tests/${String(i)}`;
    const item = items.get(id);
    if (d.tests.indexOf(id) < i) {
      errors.push({ pointer, code: 'twice', message: 'Already on the booking.' });
    } else if (had.has(id)) return;
    else if (item?.active !== true) {
      errors.push({ pointer, code: 'not_active', message: 'Pick an active test.' });
    } else if (item.price === null) {
      errors.push({ pointer, code: 'no_price', message: 'This test has no price yet.' });
    }
  });
  if (errors.length > 0) throw new AppError('VALIDATION_FAILED', errors);
}

export function registerBookingRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  const found = async (db: TenantDb, id: string): Promise<bookings.Booking> => {
    const booking = await bookings.getBooking(db, id);
    if (!booking) throw new AppError('NOT_FOUND');
    return booking;
  };
  /** The booking as it is now, or why nothing was changed. */
  const after = async (db: TenantDb, id: string, changed: boolean): Promise<View> => {
    const booking = await found(db, id);
    if (changed) return view(booking);
    throw new AppError(
      booking.status === 'scheduled' ? 'VERSION_CONFLICT' : 'BOOKING_STATE_CONFLICT',
    );
  };

  add(app, deps, listBookings, async ({ db, lab, query: { from, to } }) => {
    const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
    if (days < 1 || days > BOOKING_DAYS) {
      const message = `From 1 to ${String(BOOKING_DAYS)} days.`;
      throw new AppError('VALIDATION_FAILED', [{ pointer: '/query/to', code: 'days', message }]);
    }
    const clock = await bookings.clock(db);
    // Today's list and this week's are open all day and don't count. Going back
    // through old ones does (SEC-C-74). Yesterday, in the lab, is still today's work.
    const past = Date.parse(to) < Date.parse(clock.today) - DAY;
    const look = async () => {
      const data = (await bookings.listBookings(db, from, to)).map(view);
      await patients.recordBookingsList(db, lab.labId, data.length, past);
      return { shown: data.length, answer: { ...clock, data } };
    };
    return past ? withinPatientLimit(db, email, lab, look) : (await look()).answer;
  });

  add(app, deps, listPatientBookings, async ({ db, params: { patientId } }) => {
    if (!(await patients.getPatient(db, patientId))) throw new AppError('NOT_FOUND');
    const data = (await bookings.patientBookings(db, patientId, PATIENT_MOST)).map(view);
    return { ...(await bookings.clock(db)), data };
  });

  add(app, deps, createBooking, async ({ db, body: { patientId, ...details } }) => {
    if (!(await patients.getPatient(db, patientId))) {
      const message = 'Pick a registered patient.';
      throw new AppError('VALIDATION_FAILED', [
        { pointer: '/body/patientId', code: 'unknown', message },
      ]);
    }
    await check(db, details);
    return { id: await activePatient(() => bookings.createBooking(db, patientId, details)) };
  });

  add(app, deps, updateBooking, async ({ db, params: { bookingId }, body }) => {
    const { version, ...details } = body;
    const before = await found(db, bookingId);
    if (before.status !== 'scheduled') throw new AppError('BOOKING_STATE_CONFLICT');
    if (before.version !== version) throw new AppError('VERSION_CONFLICT');
    await check(db, details, before);
    return after(db, bookingId, await bookings.updateBooking(db, bookingId, details, version));
  });

  add(app, deps, arriveBooking, async ({ db, params: { bookingId } }) =>
    after(db, bookingId, await activePatient(() => bookings.arriveBooking(db, bookingId))),
  );

  add(app, deps, cancelBooking, async ({ db, params: { bookingId }, body }) =>
    after(db, bookingId, await bookings.cancelBooking(db, bookingId, body.reason)),
  );
}
