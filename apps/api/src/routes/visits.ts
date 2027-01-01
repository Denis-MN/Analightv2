// Visits (P1-08a). REQ-ORD-01 to 05, REQ-ORD-07, REQ-PRV-02, REQ-PRV-03, REQ-PAT-08.
import type { FastifyInstance } from 'fastify';
import {
  CASH_DUE_DAYS,
  cancelOrder,
  createVisit,
  getVisit,
  listPatientVisits,
  type BodyOf,
  type ErrorCode,
  type FieldError,
  type ProviderKind,
  type ResponseOf,
} from '@labflow/contracts';
import {
  bookings,
  catalog,
  patients,
  providers,
  reports,
  visits,
  type CheckCodes,
  type TenantDb,
} from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { specimenList } from './catalog.js';

const PATIENT_MOST = 100;

type Body = BodyOf<typeof createVisit>;
type View = ResponseOf<typeof getVisit>;

const view = (v: visits.Visit): View => ({
  ...v,
  openedAt: v.openedAt.toISOString(),
  billTo: v.billTo && { ...v.billTo, kind: v.billTo.kind as ProviderKind },
  requestForm: v.requestForm && {
    ...v.requestForm,
    addedAt: v.requestForm.addedAt.toISOString(),
  },
  orders: v.orders.map((o) => ({
    ...o,
    cancelled: o.cancelled && { ...o.cancelled, at: new Date(o.cancelled.at).toISOString() },
    tests: [...o.tests],
  })),
  invoice: { ...v.invoice, status: v.invoice.status as View['invoice']['status'] },
});

/** Two decimals always, so this is exact. */
const cents = (price: string): number => Number(price.replace('.', ''));
const wrong = (pointer: string, code: string, message: string): FieldError => ({
  pointer,
  code,
  message,
});

const REFUSED: Readonly<Record<visits.VisitRefusal, ErrorCode | FieldError>> = {
  patient_inactive: 'PATIENT_DEACTIVATED',
  wrong_booking: 'VISIT_BOOKING_CONFLICT',
  booking_has_visit: 'VISIT_BOOKING_CONFLICT',
  collected_later: wrong('/body/collected', 'future', 'Pick a time up to now.'),
  collected_before_birth: wrong(
    '/body/collected',
    'before_birth',
    'This is before the patient was born.',
  ),
  // Both were active a moment ago.
  provider_inactive: wrong('/body/payment/providerId', 'not_active', 'Pick an active provider.'),
};
async function saving<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const why = visits.visitRefusal(error);
    if (why === null) throw error;
    const answer = REFUSED[why];
    throw typeof answer === 'string'
      ? new AppError(answer)
      : new AppError('VALIDATION_FAILED', [answer]);
  }
}

/** Who asked and who pays, with the provider's name as it is today. */
async function people(db: TenantDb, { requester, payment }: Body, errors: FieldError[]) {
  const active = async (id: string, pointer: string): Promise<string> => {
    const provider = await providers.getProvider(db, id);
    if (provider?.inactive === null) return provider.name;
    errors.push(wrong(pointer, 'not_active', 'Pick an active provider.'));
    return '';
  };
  if (payment.mode === 'credit') {
    await active(payment.providerId, '/body/payment/providerId');
    if (payment.keepFromRequester && requester.kind !== 'provider') {
      errors.push(
        wrong(
          '/body/payment/keepFromRequester',
          'no_provider',
          'No provider asked for these tests.',
        ),
      );
    }
  }
  return {
    billTo:
      payment.mode === 'cash'
        ? null
        : {
            providerId: payment.providerId,
            memberNumber: payment.memberNumber,
            keepFromRequester: payment.keepFromRequester,
          },
    requester:
      requester.kind === 'self'
        ? null
        : requester.kind === 'person'
          ? { name: requester.name, providerId: null, facility: requester.facility }
          : {
              name: await active(requester.providerId, '/body/requester/providerId'),
              providerId: requester.providerId,
              facility: requester.facility,
            },
  };
}

