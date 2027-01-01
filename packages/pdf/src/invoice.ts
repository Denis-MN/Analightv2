// A patient invoice on paper (P1-12d, W-16). REQ-FIN-02, REQ-FIN-04 to 08, REQ-PRV-02,
// D-59. From what the database wrote down for one document to its pages. Every sum is the
// database's: nothing here adds money up.
import type { Page, Mark } from './draw.js';
import type { Picture, Report } from './report.js';
import {
  BAD,
  behind,
  BODY,
  BOTTOM,
  COLOR,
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
  runningHead,
  Sheet,
  SIDE,
  SMALL,
  stack,
  upper,
  WIDE,
  band,
  type Align,
  type Block,
  type Paper,
  type Pill,
  type Words,
} from './sheet.js';
import { labOf, phone, type SnapshotLab } from './snapshot.js';

export interface PaidOnce {
  readonly date: string;
  readonly method: string;
  readonly reference: string | null;
  readonly amount: string;
  /** Why it was voided. */
  readonly voided: string | null;
}
/** The lab's own words on how to pay it (REQ-SET-03). */
export interface HowToPay {
  readonly mpesa: {
    readonly kind: 'paybill' | 'till';
    readonly number: string;
    readonly account: string | null;
  } | null;
  readonly bank: {
    readonly name: string;
    readonly branch: string | null;
    readonly accountName: string;
    readonly accountNumber: string;
  } | null;
}

export interface InvoiceSnapshot {
  readonly lab: SnapshotLab;
  readonly number: string;
  readonly status: 'sent' | 'partially_paid' | 'paid' | 'overdue' | 'cancelled';
  readonly date: string;
  readonly due: string | null;
  readonly overdueSince: string | null;
  readonly patient: {
    readonly name: string;
    readonly number: string;
    readonly phone: string | null;
  };
  /** Credit: who pays. null: a cash visit. */
  readonly billedTo: { readonly name: string; readonly memberNumber: string | null } | null;
  readonly lines: readonly {
    readonly category: string;
    readonly name: string;
    readonly code: string;
    readonly listPrice: string;
    readonly price: string;
  }[];
  readonly subtotal: string;
  readonly discount: {
    readonly kind: 'percent' | 'amount';
    readonly value: string;
    readonly label: string;
    readonly amount: string;
  } | null;
  readonly total: string;
  readonly paid: string;
  readonly balance: string;
  readonly payments: readonly PaidOnce[];
  readonly howToPay: HowToPay | null;
  readonly cancelled: { readonly date: string; readonly reason: string } | null;
  readonly generated: string;
}

/** The files an invoice draws. Their keys in `pictures`. */
export const invoiceFiles = ({ lab }: Pick<InvoiceSnapshot, 'lab'>): string[] =>
  lab.logoFileId === null ? [] : [lab.logoFileId];

const QUIET = { ink: COLOR.link, bg: COLOR.band };
type Status = InvoiceSnapshot['status'] | 'issued';
const STATUS: Readonly<Record<Status, Pill>> = {
  issued: { text: 'Issued', ...QUIET },
  sent: { text: 'Sent', ...QUIET },
  partially_paid: { text: 'Partially paid', ink: COLOR.warn, bg: COLOR.warnBg, dot: true },
  paid: { text: 'Paid', ...GOOD },
  overdue: { text: 'Overdue', ...BAD },
  cancelled: { text: 'Cancelled', ...BAD },
};
const METHOD: Readonly<Record<string, string>> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  card: 'Card',
  bank: 'Bank',
  cheque: 'Cheque',
};

/** What both kinds of invoice put on paper, in the same order (W-16). */
export interface Paperwork {
  readonly lab: Report['lab'];
  readonly number: string;
  readonly title: string;
  /** Next to the status. */
  readonly titleNumber: string | null;
  readonly status: Status;
  /** Named from the second page on. id: a patient's. */
  readonly who: Paper['who'];
  readonly cancelled: InvoiceSnapshot['cancelled'];
  /** Under the title, each in its own box. */
  readonly boxes: readonly Block[];
  readonly top: Block;
  readonly rows: readonly Row[];
  readonly totals: Block;
  /** In place of the payments. */
  readonly instead: Block | null;
  readonly payments: readonly PaidOnce[];
  readonly paid: string;
  readonly balance: string;
  readonly howToPay: HowToPay | null;
  /** What to write with a payment to the bank. */
  readonly quote: string | null;
  readonly generated: string;
}
/** before: a heading above it. again: that heading, when a page starts with this row. */
export interface Row {
  readonly row: Block;
  readonly before?: Block;
  readonly again?: Block;
}

