// One figure per day as bars, or as a table (W-01, W-13). Each bar tells its day and figure
// under the mouse and with the keyboard.
import { useState } from 'react';
import { dayOf } from '../lib/labels.js';
import { LinkButton } from './button.js';
import { Card } from './surface.js';

const WIDTH = 720;
const LEFT = 48;
const TOP = 44;
const TALL = 180;
const FLOOR = TOP + TALL;
const TIP = 190;

/** The next round number that four equal steps reach. whole: no step is a part of one. */
export function topOf(most: number, whole = false): number {
  const step = Math.max(most, 1) / 4;
  const ten = 10 ** Math.floor(Math.log10(step));
  const steps = [1, 2, 2.5, 5, 10].map((n) => n * ten);
  return 4 * (steps.find((n) => n >= step && (!whole || Number.isInteger(n))) ?? Math.ceil(step));
}
const shortDay = (date: string): string => dayOf(date).replace(/ \d{4}$/, '');

export interface Day {
  readonly date: string;
  readonly value: number;
}
interface Words {
  /** What is counted, as "Collected per day". */
  readonly title: string;
  /** A value in words, as "KES 1,500". */
  readonly say: (value: number) => string;
}

function DayChart({
  days,
  today,
  title,
  say,
  unit,
}: Words & {
  readonly days: readonly Day[];
  readonly today: string;
  /** Beside the scale. per: how many make one step of it. */
  readonly unit: { readonly name: string; readonly per: number };
}) {
  const [at, setAt] = useState<number | null>(null);
  const values = days.map((d) => d.value);
  const top = topOf(Math.max(...values) / unit.per, unit.per === 1);
  const column = (WIDTH - LEFT) / days.length;
  const wide = column * 0.7;
  const best = days[values.indexOf(Math.max(...values))];
  const last = days.at(-1);
  // The newest day always has its date, and the others as far apart as they need.
  const every = Math.ceil(56 / column);
  const shown = at === null ? undefined : days[at];
  const middle = (i: number): number => LEFT + i * column + column / 2;
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <svg
          role="group"
          aria-label={`${title}. Highest: ${best ? `${dayOf(best.date)}, ${say(best.value)}` : 'none'}. Today so far: ${say(last?.value ?? 0)}.`}
          viewBox={`0 0 ${String(WIDTH)} ${String(FLOOR + 28)}`}
          className="text-small w-full min-w-[560px]"
          onMouseLeave={() => {
            setAt(null);
          }}
        >
          <text x={0} y={TOP - 14} className="fill-muted">
            {unit.name}
          </text>
          {[0, 1, 2, 3, 4].map((n) => {
            const y = FLOOR - (n / 4) * TALL;
            return (
              <g key={n}>
                <line x1={LEFT} x2={WIDTH} y1={y} y2={y} className="stroke-line" />
                <text x={LEFT - 8} y={y + 4} textAnchor="end" className="fill-muted">
                  {String(Number(((top / 4) * n).toPrecision(3)))}
                </text>
              </g>
            );
          })}
          {days.map((d, i) => {
            const tall = (d.value / unit.per / top) * TALL;
            const round = Math.min(4, tall, wide / 2);
            const x = middle(i) - wide / 2;
            return (
              <g
                key={d.date}
                role="img"
                aria-label={`${dayOf(d.date)}${d.date === today ? ', so far' : ''}: ${say(d.value)}`}
                tabIndex={0}
                onFocus={() => {
                  setAt(i);
                }}
                onBlur={() => {
                  setAt(null);
                }}
                onMouseEnter={() => {
                  setAt(i);
                }}
              >
                {/* The whole column answers, however low the bar. */}
                <rect
                  x={middle(i) - column / 2}
                  y={TOP}
                  width={column}
                  height={TALL}
                  className="fill-transparent"
                />
                <path
                  d={`M${String(x)} ${String(FLOOR)}v${String(round - tall)}q0 ${String(-round)} ${String(round)} ${String(-round)}h${String(wide - 2 * round)}q${String(round)} 0 ${String(round)} ${String(round)}v${String(tall - round)}z`}
                  className={`fill-primary ${d.date === today ? 'opacity-50' : ''}`}
                />
                {(days.length - 1 - i) % every === 0 && (
                  <text
                    x={Math.min(middle(i), WIDTH - 20)}
                    y={FLOOR + 20}
                    textAnchor="middle"
                    className="fill-muted"
                  >
                    {shortDay(d.date)}
                  </text>
                )}
              </g>
            );
          })}
          {shown && at !== null && (
            <g
              aria-hidden
              className="pointer-events-none"
              transform={`translate(${String(Math.min(Math.max(middle(at) - TIP / 2, 0), WIDTH - TIP))} 0)`}
            >
              <rect width={TIP} height={26} rx={6} className="fill-ink" />
              <text x={TIP / 2} y={17} textAnchor="middle" className="fill-surface">
                {shortDay(shown.date)}: {say(shown.value)}
              </text>
            </g>
          )}
        </svg>
      </div>
      <p className="text-small text-muted">Today is lighter until the day ends.</p>
    </div>
  );
}

/** The chart in a card, with its periods and its table. */
export function DayCard<P extends number>({
  title,
  say,
  unit,
  column,
  days,
  today,
  periods,
  period,
  onPeriod,
}: Words & {
  readonly unit: { readonly name: string; readonly per: number };
  /** The head of the figures in the table. */
  readonly column: string;
  /** The longest period, oldest first. */
  readonly days: readonly Day[];
  readonly today: string;
  readonly periods: readonly P[];
  readonly period: P;
  readonly onPeriod: (period: P) => void;
}) {
  const [table, setTable] = useState(false);
  const shown = days.slice(-period);
  return (
    <Card
      title={title}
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
      <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
        {periods.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={period === d}
            onClick={() => {
              onPeriod(d);
            }}
            className="rounded-full border border-line-strong bg-surface px-3 py-1.5 font-medium hover:bg-sunken aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
          >
            {d} days
          </button>
        ))}
      </div>
      {table ? (
        <table aria-label={title} className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-line text-small text-subtle">
              <th scope="col" className="py-2">
                Date
              </th>
              <th scope="col" className="py-2 text-right">
                {column}
              </th>
            </tr>
          </thead>
          <tbody>
            {[...shown].reverse().map((d) => (
              <tr key={d.date} className="border-b border-line last:border-0">
                <td className="py-2">
                  {dayOf(d.date)}
                  {d.date === today && ' (so far)'}
                </td>
                <td className="py-2 text-right font-mono">{say(d.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <DayChart key={period} title={title} say={say} unit={unit} days={shown} today={today} />
      )}
    </Card>
  );
}
