// The Trends card of a patient (W-04). REQ-LAB-13, REQ-ACC-23, SEC-C-51. Only for people who
// may read results.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { countOf, limitsLabel, valueLabel } from '../../shared/data/results.js';
import {
  patientTestsQuery,
  trendQuery,
  type PatientTest,
  type Trend,
  type TrendPoint,
} from '../../shared/data/trends.js';
import { todayHere } from '../../shared/lib/days.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { SelectField } from '../../shared/ui/field.js';
import { Flag } from '../../shared/ui/flag.js';
import { Badge, Card, ErrorNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { ExportMenu } from './export-menu.js';
import { isNumbers } from './layout.js';
import { changeLabel, TrendChart } from './trend-chart.js';

interface Props {
  readonly labId: string;
  readonly labSlug: string;
  readonly patientId: string;
}
const PERIODS = [
  { years: 1, label: '1 year' },
  { years: 3, label: '3 years' },
  { years: null, label: 'All' },
] as const;
type Years = (typeof PERIODS)[number]['years'];

/** The same day that many years ago. 29 February becomes 1 March. */
export function yearsAgo(years: number, today: string): string {
  const [year = '', month = '', day = ''] = today.split('-');
  return new Date(Date.UTC(Number(year) - years, Number(month) - 1, Number(day)))
    .toISOString()
    .slice(0, 10);
}
const nameOf = (t: PatientTest): string =>
  `${t.name}${t.unit === null ? '' : `, ${t.unit}`} · ${countOf(t.results, 'result')}`;
/** The one with the most to show. Numbers first when two have as many: they have a line. */
const first = (tests: readonly PatientTest[]): string => {
  const most = Math.max(...tests.map((t) => t.results));
  const top = tests.filter((t) => t.results === most);
  return (top.find((t) => t.kind === 'number') ?? top[0])?.id ?? '';
};

const Loading = () => (
  <p role="status" className="text-muted">
    Loading…
  </p>
);
const Failed = ({ error, again }: { readonly error: Error; readonly again: () => unknown }) => (
  <>
    <ErrorNote>{actionError(error)}</ErrorNote>
    <Button className="self-start" onClick={() => void again()}>
      Try again
    </Button>
  </>
);

/** Taken off the page while a shared computer is locked. */
export function TrendsCard(props: Props) {
  const cleared = useCleared();
  return <Card title="Trends">{cleared ? <Loading /> : <Tests {...props} />}</Card>;
}

function Tests(props: Props) {
  const { data, error, refetch } = useQuery(patientTestsQuery(props.labId, props.patientId));
  const [picked, setPicked] = useState<string | null>(null);
  const [years, setYears] = useState<Years>(null);
  const [table, setTable] = useState(false);
  if (error) return <Failed error={error} again={refetch} />;
  if (!data) return <Loading />;
  if (data.length === 0) return <p className="text-muted">No released results yet.</p>;
  const testId = data.some((t) => t.id === picked) ? (picked ?? '') : first(data);
  return (
    <>
      <div className="flex flex-wrap items-end gap-4">
        <div className="max-w-full min-w-0">
          <SelectField
            label="Test"
            value={testId}
            options={data.map((t) => ({ value: t.id, label: nameOf(t) }))}
            onChange={(e) => {
              setPicked(e.target.value);
            }}
          />
        </div>
        <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
          {PERIODS.map((p) => (
            <button
              key={p.label}
              type="button"
              aria-pressed={years === p.years}
              onClick={() => {
                setYears(p.years);
              }}
              className="rounded-full border border-line-strong bg-surface px-3 py-1.5 font-medium hover:bg-sunken aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
            >
              {p.label}
            </button>
          ))}
        </div>
        <LinkButton
          className="py-1.5"
          onClick={() => {
            setTable(!table);
          }}
        >
          {table ? 'Show as chart' : 'Show as table'}
        </LinkButton>
      </div>
      <OneTest {...props} testId={testId} years={years} table={table} />
    </>
  );
}

function OneTest({
  labId,
  labSlug,
  patientId,
  testId,
  years,
  table,
}: Props & { readonly testId: string; readonly years: Years; readonly table: boolean }) {
  const chart = useRef<SVGSVGElement>(null);
  const from = years === null ? null : yearsAgo(years, todayHere());
  const { data, error, refetch, isPlaceholderData } = useQuery({
    ...trendQuery(labId, patientId, testId, from),
    // Another period of the same test. Never the results of another test.
    placeholderData: (before: Trend | undefined) =>
      before?.test.id === testId ? before : undefined,
  });
  if (error) return <Failed error={error} again={refetch} />;
  if (!data) return <Loading />;
  const { points, more } = data;
  if (points.length === 0) return <p role="status">No results for this test in this period.</p>;
  return (
    <div aria-busy={isPlaceholderData} className="flex flex-col gap-3 aria-busy:opacity-70">
      {more && <WarnNote>Only the newest {points.length} results are here.</WarnNote>}
      {table && <Table points={points} labSlug={labSlug} />}
      {isNumbers(points) ? (
        // Still there behind the table, so it can be exported.
        <div hidden={table}>
          <TrendChart trend={data} chartRef={chart} />
        </div>
      ) : (
        !table && <Timeline points={points} />
      )}
      {isNumbers(points) && !isPlaceholderData && (
        <ExportMenu labId={labId} patientId={patientId} trend={data} from={from} chart={chart} />
      )}
      {points.length === 1 && (
        <p className="text-muted">One result so far. A trend needs at least two.</p>
      )}
    </div>
  );
}

/** Positive, negative and words have no line. Oldest first, as the chart. */
function Timeline({ points }: { readonly points: readonly TrendPoint[] }) {
  return (
    <ol aria-label="Results" className="flex flex-wrap gap-3">
      {points.map((p, i) => (
        <li
          key={`${p.visitId} ${String(i)}`}
          className="flex max-w-full flex-col items-start gap-1 rounded-md border border-line px-3 py-2"
        >
          <span className="text-small text-muted">{dayOf(p.collected.date)}</span>
          {p.kind === 'text' ? (
            <span className="line-clamp-4 max-w-[320px] break-words whitespace-pre-line">
              {p.value}
            </span>
          ) : (
            <Badge
              tone={p.kind === 'number' ? 'neutral' : p.value === 'positive' ? 'red' : 'green'}
            >
              {valueLabel(p.value, p.kind, p.unit)}
            </Badge>
          )}
        </li>
      ))}
    </ol>
  );
}

const CELL = 'px-3 py-2 align-top first:pl-0 last:pr-0';
function Table({
  points,
  labSlug,
}: {
  readonly points: readonly TrendPoint[];
  readonly labSlug: string;
}) {
  return (
    <div className="relative overflow-x-auto">
      <table aria-label="Results" className="w-full min-w-[560px] border-collapse text-left">
        <thead>
          <tr className="border-b border-line text-small text-subtle">
            {['Date', 'Result', 'Flag', 'Reference', 'Visit'].map((name) => (
              <th key={name} scope="col" className={CELL}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...points].reverse().map((p, i) => (
            <tr key={`${p.visitId} ${String(i)}`} className="border-b border-line last:border-0">
              <td className={`whitespace-nowrap ${CELL}`}>{dayOf(p.collected.date)}</td>
              <td className={`break-words whitespace-pre-line ${CELL}`}>
                {valueLabel(p.value, p.kind, p.unit)}
                {p.changed.length > 0 && (
                  <span className="text-small block text-accent-strong">{changeLabel(p)}</span>
                )}
              </td>
              <td className={CELL}>{p.flag && <Flag flag={p.flag} />}</td>
              <td className={`whitespace-nowrap ${CELL}`}>
                {p.range && (p.range.low !== null || p.range.high !== null)
                  ? limitsLabel(p.range)
                  : 'None'}
              </td>
              <td className={CELL}>
                <Link
                  to="/l/$labSlug/visits/$visitId"
                  params={{ labSlug, visitId: p.visitId }}
                  className={`font-mono whitespace-nowrap ${textLink}`}
                >
                  {p.visitNumber}
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
