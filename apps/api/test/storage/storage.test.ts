// The storage adapter against a real S3 server, RustFS (P0-09, REQ-TEN-05).
// Run with `pnpm test:storage`. RustFS checks our signatures with its own code.
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { setupLocalBucket } from '../../src/files/local-bucket.js';
import { s3Storage, StorageError, type S3Options } from '../../src/files/storage.js';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env`);
  return value;
};

const options: S3Options = {
  endpoint: need('S3_ENDPOINT'),
  region: need('S3_REGION'),
  bucket: need('S3_BUCKET'),
  accessKey: need('S3_ACCESS_KEY'),
  secretKey: need('S3_SECRET_KEY'),
};
const lab = randomUUID();
const other = randomUUID();
const keyFor = (tenant: string) => `tenants/${tenant}/report_pdf/2026/12/${randomUUID()}.pdf`;
const body = new TextEncoder().encode('%PDF-1.7 synthetic');
const file = { tenantId: lab, key: keyFor(lab), mimeType: 'application/pdf' };
const signed = (o: S3Options = options) =>
  s3Storage(o).signedDownload({ ...file, filename: 'report-pdf-1.pdf', expiresInSeconds: 60 }).url;

beforeAll(async () => {
  // The image has no health check, so wait for the port here.
  for (let i = 0; ; i += 1) {
    try {
      await setupLocalBucket(process.env['LABFLOW_ENV'], options);
      break;
    } catch (error) {
      if (i >= 40) throw error;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  await s3Storage(options).put({ ...file, body });
}, 40_000);

describe('object storage', () => {
  it('stores a file and serves it through a signed link, as a download', async () => {
    const r = await fetch(signed());
    expect(r.status).toBe(200);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(body);
    expect(r.headers.get('content-type')).toBe('application/pdf');
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="report-pdf-1.pdf"');
  });

  it('opens a PDF in the browser when signed for that, and a link to save can not become one', async () => {
    const { url } = s3Storage(options).signedDownload({ ...file, filename: 'invoice-pdf-1.pdf', expiresInSeconds: 60, inline: true }); // prettier-ignore
    const r = await fetch(url);
    await r.body?.cancel();
    expect(r.headers.get('content-disposition')).toBe('inline; filename="invoice-pdf-1.pdf"');
    expect(r.headers.get('content-type')).toBe('application/pdf');
    // Nobody can turn a link to save into one that opens.
    const turned = signed().replace('attachment', 'inline');
    expect((await fetch(turned)).status).toBe(403);
  });

  it('serves the PDF that was issued, whatever is written over it later (SEC-C-81)', async () => {
    const s = s3Storage(options);
    const mine = { ...file, key: keyFor(lab) };
    const version = await s.put({ ...mine, body });
    expect(version).toMatch(/^[A-Za-z0-9._-]{1,200}$/);
    const forged = new TextEncoder().encode('%PDF-1.7 forged');
    const later = await s.put({ ...mine, body: forged });
    const read = async (v: string | null) => {
      const { url } = s.signedDownload({ ...mine, filename: 'report-pdf-1.pdf', expiresInSeconds: 60, version: v }); // prettier-ignore
      const r = await fetch(url);
      return { url, status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
    };
    const issued = await read(version);
    expect(issued.bytes).toEqual(body);
    // Without the version it is the other one, which is why every PDF has to have it.
    expect((await read(null)).bytes).toEqual(forged);
    const turned = issued.url.replace(String(version), String(later));
    expect((await fetch(turned)).status).toBe(403);
  });

  it('gives the API the bytes back, and nothing for a missing file or another lab', async () => {
    const s = s3Storage(options);
    expect(await s.get(file)).toEqual(body);
    await expect(s.get({ tenantId: lab, key: keyFor(lab) })).rejects.toThrow(StorageError);
    await expect(s.get({ tenantId: other, key: file.key })).rejects.toThrow(StorageError);
  });

  it('can run the bucket setup twice', async () => {
    await expect(setupLocalBucket(process.env['LABFLOW_ENV'], options)).resolves.toBeUndefined();
  });

  it('refuses a link after 60 seconds', async () => {
    const past = { ...options, now: () => new Date(Date.now() - 61_000) };
    expect((await fetch(signed(past))).status).toBe(403);
  });

  it('refuses a guessed path with no signature', async () => {
    const url = new URL(signed());
    url.search = '';
    expect((await fetch(url)).status).toBe(403);
  });

  it("refuses a link moved to another lab's file, or with a longer life", async () => {
    const theirs = { tenantId: other, key: keyFor(other), mimeType: 'application/pdf' };
    await s3Storage(options).put({ ...theirs, body });
    const moved = new URL(signed());
    moved.pathname = `/${options.bucket}/${theirs.key}`;
    expect((await fetch(moved)).status).toBe(403);
    const longer = new URL(signed());
    longer.searchParams.set('X-Amz-Expires', '3600');
    expect((await fetch(longer)).status).toBe(403);
  });

  it('refuses an upload signed with the wrong secret', async () => {
    const wrong = s3Storage({ ...options, secretKey: 'not-the-local-secret' });
    await expect(wrong.put({ ...file, body })).rejects.toThrow(StorageError);
  });
});
