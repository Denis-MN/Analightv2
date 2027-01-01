// File storage without a server (P0-09, REQ-TEN-05, ADR-016).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FILE_DOWNLOAD_PERMISSION, FILE_KINDS, permissionsOf } from '@labflow/contracts';
import { FileRefusedError, sniff, storeFile } from '../src/files/files.js';
import { assertLocalStorage } from '../src/files/local-bucket.js';
import { s3Storage, StorageError, type S3Options } from '../src/files/storage.js';
import { FakeDatabase, MemoryStorage } from './helpers.js';

const lab = randomUUID();
const id = randomUUID();
const key = `tenants/${lab}/logo/2026/12/${id}.png`;
const at = new Date('2026-12-24T10:00:00.700Z');
const options: S3Options = {
  endpoint: 'http://localhost:9000',
  region: 'ke-local-1',
  bucket: 'labflow-test',
  accessKey: 'unit-test',
  secretKey: 'unit-test-only-value',
  now: () => at,
};
const bytes = (head: number[], size = 32) =>
  Uint8Array.from({ length: size }, (_, i) => head[i] ?? 0);
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('s3Storage', () => {
  const link = (over: object = {}) =>
    s3Storage(options).signedDownload({
      tenantId: lab,
      key,
      mimeType: 'image/png',
      filename: 'logo-1.png',
      expiresInSeconds: 60,
      ...over,
    });

  it('signs a 60 second link that always downloads', () => {
    const { url, expiresAt } = link();
    const q = new URL(url).searchParams;
    expect(new URL(url).pathname).toBe(`/labflow-test/${key}`);
    expect(q.get('X-Amz-Expires')).toBe('60');
    expect(q.get('X-Amz-Date')).toBe('20261224T100000Z');
    expect(q.get('response-content-disposition')).toBe('attachment; filename="logo-1.png"');
    expect(q.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url).not.toContain(options.secretKey);
    expect(expiresAt.toISOString()).toBe('2026-12-24T10:01:00.000Z');
  });

  it('opens in the browser only when asked, and only a PDF', () => {
    const pdf = { mimeType: 'application/pdf', filename: 'invoice-pdf-1.pdf', inline: true };
    const q = new URL(link(pdf).url).searchParams;
    expect(q.get('response-content-disposition')).toBe('inline; filename="invoice-pdf-1.pdf"');
    expect(q.get('response-content-type')).toBe('application/pdf');
    expect(() => link({ inline: true })).toThrow(StorageError);
  });

  it('signs the version, so nobody can ask for another one with the same link (SEC-C-81)', () => {
    const [one, two] = ['v-1', 'v-2'].map((version) => new URL(link({ version }).url).searchParams);
    expect(one?.get('versionId')).toBe('v-1');
    expect(one?.get('X-Amz-Signature')).not.toBe(two?.get('X-Amz-Signature'));
    expect(new URL(link({ version: null }).url).searchParams.has('versionId')).toBe(false);
  });

  it.each([
    ["another lab's key", { tenantId: randomUUID() }],
    ['a path that climbs out', { key: `tenants/${lab}/logo/../../x.png` }],
    ['a key with no lab', { key: 'logo.png' }],
    ['a name that breaks the header', { filename: 'a".png' }],
  ])('refuses %s', (_name, over) => {
    expect(() => link(over)).toThrow(StorageError);
  });

  it('refuses to upload under another lab, before any request', async () => {
    let calls = 0;
    const storage = s3Storage({
      ...options,
      fetch: () => {
        calls += 1;
        return Promise.resolve(new Response());
      },
    });
    await expect(
      storage.put({ tenantId: randomUUID(), key, body: bytes(PNG), mimeType: 'image/png' }),
    ).rejects.toThrow(StorageError);
    expect(calls).toBe(0);
  });

  it('never puts the key in an error', async () => {
    const answers = [
      () => Promise.reject(new Error(`failed ${key}`)),
      () => Promise.resolve(new Response(`<Key>${key}</Key>`, { status: 403 })),
    ];
    for (const answer of answers) {
      const error: unknown = await s3Storage({ ...options, fetch: answer })
        .put({ tenantId: lab, key, body: bytes(PNG), mimeType: 'image/png' })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StorageError);
      expect(String(error)).not.toContain(lab);
      expect((error as Error).cause).toBeUndefined();
    }
  });
});

describe('storeFile', () => {
  it('knows a type by its bytes', () => {
    expect(sniff(bytes(PDF))).toBe('application/pdf');
    expect(sniff(bytes(PNG))).toBe('image/png');
    expect(sniff(bytes([0xff, 0xd8, 0xff]))).toBe('image/jpeg');
    expect(sniff(new TextEncoder().encode('<svg onload=x>'))).toBeNull();
    expect(sniff(new Uint8Array())).toBeNull();
  });

  it.each([
    ['a PDF as a logo', 'logo', bytes(PDF)],
    ['HTML as a report', 'report_pdf', new TextEncoder().encode('<html></html>')],
    ['an empty file', 'logo', new Uint8Array()],
    ['a logo over 1 MB', 'logo', bytes(PNG, 1024 * 1024 + 1)],
    ['a kind with no rules yet', 'export', bytes(PDF)],
  ] as const)('refuses %s and uploads nothing', async (_name, kind, body) => {
    const storage = new MemoryStorage();
    const ctx = { tenantId: lab, userId: randomUUID(), requestId: 'test' };
    await expect(
      new FakeDatabase().withTenant(ctx, (db) =>
        storeFile(db, storage, { tenantId: lab, kind, bytes: body }),
      ),
    ).rejects.toThrow(FileRefusedError);
    expect(storage.objects.size).toBe(0);
  });
});

describe('who may download', () => {
  it('keeps reports, which hold result values, from Finance and Receptionist (REQ-ACC-23)', () => {
    for (const role of ['finance_officer', 'receptionist'] as const) {
      const held = permissionsOf([role]);
      expect(held.has(FILE_DOWNLOAD_PERMISSION.report_pdf ?? 'results.read')).toBe(false);
    }
  });

  it('gives no direct link to signatures, certificates, exports or request forms', () => {
    expect(FILE_KINDS.filter((k) => FILE_DOWNLOAD_PERMISSION[k] === null)).toEqual([
      'signature',
      'licence_certificate',
      'export',
      'request_form',
    ]);
  });
});

describe('local bucket setup', () => {
  it.each([
    ['production', 'http://localhost:9000'],
    [undefined, 'http://localhost:9000'],
    ['local', 'https://storage.example.test'],
  ])('refuses %s with %s', (env, endpoint) => {
    expect(() => {
      assertLocalStorage(env, endpoint);
    }).toThrow(StorageError);
  });
});
