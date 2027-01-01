// Patient invoices as pages and as PDFs (P1-12d, W-16). REQ-FIN-02, REQ-FIN-04 to 08,
// REQ-PRV-02, D-59. A made-up lab only (D-45, D-73).
import { describe, expect, it } from 'vitest';
import {
  drawPdf,
  invoiceFiles,
  layOutInvoice,
  type InvoiceSnapshot,
  type Page,
} from '../src/index.js';
import { money, plain } from '../src/invoice.js';
import { pictures } from './fixtures.js';

type Line = InvoiceSnapshot['lines'][number];
type Payment = InvoiceSnapshot['payments'][number];
const line = (n: number, more: Partial<Line> = {}): Line => ({
  category: 'Synthetic A',
  name: `Synthetic test ${String(n)}`,
  code: `TST-${String(n)}`,
  listPrice: '1500.00',
  price: '1500.00',
  ...more,
});
const paid = (more: Partial<Payment> = {}): Payment => ({
  date: '8 Jan 2030',
  method: 'mpesa',
  reference: 'TEST000001',
  amount: '1000.00',
  voided: null,
  ...more,
});
const invoice = (more: Partial<InvoiceSnapshot> = {}): InvoiceSnapshot => ({
  lab: {
    name: 'Test Lab A',
    address: 'Test Street 1',
    city: 'Test Town',
    poBox: '1',
    phone: '+254700000000',
    email: 'lab-a@example.test',
    logoFileId: 'logo',
    header: 'Synthetic header text',
    footer: 'Synthetic invoice footer.',
  },
  number: 'INV-2030-0001',
  status: 'partially_paid',
  date: '8 Jan 2030',
  due: '15 Jan 2030',
  overdueSince: null,
  patient: { name: 'Test Patient 1', number: 'TST-0001', phone: '+254700000001' },
  billedTo: null,
  lines: [
    line(1, { listPrice: '19490.00', price: '17500.00' }),
    line(2),
    line(3, { category: 'Synthetic B', listPrice: '500.00', price: '0.00' }),
  ],
  subtotal: '19000.00',
  discount: { kind: 'percent', value: '5.00', label: 'loyalty', amount: '950.00' },
  total: '18050.00',
  paid: '1000.00',
  balance: '17050.00',
  payments: [
    paid(),
    paid({ method: 'cash', reference: null, amount: '5000.00', voided: 'Entered twice' }),
  ],
  howToPay: {
    mpesa: { kind: 'paybill', number: '000000', account: 'INV-2030-0001' },
    bank: null,
  },
  cancelled: null,
  generated: '9 Jan 2030, 11:02',
  ...more,
});
const sizes = new Map([['logo', { width: 300, height: 100 }]]);
const pagesOf = (more: Partial<InvoiceSnapshot> = {}): Page[] =>
  layOutInvoice(invoice(more), sizes);
const linesOf = (page: Page | undefined): string[] =>
  (page?.marks ?? [])
    .flatMap((m) =>
      m.kind === 'text' ? [{ ...m, text: m.pieces.map((p) => p.text).join('') }] : [],
    )
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((m) => m.text);
const textOf = (more: Partial<InvoiceSnapshot> = {}): string =>
  pagesOf(more).flatMap(linesOf).join('\n');
const many = (n: number) =>
  Array.from({ length: n }, (_, i) => line(i + 1, { category: `Synthetic ${String(Math.floor(i / 12))}` })); // prettier-ignore

