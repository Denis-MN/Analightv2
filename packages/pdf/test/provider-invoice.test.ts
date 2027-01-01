// An invoice to a provider as pages and as a PDF (P1-13d, W-16). REQ-PRV-05, REQ-PRV-06,
// REQ-ACC-23, D-59. A made-up lab only (D-45, D-73).
import { describe, expect, it } from 'vitest';
import {
  drawPdf,
  invoiceFiles,
  layOutProviderInvoice,
  type Page,
  type ProviderInvoiceSnapshot,
} from '../src/index.js';
import { pictures } from './fixtures.js';

type Visit = ProviderInvoiceSnapshot['visits'][number];
const visit = (n: number, more: Partial<Visit> = {}): Visit => ({
  date: '3 Jan 2030',
  invoice: `INV-2030-${String(n).padStart(4, '0')}`,
  patient: `Test Patient ${String(n)}`,
  patientNumber: `TST-${String(n).padStart(4, '0')}`,
  memberNumber: 'M-1',
  tests: [
    { name: 'Synthetic test 1', code: 'TST-1', listPrice: '1500.00', price: '1200.00' },
    { name: 'Synthetic test 2', code: 'TST-2', listPrice: '500.00', price: '500.00' },
  ],
  discount: '0.00',
  total: '1700.00',
  ...more,
});
const invoice = (more: Partial<ProviderInvoiceSnapshot> = {}): ProviderInvoiceSnapshot => ({
  for: 'provider',
  lab: {
    name: 'Test Lab A',
    address: 'Test Street 1',
    city: 'Test Town',
    poBox: '1',
    phone: '+254700000000',
    email: 'lab-a@example.test',
    logoFileId: 'logo',
    header: null,
    footer: 'Synthetic invoice footer.',
  },
  number: 'PRV-2030-0001',
  status: 'partially_paid',
  date: '8 Jan 2030',
  due: '7 Feb 2030',
  overdueSince: null,
  from: '3 Jan 2030',
  to: '7 Jan 2030',
  provider: {
    name: 'Test Provider 1',
    kind: 'insurance',
    contact: 'Test User 1',
    email: 'billing@example.test',
    address: 'Test Street 2, Test Town',
  },
  visits: [visit(1), visit(2, { memberNumber: null, discount: '100.00', total: '1600.00' })],
  total: '3300.00',
  paid: '1000.00',
  balance: '2300.00',
  payments: [
    { date: '9 Jan 2030', method: 'cheque', reference: 'TST-77', amount: '1000.00', voided: null },
  ],
  howToPay: {
    mpesa: { kind: 'paybill', number: '000000', account: 'PRV-2030-0001' },
    bank: {
      name: 'Test Bank',
      branch: null,
      accountName: 'Test Lab A',
      accountNumber: '000-1',
    },
  },
  cancelled: null,
  generated: '9 Jan 2030, 11:02',
  ...more,
});
const pagesOf = (more: Partial<ProviderInvoiceSnapshot> = {}): Page[] =>
  layOutProviderInvoice(invoice(more), new Map([['logo', { width: 300, height: 100 }]]));
const linesOf = (page: Page | undefined): string[] =>
  (page?.marks ?? [])
    .flatMap((m) =>
      m.kind === 'text' ? [{ ...m, text: m.pieces.map((p) => p.text).join('') }] : [],
    )
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((m) => m.text);
const textOf = (more: Partial<ProviderInvoiceSnapshot> = {}): string =>
  pagesOf(more).flatMap(linesOf).join('\n');
const many = (n: number) => Array.from({ length: n }, (_, i) => visit(i + 1));

