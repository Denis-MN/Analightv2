// Private object storage behind an adapter (P0-09, REQ-TEN-05, ADR-016).
//
// Speaks the S3 API with Signature Version 4: RustFS on a laptop, an S3
// compatible service in Kenya in staging and production. Only the two calls
// we need are here, so there is no SDK to audit and update.
//
// Every call names the lab and refuses a key outside that lab's prefix. The
// files table has the same rule as a CHECK, so a wrong key has to get past both.
import { createHash, createHmac } from 'node:crypto';

export interface StoredObject {
  readonly tenantId: string;
  readonly key: string;
}

export interface FileStorage {
  put(
    object: StoredObject & { readonly body: Uint8Array; readonly mimeType: string },
  ): Promise<void>;
  /** A link that works without a session until it expires. Never log it. */
  signedDownload(
    object: StoredObject & {
      readonly mimeType: string;
      readonly filename: string;
      readonly expiresInSeconds: number;
    },
  ): { readonly url: string; readonly expiresAt: Date };
}

/** Never carries the key, the link or the storage service's answer. */
export class StorageError extends Error {
  override readonly name = 'StorageError';
}

export interface S3Options {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

const KEY = /^tenants\/([0-9a-f-]{36})\/[a-z_]+\/[0-9]{4}\/[0-9]{2}\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/;
const FILENAME = /^[a-z0-9][a-z0-9.-]{0,79}$/;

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

const amzDate = (d: Date): string => d.toISOString().replace(/[-:]|\.\d{3}/g, '');

export function s3Storage(options: S3Options): FileStorage {
  const base = new URL(options.endpoint);
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const timeoutMs = options.timeoutMs ?? 10_000;

  const pathOf = (object: StoredObject): string => {
    if (KEY.exec(object.key)?.[1] !== object.tenantId) {
      throw new StorageError('storage key is not in this lab');
    }
    return `/${options.bucket}/${object.key}`;
  };

  return {
    async put(object) {
      const path = pathOf(object);
      const date = amzDate(now());
      const payloadHash = sha256Hex(object.body);
      const sent = {
        'content-type': object.mimeType,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': date,
      };
      // fetch sets host itself, but it is signed.
      const headers = { ...sent, host: base.host };
      const signed = signature({
        method: 'PUT',
        path,
        query: {},
        headers,
        payloadHash,
        amzDate: date,
        region: options.region,
        secretKey: options.secretKey,
      });
      let response: Response;
      try {
        response = await doFetch(`${base.origin}${path}`, {
          method: 'PUT',
          headers: {
            ...sent,
            authorization:
              `AWS4-HMAC-SHA256 Credential=${options.accessKey}/${date.slice(0, 8)}/${options.region}/s3/aws4_request, ` +
              `SignedHeaders=${Object.keys(headers).sort().join(';')}, Signature=${signed}`,
          },
          body: Buffer.from(object.body),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
      } catch {
        // The cause can echo the key. Keep only the fact that it failed.
        throw new StorageError('object storage unreachable');
      }
      await response.body?.cancel();
      if (!response.ok) {
        throw new StorageError(`object storage refused the file (${String(response.status)})`);
      }
    },

    signedDownload(object) {
      const path = pathOf(object);
      if (!FILENAME.test(object.filename)) throw new StorageError('bad download name');
      const at = now();
      const date = amzDate(at);
      const query = {
        'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
        'X-Amz-Credential': `${options.accessKey}/${date.slice(0, 8)}/${options.region}/s3/aws4_request`,
        'X-Amz-Date': date,
        'X-Amz-Expires': String(object.expiresInSeconds),
        'X-Amz-SignedHeaders': 'host',
        // Signed too, so a file is always saved, never opened as a page, and
        // no one can change how the browser treats it.
        'response-cache-control': 'private, no-store',
        'response-content-disposition': `attachment; filename="${object.filename}"`,
        'response-content-type': object.mimeType,
      };
      const signed = signature({
        method: 'GET',
        path,
        query,
        headers: { host: base.host },
        payloadHash: 'UNSIGNED-PAYLOAD',
        amzDate: date,
        region: options.region,
        secretKey: options.secretKey,
      });
      // The signed time has whole seconds, so the link ends counting from there.
      const start = Math.floor(at.getTime() / 1000) * 1000;
      return {
        url: `${base.origin}${path}?${canonicalQuery(query)}&X-Amz-Signature=${signed}`,
        expiresAt: new Date(start + object.expiresInSeconds * 1000),
      };
    },
  };
}
