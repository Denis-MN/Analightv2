// Reports as pages and as PDFs (P1-11a). REQ-REP-02 to 06, REQ-LAB-09, REQ-LAB-10,
// REQ-ORD-07, D-105, D-119. A made-up lab only (D-45, D-73).
import { describe, expect, it } from 'vitest';
import { boxPath, drawPdf, layOutReport, printable, type Page, type Report } from '../src/index.js';
import { Type } from '../src/type.js';
import { noise, number, pictures, report, words } from './fixtures.js';

const pdf = (pages: Page[], extra?: ReadonlyMap<string, Uint8Array>) =>
  drawPdf(pages, {
    title: 'Laboratory report RPT-2030-0001',
    author: 'Test Lab A',
    made: new Date('2030-01-08T06:00:00.000Z'),
    pictures: extra ?? pictures,
  });
/** The lines of a page, top to bottom, then left to right. */
const linesOf = (page: Page | undefined): string[] =>
  (page?.marks ?? [])
    .flatMap((m) =>
      m.kind === 'text' ? [{ ...m, text: m.pieces.map((p) => p.text).join('') }] : [],
    )
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((m) => m.text);
const textOf = (r: Report): string => layOutReport(r).flatMap(linesOf).join('\n');
const picturesOf = (r: Report): string[] =>
  layOutReport(r).flatMap((p) => p.marks.flatMap((m) => (m.kind === 'picture' ? [m.key] : [])));
const many = (n: number) => Array.from({ length: n }, (_, i) => number(i + 1, i % 5 === 0 ? { note: 'Synthetic note.' } : {})); // prettier-ignore

