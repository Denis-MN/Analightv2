// What one provider did in a period, and what it owes (W-34). REQ-PRV-07. Counts and sums
// only, no patient. The server works out every one.
import { ACTIVITY_DAYS_MOST } from '@labflow/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { priceLabel } from '../../shared/data/catalogue.js';
import {
  centsOf,
  providerActivityQuery,
  visitsLabel,
  type Dates,
  type ProviderActivity as Activity,
} from '../../shared/data/provider-billing.js';
import { daysBetween, isDay, todayHere } from '../../shared/lib/days.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { Badge, Card, ErrorNote } from '../../shared/ui/surface.js';
import { Tile, TILES } from '../../shared/ui/tile.js';

const PERIODS = [
  { key: 'month', label: 'This month' },
  { key: 'quarter', label: 'Last 3 months' },
  { key: 'year', label: 'This year' },
  { key: 'days', label: 'Pick dates' },
] as const;
type Period = (typeof PERIODS)[number]['key'];

/** Last 3 months: this one and the two before. */
export function periodOf(period: Exclude<Period, 'days'>, today: string): Dates {
  const [year = '', month = ''] = today.split('-');
  if (period === 'year') return { from: `${year}-01-01`, to: today };
  const back = period === 'month' ? 0 : 2;
  const first = new Date(Date.UTC(Number(year), Number(month) - 1 - back, 1));
  return { from: first.toISOString().slice(0, 10), to: today };
}

export function ProviderActivity({
  labId,
  providerId,
  days,
  onDays: setDays,
}: {
  readonly labId: string;
  readonly providerId: string;
  readonly days: Dates;
  readonly onDays: (days: Dates) => void;
}) {
  const [period, setPeriod] = useState<Period>('month');
  const [picked, setPicked] = useState(days);
  const { data, error, refetch, isPlaceholderData } = useQuery({
    ...providerActivityQuery(labId, providerId, days),
    placeholderData: keepPreviousData,
  });
  const wrong =
    !isDay(picked.from) || !isDay(picked.to)
      ? 'Pick both days.'
      : picked.to < picked.from
        ? 'The last day is before the first.'
        : daysBetween(picked.from, picked.to) > ACTIVITY_DAYS_MOST
          ? 'Pick two years at most.'
          : null;
  return (
    <section aria-label="Activity" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-h3">Activity</h2>
        <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
          {PERIODS.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={period === p.key}
              onClick={() => {
                setPeriod(p.key);
                // Picking dates starts from the days shown now.
                if (p.key === 'days') setPicked(days);
                else setDays(periodOf(p.key, todayHere()));
              }}
              className="rounded-full border border-line-strong bg-surface px-3 py-1.5 font-medium hover:bg-sunken aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      {period === 'days' && (
        <form
          className="flex flex-wrap items-end gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (wrong === null) setDays(picked);
          }}
        >
          {(['from', 'to'] as const).map((end) => (
            <Field
              key={end}
              label={end === 'from' ? 'From' : 'To'}
              type="date"
              value={picked[end]}
              onChange={(e) => {
                setPicked({ ...picked, [end]: e.target.value });
              }}
            />
          ))}
          <Button type="submit" variant="secondary" disabled={wrong !== null}>
            Show
          </Button>
          {wrong !== null && (
            <p role="status" className="basis-full text-danger">
              {wrong}
            </p>
          )}
        </form>
      )}
      {error ? (
        <>
          <ErrorNote>{actionError(error)}</ErrorNote>
          <Button className="self-start" onClick={() => void refetch()}>
            Try again
          </Button>
        </>
      ) : data ? (
        <div aria-busy={isPlaceholderData} className="flex flex-col gap-4 aria-busy:opacity-70">
          <Figures data={data} />
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 min-[1180px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Collected data={data} />
            <Aging aging={data.aging} />
          </div>
        </div>
      ) : (
        <p role="status" className="text-muted">
          Loading…
        </p>
      )}
    </section>
  );
}

const some = (money: string): boolean => centsOf(money) > 0;

function Figures({ data: a }: { readonly data: Activity }) {
  return (
    <dl className={TILES}>
      <Tile title="Patients referred" value={String(a.patients)}>
        {a.visits > 0 && <Badge tone="neutral">{visitsLabel(a.visits)}</Badge>}
      </Tile>
      <Tile title="Amount pending" value={priceLabel(a.pending)}>
        {some(a.overdue) && <Badge tone="red">{`${priceLabel(a.overdue)} overdue`}</Badge>}
      </Tile>
      <Tile title="Amount collected" value={priceLabel(a.collected)} />
      <Tile title="Not billed yet" value={priceLabel(a.notBilled)}>
        {a.notBilledVisits > 0 && <Badge tone="neutral">{visitsLabel(a.notBilledVisits)}</Badge>}
      </Tile>
    </dl>
  );
}

