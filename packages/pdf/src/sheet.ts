// What a report and an invoice share on paper (P1-11a, P1-12d, W-12, W-16). Numbers are
// CSS pixels at 96 dpi, as in the design. A status is always a word, never a colour alone.
import { A4, type Mark } from './draw.js';
import type { Picture, Report } from './report.js';
import { Type, type Weight } from './type.js';
import { WORDMARK, WORDMARK_SHAPES } from './wordmark.js';

export type Lab = Report['lab'];

export const COLOR = {
  ink: '#0F172A',
  muted: '#4B5563',
  subtle: '#6B7280',
  line: '#D9E3EE',
  rule: '#575D6A',
  band: '#EAF3FB',
  title: '#F3F7FB',
  head: '#F7FAFD',
  note: '#FAFBFC',
  check: '#F8FAFC',
  warn: '#7A5200',
  warnInk: '#3D2A00',
  warnBg: '#FEF6E0',
  link: '#0B5FA0',
} as const;
export interface Pill {
  readonly text: string;
  readonly ink: string;
  readonly bg: string;
  readonly dot?: boolean;
}
export const GOOD = { ink: '#166534', bg: '#E7F6EC', dot: true };
export const BAD = { ink: '#A3161C', bg: '#FDECEC', dot: true };
export const WORST = { ink: '#FFFFFF', bg: '#A3161C' };
export const SIDE = 48;
export const WIDE = A4.width - 2 * SIDE;
export const PAD = 12;
export const FOOT = A4.height - 24;
/** Nothing of the page's own goes below this. */
export const BOTTOM = FOOT - 34;

export type Align = 'left' | 'center' | 'right';
export interface Words {
  readonly size: number;
  readonly high: number;
  readonly weight?: Weight;
  readonly color?: string;
  readonly align?: Align;
  readonly spacing?: number;
}
export const BODY: Words = { size: 11.5, high: 17 };
export const SMALL: Words = { size: 10, high: 14, color: COLOR.subtle };
export const LABEL: Words = { size: 11, high: 16, weight: 'bold' };

/** Something of a known height, drawn once its place is known. */
export interface Block {
  readonly h: number;
  readonly draw: (x: number, y: number) => Mark[];
}

export const upper = (s: string): string => s.toLocaleUpperCase('en');
export const gap = (h: number): Block => ({ h, draw: () => [] });
export const stack = (blocks: readonly Block[]): Block => ({
  h: blocks.reduce((sum, b) => sum + b.h, 0),
  draw: (x, y) => {
    let at = y;
    return blocks.flatMap((b) => {
      const marks = b.draw(x, at);
      at += b.h;
      return marks;
    });
  },
});
/** Next to each other, in the middle of the tallest. */
export const row = (cells: readonly (readonly [at: number, Block])[], pad = 0): Block => {
  const h = Math.max(...cells.map(([, b]) => b.h));
  return {
    h: h + 2 * pad,
    draw: (x, y) => cells.flatMap(([at, b]) => b.draw(x + at, y + pad + (h - b.h) / 2)),
  };
};
export const behind = (block: Block, box: { fill?: string; line?: boolean }, w: number): Block => ({
  h: block.h,
  draw: (x, y) => [
    ...(box.fill ? [{ kind: 'box' as const, x, y, w, h: block.h, fill: box.fill }] : []),
    ...block.draw(x, y),
    ...(box.line ? [{ kind: 'box' as const, x, y, w, h: 1, fill: COLOR.line }] : []),
  ],
});

export class Sheet {
  readonly type = new Type();

  /** One line that is known to fit. */
  line(text: string, w: number, words: Words): Block {
    const { size, high, weight = 'regular', color = COLOR.ink, align = 'left', spacing = 0 } = words; // prettier-ignore
    const pieces = this.type.pieces(text, weight, size, spacing);
    const width = pieces.reduce((sum, p) => sum + p.width, 0) - spacing;
    const left = align === 'left' ? 0 : align === 'center' ? (w - width) / 2 : w - width;
    return {
      h: high,
      draw: (x, y) =>
        text === ''
          ? []
          : [
              {
                kind: 'text',
                x: x + left,
                // Inter: 0.97 em above the line and 0.24 em below it.
                y: y + (high - size * 1.21) / 2 + size * 0.97,
                size,
                color,
                pieces,
                ...(spacing > 0 ? { spacing } : {}),
              },
            ],
    };
  }

