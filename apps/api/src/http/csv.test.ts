import { describe, expect, it } from 'vitest';
import { cell, csvOf } from './csv.js';

describe('CSV (security/70)', () => {
  it('never lets a spreadsheet run a cell', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r', '\n']) {
      expect(cell(`${start}1+1`)).toBe(`"'${start}1+1"`);
    }
    expect(cell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(cell('a=1')).toBe('"a=1"');
  });

  it('quotes every field', () => {
    expect(csvOf(['A', 'B'], [['x, "y"\nz', null], ['é', 3]])).toBe(
      '\uFEFF"A","B"\r\n"x, ""y""\nz",""\r\n"é","3"\r\n',
    ); // prettier-ignore
  });
});