const shortMonth = new Intl.DateTimeFormat('en-GB', {
  month: 'short',
  year: '2-digit',
  timeZone: 'UTC',
});
const monthOf = (month: string): string => shortMonth.format(Date.parse(`${month}-01`));
const COLUMN = 84;
const TALL = 140;

function Collected({ data: { months, today } }: { readonly data: Activity }) {
  const [table, setTable] = useState(false);
  const soFar = (month: string): string => (today.startsWith(month) ? ' (so far)' : '');
  const most = Math.max(1, ...months.map((m) => centsOf(m.collected)));
  const width = months.length * COLUMN;
  return (
    <Card
      title="Collected per month"
      end={
        <LinkButton
          onClick={() => {
            setTable(!table);
          }}
        >
          {table ? 'Show as chart' : 'Show as table'}
        </LinkButton>
      }
    >
      {table ? (
        <table aria-label="Collected per month" className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-line text-small text-subtle">
              <th scope="col" className="py-2">
                Month
              </th>
              <th scope="col" className="py-2 text-right">
                Collected
              </th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month} className="border-b border-line last:border-0">
                <td className="py-2">
                  {monthOf(m.month)}
                  {soFar(m.month)}
                </td>
                <td className="py-2 text-right font-mono">{priceLabel(m.collected)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="overflow-x-auto">
          <svg
            role="img"
            aria-label={`Collected per month: ${months.map((m) => `${monthOf(m.month)}${soFar(m.month)} ${priceLabel(m.collected)}`).join(', ')}`}
            width={width}
            height={TALL + 64}
            className="text-small"
          >
            {months.map((m, i) => {
              const tall = (centsOf(m.collected) / most) * TALL;
              const middle = i * COLUMN + COLUMN / 2;
              return (
                <g key={m.month} textAnchor="middle">
                  <text x={middle} y={TALL - tall + 14} className="fill-ink">
                    {priceLabel(m.collected).replace('KES ', '')}
                  </text>
                  <rect
                    x={i * COLUMN + 18}
                    y={TALL - tall + 20}
                    width={COLUMN - 36}
                    height={tall}
                    rx={3}
                    className={`fill-primary ${soFar(m.month) ? 'opacity-50' : ''}`}
                  />
                  <text x={middle} y={TALL + 38} className="fill-muted">
                    {monthOf(m.month)}
                  </text>
                  {soFar(m.month) && (
                    <text x={middle} y={TALL + 54} className="fill-muted">
                      (so far)
                    </text>
                  )}
                </g>
              );
            })}
            <line
              x1={0}
              x2={width}
              y1={TALL + 20.5}
              y2={TALL + 20.5}
              className="stroke-line-strong"
            />
          </svg>
        </div>
      )}
    </Card>
  );
}

const ROWS = [
  { key: 'notDue', label: 'Not due yet', bar: 'fill-primary' },
  { key: 'late1To30', label: '1 to 30 days late', bar: 'fill-accent' },
  { key: 'late31To60', label: '31 to 60 days late', bar: 'fill-danger' },
  { key: 'late61To90', label: '61 to 90 days late', bar: 'fill-danger' },
  { key: 'lateOver90', label: 'Over 90 days late', bar: 'fill-danger' },
] as const;

function Aging({ aging }: { readonly aging: Activity['aging'] }) {
  const most = Math.max(1, ...ROWS.map((r) => centsOf(aging[r.key])));
  return (
    <Card title="Owed today, by age">
      <ul className="flex flex-col gap-4">
        {ROWS.map((r) => (
          <li key={r.key} className="flex flex-col gap-1">
            <span className="flex flex-wrap justify-between gap-x-3">
              <span>{r.label}</span>
              <span className="font-mono">{priceLabel(aging[r.key])}</span>
            </span>
            <svg aria-hidden width="100%" height={6} className="rounded-full bg-sunken">
              <rect
                width={`${String((centsOf(aging[r.key]) / most) * 100)}%`}
                height={6}
                rx={3}
                className={r.bar}
              />
            </svg>
          </li>
        ))}
      </ul>
    </Card>
  );
}
