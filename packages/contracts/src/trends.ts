// One test of one patient over time (P1-14). REQ-LAB-13. Screen: the Trends card of W-04.
//
// Results, so results.read: Finance and the front desk never reach one (REQ-ACC-23).
import { z } from 'zod';
import { BENCH_KINDS, flag, usedRange } from './results.js';
import { defineRoute } from './routes.js';

/** Points in one answer. The newest ones. */
export const TREND_POINTS_MOST = 500;
/** Exports of one person in an hour (security/65). */
export const TREND_EXPORTS_MOST = 10;

const PATIENT = '/labs/:labId/patients/:patientId';
const read = { kind: 'lab', permission: 'results.read' } as const;
/** As it was on the day of the newest result. */
const test = {
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(BENCH_KINDS),
  unit: z.string().nullable(),
};

export const listPatientTests = defineRoute({
  id: 'listPatientTests',
  method: 'GET',
  path: `${PATIENT}/tests`,
  summary:
    'The tests this patient has released results for, by name, with how many (REQ-LAB-13). Tests of a package one by one. Every look is recorded (SEC-B-15).',
  access: read,
  recordsView: true,
  response: z.strictObject({
    data: z.array(z.strictObject({ ...test, results: z.int() })),
  }),
});

export const getTrend = defineRoute({
  id: 'getTrend',
  method: 'GET',
  path: `${PATIENT}/trends/:testId`,
  summary:
    'The released results of one test of one patient, oldest first, the newest 500 (REQ-LAB-13). An amendment counts once it is released. from: the first day the sample was taken, in the lab. changed: what is not as in the point before. Every look is recorded (SEC-B-15).',
  access: read,
  recordsView: true,
  query: z.strictObject({ from: z.iso.date().optional() }),
  response: z.strictObject({
    test: z.strictObject(test),
    /** There are older ones. */
    more: z.boolean(),
    points: z.array(
      z.strictObject({
        visitId: z.uuid(),
        visitNumber: z.string(),
        /** When the sample was taken, in the lab. */
        collected: z.strictObject({ date: z.iso.date(), time: z.string() }),
        kind: z.enum(BENCH_KINDS),
        value: z.string(),
        unit: z.string().nullable(),
        flag,
        /** The one that gave the flag. */
        range: usedRange.nullable(),
        changed: z.array(z.enum(['unit', 'range'])),
      }),
    ),
  }),
});

export const exportTrend = defineRoute({
  id: 'exportTrend',
  method: 'POST',
  path: `${PATIENT}/trends/:testId/export`,
  summary:
    'Records that someone takes the chart out, and answers a PDF, or what to write on a picture that their browser draws (REQ-LAB-14). Nothing is stored (security/65). No patient name: both carry the patient ID. Only a verified lab, and 10 an hour for each person.',
  access: read,
  body: z.strictObject({ format: z.enum(['png', 'pdf']), from: z.iso.date().nullable() }),
  response: z.strictObject({
    lab: z.string(),
    patientNumber: z.string(),
    /** Now, in the lab. */
    exported: z.strictObject({ date: z.iso.date(), time: z.string() }),
    /** The file itself, in base64. null: a picture, which the browser draws. */
    pdf: z.base64().nullable(),
  }),
});

export const TREND_ROUTES = [listPatientTests, getTrend, exportTrend] as const;
