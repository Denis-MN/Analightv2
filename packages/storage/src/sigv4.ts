// Signature Version 4, the way S3 compatible storage checks who is calling
// (P0-09, accepted in security/20). Small, on Node's own crypto, so there is no
// SDK to audit. Moved here from the API in P0-10b, because the worker needs it too.
import { createHash, createHmac } from 'node:crypto';

export const sha256Hex = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Uint8Array, data: string): Buffer =>
  createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC 3986 encoding, as Signature Version 4 wants it. */
const encode = (s: string): string =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export interface SignInput {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadHash: string;
  readonly amzDate: string;
  readonly region: string;
  readonly secretKey: string;
}

export const canonicalQuery = (query: Readonly<Record<string, string>>): string =>
  Object.entries(query)
    .map(([k, v]) => [encode(k), encode(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

/** The Signature Version 4 signature, as hex. */
export function signature(input: SignInput): string {
  const names = Object.keys(input.headers).sort();
  const canonical = [
    input.method,
    input.path.split('/').map(encode).join('/'),
    canonicalQuery(input.query),
    ...names.map((n) => `${n}:${(input.headers[n] ?? '').trim()}`),
    '',
    names.join(';'),
    input.payloadHash,
  ].join('\n');
  const day = input.amzDate.slice(0, 8);
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', input.amzDate, scope, sha256Hex(canonical)].join('\n');
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.secretKey}`, day), input.region), 's3'),
    'aws4_request',
  );
  return createHmac('sha256', key).update(toSign, 'utf8').digest('hex');
}

/** The time as Signature Version 4 writes it: 20261224T000000Z. */
export const amzDate = (d: Date): string => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
