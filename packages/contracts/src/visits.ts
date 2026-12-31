// Visits: ordering tests, and what was ordered (P1-08a). REQ-ORD-01 to 05,
// REQ-ORD-07, REQ-PRV-02, REQ-PRV-03, REQ-PAT-08. Screens: W-06, and W-04 for one
// patient's.
//
// Everyone with orders.read sees these answers, Finance and the front desk too.
// So they hold names, specimens and prices, and never a result (REQ-ACC-23).
import { z } from 'zod';
import { PICTURE_BODY_BYTES, pictureUpload } from './files.js';
import { PROVIDER_KINDS } from './providers.js';
import { defineRoute } from './routes.js';
import { line } from './text.js';

/** Lines in one cart. */
export const CART_MOST = 50;
/** A cash invoice is due this many days after it was made (D-29). */
export const CASH_DUE_DAYS = 7;
export const INVOICE_STATUSES = [
  'pending',
  'sent',
  'partially_paid',
  'paid',
  'overdue',
  'cancelled',
] as const;

const money = z.string().regex(/^\d{1,12}\.\d{2}$/);
/** In the lab's time zone, like bookings. */
const moment = z.strictObject({
  date: z.iso.date(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
const facility = line(200).nullable();
const specimen = line(60);

const createBody = z.strictObject({
  patientId: z.uuid(),
  /** The arrived booking this visit is for. null: the patient walked in. */
  bookingId: z.uuid().nullable(),
  /** Who asked for the tests. It never decides who pays (REQ-PRV-03). */
  requester: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('self') }),
    z.strictObject({ kind: z.literal('provider'), providerId: z.uuid(), facility }),
    z.strictObject({ kind: z.literal('person'), name: line(200), facility }),
  ]),
  /** Not later than now. */
  collected: moment,
  payment: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('cash') }),
    z.strictObject({
      mode: z.literal('credit'),
      /** The whole visit is billed to it. The patient owes nothing (REQ-PRV-02). */
      providerId: z.uuid(),
      memberNumber: line(40).nullable(),
      /** The patient asked us not to share with the provider who requested it (D-87). */
      keepFromRequester: z.boolean(),
    }),
  ]),
  items: z
    .array(
      z.strictObject({
        itemId: z.uuid(),
        /** One for each bench test: the test itself, or every test in the package. */
        specimens: z
          .array(z.strictObject({ testId: z.uuid(), specimen }))
          .min(1)
          .max(100),
      }),
    )
    .min(1)
    .max(CART_MOST),
  /** What the person saw. When prices changed since, nothing is saved. */
  expectedTotal: money,
});

const visit = z.strictObject({
  id: z.uuid(),
  visitNumber: z.string(),
  patient: z.strictObject({ id: z.uuid(), patientNumber: z.string(), fullName: z.string() }),
  bookingId: z.uuid().nullable(),
  openedAt: z.iso.datetime(),
  openedBy: z.string().nullable(),
  collected: moment,
  /** null: the patient asked for the tests ("Self"). */
  requester: z
    .strictObject({
      name: z.string(),
      providerId: z.uuid().nullable(),
      facility: z.string().nullable(),
    })
    .nullable(),
  /** Who pays. null: the patient, in cash. */
  billTo: z
    .strictObject({
      providerId: z.uuid(),
      name: z.string(),
      kind: z.enum(PROVIDER_KINDS),
      memberNumber: z.string().nullable(),
      keepFromRequester: z.boolean(),
    })
    .nullable(),
  /** A photo of the paper request is kept with the visit. Never what it says. */
  requestForm: z
    .strictObject({ addedAt: z.iso.datetime(), addedBy: z.string().nullable() })
    .nullable(),
  orders: z.array(
    z.strictObject({
      id: z.uuid(),
      code: z.string(),
      name: z.string(),
      isPackage: z.boolean(),
      price: money,
      /** Off the invoice and not for the bench. null: it still counts (D-114). */
      cancelled: z
        .strictObject({ at: z.iso.datetime(), by: z.string().nullable(), reason: z.string() })
        .nullable(),
      /** The bench has entered something for it, so it can't be cancelled (REQ-ORD-06). */
      started: z.boolean(),
      /** What goes to the bench. */
      tests: z.array(
        z.strictObject({ id: z.uuid(), code: z.string(), name: z.string(), specimen: z.string() }),
      ),
    }),
  ),
  invoice: z.strictObject({
    id: z.uuid(),
    invoiceNumber: z.string(),
    status: z.enum(INVOICE_STATUSES),
    issueDate: z.iso.date(),
    /** null: on credit. The provider's own invoice has the date. */
    dueDate: z.iso.date().nullable(),
    /** Of the orders that aren't cancelled, less any discount. */
    total: money,
    /** Once it is more than 0, no order can be cancelled (D-114). */
    paid: money,
  }),
});

const read = { kind: 'lab', permission: 'orders.read' } as const;

