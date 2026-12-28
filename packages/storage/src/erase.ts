// Deletes an object for good: every version of it, and every delete marker (D-116,
// SEC-C-78). The bucket keeps old versions, so a plain DELETE only hides it.
// Returns only once a fresh list shows nothing is left. Doing it twice is fine.
import { blocks, text } from './list.js';
import { s3Request, StorageError, type S3Options } from './request.js';

const MOST_ROUNDS = 20;

export async function eraseObject(options: S3Options, key: string): Promise<void> {
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    const listed = await s3Request(options, {
      method: 'GET',
      query: { versions: '', prefix: key },
    });
    if (!listed.ok) {
      await listed.body?.cancel();
      throw new StorageError(`object storage refused the versions (${String(listed.status)})`);
    }
    const xml = await listed.text();
    if (!xml.includes('</ListVersionsResult>') && !/<ListVersionsResult[^>]*\/>/.test(xml)) {
      throw new StorageError('object storage sent a list we cannot read');
    }
    const found = [...blocks(xml, 'Version'), ...blocks(xml, 'DeleteMarker')];
    if (found.length === 0) {
      // Empty, but it says there is more: not a reason to believe it is gone.
      if (text(xml, 'IsTruncated') === 'true') break;
      return;
    }
    for (const block of found) {
      const versionId = text(block, 'VersionId');
      // A key that only starts the same is another file. Ours never do.
      if (text(block, 'Key') !== key || !versionId) {
        throw new StorageError('object storage sent a list we cannot read');
      }
      const gone = await s3Request(options, { method: 'DELETE', key, query: { versionId } });
      await gone.body?.cancel();
      if (!gone.ok) {
        throw new StorageError(`object storage refused to erase (${String(gone.status)})`);
      }
    }
  }
  throw new StorageError('object storage still has the object');
}
