// Reading and checking a CSV of tests (P1-04d, REQ-CAT-06). Made-up tests only (D-73).
import { describe, expect, it } from 'vitest';
import { IMPORT_COLUMNS, IMPORT_LIMITS, IMPORT_TEMPLATE } from '@labflow/contracts';
import type { catalog } from '@labflow/db';
import { ImportFileError, parseCsv, planImport, readImport } from '../src/catalog-import.js';

const HEAD = IMPORT_COLUMNS.join(',');
const bytes = (text: string) => new TextEncoder().encode(text);
const [CAT_A, CAT_B, SUB] = [1, 2, 3].map(
  (n) => `00000000-0000-4000-8000-00000000000${String(n)}`,
) as [string, string, string];
const CATEGORIES = [
  { id: CAT_A, name: 'Synthetic A', subcategories: [{ id: SUB, name: 'Sub one' }] },
  { id: CAT_B, name: 'Synthetic B', subcategories: [] },
];
const had = (over: Partial<catalog.ImportTarget> = {}): catalog.ImportTarget => ({
  id: '00000000-0000-4000-8000-0000000000aa',
  code: 'TST-1',
  name: 'Synthetic old',
  kind: 'number',
  categoryId: CAT_A,
  subcategoryId: SUB,
  unit: 'units/L',
  specimen: 'Serum',
  turnaroundHours: 24,
  price: '900.00',
  explanation: 'Synthetic words',
  hasRanges: false,
  version: 3,
  ...over,
});
const plan = (lines: string[], update = false, items: catalog.ImportTarget[] = []) =>
  planImport(readImport(bytes([HEAD, ...lines].join('\n'))), update, {
    items,
    categories: CATEGORIES,
    specimens: ['Serum', 'Urine'],
  });
/** "column: message" of the only row. */
const wrong = (line: string, update = false, items: catalog.ImportTarget[] = []) =>
  plan([line], update, items).answer.rows[0]?.problems.map((p) => `${p.column}: ${p.message}`);