/** The cart at today's prices. The catalogue can't change under it until we commit. */
async function cart(db: TenantDb, body: Body, errors: FieldError[]) {
  const found = await catalog.orderable(
    db,
    body.items.map((i) => i.itemId),
  );
  const known = specimenList((await catalog.listItems(db)).map((i) => i.specimen));
  const spelt = (typed: string) =>
    known.find((s) => s.toLowerCase() === typed.toLowerCase()) ?? typed;
  const orders = body.items.flatMap(({ itemId, specimens }, i) => {
    const pointer = `/body/items/${String(i)}`;
    const item = found.get(itemId);
    if (body.items.findIndex((o) => o.itemId === itemId) < i) {
      errors.push(wrong(pointer, 'twice', 'Already in the cart.'));
      return [];
    }
    if (!item) {
      errors.push(wrong(pointer, 'not_active', 'Pick an active test.'));
      return [];
    }
    if (item.price === null) {
      errors.push(wrong(pointer, 'no_price', 'This test has no price yet.'));
      return [];
    }
    const sent = new Map(specimens.map((s) => [s.testId, spelt(s.specimen)]));
    const tests = item.tests.flatMap((test) => {
      const specimen = sent.get(test.id);
      return specimen === undefined ? [] : [{ test, specimen }];
    });
    // Exactly the tests that are in it now.
    const same = tests.length === item.tests.length && specimens.length === tests.length;
    const { code, name, isPackage, price } = item;
    return [{ itemId, code, name, isPackage, price, tests, same }];
  });
  const total = orders.reduce((sum, o) => sum + cents(o.price), 0);
  const changed = !orders.every((o) => o.same) || total !== cents(body.expectedTotal);
  return { orders, changed };
}

export function registerVisitRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  codes: CheckCodes,
  add: typeof addRoute,
): void {
  add(app, deps, createVisit, async ({ db, body }) => {
    const patient = await patients.getPatient(db, body.patientId);
    if (!patient) {
      throw new AppError('VALIDATION_FAILED', [
        wrong('/body/patientId', 'unknown', 'Pick a registered patient.'),
      ]);
    }
    if (patient.deactivatedAt) throw new AppError('PATIENT_DEACTIVATED');
    if (body.bookingId !== null) {
      const booking = await bookings.getBooking(db, body.bookingId);
      if (booking?.patient.id !== patient.id) {
        throw new AppError('VALIDATION_FAILED', [
          wrong('/body/bookingId', 'unknown', "This isn't a booking of this patient."),
        ]);
      }
      if (booking.status !== 'arrived' || booking.visitId !== null) {
        throw new AppError('VISIT_BOOKING_CONFLICT');
      }
    }
    const errors: FieldError[] = [];
    const who = await people(db, body, errors);
    const { orders, changed } = await cart(db, body, errors);
    if (errors.length > 0) throw new AppError('VALIDATION_FAILED', errors);
    if (changed) throw new AppError('ORDER_CHANGED');
    const id = await saving(() =>
      visits.createVisit(db, {
        patientId: patient.id,
        bookingId: body.bookingId,
        ...body.collected,
        ...who,
        orders,
        cashDueDays: CASH_DUE_DAYS,
      }),
    );
    return { id };
  });

  add(app, deps, getVisit, async ({ db, params: { visitId } }) => {
    const visit = await visits.getVisit(db, visitId);
    if (!visit) throw new AppError('NOT_FOUND');
    return view(visit);
  });

  add(app, deps, cancelOrder, async ({ db, params: { orderId }, body }) => {
    const answer = await visits.cancelOrder(db, orderId, body.reason);
    if (answer === 'missing') throw new AppError('NOT_FOUND');
    if (answer === 'paid') throw new AppError('ORDER_PAID');
    if (answer === 'billed') throw new AppError('INVOICE_BILLED');
    if (answer === 'has_results') throw new AppError('ORDER_HAS_RESULTS');
    if (answer === 'conflict') throw new AppError('ORDER_STATE_CONFLICT');
    // Its report may have waited for this order alone (D-119).
    await reports.finishReport(db, orderId, codes);
    return null;
  });

  add(app, deps, listPatientVisits, async ({ db, params: { patientId } }) => {
    if (!(await patients.getPatient(db, patientId))) throw new AppError('NOT_FOUND');
    return { data: (await visits.patientVisits(db, patientId, PATIENT_MOST)).map(view) };
  });
}
