// The bench: the worklist, a visit's tests, and entering results (P1-09a).
// REQ-LAB-01 to 06, REQ-LAB-12. Amending a released one: REQ-LAB-10, REQ-LAB-11.
import type { FastifyInstance } from 'fastify';
import {
  ageFrom,
  amendResult,
  BINARY_RESULTS,
  flagOf,
  getVisitResults,
  isCritical,
  listResultVersions,
  listWorklist,
  numberResult,
  rangeFor,
  setResult,
  withdrawAmendment,
  WORKLIST_DAYS,
  WORKLIST_MOST,
  type BodyOf,
  type ErrorCode,
  type FieldError,
  type ResponseOf,
} from '@labflow/contracts';
import { bookings, designatedDoctor, results, type TenantDb } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { withinPatientLimit } from './patient-limit.js';

const DAY = 86_400_000;

type VisitView = ResponseOf<typeof getVisitResults>;
type VersionView = ResponseOf<typeof listResultVersions>['data'][number];
type Sex = VisitView['patient']['sex'];

const wrong = (pointer: string, code: string, message: string): AppError => {
  const error: FieldError = { pointer, code, message };
  return new AppError('VALIDATION_FAILED', [error]);
};

export const visitView = (v: results.BenchVisit) => {
  const { ageMonths, ageEstimated, ...patient } = v.patient;
  return {
    visitId: v.visitId,
    visitNumber: v.visitNumber,
    patient: {
      ...patient,
      sex: patient.sex as Sex,
      age: ageFrom(ageMonths, ageEstimated),
    },
    ordered: v.ordered,
    collected: v.collected,
    requestedBy: v.requestedBy,
  };
};
const versionView = (r: results.ResultVersion): VersionView => ({
  ...r,
  flag: r.flag as VersionView['flag'],
  enteredAt: r.enteredAt.toISOString(),
  steps: r.steps.map((s) => ({ ...s, at: s.at.toISOString() })),
});
const rangeOf = ({ kind, ranges, patient }: results.BenchTest & results.BenchVisit) =>
  kind === 'number' ? rangeFor(ranges, patient.sex as Sex, patient.ageMonths) : null;

/** What is kept for what was typed, or why not. */
function checked(test: results.BenchTest, typed: string): string {
  if (test.kind === 'text') return typed;
  if (test.kind === 'number') {
    const value = numberResult(typed);
    if (value !== null) return value;
    throw wrong('/body/value', 'not_a_number', 'Type a number, for example 4.5.');
  }
  if ((BINARY_RESULTS as readonly string[]).includes(typed)) return typed;
  throw wrong('/body/value', 'not_a_choice', 'Choose Positive or Negative.');
}

const NOT_SAVED: Readonly<Record<Exclude<results.NotSaved, 'unchanged'>, ErrorCode>> = {
  conflict: 'VERSION_CONFLICT',
  cancelled: 'ORDER_STATE_CONFLICT',
  released: 'RESULT_RELEASED',
  not_released: 'RESULT_NOT_RELEASED',
  closed: 'AMENDMENTS_CLOSED',
};
/** The next version of a result. reason: for an amendment only. */
async function save(
  db: TenantDb,
  orderTestId: string,
  body: Pick<BodyOf<typeof setResult>, 'version' | 'value' | 'note' | 'confirmed'>,
  reason: string | null,
): Promise<ResponseOf<typeof setResult>> {
  const test = await results.benchTest(db, orderTestId);
  if (!test) throw new AppError('NOT_FOUND');
  const value = checked(test, body.value);
  const range = rangeOf(test);
  const flag = range && flagOf(value, range);
  if (isCritical(flag) && !body.confirmed) {
    throw wrong('/body/confirmed', 'critical', 'Check this value.');
  }
  const { kind } = test;
  const { version, note } = body;
  const next = { kind, value, flag, range, note };
  const saved = await results.saveResult(db, orderTestId, version, next, reason);
  if (saved === 'unchanged') {
    throw wrong('/body/value', 'unchanged', 'This is what the released result says.');
  }
  if (typeof saved === 'string') throw new AppError(NOT_SAVED[saved]);
  return { version: saved, flag, stage: await results.stageOf(db, orderTestId) };
}

