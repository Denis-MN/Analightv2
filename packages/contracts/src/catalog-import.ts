// Many tests at once from a CSV file (P1-04d). REQ-CAT-06, D-110. Screen: W-17.
//
// Checked first, then imported. Both send the file, because it is never kept.
// Ranges and packages are not in the file: they are added in the editor.
import { z } from 'zod';
import { base64File } from './files.js';
import { defineRoute } from './routes.js';
import { line } from './text.js';

/** The first row of the file, in this order. */
export const IMPORT_COLUMNS = [
  'code',
  'name',
  'category',
  'subcategory',
  'price',
  'result type',
  'unit',
  'default specimen',
  'turnaround hours',
  'explanation',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
export const IMPORT_LIMITS = { bytes: 1024 * 1024, rows: 2000, fileName: 120 } as const;
/** A code that starts like this is one of the template's examples, never a test. */
export const EXAMPLE_CODE = 'EXAMPLE-';

export const IMPORT_TEMPLATE = [
  IMPORT_COLUMNS.join(','),
  `${EXAMPLE_CODE}1,Example of a number. Delete this row,Your category,,1200,number,units/L,Serum,24,`,
  `${EXAMPLE_CODE}2,Example of a finding. Delete this row,Your category,Your subcategory,850.50,positive or negative,,Urine,,"Printed on the report, if you fill it in"`,
  '',
].join('\r\n');

const upload = {
  /** The bytes of the file as they are, in base64, so the server sees how it was saved. */
  file: base64File(IMPORT_LIMITS.bytes),
  /** Off: a code that exists is an error. On: that test is changed. */
  update: z.boolean(),
};
const count = z.number().int().min(0).max(IMPORT_LIMITS.rows);
const BODY_BYTES = Math.ceil(IMPORT_LIMITS.bytes / 3) * 4 + 8192;
const IMPORT = '/labs/:labId/catalog/import';
const access = { kind: 'lab', permission: 'catalog.edit' } as const;

export const checkCatalogImport = defineRoute({
  id: 'checkCatalogImport',
  method: 'POST',
  path: `${IMPORT}/check`,
  summary:
    'Reads a CSV file of tests and says what each row would do. Nothing is saved, and the file is not kept.',
  access,
  maxBodyBytes: BODY_BYTES,
  body: z.strictObject(upload),
  response: z.strictObject({
    added: count,
    updated: count,
    wrong: count,
    rows: z
      .array(
        z.strictObject({
          /** As a spreadsheet numbers it. The first test is on row 2. */
          row: z.number().int().min(2),
          /** As typed, cut short when long. */
          code: z.string(),
          name: z.string(),
          category: z.string(),
          price: z.string(),
          status: z.enum(['new', 'update', 'error']),
          problems: z.array(
            z.strictObject({ column: z.enum(IMPORT_COLUMNS), message: z.string() }),
          ),
        }),
      )
      .max(IMPORT_LIMITS.rows),
  }),
});

export const importCatalog = defineRoute({
  id: 'importCatalog',
  method: 'POST',
  path: IMPORT,
  summary:
    'Checks the file again and saves every row, or none (REQ-CAT-06). added and updated are what the check said: when they no longer hold, nothing is saved.',
  access,
  stepUp: true,
  maxBodyBytes: BODY_BYTES,
  body: z.strictObject({
    ...upload,
    /** For the audit log. */
    fileName: line(IMPORT_LIMITS.fileName),
    added: count,
    updated: count,
  }),
  response: z.strictObject({
    added: count,
    updated: count,
    /** The tests that were added or changed. */
    ids: z.array(z.uuid()),
  }),
});

export const CATALOG_IMPORT_ROUTES = [checkCatalogImport, importCatalog] as const;
