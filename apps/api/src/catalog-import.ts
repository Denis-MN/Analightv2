// Reads and checks a CSV file of tests (P1-04d, REQ-CAT-06, W-17). No database
// here: what the lab has now goes in, and what each row would do comes out.
//
// The file is untrusted. It is only ever text: no cell is worked out, and one that
// a spreadsheet could take for a formula is refused.
import {
  createCatalogItem,
  EXAMPLE_CODE,
  IMPORT_COLUMNS,
  IMPORT_LIMITS,
  type BodyOf,
  type checkCatalogImport,
  type ImportColumn,
  type ResponseOf,
} from '@labflow/contracts';
import type { catalog } from '@labflow/db';

/** Something is wrong with the file as a whole. The message is for the person. */
export class ImportFileError extends Error {
  override readonly name = 'ImportFileError';
  constructor(
    readonly code: 'too_big' | 'not_utf8' | 'quotes' | 'columns' | 'empty' | 'rows',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Rows of cells, as RFC 4180 has them: commas, and quotes around a cell that
 * holds a comma, a quote or a new line.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  const badQuotes = () =>
    new ImportFileError(
      'quotes',
      `Row ${String(rows.length + 1)} has a quote mark in the wrong place. Save the file as CSV again from your spreadsheet.`,
    );
  while (at < text.length) {
    let cell = '';
    if (text[at] === '"') {
      for (at += 1; ; at += 2) {
        const end = text.indexOf('"', at);
        if (end < 0) throw badQuotes();
        cell += text.slice(at, end);
        at = end;
        if (text[at + 1] !== '"') break;
        cell += '"';
      }
      at += 1;
      if (at < text.length && !',\r\n'.includes(text[at] ?? '')) throw badQuotes();
    } else {
      const from = at;
      while (at < text.length && !',\r\n'.includes(text[at] ?? '')) at += 1;
      cell = text.slice(from, at);
      if (cell.includes('"')) throw badQuotes();
    }
    row.push(cell);
    if (text[at] === ',') {
      at += 1;
      // A comma at the very end: one more, empty cell.
      if (at < text.length) continue;
      row.push('');
    } else if (text[at] === '\r' && text[at + 1] === '\n') at += 2;
    else at += 1;
    rows.push(row);
    row = [];
    // The first row names the columns. Empty rows at the end are common, so some room.
    if (rows.length > IMPORT_LIMITS.rows * 2 + 1) break;
  }
  return rows;
}

const clean = (cell: string): string => cell.replace(/\u00a0/g, ' ').trim();

/** The rows with something in them, each with its number in the spreadsheet. */
export function readImport(bytes: Uint8Array): { row: number; cells: string[] }[] {
  if (bytes.length > IMPORT_LIMITS.bytes) {
    throw new ImportFileError('too_big', 'The file is over 1 MB. Split it into smaller files.');
  }
  let text: string;
  try {
    // Leaves out the mark Excel puts at the start.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ImportFileError(
      'not_utf8',
      'The file is not saved as UTF-8. In your spreadsheet, choose "CSV UTF-8" and save it again.',
    );
  }
  const width = IMPORT_COLUMNS.length;
  const rows = parseCsv(text).map((cells, i) => {
    const cleaned = cells.map(clean);
    // Spreadsheets add empty cells at the end when a column was once used.
    while (cleaned.length > width && cleaned.at(-1) === '') cleaned.pop();
    return { row: i + 1, cells: cleaned };
  });
  const names = rows[0]?.cells.map((c) => c.toLowerCase().replace(/\s+/g, ' ')) ?? [];
  if (names.join('|') !== IMPORT_COLUMNS.join('|')) {
    throw new ImportFileError(
      'columns',
      `The first row must name the columns of the template, in the same order: ${IMPORT_COLUMNS.join(', ')}.`,
    );
  }
  const filled = rows.slice(1).filter((r) => r.cells.some((c) => c !== ''));
  if (filled.length === 0) throw new ImportFileError('empty', 'The file has no tests in it.');
  if (filled.length > IMPORT_LIMITS.rows || rows.length > IMPORT_LIMITS.rows * 2 + 1) {
    throw new ImportFileError(
      'rows',
      'The file has more than 2,000 rows. Split it into smaller files.',
    );
  }
  return filled;
}