/** "1234.50" as "1,234.50". Letters only, so no cent is ever rounded. */
export const money = (amount: string): string => amount.replace(/\B(?=(\d{3})+(?=\.))/g, ',');
export const free = (amount: string): boolean => /^0+(\.0+)?$/.test(amount);
/** "5.00" as "5", and "7.50" as "7.5". The database always gives two decimals. */
export const plain = (n: string): string => n.replace(/\.00$|(?<=\.\d)0$/, '');

/** A line through one line of text. */
export function struck(s: Sheet, text: string, w: number, words: Words): Block {
  const line = s.line(text, w, words);
  const wide = s.type.width(text, words.weight ?? 'regular', words.size);
  const left = words.align === 'right' ? w - wide : 0;
  return {
    h: line.h,
    draw: (x, y) => [
      ...line.draw(x, y),
      { kind: 'box', x: x + left, y: y + line.h / 2 + 0.5, w: wide, h: 1, fill: words.color ?? COLOR.ink }, // prettier-ignore
    ],
  };
}
export const strike = (s: Sheet, on: boolean, text: string, w: number, words: Words): Block =>
  on
    ? stack(s.type.lines(text, words.weight ?? 'regular', words.size, w).map((l) => struck(s, l, w, words))) // prettier-ignore
    : s.words(text, w, words);

/** PAID or CANCELLED across the empty left of the title, so it reads at a glance. */
function stamp(s: Sheet, text: string, color: string): (x: number, y: number) => Mark[] {
  const spacing = 2;
  const w = s.type.width(text, 'bold', 22, spacing) + 26;
  return (x, y) => {
    const turned = { turn: -5, around: [x, y] as const, opacity: 0.85 };
    return [
      { kind: 'box', x: x + 1.5, y: y + 1.5, w, h: 34, line: color, thick: 3, round: [8, 8], ...turned }, // prettier-ignore
      { kind: 'text', x: x + 15, y: y + 26, size: 22, color, spacing, pieces: s.type.pieces(text, 'bold', 22, spacing), ...turned }, // prettier-ignore
    ];
  };
}

function titleBar(s: Sheet, n: Paperwork): Block {
  const title = s.line(n.title, WIDE, { size: 16, high: 22, weight: 'bold', align: 'center', spacing: 0.64 }); // prettier-ignore
  const pill = STATUS[n.status];
  const status = s.pill(pill, 200, 'right');
  const beside = s.type.width(pill.text, 'semibold', 11) + 52;
  const number = n.titleNumber === null ? null : s.line(n.titleNumber, 200, { ...BODY, weight: 'semibold', align: 'right' }); // prettier-ignore
  const mark =
    n.status === 'paid'
      ? stamp(s, 'PAID', GOOD.ink)
      : n.status === 'cancelled'
        ? stamp(s, 'CANCELLED', BAD.ink)
        : () => [];
  return {
    h: 42,
    draw: (x, y) => [
      { kind: 'box', x, y, w: WIDE, h: 42, fill: COLOR.title, round: [6, 6] },
      ...title.draw(x, y + 10),
      ...status.draw(x + WIDE - 14 - 200, y + 11),
      ...(number?.draw(x + WIDE - 200 - beside, y + (42 - number.h) / 2) ?? []),
      ...mark(x + 16, y + 8),
    ],
  };
}

function details(s: Sheet, n: InvoiceSnapshot): Block {
  const payment = fact(s, 'Payment', n.billedTo === null ? 'Cash' : 'Credit');
  const due =
    n.due === null
      ? null
      : n.overdueSince === null
        ? fact(s, 'Due date', n.due)
        : fact(s, 'Due date', `${n.due}. Overdue since ${n.overdueSince}`, BAD.ink);
  return pairs(
    s,
    'Invoice details',
    [fact(s, 'Invoice No.', n.number), due ?? payment],
    [fact(s, 'Date', n.date), ...(due ? [payment] : [])],
  );
}