export const createVisit = defineRoute({
  id: 'createVisit',
  method: 'POST',
  path: '/labs/:labId/visits',
  summary:
    'Opens a visit with its orders and its invoice, all or nothing (REQ-ORD-04). The server sets the prices and the total. When they are not what the person saw, or a package holds other tests now, the answer is ORDER_CHANGED and nothing is saved. The Idempotency-Key stops a double (REQ-ORD-05).',
  access: { kind: 'lab', permission: 'orders.create' },
  idempotent: true,
  body: createBody,
  status: 201,
  // Kept with the Idempotency-Key for a day, so it holds nothing about the person.
  response: z.strictObject({ id: z.uuid() }),
});

export const getVisit = defineRoute({
  id: 'getVisit',
  method: 'GET',
  path: '/labs/:labId/visits/:visitId',
  summary:
    'One visit: who asked, who pays, what was ordered and the invoice. Never a result. Every look is recorded (SEC-B-15).',
  access: read,
  recordsView: true,
  response: visit,
});

export const listPatientVisits = defineRoute({
  id: 'listPatientVisits',
  method: 'GET',
  path: '/labs/:labId/patients/:patientId/visits',
  summary: "One patient's visits, latest first, 100 at most. Every look is recorded (SEC-B-15).",
  access: read,
  recordsView: true,
  response: z.strictObject({ data: z.array(visit) }),
});

export const cancelOrder = defineRoute({
  id: 'cancelOrder',
  method: 'POST',
  path: '/labs/:labId/orders/:orderId/cancel',
  summary:
    'Cancels a pending order: a test or a whole package, with a short reason (REQ-ORD-06). It comes off the invoice, and stays on the visit as cancelled. The last one cancels the invoice too. ORDER_PAID when anything is paid (D-114), ORDER_HAS_RESULTS once a test has a result.',
  access: { kind: 'lab', permission: 'orders.cancel' },
  body: z.strictObject({ reason: line(200).pipe(z.string().min(3)) }),
  status: 204,
  response: z.null(),
});

const requestFormPath = '/labs/:labId/visits/:visitId/request-form';

export const getRequestForm = defineRoute({
  id: 'getRequestForm',
  method: 'GET',
  path: requestFormPath,
  summary:
    'The photo of the paper request on a visit (D-105), as the picture service made it. Also needs orders.create or results.read: it can hold clinical notes, and billing needs none of them. Every look is recorded (SEC-B-15).',
  access: read,
  recordsView: true,
  /** A data: URL of a JPEG, for an <img>. */
  response: z.strictObject({ image: z.string() }),
});

export const setRequestForm = defineRoute({
  id: 'setRequestForm',
  method: 'PUT',
  path: requestFormPath,
  summary:
    'Adds or replaces the photo of the paper request: a PNG or JPEG up to 1 MB, in base64. It is made into a new picture and what was sent is not kept (SEC-B-33).',
  access: { kind: 'lab', permission: 'orders.create' },
  body: z.strictObject({ image: pictureUpload }),
  maxBodyBytes: PICTURE_BODY_BYTES,
  status: 204,
  response: z.null(),
});

export const removeRequestForm = defineRoute({
  id: 'removeRequestForm',
  method: 'DELETE',
  path: requestFormPath,
  summary: 'Takes the photo off the visit, for example when it is of another patient.',
  access: { kind: 'lab', permission: 'orders.create' },
  status: 204,
  response: z.null(),
});

const erases = { kind: 'lab', permission: 'orders.erase_form' } as const;

export const listRequestForms = defineRoute({
  id: 'listRequestForms',
  method: 'GET',
  path: '/labs/:labId/visits/:visitId/request-forms',
  summary:
    'Every request form photo this visit ever had, latest first: who added it, and who erased it and why (D-116). Never a picture. For a Lab Admin.',
  access: erases,
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        id: z.uuid(),
        addedAt: z.iso.datetime(),
        addedBy: z.string().nullable(),
        /** null: on the visit now. */
        removedAt: z.iso.datetime().nullable(),
        erased: z
          .strictObject({ at: z.iso.datetime(), by: z.string().nullable(), reason: z.string() })
          .nullable(),
      }),
    ),
  }),
});

export const eraseRequestForm = defineRoute({
  id: 'eraseRequestForm',
  method: 'POST',
  path: '/labs/:labId/request-forms/:formId/erase',
  summary:
    "Erases a photo of another patient's request form for good (D-116, SEC-C-78), on the visit now or taken off before. It is gone from the visit at once, and every stored version within the hour. Who, when and why stay. Needs a fresh code. Erasing it again changes nothing.",
  access: erases,
  stepUp: true,
  body: z.strictObject({ reason: line(200).pipe(z.string().min(3)) }),
  status: 204,
  response: z.null(),
});

export const VISIT_ROUTES = [
  createVisit,
  getVisit,
  listPatientVisits,
  cancelOrder,
  getRequestForm,
  setRequestForm,
  removeRequestForm,
  listRequestForms,
  eraseRequestForm,
] as const;