type Checked = ResponseOf<typeof checkCatalogImport>;
type Problem = Checked['rows'][number]['problems'][number];
export type ImportItem = Omit<BodyOf<typeof createCatalogItem>, 'ranges' | 'tests'>;
export interface ImportPlan {
  readonly answer: Checked;
  readonly adds: readonly ImportItem[];
  readonly updates: readonly (ImportItem & Pick<catalog.ImportTarget, 'id' | 'version'>)[];
}

const KINDS: ReadonlyMap<string, ImportItem['kind']> = new Map([
  ['number', 'number'],
  ['positive or negative', 'binary'],
  ['text', 'text'],
]);
/** The editor's own rules, without what a file can't hold. */
const ROW = createCatalogItem.body.omit({ ranges: true, tests: true });
const MOST: Readonly<Record<ImportColumn, number>> = {
  code: 20,
  name: 120,
  // Longer than any category can be.
  category: 60,
  subcategory: 60,
  price: 20,
  'result type': 30,
  unit: 30,
  'default specimen': 60,
  'turnaround hours': 10,
  explanation: 2000,
};
const MOST_HOURS = 2160;
const SHOWN = 80;
const short = (s: string): string => {
  const letters = Array.from(s);
  return letters.length > SHOWN ? `${letters.slice(0, SHOWN).join('')}…` : s;
};
const label = (column: string): string => column.charAt(0).toUpperCase() + column.slice(1);
const key = (s: string): string => s.toLowerCase();
const codeKey = (s: string): string => s.toUpperCase();

/** What is wrong with the characters in a cell, whatever the column. */
function badCell(column: ImportColumn, text: string): string | null {
  // NFKC: also the wide forms some spreadsheets take for the same signs.
  if (/^[=+\-@]/.test(text.normalize('NFKC'))) return "Cells can't start with =, +, - or @";
  const seen = column === 'explanation' ? text.replace(/\r\n|\r|\n/g, ' ') : text;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(seen)) {
    return 'This cell has hidden characters. Retype it';
  }
  if (text.length > MOST[column]) {
    return `${label(column)} can have ${String(MOST[column])} characters at most`;
  }
  return null;
}

