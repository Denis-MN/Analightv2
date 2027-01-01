// The bench (P1-09a). REQ-LAB-01 to 04, REQ-LAB-06, REQ-LAB-12. Screens: W-07 and
// W-08, and the history drawer of W-10.
//
// Every route here needs results.read or results.enter, so Finance and the front
// desk never reach one (REQ-ACC-23). Approving and sending back are in approvals.ts.
import { z } from 'zod';
import type { TestRange } from './catalog.js';
import { age, SEXES } from './patients.js';
import { defineRoute } from './routes.js';
import { lines } from './text.js';

export const BENCH_KINDS = ['number', 'binary', 'text'] as const;
export const BINARY_RESULTS = ['positive', 'negative'] as const;
export const RESULT_FLAGS = ['critical_low', 'low', 'normal', 'high', 'critical_high'] as const;
export type ResultFlag = (typeof RESULT_FLAGS)[number];

/** Visits in one answer of the worklist. */
export const WORKLIST_MOST = 200;
/** Finished visits are asked for a day or a week at a time, like bookings. */
export const WORKLIST_DAYS = 7;

const NUMBER = /^(-?)0*(\d{1,12})(?:\.(\d{1,6}))?$/;
/** A typed number as it is kept: "04.50" is "4.50". null: not a number we take. */
export function numberResult(typed: string): string | null {
  const found = NUMBER.exec(typed.trim());
  if (!found) return null;
  const [, sign = '', whole = '', decimals] = found;
  const value = decimals === undefined ? whole : `${whole}.${decimals}`;
  return /[1-9]/.test(value) ? sign + value : value;
}

/** Exact, unlike a float: 4.1 is never a little under 4.10. */
const exact = (value: string): bigint => {
  const [whole = '0', decimals = ''] = value.replace('-', '').split('.');
  const size = BigInt(whole + decimals.padEnd(6, '0'));
  return value.startsWith('-') ? -size : size;
};

/** Both limits belong to the normal range. Both critical limits are not critical yet. */
export function flagOf(value: string, range: TestRange): ResultFlag {
  const v = exact(value);
  const below = (limit: string | null) => limit !== null && v < exact(limit);
  const above = (limit: string | null) => limit !== null && v > exact(limit);
  if (below(range.veryLow)) return 'critical_low';
  if (above(range.veryHigh)) return 'critical_high';
  if (below(range.low)) return 'low';
  if (above(range.high)) return 'high';
  return 'normal';
}
export const isCritical = (flag: ResultFlag | null): boolean =>
  flag === 'critical_low' || flag === 'critical_high';

const moment = z.strictObject({ date: z.iso.date(), time: z.string() });
const limit = z.string().nullable();
export const usedRange = z.strictObject({
  sex: z.enum(['female', 'male']).nullable(),
  fromMonths: z.number().int(),
  toMonths: z.number().int().nullable(),
  low: limit,
  high: limit,
  veryLow: limit,
  veryHigh: limit,
});
/** pending: no result yet. check, approve: waits for that step.
 * release: the Technician still has to release it (REQ-LAB-09). returned: sent back. */
export const TEST_STAGES = [
  'pending',
  'check',
  'approve',
  'release',
  'returned',
  'released',
] as const;
export type TestStage = (typeof TEST_STAGES)[number];
/** The same for the bench. checked: the first of two steps is done. */
export const BENCH_STATUSES = [
  'pending',
  'entered',
  'checked',
  'to_release',
  'returned',
  'released',
] as const;
export type BenchStatus = (typeof BENCH_STATUSES)[number];