/** Words inside a box, with the room a box leaves at its sides. */
export const inside = (blocks: readonly Block[], pad = 4): Block => {
  const all = stack([gap(pad), ...blocks, gap(pad)]);
  return { h: all.h, draw: (x, y) => all.draw(x + PAD, y) };
};

function billTo(s: Sheet, n: InvoiceSnapshot): Block {
  const { name, number, phone: tel } = n.patient;
  const by = n.billedTo;
  return framed(
    stack([
      behind(inside([s.line('BILL TO', inner, { ...LABEL, spacing: 0.55 })]), { fill: COLOR.band }, WIDE), // prettier-ignore
      behind(
        inside(
          [
            s.words(name, inner, { size: 13, high: 18, weight: 'bold' }),
            s.words(`Patient ID: ${number}${tel === null ? '' : ` · Phone: ${phone(tel)}`}`, inner, BODY), // prettier-ignore
            ...(by === null
              ? []
              : [
                  s.words(`Billed to ${by.name}${by.memberNumber === null ? '' : ` · Member number: ${by.memberNumber}`}`, inner, { ...BODY, weight: 'semibold' }), // prettier-ignore
                ]),
          ],
          8,
        ),
        { line: true },
        WIDE,
      ),
    ]),
  );
}

export interface Column {
  readonly at: number;
  readonly w: number;
  readonly align: Align;
}
export function columns(widths: readonly number[], last: Align = 'right'): Column[] {
  let at = PAD;
  return widths.map((w, i) => {
    const column = { at, w: w - (i === widths.length - 1 ? 0 : 8), align: i === widths.length - 1 ? last : ('left' as const) }; // prettier-ignore
    at += w;
    return column;
  });
}
const ITEMS = columns([36, inner - 36 - 96 - 160, 96, 160]);
const PAID = columns([inner * 0.22, inner * 0.28, inner * 0.3, inner * 0.2]);

export const cells = (
  cols: readonly Column[],
  make: readonly ((w: number, align: Align) => Block)[],
) =>
  make.map((m, i) => {
    const { at, w, align } = cols[i] ?? { at: PAD, w: inner, align: 'left' as const };
    return [at, m(w, align)] as const;
  });
export const heads = (
  s: Sheet,
  cols: readonly Column[],
  names: readonly string[],
  line: boolean,
): Block =>
  behind(
    row(cells(cols, names.map((n) => (w, align) => s.line(upper(n), w, { ...LABEL, spacing: 0.33, align }))), 4), // prettier-ignore
    { fill: COLOR.head, line },
    WIDE,
  );

/** The tests, each with the name of its category, so a page can start with it. */
function items(s: Sheet, n: InvoiceSnapshot): { category: Block; row: Block; first: boolean }[] {
  return n.lines.map((l, i) => {
    const changed = l.price !== l.listPrice;
    const free0 = free(l.price);
    const category = behind(
      inside([s.words(upper(l.category), inner, { ...LABEL, color: COLOR.link, spacing: 0.33 })], 3), // prettier-ignore
      { fill: COLOR.band, line: true },
      WIDE,
    );
    return {
      category,
      first: n.lines[i - 1]?.category !== l.category,
      row: behind(
        row(
          cells(ITEMS, [
            (w) => s.line(String(i + 1), w, { ...BODY, color: COLOR.subtle }),
            (w) =>
              stack([
                s.words(l.name, w, BODY),
                ...(free0 ? [s.line('(no charge)', w, SMALL)] : []),
              ]),
            (w) => s.words(l.code, w, { ...BODY, color: COLOR.muted }),
            (w, align) => {
              const now = { ...BODY, weight: 'bold' as const, align };
              if (!changed) return s.line(money(l.price), w, now);
              const old = { ...BODY, color: COLOR.subtle, align };
              const beside = s.type.width(money(l.price), 'bold', BODY.size) + 8;
              // The catalogue's price, then the one agreed (REQ-FIN-04).
              return s.type.width(money(l.listPrice), 'regular', BODY.size) + beside > w
                ? stack([struck(s, money(l.listPrice), w, old), s.line(money(l.price), w, now)])
                : row([[0, struck(s, money(l.listPrice), w - beside, old)], [0, s.line(money(l.price), w, now)]]); // prettier-ignore
            },
          ]),
          4,
        ),
        { line: true },
        WIDE,
      ),
    };
  });
}