  lines(text: string, w: number, words: Words): Block[] {
    const { weight = 'regular', size, spacing = 0 } = words;
    return this.type.lines(text, weight, size, w, spacing).map((l) => this.line(l, w, words));
  }
  words(text: string, w: number, words: Words): Block {
    return stack(this.lines(text, w, words));
  }

  pill(pill: Pill, w: number, align: Align): Block {
    const dot = pill.dot ? 10 : 0;
    const text = this.line(pill.text, w, { size: 11, high: 16, weight: 'semibold', color: pill.ink }); // prettier-ignore
    const wide = this.type.width(pill.text, 'semibold', 11) + 18 + dot;
    const left = align === 'center' ? (w - wide) / 2 : align === 'right' ? w - wide : 0;
    return {
      h: 20,
      draw: (x, y) => [
        { kind: 'box', x: x + left, y, w: wide, h: 20, fill: pill.bg, round: [10, 10] },
        ...(pill.dot
          ? [{ kind: 'box' as const, x: x + left + 9, y: y + 7.5, w: 5, h: 5, fill: pill.ink, round: [2.5, 2.5] as const }] // prettier-ignore
          : []),
        ...text.draw(x + left + 9 + dot, y + 2),
      ],
    };
  }
}

/** No wider and no higher than the room, never made larger. */
export function fit({ width, height }: Picture, w: number, h: number): { w: number; h: number } {
  const by = Math.min(w / width, h / height);
  return { w: width * by, h: height * by };
}
export function picture(p: Picture, w: number, h: number, align: Align): Block {
  const size = fit(p, w, h);
  const left = align === 'center' ? (w - size.w) / 2 : 0;
  return {
    h,
    draw: (x, y) => [
      { kind: 'picture', key: p.key, x: x + left, y: y + h - size.h, w: size.w, h: size.h },
    ],
  };
}

export function letterhead(s: Sheet, lab: Lab): Block {
  const center = { align: 'center' as const };
  const small = { size: 11, high: 16, color: COLOR.muted, ...center };
  return stack([
    gap(36),
    lab.logo
      ? picture(lab.logo, WIDE, 56, 'center')
      : s.words(lab.name, WIDE, { size: 24, high: 32, weight: 'bold', ...center }),
    gap(8),
    ...(lab.header === null
      ? []
      : [s.words(lab.header, WIDE, { size: 11, high: 16, weight: 'medium', ...center }), gap(2)]),
    ...(lab.address === null ? [] : [s.words(lab.address, WIDE, small)]),
    ...(lab.contact === null ? [] : [s.words(lab.contact, WIDE, small)]),
    gap(14),
    { h: 1, draw: (x, y) => [{ kind: 'box', x, y, w: WIDE, h: 1, fill: COLOR.rule }] },
    gap(18),
  ]);
}

export const band = (s: Sheet, title: string): Block =>
  behind(
    stack([
      gap(4),
      s.words(upper(title), WIDE - 2 * PAD, { ...LABEL, align: 'center', spacing: 0.55 }),
      gap(4),
    ].map((b) => ({ h: b.h, draw: (x: number, y: number) => b.draw(x + PAD, y) }))), // prettier-ignore
    { fill: COLOR.band },
    WIDE,
  );

/** One piece of a box, with its frame around it. */
export const framed = (inside: Block): Block => ({
  h: inside.h,
  draw: (x, y) => [
    { kind: 'box', x, y, w: WIDE, h: inside.h, fill: '#FFFFFF' },
    ...inside.draw(x, y),
    // Over the fills, so the line is whole.
    { kind: 'box', x: x + 0.5, y: y + 0.5, w: WIDE - 1, h: inside.h - 1, line: COLOR.line },
  ],
});