const patient = z.strictObject({
  id: z.uuid(),
  patientNumber: z.string(),
  fullName: z.string(),
  sex: z.enum(SEXES),
  /** On the day the sample was taken. */
  age,
});
export const visitFields = {
  visitId: z.uuid(),
  visitNumber: z.string(),
  patient,
  /** The day and the time in the lab. */
  ordered: moment,
  collected: moment,
  /** Who asked for the tests. null: the patient ("Self"). */
  requestedBy: z.string().nullable(),
};
export const flag = z.enum(RESULT_FLAGS).nullable();
const version = z.strictObject({
  version: z.number().int(),
  value: z.string(),
  flag,
  range: usedRange.nullable(),
  note: z.string().nullable(),
  /** Why a released result was amended (REQ-LAB-10). null: this is no amendment. */
  reason: z.string().nullable(),
  enteredBy: z.string().nullable(),
  enteredAt: z.iso.datetime(),
  /** What happened to this version since, oldest first (REQ-LAB-07, REQ-LAB-15). */
  steps: z.array(
    z.strictObject({
      /** withdraw: an amendment that was taken back. The released version stays. */
      step: z.enum(['check', 'approve', 'release', 'return', 'withdraw']),
      by: z.string().nullable(),
      /** release only: the designated Doctor whose name the report carries (REQ-LAB-09). */
      doctor: z.string().nullable(),
      at: z.iso.datetime(),
      /** return only: what the Technician should do. */
      comment: z.string().nullable(),
    }),
  ),
});

const read = { kind: 'lab', permission: 'results.read' } as const;

