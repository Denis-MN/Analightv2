// Numbers as a line with the reference range behind it (W-04). REQ-LAB-13.
import { TREND_HEIGHT, TREND_WIDTH, trendIsOut, trendLayout } from '@labflow/contracts';
import type { Ref } from 'react';
import { limitsLabel, valueLabel } from '../../shared/data/results.js';
import type { Trend, TrendPoint } from '../../shared/data/trends.js';
import { dayOf } from '../../shared/lib/labels.js';

const LETTER = {
  critical_low: ' critical L',
  low: ' L',
  normal: '',
  high: ' H',
  critical_high: ' critical H',
} as const;
const letterOf = ({ flag }: TrendPoint): string => (flag === null ? '' : LETTER[flag]);
export const changeLabel = ({ changed, collected }: TrendPoint): string =>
  `${changed.length === 2 ? 'Unit and range' : changed[0] === 'unit' ? 'Unit' : 'Range'} changed ${dayOf(collected.date)}`;

export function TrendChart({
  trend: { test, points },
  chartRef,
}: {
  readonly trend: Trend;
  readonly chartRef?: Ref<SVGSVGElement>;
}) {
  const { spots, lines, bands, changes } = trendLayout(points);
  const ends = [points[0], points.at(-1)].flatMap((p) => (p ? [dayOf(p.collected.date)] : []));
  const out = points.filter(trendIsOut).length;
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <svg
          ref={chartRef}
          role="img"
          aria-label={`${test.name}, ${String(points.length)} ${points.length === 1 ? 'result' : 'results'}, ${[...new Set(ends)].join(' to ')}. ${String(out)} high or low. "Show as table" lists each one.`}
          viewBox={`0 0 ${String(TREND_WIDTH)} ${String(TREND_HEIGHT)}`}
          className="text-small w-full min-w-[620px]"
        >
          {bands.map((b) => (
            <g key={b.x}>
              <rect
                x={b.x}
                y={b.y}
                width={b.width}
                height={b.height}
                className="fill-badge-green-bg"
              />
              {b.width >= 170 && (
                <text x={b.x + 8} y={b.y + b.height - 7} className="fill-badge-green-fg">
                  Reference {limitsLabel(b.range)}
                </text>
              )}
            </g>
          ))}
          {changes.map((c, i) => {
            const before = c.x > TREND_WIDTH / 2;
            return (
              <g key={c.x}>
                <line
                  x1={c.x}
                  x2={c.x}
                  y1={8}
                  y2={TREND_HEIGHT - 32}
                  strokeWidth={1.5}
                  strokeDasharray="5 4"
                  className="stroke-accent"
                />
                <text
                  x={before ? c.x - 6 : c.x + 6}
                  y={i % 2 === 0 ? 16 : 32}
                  textAnchor={before ? 'end' : 'start'}
                  className="fill-accent-strong"
                >
                  {changeLabel(c.point)}
                </text>
              </g>
            );
          })}
          {lines.map((d) => (
            <path key={d} d={d} fill="none" strokeWidth={2} className="stroke-primary" />
          ))}
          {spots.map((s) => (
            <g key={`${s.point.visitId} ${String(s.x)}`} textAnchor="middle">
              <circle
                cx={s.x}
                cy={s.y}
                r={4.5}
                className={trendIsOut(s.point) ? 'fill-danger' : 'fill-primary'}
              >
                <title>
                  {`${dayOf(s.point.collected.date)}: ${valueLabel(s.point.value, s.point.kind, s.point.unit)}${letterOf(s.point)}`}
                </title>
              </circle>
              {s.label && (
                <text
                  x={s.x}
                  y={s.below ? s.y + 20 : s.y - 11}
                  className={`font-medium ${trendIsOut(s.point) ? 'fill-danger' : 'fill-ink'}`}
                >
                  {s.point.value}
                  {letterOf(s.point)}
                </text>
              )}
              {s.day && (
                <text x={s.x} y={TREND_HEIGHT - 12} className="fill-muted">
                  {dayOf(s.point.collected.date)}
                </text>
              )}
            </g>
          ))}
        </svg>
      </div>
      <ul aria-label="Legend" className="text-small flex flex-wrap gap-x-5 gap-y-1 text-muted">
        <Key className="fill-primary" label="In range, or no range" />
        <Key className="fill-danger" label="High (H) or low (L)" />
        <Key className="fill-badge-green-bg" label="Reference range" square />
        {changes.length > 0 && <Key className="fill-accent" label="Unit or range changed" square />}
      </ul>
    </div>
  );
}

const Key = ({
  className,
  label,
  square = false,
}: {
  readonly className: string;
  readonly label: string;
  readonly square?: boolean;
}) => (
  <li className="flex items-center gap-2">
    <svg aria-hidden width={12} height={12} className={className}>
      {square ? <rect width={12} height={12} rx={2} /> : <circle cx={6} cy={6} r={4.5} />}
    </svg>
    {label}
  </li>
);
