// The order being made (W-06): what was typed and picked, and what it comes to.
// REQ-ORD-01, 02, 07, REQ-PRV-02, 03. Prices here are what the person sees. The
// server sets the real ones, and refuses when they differ.
//
// null means "not touched": then it follows the patient, the booking or the clock.
// Those are loaded, so they go when a shared computer locks (SEC-C-51).
import type { createVisit, SentBodyOf } from '@labflow/contracts';
import type { Booking } from '../../shared/data/bookings.js';
import { sumOf } from '../../shared/data/bookings.js';
import type { Item, Row } from '../../shared/data/catalogue.js';
import type { Patient } from '../../shared/data/patients.js';

export interface Line {
  readonly itemId: string;
  /** The price when it was put in the cart. */
  readonly seen: string;
  /** Picked by the person, by bench test. The rest follow the catalogue. */
  readonly specimens: Readonly<Record<string, string>>;
}
export interface OrderForm {
  readonly self: boolean;
  readonly requesterId: string | null;
  readonly requester: string;
  readonly facility: string;
  readonly date: string | null;
  readonly time: string | null;
  readonly mode: 'cash' | 'credit' | null;
  readonly billTo: string | null;
  readonly member: string | null;
  readonly keep: boolean;
  readonly lines: readonly Line[] | null;
}
export const EMPTY: OrderForm = {
  self: false,
  requesterId: null,
  requester: '',
  facility: '',
  date: null,
  time: null,
  mode: null,
  billTo: null,
  member: null,
  keep: false,
  lines: null,
};

export interface BenchTest {
  readonly id: string;
  readonly name: string;
  /** null: nobody said yet. */
  readonly specimen: string | null;
}
export interface CartLine {
  readonly itemId: string;
  readonly name: string;
  readonly isPackage: boolean;
  readonly price: string;
  readonly seen: string;
  /** null: a package whose tests are not loaded yet. */
  readonly tests: readonly BenchTest[] | null;
  /** It was made inactive, or lost its price. */
  readonly gone: boolean;
}

type Orderable = Row & { readonly price: string };
const orderable = (i: Row | undefined): i is Orderable => i?.active === true && i.price !== null;

/** What was booked and can still be ordered, and the names of what can't. */
export function fromBooking(
  booking: Pick<Booking, 'tests'> | null,
  items: readonly Row[],
): { readonly lines: readonly Line[]; readonly left: readonly string[] } {
  const found = (booking?.tests ?? []).map((t) => [t, items.find((i) => i.id === t.id)] as const);
  return {
    lines: found.flatMap(([, i]) =>
      orderable(i) ? [{ itemId: i.id, seen: i.price, specimens: {} }] : [],
    ),
    left: found.flatMap(([t, i]) => (orderable(i) ? [] : [t.name])),
  };
}

export function cartOf(
  lines: readonly Line[],
  items: readonly Row[],
  packages: ReadonlyMap<string, Pick<Item, 'tests'>>,
): CartLine[] {
  return lines.map(({ itemId, seen, specimens }) => {
    const item = items.find((i) => i.id === itemId);
    const isPackage = item?.kind === 'package';
    const inside = isPackage ? packages.get(itemId)?.tests : item && [item];
    return {
      itemId,
      name: item?.name ?? 'This test',
      isPackage,
      price: item?.price ?? '0.00',
      seen,
      tests:
        inside?.map(({ id, name }) => ({
          id,
          name,
          specimen: specimens[id] ?? items.find((i) => i.id === id)?.specimen ?? null,
        })) ?? null,
      gone: !orderable(item),
    };
  });
}

export const subtotalOf = (cart: readonly CartLine[]): string => sumOf(cart.map((l) => l.price));
export const changedPrices = (cart: readonly CartLine[]): number =>
  cart.filter((l) => !l.gone && l.price !== l.seen).length;
export const benchTests = (cart: readonly CartLine[]): number =>
  cart.reduce((sum, l) => sum + (l.tests?.length ?? 0), 0);
export const countOf = (n: number, one: string): string =>
  `${String(n)} ${one}${n === 1 ? '' : 's'}`;

