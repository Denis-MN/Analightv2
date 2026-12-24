// Makes the bucket on a laptop or in CI (P0-09): `pnpm storage:setup`.
// Refuses anything that isn't local. Staging and production buckets are made
// by hand with their own policy (doc 16), never by the application.
import { s3Request, StorageError, type S3Options } from '@labflow/storage';

export function assertLocalStorage(env: string | undefined, endpoint: string): void {
  const host = new URL(endpoint).hostname;
  if (env !== 'local' || (host !== 'localhost' && host !== '127.0.0.1')) {
    throw new StorageError('storage setup only runs against local storage');
  }
}

export async function setupLocalBucket(env: string | undefined, options: S3Options): Promise<void> {
  assertLocalStorage(env, options.endpoint);
  const put = async (query: Record<string, string>, body?: string): Promise<number> => {
    const response = await s3Request(
      { timeoutMs: 5000, ...options },
      { method: 'PUT', query, ...(body === undefined ? {} : { body }) },
    );
    await response.body?.cancel();
    return response.status;
  };
  // 409: the bucket is already ours.
  const made = await put({});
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
