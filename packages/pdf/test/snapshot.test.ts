// From a stored snapshot to a report (P1-11b). REQ-REP-02 to 04, REQ-LAB-09, REQ-LAB-10,
// REQ-PAT-02, D-119. A made-up lab only (D-45, D-73).
import { describe, expect, it } from 'vitest';
import {
  drawPdf,
  filesOf,
  layOutReport,
  pictureSize,
  reportFrom,
  type Issue,
  type Snapshot,
} from '../src/index.js';
import { pictures } from './fixtures.js';

type Test = Snapshot['tests'][number];
const test = (n: number, more: Partial<Test> = {}): Test => ({
  name: `Synthetic number ${String(n)}`,
  category: 'Synthetic',
  specimen: 'Serum',
  kind: 'number',
  value: '5',
  unit: 'g/L',
  range: { low: '4.0', high: '11.5' },
  flag: 'normal',
  explanation: null,
  note: null,
  reason: null,
  before: null,
  enteredBy: { id: 'one', name: 'Test User 1', title: 'Synthetic title' },
  approvedBy: {
    step: 'approved',
    name: 'Test User 2',
    title: 'Synthetic title',
    registrationNumber: 'TST-0001',
    signatureFileId: 'signature-1',
    checkedBy: null,
  },
  ...more,
});
const snapshot = (more: Partial<Snapshot> = {}): Snapshot => ({
  lab: {
    name: 'Test Lab A',
    address: 'Test Road 1',
    city: 'Test Town',
    poBox: '1',
    phone: '+254700000000',
    email: 'lab@example.test',
    logoFileId: 'logo',
    header: null,
    footer: null,
    labManager: 'Quality Lead',
  },
  patient: { name: 'Test Patient 1', number: 'TST-0001', sex: 'female', phone: null, ageMonths: 432, ageEstimated: false }, // prettier-ignore
  requestedBy: null,
  facility: null,
  collected: '2 Jan 2030, 08:15',
  reportDate: '3 Jan 2030',
  issued: '3 Jan 2030, 09:00',
  tests: [test(1)],
  waiting: [],
  replaces: null,
  ...more,
});
const issue = (more: Partial<Issue> = {}): Issue => ({
  number: 'RPT-2030-0001',
  version: 1,
  amended: false,
  checkUrl: 'https://app.example.test/r/AAAAAAAAAAAAAAAAAAAAAA',
  sizes: new Map([...pictures].map(([key, bytes]) => [key, pictureSize(bytes)])),
  ...more,
});

describe('reportFrom', () => {
  it('has the lab, the patient and who signed', () => {
    const r = reportFrom(snapshot(), issue());
    expect(r.lab).toMatchObject({
      logo: { key: 'logo', width: 300, height: 100 },
      address: 'Test Road 1, P.O. Box 1, Test Town',
      contact: 'Tel: +254 700 000 000 · lab@example.test',
    });
    expect(r.patient.ageAndSex).toBe('36 years / Female');
    expect(r.referredBy).toBe('Self');
    expect(r.sections).toMatchObject([{ title: 'Synthetic', tests: [{ range: '4.0 to 11.5' }] }]);
    // They entered it and didn't approve it: a name, and no signature (REQ-REP-03).
    expect(r.enteredBy).toMatchObject([{ name: 'Test User 1', signature: null }]);
    expect(r.approvedBy).toMatchObject([
      { name: 'Test User 2', signature: { key: 'signature-1', width: 400 }, step: 'approved' },
    ]);
    expect(r.official).toMatchObject({ number: 'RPT-2030-0001', version: 1 });
  });

  it.each([
    [0, false, '0 months'],
    [1, false, '1 month'],
    [23, true, 'About 23 months'],
    [24, false, '2 years'],
    [35, false, '2 years'],
  ])('%i months old is "%s %s"', (ageMonths, ageEstimated, says) => {
    const s = snapshot();
    const r = reportFrom({ ...s, patient: { ...s.patient, ageMonths, ageEstimated } }, issue());
    expect(r.patient.ageAndSex).toBe(`${says} / Female`);
  });

  it.each([
    [{ low: '4', high: null }, '4 or more'],
    [{ low: null, high: '9' }, 'Up to 9'],
    [null, null],
  ])('writes the limits %o', (range, says) => {
    const r = reportFrom(snapshot({ tests: [test(1, { range })] }), issue());
    expect(r.sections[0]?.tests[0]?.range).toBe(says);
  });

  it('has one block for each person, with their tests, and who checked', () => {
    const other = { ...test(1).approvedBy, name: 'Test User 3', signatureFileId: 'signature-2', checkedBy: 'Test User 4' }; // prettier-ignore
    const r = reportFrom(
      snapshot({ tests: [test(1), test(2), test(3, { approvedBy: other })] }),
      issue(),
    );
    expect(r.approvedBy).toMatchObject([
      { name: 'Test User 2', tests: ['Synthetic number 1', 'Synthetic number 2'], checkedBy: null },
      {
        name: 'Test User 3',
        tests: ['Synthetic number 3'],
        checkedBy: { name: 'Test User 4', role: 'Quality Lead' },
      },
    ]);
  });

  it('says what an amended version changed, and only then', () => {
    const tests = [test(1, { value: '7', reason: 'Synthetic reason', before: '5' }), test(2)];
    const replaces = { version: 1, issued: '2 Jan 2030, 09:00' };
    const r = reportFrom(snapshot({ tests, replaces }), issue({ version: 2, amended: true }));
    expect(r.amended).toEqual({
      issued: '3 Jan 2030, 09:00',
      replaces,
      changes: [{ test: 'Synthetic number 1', reason: 'Synthetic reason' }],
      approvedBy: ['Test User 2'],
    });
    expect(r.sections[0]?.tests.map((t) => t.was)).toEqual(['5', null]);
    // A final report after an interim one replaces it, and amends nothing.
    expect(reportFrom(snapshot({ replaces }), issue({ version: 2 })).amended).toBeNull();
  });

  it('refuses a report without a picture it should have', () => {
    expect(filesOf(snapshot())).toEqual(['logo', 'signature-1']);
    expect(() => reportFrom(snapshot(), issue({ sizes: new Map() }))).toThrow('picture');
  });

  it('makes the same PDF every time (REQ-REP-04)', async () => {
    const make = () =>
      drawPdf(layOutReport(reportFrom(snapshot(), issue())), {
        title: 'Report RPT-2030-0001, version 1',
        author: 'Test Lab A',
        made: new Date('2030-01-03T06:00:00.000Z'),
        pictures,
      });
    expect((await make()).equals(await make())).toBe(true);
  });
});
