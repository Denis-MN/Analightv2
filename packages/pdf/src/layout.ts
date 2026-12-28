// Where everything on a report goes (P1-11a, W-12). REQ-REP-02, REQ-REP-03,
// REQ-REP-06, REQ-LAB-09, REQ-LAB-10, D-105, D-119. Numbers are CSS pixels at 96 dpi,
// as in the design. A status is always a word, never a colour alone.
import { encode } from 'uqr';
import { A4, type Mark, type Page } from './draw.js';
import type { Approver, Flag, Picture, Report, ReportTest, Signer } from './report.js';
import { Type, type Weight } from './type.js';
import { WORDMARK, WORDMARK_SHAPES } from './wordmark.js';

const COLOR = {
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
interface Pill {
  readonly text: string;
  readonly ink: string;
  readonly bg: string;
  readonly dot?: boolean;
}
const GOOD = { ink: '#166534', bg: '#E7F6EC', dot: true };
const BAD = { ink: '#A3161C', bg: '#FDECEC', dot: true };
const WORST = { ink: '#FFFFFF', bg: '#A3161C' };
const FLAGS: Readonly<Record<Flag, Pill>> = {
  normal: { text: 'Normal', ...GOOD },
  high: { text: 'High', ...BAD },
  low: { text: 'Low', ink: COLOR.warn, bg: COLOR.warnBg, dot: true },
  critical_high: { text: 'Critical high', ...WORST },
  critical_low: { text: 'Critical low', ...WORST },
};
const AMENDED: Pill = { text: 'Amended', ink: COLOR.warn, bg: COLOR.warnBg };
const RELEASED: Pill = { text: 'Released by Technician', ink: COLOR.link, bg: COLOR.band };

const SIDE = 48;
const WIDE = A4.width - 2 * SIDE;
const PAD = 12;
const FOOT = A4.height - 24;
/** Nothing of the page's own goes below this. */
const BOTTOM = FOOT - 34;

type Align = 'left' | 'center' | 'right';
interface Words {
  readonly size: number;
  readonly high: number;
  readonly weight?: Weight;
  readonly color?: string;
  readonly align?: Align;
  readonly spacing?: number;
}
const BODY: Words = { size: 11.5, high: 17 };
const SMALL: Words = { size: 10, high: 14, color: COLOR.subtle };
const LABEL: Words = { size: 11, high: 16, weight: 'bold' };

/** Something of a known height, drawn once its place is known. */
interface Block {
  readonly h: number;
  readonly draw: (x: number, y: number) => Mark[];
}

const upper = (s: string): string => s.toLocaleUpperCase('en');
const gap = (h: number): Block => ({ h, draw: () => [] });
const stack = (blocks: readonly Block[]): Block => ({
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
const row = (cells: readonly (readonly [at: number, Block])[], pad = 0): Block => {
  const h = Math.max(...cells.map(([, b]) => b.h));
  return {
    h: h + 2 * pad,
    draw: (x, y) => cells.flatMap(([at, b]) => b.draw(x + at, y + pad + (h - b.h) / 2)),
  };
};
const behind = (block: Block, box: { fill?: string; line?: boolean }, w: number): Block => ({
  h: block.h,
  draw: (x, y) => [
    ...(box.fill ? [{ kind: 'box' as const, x, y, w, h: block.h, fill: box.fill }] : []),
    ...block.draw(x, y),
    ...(box.line ? [{ kind: 'box' as const, x, y, w, h: 1, fill: COLOR.line }] : []),
  ],
});

class Sheet {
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
    const left = align === 'center' ? (w - wide) / 2 : 0;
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
function fit({ width, height }: Picture, w: number, h: number): { w: number; h: number } {
  const by = Math.min(w / width, h / height);
  return { w: width * by, h: height * by };
}
function picture(p: Picture, w: number, h: number, align: Align): Block {
  const size = fit(p, w, h);
  const left = align === 'center' ? (w - size.w) / 2 : 0;
  return {
    h,
    draw: (x, y) => [
      { kind: 'picture', key: p.key, x: x + left, y: y + h - size.h, w: size.w, h: size.h },
    ],
  };
}

function letterhead(s: Sheet, { lab }: Report): Block {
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

const numberOf = (r: Report): string =>
  !r.official
    ? ''
    : `Report No. ${r.official.number}${r.official.version > 1 ? ` · v${String(r.official.version)}` : ''}`;

function titleBar(s: Sheet, r: Report): Block {
  const title = s.line('LABORATORY TEST REPORT', WIDE, { size: 16, high: 22, weight: 'bold', align: 'center', spacing: 0.64 }); // prettier-ignore
  const number = s.line(numberOf(r), WIDE - 28, { size: 11, high: 16, weight: 'semibold', align: 'right' }); // prettier-ignore
  return {
    h: 42,
    draw: (x, y) => [
      { kind: 'box', x, y, w: WIDE, h: 42, fill: COLOR.title, round: [6, 6] },
      ...title.draw(x, y + 10),
      ...number.draw(x + 14, y + 13),
    ],
  };
}

/** The amber box under the title: an interim or an amended report. */
interface Notice {
  readonly title: readonly Block[];
  readonly lines: readonly Block[];
}
function notice(s: Sheet, title: string, text: string): Notice {
  const w = WIDE - 28;
  return {
    title: s.lines(title, w, { size: 13, high: 18, weight: 'bold', color: COLOR.warn, spacing: 0.5 }), // prettier-ignore
    lines: s.lines(text, w, { ...BODY, color: COLOR.warnInk }),
  };
}
function amber(lines: readonly Block[]): Block {
  const inside = stack(lines);
  const h = inside.h + 20;
  return {
    h,
    draw: (x, y) => [
      { kind: 'box', x: x + 0.75, y: y + 0.75, w: WIDE - 1.5, h: h - 1.5, fill: COLOR.warnBg, line: COLOR.warn, thick: 1.5, round: [6, 6] }, // prettier-ignore
      ...inside.draw(x + 14, y + 10),
    ],
  };
}

const listed = (names: readonly string[]): string => names.join(', ');
const count = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;
const unique = (all: readonly string[]): string[] => [...new Set(all)];
/** As the person wrote it, with the full stop it may lack. */
const sentence = (text: string): string => {
  const one = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
  return /[.!?]$/.test(one) ? one : `${one}.`;
};

function notices(s: Sheet, r: Report): Notice[] {
  const out: Notice[] = [];
  if (r.amended) {
    const { issued, replaces, changes, approvedBy } = r.amended;
    const reasons = unique(changes.map((c) => c.reason));
    const why = (c: { test: string; reason: string }): string =>
      `Changed: ${sentence(c.test)} Reason: ${sentence(c.reason)}`;
    const [first] = reasons;
    const changed =
      reasons.length === 1 && first !== undefined
        ? why({ test: listed(changes.map((c) => c.test)), reason: first })
        : changes.map(why).join(' ');
    out.push(
      notice(
        s,
        `AMENDED REPORT · VERSION ${String(r.official?.version ?? '')}`,
        `Issued ${issued}. Replaces version ${String(replaces.version)} issued ${replaces.issued}. ${changed} Approved by ${sentence(listed(approvedBy))}`,
      ),
    );
  }
  if (r.waiting.length > 0) {
    const ready = r.sections.reduce((sum, c) => sum + c.tests.length, 0);
    const n = r.waiting.length;
    out.push(
      notice(
        s,
        'INTERIM REPORT. MORE RESULTS TO FOLLOW.',
        `${String(n)} of ${count(ready + n, 'test')} ${n === 1 ? 'is' : 'are'} not approved yet: ${listed(r.waiting)}. The final report replaces this one when ${n === 1 ? 'it is' : 'they are'}.`,
      ),
    );
  }
  return out;
}

// Boxes: a band, a line of headings, and rows that stay whole ----------------------------
interface Table {
  /** Drawn again when the box goes on over a page. */
  readonly top: Block;
  /** A row is a list of parts. It only comes apart when it is higher than a page. */
  readonly rows: readonly (readonly Block[])[];
}
const band = (s: Sheet, title: string): Block =>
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
const framed = (inside: Block): Block => ({
  h: inside.h,
  draw: (x, y) => [
    { kind: 'box', x, y, w: WIDE, h: inside.h, fill: '#FFFFFF' },
    ...inside.draw(x, y),
    // Over the fills, so the line is whole.
    { kind: 'box', x: x + 0.5, y: y + 0.5, w: WIDE - 1, h: inside.h - 1, line: COLOR.line },
  ],
});

function patientBox(s: Sheet, r: Report): Block {
  const half = WIDE / 2;
  const cell = (label: string, value: string): Block => {
    const words = { ...BODY, color: COLOR.muted };
    const at = s.type.width(`${label}: `, 'regular', BODY.size) + 4;
    const lines = s.words(value, half - 2 * PAD - at, { ...BODY, weight: 'semibold' });
    const name = s.line(`${label}:`, half, words);
    return { h: lines.h, draw: (x, y) => [...name.draw(x + PAD, y), ...lines.draw(x + PAD + at, y)] }; // prettier-ignore
  };
  const left = [
    cell('Name', r.patient.name),
    cell('Age / Sex', r.patient.ageAndSex),
    cell('Sample collected', r.collected ?? 'Not recorded'),
    cell('Patient ID', r.patient.number),
  ];
  // Without a facility the others move up (D-105).
  const right = [
    cell('Referred by', r.referredBy),
    ...(r.facility === null ? [] : [cell('Facility', r.facility)]),
    cell('Report date', r.reportDate),
    ...(r.patient.phone === null ? [] : [cell('Phone', r.patient.phone)]),
  ];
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
  return framed(stack([band(s, 'Patient information'), ...rows]));
}

/** Parts under a test, each with a line above it. Long text comes in small parts. */
const PART = 12;
function under(s: Sheet, lines: readonly Block[], fill?: string): Block[] {
  const parts: Block[] = [];
  for (let i = 0; i < lines.length; i += PART) {
    const last = i + PART >= lines.length;
    const inside = stack([
      gap(i === 0 ? 4 : 0),
      ...lines.slice(i, i + PART).map((l) => ({ h: l.h, draw: (x: number, y: number) => l.draw(x + PAD, y) })), // prettier-ignore
      gap(last ? 4 : 0),
    ]);
    parts.push(behind(inside, { ...(fill ? { fill } : {}), line: i === 0 }, WIDE));
  }
  return parts;
}

const inner = WIDE - 2 * PAD;
/** Columns as shares of the box, with a little air between them. */
function columns(shares: readonly number[]): { at: number; w: number }[] {
  const all = shares.reduce((a, b) => a + b, 0);
  let at = PAD;
  return shares.map((share) => {
    const w = (inner * share) / all;
    const column = { at, w: w - 8 };
    at += w;
    return column;
  });
}
const NUMBERS = columns([2.2, 1, 1, 1.2, 1.2]);
const OBSERVED = columns([3, 1.4]);

function testRow(s: Sheet, t: ReportTest): Block[] {
  const cols = t.kind === 'number' ? NUMBERS : OBSERVED;
  const [first] = cols;
  const nameWide = first?.w ?? inner;
  const old = t.kind === 'binary' && t.was !== null ? (t.was === 'positive' ? 'Positive' : 'Negative') : t.was; // prettier-ignore
  // A long old text is in the version it replaced.
  const was = old === null || old.length > 60 || old.includes('\n') ? '' : `was ${old}${t.unit === null ? '' : ` ${t.unit}`}`; // prettier-ignore
  const name = stack([
    s.words(t.name, nameWide, BODY),
    ...(t.specimen === null ? [] : [s.words(`Sample: ${t.specimen}`, nameWide, SMALL)]),
    ...(t.was === null
      ? []
      : [
          gap(2),
          row([
            [0, s.pill(AMENDED, nameWide, 'left')],
            [s.type.width(AMENDED.text, 'semibold', 11) + 24, s.words(was, nameWide - 80, SMALL)],
          ]),
        ]),
  ]);
  const strong = { ...BODY, weight: 'bold' as const, align: 'center' as const };
  const plain = { ...BODY, align: 'center' as const };
  const cells: (readonly [number, Block])[] = [[PAD, name]];
  const long: Block[] = [];
  if (t.kind === 'number') {
    const texts = [
      s.words(t.value, NUMBERS[1]?.w ?? 0, strong),
      s.words(t.unit ?? '', NUMBERS[2]?.w ?? 0, plain),
      s.words(t.range ?? '', NUMBERS[3]?.w ?? 0, plain),
      t.flag ? s.pill(FLAGS[t.flag], NUMBERS[4]?.w ?? 0, 'center') : gap(0),
    ];
    texts.forEach((block, i) => cells.push([NUMBERS[i + 1]?.at ?? 0, block]));
  } else {
    const { at, w } = OBSERVED[1] ?? { at: PAD, w: inner };
    if (t.kind === 'binary') {
      const positive = t.value === 'positive';
      cells.push([at, s.pill({ text: positive ? 'Positive' : 'Negative', ...(positive ? BAD : GOOD) }, w, 'center')]); // prettier-ignore
    } else {
      const lines = s.lines(t.value, w, strong);
      // A few words sit in their column. More go under the name, across the box.
      if (lines.length <= 2) cells.push([at, stack(lines)]);
      else long.push(...under(s, s.lines(t.value, inner, { ...BODY, weight: 'semibold' })));
    }
  }
  return [
    behind(row(cells, 4), { line: true }, WIDE),
    ...long,
    ...(t.explanation === null
      ? []
      : under(s, s.lines(t.explanation, inner, { size: 10.5, high: 15, weight: 'italic', color: COLOR.muted }))), // prettier-ignore
    ...(t.note === null
      ? []
      : under(
          s,
          [
            s.line('Lab technician notes', inner, { size: 10.5, high: 15, weight: 'semibold', color: COLOR.muted }), // prettier-ignore
            ...s.lines(t.note, inner, BODY),
          ],
          COLOR.note,
        )),
    ...(t.kind !== 'text'
      ? []
      : under(
          s,
          [s.line('This test may require doctor interpretation', inner, { ...SMALL, weight: 'italic' })], // prettier-ignore
          COLOR.note,
        )),
  ];
}

function tables(s: Sheet, r: Report): Table[] {
  return r.sections.flatMap(({ title, tests }) => {
    const numbers = tests.filter((t) => t.kind === 'number');
    const others = tests.filter((t) => t.kind !== 'number');
    const table = (
      name: string,
      heads: readonly string[],
      cols: typeof NUMBERS,
      of: readonly ReportTest[],
    ): Table => ({
      // prettier-ignore
      top: stack([
        band(s, name),
        behind(
          row(
            heads.map((h, i) => [
              cols[i]?.at ?? 0,
              s.words(upper(h), cols[i]?.w ?? 0, { ...LABEL, spacing: 0.33, align: i === 0 ? 'left' : 'center' }), // prettier-ignore
            ]),
            4,
          ),
          { fill: COLOR.head, line: true },
          WIDE,
        ),
      ]),
      rows: of.map((t) => testRow(s, t)),
    });
    return [
      ...(numbers.length > 0
        ? [table(`${title}: quantitative`, ['Test', 'Result', 'Unit', 'Ref. range', 'Status'], NUMBERS, numbers)] // prettier-ignore
        : []),
      ...(others.length > 0
        ? [table(numbers.length > 0 ? `${title}: observations` : title, ['Test', 'Result'], OBSERVED, others)] // prettier-ignore
        : []),
    ];
  });
}

// The end: who signed, how to check it, and thanks ------------------------------------------
const SIGN = 300;
function signer(s: Sheet, p: Signer, name: string, many: boolean, more: readonly Block[] = []) {
  const detail = [p.title, p.registrationNumber === null ? null : `Reg. No. ${p.registrationNumber}`].filter((v) => v !== null); // prettier-ignore
  const muted = { size: 11, high: 16, color: COLOR.muted };
  return stack([
    p.signature ? picture(p.signature, 200, 44, 'left') : gap(44),
    gap(2),
    { h: 1, draw: (x, y) => [{ kind: 'box', x, y, w: 220, h: 1, fill: COLOR.rule }] },
    gap(6),
    s.words(name, SIGN, { size: 12, high: 17, weight: 'semibold' }),
    ...(detail.length > 0 ? [s.words(detail.join(' · '), SIGN, muted)] : []),
    ...(many ? [s.words(`For: ${listed(p.tests)}`, SIGN, SMALL)] : []),
    ...more,
    gap(8),
  ]);
}
function approver(s: Sheet, p: Approver, many: boolean): Block {
  const released = p.step === 'released';
  return signer(
    s,
    p,
    `${released ? 'Designated Doctor' : 'Approved by'}: ${p.name}`,
    many,
    released
      ? [
          gap(6),
          s.pill(RELEASED, SIGN, 'left'),
          gap(4),
          s.words(
            "Released by the Lab Technician under the lab's setting. The designated Doctor remains responsible for this report.",
            250,
            SMALL,
          ),
        ]
      : p.checkedBy
        ? [gap(2), s.words(`Checked by ${p.checkedBy.name}, ${p.checkedBy.role}`, SIGN, SMALL)]
        : [],
  );
}

/** One shape for the whole code, a run of dark squares at a time. */
function qr(url: string, size: number): Block {
  const { data } = encode(url, { ecc: 'M', border: 4 });
  const d = data
    .map((line, y) =>
      [
        ...line
          .map((on) => (on ? '1' : '0'))
          .join('')
          .matchAll(/1+/g),
      ]
        .map(
          ({ index, 0: run }) =>
            `M${String(index)} ${String(y)}h${String(run.length)}v1h-${String(run.length)}Z`,
        ) // prettier-ignore
        .join(''),
    )
    .join('');
  return {
    h: size,
    draw: (x, y) => [
      { kind: 'box', x, y, w: size, h: size, fill: '#FFFFFF' },
      { kind: 'shape', d, x, y, scale: size / data.length, fill: COLOR.ink },
    ],
  };
}

/** 24 mm with its quiet edge, so the code itself is over 20 mm. */
const QR = 96;
function end(s: Sheet, r: Report): Block[] {
  if (!r.official) return [];
  const { number, issued, checkUrl, version } = r.official;
  const right = WIDE - SIGN;
  const people = {
    left: stack(r.enteredBy.map((p) => signer(s, p, p.name, r.enteredBy.length > 1))),
    right: stack(r.approvedBy.map((p) => approver(s, p, r.approvedBy.length > 1))),
  };
  const signatures: Block = {
    h: Math.max(people.left.h, people.right.h) + 16,
    draw: (x, y) => [
      { kind: 'box', x, y, w: WIDE, h: 1, fill: COLOR.line },
      ...people.left.draw(x, y + 16),
      ...people.right.draw(x + right, y + 16),
    ],
  };
  const code = qr(checkUrl, QR);
  const say = 14 + QR + 14;
  const facts = 190;
  const words = stack([
    s.line('Check this report is genuine', WIDE, { size: 12, high: 17, weight: 'semibold' }),
    s.words(
      'Scan the code with a phone. The check page shows the lab and the status of this report only, never patient details. Compare the report number with the one here.',
      WIDE - say - facts - 28,
      { size: 11, high: 16, color: COLOR.muted },
    ),
  ]);
  const quiet = { size: 10.5, high: 15, color: COLOR.muted, align: 'right' as const };
  const about = stack([
    s.line('Report No.', facts, quiet),
    s.line(`${number}${version > 1 ? ` · v${String(version)}` : ''}`, facts, { size: 12, high: 17, weight: 'semibold', align: 'right' }), // prettier-ignore
    s.line(`Issued ${issued}`, facts, quiet),
  ]);
  const h = QR + 20;
  const check: Block = {
    h,
    draw: (x, y) => [
      { kind: 'box', x: x + 0.5, y: y + 0.5, w: WIDE - 1, h: h - 1, fill: COLOR.check, line: COLOR.line, round: [6, 6] }, // prettier-ignore
      ...code.draw(x + 14, y + 10),
      ...words.draw(x + say, y + (h - words.h) / 2),
      ...about.draw(x + WIDE - 14 - facts, y + (h - about.h) / 2),
    ],
  };
  const thanks = { size: 10.5, high: 15, color: COLOR.subtle, align: 'center' as const };
  return [
    signatures,
    stack([
      gap(10),
      check,
      gap(12),
      ...(r.lab.footer === null ? [] : [s.words(r.lab.footer, WIDE, thanks)]),
      ...(r.lab.contact === null ? [] : [s.words(r.lab.contact, WIDE, thanks)]),
    ]),
  ];
}

// Pages --------------------------------------------------------------------------------------
function runningHead(s: Sheet, r: Report, page: number, pages: number): Block {
  const w = WIDE - 220;
  const quiet = { size: 11, high: 16, color: COLOR.muted, align: 'right' as const };
  const who = stack([
    s.words(r.patient.name, w, { ...quiet, weight: 'semibold', color: COLOR.ink }),
    s.line(`Patient ID ${r.patient.number}`, w, quiet),
    s.line([numberOf(r), `Page ${String(page)} of ${String(pages)}`].filter((t) => t !== '').join(' · '), w, quiet), // prettier-ignore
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

function foot(s: Sheet, r: Report, page: number, pages: number): Mark[] {
  const y = FOOT - 14;
  const mark = (11 / WORDMARK.height) * WORDMARK.scale;
  const wide = (11 / WORDMARK.height) * WORDMARK.width;
  const left = SIDE + WIDE - wide;
  const powered = s.type.width('Powered by', 'regular', 9);
  return [
    { kind: 'box', x: SIDE, y: y - 9, w: WIDE, h: 1, fill: COLOR.line },
    ...s.line(numberOf(r), WIDE, SMALL).draw(SIDE, y),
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

function watermark(s: Sheet): Mark {
  return {
    kind: 'text',
    x: 90,
    y: 760,
    size: 44,
    color: '#A3161C',
    opacity: 0.13,
    turn: -30,
    spacing: 3,
    pieces: s.type.pieces('PREVIEW, NOT A REPORT', 'bold', 44, 3),
  };
}

export function layOutReport(r: Report): Page[] {
  const s = new Sheet();
  const pages: Mark[][] = [];
  let y = 0;
  let marks: Mark[] = [];
  // As high on every page, whatever the page number is.
  const again = runningHead(s, r, 1, 1).h;
  const turn = (): void => {
    marks = [];
    pages.push(marks);
    y = pages.length === 1 ? 0 : again;
  };
  const put = (b: Block): void => {
    marks.push(...b.draw(SIDE, y));
    y += b.h;
  };
  const left = (): number => BOTTOM - y;
  const whole = BOTTOM - again;

  turn();
  put(stack([letterhead(s, r), titleBar(s, r)]));
  for (const { title, lines } of notices(s, r)) {
    // Many tests or long reasons go on over the page, in a box of their own.
    let part: Block[] = [...title];
    const high = (): number => part.reduce((sum, b) => sum + b.h, 0) + 20;
    put(gap(14));
    for (const line of lines) {
      if (high() + line.h > left()) {
        put(amber(part));
        turn();
        part = [];
      }
      part.push(line);
    }
    put(amber(part));
  }
  const patient = patientBox(s, r);
  if (patient.h + 14 > left()) turn();
  else put(gap(14));
  put(patient);
  const heading = stack([
    gap(18),
    s.line('TEST RESULTS', WIDE, { size: 12, high: 16, weight: 'bold', spacing: 0.6 }),
    gap(6),
    { h: 1, draw: (x, at) => [{ kind: 'box', x, y: at, w: WIDE, h: 1, fill: COLOR.line }] },
  ]);

  tables(s, r).forEach(({ top, rows }, i) => {
    const lead = i === 0 ? heading.h + 12 : 12;
    const all = top.h + rows.flat().reduce((sum, b) => sum + b.h, 0);
    const room = (): number => left() - 12;
    // Whole when it fits on a page of its own (W-12).
    if (all + lead > left() && all <= whole) turn();
    if (i === 0) put(heading);
    if (y > again || pages.length === 1) put(gap(12));
    let parts: Block[] = [top];
    let h = top.h;
    const close = (): void => {
      if (parts.length > 1) put(framed(stack(parts)));
      parts = [top];
      h = top.h;
    };
    for (const one of rows) {
      const high = one.reduce((sum, b) => sum + b.h, 0);
      if (h + high > room() + 12 && high + top.h <= whole) {
        close();
        turn();
      }
      for (const part of one) {
        if (h + part.h > room() + 12) {
          close();
          turn();
        }
        parts.push(part);
        h += part.h;
      }
    }
    close();
  });

  // Together on the last page when they fit on one, so a page never ends on signatures.
  const last = end(s, r);
  const together = last.reduce((sum, b) => sum + b.h, 0);
  for (const block of last.length > 0 && together <= whole ? [stack(last)] : last) {
    const lead = y > again || pages.length === 1 ? 12 : 0;
    if (block.h + lead > left()) turn();
    else put(gap(lead));
    put(block);
  }
  return pages.map((body, i) => ({
    marks: [
      ...(i === 0 ? [] : runningHead(s, r, i + 1, pages.length).draw(SIDE, 0)),
      ...body,
      ...foot(s, r, i + 1, pages.length),
      ...(r.official ? [] : [watermark(s)]),
    ],
  }));
}