export const inner = WIDE - 2 * PAD;
/** Columns as shares of the box, with a little air between them. */
export function columns(shares: readonly number[]): { at: number; w: number }[] {
  const all = shares.reduce((a, b) => a + b, 0);
  let at = PAD;
  return shares.map((share) => {
    const w = (inner * share) / all;
    const column = { at, w: w - 8 };
    at += w;
    return column;
  });
}
/** What every page says about the paper it belongs to. */
export interface Paper {
  readonly lab: Lab;
  /** Report No. or Invoice No., as printed. */
  readonly number: string;
  /** Named on top from the second page. id: the patient's. null: a provider. */
  readonly who: { readonly name: string; readonly id: string | null };
}
/** "Name: value" in half of the box. */
export function fact(s: Sheet, label: string, value: string, color: string = COLOR.ink): Block {
  const at = s.type.width(`${label}: `, 'regular', BODY.size) + 4;
  const lines = s.words(value, WIDE / 2 - 2 * PAD - at, { ...BODY, weight: 'semibold', color });
  const name = s.line(`${label}:`, WIDE / 2, { ...BODY, color: COLOR.muted });
  return { h: lines.h, draw: (x, y) => [...name.draw(x + PAD, y), ...lines.draw(x + PAD + at, y)] }; // prettier-ignore
}
/** Two columns of facts under a band. */
export function pairs(
  s: Sheet,
  title: string,
  left: readonly Block[],
  right: readonly Block[],
): Block {
  const half = WIDE / 2;
  const rows = left.map((l, i) => {
    const other = right[i];
    const h = Math.max(l.h, other?.h ?? 0) + 8;
    return behind(
      {
        h,
        draw: (x, y) => [
          ...l.draw(x, y + 4),
          { kind: 'box', x: x + half, y, w: 1, h, fill: COLOR.line },
          ...(other?.draw(x + half, y + 4) ?? []),
        ],
      },
      { line: true },
      WIDE,
    );
  });
  return framed(stack([band(s, title), ...rows]));
}

/** On top of every page but the first. */
export function runningHead(s: Sheet, r: Paper, page: number, pages: number): Block {
  const w = WIDE - 220;
  const quiet = { size: 11, high: 16, color: COLOR.muted, align: 'right' as const };
  const who = stack([
    s.words(r.who.name, w, { ...quiet, weight: 'semibold', color: COLOR.ink }),
    ...(r.who.id === null ? [] : [s.line(`Patient ID ${r.who.id}`, w, quiet)]),
    s.line([r.number, `Page ${String(page)} of ${String(pages)}`].filter((t) => t !== '').join(' · '), w, quiet), // prettier-ignore
  ]);
  const lab = r.lab.logo
    ? picture(r.lab.logo, 200, 28, 'left')
    : s.words(r.lab.name, 200, { size: 13, high: 18, weight: 'bold' });
  const h = Math.max(who.h, lab.h);
  return {
    h: 28 + h + 12 + 16,
    draw: (x, y) => [
      ...lab.draw(x, y + 28 + (h - lab.h) / 2),
      ...who.draw(x + 220, y + 28 + (h - who.h) / 2),
      { kind: 'box', x: 0, y: y + 28 + h + 11, w: A4.width, h: 1, fill: COLOR.line },
    ],
  };
}

/** up: room for something below it. */
export function foot(
  s: Sheet,
  r: Pick<Paper, 'number'>,
  page: number,
  pages: number,
  up = 0,
): Mark[] {
  const y = FOOT - 14 - up;
  const mark = (11 / WORDMARK.height) * WORDMARK.scale;
  const wide = (11 / WORDMARK.height) * WORDMARK.width;
  const left = SIDE + WIDE - wide;
  const powered = s.type.width('Powered by', 'regular', 9);
  return [
    { kind: 'box', x: SIDE, y: y - 9, w: WIDE, h: 1, fill: COLOR.line },
    ...s.line(r.number, WIDE, SMALL).draw(SIDE, y),
    ...(page < pages
      ? s.line('Continued on next page', WIDE, { ...SMALL, align: 'center' }).draw(SIDE, y)
      : []),
    ...s.line(`Page ${String(page)} of ${String(pages)}`, 100, { ...SMALL, align: 'right' }).draw(left - powered - 16 - 100, y), // prettier-ignore
    ...s.line('Powered by', powered, { size: 9, high: 14, color: COLOR.muted }).draw(left - powered - 4, y), // prettier-ignore
    ...WORDMARK_SHAPES.map((shape) => ({
      kind: 'shape' as const,
      d: shape.d,
      fill: shape.fill,
      x: left + shape.right * mark,
      y: y + 1.5 + WORDMARK.down * mark,
      scale: mark,
    })),
  ];
}
