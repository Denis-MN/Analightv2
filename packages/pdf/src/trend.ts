// One test over time on paper (P1-14c, W-04). REQ-LAB-14, REQ-REP-02. The patient's ID and
// never the name (security/65), and CONFIDENTIAL on top and at the bottom of every page.
import {
  TREND_HEIGHT,
  TREND_WIDTH,
  trendIsNumbers,
  trendIsOut,
  trendLayout,
  type TrendPoint,
} from '@labflow/contracts';
import { A4, type Mark, type Page } from './draw.js';
import type { Flag, Picture } from './report.js';
import {
  BAD,
  band,
  behind,
  BODY,
  BOTTOM,
  COLOR,
  columns,
  fact,
  foot,
  framed,
  gap,
  GOOD,
  inner,
  LABEL,
  letterhead,
  PAD,
  pairs,
  row,
  Sheet,
  SIDE,
  SMALL,
  stack,
  upper,
  WIDE,
  WORST,
  type Block,
  type Pill,
} from './sheet.js';
import { labOf, type SnapshotLab } from './snapshot.js';

export interface TrendSheet {
  readonly lab: SnapshotLab;
  readonly patientNumber: string;
  readonly test: { readonly name: string; readonly code: string; readonly unit: string | null };
  /** Oldest first. At least one. */
  readonly points: readonly TrendPoint[];
  /** There are older ones. */
  readonly more: boolean;
  /** In the lab. */
  readonly exported: { readonly date: string; readonly time: string };
  readonly exportedBy: string;
}

