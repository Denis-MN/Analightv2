// Money per day as bars (W-13). Each bar tells its day and amount under the mouse and with
// the keyboard.
import { useState } from 'react';
import { priceLabel } from '../../shared/data/catalogue.js';
import { centsOf } from '../../shared/data/provider-billing.js';
import { dayOf } from '../../shared/lib/labels.js';

const WIDTH = 720;
const LEFT = 48;
const TOP = 44;
const TALL = 180;
const FLOOR = TOP + TALL;
const TIP = 190;

/** The next round number of thousands that four equal steps reach. */
export function topOf(shillings: number): number {
  const step = Math.max(shillings, 1) / 4000;
  const ten = 10 ** Math.floor(Math.log10(step));
  const round = [1, 2, 2.5, 5, 10].map((n) => n * ten).find((n) => n >= step) ?? step;
  return round * 4000;
}
const thousands = (shillings: number): string => String(Number((shillings / 1000).toPrecision(3)));
const shortDay = (date: string): string => dayOf(date).replace(/ \d{4}$/, '');

export function DayChart({
  days,
  today,
}: {
  readonly days: readonly { readonly date: string; readonly collected: string }[];
  readonly today: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const amounts = days.map((d) => centsOf(d.collected) / 100);
  const top = topOf(Math.max(...amounts));
  const column = (WIDTH - LEFT) / days.length;
  const wide = column * 0.7;
  const best = days[amounts.indexOf(Math.max(...amounts))];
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
          aria-label={`Collected per day. Highest: ${best ? `${dayOf(best.date)}, ${priceLabel(best.collected)}` : 'none'}. Today so far: ${priceLabel(last?.collected ?? '0.00')}.`}
          viewBox={`0 0 ${String(WIDTH)} ${String(FLOOR + 28)}`}
          className="text-small w-full min-w-[560px]"
          onMouseLeave={() => {
            setAt(null);
          }}
        >
          <text x={0} y={TOP - 14} className="fill-muted">
            KES thousands
          </text>
          {[0, 1, 2, 3, 4].map((n) => {
            const y = FLOOR - (n / 4) * TALL;
            return (
              <g key={n}>
                <line x1={LEFT} x2={WIDTH} y1={y} y2={y} className="stroke-line" />
                <text x={LEFT - 8} y={y + 4} textAnchor="end" className="fill-muted">
                  {thousands((top / 4) * n)}
                </text>
              </g>
            );
          })}
          {days.map((d, i) => {
            const tall = ((amounts[i] ?? 0) / top) * TALL;
            const round = Math.min(4, tall, wide / 2);
            const x = middle(i) - wide / 2;
            return (
              <g
                key={d.date}
                role="img"
                aria-label={`${dayOf(d.date)}${d.date === today ? ', so far' : ''}: ${priceLabel(d.collected)}`}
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
                {shortDay(shown.date)}: {priceLabel(shown.collected)}
              </text>
            </g>
          )}
        </svg>
      </div>
      <p className="text-small text-muted">Today is lighter until the day ends.</p>
    </div>
  );
}