/** A name on the left and an amount on the right. */
export function sum(s: Sheet, label: string, amount: string, strong = false, gone = false): Block {
  const words: Words = strong ? { size: 14, high: 20, weight: 'bold' } : { size: 12, high: 18 };
  const name = s.words(label, inner - 170, words);
  const value = (gone ? struck : (t: Sheet, x: string, w: number, o: Words) => t.line(x, w, o))(s, amount, 160, { ...words, align: 'right' }); // prettier-ignore
  return behind(
    row([[PAD, name], [PAD + inner - 160, value]], 4), // prettier-ignore
    { line: true, ...(strong ? { fill: COLOR.band } : {}) },
    WIDE,
  );
}

function totals(s: Sheet, n: InvoiceSnapshot): Block {
  const gone = n.cancelled !== null;
  const d = n.discount;
  return framed(
    stack([
      sum(s, 'Subtotal', `KES ${money(n.subtotal)}`, false, gone),
      ...(d === null
        ? []
        : [sum(s, `Discount (${d.kind === 'percent' ? `${plain(d.value)}%, ` : ''}${d.label})`, `- KES ${money(d.amount)}`, false, gone)]), // prettier-ignore
      sum(s, 'TOTAL', `KES ${money(n.total)}`, true, gone),
    ]),
  );
}

function payment(s: Sheet, p: PaidOnce): Block {
  const gone = p.voided !== null;
  const words = { ...BODY, color: gone ? COLOR.subtle : COLOR.ink };
  const cell = (text: string) => (w: number, align: Align) =>
    strike(s, gone, text, w, { ...words, align });
  return behind(
    row(
      cells(PAID, [
        cell(p.date),
        (w, align) =>
          stack([
            cell(METHOD[p.method] ?? p.method)(w, align),
            ...(p.voided === null ? [] : [s.words(`Voided: ${p.voided}`, w, SMALL)]),
          ]),
        cell(p.reference ?? ''),
        cell(money(p.amount)),
      ]),
      4,
    ),
    { line: true },
    WIDE,
  );
}

/** Credit: who pays, in place of the payments. A balance here would read as the patient's debt. */
const billedTo = (s: Sheet, name: string): Block =>
  framed(
    behind(
      inside([s.words(`This visit is billed to ${name}. Nothing to pay at the lab.`, inner, { ...BODY, weight: 'semibold', color: COLOR.link })], 6), // prettier-ignore
      { fill: COLOR.band },
      WIDE,
    ),
  );

/** How to pay, and when this was printed. */
function howToPay(s: Sheet, n: Paperwork): Block {
  const w = inner - 190;
  const bold = { ...BODY, weight: 'bold' as const, color: COLOR.link };
  const { mpesa, bank } = n.howToPay ?? { mpesa: null, bank: null };
  const says: Block[] =
    n.status === 'paid' || n.status === 'cancelled' || n.instead !== null
      ? []
      : [
          ...(mpesa || bank ? [s.line('How to pay', w, bold)] : []),
          ...(mpesa
            ? [s.words(`M-Pesa ${mpesa.kind === 'till' ? 'Till' : 'Paybill'} ${mpesa.number}${mpesa.account === null ? '' : ` · Account ${mpesa.account}`}`, w, BODY)] // prettier-ignore
            : []),
          ...(bank
            ? [s.words(`Bank: ${[bank.name, bank.branch, bank.accountName].filter((t) => t !== null).join(', ')} · Account ${bank.accountNumber}`, w, BODY)] // prettier-ignore
            : []),
          ...(n.quote !== null && bank ? [s.words(`Reference: ${n.quote}`, w, BODY)] : []),
        ];
  const made = s.line(`Generated ${n.generated}`, 180, { size: 10.5, high: 17, color: COLOR.subtle, align: 'right' }); // prettier-ignore
  return framed(row([[PAD, stack(says)], [PAD + inner - 180, made]], 6)); // prettier-ignore
}