const RED = '#A3161C';
const BLUE = '#0871B7';
const STRIP = 26;
/** Nothing of the page's own goes below this. */
const END = BOTTOM - STRIP + 8;
/** Lines of one result in one row. A longer one goes on in the next row. */
const MOST_LINES = 30;
const FLAGS: Readonly<Record<Flag, Pill & { readonly letter: string }>> = {
  normal: { text: 'Normal', letter: '', ...GOOD },
  high: { text: 'High', letter: ' H', ...BAD },
  low: { text: 'Low', letter: ' L', ...BAD },
  critical_high: { text: 'Critical high', letter: ' critical H', ...WORST },
  critical_low: { text: 'Critical low', letter: ' critical L', ...WORST },
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2030-01-09" as "9 Jan 2030". */
function dayOf(date: string): string {
  const [year = '', month = '', day = ''] = date.split('-');
  return `${String(Number(day))} ${MONTHS[Number(month) - 1] ?? ''} ${year}`;
}
const limits = ({ range }: TrendPoint): string =>
  range?.low && range.high
    ? `${range.low} to ${range.high}`
    : range?.low
      ? `${range.low} or more`
      : range?.high
        ? `Up to ${range.high}`
        : 'None';
const valueOf = ({ kind, value, unit }: TrendPoint): string =>
  kind === 'binary'
    ? value === 'positive'
      ? 'Positive'
      : 'Negative'
    : kind === 'number' && unit !== null
      ? `${value} ${unit}`
      : value;
const changeOf = ({ changed, collected }: TrendPoint): string =>
  `${changed.length === 2 ? 'Unit and range' : changed[0] === 'unit' ? 'Unit' : 'Range'} changed ${dayOf(collected.date)}`;

const strip = (s: Sheet, y: number): Mark[] => [
  { kind: 'box', x: 0, y, w: A4.width, h: STRIP, fill: RED },
  ...s
    .line('CONFIDENTIAL', A4.width, { ...LABEL, color: '#FFFFFF', align: 'center', spacing: 2.2 })
    .draw(0, y + 5),
];

function title(s: Sheet, t: TrendSheet): Block {
  const name = s.line('TEST TREND', WIDE, { size: 16, high: 22, weight: 'bold', align: 'center', spacing: 0.64 }); // prettier-ignore
  const day = s.line(`Exported ${dayOf(t.exported.date)}`, 200, { size: 11, high: 16, weight: 'medium', color: COLOR.muted, align: 'right' }); // prettier-ignore
  return {
    h: 42,
    draw: (x, y) => [
      { kind: 'box', x, y, w: WIDE, h: 42, fill: COLOR.title, round: [6, 6] },
      ...name.draw(x, y + 10),
      ...day.draw(x + WIDE - 214, y + 13),
    ],
  };
}

/** The same chart as on screen, as wide as the box. */
function chart(s: Sheet, points: readonly TrendPoint[]): Block {
  const { spots, lines, bands, changes } = trendLayout(points);
  const k = inner / TREND_WIDTH;
  return {
    h: TREND_HEIGHT * k,
    draw: (left, top) => {
      const [x, y] = [(n: number) => left + n * k, (n: number) => top + n * k];
      /** Words on a line, from, to or around a place. */
      const words = (
        text: string,
        [at, line]: readonly [number, number],
        align: 'left' | 'center' | 'right',
        color: string,
        weight: 'regular' | 'semibold' = 'regular',
      ): Mark[] => {
        const w = s.type.width(text, weight, 10);
        const from = align === 'left' ? at : align === 'right' ? at - w : at - w / 2;
        return s.line(text, w, { size: 10, high: 12.1, color, weight }).draw(from, line - 9.7);
      };
      const stroke = (d: string, color: string, thick: number, dash?: number): Mark => ({
        kind: 'line',
        d,
        x: left,
        y: top,
        scale: k,
        color,
        thick,
        ...(dash === undefined ? {} : { dash }), // prettier-ignore
      });
      return [
        ...bands.flatMap((b): Mark[] => [
          { kind: 'box', x: x(b.x), y: y(b.y), w: b.width * k, h: b.height * k, fill: GOOD.bg },
          ...(b.width >= 170
            ? words(`Reference ${limits({ range: b.range } as TrendPoint)}`, [x(b.x + 8), y(b.y + b.height - 7)], 'left', GOOD.ink) // prettier-ignore
            : []),
        ]),
        ...changes.flatMap((c, i) => {
          const before = c.x > TREND_WIDTH / 2;
          return [
            stroke(`M${String(c.x)} 8L${String(c.x)} ${String(TREND_HEIGHT - 32)}`, COLOR.warn, 1.2, 4), // prettier-ignore
            ...words(changeOf(c.point), [x(c.x + (before ? -6 : 6)), y(i % 2 === 0 ? 16 : 32)], before ? 'right' : 'left', COLOR.warn, 'semibold'), // prettier-ignore
          ];
        }),
        ...lines.map((d) => stroke(d, BLUE, 2)),
        ...spots.flatMap((p): Mark[] => {
          const out = trendIsOut(p.point);
          const flag = p.point.flag === null ? '' : FLAGS[p.point.flag].letter;
          return [
            { kind: 'box', x: x(p.x) - 4, y: y(p.y) - 4, w: 8, h: 8, round: [4, 4], fill: out ? RED : BLUE }, // prettier-ignore
            ...(p.label
              ? words(`${p.point.value}${flag}`, [x(p.x), y(p.y) + (p.below ? 16 : -9)], 'center', out ? RED : COLOR.ink, 'semibold') // prettier-ignore
              : []),
            ...(p.day
              ? words(dayOf(p.point.collected.date), [x(p.x), y(TREND_HEIGHT - 12)], 'center', COLOR.muted) // prettier-ignore
              : []),
          ];
        }),
      ];
    },
  };
}

const RESULTS = columns([1, 2, 1.1, 1.1, 1.2]);
const cells = (make: readonly ((w: number) => Block)[]) =>
  make.map((m, i) => {
    const { at, w } = RESULTS[i] ?? { at: PAD, w: inner };
    return [at, m(w)] as const;
  });

/** Newest first. A very long result takes more than one row. */
function resultRows(s: Sheet, p: TrendPoint): Block[] {
  const number = p.kind === 'number';
  const words = { ...BODY, weight: number ? ('semibold' as const) : ('regular' as const) };
  const all = s.lines(valueOf(p), RESULTS[1]?.w ?? inner, words);
  const parts = Array.from({ length: Math.ceil(all.length / MOST_LINES) }, (_, i) =>
    all.slice(i * MOST_LINES, (i + 1) * MOST_LINES),
  );
  return parts.map((lines, i) =>
    behind(
      row(
        i > 0
          ? cells([() => gap(0), () => stack(lines)])
          : cells([
              (w) => s.line(dayOf(p.collected.date), w, BODY),
              (w) =>
                stack([
                  ...lines,
                  ...(p.changed.length > 0
                    ? [s.words(changeOf(p), w, { ...SMALL, color: COLOR.warn })]
                    : []),
                ]),
              (w) => (p.flag === null ? gap(0) : s.pill(FLAGS[p.flag], w, 'left')),
              (w) => s.words(limits(p), w, BODY),
              (w) => s.words(p.visitNumber, w, { ...BODY, color: COLOR.muted }),
            ]),
        4,
      ),
      { line: true },
      WIDE,
    ),
  );
}

export function layOutTrend(
  t: TrendSheet,
  sizes: ReadonlyMap<string, Omit<Picture, 'key'>>,
): Page[] {
  const s = new Sheet();
  const { points, test } = t;
  const days = [...new Set([points[0], points.at(-1)].flatMap((p) => (p ? [dayOf(p.collected.date)] : [])))]; // prettier-ignore
  const id = `Patient ID ${t.patientNumber} · ${test.name}`;
  const pages: Mark[][] = [];
  let marks: Mark[] = [];
  let y = 0;
  const put = (b: Block): void => {
    marks.push(...b.draw(SIDE, y));
    y += b.h;
  };
  const turn = (): void => {
    marks = [];
    pages.push(marks);
    y = STRIP;
    if (pages.length > 1) {
      put(stack([gap(14), s.words(id, WIDE, { ...BODY, weight: 'semibold' }), gap(10)]));
    }
  };

  turn();
  const numbers = trendIsNumbers(points);
  const small = { ...SMALL, color: COLOR.muted };
  put(
    stack([
      letterhead(s, labOf(t.lab, sizes)),
      title(s, t),
      gap(12),
      pairs(
        s,
        'Patient and test',
        [fact(s, 'Patient ID', t.patientNumber), fact(s, 'Unit', test.unit ?? 'None')],
        [fact(s, 'Test', test.name), fact(s, 'Period', days.join(' to '))],
      ),
      gap(12),
    ]),
  );
  if (numbers) {
    const key = s.words('In range is blue. High is red and marked H, low is red and marked L. The green band is the reference range.', inner, small); // prettier-ignore
    const box = stack([gap(8), chart(s, points), gap(6), key, gap(8)]);
    put(framed({ h: box.h, draw: (x, at) => box.draw(x + PAD, at) }));
    put(gap(12));
  }

  const top = stack([
    band(s, 'Results'),
    behind(
      row(cells(['Date', 'Result', 'Status', 'Ref. range', 'Visit No.'].map((n) => (w) => s.line(upper(n), w, { ...LABEL, spacing: 0.33 }))), 4), // prettier-ignore
      { fill: COLOR.head, line: true },
      WIDE,
    ),
  ]);
  let parts = [top];
  let h = top.h;
  for (const r of [...points].reverse().flatMap((p) => resultRows(s, p))) {
    if (y + h + r.h > END) {
      if (parts.length > 1) put(framed(stack(parts)));
      turn();
      parts = [top];
      h = top.h;
    }
    parts.push(r);
    h += r.h;
  }
  put(framed(stack(parts)));

  const notes = [
    ...(t.more ? [`Only the newest ${String(points.length)} results are here.`] : []),
    ...(points.some((p) => p.changed.length > 0)
      ? ['The unit or the reference range changed. Results before and after may not compare exactly.'] // prettier-ignore
      : []),
    'Released results only. This is not a laboratory report.',
  ];
  const said = stack([gap(8), ...notes.map((n) => s.words(n, WIDE, small))]);
  if (y + said.h > END) turn();
  put(said);

  const number = `Exported by ${t.exportedBy}, ${dayOf(t.exported.date)}, ${t.exported.time}. Logged.`;
  return pages.map((body, i) => ({
    marks: [
      ...strip(s, 0),
      ...body,
      ...foot(s, { number }, i + 1, pages.length, STRIP - 8),
      ...strip(s, A4.height - STRIP),
    ],
  }));
}
