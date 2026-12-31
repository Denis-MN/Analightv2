// The bench of one lab (W-07, W-08). Names and results, so never useKept() (SEC-C-51).
// The keys sit under the visits, so cancelling an order brings the bench up to date too.
import {
  getVisitResults,
  listApprovals,
  listResultVersions,
  listWorklist,
  type AnswerOf,
  type ResultFlag,
} from '@labflow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { call } from '../lib/api.js';
import { visitsKey } from './visits.js';

export type Worklist = AnswerOf<typeof listWorklist>;
export type BenchVisit = Worklist['data'][number];
export type VisitResults = AnswerOf<typeof getVisitResults>;
export type BenchTest = VisitResults['tests'][number];
export type ResultVersion = AnswerOf<typeof listResultVersions>['data'][number];
export type Range = NonNullable<BenchTest['range']>;
export type Queue = AnswerOf<typeof listApprovals>;
export type Waiting = Queue['data'][number];
export type QueueList = keyof Queue['counts'];

export const benchKey = (labId: string) => [...visitsKey(labId), 'bench'] as const;
export const worklistKey = (labId: string) => [...benchKey(labId), 'list'] as const;

export const worklistQuery = (
  labId: string,
  query:
    { status: 'pending' | 'returned' } | { status: 'completed' | 'all'; from: string; to: string },
) =>
  queryOptions({
    queryKey: [...worklistKey(labId), query],
    queryFn: ({ signal }) => call(listWorklist, { params: { labId }, query, signal }),
  });
export const approvalsKey = (labId: string) => [...benchKey(labId), 'approvals'] as const;
export const approvalsQuery = (labId: string, status: QueueList) =>
  queryOptions({
    queryKey: [...approvalsKey(labId), status],
    queryFn: ({ signal }) => call(listApprovals, { params: { labId }, query: { status }, signal }),
  });
/** Each call is a look at the patient, and is recorded (SEC-B-15). */
export const visitResultsQuery = (labId: string, visitId: string) =>
  queryOptions({
    queryKey: [...benchKey(labId), 'visit', visitId],
    queryFn: () => call(getVisitResults, { params: { labId, visitId } }),
  });
export const versionsQuery = (labId: string, orderTestId: string) =>
  queryOptions({
    queryKey: [...benchKey(labId), 'versions', orderTestId],
    queryFn: async () => (await call(listResultVersions, { params: { labId, orderTestId } })).data,
  });

/** "35 min", "2 h", "3 days". */
export function waited(since: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)} h`;
  const days = Math.floor(hours / 24);
  return `${String(days)} ${days === 1 ? 'day' : 'days'}`;
}
const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
export const momentOf = (at: string): string => moment.format(Date.parse(at));
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
export const dateOf = (at: string): string => date.format(Date.parse(at));
/** Who let this version out, and when. undefined: nobody did. */
export const outStep = (version: ResultVersion): ResultVersion['steps'][number] | undefined =>
  version.steps.find((s) => s.step === 'approve' || s.step === 'release');
const clock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' });
export const clockOf = (at: string): string => clock.format(Date.parse(at));
/** "1 result", "3 results". */
export const countOf = (n: number, one: string, more = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : more}`;

/** The words say it, the colour only helps (W-08, W-12). */
export const FLAGS: Readonly<
  Record<ResultFlag, { readonly label: string; readonly className: string }>
> = {
  critical_low: { label: 'Critical low', className: 'bg-danger text-on-primary' },
  low: { label: 'L · Low', className: 'bg-badge-blue-bg text-badge-blue-fg' },
  normal: { label: 'N · Normal', className: 'bg-badge-neutral-bg text-badge-neutral-fg' },
  high: { label: 'H · High', className: 'bg-badge-red-bg text-badge-red-fg' },
  critical_high: { label: 'Critical high', className: 'bg-danger text-on-primary' },
};

/** "4.5 g/L", "Positive", or the words. */
export const valueLabel = (value: string, kind: BenchTest['kind'], unit: string | null): string =>
  kind === 'binary'
    ? value === 'positive'
      ? 'Positive'
      : 'Negative'
    : `${value}${unit === null ? '' : ` ${unit}`}`;

/** "4.0 to 11.5", "4.0 or more", "Up to 11.5". */
export const limitsLabel = ({ low, high }: Range): string =>
  low !== null && high !== null
    ? `${low} to ${high}`
    : low !== null
      ? `${low} or more`
      : `Up to ${high ?? ''}`;

/** "Any sex, 12 y and over". */
export function whoLabel({ sex, fromMonths, toMonths }: Range): string {
  const who = sex === null ? 'Any sex' : sex === 'female' ? 'Female' : 'Male';
  const years = fromMonths % 12 === 0 && (toMonths ?? 0) % 12 === 0;
  const n = (months: number) => String(years ? months / 12 : months);
  const unit = years ? 'y' : 'mo';
  if (toMonths === null) {
    return fromMonths === 0 ? `${who}, any age` : `${who}, ${n(fromMonths)} ${unit} and over`;
  }
  return fromMonths === 0
    ? `${who}, under ${n(toMonths)} ${unit}`
    : `${who}, ${n(fromMonths)} to under ${n(toMonths)} ${unit}`;
}