describe('parseCsv()', () => {
  it.each([
    [
      'a,b\nc,d',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    [
      'a,b\r\nc,d\r\n',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    ['a\rb', [['a'], ['b']]],
    ['"a,1","say ""hi""",', [['a,1', 'say "hi"', '']]],
    ['"two\r\nlines",b\n', [['two\r\nlines', 'b']]],
    ['"",""\n\nz', [['', ''], [''], ['z']]],
    ['', []],
  ])('%j', (text, rows) => {
    expect(parseCsv(text)).toEqual(rows);
  });

  it.each(['"open', 'a"b,c', '"a"b,c', 'x\n"a" ,b'])('refuses %j', (text) => {
    expect(() => parseCsv(text)).toThrow(ImportFileError);
  });
});

describe('the file as a whole', () => {
  const refusal = (file: Uint8Array): string => {
    try {
      readImport(file);
    } catch (error) {
      if (error instanceof ImportFileError) return error.code;
      throw error;
    }
    return 'read';
  };
  const ROW = 'TST-1,Synthetic,Synthetic A,,,text,,,,';
  it.each([
    ['as it should be', bytes(`${HEAD}\n${ROW}`), 'read'],
    [
      'the mark Excel adds, capitals and empty columns',
      bytes(`\ufeff${HEAD.toUpperCase()},,\n${ROW},,`),
      'read',
    ],
    ['Windows-1252', Uint8Array.from([...bytes(HEAD), 10, 0xe9]), 'not_utf8'],
    ['UTF-16', Uint8Array.from([0xff, 0xfe, 99, 0]), 'not_utf8'],
    ['semicolons', bytes(HEAD.replaceAll(',', ';')), 'columns'],
    ['another order', bytes(`name,code,${IMPORT_COLUMNS.slice(2).join(',')}\n${ROW}`), 'columns'],
    ['nothing in it', bytes(''), 'columns'],
    ['no tests', bytes(`${HEAD}\n,,,,,,,,,\n`), 'empty'],
    ['an open quote', bytes(`${HEAD}\n"${ROW}`), 'quotes'],
    [
      'the most rows',
      bytes([HEAD, ...Array<string>(IMPORT_LIMITS.rows).fill(ROW)].join('\n')),
      'read',
    ],
    [
      'one row more',
      bytes([HEAD, ...Array<string>(IMPORT_LIMITS.rows + 1).fill(ROW)].join('\n')),
      'rows',
    ],
    ['nothing but lines', bytes(`${HEAD}${'\n'.repeat(900_000)}`), 'empty'],
    ['a byte too many', new Uint8Array(IMPORT_LIMITS.bytes + 1).fill(97), 'too_big'],
  ])('%s', (_, file, expected) => {
    expect(refusal(file)).toBe(expected);
  });

  it('numbers the rows as a spreadsheet does, empty ones and long cells too', () => {
    const rows = plan(['A1,"Synthetic",Synthetic A,,,text,,,,"two\nlines"', '', 'A2,,,,,,,,,']);
    expect(rows.answer.rows.map((r) => [r.row, r.code])).toEqual([
      [2, 'A1'],
      [4, 'A2'],
    ]);
  });

  it('never imports the examples of the template', () => {
    const rows = planImport(readImport(bytes(IMPORT_TEMPLATE)), true, {
      items: [],
      categories: [
        {
          id: CAT_A,
          name: 'Your category',
          subcategories: [{ id: SUB, name: 'Your subcategory' }],
        },
      ],
      specimens: [],
    });
    expect(rows.answer.rows.map((r) => r.problems)).toEqual(
      Array(2).fill([
        { column: 'code', message: 'This row is an example from the template. Delete it' },
      ]),
    );
  });
});

describe('a row', () => {
  it.each([
    [',Synthetic,Synthetic A,,,text,,,,', 'code: Code is missing'],
    ['TST-1,,Synthetic A,,,text,,,,', 'name: Name is missing'],
    ['TST-1,Synthetic,,,,text,,,,', 'category: Category is missing'],
    [
      'TST-1,Synthetic,Nowhere,,,text,,,,',
      "category: Category Nowhere doesn't exist. Add it in Categories first",
    ],
    [
      'TST-1,Synthetic,Synthetic B,Sub one,,text,,,,',
      "subcategory: Subcategory Sub one isn't in Synthetic B. Add it in Categories first",
    ],
    ['TST-1,Synthetic,Synthetic A,,KES 5,text,,,,', 'price: Price must be a number, like 1200'],
    ['TST-1,Synthetic,Synthetic A,,"1,200",text,,,,', 'price: Price must be a number, like 1200'],
    [
      'TST-1,Synthetic,Synthetic A,,,package,,,,',
      'result type: Result type must be number, positive or negative, or text',
    ],
    [
      'TST-1,Synthetic,Synthetic A,,,constructor,,,,',
      'result type: Result type must be number, positive or negative, or text',
    ],
    ['TST-1,Synthetic,Synthetic A,,,text,mL,,,', 'unit: Only a number has a unit'],
    [
      'TST-1,Synthetic,Synthetic A,,,text,,,1.5,',
      'turnaround hours: Turnaround must be whole hours, from 1 to 2160',
    ],
    [
      'TST-1,Synthetic,Synthetic A,,,text,,,2161,',
      'turnaround hours: Turnaround must be whole hours, from 1 to 2160',
    ],
    [
      `${'x'.repeat(21)},Synthetic,Synthetic A,,,text,,,,`,
      'code: Code can have 20 characters at most',
    ],
    [
      `TST-1,Synthetic,Synthetic A,,,text,,,,"${'a\n'.repeat(41)}b"`,
      'explanation: Explanation can have 40 lines at most',
    ],
    [
      'TST-1,Synthetic,Synthetic A',
      'code: This row has 3 cells and needs 10. Put quote marks around text that has a comma',
    ],
  ])('%j', (line, expected) => {
    expect(wrong(line)).toEqual([expected]);
  });

  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '"  =1+1"', '\uff1d1', '"\t=1"'])(
    'refuses %j, which a spreadsheet could work out',
    (cell) => {
      const words = "Cells can't start with =, +, - or @";
      expect(wrong(`TST-1,${cell},Synthetic A,,,text,,,,`)).toEqual([`name: ${words}`]);
      expect(wrong(`TST-1,Synthetic,Synthetic A,,,text,,,,${cell}`)).toEqual([
        `explanation: ${words}`,
      ]);
    },
  );

  it.each(['a\u0000b', 'a\u202eb', 'a\u200bb', '"a\nb"', 'a\u2028b'])(
    'refuses hidden characters: %j',
    (cell) => {
      expect(wrong(`TST-1,${cell},Synthetic A,,,text,,,,`)).toEqual([
        'name: This cell has hidden characters. Retype it',
      ]);
    },
  );

  it('says a code that is there twice on each row, in any case', () => {
    const line = 'Synthetic,Synthetic A,,,text,,,,';
    const { answer } = plan([`tst-1,${line}`, `TST-2,${line}`, `TST-1,${line}`]);
    expect(answer.rows.map((r) => r.status)).toEqual(['error', 'new', 'error']);
    expect(answer.rows[2]?.problems[0]?.message).toBe('Code TST-1 is used twice in this file');
    expect(answer).toMatchObject({ added: 1, updated: 0, wrong: 2 });
  });

  it('is read in any case, with the spelling the lab has', () => {
    const { adds } = plan([
      'TST-9,  Synthetic\u00a0test ,synthetic a,SUB ONE,1200.5,Number,units/L,serum,24,"One\r\nTwo"',
      'TST-8,Synthetic,Synthetic B,,,Positive or  negative,,New kind,,',
      'TST-7,Synthetic,Synthetic B,,0,text,,new KIND,,',
    ]);
    expect(adds).toEqual([
      {
        code: 'TST-9',
        name: 'Synthetic test',
        kind: 'number',
        categoryId: CAT_A,
        subcategoryId: SUB,
        price: '1200.50',
        unit: 'units/L',
        specimen: 'Serum',
        turnaroundHours: 24,
        explanation: 'One\nTwo',
      },
      expect.objectContaining({ kind: 'binary', price: null, specimen: 'New kind' }),
      expect.objectContaining({ kind: 'text', price: '0.00', specimen: 'New kind' }),
    ]);
  });
});