export function registerResultRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  add(app, deps, listWorklist, async ({ db, lab, query: { status, from, to } }) => {
    const look = async (which: Parameters<typeof results.worklist>[1], past = false) => {
      const found = await results.worklist(db, which, WORKLIST_MOST);
      const data = found.visits.slice(0, WORKLIST_MOST).map((v) => ({
        ...visitView(v),
        orders: v.orders.map((o) => ({
          ...o,
          tests: o.tests.map((t) => ({
            ...t,
            sentBack: t.sentBack && {
              ...t.sentBack,
              at: new Date(t.sentBack.at).toISOString(),
            },
          })),
        })),
      }));
      await results.recordWorklist(db, lab.labId, data.length, past);
      const answer: ResponseOf<typeof listWorklist> = {
        today: found.today,
        counts: {
          pending: found.pending,
          oldest: found.oldest?.toISOString() ?? null,
          returned: found.returned,
          completedToday: found.completedToday,
        },
        more: found.visits.length > WORKLIST_MOST,
        data,
      };
      return { shown: data.length, answer };
    };
    if (status === 'pending' || status === 'returned') {
      if (from !== undefined || to !== undefined) {
        throw wrong('/query/from', 'shows_every_day', 'This list shows every day.');
      }
      return (await look({ status })).answer;
    }
    const days =
      from === undefined || to === undefined ? 0 : (Date.parse(to) - Date.parse(from)) / DAY + 1;
    if (from === undefined || to === undefined || days < 1 || days > WORKLIST_DAYS) {
      throw wrong('/query/to', 'days', `From 1 to ${String(WORKLIST_DAYS)} days.`);
    }
    // As for bookings: yesterday, in the lab, is still today's work (SEC-C-74).
    const { today } = await bookings.clock(db);
    const past = Date.parse(to) < Date.parse(today) - DAY;
    return past
      ? withinPatientLimit(db, email, lab, () => look({ status, from, to }, true))
      : (await look({ status, from, to })).answer;
  });

  add(app, deps, getVisitResults, async ({ db, lab, params: { visitId } }) => {
    const tests = await results.visitTests(db, visitId);
    const [first] = tests;
    if (!first) throw new AppError('NOT_FOUND');
    const doctor = await designatedDoctor.releasesUnder(db);
    const waits = tests.some((t) => t.stage === 'release');
    return {
      ...visitView(first),
      doctor: doctor && (doctor.now || waits) ? doctor.name : null,
      tests: tests.map((t) => ({
        id: t.id,
        package: t.package,
        code: t.code,
        name: t.name,
        kind: t.kind,
        unit: t.unit,
        specimen: t.specimen,
        range: rangeOf(t),
        stage: t.stage,
        result: t.result && versionView(t.result),
        amends: t.amends && versionView(t.amends),
        amending: t.amendable && {
          until: t.amendable.until.toISOString(),
          open: t.amendable.open,
          allowed:
            lab.permissions.has('results.amend') &&
            (t.amendable.open || lab.permissions.has('results.amend_late')),
        },
        previous: t.previous && {
          ...t.previous,
          flag: t.previous.flag as VersionView['flag'],
        },
      })),
    };
  });

  add(app, deps, setResult, async ({ db, params: { orderTestId }, body }) =>
    save(db, orderTestId, body, null),
  );

  // The database also refuses a late one, whatever the permissions said (REQ-LAB-11).
  add(app, deps, amendResult, async ({ db, params: { orderTestId }, body }) =>
    save(db, orderTestId, body, body.reason),
  );

  add(app, deps, withdrawAmendment, async ({ db, params: { orderTestId }, body }) => {
    const refused = await results.withdrawAmendment(db, orderTestId, body.version);
    if (refused === 'unknown') throw new AppError('NOT_FOUND');
    if (refused === 'conflict') throw new AppError('VERSION_CONFLICT');
    if (refused === 'step') throw new AppError('RESULT_STEP_CONFLICT');
    return null;
  });

  add(app, deps, listResultVersions, async ({ db, params: { orderTestId } }) => {
    const found = await results.versions(db, orderTestId);
    if (!found) throw new AppError('NOT_FOUND');
    return { data: found.map(versionView) };
  });
}
