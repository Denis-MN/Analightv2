// Makes the bucket on a laptop or in CI (P0-09): `pnpm storage:setup`.
// Refuses anything that isn't local. Staging and production buckets are made
// by hand with their own policy (doc 16), never by the application.
import { canonicalQuery, sha256Hex, signature, StorageError, type S3Options } from './storage.js';

export function assertLocalStorage(env: string | undefined, endpoint: string): void {
  const host = new URL(endpoint).hostname;
  if (env !== 'local' || (host !== 'localhost' && host !== '127.0.0.1')) {
    throw new StorageError('storage setup only runs against local storage');
  }
}

export async function setupLocalBucket(env: string | undefined, options: S3Options): Promise<void> {
  assertLocalStorage(env, options.endpoint);
  const base = new URL(options.endpoint);
  const put = async (query: Record<string, string>, body: string): Promise<number> => {
    const date = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
    const payloadHash = sha256Hex(body);
    const signedHeaders = {
      host: base.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': date,
    };
    const path = `/${options.bucket}`;
    const signed = signature({
      method: 'PUT',
      path,
      query,
      headers: signedHeaders,
      payloadHash,
      amzDate: date,
      region: options.region,
      secretKey: options.secretKey,
    });
    const qs = canonicalQuery(query);
    const response = await fetch(`${base.origin}${path}${qs ? `?${qs}` : ''}`, {
      method: 'PUT',
      headers: {
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': date,
        authorization:
          `AWS4-HMAC-SHA256 Credential=${options.accessKey}/${date.slice(0, 8)}/${options.region}/s3/aws4_request, ` +
          `SignedHeaders=${Object.keys(signedHeaders).sort().join(';')}, Signature=${signed}`,
      },
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return response.status;
  };
  // 409: the bucket is already ours.
  const made = await put({}, '');
  if (made !== 200 && made !== 409) {
    throw new StorageError(`could not make the bucket (${String(made)})`);
  }
  const versioned = await put(
    { versioning: '' },
    '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>',
  );
  if (versioned !== 200) {
    throw new StorageError(`could not turn versioning on (${String(versioned)})`);
  }
}
