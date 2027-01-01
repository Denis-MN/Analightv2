// Where everything of a trend chart goes, on screen (W-04) and on paper. REQ-LAB-13,
// REQ-LAB-14. No React and no colours, so both draw the same chart.
import type { ResponseOf } from './routes.js';
import type { getTrend } from './trends.js';

export type TrendPoint = ResponseOf<typeof getTrend>['points'][number];

export const TREND_WIDTH = 760;
export const TREND_HEIGHT = 280;
const [WIDTH, HEIGHT] = [TREND_WIDTH, TREND_HEIGHT];
const LEFT = 36;
const RIGHT = WIDTH - 36;
const TOP = 64;
const BOTTOM = HEIGHT - 40;
/** Room one value, or one date, needs. */
const LABEL = 64;

export interface TrendSpot {
  readonly point: TrendPoint;
  readonly x: number;
  readonly y: number;
  /** Too close to another one: its value is in the table, and on the point itself. */
  readonly label: boolean;
  /** The line comes down to it, so its value goes under it. */
  readonly below: boolean;
  readonly day: boolean;
}
export interface TrendBand {
  readonly x: number;
  readonly width: number;
  readonly y: number;
  readonly height: number;
  readonly range: NonNullable<TrendPoint['range']>;
}
export interface TrendLayout {
  readonly spots: readonly TrendSpot[];
  /** One for each unit: a line never joins two units. */
  readonly lines: readonly string[];
  readonly bands: readonly TrendBand[];
  readonly changes: readonly { readonly x: number; readonly point: TrendPoint }[];
}

/** Numbers only, from the first to the last. Anything else is a row of results. */
export const trendIsNumbers = (points: readonly TrendPoint[]): boolean =>
  points.every((p) => p.kind === 'number');
export const trendIsOut = (p: TrendPoint): boolean => p.flag !== null && p.flag !== 'normal';

const at = ({ collected: c }: TrendPoint): number => Date.parse(`${c.date}T${c.time}:00Z`);
const limitsOf = (p: TrendPoint): readonly number[] =>
  [p.range?.low, p.range?.high].flatMap((l) => (l ? [Number(l)] : []));

/** Takes the spots in this order, and leaves out what would sit on one taken before. */
function roomy(order: readonly number[], xs: readonly number[]): ReadonlySet<number> {
  const taken: number[] = [];
  for (const i of order) {
    const x = xs[i] ?? 0;
    if (taken.every((j) => Math.abs((xs[j] ?? 0) - x) >= LABEL)) taken.push(i);
  }
  return new Set(taken);
}

export function trendLayout(points: readonly TrendPoint[]): TrendLayout {
  const times = points.map(at);
  const first = times[0] ?? 0;
  const span = (times.at(-1) ?? 0) - first;
  const xs = times.map((t) =>
    span === 0 && points.length === 1
      ? WIDTH / 2
      : LEFT + (span === 0 ? 0.5 : (t - first) / span) * (RIGHT - LEFT),
  );
  /** Between the last result before it and the first one after. */
  const edge = (i: number): number => ((xs[i - 1] ?? LEFT) + (xs[i] ?? RIGHT)) / 2;
  /** From a start to the next one, for every start. */
  const parts = (starts: readonly number[]) =>
    starts.map((from, n) => {
      const to = starts[n + 1] ?? points.length;
      return { from, to, left: from === 0 ? 0 : edge(from), right: to === points.length ? WIDTH : edge(to) }; // prettier-ignore
    });
  const startsOf = (what: 'unit' | 'any') =>
    points.flatMap((p, i) =>
      i === 0 || (what === 'any' ? p.changed.length > 0 : p.changed.includes('unit')) ? [i] : [],
    );

  // Each unit has its own scale: 5 mmol/L and 90 mg/dL are not low and high.
  const scale = new Map<number, (value: number) => number>();
  const lines: string[] = [];
  const units = parts(startsOf('unit'));
  for (const { from, to } of units) {
    const own = points.slice(from, to);
    const all = own.flatMap((p) => [Number(p.value), ...limitsOf(p)]);
    const [low, high] = [Math.min(...all), Math.max(...all)];
    const room = (high - low) * 0.12 || Math.abs(high) * 0.1 || 1;
    const y = (value: number): number =>
      BOTTOM - ((value - low + room) / (high - low + 2 * room)) * (BOTTOM - TOP);
    for (let i = from; i < to; i++) scale.set(i, y);
    if (own.length > 1) {
      lines.push(own.map((p, n) => `${n === 0 ? 'M' : 'L'}${(xs[from + n] ?? 0).toFixed(1)} ${y(Number(p.value)).toFixed(1)}`).join('')); // prettier-ignore
    }
  }
  const yOf = (i: number, value: number): number => (scale.get(i) ?? (() => BOTTOM))(value);

  const indexes = points.map((_, i) => i);
  const newestFirst = [...indexes].reverse();
  const out = (i: number): boolean => points.slice(i, i + 1).some(trendIsOut);
  // The newest, then high and low ones, then the rest.
  const values = roomy(
    [...newestFirst.slice(0, 1), ...newestFirst.filter(out), ...newestFirst],
    xs,
  );
  const ys = points.map((p, i) => yOf(i, Number(p.value)));
  /** Lower than what its line joins it to. Down the page is a larger y. */
  const isLow = (i: number): boolean => {
    const joined = [
      ...(points[i]?.changed.includes('unit') ? [] : ys.slice(Math.max(i - 1, 0), i)),
      ...(points[i + 1]?.changed.includes('unit') ? [] : ys.slice(i + 1, i + 2)),
    ];
    return joined.length > 0 && joined.every((y) => y < (ys[i] ?? 0));
  };
  const days = roomy([...newestFirst.slice(0, 1), 0, ...newestFirst], xs);
  return {
    spots: points.map((point, i) => ({
      point,
      x: xs[i] ?? 0,
      y: ys[i] ?? 0,
      below: isLow(i),
      label: values.has(i),
      day: days.has(i),
    })),
    lines,
    bands: parts(startsOf('any')).flatMap(({ from, left, right }) => {
      const range = points[from]?.range;
      if (!range || (range.low === null && range.high === null)) return [];
      const top = range.high === null ? TOP : yOf(from, Number(range.high));
      const bottom = range.low === null ? BOTTOM : yOf(from, Number(range.low));
      return [{ x: left, width: right - left, y: top, height: Math.max(bottom - top, 1), range }];
    }),
    changes: startsOf('any')
      .slice(1)
      .flatMap((i) => points.slice(i, i + 1).map((point) => ({ x: edge(i), point }))),
  };
}
