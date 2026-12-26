// Bookings of one lab (W-05, W-04). Patient names, so never useKept(). Every key
// starts with ['lab', labId, 'bookings'], so one call brings all of it up to date.
//
// Days are the lab's, as text: "2027-01-31". They are worked out as UTC, so the
// clock and time zone of this computer never move one.
import {
  listBookings,
  listPatientBookings,
  type AnswerOf,
  type BOOKING_STATUSES,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../../shared/lib/api.js';

export type Bookings = AnswerOf<typeof listBookings>;
export type Booking = Bookings['data'][number];
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const bookingsKey = (labId: string) => ['lab', labId, 'bookings'] as const;

export const bookingsQuery = (labId: string, from: string, to: string) =>
  queryOptions({
    queryKey: [...bookingsKey(labId), 'days', from, to],
    queryFn: ({ signal }) => call(listBookings, { params: { labId }, query: { from, to }, signal }),
  });

/** Each call is a look at the patient, and is recorded (SEC-B-15). */
export const patientBookingsQuery = (labId: string, patientId: string) =>
  queryOptions({
    queryKey: [...bookingsKey(labId), 'patient', patientId],
    queryFn: () => call(listPatientBookings, { params: { labId, patientId } }),
  });

export const STATUS: Readonly<
  Record<
    BookingStatus,
    { readonly label: string; readonly tone: 'blue' | 'amber' | 'green' | 'neutral' }
  >
> = {
  scheduled: { label: 'Scheduled', tone: 'blue' },
  arrived: { label: 'Arrived', tone: 'amber' },
  completed: { label: 'Completed', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

const DAY = 86_400_000;
const at = (day: string): number => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number): string =>
  new Date(at(day) + n * DAY).toISOString().slice(0, 10);
export const mondayOf = (day: string): string =>
  addDays(day, -((new Date(at(day)).getUTCDay() + 6) % 7));
export const weekOf = (day: string): string[] =>
  Array.from({ length: 7 }, (_, i) => addDays(mondayOf(day), i));

const short = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
/** "Wed 9 Dec" */
export const shortDay = (day: string): string => short.format(at(day)).replace(',', '');
/** "Today, Wed 9 Dec", and with the year when it is another one. */
export const dayTitle = (day: string, today: string): string =>
  day === today
    ? `Today, ${shortDay(day)}`
    : `${shortDay(day)}${day.slice(0, 4) === today.slice(0, 4) ? '' : ` ${day.slice(0, 4)}`}`;

/** Until the lab's own day is known: the day on this computer. */
export const dayHere = (now = new Date()): string =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');

/** The first one still to come. From a list in any order. */
export function nextBooking({ today, now, data }: Bookings): Booking | null {
  const when = (b: Booking): string => `${b.date} ${b.time}`;
  return (
    data
      .filter((b) => b.status === 'scheduled' && when(b) >= `${today} ${now}`)
      .sort((a, b) => (when(a) < when(b) ? -1 : 1))[0] ?? null
  );
}

/** "3400.00" for several prices. In cents, so nothing is rounded. */
export function sumOf(prices: readonly (string | null)[]): string {
  const cents = prices.reduce((sum, p) => sum + BigInt((p ?? '0.00').replace('.', '')), 0n);
  const text = cents.toString().padStart(3, '0');
  return `${text.slice(0, -2)}.${text.slice(-2)}`;
}