/** How this visit is paid: as picked, or else as the patient usually pays. */
export function paymentOf(form: OrderForm, usual: Patient['usualPayer']) {
  const mode = form.mode ?? (usual ? 'credit' : 'cash');
  const billTo = form.billTo ?? (usual?.active ? usual.providerId : '');
  // The number belongs to the usual provider, so it goes with that one only.
  const usualNumber = usual?.providerId === billTo ? (usual.memberNumber ?? '') : '';
  return { mode, billTo, member: form.member ?? usualNumber } as const;
}

export type OrderErrors = Partial<
  Record<'requester' | 'facility' | 'date' | 'time' | 'billTo' | 'member', string>
> & { readonly lines?: Readonly<Record<string, string>> };
type Sent = SentBodyOf<typeof createVisit>;

const GONE = "This can't be ordered any more. Remove it.";
export function check(
  form: OrderForm,
  patient: Patient,
  bookingId: string | null,
  when: { readonly date: string; readonly time: string },
  cart: readonly CartLine[],
):
  | { readonly ok: true; readonly body: Sent }
  | { readonly ok: false; readonly errors: OrderErrors } {
  const { mode, billTo, member } = paymentOf(form, patient.usualPayer);
  const name = form.requester.trim();
  const facility = form.facility.trim() || null;
  const lines: Record<string, string> = {};
  for (const l of cart) {
    const missing = l.tests?.filter((t) => t.specimen === null).length ?? 0;
    if (l.gone) lines[l.itemId] = GONE;
    else if (missing > 0) {
      lines[l.itemId] = l.isPackage
        ? `Choose a specimen for ${countOf(missing, 'test')}.`
        : 'Choose a specimen.';
    }
  }
  const errors: OrderErrors = {
    ...(!form.self && form.requesterId === null && name === ''
      ? { requester: 'Say who asked for the tests, or tick Self.' }
      : {}),
    ...(when.date === '' ? { date: 'Pick a date.' } : {}),
    ...(when.time === '' ? { time: 'Pick a time.' } : {}),
    ...(mode === 'credit' && billTo === '' ? { billTo: 'Pick who pays.' } : {}),
    ...(Object.keys(lines).length > 0 ? { lines } : {}),
  };
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      patientId: patient.id,
      bookingId,
      requester: form.self
        ? { kind: 'self' }
        : form.requesterId === null
          ? { kind: 'person', name, facility }
          : { kind: 'provider', providerId: form.requesterId, facility },
      collected: when,
      payment:
        mode === 'cash'
          ? { mode }
          : {
              mode,
              providerId: billTo,
              memberNumber: member.trim() || null,
              keepFromRequester: form.keep && !form.self && form.requesterId !== null,
            },
      items: cart.map((l) => ({
        itemId: l.itemId,
        specimens: (l.tests ?? []).map((t) => ({ testId: t.id, specimen: t.specimen ?? '' })),
      })),
      expectedTotal: subtotalOf(cart),
    },
  };
}

const PLACES = [
  ['/body/requester/facility', 'facility'],
  ['/body/requester', 'requester'],
  ['/body/collected/date', 'date'],
  ['/body/collected', 'time'],
  ['/body/payment/memberNumber', 'member'],
  ['/body/payment', 'billTo'],
] as const;
/** What the API refused, by field. */
export function errorsFrom(
  refused: readonly { readonly pointer: string; readonly message?: string | undefined }[],
  body: Sent,
): OrderErrors {
  const found: { -readonly [K in keyof OrderErrors]: OrderErrors[K] } = {};
  const lines: Record<string, string> = {};
  for (const { pointer, message = 'Check this.' } of refused) {
    const line = body.items[Number(/^\/body\/items\/(\d+)/.exec(pointer)?.[1])];
    const place = PLACES.find(([start]) => pointer.startsWith(start));
    if (line) lines[line.itemId] = message;
    else if (place) found[place[1]] = message;
  }
  return Object.keys(lines).length > 0 ? { ...found, lines } : found;
}
