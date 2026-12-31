// A made-up lab and made-up people (D-45, D-73). The signatures are drawn here.
import { deflateSync } from 'node:zlib';
import type { Report, ReportTest } from '../src/index.js';

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: Buffer): number =>
  (b.reduce((c, byte) => (CRC[(c ^ byte) & 255] ?? 0) ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([size, body, sum]);
};
/** A see-through PNG with a line drawn by `on`. */
export function png(width: number, height: number, on: (x: number, y: number) => boolean): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (on(x, y)) rows.set([20, 40, 120, 255], y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const wave = (turns: number) => (x: number, y: number) =>
  Math.abs(y - 60 - 45 * Math.sin((x / 400) * Math.PI * turns)) < 4;
export const pictures = new Map<string, Uint8Array>([
  [
    'logo',
    png(300, 100, (x, y) => (x - 50) ** 2 + (y - 50) ** 2 < 2400 || (x > 120 && y % 40 < 14)),
  ],
  ['signature-1', png(400, 120, wave(5))],
  ['signature-2', png(400, 120, wave(3))],
]);

export const number = (n: number, more: Partial<ReportTest> = {}): ReportTest => ({
  name: `Synthetic number ${String(n)}`,
  specimen: 'Serum',
  kind: 'number',
  value: '5.5',
  unit: 'g/L',
  range: '4.0 to 11.5',
  flag: 'normal',
  explanation: null,
  note: null,
  was: null,
  ...more,
});
export const words = (value: string, more: Partial<ReportTest> = {}): ReportTest =>
  number(0, { name: 'Synthetic text', kind: 'text', value, unit: null, range: null, flag: null, ...more }); // prettier-ignore

export const report = (more: Partial<Report> = {}): Report => ({
  lab: {
    name: 'Test Lab A',
    logo: { key: 'logo', width: 300, height: 100 },
    header: 'Synthetic header text',
    address: 'Test Street 1, Test Town',
    contact: 'Tel: 0700 000 000 · lab-a@example.test',
    footer: 'Synthetic footer text.',
  },
  patient: { name: 'Test Patient 1', number: 'TST-0001', ageAndSex: '40 years / Female', phone: '0700 000 001' }, // prettier-ignore
  referredBy: 'Test Clinician 1',
  facility: 'Test Provider 1',
  collected: '8 Jan 2030, 07:30',
  reportDate: '8 Jan 2030',
  sections: [
    {
      title: 'Synthetic A',
      tests: [
        number(1, { flag: 'high', value: '12.0', explanation: 'Synthetic explanation.', note: 'Synthetic note.' }), // prettier-ignore
        number(2),
        words('Synthetic words'),
      ],
    },
    { title: 'Synthetic B', tests: [words('negative', { name: 'Synthetic binary', kind: 'binary' })] }, // prettier-ignore
  ],
  waiting: [],
  amended: null,
  enteredBy: [{ name: 'Test User 1', title: 'Laboratory Technologist', registrationNumber: null, signature: null, tests: [] }], // prettier-ignore
  approvedBy: [
    {
      name: 'Dr. Test User 2',
      title: 'Pathologist',
      registrationNumber: 'TEST-1',
      signature: { key: 'signature-1', width: 400, height: 120 },
      tests: [],
      step: 'approved',
      checkedBy: null,
    },
  ],
  official: {
    number: 'RPT-2030-0001',
    version: 1,
    issued: '8 Jan 2030, 09:00',
    checkUrl: 'https://app.example.test/r/AAAAAAAAAAAAAAAAAAAAAA',
  },
  ...more,
});
/** Dots everywhere, from a fixed start: the hardest kind of logo to make small. */
export function noise(width: number, height: number): Buffer {
  let seed = 7;
  return png(width, height, () => (seed = (seed * 48271) % 2147483647) % 2 === 0);
}