describe('what a report says (W-12)', () => {
  it('is laid out as agreed', () => {
    const pages = layOutReport(report());
    const golden = pages.map((p) =>
      p.marks.flatMap((m) => {
        const at = `${String(Math.round(m.x))},${String(Math.round(m.y))}`;
        if (m.kind === 'text') return [`${at} ${String(m.size)} ${m.pieces.map((x) => x.text).join('')}`]; // prettier-ignore
        return m.kind === 'picture' ? [`${at} [${m.key}]`] : [];
      }),
    );
    expect(golden).toMatchSnapshot();
  });

  it('leaves out the facility when there is none, and says Self as given', () => {
    const text = textOf(report({ facility: null, referredBy: 'Self' }));
    expect(text).not.toContain('Facility');
    expect(text).toContain('Self');
  });

  it('names the waiting tests of an interim report, and drops the box on the final one', () => {
    const text = textOf(report({ waiting: ['Synthetic wait'] }));
    expect(text).toContain('INTERIM REPORT. MORE RESULTS TO FOLLOW.');
    expect(text.replaceAll('\n', ' ')).toContain('1 of 5 tests is not approved yet: Synthetic wait. The final report replaces this one when it is.'); // prettier-ignore
    expect(textOf(report())).not.toContain('INTERIM');
  });

  it('says what an amended report replaces, what changed, why, and what it was', () => {
    const base = report();
    const text = textOf({
      ...base,
      official: { number: 'RPT-2030-0001', version: 2, issued: '9 Jan 2030, 09:00', checkUrl: 'https://app.example.test/r/B' }, // prettier-ignore
      sections: [{ title: 'Synthetic A', tests: [number(1, { was: '5.5', value: '6.5' }), words('negative', { kind: 'binary', was: 'positive' })] }], // prettier-ignore
      amended: {
        issued: '9 Jan 2030, 09:00',
        replaces: { version: 1, issued: '8 Jan 2030' },
        changes: [
          { test: 'Synthetic number 1', reason: 'First reason' },
          { test: 'Synthetic text', reason: 'Second reason.' },
        ],
        approvedBy: ['Dr. Test User 2'],
      },
    });
    expect(text).toContain('AMENDED REPORT · VERSION 2');
    expect(text).toContain('Report No. RPT-2030-0001 · v2');
    expect(text.replaceAll('\n', ' ')).toContain('Replaces version 1 issued 8 Jan 2030. Changed: Synthetic number 1. Reason: First reason. Changed: Synthetic text. Reason: Second reason. Approved by Dr. Test User 2.'); // prettier-ignore
    expect(text).toContain('was 5.5 g/L');
    expect(text).toContain('was Positive');
  });

  it('joins the lines of a reason, and is not slowed down by endless tabs', () => {
    const amended = (reason: string) =>
      report({
        amended: { issued: '9 Jan 2030, 09:00', replaces: { version: 1, issued: '8 Jan 2030' }, changes: [{ test: 'Synthetic text', reason }], approvedBy: ['Dr. Test User 2'] }, // prettier-ignore
      });
    expect(textOf(amended('First line \n\n  second line'))).toContain('Reason: First line second line.'); // prettier-ignore
    const start = performance.now();
    layOutReport(amended(`a${'\t'.repeat(100_000)}b`));
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('says so when a Technician released it under the designated Doctor (REQ-LAB-09)', () => {
    const [doctor] = report().approvedBy;
    if (!doctor) throw new Error('no doctor');
    const text = textOf(report({ approvedBy: [{ ...doctor, step: 'released' }] })).replaceAll('\n', ' '); // prettier-ignore
    expect(text).toContain('Designated Doctor: Dr. Test User 2');
    expect(text).toContain('Released by Technician');
    expect(text).toContain('The designated Doctor remains responsible for this report.');
    expect(text).not.toContain('Approved by');
  });

  it('names every approver with their tests, and draws only the signatures it is given (REQ-REP-03)', () => {
    const [doctor] = report().approvedBy;
    if (!doctor) throw new Error('no doctor');
    const r = report({
      approvedBy: [
        { ...doctor, tests: ['Synthetic number 1'] },
        { ...doctor, name: 'Dr. Test User 3', signature: null, tests: ['Synthetic number 2'], checkedBy: { name: 'Test User 4', role: 'Lab Manager' } }, // prettier-ignore
      ],
    });
    const text = textOf(r);
    expect(text).toContain('For: Synthetic number 1');
    expect(text).toContain('Approved by: Dr. Test User 3');
    expect(text).toContain('Checked by Test User 4, Lab Manager');
    expect(picturesOf(r).filter((k) => k !== 'logo')).toEqual(['signature-1']);
  });

  it('a preview has no number, no signatures, no QR, and says so on every page', () => {
    const pages = layOutReport(report({ official: null, sections: [{ title: 'A', tests: many(40) }] })); // prettier-ignore
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(linesOf(page)).toContain('PREVIEW, NOT A REPORT');
    const text = pages.flatMap(linesOf).join('\n');
    expect(text).not.toMatch(/Report No|Approved by|genuine/);
  });
});

describe('pages (W-12)', () => {
  it('carries the patient, the number and the page on every later page', () => {
    const pages = layOutReport(report({ sections: [{ title: 'Synthetic A', tests: many(60) }] }));
    pages.forEach((page, i) => {
      const lines = linesOf(page);
      const place = `Page ${String(i + 1)} of ${String(pages.length)}`;
      expect(lines.some((l) => l === place)).toBe(true);
      expect(lines.includes('Continued on next page')).toBe(i < pages.length - 1);
      if (i > 0) {
        expect(lines).toContain('Test Patient 1');
        expect(lines).toContain('Patient ID TST-0001');
        expect(lines).toContain(`Report No. RPT-2030-0001 · ${place}`);
      }
      // The box says again what it is.
      if (lines.some((l) => l.startsWith('Synthetic number'))) {
        expect(lines).toContain('SYNTHETIC A: QUANTITATIVE');
        expect(lines).toContain('REF. RANGE');
      }
    });
    const names = pages.flatMap(linesOf).filter((l) => l.startsWith('Synthetic number'));
    expect(names).toEqual(many(60).map((t) => t.name));
  });

  it('moves a box that fits on one page whole', () => {
    const sections = ['First', 'Second'].map((title) => ({ title, tests: many(12) }));
    const pages = layOutReport(report({ sections }));
    for (const title of ['FIRST', 'SECOND']) {
      const on = pages.filter((p) => linesOf(p).includes(`${title}: QUANTITATIVE`));
      expect(on).toHaveLength(1);
    }
  });

  it.each([
    ['the longest result', words('Synthetic words here. '.repeat(181).trim())],
    ['a result of many lines', words(Array.from({ length: 200 }, () => 'x').join('\n'))],
    ['one word without an end', words('W'.repeat(4000))],
    ['everything at its longest', number(1, { name: 'N'.repeat(120), value: '-123456789012.123456', unit: 'U'.repeat(30), range: '-123456789012.123456 to 123456789012.123456', explanation: 'e '.repeat(1000), note: 'n\n'.repeat(400), specimen: 'S'.repeat(60), was: '-123456789012.123456' })], // prettier-ignore
  ])('keeps %s inside the page', (_, test) => {
    const long = 'L'.repeat(200);
    const base = report();
    const pages = layOutReport(
      report({
        sections: [{ title: 'T'.repeat(60), tests: [number(9), test, number(10)] }],
        patient: { ...base.patient, name: long },
        referredBy: long,
        waiting: Array.from({ length: 30 }, () => 'w'.repeat(120)),
      }),
    );
    for (const { marks } of pages) {
      for (const m of marks) {
        const [w, h] =
          m.kind === 'text' ? [m.pieces.reduce((a, p) => a + p.width, 0), 4]
          : m.kind === 'shape' || m.kind === 'line' ? [0, 0]
          : [m.w, m.h]; // prettier-ignore
        expect(m.x).toBeGreaterThanOrEqual(0);
        expect(m.x + w).toBeLessThanOrEqual(794.5);
        expect(m.y + h).toBeLessThanOrEqual(1123 - 23);
      }
    }
    const [first, last] = ['Synthetic number 9', 'Synthetic number 10'];
    const text = pages.flatMap(linesOf);
    expect(text.indexOf(first)).toBeGreaterThan(-1);
    expect(text.indexOf(last)).toBeGreaterThan(text.indexOf(first));
  });

  it('never draws one box over another', () => {
    const pages = layOutReport(report({ sections: [{ title: 'A', tests: [...many(25), words('w '.repeat(1500))] }, { title: 'B', tests: many(3) }] })); // prettier-ignore
    for (const page of pages) {
      const frames = page.marks.flatMap((m) =>
        m.kind === 'box' && m.fill === '#FFFFFF' && m.w > 600 ? [m] : [],
      );
      frames.sort((a, b) => a.y - b.y);
      frames.forEach((f, i) => {
        const before = frames[i - 1];
        if (before) expect(f.y).toBeGreaterThanOrEqual(before.y + before.h);
      });
      // The footer has its own place.
      for (const f of frames) expect(f.y + f.h).toBeLessThanOrEqual(1123 - 58);
    }
  });
});

describe('letters', () => {
  it.each([
    '≥ 4',
    '≤5',
    '×10⁹/L',
    '10⁻³ and 10¹²',
    '⁰¹²³⁴⁵⁶⁷⁸⁹ ₀₁₂₃₄₅₆₇₈₉',
    'mL/min/1.73 m²',
    'H₂O → CO₂',
    'µmol, β, é, ŵ, ẽ',
  ])('%s prints as it was written, in every weight', (text) => {
    expect(printable(text)).toBe(text);
    const type = new Type();
    for (const weight of ['regular', 'medium', 'semibold', 'bold', 'italic'] as const) {
      expect(type.pieces(text, weight, 10).map((p) => p.text).join('')).toBe(text); // prettier-ignore
    }
    expect(textOf(report({ referredBy: text }))).toContain(text);
  });

  it('marks a letter no font has, and never leaves it out', () => {
    expect(textOf(report({ referredBy: 'a中b' }))).toContain('a\uFFFDb');
  });

  it('draws round corners only where asked', () => {
    const box = { kind: 'box', x: 0, y: 0, w: 10, h: 10 } as const;
    expect(boxPath(box)).not.toContain('a');
    expect(boxPath({ ...box, round: [2, 0] }).match(/a2 2/g)).toHaveLength(2);
  });
});

describe('the PDF (REQ-REP-04, REQ-REP-05)', () => {
  it('is the same file for the same report', async () => {
    const [a, b] = [await pdf(layOutReport(report())), await pdf(layOutReport(report()))];
    expect(a.equals(b)).toBe(true);
    expect(a.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('has the lab and the number in its details, never the patient', async () => {
    const file = (await pdf(layOutReport(report()))).toString('latin1');
    expect(file).toContain('Laboratory report RPT-2030-0001');
    expect(file).not.toContain('Test Patient');
    expect(file).not.toMatch(/\/(JavaScript|JS|OpenAction|EmbeddedFile|URI|Launch)\b/);
  });

  it.each([
    [1, 0],
    [5, 78],
    [20, 390],
  ])('is under 300 KB with %i page(s), a busy logo and a signature', async (least, tests) => {
    const r = report(
      tests === 0 ? {} : { sections: [{ title: 'Synthetic A', tests: many(tests) }] },
    );
    const pages = layOutReport(r);
    expect(pages.length).toBeGreaterThanOrEqual(least);
    const file = await pdf(pages, new Map([...pictures, ['logo', noise(300, 100)]]));
    expect(file.length).toBeLessThan(300 * 1024);
  });

  it('is not made without a picture it needs', async () => {
    await expect(pdf(layOutReport(report()), new Map())).rejects.toThrow('missing');
  });
});