export const listWorklist = defineRoute({
  id: 'listWorklist',
  method: 'GET',
  path: '/labs/:labId/worklist',
  summary:
    'The bench, by visit, oldest first (REQ-LAB-01). pending: every visit with a test still to do, whatever day it is from, so none is forgotten. returned: every visit with a result sent back, whatever day. completed: finished in those days. all: ordered in those days. Up to seven days, in the lab, both included. No result values. Every list is recorded with how many it showed. One that ends before yesterday counts toward the 3,000 patients an hour of the search (SEC-C-74).',
  access: read,
  recordsItself: true,
  query: z.strictObject({
    status: z.enum(['pending', 'returned', 'completed', 'all']),
    /** Only for completed and all. */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  }),
  response: z.strictObject({
    /** The day in the lab now. */
    today: z.iso.date(),
    counts: z.strictObject({
      pending: z.number().int(),
      /** When the oldest of them was ordered. */
      oldest: z.iso.datetime().nullable(),
      returned: z.number().int(),
      completedToday: z.number().int(),
    }),
    /** There are more than fit in one answer. */
    more: z.boolean(),
    data: z.array(
      z.strictObject({
        ...visitFields,
        orders: z.array(
          z.strictObject({
            id: z.uuid(),
            name: z.string(),
            isPackage: z.boolean(),
            tests: z.array(
              z.strictObject({
                id: z.uuid(),
                name: z.string(),
                categoryId: z.uuid(),
                specimen: z.string(),
                status: z.enum(BENCH_STATUSES),
                /** An amendment is on its way. The released result still counts until then. */
                amending: z.boolean(),
                /** returned only: who sent it back, when, and what they ask for. */
                sentBack: z
                  .strictObject({
                    by: z.string().nullable(),
                    at: z.iso.datetime(),
                    comment: z.string(),
                  })
                  .nullable(),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
});

export const getVisitResults = defineRoute({
  id: 'getVisitResults',
  method: 'GET',
  path: '/labs/:labId/visits/:visitId/results',
  summary:
    'The tests of one visit in order, each with the range for this patient, the result now and the one before (W-08, W-09). Cancelled orders are left out. Every look is recorded (SEC-B-15).',
  access: read,
  recordsView: true,
  response: z.strictObject({
    ...visitFields,
    /**
     * The designated Doctor whose name results released here would carry (REQ-LAB-09).
     * null: this lab's results wait for an approval.
     */
    doctor: z.string().nullable(),
    tests: z.array(
      z.strictObject({
        id: z.uuid(),
        /** The package it was ordered in. null: ordered by itself. */
        package: z.string().nullable(),
        code: z.string(),
        name: z.string(),
        kind: z.enum(BENCH_KINDS),
        unit: z.string().nullable(),
        specimen: z.string(),
        /** For the patient's sex and age. null: a result shows without a flag. */
        range: usedRange.nullable(),
        stage: z.enum(TEST_STAGES),
        /** null: pending. */
        result: version.nullable(),
        /** The released version that `result` would replace. null: no amendment is on its way. */
        amends: version.nullable(),
        /** null: never released, so there is nothing to amend. */
        amending: z
          .strictObject({
            /** When the lab's usual time for it ends (REQ-LAB-11). */
            until: z.iso.datetime(),
            /** That is still to come. */
            open: z.boolean(),
            /** This person may, now. */
            allowed: z.boolean(),
          })
          .nullable(),
        /** The same test of the same patient, from the visit before. Never one sent back. */
        previous: z
          .strictObject({
            value: z.string(),
            unit: z.string().nullable(),
            flag,
            collectedOn: z.iso.date(),
          })
          .nullable(),
      }),
    ),
  }),
});

const TEST = '/labs/:labId/order-tests/:orderTestId';

export const setResult = defineRoute({
  id: 'setResult',
  method: 'PUT',
  path: `${TEST}/result`,
  summary:
    'Enters a result, or changes it. Each save is a new version (REQ-LAB-06). version: the one on the screen, 0 for none. VERSION_CONFLICT when someone saved another in the meantime. Sending the same again after a lost answer is fine and saves nothing twice. A result that was sent back needs a new version, even with the same value (REQ-LAB-15). A released one is refused: that is amendResult. The server works out the flag.',
  access: { kind: 'lab', permission: 'results.enter' },
  body: z.strictObject({
    version: z.number().int().min(0),
    /** A number as typed ("4.0"), "positive" or "negative", or plain text. */
    value: lines(60, 4000),
    note: lines(20, 1000).nullable(),
    /** The person checked a value beyond the critical limits. Refused without it. */
    confirmed: z.boolean(),
  }),
  /** stage: what it waits for now, under the steps of the lab. */
  response: z.strictObject({ version: z.number().int(), flag, stage: z.enum(TEST_STAGES) }),
});

export const REASON_MOST = 1000;

export const amendResult = defineRoute({
  id: 'amendResult',
  method: 'POST',
  path: `${TEST}/amendments`,
  summary:
    'Amends a released result: a new version with a reason, which waits for the steps of the lab again (REQ-LAB-10). Until it is released the old one counts. The same call changes an amendment that waits or was sent back. version: the one on the screen. After the time the lab allows only a Lab Admin who is also a Doctor may (REQ-LAB-11): AMENDMENTS_CLOSED for anyone else. RESULT_NOT_RELEASED when there is nothing to amend yet. Fresh MFA (REQ-ACC-16).',
  access: { kind: 'lab', permission: 'results.amend' },
  stepUp: true,
  body: z.strictObject({
    version: z.number().int().min(1),
    value: lines(60, 4000),
    note: lines(20, 1000).nullable(),
    reason: lines(20, REASON_MOST),
    confirmed: z.boolean(),
  }),
  response: z.strictObject({ version: z.number().int(), flag, stage: z.enum(TEST_STAGES) }),
  status: 200,
});

export const withdrawAmendment = defineRoute({
  id: 'withdrawAmendment',
  method: 'POST',
  path: `${TEST}/amendments/withdraw`,
  summary:
    'Takes an amendment back before it is released (W-10). The released result stays as it was, and the history keeps both. version: the one on the screen. VERSION_CONFLICT when it changed since, RESULT_STEP_CONFLICT when no amendment waits any more. Fresh MFA (REQ-ACC-16).',
  access: { kind: 'lab', permission: 'results.amend' },
  stepUp: true,
  body: z.strictObject({ version: z.number().int().min(1) }),
  response: z.null(),
  status: 204,
});

export const listResultVersions = defineRoute({
  id: 'listResultVersions',
  method: 'GET',
  path: `${TEST}/versions`,
  summary:
    'Every version of a result, newest first, with who and when (REQ-LAB-06). Every look is recorded (SEC-B-15).',
  access: read,
  recordsView: true,
  response: z.strictObject({ data: z.array(version) }),
});

export const RESULT_ROUTES = [
  listWorklist,
  getVisitResults,
  setResult,
  amendResult,
  withdrawAmendment,
  listResultVersions,
] as const;
