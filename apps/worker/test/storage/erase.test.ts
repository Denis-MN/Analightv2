// Erasing for good against a real S3 server (D-116, SEC-C-78). Run with
// `pnpm test:storage`. The bucket keeps versions, like the real one.
import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { eraseObject, s3Request, StorageError, type S3Options } from '@labflow/storage';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env`);
  return value;
};
const options: S3Options = {
  endpoint: need('S3_ENDPOINT'),
  region: need('S3_REGION'),
  bucket: `erase-test-${randomUUID().slice(0, 8)}`,
  accessKey: need('S3_ACCESS_KEY'),
  secretKey: need('S3_SECRET_KEY'),
};
const VERSIONING =
  '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>';
const ask = async (request: Parameters<typeof s3Request>[1]) => {
  const r = await s3Request(options, request);
  return { status: r.status, body: await r.text() };
};
const versions = async (prefix: string): Promise<number> => {
  const { body } = await ask({ method: 'GET', query: { versions: '', prefix } });
  return [...body.matchAll(/<VersionId>/g)].length;
};

beforeAll(async () => {
  for (let i = 0; ; i += 1) {
    const made = await ask({ method: 'PUT' }).catch(() => null);
    if (made?.status === 200) break;
    if (i >= 40) throw new Error('object storage did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
  const on = await ask({ method: 'PUT', query: { versioning: '' }, body: VERSIONING });
  expect(on.status).toBe(200);
}, 40_000);

it('leaves no version, where a plain delete leaves them all', async () => {
  const [key, other] = ['tenants/a/request_form/one.jpg', 'tenants/a/request_form/two.jpg'];
  await ask({ method: 'PUT', key, body: 'first' });
  await ask({ method: 'PUT', key, body: 'second' });
  await ask({ method: 'PUT', key: other, body: 'other' });
  await ask({ method: 'DELETE', key });
  expect((await ask({ method: 'GET', key })).status).toBe(404);
  expect(await versions(key)).toBe(3);

  await eraseObject(options, key);
  expect(await versions(key)).toBe(0);
  expect(await ask({ method: 'GET', key: other })).toEqual({ status: 200, body: 'other' });
  // Again, as after a lost answer.
  await expect(eraseObject(options, key)).resolves.toBeUndefined();
});

it('never says it is done when storage refuses', async () => {
  const wrong = { ...options, secretKey: 'not-the-secret' };
  await expect(eraseObject(wrong, 'tenants/a/x.jpg')).rejects.toThrow(StorageError);
});