describe('what an invoice says (W-16)', () => {
  it('is laid out as agreed', () => {
    const golden = pagesOf().map((p) =>
      p.marks.flatMap((m) => {
        const at = `${String(Math.round(m.x))},${String(Math.round(m.y))}`;
        if (m.kind === 'text') return [`${at} ${String(m.size)} ${m.pieces.map((x) => x.text).join('')}`]; // prettier-ignore
        return m.kind === 'picture' ? [`${at} [${m.key}]`] : [];
      }),
    );
    expect(golden).toMatchSnapshot();
  });

  it('prints the catalogue price next to the agreed one, no charge, and the discount', () => {
    const text = textOf();
    for (const said of [
      '19,490.00',
      '17,500.00',
      '0.00',
      '(no charge)',
      'Discount (5%, loyalty)',
      '- KES 950.00',
      'KES 18,050.00',
    ]) {
      // prettier-ignore
      expect(text).toContain(said);
    }
    // D-59.
    expect(text).not.toMatch(/VAT/i);
    expect(textOf({ discount: { kind: 'amount', value: '950.00', label: 'Synthetic', amount: '950.00' } })).toContain('Discount (Synthetic)'); // prettier-ignore
  });

  it('prints every payment, the voided ones with why (REQ-FIN-05, REQ-FIN-06)', () => {
    const text = textOf();
    for (const said of ['M-Pesa', 'TEST000001', 'Cash', 'Voided: Entered twice', 'KES 17,050.00']) {
      expect(text).toContain(said);
    }
    expect(textOf({ payments: [] })).toContain('No payments recorded');
  });

  it("says how to pay with the lab's own details, and nothing when it has none (REQ-SET-03)", () => {
    expect(textOf()).toContain('M-Pesa Paybill 000000 · Account INV-2030-0001');
    const bank = { name: 'Test Bank', branch: 'Test Branch', accountName: 'Test Lab A', accountNumber: '000-1' }; // prettier-ignore
    const both = textOf({ howToPay: { mpesa: { kind: 'till', number: '00000', account: null }, bank } }); // prettier-ignore
    expect(both).toContain('M-Pesa Till 00000');
    expect(both).toContain('Bank: Test Bank, Test Branch, Test Lab A · Account 000-1');
    const none = textOf({ howToPay: null });
    expect(none).not.toContain('How to pay');
    expect(none).toContain('Generated 9 Jan 2030, 11:02');
  });

  it('stamps a paid and a cancelled one, and asks for nothing then (REQ-FIN-02)', () => {
    const done = textOf({ status: 'paid', balance: '0.00', paid: '18050.00' });
    expect(done).toContain('PAID');
    expect(done).not.toContain('How to pay');
    const off = textOf({ status: 'cancelled', cancelled: { date: '9 Jan 2030', reason: 'Duplicate invoice' } }); // prettier-ignore
    expect(off).toContain('CANCELLED');
    expect(off).toContain('Cancelled 9 Jan 2030: Duplicate invoice');
    expect(off).toContain('KES 0.00');
    expect(off).not.toContain('How to pay');
    expect(textOf({ status: 'cancelled', lines: [], cancelled: { date: '9 Jan 2030', reason: 'Synthetic' } })).toContain('All tests on this invoice were cancelled.'); // prettier-ignore
  });

  it('says since when it is overdue', () => {
    expect(textOf({ status: 'overdue', overdueSince: '16 Jan 2030' }).replaceAll('\n', ' ')).toContain('15 Jan 2030. Overdue since 16 Jan 2030'); // prettier-ignore
  });

  it('tells a credit patient who pays, and never how to (REQ-PRV-02)', () => {
    const text = textOf({ status: 'sent', due: null, billedTo: { name: 'Test Provider 1', memberNumber: 'M-1' } }); // prettier-ignore
    expect(text).toContain('Billed to Test Provider 1 · Member number: M-1');
    expect(text).toContain('This visit is billed to Test Provider 1. Nothing to pay at the lab.');
    expect(text).toContain('Credit');
    // Nothing that reads as money the patient owes.
    for (const no of [
      'Paybill',
      'Balance due',
      'Amount paid',
      'No payments recorded',
      'PAYMENTS',
      'Payments',
    ]) {
      expect(text).not.toContain(no);
    }
  });

  it('prints a percentage without empty decimals', () => {
    expect(['5.00', '7.50', '12.25', '10.00', '100.00'].map(plain)).toEqual(['5', '7.5', '12.25', '10', '100']); // prettier-ignore
  });

  it('groups thousands without touching a cent', () => {
    expect(['0.00', '999.90', '1000.00', '1234567.05'].map(money)).toEqual(['0.00', '999.90', '1,000.00', '1,234,567.05']); // prettier-ignore
  });
});

describe('over more pages', () => {
  it('keeps totals, payments and how to pay together', () => {
    // A visit has 50 tests at most. These are the lengths around each turn of a page.
    for (const n of [
      1, 9, 10, 11, 12, 13, 14, 20, 21, 22, 23, 24, 25, 38, 40, 42, 44, 46, 48, 50,
    ]) {
      const pages = pagesOf({ lines: many(n) });
      const last = linesOf(pages.at(-1)).join('\n');
      for (const said of [
        'Subtotal',
        'TOTAL',
        'Balance due',
        'How to pay',
        'Synthetic invoice footer.',
      ]) {
        // prettier-ignore
        expect(last, String(n)).toContain(said);
      }
      const all = pages.flatMap(linesOf);
      for (let i = 1; i <= n; i++) expect(all).toContain(`TST-${String(i)}`);
      // Nothing under the foot of a page, or on it.
      for (const page of pages) {
        for (const m of page.marks)
          if (m.kind === 'box') expect(m.y + m.h).toBeLessThanOrEqual(1099);
      }
    }
  });

  it('says whose it is on every page, and goes on when the payments alone fill one', () => {
    const pages = pagesOf({ lines: many(3), payments: Array.from({ length: 80 }, () => paid()) });
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages.slice(1)) {
      const text = linesOf(page).join('\n');
      expect(text).toContain('Test Patient 1');
      expect(text).toContain('Patient ID TST-0001');
      expect(text).toContain('Invoice No. INV-2030-0001');
    }
    expect(pages.flatMap(linesOf).filter((t) => t === 'TEST000001')).toHaveLength(80);
  });
});

describe('the file', () => {
  const pdf = (more?: Partial<InvoiceSnapshot>) =>
    drawPdf(pagesOf(more), {
      title: 'Invoice INV-2030-0001',
      author: 'Test Lab A',
      made: new Date('2030-01-09T08:02:00.000Z'),
      pictures,
    });
  it('is the same bytes each time, small, and has no name in its title', async () => {
    const one = await pdf({ status: 'paid', lines: many(50) });
    expect(one.equals(await pdf({ status: 'paid', lines: many(50) }))).toBe(true);
    expect(one.length).toBeLessThan(300 * 1024);
    expect(one.toString('latin1')).not.toContain('Test Patient');
  });

  it('draws the logo it names, and is not made without it', () => {
    expect(invoiceFiles(invoice())).toEqual(['logo']);
    expect(() => layOutInvoice(invoice(), new Map())).toThrow('missing');
    const plain = invoice({ lab: { ...invoice().lab, logoFileId: null } });
    expect(invoiceFiles(plain)).toEqual([]);
    expect(layOutInvoice(plain, new Map())).toHaveLength(1);
  });
});
