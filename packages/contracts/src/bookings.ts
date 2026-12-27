// Bookings (P1-06a). REQ-PAT-07, REQ-PAT-08. Screens: W-05, and W-04 for one
// patient's.
//
// Days and times are the lab's own, "2027-01-31" and "09:30", in the lab's time
// zone. A screen never has to work them out from its own clock.
//
// Marking as arrived records who came and when. The visit opens when its order is
// confirmed (visits.ts). "completed" comes with released reports.
import { z } from 'zod';
import { defineRoute } from './routes.js';
import { line, lines } from './text.js';

export const BOOKING_STATUSES = ['scheduled', 'arrived', 'completed', 'cancelled'] as const;
/** The list is asked for a day or a week at a time. */
export const BOOKING_DAYS = 7;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const details = {
  date: z.iso.date(),
  time,
  /** Tests and packages of the catalogue. May be empty. */
  tests: z.array(z.uuid()).max(50),
  notes: lines(10, 500).nullable(),
};

const booking = z.strictObject({
  id: z.uuid(),
  patient: z.strictObject({
    id: z.uuid(),
    patientNumber: z.string(),
    fullName: z.string(),
    active: z.boolean(),
  }),
  date: z.iso.date(),
  time,
  status: z.enum(BOOKING_STATUSES),
  tests: z.array(z.strictObject({ id: z.uuid(), code: z.string(), name: z.string() })),
  notes: z.string().nullable(),
  cancelReason: z.string().nullable(),
  /** The visit it opened. null: not yet. */
  visitId: z.uuid().nullable(),
  version: z.number().int(),
});
const bookings = z.strictObject({
  /** The day and the time in the lab now. */
  today: z.iso.date(),
  now: time,
  data: z.array(booking),
});

const BOOKINGS = '/labs/:labId/bookings';
const BOOKING = `${BOOKINGS}/:bookingId` as const;
const manage = { kind: 'lab', permission: 'bookings.manage' } as const;

export const listBookings = defineRoute({
  id: 'listBookings',
  method: 'GET',
  path: BOOKINGS,
  summary:
    'The bookings of a day, or of up to seven days in a row, by time. from and to are days in the lab, both included. Every list is recorded with how many it showed. One that ends before yesterday counts toward the 3,000 patients an hour of the search (SEC-C-74).',
  access: { kind: 'lab', permission: 'bookings.read' },
  recordsItself: true,
  query: z.strictObject({ from: z.iso.date(), to: z.iso.date() }),
  response: bookings,
});

export const listPatientBookings = defineRoute({
  id: 'listPatientBookings',
  method: 'GET',
  path: '/labs/:labId/patients/:patientId/bookings',
  summary:
    "One patient's bookings, latest first, 100 at most. Every look is recorded, whoever it is (SEC-B-15).",
  access: { kind: 'lab', permission: 'bookings.read' },
  recordsView: true,
  response: bookings,
});

export const createBooking = defineRoute({
  id: 'createBooking',
  method: 'POST',
  path: BOOKINGS,
  summary:
    'Books a registered, active patient from now on (REQ-PAT-07). Only active tests that have a price.',
  access: manage,
  idempotent: true,
  body: z.strictObject({ patientId: z.uuid(), ...details }),
  status: 201,
  // Kept with the Idempotency-Key for a day, so it holds nothing about the person.
  response: z.strictObject({ id: z.uuid() }),
});

export const updateBooking = defineRoute({
  id: 'updateBooking',
  method: 'PUT',
  path: BOOKING,
  summary:
    'Changes the time, the tests and the notes of a scheduled booking. Never whose it is. A new time must be from now on. Tests already on it may stay.',
  access: manage,
  body: z.strictObject({ ...details, version: z.number().int().min(1) }),
  response: booking,
});

export const arriveBooking = defineRoute({
  id: 'arriveBooking',
  method: 'POST',
  path: `${BOOKING}/arrive`,
  summary: 'The patient is here (REQ-PAT-08). Once, and only for a scheduled booking.',
  access: manage,
  body: z.strictObject({}),
  response: booking,
});

export const cancelBooking = defineRoute({
  id: 'cancelBooking',
  method: 'POST',
  path: `${BOOKING}/cancel`,
  summary: 'Cancels a scheduled booking, with a short reason. It stays in the list (D-23).',
  access: manage,
  body: z.strictObject({ reason: line(200).pipe(z.string().min(3)) }),
  response: booking,
});

export const BOOKING_ROUTES = [
  listBookings,
  listPatientBookings,
  createBooking,
  updateBooking,
  arriveBooking,
  cancelBooking,
] as const;