describe('what an invoice to a provider says (W-16)', () => {
  it('names the provider, the days and every visit with its prices', () => {
    const text = textOf();
    for (const said of [
      'PROVIDER INVOICE',
      'PRV-2030-0001',
      'Partially paid',
      '3 Jan 2030 to 7 Jan 2030',
      '7 Feb 2030',
      'Insurance · Test User 1',
      'billing@example.test',
      'Test Street 2, Test Town',
      '3 Jan 2030 · Test Patient 1 · TST-0001 · Member M-1',
      '3 Jan 2030 · Test Patient 2 · TST-0002',
      'INV-2030-0001',
      '1,500.00',
      '1,200.00',
      '- 100.00',
      'Visit total',
      'TOTAL, 2 visits',
      'KES 3,300.00',
      'Cheque',
      'TST-77',
      'KES 2,300.00',
      'M-Pesa Paybill 000000 · Account PRV-2030-0001',
      'Bank: Test Bank, Test Lab A · Account 000-1',
      'Reference: PRV-2030-0001',
      'Synthetic invoice footer.',
    ]) {
      expect(text).toContain(said);
    }
    // D-59.
    expect(text).not.toMatch(/VAT/i);
  });

  it('leaves out what is not there, and says one visit on one day', () => {
    const text = textOf({
      from: '3 Jan 2030',
      to: '3 Jan 2030',
      visits: [visit(1)],
      payments: [],
      provider: { name: 'Test Provider 1', kind: 'clinic', contact: null, email: null, address: null },
    }); // prettier-ignore
    expect(text).toContain('TOTAL, 1 visit');
    expect(text).not.toContain('3 Jan 2030 to');
    expect(text).not.toContain('Discount');
    expect(text).toContain('No payments recorded');
    expect(text).not.toContain('null');
  });

  it('says it is overdue, paid or cancelled, and asks for nothing once it is settled', () => {
    expect(textOf({ status: 'overdue', overdueSince: '8 Feb 2030' }).replaceAll('\n', ' ')).toContain('7 Feb 2030. Overdue since 8 Feb 2030'); // prettier-ignore
    const done = textOf({ status: 'paid', paid: '3300.00', balance: '0.00' });
    expect(done).toContain('PAID');
    expect(done).not.toContain('How to pay');
    const off = textOf({ status: 'cancelled', cancelled: { date: '9 Jan 2030', reason: 'Synthetic' } }); // prettier-ignore
    expect(off).toContain('Cancelled 9 Jan 2030: Synthetic');
    expect(off).toContain('KES 0.00');
    expect(off).not.toContain('How to pay');
  });
});

describe('over more pages', () => {
  it('names the visit again when it goes on, and the provider on every page', () => {
    for (const n of [3, 4, 5, 6, 7, 8, 9, 10, 20, 31]) {
      const pages = pagesOf({ visits: many(n) });
      for (const page of pages.slice(1)) {
        const text = linesOf(page).join('\n');
        expect(text).toContain('Test Provider 1');
        expect(text).toContain('Invoice No. PRV-2030-0001');
        // A test never stands on a page without the visit it belongs to.
        if (text.includes('Synthetic test')) expect(text).toMatch(/· Test Patient \d+ ·/);
      }
      for (const page of pages)
        for (const m of page.marks)
          if (m.kind === 'box') expect(m.y + m.h).toBeLessThanOrEqual(1099);
      const all = pages.flatMap(linesOf);
      for (let i = 1; i <= n; i++)
        expect(all.join('\n')).toContain(`· Test Patient ${String(i)} ·`);
      expect(all.filter((t) => t === 'Visit total')).toHaveLength(n);
      expect(linesOf(pages.at(-1)).join('\n')).toContain('Balance due');
    }
  });

  it('stays small with as many visits as one can hold, and has no name in its title', async () => {
    // VISITS_PER_PROVIDER_INVOICE in the contracts.
    const most = { visits: many(500) };
    const pdf = await drawPdf(pagesOf(most), {
      title: 'Invoice PRV-2030-0001',
      author: 'Test Lab A',
      made: new Date('2030-01-09T08:02:00.000Z'),
      pictures,
    });
    // The worker stores 5 MB at most.
    expect(pdf.length).toBeLessThan(2 * 1024 * 1024);
    expect(pdf.toString('latin1')).not.toContain('Test Patient');
  });

  it('draws the logo it names', () => {
    expect(invoiceFiles(invoice())).toEqual(['logo']);
  });
});
