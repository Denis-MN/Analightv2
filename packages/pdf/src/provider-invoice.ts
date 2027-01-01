// An invoice to a provider on paper (P1-13d, W-16). REQ-PRV-05, REQ-PRV-06, REQ-ACC-23, D-59.
// Patients, test names and prices. Never a result. Every sum is the database's.
import type { Page } from './draw.js';
import {
  cells,
  columns,
  free,
  heads,
  inside,
  layOutPaperwork,
  money,
  struck,
  sum,
  type HowToPay,
  type InvoiceSnapshot,
  type PaidOnce,
  type Row,
} from './invoice.js';
import type { Picture } from './report.js';
import {
  BAD,
  behind,
  BODY,
  COLOR,
  fact,
  framed,
  inner,
  LABEL,
  PAD,
  pairs,
  row,
  Sheet,
  SMALL,
  stack,
  WIDE,
  type Block,
} from './sheet.js';
import { labOf, type SnapshotLab } from './snapshot.js';

interface Visit {
  readonly date: string;
  /** The patient invoice's number. */
  readonly invoice: string;
  readonly patient: string;
  readonly patientNumber: string;
  readonly memberNumber: string | null;
  readonly tests: readonly {
    readonly name: string;
    readonly code: string;
    readonly listPrice: string;
    readonly price: string;
  }[];
  readonly discount: string;
  readonly total: string;
}
export interface ProviderInvoiceSnapshot {
  readonly for: 'provider';
  readonly lab: SnapshotLab;
  readonly number: string;
  readonly status: 'issued' | 'partially_paid' | 'paid' | 'overdue' | 'cancelled';
  readonly date: string;
  readonly due: string;
  readonly overdueSince: string | null;
  /** The first and the last visit. */
  readonly from: string;
  readonly to: string;
  readonly provider: {
    readonly name: string;
    readonly kind: string;
    readonly contact: string | null;
    readonly email: string | null;
    readonly address: string | null;
  };
  readonly visits: readonly Visit[];
  readonly total: string;
  readonly paid: string;
  readonly balance: string;
  readonly payments: readonly PaidOnce[];
  readonly howToPay: HowToPay | null;
  readonly cancelled: InvoiceSnapshot['cancelled'];
  readonly generated: string;
}

const KIND: Readonly<Record<string, string>> = {
  insurance: 'Insurance',
  hospital: 'Hospital',
  clinic: 'Clinic',
  doctor: 'Doctor',
};
const TESTS = columns([inner - 96 - 160, 96, 160]);

function details(s: Sheet, n: ProviderInvoiceSnapshot): Block {
  return pairs(
    s,
    'Invoice details',
    [
      fact(s, 'Invoice No.', n.number),
      fact(s, 'Visits', n.from === n.to ? n.from : `${n.from} to ${n.to}`),
    ],
    [
      fact(s, 'Date issued', n.date),
      n.overdueSince === null
        ? fact(s, 'Due date', n.due)
        : fact(s, 'Due date', `${n.due}. Overdue since ${n.overdueSince}`, BAD.ink),
    ],
  );
}

function billTo(s: Sheet, { provider: p }: ProviderInvoiceSnapshot): Block {
  const more = [
    [KIND[p.kind] ?? p.kind, p.contact].filter((t) => t !== null).join(' · '),
    p.email,
    p.address,
  ].filter((t) => t !== null);
  return framed(
    stack([
      behind(inside([s.line('BILL TO', inner, { ...LABEL, spacing: 0.55 })]), { fill: COLOR.band }, WIDE), // prettier-ignore
      behind(
        inside(
          [
            s.words(p.name, inner, { size: 13, high: 18, weight: 'bold' }),
            ...more.map((t) => s.words(t, inner, BODY)),
          ],
          8,
        ),
        { line: true },
        WIDE,
      ),
    ]),
  );
}

/** One visit: its band, its tests, and what they come to. */
function visitRows(s: Sheet, v: Visit): Row[] {
  const line = (b: Block): Block => behind(b, { line: true }, WIDE);
  const said = [
    v.date,
    v.patient,
    v.patientNumber,
    ...(v.memberNumber === null ? [] : [`Member ${v.memberNumber}`]),
  ].join(' · ');
  const band = behind(
    row([[PAD, s.words(said, inner - 150, { ...BODY, weight: 'semibold', color: COLOR.link })], [PAD + inner - 140, s.line(v.invoice, 140, { ...SMALL, align: 'right' })]], 4), // prettier-ignore
    { fill: COLOR.band, line: true },
    WIDE,
  );
  const tests = v.tests.map((t) =>
    line(
      row(
        cells(TESTS, [
          (w) =>
            stack([
              s.words(t.name, w, BODY),
              ...(free(t.price) ? [s.line('(no charge)', w, SMALL)] : []),
            ]),
          (w) => s.words(t.code, w, { ...BODY, color: COLOR.muted }),
          (w, align) => {
            const now = { ...BODY, align };
            if (t.price === t.listPrice) return s.line(money(t.price), w, now);
            // The catalogue's price, then the one agreed (REQ-PRV-04).
            return stack([
              struck(s, money(t.listPrice), w, { ...now, color: COLOR.subtle }),
              s.line(money(t.price), w, now),
            ]);
          },
        ]),
        4,
      ),
    ),
  );
  const ends = [
    ...(free(v.discount) ? [] : [sumRow(s, 'Discount', `- ${money(v.discount)}`, false)]),
    sumRow(s, 'Visit total', money(v.total), true),
  ];
  return [...tests, ...ends].map((block, i) => ({
    row: block,
    ...(i === 0 ? { before: band } : { again: band }),
  }));
}
function sumRow(s: Sheet, label: string, amount: string, strong: boolean): Block {
  const words = { ...BODY, align: 'right' as const, weight: strong ? ('bold' as const) : ('regular' as const) }; // prettier-ignore
  return behind(
    row([[PAD, s.line(label, inner - 170, words)], [PAD + inner - 160, s.line(amount, 160, words)]], 4), // prettier-ignore
    { line: true },
    WIDE,
  );
}

export function layOutProviderInvoice(
  n: ProviderInvoiceSnapshot,
  sizes: ReadonlyMap<string, Omit<Picture, 'key'>>,
): Page[] {
  const s = new Sheet();
  const count = n.visits.length;
  return layOutPaperwork(s, {
    ...n,
    lab: labOf(n.lab, sizes),
    title: 'PROVIDER INVOICE',
    titleNumber: n.number,
    who: { name: n.provider.name, id: null },
    boxes: [details(s, n), billTo(s, n)],
    top: heads(s, TESTS, ['Visit and tests', 'Code', 'Price (KES)'], false),
    rows: n.visits.flatMap((v) => visitRows(s, v)),
    totals: framed(
      sum(s, `TOTAL, ${String(count)} ${count === 1 ? 'visit' : 'visits'}`, `KES ${money(n.total)}`, true, n.cancelled !== null), // prettier-ignore
    ),
    instead: null,
    quote: n.number,
  });
}
