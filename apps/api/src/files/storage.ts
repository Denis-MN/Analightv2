// Private object storage behind an adapter (P0-09, REQ-TEN-05, ADR-016).
//
// Speaks the S3 API with Signature Version 4: RustFS on a laptop, an S3
// compatible service in Kenya in staging and production. Only the few calls
// we need are here, so there is no SDK to audit and update.
//
// Every call names the lab and refuses a key outside that lab's prefix. The
// files table has the same rule as a CHECK, so a wrong key has to get past both.
import {
  amzDate,
  canonicalQuery,
  s3Request,
  signature,
  StorageError,
  versionOf,
  type S3Options,
} from '@labflow/storage';

export { StorageError, type S3Options } from '@labflow/storage';

export interface StoredObject {
  readonly tenantId: string;
  readonly key: string;
}

export interface FileStorage {
  /** Gives the version it was stored as, or null if the bucket keeps none. */
  put(
    object: StoredObject & { readonly body: Uint8Array; readonly mimeType: string },
  ): Promise<string | null>;
  /** The bytes of one small file, for the API's own use. */
  get(object: StoredObject): Promise<Uint8Array>;
  /** A link that works without a session until it expires. Never log it. */
  signedDownload(
    object: StoredObject & {
      readonly mimeType: string;
      readonly filename: string;
      readonly expiresInSeconds: number;
      /** Opens in the browser instead of being saved. Only a PDF we made (security/57). */
      readonly inline?: boolean;
      /** This version and no other, whatever was stored since (SEC-C-81). */
      readonly version?: string | null;
    },
  ): { readonly url: string; readonly expiresAt: Date };
  /**
   * Throws unless the storage service answers. Any answer will do: our key may
   * not list or look at the bucket itself, so "no" is a healthy reply.
   */
  reachable(): Promise<void>;
}

const KEY = /^tenants\/([0-9a-f-]{36})\/[a-z_]+\/[0-9]{4}\/[0-9]{2}\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/;
const FILENAME = /^[a-z0-9][a-z0-9.-]{0,79}$/;

export function s3Storage(options: S3Options): FileStorage {
  const base = new URL(options.endpoint);
  const now = options.now ?? (() => new Date());

  const pathOf = (object: StoredObject): string => {
    if (KEY.exec(object.key)?.[1] !== object.tenantId) {
      throw new StorageError('storage key is not in this lab');
    }
    return `/${options.bucket}/${object.key}`;
  };

  return {
    async reachable() {
      const response = await s3Request(
        { ...options, timeoutMs: 2500 },
        { method: 'GET', key: 'tenants/ready' },
      );
      await response.body?.cancel();
      if (response.status >= 500) throw new StorageError('object storage is not well');
    },

    async put(object) {
      pathOf(object);
      const response = await s3Request(options, {
        method: 'PUT',
        key: object.key,
        headers: { 'content-type': object.mimeType },
        body: object.body,
      });
      await response.body?.cancel();
      if (!response.ok) {
        throw new StorageError(`object storage refused the file (${String(response.status)})`);
      }
      return versionOf(response);
    },

    async get(object) {
      pathOf(object);
      const response = await s3Request(options, { method: 'GET', key: object.key });
      if (!response.ok) {
        await response.body?.cancel();
        throw new StorageError(`object storage has no such file (${String(response.status)})`);
      }
      return new Uint8Array(await response.arrayBuffer());
    },

    signedDownload(object) {
      const path = pathOf(object);
      if (!FILENAME.test(object.filename)) throw new StorageError('bad download name');
      if (object.inline && object.mimeType !== 'application/pdf') {
        throw new StorageError('only a PDF opens in the browser');
      }
      const at = now();
      const date = amzDate(at);
      const query = {
        'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
        'X-Amz-Credential': `${options.accessKey}/${date.slice(0, 8)}/${options.region}/s3/aws4_request`,
        'X-Amz-Date': date,
        'X-Amz-Expires': String(object.expiresInSeconds),
        'X-Amz-SignedHeaders': 'host',
        // Signed too, so no one can change how the browser treats it. A file is saved,
        // never opened as a page, unless it is a PDF to print.
        'response-cache-control': 'private, no-store',
        'response-content-disposition': `${object.inline ? 'inline' : 'attachment'}; filename="${object.filename}"`,
        'response-content-type': object.mimeType,
        ...(object.version ? { versionId: object.version } : {}),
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