/** What every row would do. Nothing may be saved while one of them is wrong. */
export function planImport(
  rows: ReturnType<typeof readImport>,
  update: boolean,
  now: {
    readonly items: readonly catalog.ImportTarget[];
    readonly categories: readonly catalog.Category[];
    /** The usual specimens and the lab's own, as they are spelt. */
    readonly specimens: readonly string[];
  },
): ImportPlan {
  const items = new Map(now.items.map((i) => [codeKey(i.code), i]));
  const categories = new Map(now.categories.map((c) => [key(c.name), c]));
  const specimens = new Map(now.specimens.map((s) => [key(s), s]));
  const times = new Map<string, number>();
  for (const { cells } of rows) {
    const code = codeKey(cells[0] ?? '');
    times.set(code, (times.get(code) ?? 0) + 1);
  }
  const adds: ImportItem[] = [];
  const updates: ImportPlan['updates'][number][] = [];

  const answers = rows.map(({ row, cells }): Checked['rows'][number] => {
    const problems: Problem[] = [];
    const wrong = (column: ImportColumn, message: string): void => {
      // One for each cell: the first is what to fix first.
      if (!problems.some((p) => p.column === column)) problems.push({ column, message });
    };
    const cell = (column: ImportColumn): string => cells[IMPORT_COLUMNS.indexOf(column)] ?? '';
    const answer = (status: 'new' | 'update' | 'error') => ({
      row,
      code: short(cell('code')),
      name: short(cell('name')),
      category: short(cell('category')),
      price: short(cell('price')),
      status,
      problems,
    });
    if (cells.length !== IMPORT_COLUMNS.length) {
      wrong(
        'code',
        `This row has ${String(cells.length)} cells and needs ${String(IMPORT_COLUMNS.length)}. Put quote marks around text that has a comma`,
      );
      return answer('error');
    }
    for (const column of IMPORT_COLUMNS) {
      const bad = badCell(column, cell(column));
      if (bad !== null) wrong(column, bad);
    }

    const code = cell('code');
    const before = items.get(codeKey(code));
    if (code === '') wrong('code', 'Code is missing');
    else if (codeKey(code).startsWith(EXAMPLE_CODE)) {
      wrong('code', 'This row is an example from the template. Delete it');
    } else if ((times.get(codeKey(code)) ?? 0) > 1) {
      wrong('code', `Code ${short(code)} is used twice in this file`);
    } else if (before && !update) {
      wrong('code', `Code ${short(code)} already exists. Tick Update tests, or change it`);
    } else if (before?.kind === 'package') {
      wrong('code', `Code ${short(code)} is a package. Change it in the editor`);
    }
    if (cell('name') === '') wrong('name', 'Name is missing');

    const category = categories.get(key(cell('category')));
    if (cell('category') === '') wrong('category', 'Category is missing');
    else if (!category) {
      wrong(
        'category',
        `Category ${short(cell('category'))} doesn't exist. Add it in Categories first`,
      );
    }
    const subcategory = category?.subcategories.find(
      (s) => key(s.name) === key(cell('subcategory')),
    );
    if (cell('subcategory') !== '' && category && !subcategory) {
      wrong(
        'subcategory',
        `Subcategory ${short(cell('subcategory'))} isn't in ${category.name}. Add it in Categories first`,
      );
    }

    const price = cell('price');
    if (price !== '' && !/^\d{1,10}(\.\d{1,2})?$/.test(price)) {
      wrong('price', 'Price must be a number, like 1200');
    }
    const kind = KINDS.get(key(cell('result type')).replace(/\s+/g, ' '));
    const unit = cell('unit');
    if (!kind) {
      wrong('result type', 'Result type must be number, positive or negative, or text');
    } else if (kind !== 'number' && unit !== '') wrong('unit', 'Only a number has a unit');
    // The ranges would stay and mean something else, and flag results wrongly.
    if (before?.hasRanges === true) {
      if (kind && kind !== before.kind) {
        wrong('result type', 'This test has reference ranges. Change its type in the editor');
      } else if (unit !== '' && unit !== before.unit) {
        wrong('unit', 'This test has reference ranges. Change its unit in the editor');
      }
    }
    const hours = cell('turnaround hours');
    if (hours !== '' && !(/^\d{1,4}$/.test(hours) && +hours >= 1 && +hours <= MOST_HOURS)) {
      wrong('turnaround hours', `Turnaround must be whole hours, from 1 to ${String(MOST_HOURS)}`);
    }
    const explanation = cell('explanation');
    if (explanation.split(/\r\n|\r|\n/).length > 40) {
      wrong('explanation', 'Explanation can have 40 lines at most');
    }
    if (problems.length > 0 || !kind || !category) return answer('error');

    let specimen: string | null = null;
    if (cell('default specimen') !== '') {
      const typed = key(cell('default specimen'));
      specimen = specimens.get(typed) ?? cell('default specimen');
      specimens.set(typed, specimen);
    }
    // An empty cell leaves what a test has: a file of new prices loses nothing.
    const sameCategory = before?.categoryId === category.id;
    const kept = <T>(typed: T | null, was: T | null | undefined): T | null => typed ?? was ?? null;
    const parsed = ROW.safeParse({
      code,
      name: cell('name'),
      kind,
      categoryId: category.id,
      subcategoryId: kept(subcategory?.id ?? null, sameCategory ? before.subcategoryId : null),
      unit: kind === 'number' ? kept(unit || null, before?.unit) : null,
      specimen: kept(specimen, before?.specimen),
      explanation: kept(explanation || null, before?.explanation),
      turnaroundHours: kept(hours === '' ? null : Number(hours), before?.turnaroundHours),
      price: kept(price || null, before?.price),
    });
    // The rules above say everything the editor's do. This is in case they part.
    if (!parsed.success) {
      wrong('code', 'Something in this row is not allowed. Add this test in the editor');
      return answer('error');
    }
    const item = parsed.data;
    if (before) updates.push({ ...item, id: before.id, version: before.version });
    else adds.push(item);
    return answer(before ? 'update' : 'new');
  });
  return {
    answer: {
      added: adds.length,
      updated: updates.length,
      wrong: answers.filter((r) => r.status === 'error').length,
      rows: answers,
    },
    adds,
    updates,
  };
}