describe('a code the lab already has', () => {
  it('is an error until updating is ticked', () => {
    expect(wrong('tst-1,Synthetic,Synthetic A,,,number,,,,', false, [had()])).toEqual([
      'code: Code tst-1 already exists. Tick Update tests, or change it',
    ]);
  });

  it('keeps what an empty cell says nothing about', () => {
    const { answer, adds, updates } = plan(
      ['TST-1,Synthetic new,Synthetic A,,1000,number,,,,'],
      true,
      [had()],
    );
    expect(answer).toMatchObject({ added: 0, updated: 1, wrong: 0, rows: [{ status: 'update' }] });
    expect(adds).toEqual([]);
    const after = { ...had(), name: 'Synthetic new', price: '1000.00' };
    expect(updates.map((u) => ({ ...u, hasRanges: false }))).toEqual([after]);
  });

  it('drops a subcategory of the old category, and the unit of what is no number', () => {
    const { updates } = plan(['TST-1,Synthetic,Synthetic B,,,text,,,,'], true, [had()]);
    expect(updates[0]).toMatchObject({ categoryId: CAT_B, subcategoryId: null, unit: null });
  });

  it('never changes what reference ranges are measured in (REQ-LAB-03)', () => {
    const items = [had({ hasRanges: true })];
    expect(wrong('TST-1,Synthetic,Synthetic A,,,number,g/L,,,', true, items)).toEqual([
      'unit: This test has reference ranges. Change its unit in the editor',
    ]);
    expect(wrong('TST-1,Synthetic,Synthetic A,,,text,,,,', true, items)).toEqual([
      'result type: This test has reference ranges. Change its type in the editor',
    ]);
    expect(wrong('TST-1,Synthetic,Synthetic A,,5,number,units/L,,,', true, items)).toEqual([]);
  });

  it('never changes a package', () => {
    expect(
      wrong('TST-1,Synthetic,Synthetic A,,5,text,,,,', true, [had({ kind: 'package' })]),
    ).toEqual(['code: Code TST-1 is a package. Change it in the editor']);
  });
});