export function layOutInvoice(
  n: InvoiceSnapshot,
  sizes: ReadonlyMap<string, Omit<Picture, 'key'>>,
): Page[] {
  const s = new Sheet();
  return layOutPaperwork(s, {
    ...n,
    lab: labOf(n.lab, sizes),
    title: 'INVOICE',
    titleNumber: null,
    who: { name: n.patient.name, id: n.patient.number },
    boxes: [details(s, n), billTo(s, n)],
    top: heads(s, ITEMS, ['#', 'Test name', 'Code', 'Price (KES)'], false),
    rows:
      n.lines.length === 0
        ? [{ row: inside([s.line('All tests on this invoice were cancelled.', inner, BODY)]) }]
        : items(s, n).map(({ category, row: line, first }) => ({
            row: line,
            ...(first ? { before: category } : { again: category }),
          })),
    totals: totals(s, n),
    instead: n.billedTo === null ? null : n.cancelled ? gap(0) : billedTo(s, n.billedTo.name),
    quote: null,
  });
}

export function layOutPaperwork(s: Sheet, n: Paperwork): Page[] {
  const { lab } = n;
  const paper: Paper = { lab, number: `Invoice No. ${n.number}`, who: n.who };
  const pages: Mark[][] = [];
  const again = runningHead(s, paper, 1, 1).h;
  const whole = BOTTOM - again;
  let marks: Mark[] = [];
  let y = 0;
  const turn = (): void => {
    marks = [];
    pages.push(marks);
    y = pages.length === 1 ? 0 : again;
  };
  const put = (b: Block): void => {
    marks.push(...b.draw(SIDE, y));
    y += b.h;
  };
  /** Rows in one frame, which goes on over the page with its top drawn again. */
  const table = (rows: readonly Row[], top: Block) => {
    let parts: Block[] = [top];
    let h = top.h;
    const close = (): void => {
      if (parts.length > 1) put(framed(stack(parts)));
    };
    for (const r of rows) {
      const lead = r.before ? [r.before] : [];
      if (y + h + r.row.h + (r.before?.h ?? 0) > BOTTOM) {
        close();
        turn();
        parts = [top, ...(r.before ?? r.again ? [r.before ?? r.again ?? gap(0)] : [])]; // prettier-ignore
        h = parts.reduce((all, b) => all + b.h, 0);
      } else {
        parts.push(...lead);
        h += r.before?.h ?? 0;
      }
      parts.push(r.row);
      h += r.row.h;
    }
    close();
  };

  turn();
  put(stack([letterhead(s, lab), titleBar(s, n)]));
  if (n.cancelled) {
    const said = `Cancelled ${n.cancelled.date}: ${n.cancelled.reason}`;
    put(stack([gap(10), s.words(said, WIDE, { ...BODY, weight: 'semibold', color: BAD.ink })]));
  }
  for (const block of n.boxes) {
    put(gap(12));
    put(block);
  }
  put(gap(12));
  table(n.rows, n.top);

  // Together, on the next page when they don't fit on this one (W-16).
  const top = stack([
    band(s, 'Payments'),
    heads(s, PAID, ['Date', 'Method', 'Reference', 'Amount'], true),
  ]);
  const made = [
    ...(n.payments.length === 0
      ? [behind(inside([s.line('No payments recorded', inner, { ...BODY, color: COLOR.muted })]), { line: true }, WIDE)] // prettier-ignore
      : n.payments.map((p) => payment(s, p))),
    stack([
      sum(s, 'Amount paid', `KES ${money(n.paid)}`),
      sum(s, 'Balance due', `KES ${n.cancelled ? '0.00' : money(n.balance)}`, true),
    ]),
  ];
  const last = stack([
    gap(10),
    howToPay(s, n),
    gap(8),
    s.words(lab.footer ?? `Thank you for choosing ${lab.name}.`, WIDE, { size: 10.5, high: 15, color: COLOR.subtle, align: 'center' }), // prettier-ignore
  ]);
  const { totals: total, instead: credit } = n;
  const together = total.h + 10 + (credit?.h ?? top.h + stack(made).h) + last.h;
  if (y + 10 + together > BOTTOM) {
    if (together <= whole || y + 10 + total.h > BOTTOM) turn();
    else put(gap(10));
  } else put(gap(10));
  put(total);
  put(gap(10));
  if (credit) put(credit);
  else table(made.map((m) => ({ row: m })), top); // prettier-ignore
  if (y + last.h > BOTTOM) turn();
  put(last);

  return pages.map((body, i) => ({
    marks: [
      ...(i === 0 ? [] : runningHead(s, paper, i + 1, pages.length).draw(SIDE, 0)),
      ...body,
      ...foot(s, paper, i + 1, pages.length),
    ],
  }));
}
