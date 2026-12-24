// The anchor store and the listing against a real S3 server (P0-10b, SEC-C-22).
// Run with `pnpm test:storage`. The bucket has versions and object lock on, with
// no lock period, so the test can be run again and leaves nothing locked.
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { listObjects, s3Request, StorageError, type S3Options } from '@labflow/storage';
import { s3AnchorStore } from '../../src/anchor.js';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env`);
  return value;
};
const options: S3Options = {
  endpoint: need('S3_ENDPOINT'),
  region: need('S3_REGION'),
  bucket: `anchor-test-${randomUUID().slice(0, 8)}`,
  accessKey: need('S3_ACCESS_KEY'),
  secretKey: need('S3_SECRET_KEY'),
};
const store = s3AnchorStore(options);
// The server refuses a signature from another time, so these follow the real year.
const lastYear = String(new Date().getUTCFullYear() - 1);
const folder = `anchors/${lastYear}/`;
const newest = `${folder}${lastYear}-12-31T23-00-00-000Z.json`;

beforeAll(async () => {
  for (let i = 0; ; i += 1) {
    const made = await s3Request(options, {
      method: 'PUT',
      headers: { 'x-amz-bucket-object-lock-enabled': 'true' },
    }).catch(() => null);
    await made?.body?.cancel();
    if (made?.ok) break;
    if (i >= 40) throw new Error('object storage did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
}, 40_000);

describe('s3AnchorStore()', () => {
  it('starts empty, then finds the newest file, last year included', async () => {
    expect(await store.latest()).toBeNull();
    await store.write(`${folder}${lastYear}-12-30T23-00-00-000Z.json`, 'one');
    await store.write(newest, 'two');
    expect(await store.latest()).toEqual({
      key: newest,
      body: 'two',
    });
    expect(await store.read(`${folder}none.json`)).toBeNull();
  });

  it('never writes over a file', async () => {
    await expect(store.write(newest, 'forged')).rejects.toThrow(StorageError);
    expect(await store.read(newest)).toBe('two');
  });
});

describe('listObjects()', () => {
  it('follows every page', async () => {
    const keys: string[] = [];
    let pages = 0;
    for await (const page of listObjects(options, { prefix: 'anchors/', pageSize: 1 })) {
      pages++;
      keys.push(...page.objects.map((o) => o.key));
    }
    expect(keys).toHaveLength(2);
    expect(pages).toBeGreaterThanOrEqual(2);
  });

  it('lists folders, and fails on a wrong key', async () => {
    for await (const page of listObjects(options, { prefix: 'anchors/', delimiter: '/' })) {
      expect(page.prefixes).toEqual([folder]);
    }
    const wrong = listObjects({ ...options, secretKey: 'not-the-secret' }, { prefix: 'anchors/' });
    await expect(wrong.next()).rejects.toThrow('refused the list (403)');
  });
});
