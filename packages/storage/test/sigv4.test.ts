// AWS's own published examples for Signature Version 4 (security/20). They pin
// the signer, so a change can't break signing, or loosen it, without notice.
// docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
import { describe, expect, it } from 'vitest';
import { s3Request, StorageError, type S3Options } from '../src/index.js';
import { sha256Hex, signature } from '../src/sigv4.js';

const host = 'examplebucket.s3.amazonaws.com';
// AWS's documentation key, in parts so no scanner takes it for a real one.
const secretKey = ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/');
const empty = sha256Hex('');
const base = {
  method: 'GET',
  amzDate: '20130524T000000Z',
  region: 'us-east-1',
  secretKey,
  payloadHash: empty,
};
const headers = { host, 'x-amz-content-sha256': empty, 'x-amz-date': base.amzDate };

describe('signature', () => {
  it('matches the GET Object example', () => {
    expect(
      signature({
        ...base,
        path: '/test.txt',
        query: {},
        headers: { ...headers, range: 'bytes=0-9' },
      }),
    ).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });

  it('matches the GET Bucket Lifecycle example', () => {
    expect(signature({ ...base, path: '/', query: { lifecycle: '' }, headers })).toBe(
      'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543',
    );
  });

  it('matches the List Objects example', () => {
    expect(
      signature({ ...base, path: '/', query: { 'max-keys': '2', prefix: 'J' }, headers }),
    ).toBe('34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  });
});

describe('s3Request', () => {
  const options = (fetchMock: typeof fetch): S3Options => ({
    endpoint: 'https://storage.example.test',
    region: 'ke-test-1',
    bucket: 'synthetic-bucket',
    accessKey: 'synthetic',
    secretKey: 'synthetic-secret-for-tests',
    fetch: fetchMock,
  });

  it('hides why a call failed', async () => {
    const failing = () => Promise.reject(new Error('connect failed: tenants/secret-key'));
    const error = await s3Request(options(failing), { method: 'GET', key: 'tenants/x' }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StorageError);
    expect(String(error)).not.toContain('tenants');
    expect((error as Error).cause).toBeUndefined();
  });

  it('refuses redirects and signs every header it sends', async () => {
    let seen: RequestInit | undefined;
    const ok: typeof fetch = (_url, init) => {
      seen = init;
      return Promise.resolve(new Response(null, { status: 200 }));
    };
    await s3Request(options(ok), {
      method: 'PUT',
      key: 'a.json',
      headers: { 'if-none-match': '*' },
      body: '{}',
    });
    expect(seen?.redirect).toBe('error');
    expect(new Headers(seen?.headers).get('authorization')).toContain(
      'SignedHeaders=host;if-none-match;x-amz-content-sha256;x-amz-date',
    );
  });
});
