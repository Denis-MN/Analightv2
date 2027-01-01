// One signed call to an S3 compatible bucket. The caller decides which statuses
// are fine; nothing here logs, and no error carries the key or the answer.
import { amzDate, canonicalQuery, sha256Hex, signature } from './sigv4.js';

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

export interface S3Request {
  readonly method: 'GET' | 'PUT' | 'DELETE';
  /** Object key. Leave it out for a call on the bucket. */
  readonly key?: string;
  readonly query?: Readonly<Record<string, string>>;
  /** Lowercase names. All of them are signed. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
}

/** The version a PUT made. null when the bucket keeps none, so the object can be replaced. */
export const versionOf = (response: Response): string | null => {
  const version = response.headers.get('x-amz-version-id');
  return version === null || version === '' || version === 'null' ? null : version;
};

export async function s3Request(options: S3Options, request: S3Request): Promise<Response> {
  const base = new URL(options.endpoint);
  const doFetch = options.fetch ?? fetch;
  const date = amzDate((options.now ?? (() => new Date()))());
  const path = `/${options.bucket}${request.key === undefined ? '' : `/${request.key}`}`;
  const query = request.query ?? {};
  const payloadHash = sha256Hex(request.body ?? '');
  const sent = {
    ...request.headers,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': date,
  };
  // fetch sets host itself, but it is signed.
  const headers = { ...sent, host: base.host };
  const signed = signature({
    method: request.method,
    path,
    query,
    headers,
    payloadHash,
    amzDate: date,
    region: options.region,
    secretKey: options.secretKey,
  });
  const qs = canonicalQuery(query);
  try {
    return await doFetch(`${base.origin}${path}${qs ? `?${qs}` : ''}`, {
      method: request.method,
      headers: {
        ...sent,
        authorization:
          `AWS4-HMAC-SHA256 Credential=${options.accessKey}/${date.slice(0, 8)}/${options.region}/s3/aws4_request, ` +
          `SignedHeaders=${Object.keys(headers).sort().join(';')}, Signature=${signed}`,
      },
      ...(request.body === undefined ? {} : { body: Buffer.from(request.body) }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      redirect: 'error',
    });
  } catch {
    // The cause can echo the key. Keep only the fact that it failed.
    throw new StorageError('object storage unreachable');
  }
}
