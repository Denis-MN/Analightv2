// One test over time as pages and as a PDF (P1-14c). REQ-LAB-14, security/65. Made-up only
// (D-45, D-73).
import type { TrendPoint } from '@labflow/contracts';
import { describe, expect, it } from 'vitest';
import { A4, drawPdf, layOutTrend, type Page, type TrendSheet } from '../src/index.js';
import { pictures } from './fixtures.js';

const point = (i: number, more: Partial<TrendPoint> = {}): TrendPoint => ({
  visitId: '00000000-0000-4000-8000-000000000001',
  visitNumber: `VIS-2030-${String(i + 1).padStart(4, '0')}`,
  collected: { date: new Date(Date.UTC(2030, 0, 1 + i * 20)).toISOString().slice(0, 10), time: '08:00' }, // prettier-ignore
  kind: 'number',
  value: String(5 + (i % 3)),
  unit: 'g/L',
  flag: 'normal',
  range: { sex: null, fromMonths: 0, toMonths: null, low: '4', high: '11', veryLow: null, veryHigh: null }, // prettier-ignore
  changed: [],
  ...more,
});
const sheet = (more: Partial<TrendSheet> = {}): TrendSheet => ({
  lab: {
    name: 'Test Lab A',
    address: 'Test Street 1',
    city: 'Test Town',
    poBox: '1',
    phone: '+254700000000',
    email: 'lab-a@example.test',
    logoFileId: null,
    header: null,
    footer: null,
  },
  patientNumber: 'TST-0001',
  test: { name: 'Synthetic test 1', code: 'TST-1', unit: 'g/L' },
  points: [
    point(0),
    point(1, { value: '12', flag: 'high' }),
    point(2, { changed: ['unit', 'range'], unit: 'mg/dL', value: '90', range: null, flag: null }),
  ],
  more: false,
  exported: { date: '2030-03-09', time: '08:00' },
  exportedBy: 'Test User 1',
  ...more,
});
const wordsOf = (page?: Page): string[] =>
  (page?.marks ?? []).flatMap((m) => (m.kind === 'text' ? [m.pieces.map((p) => p.text).join('')] : [])); // prettier-ignore
const lowest = (page: Page): number =>
  Math.max(...page.marks.flatMap((m) => (m.kind === 'text' ? [m.y] : [])));

describe('a trend on paper', () => {
  it('says whose, what, when and who took it, in the order of the design', () => {
    const [page, ...more] = layOutTrend(sheet(), new Map());
    expect(more).toEqual([]);
    const words = wordsOf(page);
    expect(words.filter((w) => w === 'CONFIDENTIAL')).toHaveLength(2);
    for (const said of [
      'TST-0001',
      'Synthetic test 1',
      '1 Jan 2030 to 10 Feb 2030',
      'Reference 4 to 11',
      '12 H',
      'Unit and range changed 10 Feb 2030',
      '90 mg/dL',
      'Exported by Test User 1, 9 Mar 2030, 08:00. Logged.',
      'Page 1 of 1',
    ]) {
      expect(words).toContain(said);
    }
  });

  it('marks every page, and keeps 500 results above the foot', () => {
    const points = Array.from({ length: 500 }, (_, i) => point(i));
    const pages = layOutTrend(sheet({ points, more: true }), new Map());
    expect(pages.length).toBeGreaterThan(10);
    const visits = new Set<string>();
    for (const [i, page] of pages.entries()) {
      const words = wordsOf(page);
      expect(words.filter((w) => w === 'CONFIDENTIAL')).toHaveLength(2);
      expect(words.join(' ')).toContain('TST-0001');
      expect(words).toContain(`Page ${String(i + 1)} of ${String(pages.length)}`);
      expect(lowest(page)).toBeLessThan(A4.height);
      for (const w of words) if (w.startsWith('VIS-')) visits.add(w);
    }
    expect(visits.size).toBe(500);
    expect(pages.flatMap(wordsOf)).toContain('Only the newest 500 results are here.');
  });

  it('has no chart for words, and carries a long one over the page', () => {
    const value = Array.from({ length: 90 }, (_, i) => `Synthetic line ${String(i + 1)}`).join(
      '\n',
    );
    const text = point(0, { kind: 'text', value, unit: null, range: null, flag: null });
    const pages = layOutTrend(sheet({ points: [text] }), new Map());
    const words = pages.flatMap(wordsOf);
    expect(words).toContain('Synthetic line 90');
    expect(words.some((w) => w.startsWith('In range'))).toBe(false);
    for (const page of pages) expect(lowest(page)).toBeLessThan(A4.height);
  });

  it('becomes a small PDF, the same each time, whose title names nobody', async () => {
    const logo = [...pictures.keys()][0] ?? '';
    const lab = { ...sheet().lab, logoFileId: logo };
    const sizes = new Map([[logo, { width: 400, height: 120 }]]);
    const make = () =>
      drawPdf(layOutTrend(sheet({ lab }), sizes), { title: 'Test trend TST-1', author: 'Test Lab A', made: new Date(0), pictures }); // prettier-ignore
    const pdf = await make();
    expect(pdf.length).toBeLessThan(300_000);
    expect(pdf.equals(await make())).toBe(true);
  });
});
